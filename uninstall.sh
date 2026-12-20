#!/usr/bin/env bash
# Removes what install.sh added. Your lists and settings are kept.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ID="dev.kushagra.DailyPlanner"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN="$HOME/.local/bin/daily-planner"
UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

systemctl --user disable --now daily-planner-remind.timer >/dev/null 2>&1 || true
rm -f "$UNITS/daily-planner-remind.timer" "$UNITS/daily-planner-remind.service"
systemctl --user daemon-reload || true

rm -f "$DATA_HOME/applications/$APP_ID.desktop" "$DATA_HOME/icons/hicolor/scalable/apps/$APP_ID.svg"
command -v update-desktop-database >/dev/null && update-desktop-database -q "$DATA_HOME/applications" || true

if [ -L "$BIN" ] && [ "$(readlink -f "$BIN")" = "$ROOT/bin/daily-planner" ]; then
  rm -f "$BIN"
fi

echo "Removed Daily Planner. Your lists are still in ${DATA_HOME/#"$HOME"/\~}/daily-planner/ and settings in ~/.config/daily-planner/."
