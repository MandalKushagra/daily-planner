"""Command line entry point: opens the window, or runs the reminder check for the systemd timer."""

from __future__ import annotations

import argparse
import sys


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    parser = argparse.ArgumentParser(prog="daily-planner", description="Daily Planner, a minimal daily checklist.")
    parser.add_argument("--remind", action="store_true", help="send the reminder if one is due (run by the systemd timer)")
    parser.add_argument("--now", action="store_true", help="with --remind: send it right away, ignoring the schedule")
    parser.add_argument("--migrate", action="store_true", help="move data from the old 'daily-todo' folders (run by install.sh)")
    args, rest = parser.parse_known_args(argv)

    if args.migrate:
        from . import paths

        for line in paths.migrate_legacy():
            print("moved", line)
        return 0

    if args.remind:
        from . import reminders

        print(reminders.run(force=args.now))
        return 0

    from .app import run_app

    return run_app(rest)
