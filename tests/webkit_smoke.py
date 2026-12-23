"""Smoke test of the real window (GTK + WebKitGTK) against a throwaway data folder.

Opens the app for a few seconds and checks, through the real Python bridge: saving a day
and a saved note, copying to the clipboard, the layout order, theme and task zoom, and
that the window keeps answering while a bridge call is slow (and that the freeze log
records a stall). Then writes a screenshot and quits.

    python3 tests/webkit_smoke.py [screenshot.png]
"""

import json
import os
import sys
import tempfile
from datetime import date
from pathlib import Path

HOME = tempfile.mkdtemp(prefix="daily-planner-smoke-")
os.environ["DAILY_PLANNER_HOME"] = HOME
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from gi.repository import Gio, GLib  # noqa: E402

from daily_planner import app as dt_app  # noqa: E402
from daily_planner import freezes, paths, reminders, store  # noqa: E402

SHOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(tempfile.gettempdir(), "daily-planner-webkit.png")
TODAY = date.today().isoformat()

# Make the reminder check slow, like a stuck `systemctl`, to prove the window keeps answering meanwhile.
SLOW_STATUS = 1.5
_status = reminders.status
_slow_once = {"done": False}


def _slow_status(*args, **kwargs):
    import time

    if not _slow_once["done"] and _seen_ready["yes"]:
        _slow_once["done"] = True
        time.sleep(SLOW_STATUS)
    return _status(*args, **kwargs)


_seen_ready = {"yes": False}
reminders.status = _slow_status

GAPS_MS = []
_last_tick = [None]


def _measure_main_loop():
    import time

    now = time.monotonic()
    if _last_tick[0] is not None and _seen_ready["yes"]:
        GAPS_MS.append((now - _last_tick[0]) * 1000)
    _last_tick[0] = now
    return True

CHECK_JS = """
for (let i = 0; i < 100 && !(window.app && window.app.state().ready); i++) await new Promise(r => setTimeout(r, 50));
const s = window.app.state();
const day = JSON.parse(JSON.stringify(s.day));
day.lists.work[1].done = true;
await window.Bridge.call('saveDay', { day });
const again = await window.Bridge.call('loadDay', { date: s.date });
let rejected = '';
try { await window.Bridge.call('loadDay', { date: '../../etc/passwd' }); } catch (e) { rejected = e.message; }
await document.fonts.ready;
const cal = document.querySelector('.cal-day.selected');
await window.Bridge.call('saveNote', { note: { id: 'smoke1', title: 'Keep', html: 'Keep <b>this</b>' } });
await window.Bridge.call('copyText', { text: 'copied from the smoke test' });
const board = await window.Bridge.call('saveStickies', { stickies: [{ id: 'k1', text: 'Standup 10:30' }, { id: 'k2', text: 'two\\nlines' }] });
const boardCards = document.querySelectorAll('#board-grid .sticky').length;
const order = [...document.querySelector('.top-row').children, document.querySelector('.notes'), document.querySelector('.board')].map(n => n.className);
const t0 = performance.now();
await window.Bridge.call('reminderStatus');   // made slow on purpose (see SLOW_STATUS)
const slowCallMs = performance.now() - t0;
const look = await window.Bridge.call('saveSettings', { settings: Object.assign({}, s.settings, { appearance: { theme: 'light', text_zoom: 1.25 } }) });
document.documentElement.dataset.theme = look.settings.appearance.theme;
return JSON.stringify({
  native: window.Bridge.native,
  calendarSelected: cal ? cal.dataset.date : null,
  order,
  boardSaved: board.stickies.map(s => s.text),
  boardCards,
  slowCallMs,
  accentVar: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  savedTheme: look.settings.appearance.theme,
  ready: s.ready,
  title: document.getElementById('title').textContent,
  rows: document.querySelectorAll('#list .item').length,
  pct: document.getElementById('pct').textContent,
  savedDone: again.lists.work[1].done,
  rejected,
  fonts: [...document.fonts].map(f => f.family + ' ' + f.status),
  interUsed: document.fonts.check('300 15px Inter'),
});
"""


