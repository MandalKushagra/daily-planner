"""The desktop window: GTK 4 + libadwaita, with the UI (ui/) rendered by WebKitGTK.

The UI is served from a private ``dailyplanner://`` scheme and talks to Python through
one script message handler, "bridge": JS posts ``{"method", "params"}`` and gets a
JSON reply ``{"ok": true, "result": ...}`` or ``{"ok": false, "error": "..."}``.
"""

from __future__ import annotations

import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import traceback
from datetime import date

import gi

gi.require_version("Gdk", "4.0")
gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
gi.require_version("WebKit", "6.0")
gi.require_version("JavaScriptCore", "6.0")
from gi.repository import Adw, Gdk, Gio, GLib, Gtk, JavaScriptCore, WebKit  # noqa: E402

from . import freezes, paths, reminders, store  # noqa: E402

SCHEME = "dailyplanner"
ORIGIN = f"{SCHEME}://app/"
# Window colours per theme; keep in step with --bg / --fg-3 in ui/style.css.
THEME_COLORS = {"dark": ("#1f1f1f", "#9a9a9a"), "light": ("#fafaf8", "#6b6b6b")}
# Ubuntu (Yaru) accent colours; keep in step with ACCENTS in ui/app.js.
ACCENT_COLORS = {
    "orange": "#E95420", "bark": "#787859", "sage": "#657B69", "olive": "#4B8501", "viridian": "#03875B",
    "prussiangreen": "#308280", "blue": "#0073E5", "purple": "#7764D8", "magenta": "#B34CB3", "red": "#DA3450",
}


def system_accent() -> str:
    """The Ubuntu accent colour, read from the Yaru theme name (e.g. "Yaru-prussiangreen-dark")."""
    try:
        interface = Gio.Settings.new("org.gnome.desktop.interface")
        if "accent-color" in interface.props.settings_schema.list_keys():  # GNOME 47 and later
            name = {"teal": "prussiangreen", "green": "viridian", "pink": "magenta", "slate": "bark", "yellow": "olive"}
            value = interface.get_string("accent-color")
            value = name.get(value, value)
            if value in ACCENT_COLORS:
                return value
        parts = interface.get_string("gtk-theme").lower().split("-")
    except GLib.Error:
        return "orange"
    if parts and parts[0] == "yaru" and len(parts) > 1 and parts[1] in ACCENT_COLORS:
        return parts[1]
    return "orange"
DEV = bool(os.environ.get("DAILY_PLANNER_DEV"))
MIME_TYPES = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
}

def _gtk_css(theme: str, accent: str) -> str:
    bg, fg = THEME_COLORS[theme]
    color = ACCENT_COLORS.get(accent, "#808080" if accent == "mono" else ACCENT_COLORS["orange"])
    return f"""
@define-color accent_bg_color {color};
@define-color accent_color {color};
@define-color window_bg_color {bg};
@define-color window_fg_color {fg};
@define-color view_bg_color {bg};
@define-color headerbar_bg_color {bg};
@define-color headerbar_backdrop_color {bg};
@define-color headerbar_fg_color {fg};
@define-color headerbar_border_color {bg};
@define-color headerbar_shade_color transparent;
headerbar.daily-planner {{ min-height: 36px; box-shadow: none; }}
headerbar.daily-planner windowcontrols button {{ min-height: 22px; min-width: 22px; }}
"""


def _use_sandbox_if_possible() -> None:
    """WebKit runs its web process inside bubblewrap. Ubuntu 24.04 blocks the user
    namespaces bubblewrap needs for apps without their own AppArmor profile, and
    WebKit then aborts. In that case run without it: this window only ever shows
    the app's own files from ui/ (every other navigation is refused), which is
    the situation the sandbox is least needed for."""
    if "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS" in os.environ:
        return
    bwrap = shutil.which("bwrap")
    try:
        works = bool(bwrap) and subprocess.run(
            [bwrap, "--unshare-user", "--ro-bind", "/", "/", "true"], capture_output=True, timeout=5
        ).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        works = False
    if not works:
        os.environ["WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS"] = "1"


