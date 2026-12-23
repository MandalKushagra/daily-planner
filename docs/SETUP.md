# Setup guide

## 1. Check the requirements

On Ubuntu 24.04 everything is already installed. On other systems, or if the installer says bindings are
missing:

```sh
sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-adw-1 gir1.2-webkit-6.0 libnotify-bin
```

## 2. Install

```sh
git clone https://github.com/MandalKushagra/daily-planner.git
cd daily-planner
./install.sh
```

Keep the cloned folder where it is: the app runs from it. If you move the folder later, run `./install.sh`
again from the new place.

The installer adds, for your user only:

| What | Where |
| --- | --- |
| `daily-planner` command (a link to `bin/daily-planner`) | `~/.local/bin/` |
| menu entry and icon | `~/.local/share/applications/`, `~/.local/share/icons/` |
| reminder timer | `~/.config/systemd/user/daily-planner-remind.{service,timer}` |

## 3. Pin it to the dock

Open **Daily Planner** from the app grid (press the Super key and type "planner"), then right-click its icon
in the dock and choose **Pin to Dash**.

## 4. Set it up

Open the menu (top left):

- **Appearance:** dark or light, an accent colour, and text size.
- **Reminders:** how often (1 to 5 hours, or off) and your work hours. "Send now" shows one immediately, which
  is a quick way to check notifications work.

## Updating

```sh
cd daily-planner
git pull
```

Close and reopen the app. Run `./install.sh` again only if the release notes say so (for example, when the
icon or the reminder timer changed).

## Uninstalling

```sh
./uninstall.sh
```

This removes the command, menu entry, icon and timer. Your lists and settings stay in
`~/.local/share/daily-planner` and `~/.config/daily-planner`; delete those folders too if you want them gone.

## Troubleshooting

**No reminder notifications.**
Reminders only fire within your work hours, only for the work list, and only when something is open.
Do Not Disturb hides them as pop-ups on purpose (they still appear in the list under the clock). Check what
each run did:

```sh
systemctl --user list-timers daily-planner-remind.timer   # is the timer active, when is the next check
journalctl --user -u daily-planner-remind.service -n 20   # "sent", "not due", "nothing pending" or "off"
daily-planner --remind --now                              # send one right away
```

**The app does not appear in the app grid.** Log out and back in once; GNOME sometimes reads new menu
entries only at login.

**`chmod: cannot access ...` during install** on a folder whose path contains a space. Some endpoint-security
tools replace `chmod` with a wrapper that splits paths on spaces. The installer works around this; if you see
it elsewhere, clone into a path without spaces.

**A message about the WebKit sandbox.** Ubuntu 24.04 blocks the user namespaces that WebKit's sandbox uses for
apps without their own AppArmor profile. The app detects this and runs without that sandbox; it only ever
loads its own files from `ui/`.

**The window stops responding.** Look in `~/.local/state/daily-planner/freezes.log`; each entry says when
it happened and which part of the app was busy (no task or note text).

**Something looks wrong in the interface.** Start it with the web inspector enabled and check the console:

```sh
DAILY_PLANNER_DEV=1 daily-planner
```
