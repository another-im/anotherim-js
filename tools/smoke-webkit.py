#!/usr/bin/env python3
"""Render the UI in WebKitGTK -- the engine the Tauri shell is on Linux -- and
check what came out.

Chromium is not the target that breaks. The desktop app draws with
WebKitGTK, which disagrees with Chromium about enough small things (a <button>
as a flex container, an inline <img> in a grid cell, what an emoji font
covers) that "it looks right in `make dev`" says little about the window
people use. So this loads `ui/dist` against the mock backend in WebKit2GTK
4.1 -- the exact library Tauri links -- walks a few screens, and asserts on
the finished layout from inside the page:

- every custom element and icon has a real, positive size;
- nothing scrolls sideways that should not;
- every <img> decoded (naturalWidth > 0), which is how a data URL WebKit
  refused to draw shows up;
- the scenario's own checks (below).

It needs no display: GTK's broadway backend is a display server with no
screen. Broadway reports -1 DPI, which WebKit turns into a negative
devicePixelRatio and every length into nonsense, so the resolution is pinned
to 96 before the window exists.

    python3 tools/smoke-webkit.py [--shots DIR] [ui/dist]

Needs python-gobject, webkit2gtk-4.1 and broadwayd (gtk3).
"""
import http.server
import json
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time

args = sys.argv[1:]
shots = None
if '--shots' in args:
    i = args.index('--shots')
    shots = pathlib.Path(args[i + 1])
    shots.mkdir(parents=True, exist_ok=True)
    del args[i:i + 2]