def _serve(request: WebKit.URISchemeRequest) -> None:
    """Serve files from ui/ for dailyplanner://app/..., and nothing outside it."""
    rel = (request.get_path() or "/").lstrip("/") or "index.html"
    root = paths.UI_DIR.resolve()
    target = (root / rel).resolve()
    if root not in target.parents or not target.is_file():
        error = GLib.Error.new_literal(Gio.io_error_quark(), f"not found: {rel}", int(Gio.IOErrorEnum.NOT_FOUND))
        request.finish_error(error)
        return
    data = GLib.Bytes.new(target.read_bytes())
    response = WebKit.URISchemeResponse.new(Gio.MemoryInputStream.new_from_bytes(data), data.get_size())
    response.set_content_type(MIME_TYPES.get(target.suffix, "application/octet-stream"))
    request.finish_with_response(response)


class Bridge:
    """Methods the web UI can call. Each takes a params dict and returns JSON-serialisable data.

    Calls run one at a time, in the order they arrive, on a background thread, so file writes and
    `systemctl` never hold up the window (a stalled main thread is what makes GNOME show
    "not responding"). Anything that touches GTK is handed back to the main thread with `on_main`.
    """

    def __init__(self, window: "MainWindow"):
        self._window = window
        self._queue: queue.Queue = queue.Queue()
        self.methods = {
            "init": self.init,
            "loadDay": lambda p: store.load_day(p.get("date")),
            "saveDay": self.save_day,
            "overview": lambda p: store.overview(),
            "saveSettings": self.save_settings,
            "reminderStatus": lambda p: reminders.status(),
            "sendReminder": lambda p: {"result": reminders.run(force=True)},
            "openDataFolder": self.open_data_folder,
            "saveNote": lambda p: {"note": store.save_note(p.get("note"))},
            "deleteNote": lambda p: {"deleted": store.delete_note(p.get("id"))},
            "saveStickies": lambda p: {"stickies": store.save_stickies(p.get("stickies"))},
            "copyText": self.copy_text,
        }
        threading.Thread(target=self._work, name="bridge", daemon=True).start()

    # -- methods (these run on the bridge thread)

    def init(self, _params):
        return {
            "today": date.today().isoformat(),
            "settings": store.load_settings(),
            "systemAccent": self._window.system_accent,
            "notes": store.load_notes(),
            "stickies": store.load_stickies(),
            "reminder": reminders.status(),
            "dataDir": paths.display(paths.days_dir()),
            **store.overview(),
        }

    def save_day(self, params):
        store.save_day(params.get("day"))
        return {"saved": True}

    def save_settings(self, params):
        settings = store.save_settings(params.get("settings"))
        on_main(self._window.apply_appearance, settings["appearance"])
        return {"settings": settings, "reminder": reminders.status()}

    def open_data_folder(self, _params):
        folder = paths.days_dir()
        folder.mkdir(parents=True, exist_ok=True)
        on_main(Gio.AppInfo.launch_default_for_uri, folder.as_uri(), None)
        return {"opened": True}

    def copy_text(self, params):
        text = params.get("text")
        if not isinstance(text, str):
            raise ValueError("text must be a string")
        on_main(lambda: self._window.get_clipboard().set(text))
        return {"copied": True}

    # -- dispatch

    def submit(self, raw: str, done) -> None:
        """Queue one call; `done(reply_json)` is then called on the main thread."""
        self._queue.put((raw, done))

    def _work(self) -> None:
        while True:
            raw, done = self._queue.get()
            reply = self.handle(raw)
            on_main(done, reply)

    def handle(self, raw: str) -> str:
        try:
            message = json.loads(raw)
            method = self.methods.get(message.get("method"))
            if method is None:
                raise ValueError(f"unknown method: {message.get('method')!r}")
            params = message.get("params") or {}
            if not isinstance(params, dict):
                raise ValueError("params must be an object")
            reply = {"ok": True, "result": method(params)}
        except ValueError as exc:  # bad input from the page
            print(f"daily-planner: rejected bridge call: {exc}", file=sys.stderr)
            reply = {"ok": False, "error": str(exc)}
        except Exception as exc:  # report every failure back to the UI instead of leaving it waiting
            traceback.print_exc()
            reply = {"ok": False, "error": str(exc) or exc.__class__.__name__}
        return json.dumps(reply, ensure_ascii=False)