def seed() -> None:
    def item(i, level, text, done=False, tags=()):
        return {"id": f"seed{i}", "level": level, "text": text, "done": done, "tags": list(tags)}

    store.save_day({"date": TODAY, "lists": {"work": [
        item(0, 0, "Write notes", True),
        item(1, 0, "Release checklist"),
        item(2, 1, "Check the dashboard", True),
        item(3, 0, "Alerts -> what to do?", tags=["urgent"]),
        item(4, 0, "Old report", tags=["dropped"]),
        item(5, 0, "Schedule team review"),
    ], "personal": [item(6, 0, "Gym")]}})


class SmokeApp(dt_app.Application):
    def __init__(self):
        super().__init__(application_id=paths.APP_ID + ".Smoke", flags=Gio.ApplicationFlags.NON_UNIQUE)
        self.result = None
        self.failed = None
        self.clipboard = None
        self.freeze_log = ""

    def do_activate(self):
        dt_app.Application.do_activate(self)
        self.window.set_default_size(1180, 760)
        self.window.view.connect("load-changed", self._on_load)
        GLib.timeout_add_seconds(25, self._timeout)

    def _timeout(self):
        self.failed = "timed out"
        self.quit()
        return False

    def _on_load(self, view, event):
        from gi.repository import WebKit

        if event == WebKit.LoadEvent.FINISHED:
            GLib.timeout_add(3500, self._run_checks)  # past start-up (freezes.STARTUP_GRACE)

    def _run_checks(self):
        _seen_ready["yes"] = True
        GLib.timeout_add(20, _measure_main_loop)
        self.window.view.call_async_javascript_function(CHECK_JS, -1, None, None, None, None, self._on_checked)
        return False

    def _on_checked(self, view, res):
        from gi.repository import Adw

        # Stop measuring here: what follows (the screenshot) is the test's own work, not the app's.
        _seen_ready["yes"] = False
        self.freeze_log = freezes.log_path().read_text() if freezes.log_path().exists() else ""
        try:
            value = view.call_async_javascript_function_finish(res)
            self.result = json.loads(value.to_string())
        except GLib.Error as exc:
            self.failed = exc.message
            self.quit()
            return
        self.result["nativeZoom"] = round(view.get_zoom_level(), 2)
        self.result["windowDark"] = Adw.StyleManager.get_default().get_dark()
        # On Wayland only a focused window may take the clipboard; note whether we had focus.
        self.result["windowFocused"] = self.window.is_active()
        self.window.get_clipboard().read_text_async(None, self._on_clipboard)

    def _on_clipboard(self, clipboard, res):
        try:
            self.clipboard = clipboard.read_text_finish(res)
        except GLib.Error as exc:
            self.clipboard = "error: " + exc.message
        GLib.timeout_add(900, self._snapshot)

    def _snapshot(self):
        """Whole window, header bar included."""
        from gi.repository import Gtk

        win = self.window
        snap = Gtk.Snapshot()
        Gtk.WidgetPaintable.new(win).snapshot(snap, win.get_width(), win.get_height())
        node = snap.to_node()
        if node is None:
            # nothing drawn yet (the compositor may not have shown the window); the screenshot is optional
            print("note: the window had not been drawn, so no screenshot was taken")
        else:
            try:
                win.get_renderer().render_texture(node, None).save_to_png(SHOT)
            except GLib.Error as exc:
                self.failed = "snapshot: " + exc.message
        win.close()  # goes through the normal close path (flush, window size)
        GLib.timeout_add(2500, lambda: (self.quit(), False)[1])
        return False


def freeze_log_records_a_stall() -> bool:
    import time

    loop = GLib.MainLoop()

    def stall():
        time.sleep(0.5)  # the main thread is blocked here, as a hung save would be
        GLib.timeout_add(300, loop.quit)
        return False

    GLib.timeout_add(200, stall)
    loop.run()
    text = freezes.log_path().read_text() if freezes.log_path().exists() else ""
    return "in stall" in text and "answered again" in text


