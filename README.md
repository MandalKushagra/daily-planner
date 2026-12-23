# Daily Planner

A small, quiet desktop app for planning a work day on Ubuntu. Each day gets one page: the date as the title,
a nested checklist that you type like a Google Docs list, the day's progress, a calendar to move between days,
notes, and a board of sticky notes. It reminds you of what is still open every few hours, and keeps everything in plain JSON files
on your own machine.

![Daily Planner, dark theme with the Prussian green accent](docs/screenshot.png)

The design is deliberately plain: one thin typeface, small uppercase labels, greys, and a single accent colour
taken from Ubuntu's own palette.

## Features

- **A checklist that types like Google Docs.** Enter for a new line, Tab and Shift+Tab to indent and outdent,
  Backspace at the start of a line to join it with the one above. Sub-points get smaller as they go deeper.
- **Done and dropped.** Tick a line and it is struck through with a short animation. Mark a line *dropped*
  (Ctrl+D) when it no longer needs doing: it is struck through and left out of the percentage.
- **Parents follow their sub-points.** Ticking a line ticks its sub-points; ticking the last open sub-point
  ticks the parent; reopening a sub-point reopens the parent.
- **Tags** on any line (Ctrl+T or the small `+`), with your recent tags offered first.
- **Work and personal lists** for the same day, behind one switch. Only the work list sends reminders.
- **Progress ring** with done, open and dropped counts.
- **Calendar** to open any day; a dot marks days that have tasks.
- **Notes** in two columns. *Rough notes* belong to the day (a new day starts empty). Saved notes are tiles
  with a title, the same on every day: click a tile to open it, the dashed `+` tile to add one, double-click
  a title to rename it. Bold, italic, word wrap, and a copy button for the open note.
- **Sticky board** under the notes: short notes in a four-column grid, the same on every day. The dashed `+`
  card adds one, double-click edits it in place, the small `×` removes it (with Undo for a few seconds). Every
  note is the same size; longer text fades out at the bottom.
- **Reminders** every 1 to 5 hours within your work hours, listing the open work tasks.
- **Dark and light themes**, Ubuntu's ten accent colours (or none), and a text size (Ctrl + / Ctrl -)
  for the checklist, the open note and sticky-note text; calendar, progress and cards keep their size.
- **Local only.** No account, no network, no telemetry.

## Requirements

- Ubuntu 24.04 or newer, or another GNOME desktop with GTK 4, libadwaita and WebKitGTK 6.0.
- Python 3.10+ with PyGObject. All of this comes with Ubuntu 24.04; nothing is installed with pip.

## Install

```sh
git clone https://github.com/MandalKushagra/daily-planner.git
cd daily-planner
./install.sh
```

Then open **Daily Planner** from the app grid, right-click its icon in the dock and choose **Pin to Dash**.

The installer works for your user only and needs no sudo. It adds a launcher, the app icon and menu entry,
and a systemd user timer for reminders. The app runs straight from the cloned folder, so `git pull` updates
it. See [docs/SETUP.md](docs/SETUP.md) for details, updating, uninstalling and troubleshooting.

## Using it

| Keys | Does |
| --- | --- |
| Enter | new line (on an empty sub-point: outdent) |
| Tab / Shift Tab | indent / outdent; sub-points move along |
| Backspace at the start of a line | outdent, then join with the line above |
| Ctrl Enter, or click the box | done |
| Ctrl D | dropped |
| Ctrl T | tags |
| Alt Shift Up / Down | move a line with its sub-points |
| Ctrl Z / Ctrl Shift Z | undo / redo |
| Ctrl + / Ctrl - / Ctrl 0 | text larger / smaller / back to 100% |
| Ctrl B / Ctrl I | bold / italic in notes |
| Double-click a note tile (or F2) | rename it |
| Double-click a sticky note (or Enter when it is focused) | edit it; Esc or a click elsewhere stops |

Pasting several lines into the list (a Markdown list, for example) creates one item per line and keeps
`[ ]` / `[x]` checkboxes and indentation.

The menu (top left) holds the theme, accent colour, text size, reminder settings and the data folder.

## Your data

Everything is stored as plain JSON in your home folder, outside the project, so it never ends up in git:

| What | Where |
| --- | --- |
| Lists and rough notes, one file per day | `~/.local/share/daily-planner/days/YYYY-MM-DD.json` |
| Saved notes (titled tiles) | `~/.local/share/daily-planner/notes.json` |
| Sticky notes | `~/.local/share/daily-planner/stickies.json` |
| Settings | `~/.config/daily-planner/settings.json` |
| Window size, last reminder, freeze log | `~/.local/state/daily-planner/` |

If the window ever stops answering for more than a quarter of a second, `freezes.log` records where the app
was (file and function names only, never your text). Include it when reporting a hang.

Files are written atomically (temporary file, then rename) and readable only by you. To back up, copy
`~/.local/share/daily-planner`.

## How it works

The window is GTK 4 with libadwaita; the interface inside it is HTML, CSS and JavaScript shown by WebKitGTK,
and served from the app's own folder only. The page talks to Python through a single message bridge; calls are
handled one at a time on a background thread, so saving never holds up typing. Reminders come from a systemd user timer that runs `daily-planner --remind`
every 15 minutes and sends a desktop notification when one is due.

| Path | What |
| --- | --- |
| `daily_planner/app.py` | the window, the JavaScript-to-Python bridge, theme and zoom |
| `daily_planner/store.py` | reading, validating and writing the JSON files |
| `daily_planner/model.py` | list rules shared with the UI (progress, dropped, open tasks) |
| `daily_planner/reminders.py` | reminder schedule and notification |
| `daily_planner/paths.py` | where files live |
| `daily_planner/freezes.py` | the freeze log |
| `ui/` | the interface, and the bundled Inter font |
| `data/` | icon, menu entry template, systemd units |
| `tests/` | unit, end-to-end and real-window tests |

## Development

Open `ui/index.html?demo=sample` in any browser to work on the interface with sample data; add `&theme=light`
or `&accent=blue` to try the appearance options. In the app, set `DAILY_PLANNER_DEV=1` to enable the web
inspector (right-click, Inspect Element).

```sh
python3 -m unittest discover -s tests                  # storage, rules, reminders
node --test tests/                                     # list editing model
node --experimental-websocket tests/ui_e2e.mjs [dir]   # real key presses in headless Chrome
python3 tests/webkit_smoke.py [shot.png]               # opens the real window briefly
```

The end-to-end test needs Google Chrome and Node 20+.

## Credits

The interface uses [Inter](https://rsms.me/inter/) by Rasmus Andersson, bundled under the SIL Open Font
License (`ui/fonts/OFL.txt`). Accent colours are those of Ubuntu's Yaru theme.