def on_main(fn, *args) -> None:
    """Run fn(*args) on the GTK main thread."""

    def run():
        fn(*args)
        return False

    GLib.idle_add(run)


class MainWindow(Adw.ApplicationWindow):
    def __init__(self, app: Adw.Application):
        super().__init__(application=app, title=paths.APP_NAME)
        geometry = store.load_window()
        self.set_default_size(geometry["width"], geometry["height"])
        self.set_size_request(720, 460)
        if geometry["maximized"]:
            self.maximize()

        self.system_accent = system_accent()  # read here, on the main thread
        self.bridge = Bridge(self)
        self._closing = False
        self._close_ready = False

        manager = WebKit.UserContentManager()
        manager.connect("script-message-with-reply-received::bridge", self._on_bridge_message)
        manager.register_script_message_handler_with_reply("bridge", None)

        self.view = WebKit.WebView(user_content_manager=manager)
        appearance = store.load_settings()["appearance"]
        self.apply_appearance(appearance)
        settings = self.view.get_settings()
        settings.set_enable_developer_extras(DEV)
        settings.set_enable_write_console_messages_to_stdout(DEV)
        settings.set_enable_back_forward_navigation_gestures(False)
        settings.set_javascript_can_open_windows_automatically(False)
        self.view.connect("decide-policy", self._on_decide_policy)
        self.view.connect("context-menu", self._on_context_menu)
        self.view.connect("web-process-terminated", self._on_web_process_terminated)

        header = Adw.HeaderBar()
        header.add_css_class("daily-planner")
        header.set_show_title(False)
        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(header)
        toolbar.set_content(self.view)
        self.set_content(toolbar)

        self.connect("close-request", self._on_close_request)
        self.view.load_uri(f"{ORIGIN}index.html?theme={appearance['theme']}")

    def apply_appearance(self, appearance: dict) -> None:
        """Theme for the window frame and page background. Zoom is applied by the page itself
        (it scales only the task list)."""
        theme = appearance["theme"]
        self.get_application().set_theme(theme, appearance["accent"] or self.system_accent)
        color = Gdk.RGBA()
        color.parse(THEME_COLORS[theme][0])
        self.view.set_background_color(color)

    # -- bridge

    def _on_bridge_message(self, _manager, value, reply) -> bool:
        context = value.get_context()
        raw = value.to_string()  # JavaScriptCore values are read here, on the main thread

        def done(payload: str) -> None:
            reply.return_value(JavaScriptCore.Value.new_string(context, payload))

        self.bridge.submit(raw, done)
        return True

    # -- web view policy

    def _on_decide_policy(self, _view, decision, decision_type) -> bool:
        if decision_type == WebKit.PolicyDecisionType.NAVIGATION_ACTION:
            uri = decision.get_navigation_action().get_request().get_uri() or ""
            if not uri.startswith(ORIGIN):
                decision.ignore()
                return True
        elif decision_type == WebKit.PolicyDecisionType.NEW_WINDOW_ACTION:
            decision.ignore()
            return True
        return False

    def _on_context_menu(self, _view, menu, *rest) -> bool:
        hit = rest[-1]
        if not hit.context_is_editable():
            return not DEV  # no menu outside text fields (Reload/Back make no sense in an app)
        unwanted = {
            WebKit.ContextMenuAction.GO_BACK,
            WebKit.ContextMenuAction.GO_FORWARD,
            WebKit.ContextMenuAction.STOP,
            WebKit.ContextMenuAction.RELOAD,
        }
        for item in list(menu.get_items()):
            if item.get_stock_action() in unwanted:
                menu.remove(item)
        return False

    def _on_web_process_terminated(self, view, reason) -> None:
        print(f"daily-planner: web process ended ({reason}); reloading", file=sys.stderr)
        view.load_uri(ORIGIN + "index.html")

    # -- closing: let the page save pending edits first

    def _on_close_request(self, _window) -> bool:
        if self._close_ready:
            return False
        if not self._closing:
            self._closing = True
            width, height = self.get_default_size()
            try:
                store.save_window(width, height, self.is_maximized())
            except OSError as exc:
                print(f"daily-planner: could not save window size: {exc}", file=sys.stderr)
            self.view.call_async_javascript_function(
                "if (window.app) { await window.app.flush(); } return true;",
                -1, None, None, None, None, self._on_flushed,
            )
            GLib.timeout_add(2000, self._finish_close)
        return True

    def _on_flushed(self, view, result) -> None:
        try:
            view.call_async_javascript_function_finish(result)
        except GLib.Error as exc:
            print(f"daily-planner: saving on close failed: {exc.message}", file=sys.stderr)
        self._finish_close()

    def _finish_close(self) -> bool:
        if not self._close_ready:
            self._close_ready = True
            self.close()
        return False