def main() -> int:
    seed()
    smoke = SmokeApp()
    smoke.run([sys.argv[0]])
    print("data folder:", HOME)
    if smoke.failed:
        print("FAILED:", smoke.failed)
        return 1
    r = smoke.result
    print(json.dumps(r, indent=2))
    on_disk = json.loads((paths.days_dir() / f"{TODAY}.json").read_text())
    problems = []
    if not (r["native"] and r["ready"]):
        problems.append("page did not boot through the native bridge")
    if r["rows"] != 6:
        problems.append(f"expected 6 rows, got {r['rows']}")
    if not (r["savedDone"] and on_disk["lists"]["work"][1]["done"]):
        problems.append("save did not reach the JSON file")
    if "invalid date" not in r["rejected"]:
        problems.append("path-like date was not rejected")
    if not any(f.startswith("Inter loaded") for f in r["fonts"]):
        problems.append("Inter font did not load")
    if not (Path(HOME) / "state" / "window.json").exists():
        problems.append("window size was not saved on close")
    if r["calendarSelected"] != TODAY:
        problems.append("calendar does not show today as selected")
    if not (r["savedTheme"] == "light" and r["windowDark"] is False):
        problems.append("theme from the page did not reach the window")
    if r["nativeZoom"] != 1.0:
        problems.append("the whole window is zoomed; only the task list should be")
    if json.loads((Path(HOME) / "config" / "settings.json").read_text())["appearance"] != {"theme": "light", "text_zoom": 1.25, "accent": None}:
        problems.append("appearance was not saved to settings.json")
    if [(n["title"], n["html"]) for n in store.load_notes()] != [("Keep", "Keep <b>this</b>")]:
        problems.append("saved note did not reach notes.json")
    if r["order"] != ["progress", "calendar", "notes", "board"]:
        problems.append(f"right side order is {r['order']}")
    if r["boardCards"] != 1:
        problems.append(f"an empty board should show only the + card, got {r['boardCards']} cards")
    sticky_file = Path(HOME) / "data" / "stickies.json"
    if r["boardSaved"] != ["Standup 10:30", "two\nlines"] or [s["text"] for s in store.load_stickies()] != r["boardSaved"]:
        problems.append("sticky notes did not reach stickies.json")
    elif oct(sticky_file.stat().st_mode & 0o777) != "0o600":
        problems.append("stickies.json is readable by others")
    if smoke.clipboard != "copied from the smoke test":
        # Not a failure: on a desktop in use, focus moves and other apps write the clipboard mid-run.
        # The text read back is not printed, since it may be the user's own clipboard.
        print("note: the clipboard did not hold the test text (window focus or another app); copy not checked this run")
    if r["slowCallMs"] < SLOW_STATUS * 1000 * 0.9:
        problems.append("the slow call was not slow; the freeze check proves nothing")
    worst_gap, ticks = max(GAPS_MS), len(GAPS_MS)
    if worst_gap > 250:
        problems.append(f"window froze for {worst_gap:.0f} ms during a slow bridge call")
    if smoke.freeze_log:
        problems.append("freeze log has entries: " + smoke.freeze_log[:300])
    # And the log itself works: hold the main thread for 0.5 s and look for the entry.
    if not freeze_log_records_a_stall():
        problems.append("a 0.5 s stall was not written to the freeze log")
    print(f"main loop: longest gap {worst_gap:.0f} ms over {ticks} ticks, while one bridge call took {r['slowCallMs']:.0f} ms")
    if r["accentVar"].lower() != dt_app.ACCENT_COLORS[dt_app.system_accent()].lower():
        problems.append(f"accent {r['accentVar']} does not follow the system accent")
    print("screenshot:", SHOT)
    for p in problems:
        print("PROBLEM:", p)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
