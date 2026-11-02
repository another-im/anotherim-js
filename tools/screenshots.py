#!/usr/bin/env python3
"""The README's screenshots: the mock build drawn in WebKitGTK (the engine
of the Linux app) on the mock's showcase world (ui/src/protocol/mock/
showcase.ts: invented people, nobody's data), one PNG per scenario, into
docs/screenshots/.

    python3 tools/screenshots.py [--out docs/screenshots] [build/ui-mock]

`make screenshots` builds the mock first. Each scenario is a window of
CSS pixels drawn at a zoom: the desktop ones at 1, the phone at 2 (its
360 CSS pixels as a 720-pixel picture, a phone's density). Like
tools/smoke-webkit.py it needs python-gobject, webkit2gtk-4.1 and broadwayd,
and no display.
"""
import http.server
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time

args = sys.argv[1:]
out = pathlib.Path('docs/screenshots')
if '--out' in args:
    i = args.index('--out')
    out = pathlib.Path(args[i + 1])
    del args[i:i + 2]
out.mkdir(parents=True, exist_ok=True)
root = pathlib.Path(args[0] if args else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build-mock` first')

SHELL = "document.querySelector('aim-app-shell').shadowRoot"

# (file, CSS width, CSS height, zoom, theme, steps, options): a step is JS run
# in the page, then a pause for it to settle. Options: `frame`, the Linux
# desktop app's own window (title bar buttons, rounded corners, shadow) on
# a wallpaper, `pad` CSS pixels of it round the window (?frame, boot.ts).
SCENARIOS = [
    # A 1:1 chat on the desktop: OMEMO, a reply to a photo, a sticker,
    # reactions, and the chat list beside it: our own chat pinned, rooms, a
    # muted one, Telegram contacts, unread badges, ticks.
    ('desktop-chat.png', 1360, 940, 1, 'night', [
        "anotherim.store.openChat('lena@example.org')",
    ], {'frame': True, 'pad': (56, 64)}),
    # A room on a phone: @-mentions of us, reactions, the room's members.
    ('phone-room.png', 360, 760, 2, 'day', [
        "anotherim.store.openChat('hike@conference.another.im')",
    ], {}),
    # The chat list on a phone: rooms, unread and mention badges, groups.
    ('phone-chats.png', 360, 760, 2, 'night', [], {}),
]

# The moment the pictures are taken, so the times and the "mins ago" read
# the same at every run: a Thursday evening, in Tallinn.
os.environ['TZ'] = 'Europe/Tallinn'
CLOCK_MS = 1792681500000  # 2026-10-22 18:05 EEST


def wallpaper() -> str:
    """An abstract wallpaper, drawn here: soft blurred colour fields and a
    few flowing lines, as an SVG data URL. Nobody's art."""
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">'
        '<defs>'
        '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">'
        '<stop offset="0" stop-color="#1b1f4b"/><stop offset=".55" stop-color="#3a2a6e"/><stop offset="1" stop-color="#0f3a5a"/>'
        '</linearGradient>'
        '<filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="90"/></filter>'
        '</defs>'
        '<rect width="1600" height="1000" fill="url(#bg)"/>'
        '<g filter="url(#blur)" opacity=".85">'
        '<circle cx="260" cy="180" r="260" fill="#ff7a90"/>'
        '<circle cx="1380" cy="220" r="240" fill="#4fc3c8"/>'
        '<circle cx="1180" cy="900" r="300" fill="#7b5cff"/>'
        '<circle cx="320" cy="880" r="230" fill="#ffb36b"/>'
        '<circle cx="820" cy="520" r="200" fill="#3d7bd9"/>'
        '</g>'
        '<g fill="none" stroke="#ffffff" stroke-opacity=".10" stroke-width="2">'
        + ''.join(
            f'<path d="M-50 {320 + i * 46} C 400 {120 + i * 52}, 900 {720 + i * 30}, 1650 {380 + i * 40}"/>'
            for i in range(9)
        )
        + '</g></svg>'
    )
    import base64
    return 'data:image/svg+xml;base64,' + base64.b64encode(svg.encode()).decode()


def frame_css(pad) -> str:
    """The window on the wallpaper: the page's own frame (styles/app.css,
    html[data-csd-frame]) given more room round it and a deeper shadow,
    as a window floats over a desktop in a screenshot."""
    py, px = pad
    return (
        f"html[data-csd-frame] {{ padding: {py}px {px}px !important; background: url('{wallpaper()}') center / cover no-repeat !important; }}"
        "html[data-csd-frame] body { box-shadow: 0 2px 6px rgb(0 0 0 / 30%), 0 22px 60px rgb(0 0 0 / 45%) !important; }"
    )


ONLY = [x for x in os.environ.get('SHOTS_ONLY', '').split(',') if x]

# -- a display with no screen (as tools/smoke-webkit.py) -------------------------

def free_display() -> int:
    for n in range(60, 100):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')

display = free_display()
broadway = subprocess.Popen(['broadwayd', f':{display}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for _ in range(100):
    with socket.socket() as s:
        if s.connect_ex(('127.0.0.1', 8080 + display)) == 0:
            break
    time.sleep(0.1)
else:
    sys.exit(f'broadwayd :{display} did not come up')
os.environ['GDK_BACKEND'] = 'broadway'
os.environ['BROADWAY_DISPLAY'] = f':{display}'


class Quiet(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(root), **kw)

    def log_message(self, *a):
        pass


Quiet.extensions_map['.js'] = 'text/javascript'
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
threading.Thread(target=server.serve_forever, daemon=True).start()
# `quiet`: no scripted message or call arrives while a picture is taken.
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock&quiet&showcase'
# The page's clock set to CLOCK_MS and running on from there.
CLOCK_JS = (
    f'(() => {{ const shift = {CLOCK_MS} - Date.now(); const D = Date;'
    ' class Clock extends D { constructor(...a) { if (a.length) super(...a); else super(D.now() + shift) } static now() { return D.now() + shift } }'
    ' globalThis.Date = Clock })()'
)

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

failed = []


def take(name, width, height, zoom, theme, steps, opts):
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(width * zoom, height * zoom)
    view = WebKit2.WebView()
    view.set_zoom_level(zoom)
    view.get_user_content_manager().add_script(WebKit2.UserScript(
        f"try {{ localStorage.setItem('anotherim.theme', '{theme}'); localStorage.removeItem('anotherim.accent'); localStorage.setItem('anotherim.delivery.seen', '1') }} catch (e) {{}}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    view.get_user_content_manager().add_script(WebKit2.UserScript(
        CLOCK_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    if opts.get('frame'):
        view.get_user_content_manager().add_style_sheet(WebKit2.UserStyleSheet(
            frame_css(opts.get('pad', (28, 28))), WebKit2.UserContentInjectedFrames.TOP_FRAME,
            WebKit2.UserStyleLevel.AUTHOR, None, None))
    win.add(view)
    win.show_all()
    # The browser's "messages may not arrive while closed" warning is the
    # mock's tab's, not the app's: put away first.
    queue = [f"{SHELL}.querySelector('aim-chat-list').shadowRoot.querySelector('aim-delivery-banner')?.shadowRoot?.querySelector('.dismiss')?.click()", *steps]
    started = [False]

    def run(js, then):
        view.evaluate_javascript(js, -1, None, None, None, lambda v, res: then(v.evaluate_javascript_finish(res).to_string()))

    def step():
        if not queue:
            # Settled: the stickers' and avatars' pictures decoded, the scroll at the end.
            GLib.timeout_add(1500, snap)
            return False
        run(f'(() => {{ {queue.pop(0)}; return "" }})()', lambda _v: GLib.timeout_add(900, step))
        return False

    def snap():
        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, saved)
        return False

    def saved(v, res):
        v.get_snapshot_finish(res).write_to_png(str(out / name))
        loop.quit()

    def shell(v):
        if v == 'true':
            GLib.timeout_add(1500, step)
        else:
            GLib.timeout_add(100, poll)

    def poll():
        run(f"String(!!document.querySelector('aim-app-shell') && !!{SHELL}.querySelector('aim-chat-list'))", shell)
        return False

    def loaded(_v, ev):
        if ev == WebKit2.LoadEvent.FINISHED and not started[0]:
            started[0] = True
            poll()

    view.connect('load-changed', loaded)
    view.load_uri(base + ('&frame' if opts.get('frame') else ''))
    def late():
        failed.append(name)
        loop.quit()
        return False

    timer = GLib.timeout_add(30000, late)
    loop.run()
    if name not in failed:
        GLib.source_remove(timer)
    win.destroy()
    print(('FAIL ' if name in failed else 'ok   ') + str(out / name))


try:
    for s in SCENARIOS:
        if not ONLY or s[0] in ONLY:
            take(*s)
finally:
    server.shutdown()
    broadway.kill()
sys.stdout.flush()
os._exit(1 if failed else 0)