class Application(Adw.Application):
    def __init__(self, application_id: str = paths.APP_ID, flags=Gio.ApplicationFlags.DEFAULT_FLAGS):
        super().__init__(application_id=application_id, flags=flags)
        self.window: MainWindow | None = None

    def do_startup(self) -> None:
        Adw.Application.do_startup(self)
        freezes.start()
        _use_sandbox_if_possible()
        self._css = Gtk.CssProvider()
        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(), self._css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        )
        self._theme = None
        look = store.load_settings()["appearance"]
        self.set_theme(look["theme"], look["accent"] or system_accent())
        context = WebKit.WebContext.get_default()
        context.register_uri_scheme(SCHEME, _serve)
        context.get_security_manager().register_uri_scheme_as_secure(SCHEME)
        self.set_accels_for_action("window.close", ["<Control>w", "<Control>q"])

    def set_theme(self, theme: str, accent: str) -> None:
        if (theme, accent) == self._theme:
            return
        self._theme = (theme, accent)
        scheme = Adw.ColorScheme.FORCE_LIGHT if theme == "light" else Adw.ColorScheme.FORCE_DARK
        Adw.StyleManager.get_default().set_color_scheme(scheme)
        self._css.load_from_string(_gtk_css(theme, accent))

    def do_activate(self) -> None:
        if self.window is None:
            if self.get_application_id() == paths.APP_ID and paths.legacy_app_running():
                self._ask_to_close_legacy()
                return
            paths.migrate_legacy()
            self.window = MainWindow(self)
        self.window.present()

    def _ask_to_close_legacy(self) -> None:
        """Both apps open at once would edit the same day from two windows."""
        self.hold()
        dialog = Gtk.AlertDialog(
            message="Close Daily TODO first",
            detail="The old Daily TODO window is still open. Close it, then open Daily Planner again. "
            "Your lists move over on their own.",
        )
        dialog.set_buttons(["OK"])

        def done(d, result):
            try:
                d.choose_finish(result)
            except GLib.Error:
                pass
            self.release()
            self.quit()

        dialog.choose(None, None, done)


def run_app(argv: list[str]) -> int:
    GLib.set_prgname(paths.APP_ID)
    GLib.set_application_name(paths.APP_NAME)
    return Application().run([sys.argv[0], *argv])
