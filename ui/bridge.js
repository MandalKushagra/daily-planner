/*
 * Daily Planner: calls into Python. Inside the app, WebKit provides
 * window.webkit.messageHandlers.bridge and every call gets a JSON reply.
 *
 * Opened in a normal browser (for design previews and the UI tests) there is
 * no Python side, so an in-memory stand-in is used instead:
 *   index.html?today=2026-11-26          empty day
 *   index.html?demo=sample&today=...     sample data
 *   ...&theme=light  ...&accent=blue     appearance
 */
(function () {
  'use strict';

  const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge;

  async function callNative(method, params) {
    const raw = await handler.postMessage(JSON.stringify({ method, params: params || {} }));
    const reply = JSON.parse(raw);
    if (!reply.ok) throw new Error(reply.error || 'bridge call failed');
    return reply.result;
  }

  window.Bridge = handler ? { native: true, call: callNative } : { native: false, call: createStandIn() };

  function createStandIn() {
    const query = new URLSearchParams(location.search);
    const pad = (n) => String(n).padStart(2, '0');
    const now = new Date();
    const today = query.get('today') || `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const sample = query.get('demo') === 'sample';
    const db = {
      days: sample ? sampleDays(today) : {},
      notes: sample ? [
        { id: 'n1', title: 'Team links', html: '<b>Team</b><div>Staging dashboard, team wiki, on-call sheet</div>' },
        { id: 'n2', title: 'Staging database', html: '<b>Staging (read only)</b><div>host: db.staging.example.com</div><div>psql -h db.staging.example.com -U app_reader -d orders</div><div><br></div><b>Local</b><div>psql -h localhost -U dev -d orders_dev</div><div><br></div><i>Passwords live in the team vault.</i>' },
        { id: 'n3', title: 'Deploy commands', html: '<div>make build &amp;&amp; make test</div><div>./deploy.sh staging --tag $(git rev-parse --short HEAD)</div>' },
        { id: 'n4', title: 'Useful git', html: '<div>git log --oneline -20</div><div>git switch -c fix/branch-name</div>' },
        { id: 'n5', title: 'Standup', html: '<div><i>Every day at 10:30</i></div>' },
      ] : [],
      settings: {
        reminders: { enabled: true, every_hours: 3, from: '10:00', to: '19:00' },
        appearance: {
          theme: query.get('theme') === 'light' ? 'light' : 'dark',
          text_zoom: Number(query.get('zoom')) || 1,
          accent: query.get('accent') || null,
        },
        notes: { wrap: true },
      },
      stickies: sample ? [
        { id: 'k1', text: 'Plan next sprint' },
        { id: 'k2', text: 'Practise one algorithm problem a day' },
        { id: 'k3', text: 'Read the new service design doc' },
      ] : [],
      copied: null,
      saves: 0,
    };
    window.__standIn = db;
    const copy = (v) => JSON.parse(JSON.stringify(v));
    const blankDay = (date) => ({ version: 1, date, lists: { work: [], personal: [] }, notes: '' });
    const reminder = () => ({ enabled: db.settings.reminders.enabled, next: '16:00', tomorrow: false, scheduled: true });
    const overview = () => {
      const S = window.Model.stats;
      const days = Object.keys(db.days).sort().reverse().map((date) => ({
        date, work: S(db.days[date].lists.work), personal: S(db.days[date].lists.personal),
      }));
      return { days, tags: ['urgent', 'waiting'] };
    };
    const methods = {
      init: () => ({
        today, settings: copy(db.settings), systemAccent: 'prussiangreen', notes: copy(db.notes), stickies: copy(db.stickies),
        reminder: reminder(), dataDir: '~/.local/share/daily-planner/days', ...overview(),
      }),
      loadDay: (p) => copy(db.days[p.date] || blankDay(p.date)),
      saveDay: (p) => { db.days[p.day.date] = copy(p.day); db.saves++; return { saved: true }; },
      saveNote: (p) => {
        const note = copy(p.note);
        const i = db.notes.findIndex((n) => n.id === note.id);
        if (i === -1) db.notes.push(note); else db.notes[i] = note;
        return { note };
      },
      deleteNote: (p) => { const n = db.notes.length; db.notes = db.notes.filter((x) => x.id !== p.id); return { deleted: db.notes.length < n }; },
      copyText: (p) => { db.copied = p.text; return { copied: true }; },
      saveStickies: (p) => { db.stickies = copy(p.stickies); return { stickies: copy(db.stickies) }; },
      overview,
      saveSettings: (p) => { db.settings = copy(p.settings); return { settings: copy(db.settings), reminder: reminder() }; },
      reminderStatus: reminder,
      sendReminder: () => ({ result: 'sent' }),
      openDataFolder: () => ({ opened: true }),
    };
    return async function call(method, params) {
      if (!methods[method]) throw new Error('unknown method: ' + method);
      return methods[method](params || {});
    };
  }

  function sampleDays(today) {
    let n = 0;
    const item = (level, text, done, tags) => ({ id: 's' + n++, level, text, done: !!done, tags: tags || [] });
    const shift = (iso, days) => {
      const [y, m, d] = iso.split('-').map(Number);
      const t = new Date(y, m - 1, d + days);
      return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    };
    const day = (date, work, personal, notes) => ({ version: 1, date, lists: { work, personal: personal || [] }, notes: notes || '' });
    return {
      [today]: day(today, [
        item(0, 'Fix the login bug', true),
        item(1, 'Reproduce it locally', true),
        item(1, 'Review the fix', true),
        item(1, 'Release', true),
        item(0, 'Reports migration'),
        item(1, 'Finish the monthly summary report'),
        item(0, 'Reply to the support thread', true),
        item(0, 'Release the mobile app', true),
        item(1, 'Ask QA for sign-off', true),
        item(1, 'Update the store listing', true),
        item(0, 'Check why the nightly build fails'),
        item(0, 'Old dashboard cleanup', true, ['no-longer-needed']),
        item(0, 'Review open pull requests', true),
      ], [item(0, 'Gym'), item(0, 'Call home', true), item(0, 'Book train tickets')],
      'Call with the vendor moved to <b>4 pm</b>.<div><i>Ask about the invoice.</i></div>'),
      [shift(today, -1)]: day(shift(today, -1), [item(0, 'Sprint planning', true), item(0, 'Review the design doc', true), item(0, 'Bug triage', true)]),
      [shift(today, -2)]: day(shift(today, -2), [item(0, 'Monthly report', true), item(0, 'Load test', false), item(0, 'Docs', true), item(0, 'Retro notes', true)]),
      [shift(today, -14)]: day(shift(today, -14), [
        item(0, 'Write the weekly status update', true), item(0, 'Release checklist'), item(0, 'Review open pull requests'),
        item(0, 'Old dashboard cleanup'), item(0, 'Book the team sync'),
      ]),
    };
  }
})();
