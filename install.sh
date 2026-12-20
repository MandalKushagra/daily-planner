#!/usr/bin/env bash
# Installs Daily Planner for the current user (no sudo): a launcher in ~/.local/bin,
# the app icon and menu entry, and a systemd user timer for reminders.
# The app keeps running from this folder, so edits here take effect on next launch.
# Safe to run again after moving the folder or pulling changes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ID="dev.kushagra.DailyPlanner"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN="$HOME/.local/bin/daily-planner"
DESKTOP="$DATA_HOME/applications/$APP_ID.desktop"
ICON="$DATA_HOME/icons/hicolor/scalable/apps/$APP_ID.svg"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

if ! python3 - <<'PY' 2>/dev/null
import gi
for ns, v in (("Gtk", "4.0"), ("Adw", "1"), ("WebKit", "6.0"), ("JavaScriptCore", "6.0")):
    gi.require_version(ns, v)
from gi.repository import Adw, Gtk, JavaScriptCore, WebKit  # noqa: F401
PY
then
  echo "GTK 4 / WebKitGTK 6 Python bindings are missing. Install them with:" >&2
  echo "  sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-adw-1 gir1.2-webkit-6.0" >&2
  exit 1
fi
command -v notify-send >/dev/null || echo "note: notify-send not found (sudo apt install libnotify-bin); reminders will not show."

# upgrade from "Daily TODO": remove its launcher, menu entry, icon and timer. Its data folders are
# renamed to daily-planner now, or on the first start of Daily Planner if Daily TODO is still open.
OLD_ID="dev.kushagra.DailyTodo"
systemctl --user disable --now daily-todo-remind.timer >/dev/null 2>&1 || true
rm -f "$UNITS/daily-todo-remind.timer" "$UNITS/daily-todo-remind.service"
rm -f "$DATA_HOME/applications/$OLD_ID.desktop" "$DATA_HOME/icons/hicolor/scalable/apps/$OLD_ID.svg"
if [ -L "$HOME/.local/bin/daily-todo" ] && [ "$(readlink "$HOME/.local/bin/daily-todo")" = "$ROOT/bin/daily-todo" ]; then
  rm -f "$HOME/.local/bin/daily-todo"
fi
python3 "$ROOT/bin/daily-planner" --migrate
OLD_OPEN=0
gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
  --method org.freedesktop.DBus.NameHasOwner "$OLD_ID" 2>/dev/null | grep -q true && OLD_OPEN=1

# launcher
mkdir -p "$(dirname "$BIN")"
if [ -e "$BIN" ] && [ ! -L "$BIN" ]; then
  echo "$BIN exists and is not a link made by this script; leaving it alone." >&2
  exit 1
fi
# relative path: some endpoint-security chmod wrappers split arguments on spaces ("Daily Planner")
(cd "$ROOT" && chmod +x bin/daily-planner)
ln -sfn "$ROOT/bin/daily-planner" "$BIN"

# icon and menu entry. The entry names the icon by its full path, so a stale icon cache can't hide it.
install -Dm644 "$ROOT/data/$APP_ID.svg" "$ICON"
if [ -f "$DATA_HOME/icons/hicolor/icon-theme.cache" ] && command -v gtk-update-icon-cache >/dev/null; then
  gtk-update-icon-cache -q -f -t "$DATA_HOME/icons/hicolor" || true
fi
mkdir -p "$(dirname "$DESKTOP")"
sed -e "s|@EXEC@|$BIN|" -e "s|@ICON@|$ICON|" "$ROOT/data/$APP_ID.desktop.in" > "$DESKTOP"
chmod 644 "$DESKTOP"
command -v update-desktop-database >/dev/null && update-desktop-database -q "$DATA_HOME/applications" || true

# reminders
install -Dm644 "$ROOT/data/daily-planner-remind.service" "$UNITS/daily-planner-remind.service"
install -Dm644 "$ROOT/data/daily-planner-remind.timer" "$UNITS/daily-planner-remind.timer"
systemctl --user daemon-reload
systemctl --user enable --now daily-planner-remind.timer >/dev/null

echo "Installed Daily Planner."
if [ "$OLD_OPEN" = 1 ]; then
  echo "  The old Daily TODO window is still open: close it, then open Daily Planner. Your lists move over then."
fi
echo "  Open it from the app grid (search \"Daily Planner\"), then right-click its dock icon and choose Pin to Dash."
echo "  Your lists are saved in ${DATA_HOME/#"$HOME"/\~}/daily-planner/days/"
