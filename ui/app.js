/*
 * Daily Planner: UI controller. Renders the day, handles Google Docs style list
 * editing (Enter, Tab, Shift+Tab, Backspace...), tags, the menu drawer, and
 * saves through window.Bridge.
 */
(function () {
  'use strict';

  const M = window.Model;
  const bridge = window.Bridge;

  const SAVE_DELAY = 400;
  const TYPING_GAP = 1000;
  const HISTORY_LIMIT = 200;
  const RING_LENGTH = 2 * Math.PI * 54;
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const CHECK_SVG = '<svg viewBox="0 0 12 12" aria-hidden="true"><path class="tick" d="M2.6 6.2 4.9 8.5 9.4 3.6"/><path class="dash" d="M3 6h6"/></svg>';

  const WEEKDAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
  // Text size (Ctrl + / Ctrl -): the task list, the open note and sticky-note text. Calendar, progress
  // and the note tiles keep their size. 100% is the normal size; Ctrl 0 goes back to it.
  const ZOOM_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
  const ZOOM_DEFAULT = 1;
  const TASK_BASE = 1.1; // at 100% the task list is drawn at 1.1x its base sizes (the old 110%)
  // Ubuntu's accent colours (Yaru); keep in step with ACCENT_COLORS in daily_planner/app.py.
  const ACCENTS = [
    ['mono', 'Mono', null], ['orange', 'Orange', '#E95420'], ['bark', 'Bark', '#787859'], ['sage', 'Sage', '#657B69'],
    ['olive', 'Olive', '#4B8501'], ['viridian', 'Viridian', '#03875B'], ['prussiangreen', 'Prussian green', '#308280'],
    ['blue', 'Blue', '#0073E5'], ['purple', 'Purple', '#7764D8'], ['magenta', 'Magenta', '#B34CB3'], ['red', 'Red', '#DA3450'],
  ];
  const NOTE_TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', BR: 'br', DIV: 'div', P: 'div' };

  const $ = (id) => document.getElementById(id);
  const ui = {
    left: $('left'), list: $('list'), filler: $('filler'), title: $('title'), eyebrow: $('eyebrow'),
    menuBtn: $('menu-btn'), closeBtn: $('close-btn'), drawer: $('drawer'), scrim: $('scrim'),
    every: $('every'), from: $('from'), to: $('to'), nextReminder: $('next-reminder'),
    sendNow: $('send-now'), dataDir: $('data-dir'), openData: $('open-data'),
    theme: $('theme'), zoom: $('zoom'), zoomValue: $('zoom-value'), accents: $('accents'), accentName: $('accent-name'),
    notesEditor: $('notes-editor'), noteList: $('note-list'), noteName: $('note-name'),
    noteWrap: $('note-wrap'), noteBold: $('note-bold'), noteItalic: $('note-italic'), noteCopy: $('note-copy'), noteDelete: $('note-delete'),
    boardGrid: $('board-grid'),
    workBtn: $('mode-work'), personalBtn: $('mode-personal'), toggle: $('mode-toggle'),
    calMonth: $('cal-month'), calPrev: $('cal-prev'), calNext: $('cal-next'), calToday: $('cal-today'),
    calWeekdays: $('cal-weekdays'), calGrid: $('cal-grid'),
    pct: $('pct'), bar: $('ring-bar'), statDone: $('stat-done'), statOpen: $('stat-open'), statDropped: $('stat-dropped'),
    statRemind: $('stat-remind'), statRemindLabel: $('stat-remind-label'), status: $('status'),
    popover: $('popover'), popoverList: $('popover-list'), popoverInput: $('popover-input'),
  };

  const state = {
    ready: false,
    today: null,
    date: null,
    mode: 'work',
    day: null,
    settings: null,
    reminder: null,
    days: [],
    tags: [],
    history: {},
    typing: null,
    beforeInput: null,
    lastFocus: null,
    dirty: false,
    saveTimer: null,
    saving: Promise.resolve(),
    popover: null,
    drawerOpen: false,
    drawerReturn: null,
    month: null, // { year, month } shown in the calendar
    calendarKey: '',
    statusTimer: null,
    systemAccent: 'orange',
    notes: [],            // saved notes: { id, title, html, draft? }
    openNote: null,       // null = the day's rough notes
    editingTitle: null,   // id of the tile whose title field is shown
    editorTarget: null,
    editorDirty: false,
    editorTimer: null,
    noteTimers: {},
    noteSaving: Promise.resolve(),
    deleteTimer: null,
    stickies: [],         // sticky notes: { id, text, fresh? } in board order
    editingSticky: null,  // id of the note being edited
    stickyDirty: false,
    stickyTimer: null,
    stickySaving: Promise.resolve(),
  };

  // ---------------------------------------------------------------- helpers

  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayISO = () => isoOf(new Date());
  function parseISO(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  function ordinal(n) {
    const suffix = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (suffix[(v - 20) % 10] || suffix[v] || suffix[0]);
  }
  function formatTitle(iso) {
    const d = parseISO(iso);
    const text = `${MONTHS[d.getMonth()]} ${ordinal(d.getDate())}`;
    return d.getFullYear() === new Date().getFullYear() ? text : `${text}, ${d.getFullYear()}`;
  }
  function node(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  const items = () => state.day.lists[state.mode];
  const setItems = (next) => { state.day.lists[state.mode] = next; };
  const findItem = (id) => items()[M.indexOf(items(), id)];
  const rowFor = (id) => ui.list.querySelector(`.item[data-id="${CSS.escape(id)}"]`);
  const textFor = (id) => { const row = rowFor(id); return row ? row.querySelector('.text') : null; };

  function ensureItems() {
    for (const name of ['work', 'personal']) {
      if (!Array.isArray(state.day.lists[name])) state.day.lists[name] = [];
      if (!state.day.lists[name].length) state.day.lists[name].push(M.newItem());
    }
  }

  /** Text in the top-right status slot; with `ms` it clears itself. */
  /** Text in the top-right status slot. With `ms` it clears itself; `action` adds a button (e.g. Undo). */
  function showStatus(text, ms, action) {
    clearTimeout(state.statusTimer);
    ui.status.replaceChildren(document.createTextNode(text || ''));
    if (action) {
      const b = node('button', 'link status-action', action.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        clearTimeout(state.statusTimer);
        ui.status.replaceChildren();
        action.run();
      });
      ui.status.appendChild(b);
    }
    if (ms) state.statusTimer = setTimeout(() => ui.status.replaceChildren(), ms);
  }

  // ---------------------------------------------------------------- rendering

  function renderAll() {
    renderHeader();
    renderSwitch();
    renderList();
    renderStats();
    renderCalendar();
    if (state.drawerOpen) renderSettings();
  }

  function renderHeader() {
    const d = parseISO(state.date);
    ui.eyebrow.textContent = `${state.mode === 'work' ? 'Work' : 'Personal'} \u00b7 ${WEEKDAYS[d.getDay()]}`;
    ui.title.textContent = formatTitle(state.date);
  }

  // ---------------------------------------------------------------- calendar

  /** Counts for a date in the current list: live for the open day, from disk for the rest. */
  function countsFor(iso) {
    if (iso === state.date) return M.stats(items());
    const day = state.days.find((d) => d.date === iso);
    return day ? day[state.mode] : null;
  }

  function renderCalendar() {
    if (!state.month) return;
    const { year, month } = state.month;
    ui.calMonth.textContent = `${MONTHS[month]} ${year}`;
    ui.calWeekdays.replaceChildren(...WEEKDAY_LETTERS.map((l) => node('span', null, l)));

    const frag = document.createDocumentFragment();
    const first = new Date(year, month, 1).getDay(); // weeks start on Sunday
    for (let i = 0; i < first; i++) frag.appendChild(node('span', 'cal-blank'));
    const days = new Date(year, month + 1, 0).getDate();
    for (let d = 1; d <= days; d++) {
      const iso = `${year}-${pad(month + 1)}-${pad(d)}`;
      const counts = countsFor(iso);
      const cell = node('button', 'cal-day');
      cell.type = 'button';
      cell.dataset.date = iso;
      const weekday = (first + d - 1) % 7;
      cell.classList.toggle('weekend', weekday === 0 || weekday === 6);
      cell.classList.toggle('today', iso === state.today);
      cell.classList.toggle('selected', iso === state.date);
      cell.classList.toggle('has', !!counts && counts.total + counts.dropped > 0);
      cell.classList.toggle('complete', !!counts && counts.total > 0 && counts.open === 0);
      cell.setAttribute('aria-label', `${MONTHS[month]} ${d}${counts && counts.total ? `, ${counts.done} of ${counts.total} done` : ''}`);
      cell.appendChild(node('span', null, String(d)));
      frag.appendChild(cell);
    }
    ui.calGrid.replaceChildren(frag);
    state.calendarKey = calendarKey();
    const t = parseISO(state.today);
    ui.calToday.classList.toggle('current', state.date === state.today && year === t.getFullYear() && month === t.getMonth());
  }

  /** What the open day's calendar cell shows; re-render only when it changes. */
  function calendarKey() {
    const s = M.stats(items());
    return `${state.date}|${state.mode}|${s.total + s.dropped > 0}|${s.total > 0 && s.open === 0}`;
  }

  function showMonth(iso) {
    const d = parseISO(iso);
    state.month = { year: d.getFullYear(), month: d.getMonth() };
  }

  function stepMonth(delta) {
    const d = new Date(state.month.year, state.month.month + delta, 1);
    state.month = { year: d.getFullYear(), month: d.getMonth() };
    renderCalendar();
  }

  async function refreshOverview() {
    try {
      const r = await bridge.call('overview');
      state.days = r.days;
      state.tags = r.tags;
      renderCalendar();
    } catch (err) {
      console.error(err);
    }
  }

  function renderSwitch() {
    const personal = state.mode === 'personal';
    ui.toggle.setAttribute('aria-checked', String(personal));
    ui.workBtn.classList.toggle('on', !personal);
    ui.personalBtn.classList.toggle('on', personal);
  }

  function renderList() {
    const list = items();
    const dropped = M.droppedFlags(list);
    const lone = list.length === 1 && list[0].text === '';
    // Rows whose done/dropped state changed are put back in their old state for one frame,
    // then switched, so the strike (and the dimming) animates instead of just appearing.
    const before = new Map();
    for (const row of ui.list.children) before.set(row.dataset.id, rowState(row));
    const changed = [];
    const frag = document.createDocumentFragment();
    list.forEach((it, i) => {
      const row = renderItem(it, dropped[i], lone);
      const old = before.get(it.id);
      const now = rowState(row);
      if (old && isStruck(old) !== isStruck(now)) {
        STATE_CLASSES.forEach((c) => row.classList.toggle(c, old.indexOf(c) !== -1));
        changed.push([row, now, isStruck(old)]);
      }
      frag.appendChild(row);
    });
    ui.list.replaceChildren(frag);
    autosizeAll();
    if (changed.length) {
      void ui.list.offsetWidth; // commit the old state before switching
      for (const [row, now, wasStruck] of changed) {
        STATE_CLASSES.forEach((c) => row.classList.toggle(c, now.indexOf(c) !== -1));
        row.classList.toggle('unstriking', wasStruck); // the line wipes away from left to right
      }
    }
  }

  function renderItem(it, dropped, lone) {
    const row = node('li', 'item');
    row.dataset.id = it.id;
    row.dataset.level = String(it.level);
    const ownDrop = it.tags.indexOf(M.DROPPED) !== -1;
    row.classList.toggle('done', it.done && !dropped);
    row.classList.toggle('dropped', dropped);
    row.classList.toggle('inherited', dropped && !ownDrop);

    const check = node('button', 'check');
    check.type = 'button';
    check.tabIndex = -1;
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-checked', String(it.done && !dropped));
    check.setAttribute('aria-label', dropped ? (ownDrop ? 'Dropped, click to restore' : 'Dropped') : 'Done');
    check.innerHTML = CHECK_SVG; // static markup, no user text

    const text = node('textarea', 'text');
    text.rows = 1;
    text.spellcheck = false;
    text.value = it.text;
    text.setAttribute('aria-label', 'Task');
    if (lone) text.placeholder = state.mode === 'work' ? 'Add a task' : 'Add something personal';
    // The strike line is drawn by a see-through copy of the text laid over it, so it can be
    // revealed from left to right (a text field cannot animate its own line-through).
    const wrap = node('div', 'text-wrap');
    const strike = node('div', 'strike', it.text);
    strike.setAttribute('aria-hidden', 'true');
    wrap.append(text, strike);

    const tags = node('div', 'tags');
    for (const name of it.tags) {
      const tag = node('button', 'tag', name);
      tag.type = 'button';
      tag.tabIndex = -1;
      tags.appendChild(tag);
    }

    const add = node('button', 'add-tag', '+');
    add.type = 'button';
    add.tabIndex = -1;
    add.setAttribute('aria-label', 'Tags');

    row.append(check, wrap, tags, add);
    return row;
  }

  const STATE_CLASSES = ['done', 'dropped', 'inherited'];
  const rowState = (row) => STATE_CLASSES.filter((c) => row.classList.contains(c));
  const isStruck = (classes) => classes.indexOf('done') !== -1 || classes.indexOf('dropped') !== -1;

  function autosize(text) {
    const scroller = ui.left.scrollTop;
    text.style.height = '0px';
    text.style.height = text.scrollHeight + 'px';
    ui.left.scrollTop = scroller;
  }

  function autosizeAll() {
    const scroller = ui.left.scrollTop;
    const texts = Array.from(ui.list.querySelectorAll('.text'));
    texts.forEach((t) => { t.style.height = '0px'; });
    const heights = texts.map((t) => t.scrollHeight);
    texts.forEach((t, i) => { t.style.height = heights[i] + 'px'; });
    ui.left.scrollTop = scroller;
  }

  function renderStats() {
    const s = M.stats(items());
    ui.pct.textContent = String(s.percent);
    ui.bar.style.strokeDasharray = String(RING_LENGTH);
    ui.bar.style.strokeDashoffset = String(RING_LENGTH * (1 - s.percent / 100));
    ui.statDone.textContent = pad(s.done);
    ui.statOpen.textContent = pad(s.open);
    ui.statDropped.textContent = pad(s.dropped);
    if (state.mode === 'personal') {
      ui.statRemindLabel.textContent = 'Reminders';
      ui.statRemind.textContent = 'Off';
    } else {
      ui.statRemindLabel.textContent = 'Next reminder';
      ui.statRemind.textContent = reminderText();
    }
    if (state.month && calendarKey() !== state.calendarKey) renderCalendar();
  }

  function reminderText() {
    const r = state.reminder;
    if (!r || !r.enabled) return 'Off';
    if (!r.scheduled) return 'Not set up';
    if (!r.next) return '\u2013';
    return (r.tomorrow ? 'Tomorrow ' : '') + r.next;
  }

  // ---------------------------------------------------------------- focus

  function currentFocus() {
    const el = document.activeElement;
    if (el && el.classList && el.classList.contains('text') && ui.list.contains(el)) {
      return { id: el.closest('.item').dataset.id, start: el.selectionStart, end: el.selectionEnd };
    }
    return state.lastFocus;
  }

  function focusItem(id, start, end) {
    const text = textFor(id);
    if (!text) return;
    text.focus({ preventScroll: true });
    const len = text.value.length;
    const s = Math.max(0, Math.min(start == null ? len : start, len));
    const e = Math.max(s, Math.min(end == null ? s : end, len));
    text.setSelectionRange(s, e);
    state.lastFocus = { id, start: s, end: e };
    text.closest('.item').scrollIntoView({ block: 'nearest' });
  }

  function focusEnd() {
    const list = items();
    if (list.length) focusItem(list[list.length - 1].id);
  }

  // ---------------------------------------------------------------- history and changes

  function history() {
    const key = state.date + ':' + state.mode;
    return state.history[key] || (state.history[key] = { undo: [], redo: [] });
  }

  function pushHistory(focus) {
    const h = history();
    h.undo.push({ items: M.clone(items()), focus: focus || currentFocus() });
    if (h.undo.length > HISTORY_LIMIT) h.undo.shift();
    h.redo.length = 0;
  }

  function restore(from, to) {
    if (!from.length) return;
    to.push({ items: M.clone(items()), focus: currentFocus() });
    const snap = from.pop();
    setItems(snap.items);
    state.typing = null;
    closePopover(false);
    renderList();
    renderStats();
    scheduleSave();
    if (snap.focus && findItem(snap.focus.id)) focusItem(snap.focus.id, snap.focus.start, snap.focus.end);
    else focusEnd();
  }
  const undo = () => restore(history().undo, history().redo);
  const redo = () => restore(history().redo, history().undo);

  /** Apply a structural change from the model (array, or { items, focus }). */
  function commit(change, focus) {
    if (!change) return false;
    const next = Array.isArray(change) ? change : change.items;
    const where = change.focus ? { id: change.focus.id, start: change.focus.offset, end: change.focus.offset } : focus;
    pushHistory();
    setItems(next);
    state.typing = null;
    renderList();
    renderStats();
    scheduleSave();
    if (where) focusItem(where.id, where.start, where.end);
    return true;
  }

  // ---------------------------------------------------------------- notes

  // The editor shows one note at a time: the day's rough notes (state.openNote === null), or a saved
  // note by id. Edits are written back to `state.editorTarget`, captured when the note was opened, so a
  // late write can never land in a different day or note.

  /** Keep only text, bold, italic and line structure; everything else is unwrapped or dropped. */
  function cleanNote(html) {
    const doc = new DOMParser().parseFromString(`<body>${html || ''}</body>`, 'text/html');
    const out = document.createElement('div');
    (function copy(from, to) {
      for (const n of Array.from(from.childNodes)) {
        if (n.nodeType === Node.TEXT_NODE) {
          to.appendChild(document.createTextNode(n.nodeValue));
        } else if (n.nodeType === Node.ELEMENT_NODE) {
          const tag = NOTE_TAGS[n.tagName];
          if (n.tagName === 'SCRIPT' || n.tagName === 'STYLE') continue;
          if (!tag) { copy(n, to); continue; }
          const el = document.createElement(tag);
          copy(n, el);
          to.appendChild(el);
        }
      }
    })(doc.body, out);
    return out.innerHTML;
  }

  function noteIsBlank() {
    return !ui.notesEditor.textContent.trim() && ui.notesEditor.querySelectorAll('br, div').length <= 1;
  }

  const findNote = (id) => state.notes.find((n) => n.id === id);
  const noteLabel = (n) => n.title || 'Untitled';
  const htmlIsBlank = (html) => !String(html || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
  const ADD_SVG = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9"/></svg>';

  function shortDate(iso) {
    const d = parseISO(iso);
    return `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}`;
  }

  /** The tile column: "Rough notes" pinned first, then saved notes, then the dashed + tile. */
  function renderNoteList() {
    const frag = document.createDocumentFragment();
    const rough = tile('rough', 'Rough notes');
    rough.classList.add('rough');
    rough.classList.toggle('open', state.openNote === null);
    frag.appendChild(rough);
    for (const n of state.notes) {
      const t = tile(n.id, noteLabel(n));
      t.classList.toggle('open', state.openNote === n.id);
      t.classList.toggle('untitled', !n.title);
      t.classList.toggle('draft', !!n.draft);
      t.title = noteLabel(n);
      if (state.editingTitle === n.id) {
        const input = node('input', 'tile-input');
        input.type = 'text';
        input.maxLength = 120;
        input.value = n.title;
        input.placeholder = 'Title';
        input.spellcheck = false;
        input.setAttribute('aria-label', 'Note title');
        t.querySelector('.tile-title').replaceWith(input);
      }
      frag.appendChild(t);
    }
    const add = node('button', 'tile add');
    add.type = 'button';
    add.dataset.action = 'add';
    add.setAttribute('aria-label', 'New note');
    add.title = 'New note';
    add.innerHTML = ADD_SVG; // static markup
    frag.appendChild(add);
    ui.noteList.replaceChildren(frag);
    const input = ui.noteList.querySelector('.tile-input');
    if (input) {
      input.focus();
      input.select();
    }
  }

  function tile(id, label) {
    const t = node('div', 'tile');
    t.dataset.note = id;
    t.setAttribute('role', 'option');
    t.tabIndex = 0;
    t.appendChild(node('span', 'tile-title', label));
    return t;
  }

  /** Put the open note in the editor and the header. */
  function renderEditor() {
    const n = state.openNote === null ? null : findNote(state.openNote);
    if (state.openNote !== null && !n) state.openNote = null;
    state.editorTarget = n ? { kind: 'saved', id: n.id } : { kind: 'rough', day: state.day };
    ui.notesEditor.innerHTML = cleanNote(n ? n.html : state.day.notes);
    ui.notesEditor.dataset.placeholder = n ? 'Write the note here' : 'Rough notes for this day. A new day starts empty.';
    ui.notesEditor.classList.toggle('blank', noteIsBlank());
    ui.noteName.textContent = n ? noteLabel(n) : `Rough notes \u00b7 ${shortDate(state.date)}`;
    ui.noteDelete.hidden = !n || !!n.draft;
    resetDelete();
    renderNoteTools();
  }

  function renderNotes() {
    renderNoteList();
    renderEditor();
  }

  /** Open a note in the editor (null = rough notes). Drops an unused draft that is being left. */
  function openNote(id) {
    commitEditor();
    if (id === state.openNote) return;
    const leaving = state.openNote === null ? null : findNote(state.openNote);
    state.openNote = id;
    state.editingTitle = null;
    if (leaving && leaving.draft && !leaving.title && htmlIsBlank(leaving.html)) {
      state.notes = state.notes.filter((n) => n !== leaving);
    }
    renderNotes();
  }

  function addNote() {
    commitEditor();
    const n = { id: M.uid(), title: '', html: '', draft: true };
    state.notes.push(n);
    state.openNote = null; // so openNote() below treats it as a change
    openNote(n.id);
    state.editingTitle = n.id;
    renderNoteList();
  }

  /** Leave the title field. Enter moves on to the note; Escape keeps the old title. */
  function finishTitle(input, how) {
    const n = findNote(state.editingTitle);
    state.editingTitle = null;
    if (!n) return;
    const value = input.value.replace(/\s+/g, ' ').trim();
    if (how !== 'cancel' && value) n.title = value;
    if (n.title || !htmlIsBlank(n.html)) {
      n.draft = false;
      queueNoteSave(n);
    }
    // Patch the tile in place: rebuilding the list here would swallow a click that caused this blur.
    const t = input.closest('.tile');
    if (t) {
      input.replaceWith(node('span', 'tile-title', noteLabel(n)));
      t.title = noteLabel(n);
      t.classList.toggle('untitled', !n.title);
      t.classList.toggle('draft', !!n.draft);
    }
    if (state.openNote === n.id) {
      ui.noteName.textContent = noteLabel(n);
      ui.noteDelete.hidden = !!n.draft;
    }
    if (how === 'enter') {
      ui.notesEditor.focus();
      placeCaretAtEnd(ui.notesEditor);
    }
  }

  function placeCaretAtEnd(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = document.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function resetDelete() {
    clearTimeout(state.deleteTimer);
    state.deleteTimer = null;
    ui.noteDelete.classList.remove('confirm');
    ui.noteDelete.textContent = 'Delete';
  }

  async function deleteOpenNote() {
    const n = findNote(state.openNote);
    if (!n) return;
    if (!ui.noteDelete.classList.contains('confirm')) {
      ui.noteDelete.classList.add('confirm');
      ui.noteDelete.textContent = 'Confirm';
      state.deleteTimer = setTimeout(resetDelete, 3000);
      return;
    }
    resetDelete();
    clearTimeout(state.noteTimers[n.id]);
    delete state.noteTimers[n.id];
    state.notes = state.notes.filter((x) => x !== n);
    state.openNote = null;
    renderNotes();
    try {
      await (state.noteSaving = state.noteSaving.then(() => bridge.call('deleteNote', { id: n.id })));
    } catch (err) {
      console.error(err);
      showStatus('Note not deleted', 3000);
    }
  }

  async function copyOpenNote() {
    commitEditor();
    const text = ui.notesEditor.innerText.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
    try {
      if (bridge.native) await bridge.call('copyText', { text });
      else await navigator.clipboard.writeText(text);
      ui.noteCopy.classList.add('done');
      showStatus('Copied', 1500);
      setTimeout(() => ui.noteCopy.classList.remove('done'), 1500);
    } catch (err) {
      console.error(err);
      showStatus('Could not copy', 2500);
    }
  }

  function renderNoteTools() {
    const wrap = state.settings.notes.wrap;
    ui.notesEditor.classList.toggle('nowrap', !wrap);
    ui.noteWrap.setAttribute('aria-pressed', String(wrap));
    const inside = ui.notesEditor.contains(document.getSelection().anchorNode);
    ui.noteBold.setAttribute('aria-pressed', String(inside && document.queryCommandState('bold')));
    ui.noteItalic.setAttribute('aria-pressed', String(inside && document.queryCommandState('italic')));
  }

  /** Typing in the editor: only mark it; the HTML is read and cleaned once the typing pauses. */
  function onNoteInput() {
    ui.notesEditor.classList.toggle('blank', noteIsBlank());
    state.editorDirty = true;
    clearTimeout(state.editorTimer);
    state.editorTimer = setTimeout(commitEditor, SAVE_DELAY);
  }

  /** Write the editor's content into the note it belongs to, and queue the save. */
  function commitEditor() {
    clearTimeout(state.editorTimer);
    state.editorTimer = null;
    if (!state.editorDirty || !state.editorTarget) return;
    state.editorDirty = false;
    const html = noteIsBlank() ? '' : cleanNote(ui.notesEditor.innerHTML);
    const target = state.editorTarget;
    if (target.kind === 'rough') {
      target.day.notes = html;
      if (target.day === state.day) {
        state.dirty = true;
        save(); // typing has already paused, so no second wait
      } else {
        saveDayNow(target.day);
      }
      return;
    }
    const n = findNote(target.id);
    if (!n) return;
    n.html = html;
    if (n.draft && !htmlIsBlank(html)) {
      n.draft = false; // a note with text but no title is kept as "Untitled"
      ui.noteDelete.hidden = false;
      renderNoteList();
    }
    if (!n.draft) queueNoteSave(n);
  }

  function saveDayNow(day) {
    const copy = JSON.parse(JSON.stringify(day));
    state.saving = state.saving.then(() => bridge.call('saveDay', { day: copy })).catch((err) => console.error(err));
  }

  function queueNoteSave(n) {
    saveNoteNow(n.id); // callers have already waited for typing to pause
  }

  function saveNoteNow(id) {
    clearTimeout(state.noteTimers[id]);
    delete state.noteTimers[id];
    const n = findNote(id);
    if (!n || n.draft) return state.noteSaving;
    const note = { id: n.id, title: n.title, html: n.html };
    state.noteSaving = state.noteSaving
      .then(() => bridge.call('saveNote', { note }))
      .catch((err) => {
        console.error(err);
        showStatus('Note not saved, retrying');
        state.noteTimers[id] = setTimeout(() => saveNoteNow(id), 3000);
      });
    return state.noteSaving;
  }

  function saveNotes() {
    commitEditor();
    for (const id of Object.keys(state.noteTimers)) saveNoteNow(id);
    return state.noteSaving;
  }

  function format(command) {
    if (!ui.notesEditor.contains(document.getSelection().anchorNode)) ui.notesEditor.focus();
    document.execCommand('styleWithCSS', false, false);
    document.execCommand(command, false, null);
    renderNoteTools();
    onNoteInput();
  }

  function onNoteKeyDown(e) {
    if (e.isComposing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (ctrl && !e.altKey && !e.shiftKey && (k === 'b' || k === 'i')) {
      e.preventDefault();
      format(k === 'b' ? 'bold' : 'italic');
    } else if (ctrl && !e.altKey && k === 'u') {
      e.preventDefault(); // underline is not one of the note styles
    } else if (e.key === 'Tab' && !ctrl && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      document.execCommand('insertText', false, '\t');
    }
  }

  function onNotePaste(e) {
    e.preventDefault(); // paste as plain text, so no outside styling comes in
    const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (text) document.execCommand('insertText', false, text);
  }


  // ---------------------------------------------------------------- sticky board
  // The same notes on every day. Double-click edits a note in place (plain text); the note keeps its
  // size. The x removes it at once, with Undo in the status line for a few seconds.

  const STICKY_X_SVG = '<svg viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1l6 6M7 1L1 7"/></svg>';
  const UNDO_MS = 5000;
  const findSticky = (id) => state.stickies.find((s) => s.id === id);
  const cardFor = (id) => ui.boardGrid.querySelector(`.sticky[data-id="${CSS.escape(id)}"]`);

  function renderBoard() {
    const frag = document.createDocumentFragment();
    for (const s of state.stickies) frag.appendChild(stickyCard(s));
    const add = node('button', 'sticky add');
    add.type = 'button';
    add.dataset.action = 'add';
    add.setAttribute('aria-label', 'New sticky note');
    add.title = 'New sticky note';
    add.innerHTML = ADD_SVG; // static markup
    frag.appendChild(add);
    ui.boardGrid.replaceChildren(frag);
  }

  function stickyCard(s) {
    const card = node('div', 'sticky');
    card.dataset.id = s.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'listitem');
    const text = node('div', 'sticky-text', s.text);
    text.spellcheck = false;
    const x = node('button', 'sticky-x');
    x.type = 'button';
    x.tabIndex = -1;
    x.setAttribute('aria-label', 'Remove sticky note');
    x.title = 'Remove';
    x.innerHTML = STICKY_X_SVG; // static markup
    card.append(text, x);
    return card;
  }

  /** The text as typed: line breaks kept, nothing else. */
  function stickyTextOf(el) {
    return el.innerText.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  }

  function startSticky(id, at) {
    if (state.editingSticky && state.editingSticky !== id) stopSticky();
    const card = cardFor(id);
    if (!card) return;
    const text = card.querySelector('.sticky-text');
    state.editingSticky = id;
    card.classList.add('editing');
    text.contentEditable = 'plaintext-only';
    if (text.contentEditable !== 'plaintext-only') text.contentEditable = 'true'; // older engines; paste is handled below
    text.focus({ preventScroll: true });
    let range = at && document.caretRangeFromPoint ? document.caretRangeFromPoint(at.x, at.y) : null;
    if (!range || !text.contains(range.startContainer)) {
      range = document.createRange();
      range.selectNodeContents(text);
      range.collapse(false);
    }
    const sel = document.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    card.scrollIntoView({ block: 'nearest' });
  }

  /** Leave editing. A new note left empty is dropped; anything else is saved. */
  function stopSticky() {
    const id = state.editingSticky;
    if (!id) return;
    state.editingSticky = null;
    const card = cardFor(id);
    const s = findSticky(id);
    if (!card || !s) return;
    const text = card.querySelector('.sticky-text');
    s.text = stickyTextOf(text).replace(/\s+$/, '');
    text.contentEditable = 'false';
    text.scrollTop = 0;
    card.classList.remove('editing');
    if (s.fresh && !s.text.trim()) {
      state.stickies = state.stickies.filter((x) => x !== s);
      card.remove(); // not a full re-render: a click that caused this blur must still land
      return;
    }
    s.fresh = false;
    if (text.textContent !== s.text) text.textContent = s.text;
    saveStickiesSoon(0);
  }

  function addSticky() {
    stopSticky();
    const s = { id: M.uid(), text: '', fresh: true };
    state.stickies.push(s);
    renderBoard();
    startSticky(s.id);
  }

  function removeSticky(id) {
    const at = state.stickies.findIndex((s) => s.id === id);
    if (at < 0) return;
    if (state.editingSticky === id) state.editingSticky = null;
    const [s] = state.stickies.splice(at, 1);
    const card = cardFor(id);
    if (card) card.remove();
    if (s.fresh && !s.text.trim()) return; // an empty new note was never saved
    saveStickiesSoon(0);
    showStatus('Note removed', UNDO_MS, {
      label: 'Undo',
      run: () => {
        if (findSticky(s.id)) return;
        state.stickies.splice(Math.min(at, state.stickies.length), 0, Object.assign(s, { fresh: false }));
        renderBoard();
        saveStickiesSoon(0);
      },
    });
  }

  function saveStickiesSoon(delay) {
    state.stickyDirty = true;
    clearTimeout(state.stickyTimer);
    state.stickyTimer = setTimeout(saveStickies, delay == null ? SAVE_DELAY : delay);
  }

  function saveStickies() {
    clearTimeout(state.stickyTimer);
    state.stickyTimer = null;
    if (!state.stickyDirty) return state.stickySaving;
    state.stickyDirty = false;
    const list = state.stickies
      .filter((s) => !(s.fresh && !s.text.trim()))
      .map((s) => ({ id: s.id, text: s.text }));
    state.stickySaving = state.stickySaving
      .then(() => bridge.call('saveStickies', { stickies: list }))
      .catch((err) => {
        console.error(err);
        state.stickyDirty = true;
        showStatus('Sticky notes not saved, retrying');
        state.stickyTimer = setTimeout(saveStickies, 3000);
      });
    return state.stickySaving;
  }

  function wireBoard() {
    const grid = ui.boardGrid;
    grid.addEventListener('mousedown', (e) => {
      // the x and + act on click; keep the caret where it is meanwhile
      if (e.target.closest('.sticky-x, .sticky.add')) e.preventDefault();
    });
    grid.addEventListener('click', (e) => {
      const x = e.target.closest('.sticky-x');
      if (x) {
        removeSticky(x.closest('.sticky').dataset.id);
        return;
      }
      if (e.target.closest('.sticky.add')) addSticky();
    });
    grid.addEventListener('dblclick', (e) => {
      const card = e.target.closest('.sticky:not(.add)');
      if (!card || e.target.closest('.sticky-x') || card.classList.contains('editing')) return;
      startSticky(card.dataset.id, { x: e.clientX, y: e.clientY });
    });
    grid.addEventListener('input', (e) => {
      const card = e.target.closest('.sticky');
      const s = card && findSticky(card.dataset.id);
      if (!s) return;
      s.text = stickyTextOf(e.target);
      if (!s.fresh || s.text.trim()) {
        s.fresh = false;
        saveStickiesSoon();
      }
    });
    grid.addEventListener('paste', (e) => {
      if (!e.target.closest('.sticky.editing')) return;
      e.preventDefault(); // plain text only
      const text = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
      if (text) document.execCommand('insertText', false, text);
    });
    grid.addEventListener('keydown', (e) => {
      const card = e.target.closest('.sticky:not(.add)');
      if (!card) return;
      if (card.classList.contains('editing')) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          stopSticky();
          card.focus();
        }
        return;
      }
      if (e.target === card && (e.key === 'Enter' || e.key === 'F2')) {
        e.preventDefault();
        startSticky(card.dataset.id);
      }
    });
    grid.addEventListener('focusout', (e) => {
      if (e.target.classList.contains('sticky-text') && state.editingSticky) stopSticky();
    });
  }

  // ---------------------------------------------------------------- saving

  function scheduleSave() {
    state.dirty = true;
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(save, SAVE_DELAY);
  }

  function save() {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
    if (!state.dirty || !state.day) return state.saving;
    state.dirty = false;
    const day = JSON.parse(JSON.stringify(state.day));
    state.saving = state.saving
      .then(() => bridge.call('saveDay', { day }))
      .then(() => {
        const entry = { date: day.date, work: M.stats(day.lists.work), personal: M.stats(day.lists.personal) };
        state.days = state.days.filter((d) => d.date !== day.date).concat(entry);
        if (ui.status.textContent === 'Not saved, retrying') showStatus('');
      })
      .catch((err) => {
        console.error(err);
        state.dirty = true;
        showStatus('Not saved, retrying');
        clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(save, 3000);
      });
    return state.saving;
  }

  /** Save everything pending (on close, before changing day, before sending a reminder). */
  function flush() {
    commitEditor();
    if (state.editingSticky) {
      const card = cardFor(state.editingSticky);
      const s = findSticky(state.editingSticky);
      if (card && s) s.text = stickyTextOf(card.querySelector('.sticky-text'));
      if (s && s.text.trim()) { s.fresh = false; state.stickyDirty = true; }
    }
    return Promise.all([save(), saveNotes(), saveStickies()]);
  }

  // ---------------------------------------------------------------- list editing

  function onBeforeInput(e) {
    const text = e.target;
    if (!text.classList || !text.classList.contains('text')) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault();
      if (e.inputType === 'historyUndo') undo(); else redo();
      return;
    }
    state.beforeInput = { id: text.closest('.item').dataset.id, start: text.selectionStart, end: text.selectionEnd };
  }

  function onInput(e) {
    const text = e.target;
    if (!text.classList || !text.classList.contains('text')) return;
    const id = text.closest('.item').dataset.id;
    const it = findItem(id);
    if (!it) return;
    let value = text.value;
    if (/[\r\n]/.test(value)) {
      const at = text.selectionStart;
      value = value.replace(/\r\n?|\n/g, ' ');
      text.value = value;
      text.setSelectionRange(at, at);
    }
    if (value === it.text) return;
    const now = Date.now();
    if (!state.typing || state.typing.id !== id || now - state.typing.at > TYPING_GAP) {
      const before = state.beforeInput && state.beforeInput.id === id ? state.beforeInput : null;
      pushHistory(before);
    }
    state.typing = { id, at: now };
    it.text = value;
    text.nextElementSibling.textContent = value; // keep the strike copy in step
    autosize(text);
    renderStats();
    scheduleSave();
  }

  function isSingleLine(text) {
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight) || 20;
    return text.clientHeight < lineHeight * 1.5;
  }

  function onKeyDown(e) {
    const text = e.target;
    if (!text.classList || !text.classList.contains('text')) return;
    if (e.isComposing || e.keyCode === 229) return;

    const id = text.closest('.item').dataset.id;
    const list = items();
    const i = M.indexOf(list, id);
    const it = list[i];
    const start = text.selectionStart;
    const end = text.selectionEnd;
    const here = { id, start, end };
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key;
    const plain = !ctrl && !e.altKey;

    if (key === 'Enter' && ctrl && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (!M.droppedFlags(list)[i]) commit(M.toggleDone(list, id), here);
      return;
    }
    if (key === 'Enter' && plain) {
      e.preventDefault();
      if (it.text === '') {
        if (it.level > 0) commit(M.outdent(list, id), { id, start: 0, end: 0 });
        return;
      }
      commit(M.split(list, id, start, end));
      return;
    }
    if (key === 'Tab' && plain) {
      e.preventDefault();
      commit(e.shiftKey ? M.outdent(list, id) : M.indent(list, id), here);
      return;
    }
    if (key === 'Backspace' && plain && !e.shiftKey && start === 0 && end === 0) {
      if (it.level > 0) {
        e.preventDefault();
        commit(M.outdent(list, id), { id, start: 0, end: 0 });
      } else if (i > 0) {
        e.preventDefault();
        commit(M.mergeUp(list, id));
      }
      return;
    }
    if (key === 'Delete' && plain && !e.shiftKey && start === end && end === text.value.length && i < list.length - 1) {
      e.preventDefault();
      commit(M.mergeDown(list, id));
      return;
    }
    if ((key === 'ArrowUp' || key === 'ArrowDown') && e.altKey && e.shiftKey && !ctrl) {
      e.preventDefault();
      commit(key === 'ArrowUp' ? M.moveUp(list, id) : M.moveDown(list, id), here);
      return;
    }
    if ((key === 'ArrowUp' || key === 'ArrowDown') && plain && !e.shiftKey) {
      const up = key === 'ArrowUp';
      const atEdge = up ? start === 0 && end === 0 : start === end && end === text.value.length;
      const j = up ? i - 1 : i + 1;
      if ((atEdge || isSingleLine(text)) && j >= 0 && j < list.length) {
        e.preventDefault();
        focusItem(list[j].id, Math.min(start, list[j].text.length));
      }
      return;
    }
    if (ctrl && !e.altKey && !e.shiftKey && (key === 'd' || key === 'D')) {
      e.preventDefault();
      commit(M.toggleTag(list, id, M.DROPPED), here);
      return;
    }
    if (ctrl && !e.altKey && !e.shiftKey && (key === 't' || key === 'T')) {
      e.preventDefault();
      openPopover(id);
    }
  }

  function onPaste(e) {
    const text = e.target;
    if (!text.classList || !text.classList.contains('text')) return;
    const pasted = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (!pasted || !/[\r\n]/.test(pasted)) return; // one line: the text field handles it
    e.preventDefault();
    commit(M.paste(items(), text.closest('.item').dataset.id, text.selectionStart, text.selectionEnd, pasted));
  }

  function onListMouseDown(e) {
    if (e.target.closest('button')) {
      e.preventDefault(); // clicking a checkbox or tag keeps the caret where it was
      return;
    }
    const row = e.target.closest('.item');
    if (row && !e.target.classList.contains('text')) {
      e.preventDefault();
      focusItem(row.dataset.id);
    }
  }

  function onListClick(e) {
    const button = e.target.closest('button');
    const row = button && button.closest('.item');
    if (!row) return;
    const id = row.dataset.id;
    const list = items();
    const it = findItem(id);
    if (!it) return;
    if (button.classList.contains('check')) {
      if (row.classList.contains('inherited')) return;
      const focus = currentFocus();
      if (it.tags.indexOf(M.DROPPED) !== -1) commit(M.toggleTag(list, id, M.DROPPED), focus);
      else commit(M.toggleDone(list, id), focus);
    } else if (button.classList.contains('add-tag') || button.classList.contains('tag')) {
      openPopover(id, button);
    }
  }

  // ---------------------------------------------------------------- tag menu

  function openPopover(id, anchor) {
    if (state.popover && state.popover.id === id) {
      closePopover(true);
      return;
    }
    closePopover(false);
    const row = rowFor(id);
    const it = findItem(id);
    if (!row || !it) return;
    state.popover = { id, returnFocus: currentFocus() || { id, start: it.text.length, end: it.text.length } };

    const names = [];
    for (const name of [M.DROPPED, ...state.tags, ...it.tags]) if (names.indexOf(name) === -1) names.push(name);
    ui.popoverList.replaceChildren(...names.map((name) => {
      const opt = node('button', 'opt', name);
      opt.type = 'button';
      opt.dataset.tag = name;
      opt.classList.toggle('on', it.tags.indexOf(name) !== -1);
      return opt;
    }));
    ui.popoverInput.value = '';
    row.classList.add('menu-open');
    ui.popover.hidden = false;
    placePopover(anchor || row.querySelector('.add-tag'));
    ui.popoverInput.focus();
  }

  function placePopover(anchor) {
    const host = ui.left.getBoundingClientRect();
    const box = anchor.getBoundingClientRect();
    const width = ui.popover.offsetWidth;
    const height = ui.popover.offsetHeight;
    const left = Math.max(8, Math.min(box.right - host.left - width + 4, ui.left.clientWidth - width - 8));
    let top = box.bottom - host.top + ui.left.scrollTop + 6;
    if (box.bottom + 6 + height > host.bottom && box.top - host.top - height - 6 > 0) {
      top = box.top - host.top + ui.left.scrollTop - height - 6;
    }
    ui.popover.style.left = left + 'px';
    ui.popover.style.top = top + 'px';
  }

  function closePopover(restoreFocus) {
    if (!state.popover) return;
    const back = state.popover.returnFocus;
    state.popover = null;
    ui.popover.hidden = true;
    ui.list.querySelectorAll('.menu-open').forEach((n) => n.classList.remove('menu-open'));
    if (restoreFocus && back) focusItem(back.id, back.start, back.end);
  }

  function applyTag(name) {
    if (!state.popover || !name) return;
    const { id, returnFocus } = state.popover;
    if (name !== M.DROPPED && state.tags.indexOf(name) === -1) state.tags.push(name);
    closePopover(false);
    commit(M.toggleTag(items(), id, name), returnFocus);
  }

  // ---------------------------------------------------------------- mode, days

  function setMode(mode) {
    if (mode === state.mode) return;
    closePopover(false);
    state.mode = mode;
    state.typing = null;
    state.lastFocus = null;
    renderAll();
    focusEnd();
  }

  async function openDate(iso, options) {
    if (!options || options.flush !== false) await flush();
    const day = await bridge.call('loadDay', { date: iso });
    closePopover(false);
    state.date = iso;
    state.day = day;
    state.typing = null;
    state.lastFocus = null;
    if (typeof day.notes !== 'string') day.notes = '';
    ensureItems();
    // Lists saved before parents followed their sub-points: bring them in line once.
    const settled = ['work', 'personal'].map((name) => M.completeParents(day.lists[name]));
    if (settled.some(Boolean)) scheduleSave();
    showMonth(iso);
    renderAll();
    if (state.openNote === null) renderEditor(); // a saved note stays open when the day changes
    else ui.noteName.textContent = noteLabel(findNote(state.openNote) || {});
    focusEnd();
  }

  async function tick() {
    // React only when the clock's date changes (midnight, or waking up on a later day).
    const now = todayISO();
    if (state.ready && now !== state.clockDay) {
      state.clockDay = now;
      const wasToday = state.date === state.today;
      state.today = now;
      if (wasToday) await openDate(now);
      else renderCalendar();
    }
    try {
      state.reminder = await bridge.call('reminderStatus');
      renderStats();
      if (state.drawerOpen) renderSettings();
    } catch (err) {
      console.error(err);
    }
  }

  // ---------------------------------------------------------------- drawer

  function openDrawer() {
    if (state.drawerOpen) return;
    closePopover(false);
    state.drawerReturn = currentFocus();
    state.drawerOpen = true;
    renderSettings();
    ui.drawer.inert = false;
    ui.drawer.setAttribute('aria-hidden', 'false');
    ui.drawer.classList.add('open');
    ui.scrim.classList.add('open');
    ui.menuBtn.setAttribute('aria-expanded', 'true');
    ui.closeBtn.focus();
  }

  function closeDrawer(restoreFocus) {
    if (!state.drawerOpen) return;
    state.drawerOpen = false;
    ui.drawer.classList.remove('open');
    ui.scrim.classList.remove('open');
    ui.drawer.setAttribute('aria-hidden', 'true');
    ui.drawer.inert = true;
    ui.menuBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus !== false) {
      const back = state.drawerReturn;
      if (back && findItem(back.id)) focusItem(back.id, back.start, back.end);
      else focusEnd();
    }
  }

  function timeOptions(select, values, current) {
    const all = values.indexOf(current) === -1 ? values.concat(current).sort() : values;
    select.replaceChildren(...all.map((v) => {
      const opt = node('option', null, v);
      opt.value = v;
      return opt;
    }));
    select.value = current;
  }

  const HALF_HOURS = [];
  for (let m = 5 * 60; m <= 23 * 60 + 30; m += 30) HALF_HOURS.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);

  function renderSettings() {
    const r = state.settings.reminders;
    for (const b of ui.every.querySelectorAll('button')) {
      const hours = Number(b.dataset.hours);
      b.classList.toggle('on', r.enabled ? hours === r.every_hours : hours === 0);
    }
    timeOptions(ui.from, HALF_HOURS, r.from);
    timeOptions(ui.to, HALF_HOURS.concat('23:59'), r.to);
    ui.from.disabled = ui.to.disabled = !r.enabled;
    ui.nextReminder.textContent = reminderText();
    const a = state.settings.appearance;
    for (const b of ui.theme.querySelectorAll('button')) b.classList.toggle('on', b.dataset.theme === a.theme);
    ui.zoomValue.textContent = Math.round(a.text_zoom * 100) + '%';
    const current = accentId();
    if (!ui.accents.children.length) {
      ui.accents.replaceChildren(...ACCENTS.map(([id, name, hex]) => {
        const b = node('button', 'swatch' + (hex ? '' : ' mono'));
        b.type = 'button';
        b.dataset.accent = id;
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-label', name);
        b.title = name;
        if (hex) b.style.setProperty('--swatch', hex);
        return b;
      }));
    }
    for (const b of ui.accents.children) b.setAttribute('aria-checked', String(b.dataset.accent === current));
    const entry = ACCENTS.find(([id]) => id === current);
    ui.accentName.textContent = (entry ? entry[1] : '') + (a.accent ? '' : ' (system)');
  }

  /** The accent in use: the one picked in the menu, else the Ubuntu system accent. */
  function accentId() {
    return state.settings.appearance.accent || state.systemAccent || 'orange';
  }

  /** Merge `patch` (e.g. { appearance: { theme: 'light' } }) into the settings and save them. */
  async function saveSettings(patch) {
    const next = {};
    for (const key of Object.keys(state.settings)) next[key] = Object.assign({}, state.settings[key], patch[key]);
    state.settings = next;
    applyAppearance();
    renderSettings();
    try {
      const r = await bridge.call('saveSettings', { settings: next });
      state.settings = r.settings;
      state.reminder = r.reminder;
    } catch (err) {
      console.error(err);
      showStatus('Settings not saved', 3000);
    }
    applyAppearance();
    if (state.drawerOpen) renderSettings();
    renderStats();
  }

  /** Theme, accent and text size on the page. The window frame follows from the Python side. */
  function applyAppearance() {
    const root = document.documentElement;
    root.dataset.theme = state.settings.appearance.theme;
    const tz = state.settings.appearance.text_zoom;
    const z = String(Math.round(tz * TASK_BASE * 1000) / 1000);
    if (root.style.getPropertyValue('--z') !== z) {
      root.style.setProperty('--z', z);           // task list
      root.style.setProperty('--tz', String(tz)); // note and sticky-note text
      if (state.ready) autosizeAll();
    }
    const entry = ACCENTS.find(([id]) => id === accentId()) || ACCENTS[1];
    root.classList.toggle('mono', !entry[2]);
    if (entry[2]) {
      root.style.setProperty('--accent', entry[2]);
      root.style.setProperty('--on-accent', '#ffffff');
    } else {
      root.style.removeProperty('--accent');
      root.style.removeProperty('--on-accent');
    }
  }

  function zoomBy(direction) {
    const current = state.settings.appearance.text_zoom;
    let next = ZOOM_DEFAULT;
    if (direction > 0) next = ZOOM_STEPS.find((z) => z > current + 0.001) || ZOOM_STEPS[ZOOM_STEPS.length - 1];
    else if (direction < 0) next = ZOOM_STEPS.slice().reverse().find((z) => z < current - 0.001) || ZOOM_STEPS[0];
    showStatus(`Text ${Math.round(next * 100)}%`, 1500);
    if (next !== current) saveSettings({ appearance: { text_zoom: next } });
  }

  function onZoomKey(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
    const k = e.key;
    if (k === '+' || k === '=' || e.code === 'NumpadAdd') zoomBy(1);
    else if (k === '-' || k === '_' || e.code === 'NumpadSubtract') zoomBy(-1);
    else if (k === '0' || e.code === 'Numpad0') zoomBy(0);
    else return false;
    e.preventDefault();
    return true;
  }

  // ---------------------------------------------------------------- wiring

  function wire() {
    ui.list.addEventListener('beforeinput', onBeforeInput);
    ui.list.addEventListener('input', onInput);
    ui.list.addEventListener('keydown', onKeyDown);
    ui.list.addEventListener('paste', onPaste);
    ui.list.addEventListener('mousedown', onListMouseDown);
    ui.list.addEventListener('click', onListClick);
    ui.list.addEventListener('focusin', (e) => {
      if (e.target.classList.contains('text')) state.lastFocus = currentFocus();
    });
    document.addEventListener('selectionchange', () => {
      const el = document.activeElement;
      if (el && el.classList && el.classList.contains('text')) state.lastFocus = currentFocus();
    });

    ui.filler.addEventListener('mousedown', (e) => {
      e.preventDefault();
      focusEnd();
    });

    ui.popoverList.addEventListener('mousedown', (e) => e.preventDefault());
    ui.popoverList.addEventListener('click', (e) => {
      const opt = e.target.closest('.opt');
      if (opt) applyTag(opt.dataset.tag);
    });
    ui.popoverInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyTag(M.normalizeTag(ui.popoverInput.value));
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePopover(true);
      }
    });
    document.addEventListener('mousedown', (e) => {
      if (state.popover && !ui.popover.contains(e.target) && !e.target.closest('.add-tag, .tag')) closePopover(false);
    }, true);

    ui.menuBtn.addEventListener('click', openDrawer);
    ui.closeBtn.addEventListener('click', () => closeDrawer());
    ui.scrim.addEventListener('click', () => closeDrawer());

    ui.calGrid.addEventListener('mousedown', (e) => { if (e.target.closest('.cal-day')) e.preventDefault(); });
    ui.calGrid.addEventListener('click', (e) => {
      const cell = e.target.closest('.cal-day');
      if (cell && cell.dataset.date !== state.date) openDate(cell.dataset.date);
    });
    ui.calPrev.addEventListener('click', () => stepMonth(-1));
    ui.calNext.addEventListener('click', () => stepMonth(1));
    ui.calToday.addEventListener('click', () => {
      if (state.date === state.today) {
        showMonth(state.today);
        renderCalendar();
        focusEnd();
      } else {
        openDate(state.today);
      }
    });

    ui.theme.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-theme]');
      if (b) saveSettings({ appearance: { theme: b.dataset.theme } });
    });
    ui.accents.addEventListener('click', (e) => {
      const b = e.target.closest('.swatch');
      if (b) saveSettings({ appearance: { accent: b.dataset.accent } });
    });

    ui.notesEditor.addEventListener('input', onNoteInput);
    ui.notesEditor.addEventListener('keydown', onNoteKeyDown);
    ui.notesEditor.addEventListener('paste', onNotePaste);
    ui.notesEditor.addEventListener('blur', () => { commitEditor(); save(); saveNotes(); });
    document.addEventListener('selectionchange', () => {
      if (ui.notesEditor.contains(document.getSelection().anchorNode)) renderNoteTools();
    });
    for (const b of [ui.noteWrap, ui.noteBold, ui.noteItalic, ui.noteCopy, ui.noteDelete]) {
      b.addEventListener('mousedown', (e) => e.preventDefault());
    }
    ui.noteBold.addEventListener('click', () => format('bold'));
    ui.noteItalic.addEventListener('click', () => format('italic'));
    ui.noteCopy.addEventListener('click', copyOpenNote);
    ui.noteDelete.addEventListener('click', deleteOpenNote);
    ui.noteWrap.addEventListener('click', async () => {
      await saveSettings({ notes: { wrap: !state.settings.notes.wrap } });
      renderNoteTools();
    });

    // note tiles: click opens, double-click renames, the dashed tile adds
    ui.noteList.addEventListener('click', (e) => {
      if (e.target.closest('.tile-input')) return;
      const t = e.target.closest('.tile');
      if (!t) return;
      if (t.dataset.action === 'add') addNote();
      else openNote(t.dataset.note === 'rough' ? null : t.dataset.note);
    });
    ui.noteList.addEventListener('dblclick', (e) => {
      const t = e.target.closest('.tile');
      if (!t || !t.dataset.note || t.dataset.note === 'rough' || e.target.closest('.tile-input')) return;
      openNote(t.dataset.note);
      state.editingTitle = t.dataset.note;
      renderNoteList();
    });
    ui.noteList.addEventListener('keydown', (e) => {
      const input = e.target.closest('.tile-input');
      if (input) {
        if (e.key === 'Enter') { e.preventDefault(); finishTitle(input, 'enter'); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishTitle(input, 'cancel'); }
        return;
      }
      const t = e.target.closest('.tile');
      if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.click(); }
      else if (t && e.key === 'F2' && t.dataset.note && t.dataset.note !== 'rough') {
        e.preventDefault();
        t.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      }
    });
    ui.noteList.addEventListener('focusout', (e) => {
      const input = e.target.closest('.tile-input');
      if (input && state.editingTitle) finishTitle(input, 'blur');
    });
    wireBoard();
    ui.zoom.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-zoom]');
      if (b) zoomBy(Number(b.dataset.zoom));
    });
    let wheelAt = 0;
    window.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const now = Date.now();
      if (now - wheelAt < 150 || !e.deltaY) return;
      wheelAt = now;
      zoomBy(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });

    ui.toggle.addEventListener('click', () => setMode(state.mode === 'work' ? 'personal' : 'work'));
    ui.workBtn.addEventListener('click', () => setMode('work'));
    ui.personalBtn.addEventListener('click', () => setMode('personal'));

    ui.every.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-hours]');
      if (!b) return;
      const hours = Number(b.dataset.hours);
      const r = Object.assign({}, state.settings.reminders);
      if (hours === 0) r.enabled = false;
      else Object.assign(r, { enabled: true, every_hours: hours });
      saveSettings({ reminders: r });
    });
    ui.from.addEventListener('change', () => saveSettings({ reminders: { from: ui.from.value } }));
    ui.to.addEventListener('change', () => saveSettings({ reminders: { to: ui.to.value } }));
    ui.sendNow.addEventListener('click', async () => {
      ui.sendNow.textContent = 'Sending';
      try {
        await flush();
        const r = await bridge.call('sendReminder');
        ui.sendNow.textContent = r.result === 'sent' ? 'Sent' : 'Failed';
      } catch (err) {
        console.error(err);
        ui.sendNow.textContent = 'Failed';
      }
      setTimeout(() => { ui.sendNow.textContent = 'Send now'; }, 2000);
    });
    ui.openData.addEventListener('click', () => bridge.call('openDataFolder').catch((err) => console.error(err)));

    document.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (onZoomKey(e)) return;
      if (e.key === 'Escape') {
        if (state.popover) { e.preventDefault(); closePopover(true); return; }
        if (state.drawerOpen) { e.preventDefault(); closeDrawer(); return; }
      }
      const ctrl = e.ctrlKey || e.metaKey;
      const inList = e.target === document.body || (e.target.classList && e.target.classList.contains('text'));
      if (!ctrl || e.altKey || !inList) return;
      if (e.key === 'z' || e.key === 'Z') {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if ((e.key === 'y' || e.key === 'Y') && !e.shiftKey) {
        e.preventDefault();
        redo();
      }
    });

    let resizeFrame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(autosizeAll);
    }).observe(ui.list);

    setInterval(tick, 60 * 1000);
    window.addEventListener('focus', tick);
    window.addEventListener('pagehide', flush);
  }

  async function init() {
    wire();
    const boot = await bridge.call('init');
    state.today = boot.today;
    state.clockDay = todayISO();
    state.settings = boot.settings;
    state.settings.appearance = Object.assign({ theme: 'dark', text_zoom: ZOOM_DEFAULT, accent: null }, state.settings.appearance);
    state.settings.notes = Object.assign({ wrap: true }, state.settings.notes);
    state.systemAccent = boot.systemAccent || 'orange';
    state.notes = (Array.isArray(boot.notes) ? boot.notes : []).map((n) => ({ id: n.id, title: n.title || '', html: n.html || '' }));
    state.stickies = (Array.isArray(boot.stickies) ? boot.stickies : []).map((s) => ({ id: s.id, text: s.text || '' }));
    state.reminder = boot.reminder;
    state.days = boot.days || [];
    state.tags = boot.tags || [];
    ui.dataDir.textContent = boot.dataDir;
    applyAppearance();
    await openDate(state.today, { flush: false });
    renderNotes();
    renderBoard();
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    autosizeAll();
    state.ready = true;
    document.documentElement.classList.add('ready');
  }

  const started = init().catch((err) => {
    console.error(err);
    document.documentElement.classList.add('ready');
    showStatus('Could not start: ' + err.message);
  });

  window.app = {
    flush,
    ready: () => started,
    state: () => state,
  };
})();
