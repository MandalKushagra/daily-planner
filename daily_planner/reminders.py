"""Reminders for the work list.

A systemd user timer runs ``daily-planner --remind`` every 15 minutes. Reminders are
due at fixed times: every N hours after the start of the work window, up to its
end (10:00 to 19:00 every 3 h gives 13:00, 16:00, 19:00). A slot missed while the
laptop was asleep fires once at the next check, unless the work window is over.
The personal list is never reminded about.
"""

from __future__ import annotations

import shutil
import subprocess
from datetime import date, datetime, time, timedelta

from . import model, paths, store

TIMER_UNIT = "daily-planner-remind.timer"
GRACE = timedelta(minutes=15)
MAX_LINES = 5


def _minutes(hm: str) -> int:
    return int(hm[:2]) * 60 + int(hm[3:])


def slots(day: date, rem: dict) -> list[datetime]:
    if not rem["enabled"]:
        return []
    step = rem["every_hours"] * 60
    start, end = _minutes(rem["from"]), _minutes(rem["to"])
    return [datetime.combine(day, time(m // 60, m % 60)) for m in range(start + step, end + 1, step)]


def next_at(now: datetime, rem: dict) -> datetime | None:
    for slot in slots(now.date(), rem) + slots(now.date() + timedelta(days=1), rem):
        if slot > now:
            return slot
    return None


def is_due(now: datetime, rem: dict, last: datetime | None) -> bool:
    window_end = datetime.combine(now.date(), time()) + timedelta(minutes=_minutes(rem["to"]))
    if now > window_end + GRACE:
        return False
    passed = [slot for slot in slots(now.date(), rem) if slot <= now]
    return bool(passed) and (last is None or last < passed[-1])


def message(items: list[dict]) -> tuple[str, str] | None:
    counts = model.stats(items)
    if counts["open"] == 0:
        return None
    names = model.pending_top(items)
    lines = names[:MAX_LINES]
    if len(names) > MAX_LINES:
        lines.append(f"+{len(names) - MAX_LINES} more")
    noun = "task" if counts["open"] == 1 else "tasks"
    return f"{counts['open']} {noun} left today", "\n".join(lines)


def notify(title: str, body: str) -> bool:
    exe = shutil.which("notify-send")
    if not exe:
        return False
    cmd = [
        exe,
        "--app-name", paths.APP_NAME,
        "--icon", str(paths.ICON_FILE),
        "--hint", f"string:desktop-entry:{paths.APP_ID}",
        "--", title, body,
    ]
    try:
        return subprocess.run(cmd, check=False, timeout=15).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def run(now: datetime | None = None, force: bool = False, send=notify) -> str:
    """Send the reminder if it is due (or right away with force). Returns what happened."""
    now = now or datetime.now()
    rem = store.load_settings()["reminders"]
    if not force:
        if not rem["enabled"]:
            return "off"
        if not is_due(now, rem, store.load_last_reminder()):
            return "not due"
        store.save_last_reminder(now)
    items = store.load_day(now.date().isoformat())["lists"]["work"]
    msg = message(items)
    if msg is None:
        if force:
            return "sent" if send("Nothing left today", "Today's work list is clear.") else "failed"
        return "nothing pending"
    return "sent" if send(*msg) else "failed"


def scheduler_active() -> bool:
    exe = shutil.which("systemctl")
    if not exe:
        return False
    try:
        result = subprocess.run([exe, "--user", "is-active", "--quiet", TIMER_UNIT], check=False, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0


def status(now: datetime | None = None) -> dict:
    now = now or datetime.now()
    rem = store.load_settings()["reminders"]
    upcoming = next_at(now, rem)
    return {
        "enabled": rem["enabled"],
        "next": upcoming.strftime("%H:%M") if upcoming else None,
        "tomorrow": bool(upcoming and upcoming.date() != now.date()),
        "scheduled": scheduler_active(),
    }
