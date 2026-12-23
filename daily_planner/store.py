"""Reading and writing Daily Planner files. Everything is plain JSON:

    ~/.local/share/daily-planner/days/YYYY-MM-DD.json   one file per day: work and personal lists, rough notes
    ~/.local/share/daily-planner/notes.json             saved notes (the same on every day)
    ~/.local/share/daily-planner/stickies.json          sticky notes (the same on every day)
    ~/.config/daily-planner/settings.json               reminders, appearance, notes options
    ~/.local/state/daily-planner/window.json            last window size
    ~/.local/state/daily-planner/reminder.json          when the last reminder went out

Writes are atomic (temp file + rename), so the reminder job never reads half a file.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path

from . import model, paths

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_HM_RE = re.compile(r"^\d{2}:\d{2}$")
HOUR_CHOICES = (1, 2, 3, 4, 5)
DEFAULT_REMINDERS = {"enabled": True, "every_hours": 3, "from": "10:00", "to": "19:00"}
THEMES = ("dark", "light")
# Ubuntu's accent colours (Yaru), plus "mono" for no accent. None means: follow the system accent.
ACCENTS = ("mono", "orange", "bark", "sage", "olive", "viridian", "prussiangreen", "blue", "purple", "magenta", "red")
DEFAULT_APPEARANCE = {"theme": "dark", "text_zoom": 1.0, "accent": None}
ZOOM_RANGE = (0.7, 2.0)
# Older settings stored the size with 110% as the normal size ("list_zoom", and before that "zoom").
LEGACY_ZOOM_BASE = 1.1
DEFAULT_NOTES = {"wrap": True}
MAX_NOTE = 200_000
_TAG_RE = re.compile(r"<[^>]*>")


# ---------------------------------------------------------------- files


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def read_json(path: Path):
    """Parsed JSON, or None if the file is missing. An unreadable file is moved aside, never overwritten."""
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        return None
    except (ValueError, UnicodeDecodeError) as exc:
        backup = path.with_name(f"{path.name}.corrupt-{datetime.now():%Y%m%d-%H%M%S}")
        os.replace(path, backup)
        print(f"daily-planner: {path} was unreadable ({exc}); moved it to {backup}", file=sys.stderr)
        return None


# ---------------------------------------------------------------- days


def check_date(value) -> str:
    if not isinstance(value, str) or not DATE_RE.match(value):
        raise ValueError(f"invalid date: {value!r}")
    date.fromisoformat(value)  # rejects impossible dates such as 2025-02-30
    return value


def day_path(day: str) -> Path:
    return paths.days_dir() / f"{check_date(day)}.json"


def empty_day(day: str) -> dict:
    return {"version": 1, "date": day, "lists": {name: [] for name in model.LISTS}, "notes": ""}


def _note(value) -> str:
    """Notes are small HTML (bold, italic, line breaks), cleaned by the UI before display."""
    return value[:MAX_NOTE] if isinstance(value, str) else ""


def note_is_blank(html: str) -> bool:
    return not _TAG_RE.sub("", html).replace("&nbsp;", " ").strip()


def normalize_day(raw, day: str) -> dict:
    lists = raw.get("lists") if isinstance(raw, dict) else None
    if not isinstance(lists, dict):
        lists = {}
    return {
        "version": 1,
        "date": day,
        "lists": {name: model.normalize_items(lists.get(name)) for name in model.LISTS},
        "notes": _note(raw.get("notes") if isinstance(raw, dict) else ""),  # the day's rough notes
    }


def has_content(day_data: dict) -> bool:
    if not note_is_blank(day_data.get("notes", "")):
        return True
    return any(item["text"].strip() for items in day_data["lists"].values() for item in items)


def load_day(day: str) -> dict:
    day = check_date(day)
    raw = read_json(day_path(day))
    return empty_day(day) if raw is None else normalize_day(raw, day)


def save_day(raw) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("day must be an object")
    day = check_date(raw.get("date"))
    data = normalize_day(raw, day)
    path = day_path(day)
    if not has_content(data) and not path.exists():
        return data  # nothing written yet: don't create empty files for every day the app was opened
    data["updated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    write_json(path, data)
    return data


def _day_files() -> list[str]:
    """Dates that have a file, newest first."""
    try:
        names = os.listdir(paths.days_dir())
    except FileNotFoundError:
        return []
    found = []
    for name in names:
        stem = name[:-5] if name.endswith(".json") else ""
        if DATE_RE.match(stem):
            try:
                found.append(check_date(stem))
            except ValueError:
                continue
    return sorted(found, reverse=True)


def overview(tag_days: int = 60) -> dict:
    """Per-day counts for the drawer, plus tags used recently (for the tag menu)."""
    days, counts = [], {}
    cutoff = (date.today() - timedelta(days=tag_days)).isoformat()
    for day in _day_files():
        data = load_day(day)
        if not has_content(data):
            continue
        days.append({"date": day, **{name: model.stats(data["lists"][name]) for name in model.LISTS}})
        if day >= cutoff:
            for items in data["lists"].values():
                for item in items:
                    for tag in item["tags"]:
                        counts[tag] = counts.get(tag, 0) + 1
    tags = [t for t in sorted(counts, key=lambda t: (-counts[t], t)) if t != model.DROPPED]
    return {"days": days, "tags": tags[:20]}


# ---------------------------------------------------------------- saved notes (the same on every day)


def _saved_note_path() -> Path:
    return paths.data_dir() / "notes.json"


#   notes.json, version 2: {"version": 2, "notes": [{"id", "title", "html", "created_at", "updated_at"}]}
#   Version 1 held a single note: {"version": 1, "saved": "<html>"}. It is converted once, into one note
#   called "Saved notes", and the old file is kept next to it as notes.v1.json.

MAX_TITLE = 120
MAX_NOTES = 500
LEGACY_NOTE_TITLE = "Saved notes"


def _stamp() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _clean_title(value) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:MAX_TITLE]


def _normalize_note(raw) -> dict | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not model.valid_id(raw["id"]):
        return None
    created = raw.get("created_at") if isinstance(raw.get("created_at"), str) else _stamp()
    return {
        "id": raw["id"],
        "title": _clean_title(raw.get("title")),
        "html": _note(raw.get("html")),
        "created_at": created,
        "updated_at": raw.get("updated_at") if isinstance(raw.get("updated_at"), str) else created,
    }


def _write_notes(notes: list[dict]) -> None:
    write_json(_saved_note_path(), {"version": 2, "notes": notes})


def load_notes() -> list[dict]:
    path = _saved_note_path()
    raw = read_json(path)
    if not isinstance(raw, dict):
        return []
    if raw.get("version") == 2 or isinstance(raw.get("notes"), list):
        notes, seen = [], set()
        for entry in raw.get("notes") or []:
            note = _normalize_note(entry)
            if note and note["id"] not in seen:
                seen.add(note["id"])
                notes.append(note)
        return notes[:MAX_NOTES]
    # version 1: one note for every day
    old = _note(raw.get("saved"))
    backup = path.with_name("notes.v1.json")
    if not backup.exists():
        write_json(backup, raw)
    notes = []
    if not note_is_blank(old):
        stamp = raw.get("updated_at") if isinstance(raw.get("updated_at"), str) else _stamp()
        notes.append({"id": model.new_id(), "title": LEGACY_NOTE_TITLE, "html": old, "created_at": stamp, "updated_at": stamp})
    _write_notes(notes)
    return notes


def save_note(raw) -> dict:
    """Create or update one saved note (matched by id). Returns the note as stored."""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not model.valid_id(raw["id"]):
        raise ValueError("note needs a valid id")
    notes = load_notes()
    existing = next((n for n in notes if n["id"] == raw["id"]), None)
    if existing is None and len(notes) >= MAX_NOTES:
        raise ValueError("too many saved notes")
    note = {
        "id": raw["id"],
        "title": _clean_title(raw.get("title")) if "title" in raw else (existing or {}).get("title", ""),
        "html": _note(raw.get("html")) if "html" in raw else (existing or {}).get("html", ""),
        "created_at": (existing or {}).get("created_at") or _stamp(),
        "updated_at": _stamp(),
    }
    if existing is None:
        notes.append(note)
    else:
        notes[notes.index(existing)] = note
    _write_notes(notes)
    return note


# ---------------------------------------------------------------- sticky notes (the same on every day)
#   stickies.json: {"version": 1, "notes": [{"id", "text", "created_at", "updated_at"}]}, in board order.

MAX_STICKIES = 200
MAX_STICKY_TEXT = 2000


def _stickies_path() -> Path:
    return paths.data_dir() / "stickies.json"


def _sticky_text(value) -> str:
    if not isinstance(value, str):
        return ""
    return value.replace("\r\n", "\n").replace("\r", "\n")[:MAX_STICKY_TEXT]


def load_stickies() -> list[dict]:
    raw = read_json(_stickies_path())
    entries = raw.get("notes") if isinstance(raw, dict) else None
    stickies, seen = [], set()
    for entry in entries if isinstance(entries, list) else []:
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not model.valid_id(entry["id"]):
            continue
        if entry["id"] in seen:
            continue
        seen.add(entry["id"])
        created = entry.get("created_at") if isinstance(entry.get("created_at"), str) else _stamp()
        stickies.append({
            "id": entry["id"],
            "text": _sticky_text(entry.get("text")),
            "created_at": created,
            "updated_at": entry.get("updated_at") if isinstance(entry.get("updated_at"), str) else created,
        })
    return stickies[:MAX_STICKIES]


def save_stickies(raw) -> list[dict]:
    """Replace the board with this list (order kept). Times are kept for notes whose text did not change."""
    if not isinstance(raw, list):
        raise ValueError("stickies must be a list")
    if len(raw) > MAX_STICKIES:
        raise ValueError(f"at most {MAX_STICKIES} sticky notes")
    old = {s["id"]: s for s in load_stickies()}
    stickies, seen = [], set()
    for entry in raw:
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not model.valid_id(entry["id"]):
            raise ValueError("each sticky note needs a valid id")
        if entry["id"] in seen:
            raise ValueError(f"duplicate sticky note id: {entry['id']}")
        seen.add(entry["id"])
        text = _sticky_text(entry.get("text"))
        before = old.get(entry["id"])
        now = _stamp()
        stickies.append({
            "id": entry["id"],
            "text": text,
            "created_at": before["created_at"] if before else now,
            "updated_at": before["updated_at"] if before and before["text"] == text else now,
        })
    path = _stickies_path()
    if stickies or path.exists():  # an empty board does not create a file
        write_json(path, {"version": 1, "notes": stickies})
    return stickies


def delete_note(note_id) -> bool:
    if not isinstance(note_id, str) or not model.valid_id(note_id):
        raise ValueError("invalid note id")
    notes = load_notes()
    kept = [n for n in notes if n["id"] != note_id]
    if len(kept) == len(notes):
        return False
    _write_notes(kept)
    return True


# ---------------------------------------------------------------- settings


def _settings_path() -> Path:
    return paths.config_dir() / "settings.json"


def _minutes(hm: str) -> int:
    return int(hm[:2]) * 60 + int(hm[3:])


def _hm(value, fallback: str) -> str:
    if isinstance(value, str) and _HM_RE.match(value) and int(value[:2]) < 24 and int(value[3:]) < 60:
        return value
    return fallback


def normalize_settings(raw) -> dict:
    rem = raw.get("reminders") if isinstance(raw, dict) else None
    rem = rem if isinstance(rem, dict) else {}
    enabled = rem.get("enabled", DEFAULT_REMINDERS["enabled"])
    every = rem.get("every_hours", DEFAULT_REMINDERS["every_hours"])
    if isinstance(every, bool) or every not in HOUR_CHOICES:
        every = DEFAULT_REMINDERS["every_hours"]
    start = _hm(rem.get("from"), DEFAULT_REMINDERS["from"])
    end = _hm(rem.get("to"), DEFAULT_REMINDERS["to"])
    if _minutes(end) <= _minutes(start):
        end = "23:59" if _minutes(start) >= _minutes(DEFAULT_REMINDERS["to"]) else DEFAULT_REMINDERS["to"]
    look = raw.get("appearance") if isinstance(raw, dict) else None
    look = look if isinstance(look, dict) else {}
    theme = look.get("theme") if look.get("theme") in THEMES else DEFAULT_APPEARANCE["theme"]
    # text_zoom scales the task list, the open note and the sticky-note text (100% = the normal size).
    # Older settings counted 110% as normal; they carry over so the text keeps the size it had.
    zoom = look.get("text_zoom")
    if zoom is None:
        legacy = look.get("list_zoom", look.get("zoom"))
        valid = isinstance(legacy, (int, float)) and not isinstance(legacy, bool) and legacy == legacy
        zoom = legacy / LEGACY_ZOOM_BASE if valid else DEFAULT_APPEARANCE["text_zoom"]
    if isinstance(zoom, bool) or not isinstance(zoom, (int, float)) or zoom != zoom:
        zoom = DEFAULT_APPEARANCE["text_zoom"]
    zoom = round(min(max(float(zoom), ZOOM_RANGE[0]), ZOOM_RANGE[1]), 2)
    accent = look.get("accent") if look.get("accent") in ACCENTS else None
    notes = raw.get("notes") if isinstance(raw, dict) else None
    notes = notes if isinstance(notes, dict) else {}
    wrap = notes.get("wrap", DEFAULT_NOTES["wrap"])
    return {
        "reminders": {
            "enabled": enabled if isinstance(enabled, bool) else True,
            "every_hours": every,
            "from": start,
            "to": end,
        },
        "appearance": {"theme": theme, "text_zoom": zoom, "accent": accent},
        "notes": {"wrap": wrap if isinstance(wrap, bool) else DEFAULT_NOTES["wrap"]},
    }


def load_settings() -> dict:
    return normalize_settings(read_json(_settings_path()))


def save_settings(raw) -> dict:
    settings = normalize_settings(raw)
    write_json(_settings_path(), settings)
    return settings


# ---------------------------------------------------------------- state


def load_window() -> dict:
    raw = read_json(paths.state_dir() / "window.json")
    raw = raw if isinstance(raw, dict) else {}

    def size(key, fallback, low):
        value = raw.get(key)
        return value if isinstance(value, int) and not isinstance(value, bool) and low <= value <= 20000 else fallback

    return {
        "width": size("width", 1180, 720),
        "height": size("height", 760, 460),
        "maximized": raw.get("maximized") is True,
    }


def save_window(width: int, height: int, maximized: bool) -> None:
    write_json(paths.state_dir() / "window.json", {"width": width, "height": height, "maximized": maximized})


def load_last_reminder() -> datetime | None:
    raw = read_json(paths.state_dir() / "reminder.json")
    try:
        value = datetime.fromisoformat(raw["last_at"])
    except (TypeError, KeyError, ValueError):
        return None
    return value.astimezone().replace(tzinfo=None) if value.tzinfo else value


def save_last_reminder(when: datetime) -> None:
    # astimezone() reads a naive datetime as local time and adds the offset.
    write_json(paths.state_dir() / "reminder.json", {"last_at": when.astimezone().isoformat(timespec="seconds")})