root = pathlib.Path(args[0] if args else 'ui/dist').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build` first')

# -- a display with no screen ---------------------------------------------------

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

# -- the page, served over http as the shell serves it over tauri:// ------------

class Quiet(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(root), **kw)

    def log_message(self, *a):
        pass

Quiet.extensions_map['.js'] = 'text/javascript'
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock'

import gi  # noqa: E402  (after GDK_BACKEND is set)

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

# -- what is checked -------------------------------------------------------------

# Collects, from every shadow root, the facts the checks below are about.
PROBE = r"""
(() => {
    const out = { dpr: devicePixelRatio, width: innerWidth, bad: [], imgs: [], icons: 0, overflow: [] };
    const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
            const tag = el.tagName.toLowerCase();
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (r.width < 0 || r.height < 0) out.bad.push(`${tag} ${r.width}x${r.height}`);
            if (tag.includes('-') && cs.display !== 'none' && el.offsetParent !== null && (r.width === 0 || r.height === 0))
                out.bad.push(`${tag} has no size`);
            if (tag === 'img' && cs.display !== 'none')
                out.imgs.push({ ok: el.complete && el.naturalWidth > 0, src: (el.getAttribute('src') || '').slice(0, 40) });
            if (tag === 'svg' && el.classList.contains('icon') && el.offsetParent !== null) {
                out.icons++;
                if (r.width <= 0) out.bad.push('icon without a size');
            }
            // Text that should ellipsise but spills out of its box instead.
            if (cs.textOverflow === 'ellipsis' && cs.display.startsWith('inline') && el.textContent.trim())
                out.overflow.push(`${tag}.${el.className} is inline, so its ellipsis never applies`);
            if (el.shadowRoot) walk(el.shadowRoot);
        }
    };
    walk(document);
    out.pageScrollsSideways = document.scrollingElement.scrollWidth > innerWidth + 1;
    return JSON.stringify(out);
})()
"""

# The screens: (name, width, height, steps[, query]). A step is JS run in the
# page (then 600ms to settle; "" just waits), or (label, js) for a check that
# must evaluate to true. `query` is added to the mock's URL, to start it
# somewhere else -- behind the storage gate, say.
SHELL = "document.querySelector('aim-app-shell').shadowRoot"
LIST = f"{SHELL}.querySelector('aim-chat-list').shadowRoot"
OVERLAYS = f"{SHELL}.querySelector('aim-overlays').shadowRoot"
ACCOUNT_SHEET = f"{OVERLAYS}.querySelector('aim-account-settings').shadowRoot"
TRUST = f"{ACCOUNT_SHEET}.querySelector('aim-trust-list').shadowRoot"
PREFS = f"{OVERLAYS}.querySelector('aim-preferences').shadowRoot"
PIN_SHEET = f"{OVERLAYS}.querySelector('aim-pin-setup').shadowRoot"
GATE = f"{SHELL}.querySelector('aim-storage-gate').shadowRoot"
ADD = f"{SHELL}.querySelector('aim-add-account').shadowRoot"
SCREENS = [
    ('chat list', 1100, 720, [
        ('three rows', f"{LIST}.querySelectorAll('li').length === 3"),
        ('the preview sits under the name, not beside it', f"(() => {{ const r = {LIST}.querySelector('li .who'); const n = r.querySelector('.name').getBoundingClientRect(); const p = r.querySelector('.preview').getBoundingClientRect(); return p.top >= n.bottom - 1; }})()"),
        ('the list does not scroll sideways', f"{LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1"),
    ]),
    ('room', 1100, 720, [
        f"{LIST}.querySelectorAll('li button')[1].click()",
        ('messages drawn', f"{SHELL}.querySelector('aim-chat-view').shadowRoot.querySelectorAll('aim-message-row').length > 0"),
    ]),
    ('menu', 1100, 720, [
        f"{LIST}.querySelectorAll('li button')[0].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 1050, clientY: 700}}))",
        ('the row menu opens with its entries', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 2"),
        ('and stays on screen at the corner', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
    ]),
    ('dialog', 1100, 720, [
        "anotherim.store.ui.prompt({ title: 'Rename', label: 'Name', value: 'Pavel' })",
        ('the prompt has its field, filled', f"{OVERLAYS}.querySelector('.dialog input').value === 'Pavel'"),
        ('and its field has the focus', f"{OVERLAYS}.activeElement === {OVERLAYS}.querySelector('.dialog input')"),
    ]),
    ('phone', 380, 720, [
        f"{LIST}.querySelectorAll('li button')[0].click()",
        ('one pane: the list gives way to the chat', f"getComputedStyle({SHELL}.querySelector('aim-chat-list')).display === 'none'"),
    ]),
    ('account settings', 1100, 720, [
        "anotherim.store.ui.open('account-settings', { acc: 'ann@another.im' })",
        ('the address is shown', f"{ACCOUNT_SHEET}.querySelector('.jid').textContent === 'ann@another.im'"),
        ('the picture chip hangs over the avatar', f"(() => {{ const r = {ACCOUNT_SHEET}; const a = r.querySelector('.tap').getBoundingClientRect(); const c = r.querySelector('.chip').getBoundingClientRect(); return c.top < a.bottom && c.bottom > a.bottom; }})()"),
        ('this device apart, two others listed', f"{TRUST}.querySelector('.own aim-fingerprint') !== null && {TRUST}.querySelectorAll('.device').length === 2"),
        ('fingerprints sit in 8-character groups', f"[...{TRUST}.querySelector('aim-fingerprint').shadowRoot.querySelectorAll('.groups span')].every((g) => g.textContent.length === 8)"),
        ('the trust picker segments line up', f"(() => {{ const b = [...{TRUST}.querySelector('.device aim-trust-picker').shadowRoot.querySelectorAll('button')].map((x) => x.getBoundingClientRect()); return b.length === 3 && Math.abs(b[0].top - b[2].top) < 1 && b[0].right <= b[1].left + 1; }})()"),
    ]),
    ('preferences', 1100, 720, [
        "anotherim.store.ui.open('preferences')",
        ('ten palette chips', f"{PREFS}.querySelectorAll('.chip').length === 10"),
        ('each chip in its own colours', f"getComputedStyle({PREFS}.querySelector('.chip[data-palette=\"plum\"]')).backgroundColor !== getComputedStyle({PREFS}.querySelector('.chip[data-palette=\"duck\"]')).backgroundColor"),
        ('the chosen option has its dot', f"{PREFS}.querySelector('[data-group=\"autofetch\"] [aria-checked=\"true\"]').dataset.value === 'contacts'"),
        ('no log file in a browser', f"{PREFS}.querySelector('.log-to-file') === null"),
    ]),
    ('preferences phone', 380, 720, [
        "anotherim.store.ui.open('preferences')",
        ('the sheet takes the whole window', f"(() => {{ const c = {OVERLAYS}.querySelector('aim-preferences').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width >= innerWidth - 1; }})()"),
    ]),
    ('pin setup', 1100, 720, [
        "anotherim.store.ui.open('pin-setup', { mode: 'create' })",
        ('a keypad of eleven keys', f"{PIN_SHEET}.querySelector('aim-pin-pad').shadowRoot.querySelectorAll('.keys button').length === 11"),
        ('six dots', f"{PIN_SHEET}.querySelector('aim-pin-pad').shadowRoot.querySelectorAll('.dots span').length === 6"),
        ('WebCrypto is there to hash the PIN', "typeof crypto.subtle === 'object'"),
    ]),
    ('app lock', 1100, 720, [
        "const l = anotherim.store.feature('app-lock'); l.setPin('482915').then(() => l.lock())",
        "",
        ('the gate is over everything', f"(() => {{ const g = {SHELL}.querySelector('aim-app-lock'); const r = g.getBoundingClientRect(); return !g.hidden && r.width === innerWidth && r.height === innerHeight; }})()"),
        ('and asks for the PIN', f"{SHELL}.querySelector('aim-app-lock').shadowRoot.textContent.includes('Enter your PIN')"),
    ]),
    ('storage gate', 1100, 720, [
        ('the gate, and nothing behind it', f"{SHELL}.querySelector('aim-storage-gate') !== null && {SHELL}.querySelector('aim-chat-list') === null"),
        ('the no-recovery warning', f"{GATE}.textContent.includes('no way to recover')"),
        ('a passphrase field and Cancel', f"{GATE}.querySelector('#pass') !== null && {GATE}.querySelector('.cancel') !== null"),
    ], '&storage=pending-encrypt'),
    ('registration', 1100, 720, [
        f"{SHELL}.querySelector('aim-account-rail').shadowRoot.querySelector('.add').click()",
        f"{ADD}.querySelectorAll('.tab')[1].click()",
        f"(() => {{ const h = {ADD}.querySelector('#host'); h.value = 'another.im'; h.dispatchEvent(new Event('input')); }})()",
        f"{ADD}.querySelector('form').requestSubmit()",
        "",
        ('the server\'s form, with its CAPTCHA', f"{ADD}.querySelector('aim-data-form').shadowRoot.querySelector('img.media') !== null"),
        ('no hidden field drawn', f"{ADD}.querySelector('aim-data-form').shadowRoot.querySelector('#f-FORM_TYPE') === null"),
    ]),
]

failures = 0

def check(name, ok, detail=''):
    global failures
    print(f"{' ok ' if ok else 'FAIL'}  {name}{f' -- {detail}' if detail else ''}")
    if not ok:
        failures += 1


def run_screen(name, width, height, steps, query=''):
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(width, height)
    view = WebKit2.WebView()
    win.add(view)
    win.show_all()
    results = {}

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    queue = list(steps)

    def next_step():
        if not queue:
            evaluate(PROBE, probed)
            return False
        step = queue.pop(0)
        if isinstance(step, tuple):
            label, js = step
            evaluate(f'String(!!({js}))', lambda v: (check(f'{name}: {label}', v == 'true', '' if v in ('true', 'false') else v), GLib.timeout_add(50, next_step)))
        else:
            evaluate(f'(() => {{ {step}; return "" }})()', lambda v: GLib.timeout_add(600, next_step))
        return False

    def probed(text):
        results['probe'] = text
        if shots:
            view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, shot)
        else:
            loop.quit()

    def shot(v, res):
        v.get_snapshot_finish(res).write_to_png(str(shots / f"{name.replace(' ', '-')}.png"))
        loop.quit()

    def loaded(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED:
            # The mock connects after 400ms and answers avatars 30ms after a mark.
            GLib.timeout_add(1500, next_step)

    view.connect('load-changed', loaded)
    view.load_uri(base + query)
    GLib.timeout_add(30000, loop.quit)
    loop.run()
    win.destroy()

    try:
        p = json.loads(results.get('probe', '{}'))
    except json.JSONDecodeError:
        check(f'{name}: the probe ran', False, results.get('probe', ''))
        return
    check(f'{name}: sane pixel ratio', p.get('dpr') == 1, str(p.get('dpr')))
    check(f'{name}: every element has a real size', not p['bad'], '; '.join(p['bad'][:5]))
    bad_imgs = [i['src'] for i in p['imgs'] if not i['ok']]
    check(f"{name}: every image decoded ({len(p['imgs'])})", not bad_imgs, ', '.join(bad_imgs))
    check(f"{name}: icons drawn ({p['icons']})", p['icons'] > 0)
    check(f'{name}: no inline ellipsis', not p['overflow'], '; '.join(p['overflow'][:3]))
    check(f'{name}: the page does not scroll sideways', not p['pageScrollsSideways'])


try:
    for s in SCREENS:
        run_screen(*s)
finally:
    server.shutdown()
    broadway.kill()

sys.exit(1 if failures else 0)
