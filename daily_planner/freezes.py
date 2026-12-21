"""Freeze log: notes when the window's main thread stops answering, and what it was doing.

A small timer on the main thread ticks every 50 ms. A watcher thread checks it; when the main
thread has been silent for longer than THRESHOLD, the watcher records where the main thread is
(a Python stack trace: file names, line numbers and function names, never task or note text).
When the main thread comes back, the length of the freeze is added.

Written to ~/.local/state/daily-planner/freezes.log, capped at about 200 KB.
"""

from __future__ import annotations

import os
import sys
import threading
import time
import traceback
from datetime import datetime

from gi.repository import GLib

from . import paths

THRESHOLD = 0.25  # seconds
TICK_MS = 50
MAX_BYTES = 200_000

STARTUP_GRACE = 3.0  # seconds; the first draw of the window is allowed to take a moment

_last = time.monotonic()
_armed_at = 0.0
_frozen_since: float | None = None
_main_thread_id = threading.main_thread().ident
_lock = threading.Lock()
started = False


def log_path():
    return paths.state_dir() / "freezes.log"


def _write(text: str) -> None:
    path = log_path()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.stat().st_size > MAX_BYTES:
            os.replace(path, path.with_suffix(".log.1"))
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as fh:
            fh.write(text)
    except OSError as exc:
        print(f"daily-planner: could not write freeze log: {exc}", file=sys.stderr)


def _tick() -> bool:
    global _last, _frozen_since
    now = time.monotonic()
    with _lock:
        since = _frozen_since
        _frozen_since = None
        _last = now
    if since is not None:
        _write(f"  main thread answered again after {now - since + THRESHOLD:.2f} s\n\n")
    return True


def _watch() -> None:
    global _frozen_since
    while True:
        time.sleep(THRESHOLD / 2)
        now = time.monotonic()
        if now < _armed_at:
            continue
        with _lock:
            stalled = now - _last > THRESHOLD and _frozen_since is None
            if stalled:
                _frozen_since = now
        if stalled:
            frame = sys._current_frames().get(_main_thread_id)
            stack = "".join(traceback.format_stack(frame)) if frame else "  (no Python frame: busy in GTK or WebKit)\n"
            _write(f"{datetime.now().isoformat(timespec='seconds')} main thread silent for over {THRESHOLD:.2f} s, at:\n{stack}")


def start() -> None:
    """Call once, from the main thread, before the main loop runs."""
    global started, _armed_at, _last
    if started:
        return
    started = True
    _armed_at = time.monotonic() + STARTUP_GRACE
    _last = _armed_at
    GLib.timeout_add(TICK_MS, _tick)
    threading.Thread(target=_watch, name="freeze-watch", daemon=True).start()
