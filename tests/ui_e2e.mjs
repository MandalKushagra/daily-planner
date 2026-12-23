// End-to-end UI test: drives ui/index.html in headless Chrome over the DevTools
// protocol with real key presses, checks the list, and saves screenshots.
//
//   node --experimental-websocket tests/ui_e2e.mjs [screenshot-dir]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = pathToFileURL(join(ROOT, 'ui', 'index.html')).href;
const SHOTS = process.argv[2] || join(tmpdir(), 'daily-planner-shots');
const TODAY = '2026-11-26';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startChrome() {
  const profile = mkdtempSync(join(tmpdir(), 'dt-chrome-'));
  const proc = spawn(process.env.CHROME || 'google-chrome', [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--no-first-run',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1180,724', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((ok, fail) => {
    let log = '';
    proc.stderr.on('data', (d) => {
      log += d;
      const m = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) ok(m[1]);
    });
    proc.on('exit', (code) => fail(new Error('chrome exited ' + code + '\n' + log)));
    setTimeout(() => fail(new Error('chrome did not start')), 20000);
  });
  return { proc, profile, port: new URL(ws).port };
}

class Page {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.seq = 0;
    this.waiting = new Map();
    this.errors = [];
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.waiting.has(msg.id)) {
        const { ok, fail } = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (msg.error) fail(new Error(JSON.stringify(msg.error)));
        else ok(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
      }
    };
  }
  open() { return new Promise((ok, fail) => { this.ws.onopen = ok; this.ws.onerror = fail; }); }
  send(method, params = {}) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.waiting.set(id, { ok, fail }));
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async load(query) {
    await this.send('Page.navigate', { url: PAGE + query });
    for (let i = 0; i < 100; i++) {
      await sleep(50);
      const ok = await this.eval('!!(window.app && window.app.state().ready)').catch(() => false);
      if (ok) return;
    }
    throw new Error('app did not become ready');
  }
  async key(key, mods = {}) {
    const KEYS = {
      Enter: [13, 'Enter', '\r'], Tab: [9, 'Tab'], Backspace: [8, 'Backspace'], Delete: [46, 'Delete'],
      ArrowUp: [38, 'ArrowUp'], ArrowDown: [40, 'ArrowDown'], Escape: [27, 'Escape'], Home: [36, 'Home'], End: [35, 'End'],
      d: [68, 'KeyD'], z: [90, 'KeyZ'], t: [84, 'KeyT'], '=': [187, 'Equal'], '-': [189, 'Minus'], 0: [48, 'Digit0'],
      b: [66, 'KeyB'], i: [73, 'KeyI'],
    };
    const [vk, code, text] = KEYS[key];
    const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.shift ? 8 : 0);
    const name = key.length === 1 && mods.shift ? key.toUpperCase() : key;
    const base = { key: name, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    const withText = text && !mods.ctrl && !mods.alt;
    await this.send('Input.dispatchKeyEvent', { ...base, type: withText ? 'keyDown' : 'rawKeyDown', ...(withText ? { text, unmodifiedText: text } : {}) });
    await this.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
  }
  type(text) { return this.send('Input.insertText', { text }); }
  async point(selector, dx, dy) {
    return this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect(); return [r.x + ${dx == null ? 'r.width / 2' : dx}, r.y + ${dy == null ? 'r.height / 2' : dy}]; })()`);
  }
  async click(selector, dx, dy) {
    const [x, y] = await this.point(selector, dx, dy);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  }
  /** A real double-click: two press/release pairs, the second with clickCount 2. */
  async dblclick(selector, dx, dy) {
    const [x, y] = await this.point(selector, dx, dy);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount });
      }
    }
  }
  list(mode = 'work') {
    return this.eval(`window.app.state().day.lists.${mode}.map(i => [i.level, i.text, i.done, i.tags.join(',')])`);
  }
  focused() {
    return this.eval(`(() => { const t = document.activeElement; return t && t.classList.contains('text') ? [t.value, t.selectionStart] : null; })()`);
  }
  async shot(name) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(SHOTS, name), Buffer.from(data, 'base64'));
  }
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const chrome = await startChrome();
  let page;
  try {
    const target = await (await fetch(`http://127.0.0.1:${chrome.port}/json/new?about:blank`, { method: 'PUT' })).json();
    page = new Page(target.webSocketDebuggerUrl);
    await page.open();
    await page.send('Runtime.enable');
    await page.send('Page.enable');

    // ---- typing a day from scratch
    await page.load(`?today=${TODAY}`);
    assert.deepEqual(await page.eval('document.getElementById("title").textContent'), 'November 26th');
    assert.deepEqual(await page.eval('document.getElementById("eyebrow").textContent'), 'Work \u00b7 Thursday');
    await page.type('Write notes'); await page.key('Enter');
    await page.type('Release checklist'); await page.key('Enter');
    await page.key('Tab');
    await page.type('run the test suite'); await page.key('Enter');
    await page.type('email ops'); await page.key('Enter');
    await page.key('Tab', { shift: true });
    await page.type('Alerts -> what to do?'); await page.key('Enter');
    await page.type('Old report'); await page.key('Enter');
    await page.type('Schedule team review');
    assert.deepEqual((await page.list()).map((r) => r.slice(0, 2)), [
      [0, 'Write notes'], [0, 'Release checklist'], [1, 'run the test suite'], [1, 'email ops'],
      [0, 'Alerts -> what to do?'], [0, 'Old report'], [0, 'Schedule team review'],
    ]);

    // Enter on an empty sub-point outdents it, like Google Docs
    await page.key('Enter'); await page.key('Tab'); await page.key('Enter');
    assert.deepEqual((await page.list()).at(-1).slice(0, 2), [0, '']);
    await page.key('Backspace');
    assert.equal((await page.list()).length, 7, 'Backspace on the empty last line removes it');
    assert.deepEqual(await page.focused(), ['Schedule team review', 20]);

    // arrows move between lines; Ctrl+Enter marks done (and checks sub-points)
    for (let i = 0; i < 6; i++) await page.key('ArrowUp');
    assert.deepEqual((await page.focused())[0], 'Write notes');
    await page.key('Enter', { ctrl: true });
    await page.key('ArrowDown');
    await page.key('Enter', { ctrl: true });
    let rows = await page.list();
    assert.deepEqual(rows.slice(0, 4).map((r) => r[2]), [true, true, true, true]);
    const strikeAnimations = () => page.eval(`document.getAnimations().filter(a => a.transitionProperty === 'clip-path').length`);
    assert.ok(await strikeAnimations() >= 3, 'the strike animates on the parent and its sub-points');
    await page.eval(`Promise.all(document.getAnimations().map(a => a.finished.catch(() => {})))`); // however slow the machine is
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('.item.done .strike')].map(s => getComputedStyle(s).clipPath)`),
      ['inset(0px)', 'inset(0px)', 'inset(0px)', 'inset(0px)'], 'done lines end fully struck');
    assert.equal(await page.eval(`getComputedStyle(document.querySelector('.item.done .strike')).textDecorationLine`), 'line-through');
    await page.key('Enter', { ctrl: true });
    rows = await page.list();
    assert.deepEqual(rows.slice(1, 4).map((r) => r[2]), [false, true, true], 'unchecking leaves sub-points');
    assert.equal(await page.eval(`document.querySelector('.item:nth-child(2)').className`), 'item unstriking', 'the strike wipes away');
    assert.ok(await strikeAnimations() >= 1);

    // checking the last open sub-point completes the parent; unchecking one reopens it
    await page.key('ArrowDown');
    await page.key('Enter', { ctrl: true });
    assert.deepEqual((await page.list()).slice(1, 4).map((r) => r[2]), [false, false, true]);
    await page.key('Enter', { ctrl: true });
    assert.deepEqual((await page.list()).slice(1, 4).map((r) => r[2]), [true, true, true], 'parent completed');
    await page.click('.item:nth-child(4) .check');
    assert.deepEqual((await page.list()).slice(1, 4).map((r) => r[2]), [false, true, false], 'parent reopened');
    await page.click('.item:nth-child(4) .check');
    await page.key('ArrowUp');
    await page.key('Enter', { ctrl: true });
    assert.deepEqual((await page.list()).slice(1, 4).map((r) => r[2]), [false, true, true]);

    // Ctrl+D drops; the ring ignores dropped tasks
    for (let i = 0; i < 4; i++) await page.key('ArrowDown');
    assert.deepEqual((await page.focused())[0], 'Old report');
    await page.key('d', { ctrl: true });
    assert.deepEqual((await page.list())[5][3], 'dropped');
    assert.equal(await page.eval('document.getElementById("pct").textContent'), '50'); // 3 of 6
    assert.equal(await page.eval('document.getElementById("stat-dropped").textContent'), '01');

    // undo / redo
    await page.key('z', { ctrl: true });
    assert.equal((await page.list())[5][3], '');
    await page.key('z', { ctrl: true, shift: true });
    assert.equal((await page.list())[5][3], 'dropped');

    // Backspace at the start of a sub-point outdents it; undo puts it back
    await page.key('ArrowUp'); await page.key('ArrowUp');
    assert.deepEqual(await page.focused(), ['email ops', 9]);
    await page.key('Home');
    await page.key('Backspace');
    assert.deepEqual((await page.list())[3].slice(0, 2), [0, 'email ops']);
    await page.key('z', { ctrl: true });
    assert.deepEqual((await page.list())[3].slice(0, 2), [1, 'email ops']);

    // split in the middle, join back with Backspace
    await page.eval(`(() => { const t = [...document.querySelectorAll('.text')].at(-1); t.focus(); t.setSelectionRange(9, 9); })()`);
    await page.key('Enter');
    assert.deepEqual((await page.list()).slice(-2).map((r) => r[1]), ['Schedule ', 'team review']);
    await page.key('Backspace');
    assert.deepEqual((await page.list()).at(-1)[1], 'Schedule team review');
    assert.deepEqual(await page.focused(), ['Schedule team review', 9]);

    // typing in the middle, then undo restores the words in one step
    await page.type('urgent ');
    assert.equal((await page.list()).at(-1)[1], 'Schedule urgent team review');
    await page.key('z', { ctrl: true });
    assert.equal((await page.list()).at(-1)[1], 'Schedule team review');

    // Alt+Shift+Up moves a line above its sibling
    await page.key('ArrowUp', { alt: true, shift: true });
    assert.deepEqual((await page.list()).slice(-2).map((r) => r[1]), ['Schedule team review', 'Old report']);

    // multi-line paste
    await page.eval(`(() => { const t = [...document.querySelectorAll('.text')].at(-1); t.focus(); t.setSelectionRange(t.value.length, t.value.length);
      const dt = new DataTransfer(); dt.setData('text/plain', '\\n- [ ] one\\n  - [x] two\\n- three');
      t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    assert.deepEqual((await page.list()).slice(-4).map((r) => r.slice(0, 3)), [
      [0, 'Old report', false], [0, 'one', false], [1, 'two', true], [0, 'three', false],
    ]);

    // tag menu: "+" opens it, typing a new tag adds it
    await page.click('.item:nth-child(2) .add-tag');
    assert.equal(await page.eval('document.getElementById("popover").hidden'), false);
    await page.type('Blocked'); await page.key('Enter');
    assert.equal((await page.list())[1][3], 'blocked');
    assert.equal(await page.eval('document.getElementById("popover").hidden'), true);
    assert.deepEqual((await page.focused())[0], 'three', 'the caret goes back where it was');

    // saving reached the (stand-in) bridge
    await sleep(700);
    const saved = await page.eval(`window.__standIn.days['${TODAY}'].lists.work.map(i => i.text)`);
    assert.deepEqual(saved, (await page.list()).map((r) => r[1]));

    // personal switch keeps the lists apart
    await page.click('#mode-toggle');
    assert.equal(await page.eval('document.getElementById("eyebrow").textContent'), 'Personal \u00b7 Thursday');
    assert.equal(await page.eval('document.getElementById("stat-remind").textContent'), 'Off');
    await page.type('Gym');
    assert.deepEqual(await page.list('personal'), [[0, 'Gym', false, '']]);
    await page.click('#mode-work');
    assert.equal((await page.list()).length, 10);

    // calendar: today is selected and marked as having tasks; other dates open their own day
    const cell = (iso) => `.cal-day[data-date="${iso}"]`;
    const classes = (iso) => page.eval(`document.querySelector('${cell(iso)}').className`);
    assert.equal(await page.eval('document.getElementById("cal-month").textContent'), 'November 2026');
    assert.match(await classes(TODAY), /today.*selected.*has/);
    await page.click(cell('2026-11-25'));
    await sleep(100);
    assert.equal(await page.eval('document.getElementById("title").textContent'), 'November 25th');
    assert.deepEqual(await page.list(), [[0, '', false, '']], 'an unused day starts empty');
    assert.match(await classes('2026-11-25'), /selected/);
    await page.type('Plan for the 25th');
    await page.click('#cal-next');
    assert.equal(await page.eval('document.getElementById("cal-month").textContent'), 'December 2026');
    await page.click('#cal-today');
    await sleep(100);
    assert.equal(await page.eval('document.getElementById("title").textContent'), 'November 26th');
    assert.equal((await page.list()).length, 10, "today's list is back");
    assert.match(await classes('2026-11-25'), /has/, 'the 25th now shows a dot');
    assert.deepEqual(await page.eval(`window.__standIn.days['2026-11-25'].lists.work.map(i => i.text)`), ['Plan for the 25th']);

    // text size: tasks, the open note and sticky text; 100% is the normal size (tasks at 15px x 1.1)
    const fontSize = (sel) => page.eval(`parseFloat(getComputedStyle(document.querySelector('${sel}')).fontSize)`);
    const zoom = () => page.eval('window.app.state().settings.appearance.text_zoom');
    const near = (a, b) => Math.abs(a - b) < 0.02;
    assert.equal(await zoom(), 1);
    const before = { task: await fontSize('.item .text'), cal: await fontSize('.cal-day'), note: await fontSize('#notes-editor'),
      tile: await fontSize('#note-list .tile') };
    assert.ok(near(before.task, 16.5), 'tasks at 100% are the old 110% size: ' + before.task);
    assert.ok(near(before.note, 13), 'note text at 100%: ' + before.note);
    await page.key('=', { ctrl: true });
    await page.key('=', { ctrl: true });
    assert.equal(await zoom(), 1.25);
    assert.equal(await page.eval('document.getElementById("status").textContent'), 'Text 125%');
    assert.ok(near(await fontSize('.item .text'), 16.5 * 1.25), 'task text grew');
    assert.ok(near(await fontSize('#notes-editor'), 13 * 1.25), 'note text grew');
    assert.equal(await fontSize('.cal-day'), before.cal, 'calendar unchanged');
    assert.equal(await fontSize('#note-list .tile'), before.tile, 'note tiles unchanged');
    await page.key('-', { ctrl: true });
    assert.equal(await page.eval('window.__standIn.settings.appearance.text_zoom'), 1.1);
    await page.key('0', { ctrl: true });
    assert.equal(await zoom(), 1, 'Ctrl 0 goes back to 100%');

    // notes: the day's rough notes, and saved notes shown as tiles
    const noteText = () => page.eval('document.getElementById("notes-editor").innerText.trim()');
    const tiles = () => page.eval(`[...document.querySelectorAll('#note-list .tile')].map(t => (t.classList.contains('open') ? '>' : '') + (t.dataset.action || t.textContent))`);
    assert.deepEqual(await tiles(), ['>Rough notes', 'add']);
    await page.click('#notes-editor');
    await page.type('Call vendor at');
    await page.key('b', { ctrl: true });
    await page.type(' 4pm');
    await page.key('b', { ctrl: true });
    await page.key('i', { ctrl: true });
    await page.type(' maybe');
    assert.equal(await page.eval('document.getElementById("note-italic").getAttribute("aria-pressed")'), 'true');
    await sleep(600);
    assert.match(await page.eval(`window.__standIn.days['${TODAY}'].notes`), /^Call vendor at<b> 4pm<\/b><i> maybe<\/i>$/);

    // + makes a tile with its title field active; Enter moves on to the note
    await page.click('#note-list .tile.add');
    assert.equal(await page.eval('document.activeElement.className'), 'tile-input');
    assert.equal(await noteText(), '', 'a new note starts empty');
    await page.type('Team links');
    await page.key('Enter');
    assert.equal(await page.eval('document.activeElement.id'), 'notes-editor');
    await page.type('wiki and dashboards');
    await sleep(600);
    assert.deepEqual(await tiles(), ['Rough notes', '>Team links', 'add']);
    assert.equal(await page.eval('document.getElementById("note-name").textContent'), 'Team links');
    let stored = await page.eval('window.__standIn.notes.map(n => [n.title, n.html])');
    assert.deepEqual(stored, [['Team links', 'wiki and dashboards']]);

    // an untouched new tile disappears when you leave it
    await page.click('#note-list .tile.add');
    await page.click('#note-list .tile[data-note="rough"]');
    assert.deepEqual(await tiles(), ['>Rough notes', 'Team links', 'add']);

    // saved notes stay open across days; rough notes are per day
    await page.click('#note-list .tile:nth-child(2)');
    await page.click(cell('2026-11-25'));
    await sleep(150);
    assert.equal(await noteText(), 'wiki and dashboards', 'a saved note stays open when the day changes');
    await page.click('#note-list .tile[data-note="rough"]');
    assert.equal(await noteText(), '', 'the 25th has its own (empty) rough notes');
    await page.click('#cal-today');
    await sleep(150);
    assert.equal(await noteText(), 'Call vendor at 4pm maybe');

    // double-click renames; Escape keeps the old title
    const second = '#note-list .tile:nth-child(2)';
    const box = await page.eval(`(() => { const r = document.querySelector('${second}').getBoundingClientRect(); return [r.x + 20, r.y + r.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x: box[0], y: box[1], button: 'left', clickCount: 1 });
    }
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, x: box[0], y: box[1], button: 'left', clickCount: 2 });
    }
    assert.equal(await page.eval('document.activeElement.className'), 'tile-input', 'double-click opens the title field');
    await page.type('Team');
    await page.key('Escape');
    assert.deepEqual(await tiles(), ['Rough notes', '>Team links', 'add']);
    await page.eval(`document.querySelector('${second}').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
    await page.eval(`document.querySelector('.tile-input').select()`);
    await page.type('Links');
    await page.key('Enter');
    await sleep(600);
    assert.deepEqual(await tiles(), ['Rough notes', '>Links', 'add']);
    stored = await page.eval('window.__standIn.notes.map(n => [n.title, n.html])');
    assert.deepEqual(stored, [['Links', 'wiki and dashboards']], 'renaming keeps the text');

    // copy puts the open note on the clipboard as plain text
    await page.click('#note-copy');
    await sleep(100);
    assert.equal(await page.eval('document.getElementById("status").textContent'), 'Copied');

    // delete needs a second click
    await page.click('#note-delete');
    assert.equal(await page.eval('document.getElementById("note-delete").textContent'), 'Confirm');
    assert.equal((await page.eval('window.__standIn.notes')).length, 1, 'one click does not delete');
    await page.click('#note-delete');
    await sleep(100);
    assert.deepEqual(await tiles(), ['>Rough notes', 'add']);
    assert.deepEqual(await page.eval('window.__standIn.notes'), []);
    assert.equal(await page.eval('document.getElementById("note-delete").hidden'), true, 'rough notes cannot be deleted');

    // ---- sticky board
    const stickies = () => page.eval(`[...document.querySelectorAll('#board-grid .sticky:not(.add)')].map(c => c.querySelector('.sticky-text').innerText)`);
    const boardStored = () => page.eval('(window.__standIn.stickies || []).map(s => s.text)');
    const editing = () => page.eval(`(() => { const c = document.querySelector('#board-grid .sticky.editing'); return c ? c.dataset.id : null; })()`);
    assert.deepEqual(await stickies(), []);

    // + adds a note with the cursor in it; Esc stops editing and it is saved
    await page.click('#board-grid .sticky.add');
    assert.ok(await editing(), 'the new note is in edit mode');
    assert.equal(await page.eval('document.activeElement.className'), 'sticky-text');
    await page.type('Call the vendor');
    await page.key('Escape');
    assert.equal(await editing(), null);
    assert.equal(await page.eval('document.activeElement.classList.contains("sticky")'), true, 'focus stays on the note');
    await sleep(600);
    assert.deepEqual(await boardStored(), ['Call the vendor']);

    // a new note left empty disappears; a single click does not edit
    await page.click('#board-grid .sticky.add');
    await page.click('#title');
    assert.deepEqual(await stickies(), ['Call the vendor'], 'the empty new note is gone');
    await page.click('#board-grid .sticky:first-child', 40, 30);
    assert.equal(await editing(), null, 'one click does not start editing');

    // double-click edits in place
    await page.dblclick('#board-grid .sticky:first-child .sticky-text', 30, 24);
    assert.ok(await editing(), 'double-click starts editing');
    await page.key('End', { ctrl: true }); // end of the note, not of its first wrapped line
    await page.type(' today');
    await page.click('#title');
    await sleep(600);
    assert.deepEqual(await boardStored(), ['Call the vendor today']);

    // multi-line text and plain-text paste; the note keeps its size
    await page.click('#board-grid .sticky.add');
    for (let i = 1; i <= 9; i++) { await page.type(`line ${i}`); await page.key('Enter'); }
    await page.eval(`(() => { const dt = new DataTransfer(); dt.setData('text/html', '<b style="color:red">bold</b>'); dt.setData('text/plain', 'pasted');
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    assert.doesNotMatch(await page.eval('document.activeElement.innerHTML'), /<b|style/, 'paste is plain text');
    const noteSize = await page.eval(`(() => { const g = document.getElementById('board-grid'); const c = g.querySelector('.sticky.editing');
      return [c.offsetHeight, parseFloat(getComputedStyle(g).gridAutoRows)]; })()`);
    assert.equal(noteSize[0], noteSize[1], 'a long note does not grow');
    await page.key('Escape');
    await sleep(600);
    const savedBoard = await boardStored();
    assert.equal(savedBoard.length, 2);
    assert.match(savedBoard[1], /^line 1\nline 2\n[\s\S]*line 9\npasted$/, 'line breaks are kept, trailing space trimmed');

    // the x removes at once, with Undo
    await page.click('#board-grid .sticky:first-child .sticky-x');
    assert.deepEqual((await stickies()).length, 1);
    assert.match(await page.eval('document.getElementById("status").textContent'), /^Note removed/);
    await sleep(100);
    assert.equal((await boardStored()).length, 1, 'removal is saved straight away');
    await page.click('#status .status-action');
    assert.deepEqual((await stickies())[0], 'Call the vendor today', 'Undo puts it back in its place');
    await sleep(100);
    assert.deepEqual((await boardStored())[0], 'Call the vendor today');

    // the same notes on every day; the board scrolls once it is full
    await page.click(cell('2026-11-25'));
    await sleep(150);
    assert.equal((await stickies()).length, 2, 'sticky notes do not change with the day');
    await page.click('#cal-today');
    for (let i = 0; i < 8; i++) { await page.click('#board-grid .sticky.add'); await page.type(`note ${i}`); await page.key('Escape'); }
    assert.equal(await page.eval(`(() => { const g = document.getElementById('board-grid'); return g.scrollHeight > g.clientHeight; })()`), true, 'the board scrolls');
    assert.equal(await page.eval(`(() => { const g = document.getElementById('board-grid'); const r = g.lastElementChild.getBoundingClientRect(), b = g.getBoundingClientRect(); return r.bottom <= b.bottom + 1; })()`), true, 'a new note scrolls into view');
    await sleep(600);
    assert.equal((await boardStored()).length, 10);

    // the text size changes sticky text, not the card
    const card = () => page.eval(`(() => { const c = document.querySelector('#board-grid .sticky:not(.add)');
      return [c.offsetHeight, parseFloat(getComputedStyle(c.querySelector('.sticky-text')).fontSize)]; })()`);
    const [cardH, stickyFont] = await card();
    assert.ok(near(stickyFont, 12.5));
    await page.key('=', { ctrl: true });
    await page.key('=', { ctrl: true });
    const [cardH2, stickyFont2] = await card();
    assert.equal(cardH2, cardH, 'cards keep their size');
    assert.ok(near(stickyFont2, 12.5 * 1.25), 'sticky text grew: ' + stickyFont2);
    await page.key('0', { ctrl: true });

    // keyboard: Enter on a focused note edits it
    await page.eval(`document.querySelector('#board-grid .sticky:first-child').focus()`);
    await page.key('Enter');
    assert.ok(await editing(), 'Enter starts editing');
    await page.key('Escape');

    // at the maximized size the three parts are equal, the calendar fits, and the + tiles show
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1130, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const layout = await page.eval(`(() => {
      const parts = ['.top-row', '.notes', '.board'].map(s => document.querySelector('.right > ' + s).getBoundingClientRect());
      const cal = document.querySelector('.calendar').getBoundingClientRect();
      const list = document.getElementById('note-list').getBoundingClientRect(), add = document.querySelector('#note-list .tile.add').getBoundingClientRect();
      return { heights: parts.map(p => Math.round(p.height)), calendarInside: cal.top >= parts[0].top && cal.bottom <= parts[0].bottom + 1,
        addVisible: add.bottom <= list.bottom + 1, rightScrolls: document.querySelector('.right').scrollHeight > document.querySelector('.right').clientHeight };
    })()`);
    assert.ok(Math.max(...layout.heights) - Math.min(...layout.heights) <= 1, 'three equal parts: ' + layout.heights);
    assert.deepEqual([layout.calendarInside, layout.addVisible, layout.rightScrolls], [true, true, false]);
    await page.send('Emulation.clearDeviceMetricsOverride');
    await sleep(200);
    await page.click('#note-wrap');
    assert.equal(await page.eval('document.getElementById("notes-editor").classList.contains("nowrap")'), true);
    assert.equal(await page.eval('window.__standIn.settings.notes.wrap'), false);
    // with Wrap off, a long line scrolls inside the note only; the rest of the right half stays put
    await page.eval(`(() => { const ed = document.getElementById('notes-editor'); ed.focus();
      const sel = getSelection(); sel.selectAllChildren(ed); sel.collapseToEnd(); })()`);
    await page.type(' ' + 'a-very-long-unbroken-command-line-'.repeat(12));
    const overflow = await page.eval(`(() => { const r = document.querySelector('.right'), ed = document.getElementById('notes-editor');
      return { panel: r.scrollWidth - r.clientWidth, editor: ed.scrollWidth > ed.clientWidth,
        switchVisible: document.getElementById('mode-personal').getBoundingClientRect().right <= r.getBoundingClientRect().right }; })()`);
    assert.deepEqual(overflow, { panel: 0, editor: true, switchVisible: true }, 'only the note scrolls sideways');
    await page.click('#note-wrap');
    assert.equal(await page.eval(`(() => { const ed = document.getElementById('notes-editor'); return ed.scrollWidth > ed.clientWidth; })()`), false,
      'with Wrap on there is no sideways scroll');
    await page.click('#note-wrap');
    await page.eval(`(() => { const ed = document.getElementById('notes-editor'); ed.focus();
      const dt = new DataTransfer(); dt.setData('text/html', '<h1 style="color:red">Big</h1><script>x()</script>'); dt.setData('text/plain', ' pasted');
      ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
    assert.doesNotMatch(await page.eval('document.getElementById("notes-editor").innerHTML'), /h1|script|style/, 'paste is plain text');
    await page.eval(`window.app.state().day.notes = '<img src=x onerror="window.__xss=1">ok<b>b</b>'`);
    await page.click(cell('2026-11-25'));
    await page.click('#cal-today');
    await sleep(150);
    assert.equal(await page.eval('window.__xss'), undefined, 'stored notes are cleaned before display');

    // drawer: theme switch
    await page.click('#menu-btn');
    await sleep(350);
    assert.equal(await page.eval('document.getElementById("drawer").classList.contains("open")'), true);
    await page.click('#theme button[data-theme="light"]');
    assert.equal(await page.eval('document.documentElement.dataset.theme'), 'light');
    assert.equal(await page.eval('window.__standIn.settings.appearance.theme'), 'light');
    await page.click('#theme button[data-theme="dark"]');
    assert.equal(await page.eval('document.documentElement.dataset.theme'), 'dark');
    assert.equal(await page.eval('document.getElementById("accent-name").textContent'), 'Prussian green (system)');
    await page.click('#accents .swatch[data-accent="blue"]');
    assert.equal(await page.eval('window.__standIn.settings.appearance.accent'), 'blue');
    assert.equal(await page.eval('getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()'), '#0073E5');
    await sleep(350); // the ring fades to the new colour
    assert.equal(await page.eval('getComputedStyle(document.getElementById("ring-bar")).stroke'), 'rgb(0, 115, 229)');
    await page.click('#accents .swatch[data-accent="mono"]');
    assert.equal(await page.eval('document.documentElement.classList.contains("mono")'), true);
    await page.key('Escape');
    assert.equal(await page.eval('document.getElementById("drawer").classList.contains("open")'), false);

    // ---- screenshots with sample data
    await page.load(`?demo=sample&today=${TODAY}`);
    await sleep(600);
    await page.shot('1-main.png');
    await page.eval(`document.querySelectorAll('.text')[1].focus()`);
    await page.click('.item:nth-child(2) .add-tag');
    await sleep(100);
    await page.shot('2-tags.png');
    await page.key('Escape');
    await page.click('#menu-btn');
    await sleep(500);
    await page.shot('3-drawer.png');
    await page.key('Escape');
    await page.click('#mode-toggle');
    await sleep(600);
    await page.shot('4-personal.png');
    await page.click('.cal-day[data-date="2026-11-12"]');
    await page.click('#mode-work');
    await sleep(600);
    await page.shot('5-other-day.png');
    await page.load(`?demo=sample&today=${TODAY}&theme=light`);
    await sleep(600);
    await page.shot('6-light.png');
    await page.load(`?today=${TODAY}`);
    await sleep(600);
    await page.shot('7-empty.png');

    assert.deepEqual(page.errors, [], 'no errors in the page');
    console.log(`ui e2e: all checks passed; screenshots in ${SHOTS}`);
  } finally {
    chrome.proc.kill();
    await sleep(200);
    rmSync(chrome.profile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
