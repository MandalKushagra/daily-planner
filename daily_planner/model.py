"""List rules shared by storage and reminders. Keep in step with ui/model.js.

A list is a flat array of items with an indentation ``level``; an item's children
are the items right after it with a greater level (the way Google Docs lists work).
"""

from __future__ import annotations

import re
import secrets
import time

LISTS = ("work", "personal")
DROPPED = "dropped"
MAX_LEVEL = 4
MAX_ITEMS = 500
MAX_TEXT = 2000
MAX_TAGS = 12
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def valid_id(value: str) -> bool:
    return bool(_ID_RE.match(value))


def new_id() -> str:
    return format(int(time.time() * 1000), "x") + secrets.token_hex(3)


def normalize_tag(value) -> str:
    if not isinstance(value, str):
        return ""
    tag = value.strip().lstrip("#").lower()
    tag = re.sub(r"\s+", "-", tag)
    tag = re.sub(r"[^\w-]+", "", tag)
    return tag[:24].strip("-")


def normalize_items(raw) -> list[dict]:
    """Validate items read from disk or sent by the UI; anything malformed is repaired or skipped."""
    items: list[dict] = []
    if not isinstance(raw, list):
        return items
    seen: set[str] = set()
    prev_level = -1
    for entry in raw:
        if len(items) >= MAX_ITEMS:
            break
        if not isinstance(entry, dict):
            continue
        text = entry.get("text", "")
        if not isinstance(text, str):
            text = "" if text is None else str(text)
        text = re.sub(r"[\r\n]+", " ", text)[:MAX_TEXT]

        level = entry.get("level", 0)
        if not isinstance(level, int) or isinstance(level, bool):
            level = 0
        level = max(0, min(level, MAX_LEVEL, prev_level + 1))

        tags: list[str] = []
        raw_tags = entry.get("tags")
        for value in raw_tags if isinstance(raw_tags, list) else []:
            name = normalize_tag(value)
            if name and name not in tags:
                tags.append(name)
            if len(tags) >= MAX_TAGS:
                break

        item_id = entry.get("id")
        if not isinstance(item_id, str) or not _ID_RE.match(item_id) or item_id in seen:
            item_id = new_id()
            while item_id in seen:
                item_id = new_id()
        seen.add(item_id)

        items.append({"id": item_id, "text": text, "level": level, "done": entry.get("done") is True, "tags": tags})
        prev_level = level
    return items


def dropped_flags(items: list[dict]) -> list[bool]:
    """An item counts as dropped when it, or any item above it in its branch, has the dropped tag."""
    flags: list[bool] = []
    stack: list[tuple[int, bool]] = []
    for item in items:
        while stack and stack[-1][0] >= item["level"]:
            stack.pop()
        flag = (bool(stack) and stack[-1][1]) or DROPPED in item["tags"]
        flags.append(flag)
        stack.append((item["level"], flag))
    return flags


def stats(items: list[dict]) -> dict:
    """Blank lines are ignored; dropped tasks are counted apart and do not affect the percentage."""
    total = done = dropped = 0
    for item, is_dropped in zip(items, dropped_flags(items)):
        if not item["text"].strip():
            continue
        if is_dropped:
            dropped += 1
            continue
        total += 1
        if item["done"]:
            done += 1
    return {
        "total": total,
        "done": done,
        "open": total - done,
        "dropped": dropped,
        "percent": done * 100 // total if total else 0,
    }


def pending_top(items: list[dict]) -> list[str]:
    """Texts of open tasks that are not inside another open task, in list order."""
    result: list[str] = []
    stack: list[tuple[int, bool]] = []  # (level, an open task is somewhere in this branch)
    for item, is_dropped in zip(items, dropped_flags(items)):
        while stack and stack[-1][0] >= item["level"]:
            stack.pop()
        under_open = bool(stack) and stack[-1][1]
        is_open = bool(item["text"].strip()) and not item["done"] and not is_dropped
        if is_open and not under_open:
            result.append(item["text"].strip())
        stack.append((item["level"], under_open or is_open))
    return result
