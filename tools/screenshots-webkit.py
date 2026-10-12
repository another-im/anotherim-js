#!/usr/bin/env python3
"""Screenshots of the browser client for the website, rendered in WebKitGTK.

The same arrangement as smoke-webkit.py -- the mock build (build/ui-mock) served over http against
the mock backend, GTK's broadway backend as a display with no screen, the
resolution pinned to 96 dpi -- but instead of asserting on the layout it
saves one PNG per screen for another-website's slideshows:

    python3 tools/screenshots-webkit.py OUTDIR [build/ui-mock]

    tauri-linux-chat.png      1280x800, a private chat open, the desktop shell
    tauri-linux-channel.png   1280x800, the channel, its badge and notices
    tauri-android-list.png     390x844, the chat list, one pane
    tauri-android-chat.png     390x844, a chat open on the phone
    tauri-linux-preferences.png    1280x800, the Preferences sheet over the chat
    tauri-android-preferences.png   390x844, the same on the phone, a full-screen sheet

The picture is taken from the GTK window (Gdk.pixbuf_get_from_window) rather
than WebKit's own snapshot: under broadway the snapshot path has aborted the
web process. Runs in the tauri image, the one with webkit2gtk-4.1:

    docker/run.sh tauri python3 anotherim-js/tools/screenshots-webkit.py another-website/site/img/shots

Needs python3-gi, python3-gi-cairo, gir1.2-webkit2-4.1, gir1.2-gtk-3.0 and broadwayd.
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
if not args:
    sys.exit(__doc__)
out = pathlib.Path(args[0]).resolve()
out.mkdir(parents=True, exist_ok=True)
root = pathlib.Path(args[1] if len(args) > 1 else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build` first')


def free_display() -> int:
    for n in range(20, 60):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')


display = free_display()
broadway = subprocess.Popen(['broadwayd', f':{display}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(0.5)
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
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock'

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

SHELL = "document.querySelector('aim-app-shell').shadowRoot"
LIST = f"{SHELL}.querySelector('aim-chat-list').shadowRoot"
OPEN = lambda i: f"{LIST}.querySelectorAll('li button')[{i}].click()"  # noqa: E731
PREFERENCES = "anotherim.store.ui.open('preferences')"

# (file, width, height, steps): a step is JS run in the page, then 700 ms to
# settle; the rows are the mock's chats in list order.
SCREENS = [
    ('tauri-linux-chat.png', 1280, 800, [OPEN(0)]),
    ('tauri-linux-channel.png', 1280, 800, [OPEN(2)]),
    ('tauri-android-list.png', 390, 844, []),
    ('tauri-android-chat.png', 390, 844, [OPEN(0)]),
    ('tauri-linux-preferences.png', 1280, 800, [OPEN(0), PREFERENCES]),
    ('tauri-android-preferences.png', 390, 844, [PREFERENCES]),
    ('tauri-linux-find-people.png', 1280, 800, [OPEN(0), "anotherim.store.ui.open('find-people', { acc: 'ann@another.im' })"]),
    ('tauri-linux-new-chat-address.png', 1280, 800, [
        OPEN(0),
        "anotherim.store.ui.open('new-chat', { acc: 'ann@another.im' })",
        "(() => { const i = document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-overlays').shadowRoot.querySelector('aim-chat-picker').shadowRoot.querySelector('#new-chat-jid'); i.value = '@alice:matrix.org'; i.dispatchEvent(new Event('input')); })()",
    ]),
    ('tauri-linux-transports.png', 1280, 800, [
        OPEN(0),
        "anotherim.store.ui.open('transports', { acc: 'ann@another.im' })",
        "document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-overlays').shadowRoot.querySelector('aim-transports-sheet').shadowRoot.querySelector('.card.gateway[data-kind=telegram] .browse').click()",
    ]),
]


def shoot(name, width, height, steps):
    loop = GLib.MainLoop()
    # No title bar or shadow: the picture is the page alone, at exactly the
    # size asked for, so it is the view's own window that is read out below.
    win = Gtk.Window(type=Gtk.WindowType.POPUP)
    win.set_decorated(False)
    win.set_default_size(width, height)
    win.set_size_request(width, height)
    win.set_resizable(False)
    view = WebKit2.WebView()
    view.set_size_request(width, height)
    win.add(view)
    win.show_all()
    queue = list(steps)

    def evaluate(js, then):
        def done(v, res):
            try:
                v.evaluate_javascript_finish(res)
            except GLib.Error as e:
                print(f'  js error: {e.message}', file=sys.stderr)
            then()
        view.evaluate_javascript(js, -1, None, None, None, done)

    def next_step():
        if not queue:
            GLib.timeout_add(1200, grab)
            return False
        step = queue.pop(0)
        evaluate(f'(() => {{ {step}; return "" }})()', lambda: GLib.timeout_add(700, next_step))
        return False

    def grab():
        gdk = view.get_window() or win.get_window()
        pixbuf = Gdk.pixbuf_get_from_window(gdk, 0, 0, width, height)
        if pixbuf is None:
            print(f'FAIL  {name}: no pixels', file=sys.stderr)
        else:
            pixbuf.savev(str(out / name), 'png', [], [])
            print(f' ok   {name} {width}x{height}')
        loop.quit()
        return False

    def loaded(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED:
            GLib.timeout_add(1800, next_step)

    view.connect('load-changed', loaded)
    view.load_uri(base)
    GLib.timeout_add(30000, loop.quit)
    loop.run()
    win.destroy()


try:
    for s in SCREENS:
        shoot(*s)
finally:
    server.shutdown()
    broadway.kill()
