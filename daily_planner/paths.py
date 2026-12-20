"""Where Daily Planner keeps its own assets and the user's files (XDG base directories)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

APP_ID = "dev.kushagra.DailyPlanner"
APP_NAME = "Daily Planner"
SLUG = "daily-planner"

ROOT = Path(__file__).resolve().parent.parent
UI_DIR = ROOT / "ui"
ICON_FILE = ROOT / "data" / f"{APP_ID}.svg"


def _xdg(env: str, fallback: str) -> Path:
    value = os.environ.get(env, "")
    return Path(value) if os.path.isabs(value) else Path.home() / fallback


def _override(kind: str) -> Path | None:
    """DAILY_PLANNER_HOME puts every file under one folder (used by the tests)."""
    home = os.environ.get("DAILY_PLANNER_HOME", "")
    return Path(home) / kind if os.path.isabs(home) else None


LEGACY_SLUG = "daily-todo"  # folder name from when the app was called "Daily TODO"
LEGACY_APP_ID = "dev.kushagra.DailyTodo"
_BASES = {"data": ("XDG_DATA_HOME", ".local/share"), "config": ("XDG_CONFIG_HOME", ".config"), "state": ("XDG_STATE_HOME", ".local/state")}


def _dir(kind: str) -> Path:
    """The app's folder of this kind. Until the old "daily-todo" folder has been moved
    (see migrate_legacy) it is used as is, so nothing is ever split between two folders."""
    override = _override(kind)
    if override:
        return override
    base = _xdg(*_BASES[kind])
    new, old = base / SLUG, base / LEGACY_SLUG
    return old if not new.exists() and old.is_dir() else new


def data_dir() -> Path:
    return _dir("data")


def days_dir() -> Path:
    return data_dir() / "days"


def config_dir() -> Path:
    return _dir("config")


def state_dir() -> Path:
    return _dir("state")


def legacy_app_running() -> bool:
    """Is the old "Daily TODO" app still open? (It owns its app ID on the session bus.)"""
    try:
        out = subprocess.run(
            ["gdbus", "call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
             "--method", "org.freedesktop.DBus.NameHasOwner", LEGACY_APP_ID],
            capture_output=True, text=True, timeout=5,
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False
    return "true" in out


def migrate_legacy() -> list[str]:
    """Rename the old "daily-todo" folders to "daily-planner". Never overwrites, and does
    nothing while the old app is open (it would keep writing to the old folder)."""
    moved: list[str] = []
    if _override("data") or legacy_app_running():
        return moved
    for env, fallback in _BASES.values():
        base = _xdg(env, fallback)
        old, new = base / LEGACY_SLUG, base / SLUG
        if old.is_dir() and not new.exists():
            try:
                os.rename(old, new)
                moved.append(f"{old} -> {new}")
            except OSError as exc:
                print(f"daily-planner: could not move {old} to {new}: {exc}", file=sys.stderr)
    return moved


def display(path: Path) -> str:
    """Path with the home folder shortened to ~."""
    home = str(Path.home())
    text = str(path)
    return "~" + text[len(home):] if text == home or text.startswith(home + os.sep) else text
