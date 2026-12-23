"""Backend tests: list rules, storage and the reminder schedule.  Run: python3 -m unittest discover -s tests"""

import json
import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from daily_planner import model, paths, reminders, store  # noqa: E402


def item(level, text, done=False, tags=None):
    return {"id": f"i{level}{abs(hash(text)) % 10**6}", "level": level, "text": text, "done": done, "tags": tags or []}


class IsolatedHome(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._old = os.environ.get("DAILY_PLANNER_HOME")
        os.environ["DAILY_PLANNER_HOME"] = self._tmp.name

    def tearDown(self):
        if self._old is None:
            os.environ.pop("DAILY_PLANNER_HOME", None)
        else:
            os.environ["DAILY_PLANNER_HOME"] = self._old
        self._tmp.cleanup()


class ModelTests(unittest.TestCase):
    def test_stats_skip_blank_and_dropped_branches(self):
        items = [
            item(0, "Write notes", done=True),
            item(0, "Old report", tags=["dropped"]),
            item(1, "sub of dropped"),
            item(0, "   "),
            item(0, "Schedule team review"),
        ]
        self.assertEqual(
            model.stats(items), {"total": 2, "done": 1, "open": 1, "dropped": 2, "percent": 50}
        )

    def test_percent_rounds_down(self):
        items = [item(0, f"t{i}", done=i < 2) for i in range(3)]
        self.assertEqual(model.stats(items)["percent"], 66)
        self.assertEqual(model.stats([])["percent"], 0)

    def test_pending_top_lists_outermost_open_tasks(self):
        items = [
            item(0, "Release checklist"),
            item(1, "run tests"),
            item(0, "Done parent", done=True),
            item(1, "open child of done parent"),
            item(0, "Dropped", tags=["dropped"]),
            item(1, "child of dropped"),
            item(0, ""),
        ]
        self.assertEqual(model.pending_top(items), ["Release checklist", "open child of done parent"])

    def test_normalize_items_repairs_bad_input(self):
        raw = [
            {"id": "a", "text": "one\nline", "level": 3, "done": "yes", "tags": ["#Urgent", "urgent", "  Follow Up "]},
            {"id": "a", "text": 42, "level": True},
            "junk",
            {"text": None, "level": 9},
        ]
        out = model.normalize_items(raw)
        self.assertEqual([i["level"] for i in out], [0, 0, 1])
        self.assertEqual(out[0]["text"], "one line")
        self.assertFalse(out[0]["done"])
        self.assertEqual(out[0]["tags"], ["urgent", "follow-up"])
        self.assertEqual(out[1]["text"], "42")
        self.assertNotEqual(out[1]["id"], "a")  # duplicate ids are replaced
        self.assertEqual(out[2]["text"], "")


class StoreTests(IsolatedHome):
    def test_round_trip_and_file_layout(self):
        day = {"date": "2026-11-26", "lists": {"work": [item(0, "Alerts review", tags=["urgent"])], "personal": []}}
        store.save_day(day)
        path = paths.days_dir() / "2026-11-26.json"
        on_disk = json.loads(path.read_text())
        self.assertEqual(on_disk["lists"]["work"][0]["text"], "Alerts review")
        self.assertEqual(store.load_day("2026-11-26")["lists"]["work"][0]["tags"], ["urgent"])
        self.assertEqual(list(path.parent.glob(".*.tmp")), [])

    def test_empty_day_is_not_written_until_something_is_typed(self):
        store.save_day({"date": "2026-11-26", "lists": {"work": [item(0, "")], "personal": []}})
        self.assertFalse((paths.days_dir() / "2026-11-26.json").exists())

    def test_clearing_an_existing_day_is_saved(self):
        store.save_day({"date": "2026-11-26", "lists": {"work": [item(0, "x")]}})
        store.save_day({"date": "2026-11-26", "lists": {"work": [item(0, "")]}})
        self.assertEqual(store.load_day("2026-11-26")["lists"]["work"][0]["text"], "")

    def test_rejects_paths_and_impossible_dates(self):
        for bad in ("../../etc/passwd", "2026-02-30", "2026-1-1", None, 20261126):
            with self.assertRaises(ValueError):
                store.load_day(bad)
            with self.assertRaises(ValueError):
                store.save_day({"date": bad, "lists": {}})

    def test_corrupt_file_is_moved_aside(self):
        folder = paths.days_dir()
        folder.mkdir(parents=True)
        (folder / "2026-11-25.json").write_text("{not json")
        self.assertEqual(store.load_day("2026-11-25")["lists"]["work"], [])
        self.assertEqual(len(list(folder.glob("2026-11-25.json.corrupt-*"))), 1)

    def test_overview_counts_and_recent_tags(self):
        today = datetime.now().date().isoformat()
        store.save_day({"date": today, "lists": {"work": [item(0, "a", True, ["urgent"]), item(0, "b", tags=["dropped"])]}})
        store.save_day({"date": "2001-01-01", "lists": {"work": [item(0, "old", tags=["ancient"])]}})
        result = store.overview()
        self.assertEqual([d["date"] for d in result["days"]], [today, "2001-01-01"])
        self.assertEqual(result["days"][0]["work"]["percent"], 100)
        self.assertEqual(result["tags"], ["urgent"])  # "dropped" is built in; old tags are left out

    def test_settings_normalization(self):
        self.assertEqual(store.load_settings()["reminders"], store.DEFAULT_REMINDERS)
        saved = store.save_settings({"reminders": {"enabled": False, "every_hours": 4, "from": "09:30", "to": "18:00"}})
        self.assertEqual(saved["reminders"], {"enabled": False, "every_hours": 4, "from": "09:30", "to": "18:00"})
        fixed = store.normalize_settings({"reminders": {"enabled": "no", "every_hours": True, "from": "25:00", "to": "08:00"}})
        self.assertEqual(fixed["reminders"], {"enabled": True, "every_hours": 3, "from": "10:00", "to": "19:00"})

    def test_appearance_settings(self):
        self.assertEqual(store.load_settings()["appearance"], {"theme": "dark", "text_zoom": 1.0, "accent": None})
        saved = store.save_settings({"appearance": {"theme": "light", "text_zoom": 1.25, "accent": "prussiangreen"}})
        self.assertEqual(saved["appearance"], {"theme": "light", "text_zoom": 1.25, "accent": "prussiangreen"})
        self.assertEqual(saved["reminders"], store.DEFAULT_REMINDERS, "other sections keep their defaults")
        for bad, expected in ((9, 2.0), (0.1, 0.7), (float("nan"), 1.0), ("2", 1.0), (True, 1.0)):
            fixed = store.normalize_settings({"appearance": {"theme": "neon", "text_zoom": bad, "accent": "pink"}})["appearance"]
            self.assertEqual(fixed, {"theme": "dark", "text_zoom": expected, "accent": None})

    def test_old_zoom_settings_keep_their_size(self):
        # 110% used to be the normal size; it is now 100%
        for old, expected in (({"list_zoom": 1.1}, 1.0), ({"list_zoom": 1.4}, 1.27), ({"zoom": 1.1}, 1.0), ({"list_zoom": "x"}, 1.0)):
            got = store.normalize_settings({"appearance": dict(old, theme="dark", accent="blue")})["appearance"]
            self.assertEqual(got, {"theme": "dark", "text_zoom": expected, "accent": "blue"}, old)
        new = store.normalize_settings({"appearance": {"text_zoom": 1.2, "list_zoom": 1.1}})["appearance"]
        self.assertEqual(new["text_zoom"], 1.2, "the new key wins")
        self.assertEqual(store.normalize_settings({"notes": {"wrap": False, "mode": "saved"}})["notes"], {"wrap": False},
                         "the old Rough/Saved mode is dropped")

    def test_notes_settings(self):
        self.assertEqual(store.load_settings()["notes"], {"wrap": True})
        self.assertEqual(store.save_settings({"notes": {"wrap": False}})["notes"], {"wrap": False})
        self.assertEqual(store.normalize_settings({"notes": {"wrap": "no"}})["notes"], {"wrap": True})

    def test_rough_notes_belong_to_the_day(self):
        store.save_day({"date": "2026-11-26", "lists": {"work": [item(0, "")]}, "notes": "Call at <b>4</b>"})
        self.assertEqual(store.load_day("2026-11-26")["notes"], "Call at <b>4</b>", "a day with only notes is saved")
        self.assertEqual(store.load_day("2026-11-27")["notes"], "", "a new day starts with empty rough notes")
        self.assertEqual([d["date"] for d in store.overview()["days"]], ["2026-11-26"])
        store.save_day({"date": "2026-11-28", "lists": {}, "notes": "<div><br></div>"})
        self.assertFalse((paths.days_dir() / "2026-11-28.json").exists(), "blank notes do not create a file")
        self.assertEqual(store.normalize_day({"notes": 42}, "2026-11-26")["notes"], "")

    def test_saved_notes_create_update_delete(self):
        self.assertEqual(store.load_notes(), [])
        a = store.save_note({"id": "n1", "title": "  Useful\ncommands ", "html": "<div>git log</div>"})
        self.assertEqual((a["title"], a["html"]), ("Useful commands", "<div>git log</div>"))
        store.save_note({"id": "n2", "title": "Links"})
        updated = store.save_note({"id": "n1", "html": "<div>git status</div>"})
        self.assertEqual(updated["title"], "Useful commands", "a missing field keeps its value")
        self.assertEqual(updated["created_at"], a["created_at"])
        self.assertEqual([(n["id"], n["title"]) for n in store.load_notes()], [("n1", "Useful commands"), ("n2", "Links")])
        self.assertTrue(store.delete_note("n2"))
        self.assertFalse(store.delete_note("n2"))
        self.assertEqual([n["id"] for n in store.load_notes()], ["n1"])
        on_disk = json.loads((paths.data_dir() / "notes.json").read_text())
        self.assertEqual(on_disk["version"], 2)
        self.assertEqual(oct((paths.data_dir() / "notes.json").stat().st_mode & 0o777), "0o600")

    def test_saved_notes_reject_bad_ids(self):
        for bad in (None, "", "../x", "a b", 42):
            with self.assertRaises(ValueError):
                store.save_note({"id": bad, "title": "x"})
            with self.assertRaises(ValueError):
                store.delete_note(bad)

    def test_old_single_saved_note_becomes_one_tile(self):
        paths.data_dir().mkdir(parents=True, exist_ok=True)
        old = {"version": 1, "saved": "<b>DB</b><div>host</div>", "updated_at": "2026-12-01T10:00:00+05:30"}
        (paths.data_dir() / "notes.json").write_text(json.dumps(old))
        notes = store.load_notes()
        self.assertEqual([(n["title"], n["html"]) for n in notes], [("Saved notes", "<b>DB</b><div>host</div>")])
        self.assertEqual(json.loads((paths.data_dir() / "notes.v1.json").read_text()), old, "the old file is kept")
        self.assertEqual(store.load_notes(), notes, "converted once; the id stays the same")

    def test_old_blank_saved_note_gives_no_tile(self):
        paths.data_dir().mkdir(parents=True, exist_ok=True)
        (paths.data_dir() / "notes.json").write_text(json.dumps({"version": 1, "saved": "<div><br></div>"}))
        self.assertEqual(store.load_notes(), [])

    def test_last_reminder_round_trip(self):
        when = datetime(2026, 11, 26, 13, 0, 5)
        store.save_last_reminder(when)
        self.assertEqual(store.load_last_reminder(), when)


class StickyTests(IsolatedHome):
    def test_empty_board_writes_no_file(self):
        self.assertEqual(store.load_stickies(), [])
        self.assertEqual(store.save_stickies([]), [])
        self.assertFalse((paths.data_dir() / "stickies.json").exists())

    def test_order_text_and_times(self):
        first = store.save_stickies([{"id": "s1", "text": "Call\r\nvendor"}, {"id": "s2", "text": "Standup"}])
        self.assertEqual([(s["id"], s["text"]) for s in first], [("s1", "Call\nvendor"), ("s2", "Standup")])
        again = store.save_stickies([{"id": "s2", "text": "Standup 10:30"}, {"id": "s1", "text": "Call\nvendor"}])
        self.assertEqual([s["id"] for s in again], ["s2", "s1"], "board order is kept")
        s1_before = next(s for s in first if s["id"] == "s1")
        s1_after = next(s for s in again if s["id"] == "s1")
        self.assertEqual(s1_after["updated_at"], s1_before["updated_at"], "unchanged text keeps its time")
        self.assertEqual(s1_after["created_at"], s1_before["created_at"])
        self.assertEqual(store.load_stickies(), again)
        path = paths.data_dir() / "stickies.json"
        self.assertEqual(oct(path.stat().st_mode & 0o777), "0o600")
        self.assertEqual(json.loads(path.read_text())["version"], 1)

    def test_removing_the_last_note_keeps_an_empty_file(self):
        store.save_stickies([{"id": "s1", "text": "x"}])
        self.assertEqual(store.save_stickies([]), [])
        self.assertEqual(store.load_stickies(), [])

    def test_bad_input(self):
        for bad in (None, "x", {"id": "s1"}):
            with self.assertRaises(ValueError):
                store.save_stickies(bad)
        for bad in ([{"id": "../x", "text": "a"}], [{"text": "no id"}], [{"id": "s1"}, {"id": "s1"}]):
            with self.assertRaises(ValueError):
                store.save_stickies(bad)
        with self.assertRaises(ValueError):
            store.save_stickies([{"id": f"s{i}", "text": ""} for i in range(store.MAX_STICKIES + 1)])
        long = store.save_stickies([{"id": "s1", "text": "y" * 5000}])
        self.assertEqual(len(long[0]["text"]), store.MAX_STICKY_TEXT)

    def test_unreadable_entries_are_skipped_on_load(self):
        paths.data_dir().mkdir(parents=True, exist_ok=True)
        (paths.data_dir() / "stickies.json").write_text(json.dumps({"version": 1, "notes": [
            {"id": "ok", "text": "fine"}, {"id": "bad id", "text": "x"}, "junk", {"id": "ok", "text": "dup"}, {"id": "n2", "text": 7},
        ]}))
        self.assertEqual([(s["id"], s["text"]) for s in store.load_stickies()], [("ok", "fine"), ("n2", "")])


class ReminderTests(IsolatedHome):
    REM = {"enabled": True, "every_hours": 3, "from": "10:00", "to": "19:00"}

    def test_slots_and_next(self):
        day = datetime(2026, 11, 26).date()
        self.assertEqual([s.strftime("%H:%M") for s in reminders.slots(day, self.REM)], ["13:00", "16:00", "19:00"])
        self.assertEqual(reminders.next_at(datetime(2026, 11, 26, 13, 0), self.REM), datetime(2026, 11, 26, 16, 0))
        self.assertEqual(reminders.next_at(datetime(2026, 11, 26, 19, 30), self.REM), datetime(2026, 11, 27, 13, 0))
        self.assertIsNone(reminders.next_at(datetime(2026, 11, 26, 9), dict(self.REM, enabled=False)))

    def test_is_due(self):
        at = lambda h, m=0: datetime(2026, 11, 26, h, m)  # noqa: E731
        self.assertFalse(reminders.is_due(at(12, 45), self.REM, None))
        self.assertTrue(reminders.is_due(at(13), self.REM, None))
        self.assertFalse(reminders.is_due(at(13, 15), self.REM, at(13)))
        self.assertTrue(reminders.is_due(at(14, 30), self.REM, datetime(2026, 11, 25, 19)))  # woke up after 13:00
        self.assertFalse(reminders.is_due(at(21), self.REM, at(16)))  # after work hours, missed 19:00 is skipped

    def test_run_sends_only_work_tasks_once_per_slot(self):
        sent = []
        store.save_day({"date": "2026-11-26", "lists": {
            "work": [item(0, "Release checklist"), item(1, "run tests"), item(0, "Write notes", True)],
            "personal": [item(0, "Gym")],
        }})
        send = lambda title, body: sent.append((title, body)) or True  # noqa: E731
        self.assertEqual(reminders.run(datetime(2026, 11, 26, 13, 0), send=send), "sent")
        self.assertEqual(sent, [("2 tasks left today", "Release checklist")])
        self.assertEqual(reminders.run(datetime(2026, 11, 26, 13, 15), send=send), "not due")
        self.assertEqual(len(sent), 1)

    def test_run_quiet_when_nothing_pending_or_off(self):
        sent = []
        send = lambda *a: sent.append(a) or True  # noqa: E731
        self.assertEqual(reminders.run(datetime(2026, 11, 26, 13), send=send), "nothing pending")
        store.save_settings({"reminders": dict(self.REM, enabled=False)})
        self.assertEqual(reminders.run(datetime(2026, 11, 26, 16), send=send), "off")
        self.assertEqual(sent, [])
        self.assertEqual(reminders.run(datetime(2026, 11, 26, 16), force=True, send=send), "sent")
        self.assertEqual(sent[0][0], "Nothing left today")

    def test_message_truncates_long_lists(self):
        items = [item(0, f"task {i}") for i in range(8)]
        title, body = reminders.message(items)
        self.assertEqual(title, "8 tasks left today")
        self.assertEqual(body.splitlines()[-1], "+3 more")


class LegacyFolderTests(unittest.TestCase):
    """Moving data from the app's first name ("daily-todo") to "daily-planner"."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._env = {k: os.environ.get(k) for k in ("DAILY_PLANNER_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME")}
        os.environ.pop("DAILY_PLANNER_HOME", None)
        for key, sub in (("XDG_DATA_HOME", "share"), ("XDG_CONFIG_HOME", "config"), ("XDG_STATE_HOME", "state")):
            os.environ[key] = str(root / sub)
        self.root = root
        self._running = paths.legacy_app_running
        paths.legacy_app_running = lambda: False

    def tearDown(self):
        paths.legacy_app_running = self._running
        for key, value in self._env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self._tmp.cleanup()

    def _old_day(self):
        folder = self.root / "share" / "daily-todo" / "days"
        folder.mkdir(parents=True)
        (folder / "2026-11-26.json").write_text(json.dumps({"lists": {"work": [item(0, "Planning task")]}}))
        (self.root / "config" / "daily-todo").mkdir(parents=True)
        (self.root / "config" / "daily-todo" / "settings.json").write_text(json.dumps({"reminders": {"every_hours": 4}}))

    def test_old_folder_is_used_until_moved_then_moved(self):
        self._old_day()
        self.assertEqual(paths.days_dir(), self.root / "share" / "daily-todo" / "days")
        self.assertEqual(store.load_day("2026-11-26")["lists"]["work"][0]["text"], "Planning task")
        moved = paths.migrate_legacy()
        self.assertEqual(len(moved), 2)  # data and config; there was no state folder
        self.assertFalse((self.root / "share" / "daily-todo").exists())
        self.assertEqual(paths.days_dir(), self.root / "share" / "daily-planner" / "days")
        self.assertEqual(store.load_day("2026-11-26")["lists"]["work"][0]["text"], "Planning task")
        self.assertEqual(store.load_settings()["reminders"]["every_hours"], 4)

    def test_never_overwrites_and_waits_for_old_app(self):
        self._old_day()
        paths.legacy_app_running = lambda: True
        self.assertEqual(paths.migrate_legacy(), [])
        paths.legacy_app_running = lambda: False
        (self.root / "share" / "daily-planner").mkdir(parents=True)
        paths.migrate_legacy()
        self.assertTrue((self.root / "share" / "daily-todo" / "days" / "2026-11-26.json").exists())


if __name__ == "__main__":
    unittest.main()
