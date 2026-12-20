"""Smoke test of the real window (GTK + WebKitGTK) against a throwaway data folder.

Opens the app for a few seconds, checks that the page booted through the Python
bridge, that a save reaches the JSON file, and that the bundled font loaded; then
writes a screenshot and quits.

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
from daily_planner import paths, store  # noqa: E402

SHOT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(tempfile.gettempdir(), "daily-planner-webkit.png")
TODAY = date.today().isoformat()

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
await window.Bridge.call('saveNote', { html: 'Keep <b>this</b>' });
const order = [...document.querySelector('.column').children].map(n => n.className);
const look = await window.Bridge.call('saveSettings', { settings: Object.assign({}, s.settings, { appearance: { theme: 'light', zoom: 1.1 } }) });
document.documentElement.dataset.theme = look.settings.appearance.theme;
return JSON.stringify({
  native: window.Bridge.native,
  calendarSelected: cal ? cal.dataset.date : null,
  order,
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
            view.call_async_javascript_function(CHECK_JS, -1, None, None, None, None, self._on_checked)

    def _on_checked(self, view, res):
        from gi.repository import Adw

        try:
            value = view.call_async_javascript_function_finish(res)
            self.result = json.loads(value.to_string())
        except GLib.Error as exc:
            self.failed = exc.message
            self.quit()
            return
        self.result["nativeZoom"] = round(view.get_zoom_level(), 2)
        self.result["windowDark"] = Adw.StyleManager.get_default().get_dark()
        GLib.timeout_add(900, self._snapshot)

    def _snapshot(self):
        """Whole window, header bar included."""
        from gi.repository import Gtk

        win = self.window
        snap = Gtk.Snapshot()
        Gtk.WidgetPaintable.new(win).snapshot(snap, win.get_width(), win.get_height())
        try:
            win.get_renderer().render_texture(snap.to_node(), None).save_to_png(SHOT)
        except GLib.Error as exc:
            self.failed = "snapshot: " + exc.message
        win.close()  # goes through the normal close path (flush, window size)
        GLib.timeout_add(2500, lambda: (self.quit(), False)[1])
        return False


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
    if not (r["savedTheme"] == "light" and r["nativeZoom"] == 1.1 and r["windowDark"] is False):
        problems.append("theme/zoom from the page did not reach the window")
    if json.loads((Path(HOME) / "config" / "settings.json").read_text())["appearance"] != {"theme": "light", "zoom": 1.1, "accent": None}:
        problems.append("appearance was not saved to settings.json")
    if store.load_saved_note() != "Keep <b>this</b>":
        problems.append("saved note did not reach notes.json")
    if r["order"] != ["progress", "calendar", "notes"]:
        problems.append(f"right column order is {r['order']}")
    if r["accentVar"].lower() != dt_app.ACCENT_COLORS[dt_app.system_accent()].lower():
        problems.append(f"accent {r['accentVar']} does not follow the system accent")
    print("screenshot:", SHOT)
    for p in problems:
        print("PROBLEM:", p)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
