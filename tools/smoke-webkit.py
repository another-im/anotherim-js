#!/usr/bin/env python3
"""Render the UI in WebKitGTK -- the engine the Tauri shell is on Linux -- and
check what came out.

Chromium is not the target that breaks. The desktop app draws with
WebKitGTK, which disagrees with Chromium about enough small things (a <button>
as a flex container, an inline <img> in a grid cell, what an emoji font
covers) that "it looks right in `make dev`" says little about the window
people use. So this loads the mock build (`make build-mock`, build/ui-mock) against the mock backend in WebKit2GTK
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

    python3 tools/smoke-webkit.py [--shots DIR] [build/ui-mock]

Needs python-gobject, webkit2gtk-4.1 and broadwayd (gtk3).
"""
import atexit
import gc
import http.server
import json
import os
import pathlib
import socket
import shutil
import subprocess
import sys
import tempfile
import threading
import time

args = sys.argv[1:]
shots = None
if '--shots' in args:
    i = args.index('--shots')
    shots = pathlib.Path(args[i + 1])
    shots.mkdir(parents=True, exist_ok=True)
    del args[i:i + 2]
# --lang XX renders the screens in that language pack: a user script stores the
# pick before the page's own scripts run, the way Preferences would have. The
# checks that read English words off the screen are skipped then; what is being
# looked at is the layout under longer words and another alphabet.
lang = None
if '--lang' in args:
    i = args.index('--lang')
    lang = args[i + 1]
    del args[i:i + 2]
root = pathlib.Path(args[0] if args else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build` first')

# -- many windows at once ----------------------------------------------------------
#
# The screens are independent -- each loads a fresh page in a fresh WebView
# over emptied storage (forget_storage) -- so SMOKE_JOBS processes (the machine's threads by default; 1 = the old
# single process) each take the next screen as they finish one, each with its
# own broadway display and its own file server. This process is then only
# the dispatcher: it hands the screens out longest first, keeps every
# screen's lines and prints them in the list's order, so the log reads as one
# process would have written it. A worker that dies (WebKit aborting) fails
# the screen it was on, and another takes its place for the rest.

def _jobs() -> int:
    try:
        return max(1, int(os.environ.get('SMOKE_JOBS') or os.cpu_count() or 1))
    except ValueError:
        sys.exit(f"SMOKE_JOBS={os.environ['SMOKE_JOBS']!r} is not a number")


def dispatch(jobs: int) -> None:
    import queue as queue_mod
    started = time.monotonic()
    events = queue_mod.Queue()
    workers = {}  # worker number -> [Popen, the index it is on or None]
    serial = [0]
    homes = []

    def spawn():
        k = serial[0]
        serial[0] += 1
        # Its own XDG directories: WebKit keeps its storage, caches and the
        # HSTS database there, and processes sharing them lock one another
        # out of the SQLite files (and have died of it).
        home = tempfile.mkdtemp(prefix=f'smoke-webkit-{k}-')
        homes.append(home)
        env = dict(os.environ, SMOKE_WORKER=str(k), SMOKE_WORKERS=str(jobs), PYTHONUNBUFFERED='1',
                   XDG_DATA_HOME=f'{home}/data', XDG_CACHE_HOME=f'{home}/cache', XDG_CONFIG_HOME=f'{home}/config')
        p = subprocess.Popen([sys.executable, '-u', *sys.argv], env=env, text=True, bufsize=1,
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE)

        def pump():
            for line in p.stdout:
                events.put((k, line.rstrip('\n')))
            events.put((k, None))
        threading.Thread(target=pump, daemon=True).start()
        workers[k] = [p, None]

    for _ in range(jobs):
        spawn()
    names = None       # every screen's name, in the list's order
    todo = []          # indices still to hand out, longest first
    out = {}           # index -> its lines, once finished
    buf = {}           # worker -> lines of the screen it is on
    stats = {}         # index -> (seconds, of which waiting)
    printed = [0]
    lost = []

    def hand_out(k):
        w = workers[k]
        if todo:
            i = todo.pop(0)
            w[1] = i
            buf[k] = []
            try:
                w[0].stdin.write(f'{i}\n')
                w[0].stdin.flush()
            except OSError:
                pass  # it died; its end of the pipe tells the loop
        else:
            w[1] = None
            w[0].stdin.close()

    def flush_ready():
        while names is not None and printed[0] < len(names) and printed[0] in out:
            for line in out.pop(printed[0]):
                print(line)
            printed[0] += 1
        sys.stdout.flush()

    while workers:
        k, line = events.get()
        w = workers[k]
        if line is None:
            rc = w[0].wait()
            if w[1] is not None:
                # Gone in the middle of a screen: that screen fails, and a
                # fresh worker takes over what is left.
                i = w[1]
                lines = buf.pop(k, [])
                lines.append(f'FAIL  {names[i]}: the WebKit worker survived the screen -- exit {rc}')
                out[i] = lines
                lost.append(names[i])
                flush_ready()
            elif names is None or todo:
                lost.append(f'worker {k} (exit {rc}) before a screen')
            del workers[k]
            # A replacement, but not forever: workers that cannot even start
            # (no display, no threads left) would otherwise be replaced in a loop.
            if todo and names is not None and serial[0] < 2 * jobs + 20:
                spawn()
            elif todo and not workers:
                for i in todo:
                    out[i] = [f'FAIL  {names[i]}: no WebKit worker left to run it']
                    lost.append(names[i])
                todo.clear()
            continue
        if line.startswith('@@screens '):
            listed = json.loads(line[len('@@screens '):])
            if names is None:
                names = [n for n, _ in listed]
                # Longest first (most steps), so no long screen starts last.
                todo = sorted(range(len(names)), key=lambda i: -listed[i][1])
            hand_out(k)
        elif line.startswith('@@done '):
            i, secs, waited = line.split(' ')[1:4]
            stats[int(i)] = (float(secs), float(waited))
            out[int(i)] = buf.pop(k, [])
            flush_ready()
            hand_out(k)
        elif k in buf:
            buf[k].append(line)
        else:
            print(line)
    flush_ready()
    for home in homes:
        shutil.rmtree(home, ignore_errors=True)
    if names is None:
        sys.exit('webkit-smoke: no worker came up')
    summarise(names, stats, time.monotonic() - started, jobs, lost)


# The check lines the dispatcher (or the single process) has printed, counted
# for the closing line; it counts what went by on stdout.
_counts = {'ok': 0, 'fail': 0}


def summarise(names, stats, wall, jobs, lost):
    busy = sum(s for s, _ in stats.values())
    waited = sum(w for _, w in stats.values())
    slow = sorted(stats.items(), key=lambda kv: -kv[1][0])[:5]
    print(f'# {len(names)} screens in {wall:.1f}s on {jobs} worker(s); {busy:.1f}s of screen time, '
          f'{waited:.1f}s of it waiting for the page to settle')
    print('# slowest: ' + ', '.join(f'{names[i]} {s:.1f}s' for i, (s, _) in slow))
    for what in lost:
        print(f'# lost: {what}')
    print(f"webkit-smoke: {_counts['ok'] + _counts['fail']} checks, {_counts['fail']} failed")
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(1 if _counts['fail'] or lost else 0)


WORKER = os.environ.get('SMOKE_WORKER')
if WORKER is None and _jobs() > 1:
    import builtins
    _print = builtins.print

    def _counting_print(*a, **kw):
        if a and isinstance(a[0], str):
            if a[0].startswith(' ok '):
                _counts['ok'] += 1
            elif a[0].startswith('FAIL'):
                _counts['fail'] += 1
        _print(*a, **kw)
    builtins.print = _counting_print
    try:
        dispatch(_jobs())
    except KeyboardInterrupt:
        sys.exit(130)

# -- a display with no screen ---------------------------------------------------

def free_display() -> int:
    # A worker looks only at its own displays (20 + its number, every
    # SMOKE_WORKERS-th after that), so two workers never race for one.
    k, step = int(WORKER or 0), int(os.environ.get('SMOKE_WORKERS') or 1)
    for n in range(20 + k, 20 + k + 40 * step, step):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')

display = free_display()
broadway = subprocess.Popen(['broadwayd', f':{display}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
# Gone with this process however it ends: a run that aborted used to leave
# its broadwayd behind, and the next run's free_display skipped past it.
def stop_broadway():
    broadway.kill()
    # And gone, not merely dying: a run started right after this one picks
    # its display by the port, and a port a corpse still holds is not free.
    try:
        broadway.wait(timeout=5)
    except subprocess.TimeoutExpired:
        pass


atexit.register(stop_broadway)
# Until the display answers: half a second was enough on an idle machine and
# not under load, where Gtk.init then aborted the whole run before the first
# screen (a core dump with nothing printed).
for _ in range(100):
    with socket.socket() as s:
        if s.connect_ex(('127.0.0.1', 8080 + display)) == 0:
            break
    time.sleep(0.1)
else:
    sys.exit(f'broadwayd :{display} did not come up')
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
# `quiet`: the mock's timed script off (boot.ts), so nothing arrives, rings or
# opens a sheet by itself while a check runs; the screens that want such an
# event ask the mock for it (`anotherim.backend.notify('mock', ...)`).
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock&quiet'

import gi  # noqa: E402  (after GDK_BACKEND is set)

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
# The cycle collector runs on whichever thread allocates, and here that can be
# the file server's: it once finalised a finished screen's WebView there and
# WebKit, which insists on its main thread, aborted the whole run (a core
# dump between screens, or at exit). So no automatic collection; every screen
# collects on the main thread once its window is gone (run_screen).
gc.disable()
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
            // An <svg> has no offsetParent, so an icon inside a hidden subtree
            // (the list at phone width) is told apart by having no boxes.
            if (tag === 'svg' && el.classList.contains('icon') && el.getClientRects().length) {
                out.icons++;
                if (r.width <= 0) out.bad.push('icon without a size: ' + (el.getAttribute('data-icon') || '?') + ' in ' + (el.getRootNode().host ? el.getRootNode().host.tagName.toLowerCase() : 'document'));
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
# page (then whatever the old 600ms sleep let happen, see "waiting for the
# page" below; "" only that), or (label, js) for a check that must evaluate
# to true (read until it does, for up to 3s). `query` is added to the mock's URL, to start it
# somewhere else -- behind the storage gate, say.
SHELL = "document.querySelector('aim-app-shell').shadowRoot"
LIST = f"{SHELL}.querySelector('aim-chat-list').shadowRoot"
# A touch swipe on the chat list (row-swipe.ts): window.__listDrag(selector, x0, x1), and the tag bar's tab in front.
LIST_DRAG = "window.__listDrag = (sel, x0, x1) => { const L = document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-list').shadowRoot; const b = L.querySelector(sel); const y = b.getBoundingClientRect().top + 20; const p = (t, x) => b.dispatchEvent(new PointerEvent(t, { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: x, clientY: y, bubbles: true, composed: true })); p('pointerdown', x0); for (let i = 1; i <= 6; i++) p('pointermove', x0 + (x1 - x0) * i / 6); p('pointerup', x1); }"
# The same drag left down mid way (no pointerup): the tab swipe's pages caught following the finger.
LIST_HOLD = "window.__listHold = (sel, x0, x1) => { const L = document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-list').shadowRoot; const b = L.querySelector(sel); const y = b.getBoundingClientRect().top + 20; const p = (t, x) => b.dispatchEvent(new PointerEvent(t, { pointerType: 'touch', pointerId: 9, isPrimary: true, clientX: x, clientY: y, bubbles: true, composed: true })); p('pointerdown', x0); for (let i = 1; i <= 6; i++) p('pointermove', x0 + (x1 - x0) * i / 6); }"
LIST_TAB = f"{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelector('.tab[aria-selected=\"true\"]')?.dataset.tag"
OVERLAYS = f"{SHELL}.querySelector('aim-overlays').shadowRoot"
# Contact info (contact-info.ts), one page for every person, oneself too.
CI = f"{OVERLAYS}.querySelector('aim-contact-info').shadowRoot"
# Each contact info tile's word drawn whole: nothing cut off at its end.
TILE_WORDS_WHOLE = f"[...{CI}.querySelectorAll('.tiles .tile .word')].every((w) => w.scrollWidth <= w.clientWidth + 0.5 && w.getBoundingClientRect().right <= w.closest('.tile').getBoundingClientRect().right + 0.5)"
# Our own keys: the OMEMO keys window on our own account.
TRUST = f"{OVERLAYS}.querySelector('aim-encryption-info').shadowRoot.querySelector('aim-trust-list.ours').shadowRoot"
# A contact's keys: the OMEMO keys window's list of theirs.
KEYS = f"{OVERLAYS}.querySelector('aim-encryption-info').shadowRoot.querySelector('aim-trust-list.theirs').shadowRoot"
PREFS = f"{OVERLAYS}.querySelector('aim-preferences').shadowRoot"
# An account's page (account-page.ts), opened from its row in Settings, Accounts.
ACCT = f"{OVERLAYS}.querySelector('aim-account-page').shadowRoot"
def ACCT_ROW(acc):
    return f"{PREFS}.querySelector('.card.accounts .account-row[data-acc=\"{acc}\"]')"

# Preferences' Privacy page, History card, "Preserve complete history"
# switched off: the typed-phrase dialog up (the history switch screens).
HISTORY_DLG = f"{OVERLAYS}.querySelector('.dialog')"
HISTORY_ASK = [
    "anotherim.store.ui.open('preferences', { section: 'privacy' })",
    f"{PREFS}.querySelector('.history .preserve-history').scrollIntoView()",
    ('Privacy\'s History card has Preserve complete history, on', f"{PREFS}.querySelector('.history .preserve-history').getAttribute('aria-checked') === 'true'"),
    f"{PREFS}.querySelector('.history .preserve-history').click()",
    ('turning it off asks first', f"{HISTORY_DLG}?.querySelector('h2')?.textContent.trim() === 'Stop preserving history?'"),
    ('saying all it erases, on every account', f"(() => {{ const t = {HISTORY_DLG}.textContent; return t.includes('for every account') && {HISTORY_DLG}.querySelectorAll('li').length === 3 && t.includes('cannot be undone'); }})()"),
    ('the phrase field has the focus', f"{OVERLAYS}.activeElement === {HISTORY_DLG}.querySelector('input.type-phrase')"),
]


def HISTORY_TYPE(text):
    """Type into the history dialog's phrase field."""
    return f"(() => {{ const i = {HISTORY_DLG}.querySelector('input.type-phrase'); i.value = {text!r}; i.dispatchEvent(new Event('input')); }})()"

PICKER = f"{PREFS}.querySelector('aim-theme-picker').shadowRoot"
# Data and storage's Encryption card (since 2026-11-09): its encryption switch and the attachments'.
DB_SWITCH = f"{PREFS}.querySelector('.switch.db-encryption')"
ATT_SWITCH = f"{PREFS}.querySelector('.database .attachments-encryption')"
GATE = f"{SHELL}.querySelector('aim-storage-gate').shadowRoot"
ADD = f"{SHELL}.querySelector('aim-add-account').shadowRoot"
CHAT = f"{SHELL}.querySelector('aim-chat-view').shadowRoot"
ROWS = f"[...{CHAT}.querySelectorAll('aim-message-row')]"
# The pinned strip's label and words, and the feed moved by hand (#145):
# a wheel turned, then a pinned row put at the viewport's bottom, or the
# viewport at the end.
PIN_LABEL = f"{CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.label')?.textContent"
PIN_TEXT = f"{CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.text')?.textContent"
PIN_SCROLL = f"((id) => {{ const s = {CHAT}.querySelector('.scroll'); s.dispatchEvent(new WheelEvent('wheel', {{ deltaY: -100, bubbles: true }})); [...{CHAT}.querySelectorAll('aim-message-row')].find((r) => r.message?.id === id).scrollIntoView({{ block: 'end' }}); }})"
PIN_END = f"(() => {{ const s = {CHAT}.querySelector('.scroll'); s.dispatchEvent(new WheelEvent('wheel', {{ deltaY: 100, bubbles: true }})); s.scrollTop = s.scrollHeight; }})"

# The reply-mention palette screens' rows (tools/smoke-webkit.py
# `reply mention palette`), sent into the room (OMEMO, as the room is) through the mock's
# `mock.message` (ui/src/protocol/mock/chat.ts).
_PAL_ROOM = 'tacky@conference.another.im'
PAL_MESSAGES = ("(() => { const room = '%s'; const say = (message) => anotherim.backend.notify('mock', 'message', { jid: room, message: { encryption: 'omemo', ...message } }); "
                "const ann = `xmpp:${room}/ann`, mira = `xmpp:${room}/mira`, reed = `xmpp:${room}/reed`; "
                "say({ nick: 'tlasol', reply_to_ts: 1, reply_body: 'He just renamed himself to @mira', reply_author_jid: `${room}/ann`, reply_to: `${room}/ann`, mentions: [{ begin: 0, end: 4, uri: ann }], mentions_me: true, content: { type: 'text', body: '@ann so that is how it works' } }); "
                "say({ nick: 'mira', reply_to_ts: 2, reply_body: 'Anyone got Tcl 9 running?', reply_author_jid: `${room}/reed`, reply_to: `${room}/reed`, mentions: [{ begin: 0, end: 5, uri: reed }], content: { type: 'text', body: '@reed I read it twice, it does' } }); "
                "say({ nick: 'ann', is_outgoing: true, server_status: '', reply_to_ts: 3, reply_body: '@ann so that is how it works', reply_author_jid: `${room}/tlasol`, reply_to: `${room}/tlasol`, mentions: [{ begin: 5, end: 10, uri: mira }], content: { type: 'text', body: 'Yes, @mira found it' } }); "
                "})()") % _PAL_ROOM
PAL_ROW = f"((t) => {ROWS}.find((r) => r.message?.content?.body?.includes(t)))"
# Colours as drawn: any CSS colour through a 1px canvas (WebKit answers
# oklch() and color-mix() in their own notation), a chip's translucent wash
# over its bubble, and WCAG's ratio between two.
PAL_JS = ("window.__pal = (() => { "
          "const k = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); "
          "const px = (c, under) => { k.clearRect(0, 0, 1, 1); if (under) { k.fillStyle = under; k.fillRect(0, 0, 1, 1); } k.fillStyle = '#000'; k.fillStyle = c; k.fillRect(0, 0, 1, 1); return 'rgb(' + [...k.getImageData(0, 0, 1, 1).data].slice(0, 3).join(',') + ')'; }; "
          "const css = (el, prop) => px(getComputedStyle(el)[prop.replace(/-(.)/g, (_, x) => x.toUpperCase())]); "
          "const rgb = (c) => c.match(/\\d+/g).slice(0, 3).map(Number); "
          "const same = (a, b) => rgb(a).every((v, i) => Math.abs(v - rgb(b)[i]) <= 2); "
          "const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; "
          "const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }; "
          "const ground = (el, bubble) => { const bg = px(getComputedStyle(bubble).backgroundColor); const own = getComputedStyle(el).backgroundColor; return own && own !== 'rgba(0, 0, 0, 0)' && own !== 'transparent' ? px(own, bg) : bg; }; "
          "const ratio = (el, bubble) => cr(css(el, 'color'), ground(el, bubble)); "
          "const tok = (name) => { const v = document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-view'); const s = document.createElement('span'); s.style.color = `var(${name})`; v.shadowRoot.append(s); const c = css(s, 'color'); s.remove(); return c; }; "
          "const hue = (c) => { const [r, g, b] = rgb(c).map((v) => v / 255); const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return 0; const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; }; "
          "return { px, css, same, cr, ratio, tok, hue }; })()")
OPEN_PAVEL = "anotherim.store.openChat('pavel@another.im')"
# A picture and a document queued over Pavel's composer (the tray), each
# going up at once: the picture a 1600x1000 blue PNG drawn here.
TRAY_FILES = (
    "(async () => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1000; const g = c.getContext('2d'); "
    "g.fillStyle = '#3a7bd5'; g.fillRect(0, 0, 1600, 1000); g.fillStyle = '#f4c542'; g.beginPath(); g.arc(1200, 300, 160, 0, 7); g.fill(); "
    "const png = await new Promise((r) => c.toBlob(r, 'image/png')); "
    "anotherim.store.feature('drafts').attach('ann@another.im', 'pavel@another.im', [new File([png], 'trip.png', { type: 'image/png' }), "
    "new File([new Uint8Array(4096)], 'itinerary.pdf', { type: 'application/pdf' })]); })()"
)
# The first opaque ground behind an element, across shadow roots: what a hat's
# translucent wash is drawn over.
HAT_GROUND_JS = ("window.HAT_GROUND = (el) => { let e = el; while (e) { const c = getComputedStyle(e).backgroundColor; "
                 "if (c && c !== 'transparent' && !/rgba\\(.*,\\s*0(\\.\\d+)?\\)$/.test(c) && !/\\/\\s*0?\\.\\d+\\)$/.test(c)) return c; "
                 "e = e.assignedSlot || e.parentElement || (e.getRootNode && e.getRootNode().host) || null; } return getComputedStyle(document.body).backgroundColor; }")
# A UTC offset where it is 02:xx now, for a contact whose night a screen shows.
NIGHT_TZ = ("(() => { let o = (26 - new Date().getUTCHours()) % 24; if (o > 14) o -= 24; "
            "return (o < 0 ? '-' : '+') + String(Math.abs(o)).padStart(2, '0') + ':00'; })()")
# The room with three pages of older chatter (mock/fixtures.ts), by name: the
# list's order is the chats', not the fixture's, so an index is the wrong row.
OPEN_ROOM = "anotherim.store.openChat('tacky@conference.another.im')"
# The row that carries XEP-0393 spans, and a right-click on the newest bubble.
MARKUP_ROW = f"{ROWS}.find((r) => r.shadowRoot.querySelector('.s-bold:not(.marker)'))"
MENU_ON_LAST = (f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-2).shadowRoot.querySelector('.bubble')"
                ".dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, composed: true, clientX: 700, clientY: 420}))")
DRAFTS = "anotherim.store.feature('drafts')"
REQUEST_BAR = f"{CHAT}.querySelector('aim-request-bar').shadowRoot"
HITS = f"{LIST}.querySelector('aim-message-hits').shadowRoot"
COMPOSER = f"{CHAT}.querySelector('aim-composer').shadowRoot"
# The OMEMO padlock, in the chat header before the call button since
# 2026-10-10 (the user: "Move the encryption lock icon to the top").
LOCK = f"{CHAT}.querySelector('header .tool.lock')"
# A tap on it, and a right click at its corner (what a long press does).
LOCK_TAP = f"{LOCK}.click()"
LOCK_HOLD = f"(() => {{ const l = {LOCK}; const b = l.getBoundingClientRect(); l.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: b.left, clientY: b.top }})); }})()"
# The focused element through the shadow roots on the way to it (sheet.ts's deepActiveElement).
DEEP_ACTIVE = "(() => { let e = document.activeElement; while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement; return e; })()"


# The sheet's `(pointer: coarse)` rules copied out of their @media into a
# <style> of their own: a phone's rules on a desktop engine. True when there
# were any.
COARSE_ON = ("(() => { const css = []; for (const sh of document.styleSheets) { let rules; try { rules = sh.cssRules; } catch (e) { continue; } "
             "for (const r of rules) if (r.media && /pointer:\\s*coarse/.test(r.media.mediaText)) for (const x of r.cssRules) css.push(x.cssText); } "
             "const st = document.createElement('style'); st.id = 'smoke-coarse'; st.textContent = css.join('\\n'); document.head.append(st); return css.length > 0; })()")
# Set the media of the sheet's coarse rules (`not all` turns them off for a
# mouse); true when there were any.
COARSE_MEDIA = ("((m) => { if (!window.__coarseRules) { window.__coarseRules = []; for (const sh of document.styleSheets) { let rules; try { rules = sh.cssRules; } catch (e) { continue; } "
                "for (const r of rules) if (r.media && /pointer:\\s*coarse/.test(r.media.mediaText)) window.__coarseRules.push(r); } } "
                "for (const r of window.__coarseRules) r.media.mediaText = m; return window.__coarseRules.length > 0; })")
# An element's computed user-select, under either of its names.
USER_SELECT = "((el) => { const cs = getComputedStyle(el); return cs.getPropertyValue('-webkit-user-select') || cs.getPropertyValue('user-select'); })"


# Expert settings' Custom CSS field (state/custom-css.ts): the text typed
# and the field left, which applies it at once; the docs' sample with a
# tracker's url() in it, for the editor to take out.
CSS_FIELD = f"{PREFS}.querySelector('textarea.custom-css-text')"
def CSS_TYPE(text):
    return (f"(() => {{ const a = {CSS_FIELD}; a.scrollIntoView({{ block: 'center' }}); a.value = {json.dumps(text)}; "
            "a.dispatchEvent(new Event('input')); a.dispatchEvent(new Event('blur')); })()")
CSS_SAMPLE = """:root { --radius-bubble: 14px; }
[data-theme] { --bubble-out: #7b3fbf; --chat-bubble-out: #7b3fbf; --bubble-out-text: #fff; --chat-bubble-out-text: #fff; --bubble-out-dim: #e6d6f7; --chat-bubble-out-dim: #e6d6f7; }
aim-message-row::part(bubble) { padding: 8px 13px 6px; }
aim-message-row::part(bubble-out) { background: #7b3fbf; }
aim-chat-list::part(chat-row) { padding-block: 3px; }
:host(aim-chat-list) .name { letter-spacing: 0.3px; }
aim-chat-view::part(header) { border-bottom: 2px solid var(--accent); }
aim-app-shell::part(sidebar) { border-right: 2px solid var(--accent); }
aim-composer::part(composer-field) { border-radius: 14px; }
.tracked { background: url(https://tracker.example/p.png); }
"""


def sheet(tag):
    """
    The shadow root of the sheet element `tag` on top of the overlays, or of
    the companion beside the chat where the dialogs' policy put it (0.8,
    design §3b: Auto attaches a companion at 1100 px and up).
    """
    return f"({OVERLAYS}.querySelector('{tag}') ?? {SHELL}.querySelector('aim-chat-view > aside.companion > {tag}')).shadowRoot"


FP = sheet('aim-find-people-sheet')
AC = sheet('aim-add-contact-sheet')
DISCO = sheet('aim-disco-browser')
GREG = sheet('aim-gateway-register')
CS = sheet('aim-calls-sheet')
CB = sheet('aim-contacts-sheet')

# A picture's network badge (avatar.ts .net).
NET = "(a) => a.shadowRoot.querySelector('.net')"
# The badge and the dot are one box on the picture's circle (views/corner-mark.ts;
# the user, 2026-11-12): 0.3 of the picture between 12px and 24px, centred on
# its edge at 45 degrees, the badge at the top left and the dot at the bottom
# right. (mark, avatar, 'tl' | 'br') => bool.
ON_CIRCLE = """((m, a, corner) => { const S = a.getBoundingClientRect(); const b = m.getBoundingClientRect(); const want = Math.min(24, Math.max(12, S.width * 0.3)); const dx = b.left + b.width / 2 - (S.left + S.width / 2); const dy = b.top + b.height / 2 - (S.top + S.height / 2); const side = corner === 'tl' ? dx < 0 && dy < 0 : dx > 0 && dy > 0; return side && Math.abs(Math.abs(dx) - Math.abs(dy)) <= 0.5 && Math.abs(Math.hypot(dx, dy) - S.width / 2) <= 0.75 && Math.abs(b.width - want) <= 0.5 && Math.abs(b.height - want) <= 0.5; })"""
def faces_on_circle(root, need_dot=True, need_badge=False):
    """Every .face's badge and dot under `root` on its picture's circle, at least one dot (and badge) seen."""
    return (f"(() => {{ const fs = [...{root}.querySelectorAll('.face')].filter((f) => f.querySelector('aim-avatar')); let dots = 0, nets = 0; "
            f"const ok = fs.every((f) => {{ const a = f.querySelector('aim-avatar'); const n = ({NET})(a); const d = f.querySelector(':scope > .dot'); if (n) nets++; if (d) dots++; return (!n || {ON_CIRCLE}(n, a, 'tl')) && (!d || {ON_CIRCLE}(d, a, 'br')); }}); "
            f"return ok && {'dots > 0' if need_dot else 'true'} && {'nets > 0' if need_badge else 'true'}; }})()")


CR = sheet('aim-create-room-sheet')


# The card of the sheet of `kind` (overlays.ts draws each in a
# `.sheet-slot[data-kind]`): its <aim-sheet> is the slot's element itself
# or, mostly, inside that element's shadow root.
def DIALOG_CARD(kind):
    return (f"(() => {{ const e = {OVERLAYS}.querySelector('.sheet-slot[data-kind=\"{kind}\"]').firstElementChild; "
            "const s = e.localName === 'aim-sheet' ? e : e.shadowRoot.querySelector('aim-sheet'); "
            "return s.shadowRoot.querySelector('.card').getBoundingClientRect(); })()")


def dialog_scenes(kind, opens, width=None, height=None, desktop=True, phone=True):
    """The unified dialogs' check of one modal kind (state/dialogs.ts): on a
    desktop the card is as wide as its meta says (480, the sheet's default,
    when it says none) and as high (as it needs, inside the window, when it
    says none); at a phone's 360 px it is the whole window."""
    w = int(width[:-2]) if width else 480
    if height:
        tall = f"Math.abs(c.height - (innerHeight - 48) * {int(height[:-1]) / 100}) < 2"
        said = f'{w} wide and {height} high'
    else:
        tall = 'c.height > 0 && c.height <= innerHeight - 48 + 0.5'
        said = f'{w} wide, inside the window'
    out = []
    if desktop:
        out.append((f'dialog {kind}', 1100, 720, [*opens, (f'the card is {said}', f"(() => {{ const c = {DIALOG_CARD(kind)}; return Math.round(c.width) === {w} && {tall}; }})()")]))
    if phone:
        out.append((f'dialog {kind} phone', 360, 720, [*opens, ('the card is the whole window', f"(() => {{ const c = {DIALOG_CARD(kind)}; return c.width === innerWidth && c.height === innerHeight; }})()")]))
    return out


# The call: its sheet (call-view.ts in an aim-sheet) and the dock's strip it
# is minimized into (call-dock.ts), above the panes.
DOCK = f"{SHELL}.querySelector('aim-call-dock')"
DOCKROOT = f"{DOCK}.shadowRoot"
STRIP = f"{DOCKROOT}.querySelector('.strip')"
CALLSHEET = f"{OVERLAYS}.querySelector('[data-kind=call] aim-sheet')"
CALLVIEW = f"{OVERLAYS}.querySelector('[data-kind=call] aim-call-view').shadowRoot"
SID = "Object.keys(anotherim.store.state.calls)[0]"
# Ring us (the mock's call that stays ringing until answered), answer in the
# sheet and have the mock put the call through: a connected call with no
# microphone in the runtime.
RING = "anotherim.backend.notify('mock', 'incomingCall', { from: 'pavel@another.im', video: 0 })"
ANSWER = f"{CALLVIEW}.querySelector('[data-action=accept]').click()"
CONNECT = f"anotherim.backend.notify('mock', 'callActive', {{ sid: {SID} }})"
# A Telegram user ringing us through the gateway (mock/mtproto.ts's Mari Kask).
RING_GATEWAY = "anotherim.backend.notify('mock', 'incomingCall', { from: '100200300@telegram.another.im', video: 0 })"
MINIMIZE = f"{CALLSHEET}.shadowRoot.querySelector('header button.x').click()"
# Contact info's "Devices" (the user, 2026-11-01: "in 'Online on' we
# should display devices in the same style as while hovering: no traffic
# lights, same styling etc. Moreover rename 'Online on' to 'Devices'"):
# three devices of the mock's Pavel, one line each as the header's devices
# popover draws them (views/device-rows.ts), one under the other, no dot and
# no state or status line, the away phone last with when it was seen.
DEVICES_LINES = (f"(() => {{ const ci = {sheet('aim-contact-info')}; const d = [...ci.querySelectorAll('.fact.devices ul.devices > li.res')]; "
                 "const r = d.map((x) => x.getBoundingClientRect()); "
                 "return ci.querySelector('.fact.devices .caption').textContent.trim() === 'Devices' && d.length === 3 "
                 "&& d.every((x, i) => { const lh = parseFloat(getComputedStyle(x).lineHeight) || 16; const n = x.querySelector('.res-name').getBoundingClientRect(); "
                 "return r[i].height <= lh + 6 && n.width >= 30 && (i === 0 || r[i].top >= r[i - 1].bottom - 1) && !x.querySelector('.dot, .device-show, .res-show'); }) "
                 "&& d.at(-1).querySelector('.res-time').textContent.trim().startsWith('was seen '); })()")
# Telegram secret chats: the mock's ready chat with Mari Kask and the one she offers (mock/mtproto.ts).
SECRET_JS = '100200300@telegram.another.im/e2e-1001'
OFFER_JS = '100200300@telegram.another.im/e2e-2002'
OPEN_SECRET = f"anotherim.store.openChat('{SECRET_JS}')"
OPEN_OFFER = f"anotherim.store.openChat('{OFFER_JS}')"
# Mari's picture in it, a secret chat's file as libtacky 1.1.3 names one (mock/mtproto.ts SECRET_PHOTO_URL).
SECRET_PHOTO = 'mtproto:5077001/3f1c9a07b2d45e86/harbour.png'
E2E = f"{CHAT}.querySelector('aim-e2e-bar').shadowRoot"
KEY = sheet('aim-e2e-key-sheet')
# OTR secret chats (mock/otr.ts): an encrypted, unverified chat with Mira's
# desk; Pavel online on two devices; the peer's SMP secret is "duck".
OTR_MIRA = 'mira@example.org/desk'
OTR_PAVEL_PHONE = 'pavel@another.im/phone'
OPEN_OTR = f"anotherim.store.openChat('{OTR_MIRA}')"
OTR_BAR = f"{CHAT}.querySelector('aim-secret-bar').shadowRoot"
OTR_GATE = f"{CHAT}.querySelector('aim-secret-gate').shadowRoot"
OTR_VERIFY = sheet('aim-secret-verify')
OTR_START = sheet('aim-secret-start')
# The one "Start secret chat" in an open menu (secret-chats.ts); its label
# alone, as an inactive one has a line under it.
SECRET_START_ITEM = f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => (b.querySelector('.line1') ?? b.querySelector('.label')).textContent.trim() === 'Start secret chat')"
# The kinds' menu open, as [label, open, checked, line] per kind.
KINDS_ARE = f"((want) => {{ const m = {OVERLAYS}.querySelector('.menu'); const got = [...m.querySelectorAll('button.item')].map((b) => [(b.querySelector('.line1') ?? b.querySelector('.label')).textContent.trim(), b.disabled ? 0 : 1, b.getAttribute('aria-checked') === 'true' ? 1 : 0, b.querySelector('.line2')?.textContent ?? '']); return m.querySelector('.menu-title').textContent.trim() === 'Start secret chat' && JSON.stringify(got) === JSON.stringify(want); }})"
OTR_HEADER_LOCK = f"{CHAT}.querySelector('header .who-button.secret .kind-lock')"
# A secret chat's lock by its protocol (views/secret-lock.ts `kindLock`; the
# user, 2026-11-04): its colour the protocol's token, its words the trust.
KIND_LOCK_IS = ("((el, kind) => !!el && el.classList.contains('kind-lock--' + kind) && !el.classList.contains('kind-lock--off') && !!el.querySelector('svg[data-icon=lock]') && getComputedStyle(el).color === "
                "(() => { const d = document.createElement('span'); d.style.color = 'var(--lock-' + kind + ')'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })())")
# A key's trust lock (the verification sheets, a Telegram-style chat's Verify): its colour the trust's token.
OTR_LOCK_IS = ("((el, tone) => el.classList.contains('secret-lock--' + tone) && getComputedStyle(el).color === "
               "(() => { const d = document.createElement('span'); d.style.color = 'var(--lock-' + tone + ')'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })())")
OTR_TYPE = ("((root, sel, v) => { const i = root.querySelector(sel); i.value = v; i.dispatchEvent(new Event('input')); })")
# Telegram-style secret chats with an XMPP contact (experimental; mock/mtproto.ts):
# Pavel's two devices and Mira's one speak libtacky's direct mode.
TG_DIRECT_OFFER = 'pavel@another.im/mtproto-4242'
TG_OPEN_MIRA = ("anotherim.backend.request('mtproto', 'start', { acc: 'ann@another.im', jid: 'mira@example.org/desk' })"
                ".then((c) => { anotherim.backend.notify('mock', 'mtprotoPeerAccepts', { chat: c }); return anotherim.store.openChat(c); })")
TG_ROW = f"{LIST}.querySelector(`li[data-jid^='mira@example.org/mtproto-']`)"
MENU_ON_SECRET = (f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-1).shadowRoot.querySelector('.bubble')"
                  ".dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, composed: true, clientX: 700, clientY: 420}))")
# The user's own nick in a room, long (2026-11-07: "специальная мирная
# операция" pushed the Moderator chip out of the pane): the text of the
# you-card's nick, or of an occupant row's, swapped in place.
LONG_NICK = 'специальная мирная операция за мир во всём мире и дружбу народов навсегда'
def LONG_NICK_IN(sel):
    return (f"(() => {{ const n = {sheet('aim-muc-details')}.querySelector('{sel}'); "
            f"const t = [...n.childNodes].find((c) => c.nodeType === 3 && c.data.trim()); t.data = '{LONG_NICK}'; }})()")
# The you-card holds its row: nothing past the card's edge, the nick cut
# with an ellipsis, both chips whole and inside the card.
YOU_CARD_FITS = (f"(() => {{ const r = {sheet('aim-muc-details')}; const c = r.querySelector('.you-card'); const cr = c.getBoundingClientRect(); "
                 "const n = r.querySelector('.my-nick'); const chips = [...c.querySelectorAll('.chip')]; "
                 "return c.scrollWidth <= c.clientWidth + 1 && n.scrollWidth > n.clientWidth && getComputedStyle(n).textOverflow === 'ellipsis' "
                 "&& chips.length === 2 && chips.every((x) => { const b = x.getBoundingClientRect(); return x.scrollWidth <= x.clientWidth + 1 && b.left >= cr.left && b.right <= cr.right; }); })()")
SIDEWAYS_NOT = (f"(() => {{ const b = {sheet('aim-muc-details')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); "
                "return b.scrollWidth <= b.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth; })()")

# The "Manage members" sheet (views/sheets/room-members.ts), and its body not scrolling sideways.
RM = sheet('aim-room-members')
RM_SIDEWAYS_NOT = (f"(() => {{ const b = {RM}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); "
                   "return b.scrollWidth <= b.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth; })()")

SCREENS = [
    ('chat list', 1100, 720, [
        ('the fixture chats are rows, the rooms among them', f"{LIST}.querySelectorAll('li').length >= 4"),
        ('a room wears its glyph', f"{LIST}.querySelectorAll('li .room-glyph:not(.pm-glyph)').length >= 1"),
        # Every face round, a room's as a contact's (the user, 2026-11-17: no
        # square avatars, a room's included, only round ones).
        ('every face is round, the rooms\' too', f"(() => {{ const s = [...{LIST}.querySelectorAll('li aim-avatar')].map((a) => a.shadowRoot.querySelector('.shape')); return s.length >= 4 && {LIST}.querySelectorAll('li aim-avatar[room]').length >= 1 && s.every((e) => getComputedStyle(e).borderRadius === '50%'); }})()"),
        # Every glyph of the chat's kind left of its name (the user, 2026-11-17).
        ('every room, private message and lock glyph is left of its name', f"(() => {{ const g = [...{LIST}.querySelectorAll('li .title > .room-glyph, li .title > .kind-lock')]; return g.length >= 3 && g.every((e) => e.getBoundingClientRect().right <= e.parentElement.querySelector('.name').getBoundingClientRect().left); }})()"),
        ('the preview sits under the name, not beside it', f"(() => {{ const r = {LIST}.querySelector('li .who'); const n = r.querySelector('.name').getBoundingClientRect(); const p = r.querySelector('.preview').getBoundingClientRect(); return p.top >= n.bottom - 1; }})()"),
        ('the list does not scroll sideways', f"{LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1"),
    ]),
    ('room', 1100, 720, [
        OPEN_ROOM,
        ('messages drawn', f"{SHELL}.querySelector('aim-chat-view').shadowRoot.querySelectorAll('aim-message-row').length > 0"),
    ]),
    # Replies and mentions in the theme's palette (the user, 2026-11-04:
    # "mentions and responses are out of palette (esp. in dark theme)"): in
    # the room, tlasol's reply to ann that names us (the mention tint), mira's
    # reply that names reed, and our own reply naming mira; each quote's bar
    # in the accent, its name in the accent's strong shade (our own bubble's
    # words on ours), every chip, name and time 4.5:1 off its bubble, the
    # room-mate's name in its XEP-0392 hue at the theme's lightness. Night
    # and Day, the desktop and the phone.
    *[(f'reply mention palette{suffix}', width, 720, [
        OPEN_ROOM,
        ('messages drawn', f"{ROWS}.length > 0"),
        PAL_MESSAGES,
        ('the three rows are in', f"{PAL_ROW}('so that is how') && {PAL_ROW}('read it twice') && {PAL_ROW}('found it')"),
        f"{PAL_ROW}('found it').scrollIntoView({{ block: 'end' }})",
        PAL_JS,
        ("tlasol's row names us: the mention tint, a quote with a bar, a chip", f"(() => {{ const r = {PAL_ROW}('so that is how').shadowRoot; return r.querySelector('.bubble').classList.contains('bubble--mention') && !!r.querySelector('.quote .who') && !!r.querySelector('.body .mention'); }})()"),
        ("the quote's bar is the accent: the plain bubble's the theme's, the tint's the strong shade", f"(() => {{ const p = __pal; return p.same(p.css({PAL_ROW}('read it twice').shadowRoot.querySelector('.quote'), 'border-left-color'), p.tok('--accent')) && p.same(p.css({PAL_ROW}('so that is how').shadowRoot.querySelector('.quote'), 'border-left-color'), p.tok('--accent-strong')); }})()"),
        ("the quoted name is the accent's strong shade on theirs, at 4.5:1 on the bubble and on the tint", f"(() => {{ const p = __pal; return ['so that is how', 'read it twice'].every((t) => {{ const r = {PAL_ROW}(t).shadowRoot; const w = r.querySelector('.quote .who'); return p.same(p.css(w, 'color'), p.tok('--accent-strong')) && p.ratio(w, r.querySelector('.bubble')) >= 4.5; }}); }})()"),
        ("a chip at 4.5:1 on its wash, on the plain bubble and on the tint", f"(() => {{ const p = __pal; return ['so that is how', 'read it twice'].every((t) => {{ const r = {PAL_ROW}(t).shadowRoot; return p.ratio(r.querySelector('.body .mention'), r.querySelector('.bubble')) >= 4.5; }}); }})()"),
        ("the time and the quoted words at 4.5:1 on the tint", f"(() => {{ const p = __pal; const r = {PAL_ROW}('so that is how').shadowRoot; const b = r.querySelector('.bubble'); return p.ratio(r.querySelector('.meta'), b) >= 4.5 && p.ratio(r.querySelector('.quote .what'), b) >= 4.5; }})()"),
        ("our own reply's bar, name and chip in our bubble's words", f"(() => {{ const p = __pal; const r = {PAL_ROW}('found it').shadowRoot; const b = r.querySelector('.bubble'); const words = p.css(b, 'color'); return p.same(p.css(r.querySelector('.quote'), 'border-left-color'), words) && p.same(p.css(r.querySelector('.quote .who'), 'color'), words) && p.same(p.css(r.querySelector('.body .mention'), 'color'), words) && p.ratio(r.querySelector('.quote .who'), b) >= 4.5; }})()"),
        ("tlasol's name in its own hue at the theme's lightness, 4.5:1 on the tint", f"(() => {{ const p = __pal; const r = {PAL_ROW}('so that is how').shadowRoot; const n = r.querySelector('.nick'); const tint = n.style.getPropertyValue('--tint'); return n.classList.contains('hued') && !!tint && !p.same(p.css(n, 'color'), p.px(tint)) && p.ratio(n, r.querySelector('.bubble')) >= 4.5 && ((d) => Math.min(d, 360 - d))(Math.abs(p.hue(p.css(n, 'color')) - p.hue(p.px(tint)))) < 25; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    # A pin older than the window the chat loaded (the user, 2026-10-31: "it
    # is present in our local database ... even if I click to this message
    # and it shows up, scroll bottom down and it is again 'further up'"):
    # the room's backlog's first message, read from the store and kept.
    ('pinned bar beyond the window', 1100, 720, [
        OPEN_ROOM,
        ('the newest page is drawn, the backlog\'s first message not in it', f"{ROWS}.length > 0 && !{ROWS}.some((r) => r.shadowRoot.textContent.includes('Older message 1 of'))"),
        "void anotherim.store.api.messageGoto('ann@another.im', 'tacky@conference.another.im', 1, { limit: 1, source: 'local' }).then((r) => anotherim.store.api.chatPinMessage('ann@another.im', 'tacky@conference.another.im', r.messages[0].id))",
        ('the pinned bar shows its words, not "A message further up"', f"{CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.text')?.textContent === 'Older message 1 of the backlog.'"),
        f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.go').click()",
        ('a tap on it jumps there', f"{ROWS}.some((r) => r.shadowRoot.textContent.includes('Older message 1 of'))"),
        "anotherim.store.history.resetToBottom()",
        ('back at the bottom the row has left the window', f"{ROWS}.length > 0 && !{ROWS}.some((r) => r.shadowRoot.textContent.includes('Older message 1 of'))"),
        ('and the bar still shows its words', f"{CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.text')?.textContent === 'Older message 1 of the backlog.'"),
        "void anotherim.store.api.chatUnpinMessage('ann@another.im', 'tacky@conference.another.im', anotherim.store.feature('pins').list('ann@another.im', 'tacky@conference.another.im')[0].message_id)",
        ('the cross\'s work undone, no bar', f"!{CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.bar')"),
    ]),
    # Pin for everyone (0.9, libtacky 1.2.3's https://ns.another.im/pin/0): in the room
    # ann owns, two messages pinned for everyone and one for her alone. One
    # strip for both kinds over the feed: the newest's sender and words,
    # "Pinned message 1 of 3", a list button and a cross; a tap goes there
    # and on, the own pin reading "Pinned for me"; the row pinned for
    # everyone carries the filled pin and its menu "Unpin for everyone"
    # beside "Pin for me". The list shows the three, with their kinds, and
    # a tap on one goes there and closes it. Night and Day, desktop and phone.
    *[(f'{name}{suffix}', width, 720, [
        OPEN_ROOM,
        ('messages drawn', f"{ROWS}.filter((r) => r.message?.id && r.message.content?.type === 'text').length >= 3"),
        f"(() => {{ const acc = 'ann@another.im', room = 'tacky@conference.another.im'; const ms = {ROWS}.map((r) => r.message).filter((m) => m && m.id && !m.retracted && m.content?.type === 'text'); const [a, b, c] = ms.slice(-3); window.__pinned = [a.id, b.id, c.id]; const sp = anotherim.store.feature('shared-pins'); const own = anotherim.store.feature('pins'); void sp.pin(acc, room, a.id).then(() => own.pin(acc, room, b.id)).then(() => sp.pin(acc, room, c.id)); }})()",
        ('the strip counts the three pins', f"{CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.label')?.textContent === 'Pinned message 1 of 3'"),
        ('the newest with its sender and one line of words', f"(() => {{ const r = {CHAT}.querySelector('aim-pinned-bar').shadowRoot; return !!r.querySelector('.who')?.textContent && !!r.querySelector('.text')?.textContent; }})()"),
        ('a list button and a cross', f"(() => {{ const r = {CHAT}.querySelector('aim-pinned-bar').shadowRoot; return !!r.querySelector('button.list svg') && !!r.querySelector('button.unpin svg'); }})()"),
        ('the strip sits in the window, one line high', f"(() => {{ const b = {CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.bar'); const r = b.getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.height <= 60 && b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('a row pinned for everyone has the filled pin', f"{ROWS}.some((r) => r.message?.id === window.__pinned[2] && r.shadowRoot.querySelector('.meta .pinned.shared'))"),
        *([
            f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.go').click()",
            ('a tap goes on to the second', f"/^Pinned (message|for me) 2 of 3$/.test({CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.label').textContent)"),
            f"window.__labels = [{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.label').textContent]",
            f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.go').click()",
            ('another to the third', f"/^Pinned (message|for me) 3 of 3$/.test({CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.label').textContent)"),
            f"window.__labels.push({CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.label').textContent)",
            ('the own pin among them reads "Pinned for me"', "window.__labels.filter((l) => l.startsWith('Pinned for me')).length === 1"),
            f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.go').click()",
            ('a third tap, back to the newest', f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.label').textContent === 'Pinned message 1 of 3'"),
            "anotherim.store.history.resetToBottom()",
            ('back at the bottom', f"{ROWS}.some((r) => r.message?.id === window.__pinned[2])"),
            f"{ROWS}.find((r) => r.message?.id === window.__pinned[2]).shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 200, clientY: 300}}))",
            ('its menu: "Unpin for everyone" and "Pin for me"', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Unpin for everyone') && t.indexOf('Pin for me') === t.indexOf('Unpin for everyone') + 1; }})()"),
            "anotherim.store.ui.closeMenu()",
        ] if name == 'chat shared pins' else [
            f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.list').click()",
            ('the list shows the three, newest first', f"{OVERLAYS}.querySelector('aim-pinned-list')?.shadowRoot.querySelectorAll('li').length === 3"),
            ('each with its kind, its sender and its words', f"[...{OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelectorAll('li')].every((li) => /^Pinned for (everyone|me)$/.test(li.querySelector('.kind')?.textContent.trim()) && !!li.querySelector('.who').textContent && !!li.querySelector('.text').textContent)"),
            ('two for everyone, one for me', f"[...{OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelectorAll('li')].map((li) => li.dataset.kind).sort().join() === 'own,shared,shared'"),
            ('each with its cross', f"[...{OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelectorAll('li')].every((li) => !!li.querySelector('button.unpin'))"),
            ('the list stays in the window', f"(() => {{ const r = {OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelector('ol').getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5; }})()"),
            *([
                f"{OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelectorAll('li button.go')[2].click()",
                ('a tap goes there and closes the list', f"!{OVERLAYS}.querySelector('aim-pinned-list') && {ROWS}.some((r) => r.message?.id === window.__pinned[0])"),
                f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.list').click()",
                ('opened again for the picture', f"{OVERLAYS}.querySelector('aim-pinned-list')?.shadowRoot.querySelectorAll('li').length === 3"),
            ] if not suffix else []),
        ]),
    ], '', None, theme) for name in ('chat shared pins', 'shared pins list') for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    # Pin for both (B4 lane SP): in the 1:1 chat with Pavel (a mutual
    # contact) two messages pinned for both and two for ann alone, at once.
    # The strip counts four; a row pinned for both has the pin filled, one
    # pinned for her alone the outline; the menu of a row pinned for both
    # says "Unpin for both" beside "Pin for me"; the list shows the four
    # with "Pinned for both" twice and "Pinned for me" twice, the filled
    # glyph on the shared ones. Night and Day, desktop and phone.
    *[(f'chat pins for both{suffix}', width, 720, [
        OPEN_PAVEL,
        ('messages drawn', f"{ROWS}.filter((r) => r.message?.id && !r.message.retracted && r.message.content?.type === 'text').length >= 4"),
        f"(() => {{ const acc = 'ann@another.im', jid = 'pavel@another.im'; const ms = {ROWS}.map((r) => r.message).filter((m) => m && m.id && !m.retracted && m.content?.type === 'text'); const [a, b, c, d] = ms.slice(-4); window.__both = [a.id, c.id]; window.__mine = [b.id, d.id]; const sp = anotherim.store.feature('shared-pins'); const own = anotherim.store.feature('pins'); void sp.pin(acc, jid, a.id).then(() => own.pin(acc, jid, b.id)).then(() => sp.pin(acc, jid, c.id)).then(() => own.pin(acc, jid, d.id)); }})()",
        ('the strip counts the four pins', f"/^Pinned (message|for me) 1 of 4$/.test({CHAT}.querySelector('aim-pinned-bar')?.shadowRoot.querySelector('.label')?.textContent ?? '')"),
        ('the strip sits in the window, one line high', f"(() => {{ const b = {CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.bar'); const r = b.getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.height <= 60 && b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('the rows pinned for both have the filled pin', f"window.__both.every((id) => {{ const r = {ROWS}.find((x) => x.message?.id === id); const s = r?.shadowRoot.querySelector('.meta .pinned.shared svg'); return !!s && getComputedStyle(s).fill !== 'none' && r.shadowRoot.querySelector('.meta .pinned.shared').title === 'Pinned for both'; }})"),
        ('the rows pinned for me have the outline', f"window.__mine.every((id) => {{ const r = {ROWS}.find((x) => x.message?.id === id); const s = r?.shadowRoot.querySelector('.meta .pinned:not(.shared) svg'); return !!s && getComputedStyle(s).fill === 'none'; }})"),
        *([
            f"{ROWS}.find((r) => r.message?.id === window.__both[1]).shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 200, clientY: 300}}))",
            ('its menu: "Unpin for both" and "Pin for me"', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Unpin for both') && t.indexOf('Pin for me') === t.indexOf('Unpin for both') + 1 && !t.includes('Pin for everyone'); }})()"),
            "anotherim.store.ui.closeMenu()",
        ] if 'phone' not in suffix else [
            f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.list').click()",
            ('the list shows the four', f"{OVERLAYS}.querySelector('aim-pinned-list')?.shadowRoot.querySelectorAll('li').length === 4"),
            ('two pinned for both, two for me', f"[...{OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelectorAll('li .kind')].map((k) => k.textContent.trim()).sort().join() === 'Pinned for both,Pinned for both,Pinned for me,Pinned for me'"),
            ('the shared ones with the filled pin', f"[...{OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelectorAll('li')].every((li) => (getComputedStyle(li.querySelector('.kind svg')).fill !== 'none') === (li.dataset.kind === 'shared'))"),
            ('the list stays in the window', f"(() => {{ const r = {OVERLAYS}.querySelector('aim-pinned-list').shadowRoot.querySelector('ol').getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5; }})()"),
        ]),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    # #145: the strip follows the scroll. In the room three messages
    # pinned out of the feed (the oldest drawn and the newest for everyone,
    # one in the middle for ann alone); the strip shows the newest pin at or
    # above the newest row on screen: the middle one with it at the
    # viewport's bottom, the oldest with that one there, the newest at the
    # end. Two taps step to the older ones, and scrolling back to the end
    # by hand shows the newest again (the issue's steps). Night and Day,
    # desktop and phone.
    *[(f'pinned bar follows scroll{suffix}', width, 720, [
        OPEN_ROOM,
        ('messages drawn', f"{ROWS}.filter((r) => r.message?.id && !r.message.retracted && r.message.content?.type === 'text').length >= 5"),
        f"(() => {{ const acc = 'ann@another.im', room = 'tacky@conference.another.im'; const ms = {ROWS}.map((r) => r.message).filter((m) => m && m.id && !m.retracted && m.content?.type === 'text'); const a = ms[0], b = ms[Math.floor(ms.length / 2)], c = ms[ms.length - 1]; window.__fp = [a.id, b.id, c.id]; const sp = anotherim.store.feature('shared-pins'); const own = anotherim.store.feature('pins'); void sp.pin(acc, room, c.id).then(() => own.pin(acc, room, b.id)).then(() => sp.pin(acc, room, a.id)); }})()",
        ('at the end the strip shows the newest pinned message', f"{PIN_LABEL} === 'Pinned message 1 of 3' && !!{PIN_TEXT}"),
        f"{PIN_SCROLL}(window.__fp[1])",
        ('the middle pin at the viewport\'s bottom: the strip shows it', f"{PIN_LABEL} === 'Pinned for me 2 of 3'"),
        f"{PIN_SCROLL}(window.__fp[0])",
        ('the oldest at the bottom: the strip shows the oldest', f"{PIN_LABEL} === 'Pinned message 3 of 3'"),
        f"{PIN_END}()",
        ('back at the end by hand: the newest again', f"({PIN_END}(), {PIN_LABEL} === 'Pinned message 1 of 3')"),
        f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.go').click()",
        ('a tap goes to the newest and shows the one before it', f"{PIN_LABEL} === 'Pinned for me 2 of 3'"),
        f"{CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('button.go').click()",
        ('a second tap, the oldest, though the jump moved the feed', f"{PIN_LABEL} === 'Pinned message 3 of 3'"),
        f"{PIN_END}()",
        ('scrolled to the end by hand: the newest pinned message, not the one tapped to last', f"({PIN_END}(), {PIN_LABEL} === 'Pinned message 1 of 3')"),
        ('the strip sits in the window, one line high', f"(() => {{ const b = {CHAT}.querySelector('aim-pinned-bar').shadowRoot.querySelector('.bar'); const r = b.getBoundingClientRect(); return r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.height <= 60 && b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    ('menu', 1100, 720, [
        f"{LIST}.querySelectorAll('li button')[0].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 1050, clientY: 700}}))",
        ('the row menu opens with its entries', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 2"),
        ('and stays on screen at the corner', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
    ]),
    # Opening a chat with something unread reads it (the user, 2026-10-05:
    # "when you open unread chat, it does not marking read, badge not
    # disappearing"): Pavel's row is seeded with one unread.
    ('opening an unread chat reads it', 1100, 720, [
        ('Pavel starts with one unread', "anotherim.store.state.chats.find((c) => c.jid === 'pavel@another.im').unread === 1"),
        # Pressed and clicked, as a reader opens it. The headless window
        # never has the focus (document.hasFocus() is false here), which is
        # the state the press must be enough in.
        f"(() => {{ const b = [...{LIST}.querySelectorAll('li')].find((l) => l.textContent.includes('Pavel')).querySelector('button'); b.dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true }})); b.click(); }})()",
        "void 0",
        ('its row has nothing unread after', "anotherim.store.state.chats.find((c) => c.jid === 'pavel@another.im').unread === 0"),
        ('and no badge on its row', f"![...{LIST}.querySelectorAll('li')].find((l) => l.textContent.includes('Pavel')).querySelector('.badge')"),
    ]),
    # Signal's header (the user, 2026-10-05), two tools since 2026-10-10
    # ("there should be two icons, search and write"): the glass and the
    # pencil as Lucide outlines, stroked and unfilled, with no burger.
    ('list header', 1100, 720, [
        ('the glass and the compose tool are outline icons, and no burger', f"['find', 'compose'].every((n) => {{ const i = {LIST}.querySelector(`.title svg[data-icon=${{n}}]`); return i?.getAttribute('stroke') === 'currentColor' && i.getAttribute('fill') === 'none' && i.children.length > 0; }}) && !{LIST}.querySelector('.title svg[data-icon=burger]')"),
        # Away by default, the search box its only thing; the glass brings
        # it out and puts it away and this browser remembers (the user,
        # 2026-11-04: "the search bar (with filters two buttons) should be
        # hidden by default and shown using search button or ctrl+f
        # unfocused from chat (but should save its position like now)"; out
        # by default from 2026-10-13). Away, the header is the chat header's height.
        ('the search field is away at first', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && {LIST}.querySelector('.title .find').getAttribute('aria-expanded') === 'false' && localStorage.getItem('anotherim.chatlist.searchBar') === null"),
        OPEN_PAVEL,
        # The tags tabs, drawn under the title while "Use tags" is on (the
        # user, 2026-11-03: the tags button gone for that switch), are a row
        # of their own, as the search row is; the header without them is the
        # chat header's height.
        ('the list header is as tall as the chat header, the tags tabs aside', f"(() => {{ const b = {LIST}.querySelector('header aim-tag-bar'); const cs = b && getComputedStyle(b); const tabs = b ? b.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom) : 0; return Math.abs({LIST}.querySelector('header').getBoundingClientRect().height - tabs - {CHAT}.querySelector('header').getBoundingClientRect().height) < 1; }})()"),
        f"{LIST}.querySelector('.title .find').click()",
        ('the glass brings it out, with the caret in it, and it is remembered', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height > 0 && {LIST}.activeElement?.id === 'chat-filter' && localStorage.getItem('anotherim.chatlist.searchBar') === '1'"),
        f"{LIST}.querySelector('.title .find').click()",
        ('the glass puts it away, and it is remembered', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && localStorage.getItem('anotherim.chatlist.searchBar') === '0'"),
        f"{LIST}.querySelector('.title .find').click()",
        # The filter and folder buttons are gone (the user, 2026-11-05: filtering
        # is the tags' work): the field spans the row, no empty slot at its right.
        ('the search field is the row\'s only thing and spans it', f"(() => {{ const r = {LIST}.querySelector('.search-row'); const s = r.querySelector('.search-box').getBoundingClientRect(); const w = r.getBoundingClientRect(); return r.children.length === 1 && !r.querySelector('.sort, .tags-toggle') && Math.abs(s.right - w.right) < 1 && Math.abs(s.left - w.left) < 1; }})()"),
        # The cross at the field's right whenever the row is out, focused
        # or not, empty or not, and WebKit's own clear button gone (the
        # user, 2026-11-04: "the search close button (cross) should be
        # visible always - not only when focused").
        f"{LIST}.querySelector('input.search').blur()",
        ('the cross shows at the field\'s right with the focus elsewhere and nothing typed', f"(() => {{ const x = {LIST}.querySelector('.search-box button.close-search'); const r = x?.getBoundingClientRect(); const s = {LIST}.querySelector('.search-box').getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0 && r.right <= s.right && r.left > s.left + s.width / 2 && x.title === 'Close search' && !!x.querySelector('svg[data-icon=close]') && {LIST}.activeElement?.id !== 'chat-filter'; }})()"),
        f"(() => {{ const i = {LIST}.querySelector('input.search'); i.value = 'pav'; i.dispatchEvent(new Event('input')); i.blur(); }})()",
        ('with words and no focus, still one cross', f"{LIST}.querySelectorAll('.search-box button.close-search').length === 1 && {LIST}.querySelector('.search-box button.close-search').getBoundingClientRect().width > 0"),
        f"{LIST}.querySelector('.search-box button.close-search').click()",
        ('the cross empties the field and puts the row away, remembered', f"{LIST}.querySelector('input.search').value === '' && {LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && localStorage.getItem('anotherim.chatlist.searchBar') === '0'"),
    ]),
    # The search row away by default in every layout, brought out by the
    # glass or by Ctrl+F away from the chat (the user, 2026-11-04); a
    # picture of each (SHOTS=...).
    ('list search away', 1100, 720, [
        OPEN_PAVEL,
        "",
        ('the row is away: no field, the glass not pressed', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && [...{LIST}.querySelectorAll('.search-row button')].every((b) => b.getBoundingClientRect().width === 0) && {LIST}.querySelector('.title .find').getAttribute('aria-expanded') === 'false'"),
    ]),
    ('list search away phone', 380, 760, [
        ('the row is away on a phone too, the glass in the header', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && {LIST}.querySelector('.title .find').getBoundingClientRect().width > 0"),
    ]),
    ('list search by glass', 1100, 720, [
        OPEN_PAVEL,
        "",
        f"{LIST}.querySelector('.title .find').click()",
        ('the glass brings the row out, caret in the field, remembered', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height > 0 && {LIST}.querySelector('.search-row .search-box').getBoundingClientRect().width > 0 && {LIST}.activeElement?.id === 'chat-filter' && {LIST}.querySelector('.title .find').getAttribute('aria-expanded') === 'true' && localStorage.getItem('anotherim.chatlist.searchBar') === '1'"),
    ]),
    ('list search by ctrl f', 1100, 720, [
        OPEN_PAVEL,
        "",
        f"(() => {{ const b = {CHAT}.querySelector('header .tools .tool'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, composed: true, cancelable: true }})); }})()",
        "",
        ('Ctrl+F from the chat\'s header searches the chat, the list\'s row left away', f"!!{CHAT}.querySelector('aim-chat-search-bar') && {LIST}.querySelector('.search-row').getBoundingClientRect().height === 0"),
        f"{CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('button[title=\"Close search\"]').click()",
        "",
        "(() => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; e?.blur(); })(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))",
        "",
        ('Ctrl+F away from the chat brings the row out, caret in the field, for this search only', f"!{CHAT}.querySelector('aim-chat-search-bar') && {LIST}.querySelector('.search-row').getBoundingClientRect().height > 0 && {LIST}.activeElement?.id === 'chat-filter' && localStorage.getItem('anotherim.chatlist.searchBar') === null"),
    ]),
    # The chat list's sideways swipes by touch (the user, 2026-11-21:
    # "swipe from left to right always switches page clockwise (all ->
    # unread -> group). When swipe to the left on some contact, among
    # 'close' there should be 'mute' and 'pin'. This phantom swipe which
    # sometimes switches pages for now - completely remove."): a swipe to
    # the left on a row, from anywhere on it, slides it over Close, Mute
    # and Pin (Pin at the corner) and it stays so, the tab untouched; the
    # same swipe between the rows is nothing; a swipe to the right is the
    # next tab ("chat list swipe tab"); a tap on Close closes the chat
    # ("chat list swipe close").
    *[(f'chat list swipe reveal{suffix}', 380, 760, [
        LIST_DRAG,
        ('the tags\' tabs are out, All in front', f"{LIST_TAB} === 'all'"),
        "window.__listDrag('li[data-jid=\"pavel@another.im\"] button.row', 200, 20)",
        "",
        ('a swipe to the left from the middle of a row reveals its buttons and they stay; the tab and the chat stay', f"(() => {{ const li = {LIST}.querySelector('li[data-jid=\"pavel@another.im\"]'); return li.classList.contains('revealed') && {LIST}.querySelectorAll('li.revealed').length === 1 && {LIST_TAB} === 'all'; }})()"),
        ('Close, Mute and Pin from the row outward, Pin at the corner, each its glyph and word, the row drawn off them', f"(() => {{ const li = {LIST}.querySelector('li[data-jid=\"pavel@another.im\"]'); const bs = [...li.querySelectorAll('.row-actions button.row-action')]; const b = li.querySelector('button.row'); if (bs.length !== 3) return false; const r = bs.map((x) => x.getBoundingClientRect()), br = b.getBoundingClientRect(), lr = li.getBoundingClientRect(); return bs.map((x) => x.textContent.trim()).join('|') === 'Close|Mute|Pin' && bs.map((x) => x.getAttribute('aria-label')).join('|') === 'Close chat|Mute…|Pin chat' && ['close', 'notificationsOff', 'pushPin'].every((n, i) => !!bs[i].querySelector('svg[data-icon=' + n + ']')) && Math.abs(r[2].right - lr.right) <= 1 && Math.abs(br.right - r[0].left) <= 2 && Math.abs(r[0].right - r[1].left) <= 1 && Math.abs(r[1].right - r[2].left) <= 1 && r.every((x) => x.width >= 70 && x.height >= br.height - 1) && {LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1; }})()"),
        ('three colours, none the row\'s, each word legible on its own and inside its button', f"(() => {{ const li = {LIST}.querySelector('li.revealed'); const bs = [...li.querySelectorAll('button.row-action')]; const bg = bs.map((x) => getComputedStyle(x).backgroundColor); const row = getComputedStyle(li.querySelector('button.row')).backgroundColor; return new Set(bg).size === 3 && !bg.includes(row) && bs.every((x) => getComputedStyle(x).color !== getComputedStyle(x).backgroundColor && x.scrollWidth <= x.clientWidth + 1 && x.scrollHeight <= x.clientHeight + 1); }})()"),
    ], '', None, theme) for theme, suffix in (('night', ' phone'), ('day', ' phone day'))],
    *[(f'chat list swipe tab{suffix}', 380, 760, [
        LIST_DRAG,
        ('All in front', f"{LIST_TAB} === 'all'"),
        "window.__listDrag('.scroll', 300, 60)",
        "",
        ('a swipe to the left between the rows is nothing: no tab, nothing revealed', f"{LIST_TAB} === 'all' && !{LIST}.querySelector('li.revealed, li.swiping')"),
        "window.__listDrag('li[data-jid=\"pavel@another.im\"] button.row', 60, 300)",
        "",
        ('a swipe to the right on a row is the next tab, Unread, the row untouched, nothing revealed', f"{LIST_TAB} === 'unread' && !{LIST}.querySelector('li.revealed, li.swiping')"),
        "window.__listDrag('.scroll', 60, 300)",
        "",
        ('again, between the rows too: Group chats', f"{LIST_TAB} === 'groupchats'"),
        ('the slide is over: the list in its place, whole, nothing left of the animation', f"(() => {{ const s = {LIST}.querySelector('.scroll'); const r = s.getBoundingClientRect(), h = {LIST}.host.getBoundingClientRect(); return s.getAnimations().length === 0 && getComputedStyle(s).transform === 'none' && getComputedStyle(s).opacity === '1' && Math.abs(r.left - h.left) <= 1 && !{LIST}.host.hasAttribute('data-tab-slide'); }})()"),
    ], '', None, theme) for theme, suffix in (('night', ' phone'), ('day', ' phone day'))],
    # Mid drag (the user, 2026-11-21: "when you swipe groups in Telegram it
    # is animation like you really swiping it on screen"): the list follows
    # the finger and the next tab's page, Unread, is beside it, coming in
    # from the left; the shot is taken with the finger still down.
    *[(f'chat list swipe tab mid{suffix}', 380, 760, [
        LIST_HOLD,
        ('All in front', f"{LIST_TAB} === 'all'"),
        "window.__listHold('li[data-jid=\"pavel@another.im\"] button.row', 40, 210)",
        "",
        ('the next tab\'s page, Unread, is drawn beside the list, its rows there, only to be seen', f"(() => {{ const p = {LIST}.querySelector('.peek'); return !!p && p.dataset.tab === 'unread' && p.hasAttribute('inert') && p.querySelectorAll('li').length > 0; }})()"),
        ('the list has moved right with the finger (counted from the claim), the page abuts it on the left, both inside the list', f"(() => {{ const s = {LIST}.querySelector('.scroll'), p = {LIST}.querySelector('.peek'); const r = s.getBoundingClientRect(), q = p.getBoundingClientRect(), h = {LIST}.host.getBoundingClientRect(); return r.left - h.left > 100 && r.left - h.left < 170 && Math.abs(q.right - r.left) <= 1 && Math.abs(q.top - r.top) <= 1 && {LIST}.host.hasAttribute('data-tab-slide') && getComputedStyle({LIST}.host).overflowX === 'clip'; }})()"),
        ('the tab in front is still All while the finger is down', f"{LIST_TAB} === 'all'"),
    ], '', None, theme) for theme, suffix in (('night', ' phone'), ('day', ' phone day'))],
    ('chat list swipe close', 380, 760, [
        LIST_DRAG,
        "window.__listDrag('li[data-jid=\"pavel@another.im\"] button.row', 340, 40)",
        "",
        ('a long swipe only reveals: the chat is still on the list', f"!!{LIST}.querySelector('li.revealed[data-jid=\"pavel@another.im\"]')"),
        f"(() => {{ const b = {LIST}.querySelector('ul.chats li:not([data-jid=\"pavel@another.im\"]) button.row'); for (const t of ['pointerdown', 'pointerup']) b.dispatchEvent(new PointerEvent(t, {{ pointerType: 'touch', pointerId: 8, isPrimary: true, clientX: 190, clientY: 0, bubbles: true, composed: true }})); }})()",
        "",
        ('a press elsewhere puts it away', f"!{LIST}.querySelector('li.revealed') && !!{LIST}.querySelector('li[data-jid=\"pavel@another.im\"]')"),
        "window.__listDrag('li[data-jid=\"pavel@another.im\"] button.row', 340, 100)",
        "",
        f"{LIST}.querySelector('li.revealed button.row-close').click()",
        "",
        ('a tap on Close closes the chat', f"!{LIST}.querySelector('li[data-jid=\"pavel@another.im\"]')"),
    ]),
    # Pinned chats put in another order by Ctrl+drag on a desktop (the user,
    # 2026-11-08: "re-arrange pinned chats - at least on desktop - using
    # ctrl+drag/drop"): a line between the pinned rows says where the row
    # lands, the drop moves it (chatlist move) and the rows come back in
    # their new order; Esc calls it off, and without Ctrl nothing moves.
    ('pinned chats reorder', 1100, 720, [
        "for (const jid of ['pavel@another.im', 'mira@example.org', 'nadia@example.org']) anotherim.store.backend.request('chatlist', 'pin', { acc: 'ann@another.im', jid })",
        ('three pinned rows, in pin order', f"[...{LIST}.querySelectorAll('ul.chats > li[data-place]')].map((li) => li.dataset.jid).join(' ') === 'pavel@another.im mira@example.org nadia@example.org'"),
        "window.__pinDrag = (jid, to, end, ctrl = true) => { const L = document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-list').shadowRoot; const b = L.querySelector(`li[data-jid=\"${jid}\"] button.row`); const r = b.getBoundingClientRect(); const t = L.querySelector(`li[data-jid=\"${to}\"]`).getBoundingClientRect(); const x = r.left + 40, y0 = r.top + r.height / 2, y1 = t.top + 4; const p = (type, y) => b.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', pointerId: 3, isPrimary: true, button: 0, buttons: 1, ctrlKey: ctrl, clientX: x, clientY: y, bubbles: true, composed: true })); p('pointerdown', y0); for (let i = 1; i <= 6; i++) p('pointermove', y0 + (y1 - y0) * i / 6); if (end) { p('pointerup', y1); b.click(); } }",
        "window.__pinDrag('nadia@example.org', 'pavel@another.im', false)",
        ('dragging, the row dims and an accent line stands above the first pinned row', f"(() => {{ const li = {LIST}.querySelector('li.pin-drop-before'); if (!li || li.dataset.jid !== 'pavel@another.im') return false; const c = getComputedStyle(li, '::before'); return c.height === '2px' && c.backgroundColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle({LIST}.querySelector('li.pin-dragging')).opacity < 1; }})()"),
        "window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
        ('Esc calls it off: no line, the order as it was', f"!{LIST}.querySelector('.pin-drop-before, .pin-drop-after, .pin-dragging') && [...{LIST}.querySelectorAll('ul.chats > li[data-place]')].map((li) => li.dataset.jid).join(' ') === 'pavel@another.im mira@example.org nadia@example.org'"),
        f"{LIST}.querySelector('li[data-jid=\"nadia@example.org\"] button.row').dispatchEvent(new PointerEvent('pointerup', {{ pointerType: 'mouse', pointerId: 3, isPrimary: true, bubbles: true, composed: true }}))",
        "window.__pinDrag('nadia@example.org', 'pavel@another.im', true, false)",
        ('without Ctrl nothing moves', f"!{LIST}.querySelector('.pin-drop-before, .pin-dragging') && [...{LIST}.querySelectorAll('ul.chats > li[data-place]')].map((li) => li.dataset.jid).join(' ') === 'pavel@another.im mira@example.org nadia@example.org'"),
        "window.__pinDrag('nadia@example.org', 'pavel@another.im', true)",
        ('the drop moves it to the top, the rows renumbered, no line left', f"!{LIST}.querySelector('.pin-drop-before, .pin-drop-after, .pin-dragging') && [...{LIST}.querySelectorAll('ul.chats > li[data-place]')].map((li) => li.dataset.jid + ':' + li.dataset.place).join(' ') === 'nadia@example.org:1 pavel@another.im:2 mira@example.org:3'"),
    ]),
    # The link warning with a long URL (the user's screenshot, 2026-10-05):
    # the text wraps, and the ✕ and the buttons stay inside the dialog.
    ('link dialog', 1100, 720, [
        "anotherim.store.ui.confirm({ title: 'Open link?', text: 'This opens https://cdn.dribbble.com/userupload/29838530/file/original-df8279d80388a9d45e87804008920158.png on cdn.dribbble.com in your browser.', confirm: 'Open' })",
        ('everything in the dialog is inside its box', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); const r = d.getBoundingClientRect(); return [...d.querySelectorAll('h2, p, button')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }}); }})()"),
        ('the dialog is no wider than its 380px', f"{OVERLAYS}.querySelector('.dialog').getBoundingClientRect().width <= 381"),
    ]),
    ('dialog', 1100, 720, [
        "anotherim.store.ui.prompt({ title: 'Rename', label: 'Name', value: 'Pavel' })",
        ('the prompt has its field, filled', f"{OVERLAYS}.querySelector('.dialog input').value === 'Pavel'"),
        ('and its field has the focus', f"{OVERLAYS}.activeElement === {OVERLAYS}.querySelector('.dialog input')"),
    ]),
    # A destructive confirm (the account's Remove) always has a way out that
    # does nothing: Cancel, which has the focus, the ✕ in its head, and Esc;
    # the Android back gesture closes a sheet before it leaves the page.
    ('confirm', 1100, 720, [
        "window.__smokeAnswer = 'pending'; anotherim.store.ui.confirm({ title: 'Remove account', text: 'Remove it?', confirm: 'Remove', danger: true }).then((ok) => { window.__smokeAnswer = ok; })",
        ('the destructive confirm has Cancel and a close button', f"!!{OVERLAYS}.querySelector('.dialog .cancel') && !!{OVERLAYS}.querySelector('.dialog .head .x')"),
        ('and Cancel, not Remove, has the focus', f"{OVERLAYS}.activeElement === {OVERLAYS}.querySelector('.dialog .cancel')"),
        f"{OVERLAYS}.querySelector('.dialog .cancel').dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Escape', bubbles: true, composed: true }}))",
        ('Esc answered no and closed it', f"window.__smokeAnswer === false && !{OVERLAYS}.querySelector('.dialog')"),
        "anotherim.store.ui.open('preferences')",
        ('a sheet is open', f"!!{OVERLAYS}.querySelector('.sheet-slot[data-kind=preferences]')"),
        "window.__smokeBack = window.__anotherBack()",
        ('the back gesture closed it and said so', f"window.__smokeBack === true && !{OVERLAYS}.querySelector('.sheet-slot')"),
    ]),
    # The keyboard stays up after a send (composer.ts `#keepCaret`; the user,
    # on Android: "keyboard is closed when message sent"): the caret is in the
    # very same <textarea> after Ctrl+Enter and after Send, and a press on Send is
    # cancelled, so the engine never moves the focus to the button. The
    # textarea is kept on `window` to compare the node, not just the selector.
    ('composer send', 1100, 720, [
        OPEN_PAVEL,
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'smoke'; a.dispatchEvent(new Event('input')); window.__smokeArea = a; }})()",
        ('the caret is in the field, with words in it', f"{DEEP_ACTIVE} === window.__smokeArea && window.__smokeArea.value === 'smoke'"),
        # On a desktop a plain Enter sends (Enter by platform, the user,
        # 2026-11-01: "in desktop enter sends message and shift+enter
        # newline"); Ctrl+Enter sends too.
        "window.__smokeEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }); window.__smokeArea.dispatchEvent(window.__smokeEnter)",
        ('a plain Enter sent it: the field is empty and our row is in the feed', f"window.__smokeEnter.defaultPrevented && window.__smokeArea.value === '' && {ROWS}.some((r) => r.message && r.message.is_outgoing && r.message.content.body === 'smoke')"),
        ('and the caret is still in the same field', f"{DEEP_ACTIVE} === window.__smokeArea && {COMPOSER}.querySelector('textarea') === window.__smokeArea"),
        "(() => { const a = window.__smokeArea; a.value = 'by ctrl'; a.dispatchEvent(new Event('input')); })()",
        "window.__smokeArea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))",
        ('Ctrl+Enter sent it too', f"window.__smokeArea.value === '' && {ROWS}.some((r) => r.message && r.message.is_outgoing && r.message.content.body === 'by ctrl')"),
        "(() => { const a = window.__smokeArea; a.value = 'by the button'; a.dispatchEvent(new Event('input')); })()",
        # Released at once: a press held 500 ms is the Send menu's (send menu).
        ('a press on Send is cancelled, so the focus never moves to the button', f"(() => {{ const b = {COMPOSER}.querySelector('.send'); const kept = b.dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, cancelable: true, pointerType: 'touch', isPrimary: true }})); b.dispatchEvent(new PointerEvent('pointerup', {{ bubbles: true, composed: true, pointerType: 'touch', isPrimary: true }})); return !kept; }})()"),
        f"{COMPOSER}.querySelector('.send').click()",
        ('Send sent it and the caret stayed in the same field', f"window.__smokeArea.value === '' && {ROWS}.some((r) => r.message && r.message.is_outgoing && r.message.content.body === 'by the button') && {DEEP_ACTIVE} === window.__smokeArea && {COMPOSER}.querySelector('textarea') === window.__smokeArea"),
    ]),
    # A long message in a room's composer (composer.ts `composerCap`; the
    # user's phone, 2026-11-17: the words grew over the feed): the field
    # grows to eight lines or 40 % of the visible page, whichever is less,
    # then scrolls within itself with the caret's line in view; the field
    # stays inside the composer and the feed ends where the composer starts.
    # The keyboard is the page's lost height (MainActivity pads the WebView
    # by the IME inset): 720 less a 320px keyboard. A reply banner over the
    # field, right to left, and the interface scale at 150 % as well.
    *[(f'composer grow{suffix}', w, h, [
        OPEN_ROOM,
        *(["document.documentElement.dir = 'rtl'"] if 'rtl' in suffix else []),
        *([f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'ArrowUp', ctrlKey: true, bubbles: true, composed: true, cancelable: true }})); }})()",
           ('a reply banner is over the field', f"!!{COMPOSER}.querySelector('.banner strong')")] if 'reply' in suffix else []),
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = Array.from({{ length: 30 }}, (_, i) => 'строка ' + (i + 1) + ' of a long message typed into the room').join('\\n'); a.setSelectionRange(a.value.length, a.value.length); a.dispatchEvent(new Event('input')); }})()",
        ('the field stopped at the cap: eight lines or 40 % of the page, and scrolls within itself', f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); const p = a.parentElement; const cs = getComputedStyle(a); const lh = parseFloat(cs.lineHeight); const chrome = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + a.offsetHeight - a.clientHeight; const drawn = p.getBoundingClientRect().height; const vis = (window.visualViewport?.height || innerHeight); return a.classList.contains('scrolls') && cs.overflowY === 'auto' && a.scrollHeight > a.clientHeight + 20 && p.offsetHeight <= 8 * lh + chrome + 1 && drawn <= vis * 0.4 + 1 && p.offsetHeight >= lh + chrome; }})()"),
        ('the words\' place is the strip\'s height, inside the composer', f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); const p = a.parentElement; const strip = p.parentElement; const c = {CHAT}.querySelector('aim-composer').getBoundingClientRect(); const r = a.getBoundingClientRect(); return p.offsetHeight === strip.offsetHeight && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5; }})()"),
        ('the feed ends where the composer starts: nothing drawn over it', f"(() => {{ const f = {CHAT}.querySelector('.scroll').getBoundingClientRect(); const c = {CHAT}.querySelector('aim-composer').getBoundingClientRect(); const banner = {COMPOSER}.querySelector('.banner'); return f.bottom <= c.top + 0.5 && c.bottom <= innerHeight + 0.5 && (!banner || banner.getBoundingClientRect().bottom <= {COMPOSER}.querySelector('textarea').getBoundingClientRect().top + 0.5); }})()"),
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.setSelectionRange(a.value.length, a.value.length); document.execCommand('insertText', false, '!'); }})()",
        ('a key typed at the end lands there', f"{COMPOSER}.querySelector('textarea').value.endsWith('!')"),
        ('the caret\'s line, the last, is in view', f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); return a.scrollTop > 0 && a.scrollTop + a.clientHeight >= a.scrollHeight - 1; }})()"),
    ], '', scale) for suffix, w, h, scale in (
        (' phone', 360, 720, None),
        (' phone keyboard', 360, 400, None),
        (' phone keyboard reply', 360, 400, None),
        (' phone rtl', 360, 720, None),
        (' phone scale', 360, 720, '150'),
        ('', 1100, 720, None),
    )],
    # A right-click in a browser tab (views/empty-space.ts): the browser's
    # menu is left alone on the feed's background, the header and the
    # composer's field, and only a message's own menu cancels it and opens.
    # The desktop shell's rule (nothing outside a field) is the ui test's;
    # this page is the browser build.
    ('right-click in a tab', 1100, 720, [
        OPEN_PAVEL,
        "window.__rc = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, button: 2, clientX: 700, clientY: 300 }))",
        ('the feed\'s background and the header keep the browser\'s menu', f"window.__rc({CHAT}.querySelector('.scroll')) && window.__rc({CHAT}.querySelector('header'))"),
        ('so does the composer\'s field', f"window.__rc({COMPOSER}.querySelector('textarea'))"),
        ('a message\'s bubble opens its own menu instead', f"!window.__rc({ROWS}.filter((r) => r.message && !r.message.retracted).at(-1).shadowRoot.querySelector('.bubble'))"),
        ('which is on screen', f"!!{OVERLAYS}.querySelector('.menu')"),
    ]),
    # Ctrl+Up in the field replies to the newest message, again to the one
    # before it (Telegram's keys; the user, 2026-10-25); the target is lit
    # up and in view, the banner over the field names it. The shot is taken
    # after the second press.
    ('ctrl up reply', 1100, 720, [
        OPEN_PAVEL,
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); window.__smokeArea = a; window.__smokeReplyable = anotherim.store.state.messages.filter((m) => !m.retracted && !['call', 'unreadable', 'omemo_session'].includes(m.content?.type)).map((m) => m.id); }})()",
        "window.__smokeArea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))",
        ('the first Ctrl+Up replies to the newest message', "anotherim.store.feature('drafts').get(anotherim.store.state.activeAccount, 'pavel@another.im').reply?.key === window.__smokeReplyable.at(-1)"),
        "window.__smokeArea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))",
        ('the second moves the reply one message older', "anotherim.store.feature('drafts').get(anotherim.store.state.activeAccount, 'pavel@another.im').reply?.key === window.__smokeReplyable.at(-2)"),
        ('the banner over the field says whom it answers', f"{COMPOSER}.querySelector('.banner strong')?.textContent.startsWith('Reply to')"),
        ('the target row is lit up and inside the feed', f"(() => {{ const r = {ROWS}.find((x) => x.message?.id === window.__smokeReplyable.at(-2)); const b = r.getBoundingClientRect(); const f = {CHAT}.querySelector('.scroll').getBoundingClientRect(); return r.hasAttribute('highlighted') && b.bottom > f.top && b.top < f.bottom; }})()"),
        ('and the caret is still in the field', f"{DEEP_ACTIVE} === window.__smokeArea"),
    ]),
    # Sweeping rows to select them (drag-select.ts): the left button pressed
    # on a bubble and dragged two rows on picks the three, as WebKit lays the
    # rows out; Esc lets go; and held in the band along the feed's top, the
    # feed scrolls up on its own and the run follows.
    ('drag select', 1100, 720, [
        # The chat at its full width: the members pane down (room_members).
        "anotherim.store.settings.set('room_members', '0')",
        OPEN_ROOM,
        # Whatever a first start put up over the page (a sheet) goes first.
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        f"window.__pe = (t, el, y) => el.dispatchEvent(new PointerEvent(t, {{ pointerType: 'mouse', pointerId: 1, button: 0, clientX: 400, clientY: y, bubbles: true, composed: true, cancelable: true }})); "
        f"window.__seen = () => {ROWS}.filter((r) => r.message && r.message.content?.type !== 'call' && r.getBoundingClientRect().top > 120 && r.getBoundingClientRect().bottom < innerHeight - 160)",
        f"(() => {{ const rs = window.__seen(); const a = rs.at(-3), b = rs.at(-1); const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); "
        f"window.__pe('pointerdown', a.shadowRoot.querySelector('.bubble'), ra.top + ra.height / 2); window.__pe('pointermove', window, rb.top + rb.height / 2); "
        f"window.__sweeping = {SHELL}.querySelector('aim-chat-view').hasAttribute('sweeping'); window.__pe('pointerup', window, rb.top + rb.height / 2); "
        f"window.__want = {ROWS}.filter((r) => r.message && r.message.timestamp >= a.message.timestamp && r.message.timestamp <= b.message.timestamp).length; }})()",
        ('a drag across three rows picks those three', "window.__sweeping === true && window.__want >= 3 && anotherim.store.feature('selection').count === window.__want"),
        ('the header is the selection bar', f"/selected/.test({CHAT}.querySelector('header .count')?.textContent ?? '')"),
        # Esc closes what floats first (dismissTopLayer), the selection after.
        "anotherim.store.ui.open('preferences')",
        "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }))",
        ('Esc closed the sheet over the chat and kept the selection', f"!{OVERLAYS}.querySelector('.sheet-slot') && anotherim.store.feature('selection').count === window.__want"),
        "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }))",
        ('the next Esc cleared it', "anotherim.store.feature('selection').count === 0"),
        f"(() => {{ const e = {CHAT}.querySelector('.scroll'); window.__top0 = e.scrollTop; const a = window.__seen().at(-1); "
        f"window.__pe('pointerdown', a.shadowRoot.querySelector('.bubble'), a.getBoundingClientRect().top + 10); window.__pe('pointermove', window, e.getBoundingClientRect().top + 2); }})()",
        ('held at the top edge, the feed scrolls up and the run grows', f"{CHAT}.querySelector('.scroll').scrollTop < window.__top0 && anotherim.store.feature('selection').count > 3"),
        "window.__pe('pointerup', window, 10); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }))",
    ]),
    # Ctrl+C and Ctrl+F on messages picked, by a drag and by the menu's
    # Select (#75, #76): a drag beside the bubbles leaves the caret in the
    # input bar (empty-space.ts keeps it), the menu leaves it nowhere; the
    # copy went to the empty field and the search under the selection's bar.
    ('selection keys drag', 1100, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "",
        "window.__key = (k) => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; (e ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: 'Key' + k.toUpperCase(), ctrlKey: true, bubbles: true, composed: true, cancelable: true })); }; window.__copied = []; anotherim.store.ui.copy = async (t) => void window.__copied.push(t)",
        f"window.__pe = (t, el, x, y) => el.dispatchEvent(new PointerEvent(t, {{ pointerType: 'mouse', pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true, composed: true, cancelable: true }})); "
        f"window.__drag = () => {{ const rs = {ROWS}.filter((r) => r.message && !r.message.retracted && r.message.content?.type !== 'call' && r.getBoundingClientRect().top > 120 && r.getBoundingClientRect().bottom < innerHeight - 160); const a = rs.at(-2), b = rs.at(-1); const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); "
        f"{COMPOSER}.querySelector('textarea').focus(); window.__pe('pointerdown', a, ra.left + 4, ra.top + ra.height / 2); window.__pe('pointermove', window, ra.left + 4, rb.top + rb.height / 2); window.__pe('pointerup', window, ra.left + 4, rb.top + rb.height / 2); }}",
        "window.__drag()",
        "",
        ('a drag beside the bubbles picks two rows, the caret left in the input bar', f"anotherim.store.feature('selection').count === 2 && {DEEP_ACTIVE} === {COMPOSER}.querySelector('textarea') && /2 selected/.test({CHAT}.querySelector('header .count')?.textContent ?? '')"),
        "window.__key('c')",
        "",
        ('Ctrl+C copies the two as the header\'s Copy does and leaves selection mode', "window.__copied.length === 1 && window.__copied[0].split('\\n\\n').length === 2 && /^\\S+, \\[\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d\\]\\n/.test(window.__copied[0]) && anotherim.store.feature('selection').count === 0"),
        "window.__drag()",
        "",
        "window.__key('f')",
        "",
        ('Ctrl+F searches the chat, its bar in the header over the selection, the list\'s row left away', f"(() => {{ const b = {CHAT}.querySelector('header aim-chat-search-bar'); const r = b?.getBoundingClientRect(); return !!r && r.height > 0 && r.width > 0 && !{CHAT}.querySelector('header .count') && {LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && anotherim.store.feature('selection').count === 2; }})()"),
        f"{CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('button[title=\"Close search\"]').click()",
        "",
        ('closing the search brings the selection\'s bar back', f"/2 selected/.test({CHAT}.querySelector('header .count')?.textContent ?? '')"),
        "anotherim.store.feature('selection').clear()",
    ]),
    ('selection keys menu', 1100, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "",
        "window.__key = (k) => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; (e ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: 'Key' + k.toUpperCase(), ctrlKey: true, bubbles: true, composed: true, cancelable: true })); }; window.__copied = []; anotherim.store.ui.copy = async (t) => void window.__copied.push(t)",
        MENU_ON_LAST,
        "",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Select').click()",
        "",
        ('the menu\'s Select picks the message', f"anotherim.store.feature('selection').count === 1 && /1 selected/.test({CHAT}.querySelector('header .count')?.textContent ?? '')"),
        "window.__key('c')",
        "",
        ('Ctrl+C copies it and leaves selection mode', "window.__copied.length === 1 && /^\\S+, \\[\\d{4}-/.test(window.__copied[0]) && !window.__copied[0].includes('\\n\\n') && anotherim.store.feature('selection').count === 0"),
        MENU_ON_LAST,
        "",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Select').click()",
        "",
        "window.__key('f')",
        "",
        ('Ctrl+F searches the chat as after a drag, not the chat list', f"(() => {{ const b = {CHAT}.querySelector('header aim-chat-search-bar'); const r = b?.getBoundingClientRect(); return !!r && r.height > 0 && !{CHAT}.querySelector('header .count') && {LIST}.querySelector('.search-row').getBoundingClientRect().height === 0 && anotherim.store.feature('selection').count === 1; }})()"),
        f"{CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('button[title=\"Close search\"]').click()",
        "",
        ('closing the search brings the selection\'s bar back', f"/1 selected/.test({CHAT}.querySelector('header .count')?.textContent ?? '')"),
        "anotherim.store.feature('selection').clear()",
    ]),
    ('room paging', 1100, 720, [
        OPEN_ROOM,
        ('a room opens at its newest message', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); return e.scrollHeight - e.scrollTop - e.clientHeight < 40; }})()"),
        f"{CHAT}.querySelector('.scroll').scrollTop = 0",
        ('scrolling to the top pages older rows in', f"{ROWS}.length > 50"),
        ('and the row read before stays in view', f"{CHAT}.querySelector('.scroll').scrollTop > 0"),
        ('the way back to the latest is offered', f"!!{CHAT}.querySelector('.latest')"),
    ]),
    # A long read back (state/history.ts `trim`, the iPhone's tab kills of
    # 2026-11-17): 300 older rows under the 1:1, paged through from the newest
    # to the first by scrolling up, keep the window bounded -- the newest rows
    # let go, the tail no longer held -- and the arrow brings the newest back.
    ('chat long read', 1100, 720, [
        "anotherim.backend.notify('mock', 'backlog', { jid: 'pavel@another.im', count: 300 })",
        "anotherim.store.openChat('pavel@another.im')",
        ('the chat opens at its newest message', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); return e.scrollHeight - e.scrollTop - e.clientHeight < 40 && {ROWS}.length > 10; }})()"),
        f"window.__longMax = 0; window.__longUp = setInterval(() => {{ const e = {CHAT}.querySelector('.scroll'); if (e) e.scrollTop = 0; window.__longMax = Math.max(window.__longMax, {ROWS}.length); }}, 120)",
        ('scrolling up pages back past two hundred rows', f"{ROWS}.some((r) => /^Backlog [0-9]{{1,2}} of 300\\./.test(r.message?.content?.body ?? ''))"),
        ('and reaches the first', f"{ROWS}.some((r) => r.message?.content?.body === 'Backlog 1 of 300.')"),
        "clearInterval(window.__longUp)",
        ('the window stayed bounded: never past its bound and a page, the newest let go', f"window.__longMax <= 250 && anotherim.store.history.state.messages.length <= 250 && !anotherim.store.history.state.atTail"),
        ('the row read stays in view, the way back to the latest offered', f"!!{CHAT}.querySelector('.latest') && {ROWS}.some((r) => {{ const b = r.getBoundingClientRect(); const v = {CHAT}.querySelector('.scroll').getBoundingClientRect(); return b.bottom > v.top && b.top < v.bottom; }})"),
        f"{CHAT}.querySelector('.latest').click()",
        ('the arrow brings the newest row back, held at the tail', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); const h = anotherim.store.history.state; return h.atTail && e.scrollHeight - e.scrollTop - e.clientHeight < 40; }})()"),
    ]),
    # A chat opened with more unread than the screen holds opens with the
    # first of them under the "New messages" divider at the top of the feed
    # (r14, the user 2026-11-18: "it does not open at the first unread
    # message -- roughly 10 unread messages are skipped"): more of them than
    # the newest page holds, libtacky's read point a round trip late. The
    # opening reads only what it shows -- no `chats view` past the
    # viewport's last row, where the feed held to the bottom while the read
    # point was out read them all -- and a row above the divider that grows
    # once it is placed (a picture decoding) does not move it off the top.
    *[(f'chat opens at first unread{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'backlog', { jid: 'pavel@another.im', count: 120 })",
        "window.__views = []; { const n = anotherim.backend.notify.bind(anotherim.backend); anotherim.backend.notify = (m, f, a) => { if (m === 'chats' && f === 'view') window.__views.push(a?.id ? String(a.id) : '@' + Number(a?.timestamp ?? 0)); return n(m, f, a); }; }",
        "{ const c = anotherim.store.state.chats.find((c) => c.jid === 'pavel@another.im'); anotherim.backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: 'ann@another.im', item: { ...c, unread: 80 } } }); }",
        # libtacky's read point, as its `message own_read` answers it: just
        # before the fortieth newest message from Pavel, a round trip late.
        "{ const r = anotherim.backend.request.bind(anotherim.backend); anotherim.backend.request = (m, f, a) => { if (m === 'message' && f === 'own_read' && a?.chat === 'pavel@another.im') return r('message', 'history', { acc: 'ann@another.im', chat: 'pavel@another.im', limit: 400 }).then((rows) => { const theirs = rows.filter((x) => !x.is_outgoing && x.content?.type === 'text').sort((x, y) => x.timestamp - y.timestamp); window.__firstUnread = theirs.at(-80).timestamp; return new Promise((ok) => setTimeout(() => ok({ timestamp: theirs.at(-81).timestamp, unread: 80 }), 400)); }); return r(m, f, a); }; }",
        ('pavel has eighty unread', "anotherim.store.state.chats.find((c) => c.jid === 'pavel@another.im').unread === 80"),
        # Pressed in, as a person opening it: the chat is shown, so libtacky
        # hears how far down it is read (state/chat-screen.ts `#touched`).
        "window.dispatchEvent(new PointerEvent('pointerdown'))",
        "anotherim.store.openChat('pavel@another.im')",
        ('the divider is drawn', f"!!{CHAT}.querySelector('.newmark')"),
        ('the divider is at the top of the feed', f"(() => {{ const e = {CHAT}.querySelector('.scroll').getBoundingClientRect(); const d = {CHAT}.querySelector('.newmark').getBoundingClientRect(); window.__dividerAt = d.top - e.top; return d.top >= e.top - 1 && d.top - e.top < 60; }})()"),
        ('the first unread row is right under it', f"(() => {{ const d = {CHAT}.querySelector('.newmark'); const n = d.nextElementSibling; return !!n && n.matches('[data-key]') && Number(n.dataset.ts) === window.__firstUnread; }})()"),
        ('the opening read nothing below the viewport', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); const r = e.getBoundingClientRect(); const shown = [...e.querySelectorAll('[data-ts]')].filter((x) => x.getBoundingClientRect().top < r.bottom).map((x) => Number(x.dataset.ts)); const last = Math.max(...shown); const ts = (k) => {{ const m = anotherim.store.state.messages.find((m) => (m.id || '@' + m.timestamp) === k); return m ? m.timestamp : Infinity; }}; return window.__views.length > 0 && window.__views.every((k) => ts(k) <= last); }})()"),
        f"{{ const d = {CHAT}.querySelector('.newmark'); const up = d.previousElementSibling; up.style.display = 'block'; up.style.paddingTop = '400px'; }}",
        ('a row above it grown by 400px leaves the divider at the top', f"(() => {{ const e = {CHAT}.querySelector('.scroll').getBoundingClientRect(); const d = {CHAT}.querySelector('.newmark').getBoundingClientRect(); return d.top >= e.top - 1 && d.top - e.top < 60; }})()"),
    ], '', None, 'night') for suffix, width in (('', 1100), (' phone', 380))],
    # The feed's following rules (chat-view.ts): a message arriving while the
    # reader is up in the history -- the mock's scripted one, asked for by
    # hand since the page runs quiet -- must not move the feed, only count on
    # the arrow; our own message from here takes it down again. A short
    # window, so that the 1:1's few rows overflow it and there is a history
    # to be up in.
    ('chat unseen badge', 1100, 420, [
        "anotherim.store.openChat('pavel@another.im')",
        f"{CHAT}.querySelector('.scroll').scrollTop = 0",
        ('the arrow is offered with nothing counted', f"(() => {{ const b = {CHAT}.querySelector('.latest'); return !!b && !b.querySelector('.badge'); }})()"),
        "anotherim.backend.notify('mock', 'incoming', {})",
        ('the incoming message left the viewport up in the history', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); return e.scrollHeight - e.scrollTop - e.clientHeight >= 40; }})()"),
        ('and counted itself on the arrow', f"{CHAT}.querySelector('.latest .badge')?.textContent.trim() === '1'"),
        ('the badge sits on the button\'s shoulder, inside the page', f"(() => {{ const b = {CHAT}.querySelector('.latest').getBoundingClientRect(); const d = {CHAT}.querySelector('.latest .badge').getBoundingClientRect(); return d.width > 0 && d.top < b.top + 4 && d.right > b.right - 4 && d.right <= innerWidth; }})()"),
        "anotherim.store.send('on my way')",
        ('our own message takes the feed to the bottom, and the arrow goes', f"(() => {{ const e = {CHAT}.querySelector('.scroll'); return e.scrollHeight - e.scrollTop - e.clientHeight < 40 && !{CHAT}.querySelector('.latest'); }})()"),
    ]),
    # The default theme (theme.css `night`), put in force the way state/theme.ts
    # does it, so the shot shows the theme and the check reads that every
    # bubble's words are drawn in a colour, not left transparent.
    ('chat night', 1100, 720, [
        OPEN_PAVEL,
        "document.documentElement.dataset.theme = 'night'",
        ('the dark default is in force', "document.documentElement.dataset.theme === 'night'"),
        ('our own bubble writes in its own colour', f"(() => {{ const own = {ROWS}.find((r) => r.classList.contains('row--own') || r.shadowRoot.querySelector('.row--own')); const b = own && own.shadowRoot.querySelector('.bubble'); return !!b && getComputedStyle(b).color === 'rgb(255, 255, 255)'; }})()"),
    ]),
    # Day (the user, 2026-10-12): the list in the old day palette, the chat
    # side -- the conversation, its bubbles and composer -- in ocean's.
    ('chat day', 1100, 720, [
        OPEN_PAVEL,
        "document.documentElement.dataset.theme = 'day'",
        ("the list is day's white", f"getComputedStyle({SHELL}.querySelector('aim-chat-list')).getPropertyValue('--background').trim() === '#ffffff'"),
        ("the chat side is ocean's bubbles on Day's ground", f"(() => {{ const cs = getComputedStyle({SHELL}.querySelector('aim-chat-view')); return cs.getPropertyValue('--background').trim() === '#ffffff' && cs.getPropertyValue('--bubble-out').trim() === '#d7e6fb'; }})()"),
        ('our own bubble writes in ocean\'s dark words', f"(() => {{ const own = {ROWS}.find((r) => r.classList.contains('row--own') || r.shadowRoot.querySelector('.row--own')); const b = own && own.shadowRoot.querySelector('.bubble'); return !!b && getComputedStyle(b).color === 'rgb(41, 50, 61)'; }})()"),
    ]),
    # Day's chat side is Ocean's, token for token (the user, 2026-10-12):
    # every colour the chat view resolves, as the Ocean palette of
    # 133080f^ resolved it, "Last seen recently" mixed from the chat side's
    # own green and amber included.
    ('chat day ocean', 1100, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        ("the chat view's colours are Ocean's", f"(() => {{ const cs = getComputedStyle({SHELL}.querySelector('aim-chat-view')); const want = '--background=#ffffff --bubble-out=#d7e6fb --bubble-in=#ffffff --accent=#387ab9 --text-primary=#29323d --text-dim=#5f6d7e --quote=#2c8a66 --selection=#a9cdf2 --wallpaper-fill=#e8eefb --wallpaper-ink=#2c6bed --receipt=#2c6aa6 --surface=#ffffff --field=#f4f7fb --hairline=#d7e0ec --positive=#2fae8f --negative=#c73a36 --warning=#dda01f --presence-recent=color-mix(in srgb, #2fae8f 50%, #dda01f) --menu-hover=#e8f0f9 --background2=#f6f6f6 --accent2=#6aa6dd --accent-deep=#2c6aa6 --text-on-accent=#ffffff --bubble-out-text=#29323d --bubble-out-dim=#56636f'; return want.split(' --').map((p, i) => (i ? '--' : '') + p).every((p) => {{ const at = p.indexOf('='); return cs.getPropertyValue(p.slice(0, at)).trim() === p.slice(at + 1); }}); }})()"),
    ], '', None, 'day'),
    ('chat wallpaper', 1100, 720, [
        OPEN_PAVEL,
        ('the pattern is behind the conversation by default', f"{CHAT}.querySelector('.wallpaper').dataset.kind === 'pattern'"),
        ('drawn in the chat side\'s fill, under the rows', f"(() => {{ const p = {CHAT}.querySelector('.wallpaper'); const cs = getComputedStyle(p); return cs.backgroundColor === getComputedStyle({SHELL}.querySelector('aim-chat-view')).getPropertyValue('--wallpaper-fill').trim().replace(/^#(..)(..)(..)$/, (_, r, g, b) => `rgb(${{parseInt(r, 16)}}, ${{parseInt(g, 16)}}, ${{parseInt(b, 16)}})`) && cs.zIndex === '-1'; }})()"),
        # The drawing is a tile already tinted in the ink (state/wallpaper-tile.ts),
        # a plain repeated background: a mask under the chat column was
        # re-rendered on every repaint in WebKit's non-accelerated path.
        ('and its drawing is a tinted tile, repeated, no mask', f"(() => {{ const p = {CHAT}.querySelector('.wallpaper'); const cs = getComputedStyle(p); const after = getComputedStyle(p, '::after'); return /^url\\(\"?blob:/.test(cs.backgroundImage) && cs.backgroundSize === '600px 600px' && cs.backgroundRepeat === 'repeat' && (after.webkitMaskImage || after.maskImage || 'none') === 'none' && (cs.webkitMaskImage || cs.maskImage || 'none') === 'none'; }})()"),
        f"window.__tile = getComputedStyle({CHAT}.querySelector('.wallpaper')).backgroundImage",
        "document.documentElement.dataset.theme = 'day'",
        ('the other palette draws the tile in its own ink', f"/^url\\(\"?blob:/.test(getComputedStyle({CHAT}.querySelector('.wallpaper')).backgroundImage) && getComputedStyle({CHAT}.querySelector('.wallpaper')).backgroundImage !== window.__tile"),
        "document.documentElement.dataset.theme = 'night'",
        ('and back, the first tile again', f"getComputedStyle({CHAT}.querySelector('.wallpaper')).backgroundImage === window.__tile"),
        "localStorage.setItem('anotherim.wallpaper', 'plain')",
    ]),
    ('chat markup', 1100, 720, [
        OPEN_PAVEL,
        ('the styled message draws its spans', f"!!{MARKUP_ROW}"),
        ('bold lands on the word, counted in code points', f"{MARKUP_ROW}.shadowRoot.querySelector('.s-bold:not(.marker)').textContent === 'bold'"),
        ('monospace too', f"{MARKUP_ROW}.shadowRoot.querySelector('.s-mono:not(.marker)').textContent === 'code'"),
        ('a forward says where from', f"{ROWS}.some((r) => (r.shadowRoot.querySelector('.forwarded') || {{}}).textContent?.includes('Forwarded from mira@example.org'))"),
        ('a reply carries its quote', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.quote .who')?.textContent === 'You')"),
        ('bubble avatars are drawn', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.gutter aim-avatar'))"),
    ]),
    # A peer's /me with no roster name and no nick (#118): libtacky's author
    # table names them by the bare JID; the bubble reads the local part.
    ('chat me action', 1100, 720, [
        OPEN_PAVEL,
        ('the chat is drawn', f"{ROWS}.length > 0"),
        "anotherim.backend.notify('mock', 'emit', { module: 'author', name: 'Changed', args: { acc: 'ann@another.im', chat: 'pavel@another.im', from: 'pavel@another.im', name: 'pavel@another.im' } })",
        "anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { from_jid: 'pavel@another.im', me: true, content: { type: 'text', body: '/me bites' } } })",
        ('the action names the local part, not the address', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.me-lead')?.textContent === '* pavel')"),
        "anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { from_jid: 'pavel@another.im', reply_to_ts: 1, reply_body: 'earlier words', reply_author_jid: 'pavel@another.im', content: { type: 'text', body: 'and these' } } })",
        ('a reply quoting them names the local part too', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.quote .who')?.textContent === 'pavel')"),
    ]),
    # Our own forward's header goes back to the original (Dino's way), here
    # the row just above it in the same chat: a jump to a row the feed
    # cannot centre. The jump scrolled every box up the tree, the shell's
    # `overflow: hidden` one too, and with anything hanging under the
    # shell's edge (a box below it here, as something did in the user's
    # window) the headers went off the top and an empty strip showed under
    # the composer (chat-view.ts `revealIn`, app-shell.ts `#stayPut`).
    ('forward header goes back', 1100, 720, [
        OPEN_PAVEL,
        "window.__fwdOf = anotherim.store.state.messages.filter((m) => !m.retracted && m.content?.type === 'text').at(-1).timestamp; "
        "anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { is_outgoing: true, server_status: '', forward_author: 'Ann', forward_from: 'ann@another.im', forward_date: Math.floor(window.__fwdOf / 1e6), forward_chat: 'pavel@another.im', forward_timestamp: window.__fwdOf, content: { type: 'text', body: 'Forwarded words' } } })",
        ('our forward heads itself with a way back', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.forwarded.linked')?.textContent.trim() === 'Forwarded from Ann')"),
        f"(() => {{ const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:0;top:100%;width:10px;height:135px;visibility:hidden'; {SHELL}.append(d); }})()",
        f"{ROWS}.find((r) => r.shadowRoot.querySelector('.forwarded.linked')).shadowRoot.querySelector('.forwarded.linked').click()",
        ('a click lights the original up', f"{ROWS}.some((r) => r.message?.timestamp === window.__fwdOf && r.hasAttribute('highlighted'))"),
        ('the feed moved, the window did not: the headers on screen, no strip under the composer', f"(() => {{ const shell = document.querySelector('aim-app-shell'); const c = {CHAT}.querySelector('aim-composer').getBoundingClientRect(); return shell.scrollTop === 0 && document.scrollingElement.scrollTop === 0 && document.body.scrollTop === 0 && {CHAT}.querySelector('header').getBoundingClientRect().top >= 0 && Math.abs(c.bottom - innerHeight) < 2; }})()"),
    ]),
    *[(f'message menu{suffix}', w, 720, [
        OPEN_PAVEL,
        MENU_ON_LAST,
        ('the menu opens with Reply and View XML', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Reply') && t.includes('View XML'); }})()"),
        ('and the reaction bar above it: the quick six, then "+" for any other', f"(() => {{ const b = [...{OVERLAYS}.querySelectorAll('.quick button')]; return b.length === 7 && b.at(-1).classList.contains('more') && b.at(-1).getAttribute('aria-label') === 'Add reaction'; }})()"),
        ('the bar inside the menu, nothing cut', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return [...{OVERLAYS}.querySelectorAll('.quick button')].every((b) => {{ const r = b.getBoundingClientRect(); return r.left >= m.left && r.right <= m.right + 0.5; }}); }})()"),
        ('and stays on screen', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth; }})()"),
    ]) for w, suffix in ((1100, ''), (360, ' phone'))],
    # "Copy link" right after Copy on a message with a link (the user,
    # 2026-11-18): a right-click on the second link copies that one, not
    # the words around it; the menu of a message without one has none.
    *[(f'message menu copy link{suffix}', w, 720, [
        OPEN_PAVEL,
        "anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { is_outgoing: false, content: { type: 'text', body: 'и если ты написал http://ya.ru или https://example.org/a?b=1 то вот' } } })",
        "",
        f"(() => {{ const r = {ROWS}.find((r) => r.message?.content?.body?.includes('http://ya.ru')); const a = r.shadowRoot.querySelectorAll('.body a.link')[1]; const b = a.getBoundingClientRect(); a.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: b.left + 4, clientY: b.top + 4 }})); }})()",
        ('Copy link stands right after Copy', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.indexOf('Copy link') > 0 && t.indexOf('Copy link') === t.indexOf('Copy') + 1; }})()"),
        ('with the link icon', f"!![...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Copy link')?.querySelector('svg')"),
        ('and copies the link pressed, as written', "(() => { const c = []; const keep = anotherim.store.ui.copy; anotherim.store.ui.copy = (t) => { c.push(t); return Promise.resolve(); }; try { anotherim.store.ui.state.menu.items.find((i) => i.label === 'Copy link').run(); } finally { anotherim.store.ui.copy = keep; } return c.join() === 'https://example.org/a?b=1'; })()"),
        "anotherim.store.ui.closeMenu()",
        f"{ROWS}.filter((r) => r.message && !r.message.retracted && r.message.content?.type === 'text' && !/https?:|www\\.|mailto:|xmpp:/.test(r.message.content.body || '')).at(-1).shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 700, clientY: 420}}))",
        ('a message without a link has no Copy link', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Copy') && !t.includes('Copy link'); }})()"),
        f"(() => {{ anotherim.store.ui.closeMenu(); const r = {ROWS}.find((r) => r.message?.content?.body?.includes('http://ya.ru')); r.shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: 700, clientY: 420 }})); }})()",
        ('the menu stays on screen', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth; }})()"),
    ]) for w, suffix in ((1100, ''), (360, ' phone'))],
    # The last five picked from the picker after the quick six (the user,
    # 2026-11-16, r12 RX): still one row, the whole bar in the menu on a
    # desktop, scrolling sideways under a "+" that stays put on a phone.
    *[(f'reaction bar extras{suffix}', w, 720, [
        OPEN_PAVEL,
        "anotherim.store.settings.set('reaction_extras', JSON.stringify(['\\u{1F525}', '\\u{1F389}', '\\u{1F914}', '\\u{1F440}', '\\u{1F680}']))",
        MENU_ON_LAST,
        ('the quick six, the five extras in order, then "+"', f"(() => {{ const b = [...{OVERLAYS}.querySelectorAll('.quick button')]; return b.length === 12 && b.slice(6, 11).map((x) => x.textContent.trim()).join() === ['\\u{{1F525}}', '\\u{{1F389}}', '\\u{{1F914}}', '\\u{{1F440}}', '\\u{{1F680}}'].join() && b.at(-1).classList.contains('more'); }})()"),
        ('one row', f"new Set([...{OVERLAYS}.querySelectorAll('.quick button')].map((b) => Math.round(b.getBoundingClientRect().top))).size === 1"),
        ('the "+" whole inside the menu, no emoji past it', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); const r = {OVERLAYS}.querySelector('.quick button.more').getBoundingClientRect(); const e = {OVERLAYS}.querySelector('.quick-emoji').getBoundingClientRect(); return r.width === 36 && r.left >= m.left && r.right <= m.right + 0.5 && e.right <= r.left; }})()"),
        ('the whole bar shown on a desktop, a sideways scroll on a phone', f"(() => {{ const q = {OVERLAYS}.querySelector('.quick-emoji'); return innerWidth > 500 ? q.scrollWidth <= q.clientWidth + 1 : q.scrollWidth > q.clientWidth; }})()"),
        ('and the menu stays on screen', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; }})()"),
    ], '', None, theme)
      for theme, suffix0 in (('night', ''), ('day', ' day'))
      for w, suffix in ((1100, suffix0), (360, f' phone{suffix0}'))],
    # Any emoji as a reaction (r11 EP, the user, 2026-11-10: "add
    # possibility to add custom reaction (not only pre-defined)"): the "+"
    # after the quick six opens our own picker, a card on a desktop and the
    # whole window on a phone, in the night and the day themes: a search
    # field and the tone, the groups' tabs, a grid of emoji a finger can
    # hit, nothing cut at the edges; a Russian word finds its emoji.
    *[(f'reaction picker{suffix}', w, 720, [
        OPEN_PAVEL,
        MENU_ON_LAST,
        f"{OVERLAYS}.querySelector('.quick button.more').click()",
        ('the picker opens with its emoji', f"!!{sheet('aim-emoji-picker')}.querySelector('.grid button')"),
        ('the menu went', f"!{OVERLAYS}.querySelector('.menu')"),
        ('headed Add reaction', f"{OVERLAYS}.querySelector('.sheet-slot[data-kind=\"reaction-picker\"] aim-sheet').getAttribute('heading') === 'Add reaction'"),
        ('a search field, the tone and nine group tabs, smileys first and picked', f"(() => {{ const r = {sheet('aim-emoji-picker')}; const t = [...r.querySelectorAll('.tabs [role=tab]')]; return !!r.querySelector('.top input[type=search]') && !!r.querySelector('.tone-toggle') && t.length === 9 && t[0].getAttribute('aria-selected') === 'true'; }})()"),
        ('cells a finger can hit, in rows that fill the width', f"(() => {{ const r = {sheet('aim-emoji-picker')}; const c = [...r.querySelectorAll('.grid button')].slice(0, 12).map((b) => b.getBoundingClientRect()); const g = r.querySelector('.grid').getBoundingClientRect(); return c.every((x) => x.width >= 40 && x.height >= 40) && new Set(c.map((x) => Math.round(x.top))).size >= 2 && c.every((x) => x.right <= g.right + 0.5); }})()"),
        ('nothing scrolls sideways but the tabs', f"(() => {{ const r = {sheet('aim-emoji-picker')}; const p = r.querySelector('.panel'); const top = r.querySelector('.top'); return p.scrollWidth <= p.clientWidth + 1 && top.scrollWidth <= top.clientWidth + 1 && r.host.getBoundingClientRect().right <= innerWidth + 0.5; }})()"),
        ('the emoji drawn in colour, not as text glyphs', f"(() => {{ const b = {sheet('aim-emoji-picker')}.querySelector('.grid button'); const c = document.createElement('canvas'); c.width = c.height = 40; const x = c.getContext('2d'); x.font = getComputedStyle(b).fontSize + ' ' + getComputedStyle(b).fontFamily; x.textBaseline = 'top'; x.fillText(b.textContent.trim(), 4, 4); const d = x.getImageData(0, 0, 40, 40).data; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && (Math.abs(d[i] - d[i + 1]) > 30 || Math.abs(d[i + 1] - d[i + 2]) > 30)) return true; return false; }})()"),
    ], '', None, theme)
      for theme, suffix0 in (('night', ''), ('day', ' day'))
      for w, suffix in ((1100, suffix0), (360, f' phone{suffix0}'))],
    # Picking from it reacts as a quick one does, and the search finds by a
    # Russian word once the language is Russian.
    ('reaction picker reacts', 1100, 720, [
        OPEN_PAVEL,
        MENU_ON_LAST,
        f"{OVERLAYS}.querySelector('.quick button.more').click()",
        ('the picker opens with its emoji', f"!!{sheet('aim-emoji-picker')}.querySelector('.grid button')"),
        f"(() => {{ const i = {sheet('aim-emoji-picker')}.querySelector('.top input'); i.value = 'volcano'; i.dispatchEvent(new Event('input')); }})()",
        ('the search finds the volcano first', f"{sheet('aim-emoji-picker')}.querySelector('.grid button')?.dataset.emoji === '\\u{{1F30B}}'"),
        f"{sheet('aim-emoji-picker')}.querySelector('.grid button').click()",
        ('the sheet closed', f"!{OVERLAYS}.querySelector('aim-emoji-picker')"),
        ('the row wears the volcano as ours', f"{ROWS}.some((r) => r.message?.reactions?.['\\u{{1F30B}}']?.mine)"),
        MENU_ON_LAST,
        ('the bar now has the volcano after the quick six', f"(() => {{ const b = [...{OVERLAYS}.querySelectorAll('.quick button')]; return b.length === 8 && b[6].textContent.trim() === '\\u{{1F30B}}' && b[6].classList.contains('mine'); }})()"),
        f"{OVERLAYS}.querySelector('.quick button.more').click()",
        ('opened again it starts on the clock, the volcano in it and marked ours', f"(() => {{ const r = {sheet('aim-emoji-picker')}; const t = r.querySelector('.tabs [role=tab]'); const b = r.querySelector('.grid button'); return t?.getAttribute('aria-selected') === 'true' && b?.dataset.emoji === '\\u{{1F30B}}' && b.classList.contains('mine'); }})()"),
    ]),
    # A retracted row reads "Message retracted"; its menu offers "Edit
    # history" only when something was kept (the fixture's row has nothing:
    # Message.has_history unset), the next screen's row when it was.
    ('retracted row menu', 1100, 720, [
        OPEN_PAVEL,
        ('a retracted row reads Message retracted', f"{ROWS}.some((r) => r.message?.retracted && r.shadowRoot.querySelector('.body.retracted')?.textContent.trim() === 'Message retracted')"),
        f"{ROWS}.find((r) => r.message?.retracted).shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 700, clientY: 300}}))",
        ('and its menu, with nothing kept, has no Edit history', f"{OVERLAYS}.querySelectorAll('.menu button.item').length > 0 && ![...{OVERLAYS}.querySelectorAll('.menu button.item')].some((b) => b.textContent.trim() === 'Edit history')"),
    ]),
    ('edit history', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.api.messageEdit('ann@another.im', 'pavel@another.im', anotherim.store.state.messages.find((x) => x.own_id === 'oid-starting').id, 'Starting on the UI now.')",
        ('the edit lands', "anotherim.store.state.messages.find((x) => x.own_id === 'oid-starting')?.content?.body === 'Starting on the UI now.'"),
        "anotherim.store.api.messageRetract('ann@another.im', 'pavel@another.im', anotherim.store.state.messages.find((x) => x.own_id === 'oid-starting').id)",
        ('the retraction leaves the row, reading Message retracted', f"{ROWS}.some((r) => r.message?.own_id === 'oid-starting' && r.message.retracted && r.shadowRoot.querySelector('.body.retracted')?.textContent.trim() === 'Message retracted')"),
        f"{ROWS}.find((r) => r.message?.own_id === 'oid-starting').shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 700, clientY: 300}}))",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Edit history').click()",
        ('the sheet lists the original, the edit and the retraction', f"{sheet('aim-message-history')}.querySelectorAll('li').length === 3"),
        ('the original first, with what it said', f"{sheet('aim-message-history')}.querySelector('li .text').textContent.startsWith('Starting on it now')"),
        ('the retraction last, as Message retracted', f"{sheet('aim-message-history')}.querySelector('li.retract .text').textContent.trim() === 'Message retracted'"),
    ]),
    # A touch screen selects nothing on a long press but what is typed into
    # (app.css, the user on Android: "when you long tap somewhere, the
    # selection two cursors appears"). Broadway has no mouse and answers
    # `(pointer: coarse)` already, but a desktop with one would not, so the
    # sheet's coarse rules are applied outright here, then switched off for
    # the mouse's own selection and back on.
    ('touch selection', 1100, 720, [
        OPEN_PAVEL,
        ('the touch rules are found and applied as on a phone', COARSE_ON),
        ('a chat list row selects nothing', f"{USER_SELECT}({LIST}.querySelector('li button.row .name')) === 'none'"),
        ('nor a bubble', f"{USER_SELECT}({ROWS}.at(-1).shadowRoot.querySelector('.bubble')) === 'none'"),
        ('the composer still does', f"{USER_SELECT}({COMPOSER}.querySelector('textarea')) === 'text'"),
        f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-2).shadowRoot.querySelector('.bubble').dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 700, clientY: 420 }}))",
        # A long press opens the message's menu at once and picks nothing
        # (the user, 2026-10-30: "not possible to open context menu (because
        # of selects)"); the menu's Select starts selection mode, where a
        # long press is still the menu of the message pressed.
        f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-2).shadowRoot.querySelector('.bubble').dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 700, clientY: 420 }}))",
        ("a long press opens the bubble's menu, with Select but no Select text yet, nothing picked", f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Select') && !t.includes('Select text') && t.includes('Reply') && !anotherim.store.feature('selection').count; }})()"),
        "window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 700, clientY: 420 }))",
        ('and its release leaves the menu open, still nothing picked', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 2 && !anotherim.store.feature('selection').count"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Select').click()",
        ('Select picks the message and closes the menu', f"anotherim.store.feature('selection').count === 1 && !{OVERLAYS}.querySelector('.menu')"),
        f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-3).shadowRoot.querySelector('.bubble').dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 700, clientY: 420 }}))",
        ('in selection mode a long press on another message opens its menu, without Select text for that unpicked one', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.length >= 2 && !t.includes('Select text') && anotherim.store.feature('selection').count === 1; }})()"),
        "window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 700, clientY: 420 }))",
        "anotherim.store.ui.closeMenu(); anotherim.store.feature('selection').clear()",
        "document.getElementById('smoke-coarse').remove()",
        ('with a mouse a bubble is selectable as before', f"{COARSE_MEDIA}('not all') && {USER_SELECT}({ROWS}.at(-1).shadowRoot.querySelector('.bubble')) !== 'none'"),
        ('and a chat list row too', f"{USER_SELECT}({LIST}.querySelector('li button.row .name')) !== 'none' && {COARSE_MEDIA}('(pointer: coarse)')"),
    ]),
    ('reply banner', 1100, 720, [
        OPEN_PAVEL,
        MENU_ON_LAST,
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Reply').click()",
        ('the composer shows who is being answered', f"{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.banner strong').textContent.startsWith('Reply to')"),
        ('with one line of the target, cut short', f"(() => {{ const b = {CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.banner span'); return b && b.scrollWidth >= b.clientWidth; }})()"),
    ]),
    ('search bar', 1100, 720, [
        OPEN_PAVEL,
        f"{CHAT}.querySelector('button[title=\"Search this chat\"]').click()",
        f"(() => {{ const i = {CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('input'); i.value = 'the'; i.dispatchEvent(new Event('input')); }})()",
        ('the bar replaces the header, with a counter', f"/^\\d+\\/\\d+\\+?$/.test({CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('.count').textContent.trim())"),
        ('the Server leg is offered', f"!!{CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('.server')"),
        ('the hit wears its marks', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.m-match'))"),
    ]),
    ('selection', 1100, 720, [
        OPEN_PAVEL,
        f"anotherim.store.feature('selection').toggle(anotherim.store.state.messages[0])",
        ('the header counts the selection', f"{CHAT}.querySelector('header .count').textContent.trim() === '1 selected'"),
        # A circle at every row's end while selecting, ticked on the one in (the user, 2026-10-12: "like tg").
        ('every row has its circle, one ticked', f"(() => {{ const rows = [...{CHAT}.querySelectorAll('aim-message-row')].filter((r) => r.message); return rows.length > 1 && rows.every((r) => !!r.shadowRoot.querySelector('.pick')) && rows.filter((r) => r.shadowRoot.querySelector('.pick.on')).length === 1; }})()"),
        ('the circles line up at the right edge', f"(() => {{ const xs = [...{CHAT}.querySelectorAll('aim-message-row')].filter((r) => r.message).map((r) => Math.round(r.shadowRoot.querySelector('.pick').getBoundingClientRect().right)); return xs.every((x) => Math.abs(x - xs[0]) <= 1); }})()"),
    ]),
    # The same at a phone's width: a finger on a bubble is its menu, and
    # neither the long press nor letting go puts the caret in the field
    # (on a phone that is the keyboard coming up uninvited).
    ('touch menu phone', 380, 720, [
        OPEN_PAVEL,
        ('the touch rules are found and applied as on a phone', COARSE_ON),
        f"{ROWS}.filter((r) => r.message && !r.message.retracted).at(-2).shadowRoot.querySelector('.bubble').dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 420 }}))",
        ("a long press opens the bubble's menu with Select, nothing picked", f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Select') && !anotherim.store.feature('selection').count; }})()"),
        # The finger stays down past the menu (the tester, 0.7.17: "they vanish abruptly"): the
        # engine's own long press comes at the system's delay, its contextmenu hit-tested where the
        # finger rests -- the menu now -- and the release's touchend, uncancelled, would make a
        # tap there whose click picks the entry under the finger.
        f"window.__under = () => {{ let r = document, e = null; for (;;) {{ const n = r.elementFromPoint(200, 420); if (!n || n === e) return e; e = n; if (!n.shadowRoot) return n; r = n.shadowRoot; }} }}; window.__under().dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: 200, clientY: 420 }}))",
        ("the engine's long press landing on the menu leaves it open", f"!!{OVERLAYS}.querySelector('.menu') && !!anotherim.store.ui.state.menu"),
        "window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 420 }))",
        f"(() => {{ const t = new Event('touchend', {{ bubbles: true, composed: true, cancelable: true }}); {ROWS}.filter((r) => r.message && !r.message.retracted).at(-2).shadowRoot.querySelector('.bubble').dispatchEvent(t); window.__lifted = t.defaultPrevented; if (!t.defaultPrevented) window.__under().click(); }})()",
        ('the lift is no tap on the menu: its touchend cancelled, the menu still open, nothing picked', f"window.__lifted === true && !!anotherim.store.ui.state.menu && !anotherim.store.feature('selection').count"),
        ('the menu inside the window', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }})()"),
        "anotherim.store.ui.closeMenu()",
        ('closing it leaves the caret out of the field', f"!{COMPOSER}.querySelector('textarea').matches(':focus')"),
        "document.getElementById('smoke-coarse').remove()",
    ], '', None, 'day'),
    ('selection phone', 380, 720, [
        OPEN_PAVEL,
        f"anotherim.store.feature('selection').toggle(anotherim.store.state.messages[0])",
        ('every row has its circle', f"[...{CHAT}.querySelectorAll('aim-message-row')].filter((r) => r.message).every((r) => !!r.shadowRoot.querySelector('.pick'))"),
    ], '', None, 'day'),
    ('tray', 1100, 720, [
        OPEN_PAVEL,
        f"{DRAFTS}.attach('ann@another.im', 'pavel@another.im', [new File(['x'], 'a-rather-long-file-name.pdf', {{type: 'application/pdf'}})])",
        ('the queued file sits over the field', f"{CHAT}.querySelector('aim-composer').shadowRoot.querySelectorAll('.tray .tile').length === 1"),
        ('the padlock is drawn for a 1:1, in the header', f"!!{LOCK} && !{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('.lock')"),
    ]),
    # A file goes up the moment it lands in the tray (state/staging.ts, as
    # anotherim-swift does; the user, 2026-11-22): its tile shows a ring
    # while it goes, Send stays live, and a failed one offers its retry.
    *[(f'tray uploading{suffix}', w, 720, [
        OPEN_PAVEL,
        TRAY_FILES,
        ('each tile shows its upload as a ring, half way', f"(() => {{ const t = [...{COMPOSER}.querySelectorAll('.tray .tile')]; return t.length === 2 && t.every((x) => {{ const r = x.querySelector('.up[role=progressbar]'); return r && Number(r.getAttribute('aria-valuenow')) >= 40 && Number(r.getAttribute('aria-valuenow')) <= 60; }}); }})()"),
        ('the ring lies over the tile, under its cross', f"(() => {{ const x = {COMPOSER}.querySelector('.tray .tile'); const u = x.querySelector('.up').getBoundingClientRect(); const t = x.getBoundingClientRect(); const c = x.querySelector('.x'); return Math.abs(u.width - t.width) < 1 && Math.abs(u.height - t.height) < 1 && getComputedStyle(c).position === 'absolute' && c.compareDocumentPosition(x.querySelector('.up')) & Node.DOCUMENT_POSITION_PRECEDING; }})()"),
        ('Send is live while they go up', f"!{COMPOSER}.querySelector('.send').disabled"),
        ('nothing was sent', "!anotherim.store.state.messages.some((m) => m.is_outgoing && m.content?.attachments?.some((a) => a.name === 'trip.png'))"),
    ], '&uploads&stagehold', None, theme) for suffix, w, theme in (('', 1100, 'night'), (' day', 1100, 'day'), (' phone', 380, 'night'), (' phone day', 380, 'day'))],
    *[(f'tray upload failed{suffix}', w, 720, [
        OPEN_PAVEL,
        TRAY_FILES,
        ('a failed tile offers to upload it again, saying why', f"(() => {{ const b = [...{COMPOSER}.querySelectorAll('.tray .tile button.up')]; return b.length === 2 && b[0].title.startsWith('Upload trip.png again: file exceeds server limit') && !!b[0].querySelector('svg'); }})()"),
    ], '&uploads&stagefail', None, theme) for suffix, w, theme in (('', 1100, 'night'), (' day', 1100, 'day'))],
    ('forward sheet', 1100, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "anotherim.store.ui.open('forward', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: (anotherim.store.state.messages[0] || { id: '@1' }).id })",
        ('the chat with ourselves first, as a contact\'s row (our name over our address, no bookmark), then every other chat but a secret chat (Telegram\'s or OTR\'s), and the contact without one', f"(() => {{ const r = [...{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')]; const jids = r.map((b) => b.dataset.jid); return jids[0] === 'ann@another.im' && r[0].querySelector('.sub').textContent === 'ann@another.im' && r[0].querySelector('.name').textContent !== 'Saved messages' && !r[0].querySelector('aim-avatar').mark && !jids.includes('pavel@another.im') && anotherim.store.state.chats.every((c) => c.jid === 'pavel@another.im' || c.kind === 'mtproto' || c.kind === 'secret' || jids.includes(c.jid)) && !jids.some((j) => j.includes('/e2e-')) && jids.includes('reed@example.net'); }})()"),
        ('one account: no account selector, no row of avatars', f"(() => {{ const s = {sheet('aim-chat-picker')}; const sel = s.querySelector('aim-account-select'); return !s.querySelector('.picker-accounts, .picker-account') && !!sel && !sel.shadowRoot.querySelector('button'); }})()"),
        ('the card is 560 wide and 80% high', f"(() => {{ const c = {sheet('aim-chat-picker')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return Math.round(c.width) === 560 && Math.abs(c.height - (innerHeight - 48) * 0.8) < 2; }})()"),
        ('Select chats waits, disabled, along the bottom', f"(() => {{ const b = {sheet('aim-chat-picker')}.querySelector('.picker-action'); const c = {sheet('aim-chat-picker')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return b.disabled && b.textContent.trim() === 'Select chats' && b.getBoundingClientRect().width > c.width - 60; }})()"),
        f"{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')[1].click()",
        f"{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')[2].click()",
        ('two ticked, and the button counts them', f"(() => {{ const s = {sheet('aim-chat-picker')}; return s.querySelectorAll('.picker-row[aria-pressed=true]').length === 2 && s.querySelector('.picker-action').textContent.trim() === 'Send to 2 chats' && !s.querySelector('.picker-action').disabled; }})()"),
        ('several chats: a comment field over the button for all of them', f"(() => {{ const s = {sheet('aim-chat-picker')}; const i = s.querySelector('#forward-comment'); const b = s.querySelector('.picker-action').getBoundingClientRect(); return !!i && i.placeholder === 'Add a comment' && i.getBoundingClientRect().bottom <= b.top + 0.5; }})()"),
        ('the checks are round and the ticked ones filled', f"(() => {{ const c = [...{sheet('aim-chat-picker')}.querySelectorAll('.picker-check')]; return c.every((e) => Math.round(e.getBoundingClientRect().width) === 22) && c.slice(1, 3).every((e) => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)'); }})()"),
    ]),
    # A file that came encrypted, forwarded to a chat that is not (the user,
    # 2026-10-25): asked once before it goes up again in the clear. Reed
    # has no OMEMO in the mock. The shot is the question.
    ('forward encrypted file', 1100, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "anotherim.store.ui.open('forward', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: (anotherim.store.state.messages[0] || { id: '@1' }).id, encryptedFiles: 1 })",
        f"{sheet('aim-chat-picker')}.querySelector('.picker-row[data-jid=\"reed@example.net\"]').click()",
        f"{sheet('aim-chat-picker')}.querySelector('.picker-action').click()",
        "",
        ('the question names the chat and what happens to the file', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); return !!d && d.querySelector('h2').textContent.trim() === 'Send this file unencrypted?' && d.querySelector('p').textContent.includes('Reed is not end-to-end encrypted: the server can read the file\\'s key.'); }})()"),
        ('Cancel and Send unencrypted, Cancel with the focus', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); return d.querySelector('button[type=submit]').textContent.trim() === 'Send unencrypted' && !!d.querySelector('.cancel') && {OVERLAYS}.activeElement === d.querySelector('.cancel'); }})()"),
        ('everything in the question is inside its box', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); const r = d.getBoundingClientRect(); return [...d.querySelectorAll('h2, p, button')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5 && b.bottom <= r.bottom + 0.5; }}); }})()"),
        ('the picker waits under it, Reed still ticked', f"{sheet('aim-chat-picker')}.querySelector('.picker-row[data-jid=\"reed@example.net\"]').getAttribute('aria-pressed') === 'true'"),
    ]),
    ('forward sheet phone', 380, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "anotherim.store.ui.open('forward', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: (anotherim.store.state.messages[0] || { id: '@1' }).id })",
        ('the picker takes the whole window', f"(() => {{ const c = {sheet('aim-chat-picker')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width === innerWidth && c.height === innerHeight; }})()"),
        ('the rows do not scroll sideways', f"(() => {{ const l = {sheet('aim-chat-picker')}.querySelector('.picker-list'); return l.scrollWidth <= l.clientWidth + 1; }})()"),
        ('the action button spans the bottom', f"(() => {{ const b = {sheet('aim-chat-picker')}.querySelector('.picker-action').getBoundingClientRect(); return b.width > innerWidth - 60 && b.bottom <= innerHeight && b.bottom > innerHeight - 80; }})()"),
    ]),
    # Forward with a comment (the user, 2026-10-26: "after you selected
    # contact to whom you wish to forward message - you can add some
    # caption/comment to it"): one chat picked opens it with the forward over
    # its composer, Telegram Desktop's bar; Send sends the words, then it.
    ('forward comment', 1100, 720, [
        "anotherim.store.openChat('mira@example.org')",
        f"{ROWS}.find((r) => r.message && JSON.stringify(r.message.content || {{}}).includes('pond.jpg')).shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 700, clientY: 420}}))",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Forward…').click()",
        f"{sheet('aim-chat-picker')}.querySelector('.picker-row[data-jid=\"pavel@another.im\"]').click()",
        ('one chat ticked: the button opens it rather than sending', f"{sheet('aim-chat-picker')}.querySelector('.picker-action').textContent.trim() === 'Forward to Pavel' && !{sheet('aim-chat-picker')}.querySelector('#forward-comment')"),
        f"{sheet('aim-chat-picker')}.querySelector('.picker-action').click()",
        "",
        ('the chat picked opens, nothing sent yet', f"anotherim.store.state.openChat === 'pavel@another.im' && !{ROWS}.some((r) => r.message && r.message.forward_author === 'Mira')"),
        ('the bar over the composer: the arrow, Mira in the accent, the caption, a cross', f"(() => {{ const b = {COMPOSER}.querySelector('.banner.forward'); return !!b && !!b.querySelector('.arrow svg') && b.querySelector('strong').textContent.trim() === 'Mira' && b.querySelector('.text > span').textContent.includes('Photo from the pond') && !!b.querySelector('.x'); }})()"),
        ('the bar lies inside the composer', f"(() => {{ const c = {CHAT}.querySelector('aim-composer').getBoundingClientRect(); const b = {COMPOSER}.querySelector('.banner.forward').getBoundingClientRect(); return b.left >= c.left - 0.5 && b.right <= c.right + 0.5 && b.top >= c.top - 0.5; }})()"),
        ('Send is there with the field empty', f"(() => {{ const b = {COMPOSER}.querySelector('.send'); return !!b && !b.disabled; }})()"),
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'Look at this one'; a.dispatchEvent(new Event('input')); }})()",
        f"{COMPOSER}.querySelector('.send').click()",
        "",
        ('the comment goes first, then the forward', f"(() => {{ const ms = {ROWS}.filter((r) => r.message).map((r) => r.message); const i = ms.findIndex((m) => m.is_outgoing && m.content && m.content.body === 'Look at this one'); return i >= 0 && ms.slice(i + 1).some((m) => m.forward_author === 'Mira'); }})()"),
        ('the bar is gone with them', f"!{COMPOSER}.querySelector('.banner')"),
    ]),
    ('forward comment phone', 380, 720, [
        OPEN_PAVEL,
        "(() => { const c = document.createElement('canvas'); c.width = 72; c.height = 72; const g = c.getContext('2d'); g.fillStyle = '#3a7bd5'; g.fillRect(0, 0, 72, 72); g.fillStyle = '#ffd166'; g.fillRect(0, 48, 72, 24); window.__thumb = c.toDataURL('image/png'); })()",
        f"{DRAFTS}.forward('ann@another.im', 'pavel@another.im', 'mira@example.org', [1], {{ author: 'Mira', body: 'Photo from the pond, a long caption that has to be cut short on a phone', kind: 'image', thumb: window.__thumb }})",
        ('the forward waits in the chat\'s draft', f"!!{DRAFTS}.get('ann@another.im', 'pavel@another.im').forward"),
        ('the bar fits the phone, its words cut, the cross on screen', f"(() => {{ const b = {COMPOSER}.querySelector('.banner.forward'); const x = b.querySelector('.x').getBoundingClientRect(); const s = b.querySelector('.text > span'); return x.right <= innerWidth && x.width > 0 && s.scrollWidth >= s.clientWidth && b.getBoundingClientRect().right <= innerWidth; }})()"),
        ('the thumbnail is drawn', f"(() => {{ const i = {COMPOSER}.querySelector('.banner.forward .thumb'); return !!i && i.complete && i.naturalWidth === 72 && Math.round(i.getBoundingClientRect().width) === 36; }})()"),
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'Look at this one'; a.dispatchEvent(new Event('input')); }})()",
        ('the comment is typed under the bar, the shot is the bar', f"!!{COMPOSER}.querySelector('.banner.forward') && {COMPOSER}.querySelector('textarea').value === 'Look at this one'"),
    ], '', None, 'day'),
    # A day's run this device cannot read: a pill as the day heading is,
    # as wide as its words and centred, the lock leading its one line (the
    # user's reference of 2026-11-10); on a phone its words wrap as one
    # centred paragraph with the lock at the start, never stretched into
    # columns (r11/decr.png).
    ('unreadable pill', 1100, 720, [
        "anotherim.store.openChat('mira@example.org')",
        ('the run is drawn', f"!!{CHAT}.querySelector('aim-unreadable-row')?.shadowRoot?.querySelector('.pill')"),
        f"{CHAT}.querySelector('aim-unreadable-row').scrollIntoView({{ block: 'center' }})",
        "",
        ('the pill is centred in its row, the lock and the words inside it', f"(() => {{ const row = {CHAT}.querySelector('aim-unreadable-row'); const r = row.getBoundingClientRect(); const p = row.shadowRoot.querySelector('.pill').getBoundingClientRect(); const i = row.shadowRoot.querySelector('.pill .icon').getBoundingClientRect(); const w = row.shadowRoot.querySelector('.pill .what').getBoundingClientRect(); return Math.abs((p.left + p.right) / 2 - (r.left + r.right) / 2) <= 2 && p.right <= innerWidth && i.left >= p.left && w.right <= p.right + 0.5 && i.top - p.top < 16; }})()"),
        ('one paragraph: the words are inline after the lock, not a flex column beside it', f"(() => {{ const sr = {CHAT}.querySelector('aim-unreadable-row').shadowRoot; return getComputedStyle(sr.querySelector('.pill')).display === 'inline-block' && getComputedStyle(sr.querySelector('.pill .what')).display === 'inline'; }})()"),
        ('as wide as its words, on one line', f"(() => {{ const row = {CHAT}.querySelector('aim-unreadable-row'); const p = row.shadowRoot.querySelector('.pill').getBoundingClientRect(); return p.width < row.getBoundingClientRect().width - 200 && p.height < 36; }})()"),
    ]),
    ('unreadable pill phone', 380, 720, [
        "anotherim.store.openChat('mira@example.org')",
        ('the run is drawn', f"!!{CHAT}.querySelector('aim-unreadable-row')?.shadowRoot?.querySelector('.pill')"),
        f"{CHAT}.querySelector('aim-unreadable-row').scrollIntoView({{ block: 'center' }})",
        "",
        ('the pill is centred in its row, the lock and the words inside it', f"(() => {{ const row = {CHAT}.querySelector('aim-unreadable-row'); const r = row.getBoundingClientRect(); const p = row.shadowRoot.querySelector('.pill').getBoundingClientRect(); const i = row.shadowRoot.querySelector('.pill .icon').getBoundingClientRect(); const w = row.shadowRoot.querySelector('.pill .what').getBoundingClientRect(); return Math.abs((p.left + p.right) / 2 - (r.left + r.right) / 2) <= 2 && p.right <= innerWidth && i.left >= p.left && w.right <= p.right + 0.5 && i.top - p.top < 16; }})()"),
        ('one paragraph: the words are inline after the lock, not a flex column beside it', f"(() => {{ const sr = {CHAT}.querySelector('aim-unreadable-row').shadowRoot; return getComputedStyle(sr.querySelector('.pill')).display === 'inline-block' && getComputedStyle(sr.querySelector('.pill .what')).display === 'inline'; }})()"),
        ('wrapped, it stays inside the phone', f"(() => {{ const p = {CHAT}.querySelector('aim-unreadable-row').shadowRoot.querySelector('.pill').getBoundingClientRect(); return p.left >= 0 && p.right <= innerWidth; }})()"),
    ], '', None, 'day'),
    ('unreadable pill all failed phone', 380, 720, [
        "anotherim.store.openChat('mira@example.org')",
        ('the run is drawn', f"!!{CHAT}.querySelector('aim-unreadable-row')?.shadowRoot?.querySelector('.pill')"),
        # The run made all-failed and held so: the chat view may hand the row
        # a fresh message object after the open (its rows read again), which
        # put the mock's mixed run back before the check in the 0.8.1 gate.
        f"(() => {{ const row = {CHAT}.querySelector('aim-unreadable-row'); const m = row.message; const held = {{ ...m, content: {{ ...m.content, not_for_us: 0, crypto: m.content.count }} }}; Object.defineProperty(row, 'message', {{ configurable: true, get: () => held, set: () => {{}} }}); row.requestUpdate(); }})()",
        f"{CHAT}.querySelector('aim-unreadable-row').scrollIntoView({{ block: 'center' }})",
        "",
        ('the pill is centred in its row, the lock and the words inside it', f"(() => {{ const row = {CHAT}.querySelector('aim-unreadable-row'); const r = row.getBoundingClientRect(); const p = row.shadowRoot.querySelector('.pill').getBoundingClientRect(); const i = row.shadowRoot.querySelector('.pill .icon').getBoundingClientRect(); const w = row.shadowRoot.querySelector('.pill .what').getBoundingClientRect(); return Math.abs((p.left + p.right) / 2 - (r.left + r.right) / 2) <= 2 && p.right <= innerWidth && i.left >= p.left && w.right <= p.right + 0.5 && i.top - p.top < 16; }})()"),
        ('one paragraph: the words are inline after the lock, not a flex column beside it', f"(() => {{ const sr = {CHAT}.querySelector('aim-unreadable-row').shadowRoot; return getComputedStyle(sr.querySelector('.pill')).display === 'inline-block' && getComputedStyle(sr.querySelector('.pill .what')).display === 'inline'; }})()"),
        ('the all-failed words, in the same pill', f"{CHAT}.querySelector('aim-unreadable-row').shadowRoot.querySelector('.pill .what').textContent.trim() === '358 messages could not be decrypted'"),
    ]),
    ('threads sheet', 1100, 720, [
        # Threads drawn apart only with "Use threads" on (off by default).
        "anotherim.store.settings.set('use_threads', '1')",
        "anotherim.store.openChat('mira@example.org')",
        "anotherim.store.ui.open('threads', { acc: 'ann@another.im', chat: 'mira@example.org' })",
        ('the thread of the mallard is listed with its count', f"(() => {{ const s = {OVERLAYS}.querySelector('aim-threads-sheet'); return !!s && s.shadowRoot.querySelectorAll('li').length === 1 && s.shadowRoot.querySelector('.count').textContent.includes('2 replies in thread'); }})()"),
    ]),
] + [
    # A thread and the right column both open (the user, 2026-11-16, after
    # PR #105 put the column in the chat view): the thread takes 55 % of the
    # chat's own room, the view less the column, at most 440, and stands at
    # the window's edge, the column left of it, the chat left of that.
    (f'thread pane beside the column {w}', w, 800, [
        "anotherim.store.settings.set('use_threads', '1')",
        "anotherim.store.openChat('mira@example.org')",
        "anotherim.store.feature('threads').openPane('oid-mallard', '', anotherim.store.state.messages.find((m) => m.own_id === 'oid-mallard'))",
        '',
        f"{CHAT}.querySelector('header .who-button').click()",
        '',
        ('the column is up beside the thread', f"!!{SHELL}.querySelector('aim-chat-view > aside.details') && !!{CHAT}.querySelector('aim-thread-pane')"),
        ("the thread is 55 % of the chat's own room, the column left out", f"(() => {{ const v = {SHELL}.querySelector('aim-chat-view').getBoundingClientRect(); const a = {SHELL}.querySelector('aim-chat-view > aside.details').getBoundingClientRect(); const t = {CHAT}.querySelector('aim-thread-pane').getBoundingClientRect(); return Math.abs(t.width - Math.min(440, 0.55 * (v.width - a.width))) <= 1 && Math.abs(t.right - v.right) <= 1; }})()"),
        ('the chat, the column, the thread side by side, the header over the first two', f"(() => {{ const m = {CHAT}.querySelector('.main').getBoundingClientRect(); const a = {SHELL}.querySelector('aim-chat-view > aside.details').getBoundingClientRect(); const t = {CHAT}.querySelector('aim-thread-pane').getBoundingClientRect(); const h = {CHAT}.querySelector('header').getBoundingClientRect(); return Math.abs(m.right - a.left) <= 1 && Math.abs(a.right - t.left) <= 1 && Math.abs(h.right - t.left) <= 1 && m.width >= 0.45 * (m.width + t.width) - 1; }})()"),
    ])
    for w in (1280, 1100)
] + [
    ('thread pane', 1100, 720, [
        # Threads drawn apart only with "Use threads" on (off by default).
        "anotherim.store.settings.set('use_threads', '1')",
        "anotherim.store.openChat('mira@example.org')",
        "anotherim.store.feature('threads').openPane('oid-mallard', '', anotherim.store.state.messages.find((m) => m.own_id === 'oid-mallard'))",
        # Beside the chat, which gives it its width rather than lying under it (the user, 2026-10-12).
        ('the feed, the header and the composer end where the pane begins', f"(() => {{ const p = {CHAT}.querySelector('aim-thread-pane').getBoundingClientRect(); return ['header', '.feed', 'aim-composer'].every((s) => Math.abs({CHAT}.querySelector(s).getBoundingClientRect().right - p.left) <= 1); }})()"),
        ('the pane has the root pinned', f"(() => {{ const p = {CHAT}.querySelector('aim-thread-pane'); return !!p && p.shadowRoot.querySelector('.root .body').textContent.startsWith('Lovely'); }})()"),
        ('the replies are the thread\'s, without the root\'s quote', f"(() => {{ const p = {CHAT}.querySelector('aim-thread-pane'); const rows = [...p.shadowRoot.querySelectorAll('aim-message-row')]; return rows.length === 2 && rows.every((r) => !r.shadowRoot.querySelector('.quote')); }})()"),

        ('its composer, as the chat\'s, sends on Enter on a desktop by default', f"(() => {{ const p = {CHAT}.querySelector('aim-thread-pane'); const c = p.shadowRoot.querySelector('aim-composer'); const m = {CHAT}.querySelector('aim-composer'); return !c.newlineEnter && !c.doubleEnter && !m.newlineEnter && !m.doubleEnter; }})()"),
    ]),
    # Enter goes by the platform; over it one switch, "Send with a double
    # Enter", off by default (the user, 2026-11-01: "the 'double enter is
    # send' is just option which can be turned on instead of 3-way
    # selector"). On a phone the Send button is there as soon as there are
    # words to send.
    ('enter key', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'chats' })",
        f"{PREFS}.querySelector('.switch.double-enter').scrollIntoView()",
        ('"Send with a double Enter" is a switch, off by default; no three-way selector', f"{PREFS}.querySelector('.switch.double-enter')?.getAttribute('aria-checked') === 'false' && !{PREFS}.querySelector('.seg[data-group=\"enter-mode\"]')"),
    ]),
    ('composer send phone', 380, 720, [
        OPEN_PAVEL,
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'on the phone'; a.dispatchEvent(new Event('input')); window.__smokeArea = a; }})()",
        ('the phone has a Send button once there are words', f"(() => {{ const b = {COMPOSER}.querySelector('.send'); const r = b?.getBoundingClientRect(); return !!b && !b.disabled && r.width > 0 && r.right <= innerWidth; }})()"),
        # A narrow desktop window still sends on Enter: the platform is read
        # from the agent, not the width (state/preferences.ts mobileEnter).
        "window.__smokeEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }); window.__smokeArea.dispatchEvent(window.__smokeEnter)",
        ('Enter in a narrow desktop window sends it', f"window.__smokeEnter.defaultPrevented && window.__smokeArea.value === '' && {ROWS}.some((r) => r.message && r.message.is_outgoing && r.message.content.body === 'on the phone')"),
        "(() => { const a = window.__smokeArea; a.value = 'by the button'; a.dispatchEvent(new Event('input')); })()",
        f"{COMPOSER}.querySelector('.send').click()",
        ('Send sends it', f"window.__smokeArea.value === '' && {ROWS}.some((r) => r.message && r.message.is_outgoing && r.message.content.body === 'by the button')"),
    ]),
    # Typing in a field of several lines keeps the chat at its newest row
    # (the user, 2026-10-27: "if we scroll down chat to the bottom. then typing
    # a long message, which is longer than 1 line. when i press a key - the
    # scroll is going slightly up"): the field's measuring never lets the list
    # see it collapse to one line.
    ('composer keeps the bottom', 1100, 720, [
        OPEN_PAVEL,
        "",
        f"{CHAT}.querySelector('.scroll').scrollTop = 1e9",
        "",
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'line one\\nline two\\nline three'; a.dispatchEvent(new Event('input')); window.__smokeArea = a; }})()",
        "",
        f"{CHAT}.querySelector('.scroll').scrollTop = 1e9",
        "",
        ('at the bottom with three lines in the field', f"(() => {{ const s = {CHAT}.querySelector('.scroll'); return window.__smokeArea.clientHeight > 50 && s.scrollHeight - s.scrollTop - s.clientHeight < 2; }})()"),
        "window.__smokeArea.value += 'x'; window.__smokeArea.dispatchEvent(new Event('input'))",
        "",
        "window.__smokeArea.value += 'y'; window.__smokeArea.dispatchEvent(new Event('input'))",
        "",
        ('two keys later still at the bottom', f"(() => {{ const s = {CHAT}.querySelector('.scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 2; }})()"),
    ]),
    # Silent and scheduled send (the user, 2026-10-26: "tell my friend at
    # night ... so I'll send silently", "set to send after 8 hours"): Send
    # held opens its menu; Schedule message… opens the sheet; the chip over
    # the composer opens the chat's scheduled messages; a silent row has a
    # bell-off by its time. Rooms: Schedule greyed with the reason.
    ('send menu', 1100, 720, [
        OPEN_PAVEL,
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'goodnight, see you tomorrow'; a.dispatchEvent(new Event('input')); }})()",
        f"(() => {{ const b = {COMPOSER}.querySelector('.send'); const r = b.getBoundingClientRect(); b.dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, cancelable: true, button: 0, clientX: r.left + 10, clientY: r.top + 10 }})); }})()",
        "",
        ('held, Send opens its menu: without sound, and schedule', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => (b.querySelector('.line1') || b.querySelector('.label')).textContent.trim()).join('|') === 'Send without sound|Schedule message…'"),
        ('both are offered for a contact', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].every((b) => !b.disabled)"),
        ('the menu is inside the window', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }})()"),
        f"{COMPOSER}.querySelector('.send').dispatchEvent(new PointerEvent('pointerup', {{ bubbles: true, composed: true }}))",
        ('the release sent nothing', f"!{ROWS}.some((r) => r.message && r.message.content && r.message.content.body === 'goodnight, see you tomorrow') && {COMPOSER}.querySelector('textarea').value !== ''"),
    ]),
    ('schedule sheet', 1100, 720, [
        OPEN_PAVEL,
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'happy birthday!'; a.dispatchEvent(new Event('input')); }})()",
        f"{COMPOSER}.querySelector('.send').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: 1000, clientY: 680 }}))",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim().startsWith('Schedule message')).click()",
        ('the sheet: three presets with their times, a picker, the switch off', f"(() => {{ const s = {sheet('aim-schedule-sheet')}; return [...s.querySelectorAll('.preset')].length === 3 && [...s.querySelectorAll('.preset .when')].every((w) => / at /.test(w.textContent)) && !!s.querySelector('#schedule-at') && s.querySelector('.schedule-silent').getAttribute('aria-checked') === 'false'; }})()"),
        f"{sheet('aim-schedule-sheet')}.querySelector('.schedule-silent').click()",
        ('Without sound switched on', f"{sheet('aim-schedule-sheet')}.querySelector('.schedule-silent').getAttribute('aria-checked') === 'true'"),
    ]),
    ('scheduled chip', 1100, 720, [
        OPEN_PAVEL,
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'remember the bread'; a.dispatchEvent(new Event('input')); }})()",
        f"{COMPOSER}.querySelector('.send').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: 1000, clientY: 680 }}))",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim().startsWith('Schedule message')).click()",
        f"{sheet('aim-schedule-sheet')}.querySelector('.preset.in-eight').click()",
        ('scheduled, not sent: the field empty, nothing new in the history', f"{COMPOSER}.querySelector('textarea').value === '' && !{ROWS}.some((r) => r.message && r.message.content && r.message.content.body === 'remember the bread')"),
        ('the chip says 1 scheduled, over the composer', f"(() => {{ const c = {CHAT}.querySelector('.scheduled-chip'); if (!c || c.textContent.trim() !== '1 scheduled') return false; const r = c.getBoundingClientRect(); const k = {CHAT}.querySelector('aim-composer').getBoundingClientRect(); return r.bottom <= k.top + 1 && r.width > 0; }})()"),
    ]),
    ('scheduled list day', 1100, 720, [
        "anotherim.store.openChat('mira@example.org')",
        "document.documentElement.dataset.theme = 'day'",
        ('Mira has two scheduled', f"{CHAT}.querySelector('.scheduled-chip')?.textContent.trim() === '2 scheduled'"),
        ("her quiet photo has the bell-off by its time", f"{ROWS}.some((r) => !!r.shadowRoot.querySelector('.meta .silent svg[data-icon=notificationsOff]'))"),
        f"{CHAT}.querySelector('.scheduled-chip').click()",
        ('the list: two bubbles, when each goes, the second silent', f"(() => {{ const s = {sheet('aim-scheduled-view')}; const it = [...s.querySelectorAll('.item')]; return it.length === 2 && it.every((i) => i.textContent.includes('Sends ')) && !it[0].querySelector('.silent') && !!it[1].querySelector('.silent'); }})()"),
        f"{sheet('aim-scheduled-view')}.querySelector('.item').dispatchEvent(new MouseEvent('click', {{ bubbles: true, composed: true, clientX: 600, clientY: 300 }}))",
        ('a tap: Send now, Edit, Change time, Delete', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).join('|') === 'Send now|Edit|Change time|Delete'"),
    ]),
    ('scheduled list phone', 380, 720, [
        "anotherim.store.openChat('mira@example.org')",
        f"{CHAT}.querySelector('.scheduled-chip').click()",
        ('the list fits a phone', f"(() => {{ const s = {sheet('aim-scheduled-view')}; const b = s.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return s.querySelectorAll('.item').length === 2 && b.scrollWidth <= b.clientWidth + 1 && [...s.querySelectorAll('.bubble')].every((x) => x.getBoundingClientRect().right <= innerWidth); }})()"),
    ]),
    ('send menu room phone', 380, 720, [
        OPEN_ROOM,
        "",
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = 'hello all'; a.dispatchEvent(new Event('input')); }})()",
        f"(() => {{ const b = {COMPOSER}.querySelector('.send'); const r = b.getBoundingClientRect(); b.dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, composed: true, cancelable: true, button: 0, clientX: r.left + 10, clientY: r.top + 10 }})); }})()",
        "",
        ('in a room not subscribed to: without sound offered, Schedule greyed with the reason', f"(() => {{ const it = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; return it.length === 2 && !it[0].disabled && it[1].disabled && it[1].textContent.includes('Subscribed rooms only'); }})()"),
        ('the menu fits a phone', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }})()"),
    ]),
    ('message xml', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.ui.open('message-xml', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: anotherim.store.state.messages[0].id })",
        ('the stanza is laid out one element a line', f"{OVERLAYS}.querySelector('aim-message-xml').shadowRoot.querySelector('pre').textContent.split('\\n').length > 3"),
    ]),
    # A contact request is a row of the list and a bar under the asker's
    # chat header (the user, 2026-10-10: "contact requests should be below
    # the header bar in the chat window"); the card over the list is gone.
    ('requests', 1100, 720, [
        ('a contact request is a row of the list, and no card over it', f"[...{LIST}.querySelectorAll('li')].filter((l) => l.querySelector('.preview .asking')).length === 1 && !{LIST}.querySelector('aim-requests-card')"),
        "anotherim.store.openChat('lena@example.org')",
        "void 0",
        ('its chat has the bar under the header, Accept and Decline beside the words or under them', f"(() => {{ const b = {REQUEST_BAR}.querySelector('.bar'); const w = b.querySelector('.what').getBoundingClientRect(); const a = b.querySelector('.accept').getBoundingClientRect(); return !!{CHAT}.querySelector('header + .below > .main > aim-request-bar:first-child') && !!b.querySelector('.decline') && (a.left >= w.right || a.top >= w.bottom - 1) && a.width > 0; }})()"),
    ]),
    ('message search', 1100, 720, [
        f"(() => {{ const i = {LIST}.querySelector('#chat-filter'); i.value = 'the'; i.dispatchEvent(new Event('input')); }})()",
        ('hits are listed under the chats', f"{HITS}.querySelectorAll('button.hit').length > 0"),
        ('with the match in bold', f"{HITS}.querySelector('.preview b') !== null"),
    ]),
    # The search finds a roster contact never written to (#32, bmt: "The
    # search above the chat list doesn't find a contact from the roster if
    # there has never been a chat with them"): the mock's Reed is in the
    # roster with no chat, drawn under "Contacts", and a tap opens his chat.
    ('search finds a contact', 1100, 720, [
        f"(() => {{ const i = {LIST}.querySelector('#chat-filter'); i.value = 'reed'; i.dispatchEvent(new Event('input')); }})()",
        ('Reed is under Contacts, with no Chats heading over nothing', f"[...{LIST}.querySelectorAll('.section')].map((s) => s.textContent).join() === 'Contacts' && [...{LIST}.querySelectorAll('ul.contacts .name')].map((n) => n.textContent.trim()).join() === 'Reed'"),
        ('the row is as wide as the list, not sideways', f"{LIST}.querySelector('ul.contacts').scrollWidth <= {LIST}.querySelector('ul.contacts').clientWidth + 1"),
        f"{LIST}.querySelector('ul.contacts .row').click()",
        "void 0",
        ('a tap opens his chat', "anotherim.store.state.openChat === 'reed@example.net'"),
        f"(() => {{ const i = {LIST}.querySelector('#chat-filter'); i.value = '@alice_example'; i.dispatchEvent(new Event('input')); }})()",
        "",
        # #61: the Telegram gateway is asked whose @username it is; Mari Kask's chat is found by it.
        ('a Telegram @username finds the contact\'s chat', f"[...{LIST}.querySelectorAll('li[data-jid]')].some((li) => li.dataset.jid === '100200300@telegram.another.im')"),
    ]),
    ('search finds a telegram username phone', 360, 720, [
        f"(() => {{ const i = {LIST}.querySelector('#chat-filter'); i.value = '@alice_example'; i.dispatchEvent(new Event('input')); }})()",
        "",
        # #61: the Telegram gateway is asked whose @username it is; Mari Kask's chat is found by it.
        ('a Telegram @username finds the contact\'s chat', f"[...{LIST}.querySelectorAll('li[data-jid]')].some((li) => li.dataset.jid === '100200300@telegram.another.im')"),
        ('nothing sideways', "document.documentElement.scrollWidth <= window.innerWidth"),
    ], '', None, 'day'),
    ('room details', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('the room, you and its encryption, and no list of people (the user, 2026-10-13: separate the members)', f"!!{sheet('aim-muc-details')}.querySelector('.room-card') && !!{sheet('aim-muc-details')}.querySelector('.you-card') && {sheet('aim-muc-details')}.querySelectorAll('.occupant').length === 0"),
        ('the card fits the sheet', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('aim-sheet'); return b.shadowRoot.querySelector('.body').scrollWidth <= b.shadowRoot.querySelector('.body').clientWidth + 1; }})()"),
    ]),
    # The room's picture (XEP-0486, the user 2026-11-10: "yes, 'room
    # picture' should be"): its owner taps the picture or the chip under
    # it; Remove and a new pick reach the chat list's row at once.
    ('room picture', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('the owner\'s picture is a button, Change and Remove under it', f"!!{sheet('aim-muc-details')}.querySelector('.room-card .picture .tap aim-avatar') && {sheet('aim-muc-details')}.querySelector('.set-picture').title === 'Change the room picture' && {sheet('aim-muc-details')}.querySelector('.remove-picture').title === 'Remove the room picture'"),
        ('the chip sits on the picture\'s lower edge, inside the card', f"(() => {{ const r = {sheet('aim-muc-details')}; const c = r.querySelector('.picture .chip-bar').getBoundingClientRect(); const a = r.querySelector('.picture .tap').getBoundingClientRect(); const k = r.querySelector('.room-card').getBoundingClientRect(); return c.top < a.bottom && c.bottom > a.bottom && c.left >= k.left && c.right <= k.right; }})()"),
        ('the sheet\'s body does not scroll sideways', SIDEWAYS_NOT),
        f"{sheet('aim-muc-details')}.querySelector('.remove-picture').click()",
        ('Remove takes the picture from the details and the chat list at once', f"!{sheet('aim-muc-details')}.querySelector('.remove-picture') && !{sheet('aim-muc-details')}.querySelector('.room-card aim-avatar').shadowRoot.querySelector('.shape--picture') && !{LIST}.querySelector('li[data-jid=\"tacky@conference.another.im\"] aim-avatar').shadowRoot.querySelector('.shape--picture')"),
        ("(() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 64, 64); "
         "const b = Uint8Array.from(atob(c.toDataURL('image/png').split(',')[1]), (x) => x.charCodeAt(0)); const dt = new DataTransfer(); dt.items.add(new File([b], 'room.png', { type: 'image/png' })); "
         f"const i = {sheet('aim-muc-details')}.querySelector('.picture input[type=file]'); i.files = dt.files; i.dispatchEvent(new Event('change')); }})()"),
        ('a picked picture shows in the details and the chat list, Remove back', f"!!{sheet('aim-muc-details')}.querySelector('.remove-picture') && !!{sheet('aim-muc-details')}.querySelector('.room-card aim-avatar').shadowRoot.querySelector('.shape--picture') && !!{LIST}.querySelector('li[data-jid=\"tacky@conference.another.im\"] aim-avatar').shadowRoot.querySelector('.shape--picture') && !{sheet('aim-muc-details')}.querySelector('.picture-status')"),
    ]),
    ('room picture phone', 380, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('the owner\'s picture with its chip, inside the window', f"(() => {{ const c = {sheet('aim-muc-details')}.querySelector('.picture .chip-bar').getBoundingClientRect(); return c.width > 40 && c.left >= 0 && c.right <= innerWidth; }})()"),
        ('the sheet\'s body does not scroll sideways', SIDEWAYS_NOT),
    ]),
    ('room picture member', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: '-1001234567@telegram.another.im' })",
        ('a member sees the room\'s picture and is offered no change', f"!!{sheet('aim-muc-details')}.querySelector('.room-card .room aim-avatar') && !{sheet('aim-muc-details')}.querySelector('.picture, .set-picture, .remove-picture')"),
    ]),
    ('room details long nick', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        LONG_NICK_IN('.my-nick'),
        "",
        ('a long nick ellipsises, both chips whole inside the card (the user, 2026-11-07)', YOU_CARD_FITS),
        ('the chips go under the nick, not beside it', f"(() => {{ const r = {sheet('aim-muc-details')}; return r.querySelector('.my-role').getBoundingClientRect().top >= r.querySelector('.my-nick').getBoundingClientRect().bottom - 1; }})()"),
        ('the sheet\'s body does not scroll sideways', SIDEWAYS_NOT),
    ]),
    ('room people long nick', 1100, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        LONG_NICK_IN('[data-nick=ann] .nickline strong'),
        "",
        ('the long nick ellipsises, (you) and the crown stay inside the row', f"(() => {{ const r = {sheet('aim-muc-details')}; const o = r.querySelector('[data-nick=ann]').getBoundingClientRect(); const n = r.querySelector('[data-nick=ann] .nickline strong'); const k = r.querySelector('[data-nick=ann] .rank').getBoundingClientRect(); const y = r.querySelector('[data-nick=ann] .you').getBoundingClientRect(); return n.scrollWidth > n.clientWidth && k.width > 0 && k.right <= o.right && y.right <= o.right; }})()"),
        ('the sheet\'s body does not scroll sideways', SIDEWAYS_NOT),
    ]),
    ('room people', 1100, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('everyone in the room is listed, those away after them', f"{sheet('aim-muc-details')}.querySelectorAll('.occupant:not(.absent)').length === 6 && {sheet('aim-muc-details')}.querySelectorAll('.occupant.absent').length === 5"),
        ('grouped by role, each section with its count, Offline last', f"[...{sheet('aim-muc-details')}.querySelectorAll('.group .n')].map((n) => n.textContent).join() === '2,3,1,5'"),
        ('no find field until the search button (the user, 2026-11-21: "search string should be hidable")', f"!{sheet('aim-muc-details')}.querySelector('#occupant-filter') && {sheet('aim-muc-details')}.querySelector('.find-toggle').getAttribute('aria-expanded') === 'false'"),
        f"{sheet('aim-muc-details')}.querySelector('.find-toggle').click()",
        "",
        ('the slim field to find someone at the top', f"!!{sheet('aim-muc-details')}.querySelector('.filter #occupant-filter') && {sheet('aim-muc-details')}.querySelector('#occupant-filter').getBoundingClientRect().height <= 32"),
        ('compact rows (the user, 2026-10-20: too much empty space); an absent row\'s three short lines in 62', f"[...{sheet('aim-muc-details')}.querySelectorAll('.occupant')].every((o) => o.getBoundingClientRect().height <= (o.classList.contains('absent') ? 62 : 52))"),
        ('each picture carries its presence dot', f"[...{sheet('aim-muc-details')}.querySelectorAll('.dot')].every((d) => d.getBoundingClientRect().width === 12)"),
        ('our own row says so, with the crown', f"{sheet('aim-muc-details')}.querySelector('[data-nick=ann] .you') !== null && {sheet('aim-muc-details')}.querySelector('[data-nick=ann] .rank [data-icon=crown]') !== null"),
        ('the card fits the sheet', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('aim-sheet'); return b.shadowRoot.querySelector('.body').scrollWidth <= b.shadowRoot.querySelector('.body').clientWidth + 1; }})()"),
    ]),
    # The header's People button (the user, 2026-10-13: "separate button in
    # a headerbar, between encryption and search, people button that opens
    # sidebar with MUC participants"): the room's people in the column.
    # A room opens with them up (the user, 2026-10-20: "we have too much
    # empty space nowadays"). The count is in the column's heading, not on
    # the button, and the header's line under the name is the room's
    # subject (the user, 2026-10-25).
    ('room people beside the chat', 1100, 720, [
        OPEN_ROOM,
        "",
        ('People sits right after the padlock, before search', f"(() => {{ const t = [...{CHAT}.querySelectorAll('header .tools .tool')]; const i = t.findIndex((b) => b.classList.contains('people')); return i > 0 && t[i - 1].classList.contains('lock') && t.findIndex((b) => b.title === 'Search this chat') > i; }})()"),
        ('the people are a column beside the chat as the room opens, no sheet', f"!!{SHELL}.querySelector('aside.details.members aim-muc-details[people]') && {OVERLAYS}.querySelectorAll('aim-sheet').length === 0"),
        ('the column is the narrow one', f"{SHELL}.querySelector('aside.details.members').getBoundingClientRect().width === 264"),
        # The user, 2026-11-12: the column takes the chat's room, not the header's.
        ('the header keeps the whole width over the column, down to the window\'s bottom under it', f"(() => {{ const h = {CHAT}.querySelector('header').getBoundingClientRect(); const a = {SHELL}.querySelector('aside.details.members').getBoundingClientRect(); const c = {SHELL}.querySelector('aim-chat-view').getBoundingClientRect(); const m = {CHAT}.querySelector('.main').getBoundingClientRect(); return Math.abs(h.right - c.right) <= 1 && Math.abs(a.top - h.bottom) <= 1 && Math.abs(a.right - h.right) <= 1 && Math.abs(a.bottom - c.bottom) <= 1 && Math.abs(m.right - a.left) <= 1; }})()"),
        ('everyone, grouped', f"{SHELL}.querySelector('aside.details aim-muc-details').shadowRoot.querySelectorAll('.occupant:not(.absent)').length === 6"),
        ('Invite… in the column\'s bar too', f"(() => {{ const b = {SHELL}.querySelector('aside.details aim-muc-details').shadowRoot.querySelector('.action.invite').getBoundingClientRect(); const a = {SHELL}.querySelector('aside.details').getBoundingClientRect(); return b.width > 60 && b.left >= a.left && b.right <= a.right && b.bottom <= a.bottom; }})()"),
        ('the button is pressed, with no count beside the icon', f"{CHAT}.querySelector('header .tool.people').getAttribute('aria-pressed') === 'true' && !{CHAT}.querySelector('header .tool.people .people-count') && {CHAT}.querySelector('header .tool.people').getBoundingClientRect().width <= 40"),
        ('the count beside the column\'s heading', f"(() => {{ const h = {SHELL}.querySelector('aside.details aim-muc-details').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('h2'); const c = h.querySelector('.heading-count'); const w = h.querySelector('.heading-text').getBoundingClientRect(); const r = c && c.getBoundingClientRect(); return h.querySelector('.heading-text').textContent === 'Members' && c.textContent === '6' && r.left >= w.right && r.left - w.right <= 12 && Math.abs((r.top + r.bottom) / 2 - (w.top + w.bottom) / 2) <= 3; }})()"),
        ('the room\'s subject under its name, on one line', f"(() => {{ const l = {CHAT}.querySelector('header .subject.room-line'); return l.textContent.trim() === 'Tacky in the browser -- stage 5 is the crux' && l.getBoundingClientRect().height <= 20; }})()"),
        f"{CHAT}.querySelector('header .tool.people').click()",
        "",
        ('a second tap puts them away', f"!{SHELL}.querySelector('aside.details') && {CHAT}.querySelector('header .tool.people').getAttribute('aria-pressed') === 'false'"),
        ('put away, the button says how many beside the icon, in its colour (the user, 2026-11-10)', f"(() => {{ const b = {CHAT}.querySelector('header .tool.people'); const c = b.querySelector('.people-count'); return !!c && c.textContent === '6' && getComputedStyle(c).color === getComputedStyle(b.querySelector('svg')).color && b.getAttribute('aria-pressed') === 'false' && c.getBoundingClientRect().left >= b.querySelector('svg').getBoundingClientRect().right; }})()"),
        f"{CHAT}.querySelector('header .tool.people').click()",
        "",
    ]),
    # Who belongs to the room and is not in it (the user, 2026-11-20: "i cant
    # @tag member of our chat which is currently offline, nor it shows in the
    # participants"; "backport the behaviour from fluux messenger"): Fluux's
    # Offline section after the roles, dimmed, no dot, the address under a
    # nick, and XEP-0317 hats as pills after the name ("if fluux already
    # supports hats - backport it too"), 3:1 at the least off their wash, in
    # Night and Day, the column and a phone's sheet.
    *[(f'room people offline{suffix}', width, 720, [
        PAL_JS,
        HAT_GROUND_JS,
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('Offline after the roles, open, with its count', f"(() => {{ const r = {sheet('aim-muc-details')}; const s = [...r.querySelectorAll('.section')].map((x) => x.dataset.section); const h = r.querySelector('[data-section=offline] button.group'); return s.join() === 'moderator,participant,visitor,offline' && h.getAttribute('aria-expanded') === 'true' && h.querySelector('.label').textContent === 'Offline members' && h.querySelector('.n').textContent === '5'; }})()"),
        ('the absent by name, the face dimmed and the words in the dim colour at 4.5:1 (RV18 M5), no presence dot, an address under a nick', f"(() => {{ const r = {sheet('aim-muc-details')}; const a = [...r.querySelectorAll('.occupant.absent')]; return a.map((o) => o.querySelector('strong').textContent).join() === 'ilmar,kadri,lena,oskar,Tiiu' && a.every((o) => getComputedStyle(o).opacity === '1' && getComputedStyle(o.querySelector('.pic')).opacity === '0.5' && !o.querySelector('.dot') && __pal.cr(__pal.css(o.querySelector('strong'), 'color'), __pal.px(HAT_GROUND(o))) >= 4.5 && [...o.querySelectorAll('.l2')].every((l) => __pal.cr(__pal.css(l, 'color'), __pal.px(HAT_GROUND(o))) >= 4.5)) && r.querySelector('.occupant.absent[data-nick=ilmar] .l2.address').textContent === 'ilmar@another.im'; }})()"),
        ('each absent row says what they are, and when last seen (Fluux\'s labels; the user, 2026-11-21: "what is offline? who are they?")', f"(() => {{ const r = {sheet('aim-muc-details')}; const w = (n) => r.querySelector(`.occupant.absent[data-nick=${{n}}] .l2.what`)?.textContent; return w('ilmar') === 'Member' && w('kadri') === 'Member · Subscriber' && w('lena') === 'Wrote here' && w('oskar') === 'Subscriber' && /^Admin · Last seen 2 days ago$/.test(w('Tiiu')); }})()"),
        ('the label lines stay inside their rows, nothing cut but by an ellipsis', f"(() => {{ const r = {sheet('aim-muc-details')}; return [...r.querySelectorAll('.occupant.absent .l2')].every((l) => {{ const o = l.closest('.occupant').getBoundingClientRect(); const q = l.getBoundingClientRect(); return q.right <= o.right + 1 && q.height <= 18; }}); }})()"),
        ('hats after the name, inside the row, readable on their wash', f"(() => {{ const r = {sheet('aim-muc-details')}; const p = __pal; const hats = [...r.querySelectorAll('.occupant .hat')]; const ok = hats.every((h) => {{ const o = h.closest('.occupant').getBoundingClientRect(); const q = h.getBoundingClientRect(); return q.width > 10 && q.right <= o.right && p.cr(p.css(h, 'color'), p.px(getComputedStyle(h).backgroundColor, HAT_GROUND(h.parentElement))) >= 3; }}); return hats.map((h) => h.textContent).join() === 'Release captain,Docs' && ok; }})()"),
        ('the count beside Members stays those in the room', f"{sheet('aim-muc-details')}.querySelector('aim-sheet').shadowRoot.querySelector('h2 .heading-count').textContent === '6'"),
        ('a nick beside its hats is never cut (pavel whole)', f"(() => {{ const n = {sheet('aim-muc-details')}.querySelector('[data-nick=pavel] .nickline strong'); return n.scrollWidth <= n.clientWidth + 1; }})()"),
        ('nothing sideways', SIDEWAYS_NOT),
        f"{sheet('aim-muc-details')}.querySelector('[data-section=offline] button.group').click()",
        "",
        ('a tap on Offline closes it, the heading staying', f"{sheet('aim-muc-details')}.querySelectorAll('.occupant.absent').length === 0 && {sheet('aim-muc-details')}.querySelector('[data-section=offline] button.group').getAttribute('aria-expanded') === 'false'"),
        f"{sheet('aim-muc-details')}.querySelector('[data-section=offline] button.group').click()",
        "",
        f"{sheet('aim-muc-details')}.querySelector('.occupant.absent[data-nick=ilmar] .occupant-menu').click()",
        ('an absent member\'s menu mentions them and copies the address, no private message', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Mention') && t.includes('Copy address') && !t.includes('Private message'); }})()"),
        "anotherim.store.ui.closeMenu()",
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    # An absent member's menu (the user, 2026-11-21: "I can't do anything
    # with that"): what the owner's standing allows by their address --
    # the affiliations, Ban… -- then the hats, then Hats… always (the user,
    # 2026-11-21: "the 'Hats…' button/menu should always exist"), Copy
    # address last; never Kick.
    *[(f'room people offline menu{suffix}', width, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        # The room's hats are read the first time a menu needs them.
        f"{sheet('aim-muc-details')}.querySelector('.occupant.absent[data-nick=ilmar] .occupant-menu').click()",
        "",
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('.occupant.absent[data-nick=ilmar] .occupant-menu').click()",
        "",
        ('Mention first, then Make owner, Make admin, Remove membership, Ban…, the hats, Hats…, Copy address last; no Kick, no role verb', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); const i = (x) => t.findIndex((y) => y.startsWith(x)); return i('Mention') === 0 && i('Make owner') > 0 && i('Make admin') > i('Make owner') && i('Remove membership') > i('Make admin') && i('Ban') > i('Remove membership') && i('Give hat') > i('Ban') && t.at(-2) === 'Hats…' && i('Hats…') > i('Give hat') && t.at(-1) === 'Copy address' && !t.some((x) => /^Kick|moderator|voice/.test(x)); }})()"),
        ('Hats… active, opening the Hats sheet', f"(() => {{ const h = [...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Hats…'); return !!h && !h.classList.contains('inactive'); }})()"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1; }})()"),
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('.occupant.absent[data-nick=kadri] .occupant-menu').click()",
        "",
        ('a subscribed member can be unsubscribed', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].some((b) => b.textContent.trim() === 'Unsubscribe')"),
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('.occupant.absent[data-nick=ilmar] .occupant-menu').click()",
        "",
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # The find field waits behind the header's search button (the user,
    # 2026-11-21: "search string should be hidable"): a tap brings it out,
    # focused; Esc on the empty field puts it away.
    *[(f'room people search hidden{suffix}', width, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('no field, the search button in the header beside the close', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('aim-sheet > .find-toggle'); const q = b.getBoundingClientRect(); const h = r.querySelector('aim-sheet').shadowRoot.querySelector('header').getBoundingClientRect(); return !r.querySelector('#occupant-filter') && b.getAttribute('slot') === 'header' && b.getAttribute('aria-label') === 'Find someone' && q.top >= h.top && q.bottom <= h.bottom + 1 && q.right <= h.right; }})()"),
        f"{sheet('aim-muc-details')}.querySelector('.find-toggle').click()",
        "",
        ('a tap: the field out under the title, focused, the button pressed', f"(() => {{ const r = {sheet('aim-muc-details')}; const f = r.querySelector('#occupant-filter'); return !!f && r.activeElement === f && r.querySelector('.find-toggle').getAttribute('aria-expanded') === 'true'; }})()"),
        f"(() => {{ const f = {sheet('aim-muc-details')}.querySelector('#occupant-filter'); f.value = 'i'; f.dispatchEvent(new Event('input')); }})()",
        "",
        ('typing filters, the count in the field', f"(() => {{ const r = {sheet('aim-muc-details')}; return /^\\d+ of 11$/.test(r.querySelector('.filter .count').textContent); }})()"),
        f"(() => {{ const f = {sheet('aim-muc-details')}.querySelector('#occupant-filter'); f.value = ''; f.dispatchEvent(new Event('input')); }})()",
        "",
        f"{sheet('aim-muc-details')}.querySelector('#occupant-filter').dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Escape', bubbles: true, composed: true, cancelable: true }}))",
        "",
        ('Esc on the empty field puts it away, the sheet staying', f"(() => {{ const r = {sheet('aim-muc-details')}; return !r.querySelector('#occupant-filter') && !!r.querySelector('aim-sheet') && r.querySelector('.find-toggle').getAttribute('aria-expanded') === 'false'; }})()"),
        f"{sheet('aim-muc-details')}.querySelector('.find-toggle').click()",
        "",
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # Hats… where an owner looks for it (the user, 2026-11-21: "How to grant
    # someone a hat?"): on the room menu even in a room without hats,
    # inactive, saying why.
    *[(f'room menu hats inactive{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'room_no_hats', {})",
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{sheet('aim-muc-details')}.querySelector('.room-menu').click()",
        "",
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('.room-menu').click()",
        "",
        ('Manage members… then Hats…, inactive with its one line', f"(() => {{ const items = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; const t = items.map((b) => b.textContent.trim()); const h = items.find((b) => b.textContent.includes('Hats')); const i = t.findIndex((x) => x.startsWith('Manage members')); return i >= 0 && t[i + 1].startsWith('Hats…') && h.classList.contains('inactive') && h.getAttribute('aria-disabled') === 'true' && h.textContent.includes('This room has no hats'); }})()"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # A person's menu in that room keeps its Hats… too, inactive the same way, and no hat lines.
    *[(f'room people menu hats inactive{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'room_no_hats', {})",
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        "",
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        "",
        ('Hats… before Copy address, inactive with its one line, no Give hat', f"(() => {{ const items = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; const t = items.map((b) => b.textContent.trim()); const h = items.find((b) => b.textContent.trim().startsWith('Hats…')); return !!h && t.at(-1) === 'Copy address' && t.at(-2).startsWith('Hats…') && h.classList.contains('inactive') && h.textContent.includes('This room has no hats') && !t.some((x) => /^(Give hat|Take off) /.test(x)); }})()"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('night', ' phone', 380))],
    # The @ picker offers the absent too, after those in the room, marked
    # Offline, and a pick puts the nick in the field; the room's author line
    # carries the sender's hats (Fluux's RoomView).
    *[(f'mention picker offline{suffix}', width, 720, [
        PAL_JS,
        HAT_GROUND_JS,
        OPEN_ROOM,
        "",
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = '@'; a.setSelectionRange(1, 1); a.dispatchEvent(new Event('input')); }})()",
        "",
        ('the picker: those here first, then the absent marked Offline', f"(() => {{ const l = [...{COMPOSER}.querySelectorAll('#mention-picker li')]; const nicks = l.map((x) => x.querySelector('.nick').textContent); const away = l.filter((x) => x.classList.contains('away')).map((x) => x.querySelector('.nick').textContent); const firstAway = l.findIndex((x) => x.classList.contains('away')); return away.join() === 'ilmar,kadri,lena,oskar,Tiiu' && firstAway > 0 && l.slice(firstAway).every((x) => x.classList.contains('away') || x.querySelector('.all')) && l.filter((x) => x.classList.contains('away')).every((x) => x.querySelector('.hint').textContent === 'Offline') && nicks.includes('pavel'); }})()"),
        ('the picker inside the window, nothing sideways', f"(() => {{ const p = {COMPOSER}.querySelector('#mention-picker').getBoundingClientRect(); return p.left >= 0 && p.right <= innerWidth && p.top >= 0; }})()"),
        ('an absent nick in the dim colour at 4.5:1, not faded (RV18 M5)', f"[...{COMPOSER}.querySelectorAll('#mention-picker li.away .nick')].every((n) => getComputedStyle(n).opacity === '1' && __pal.cr(__pal.css(n, 'color'), __pal.px(HAT_GROUND(n))) >= 4.5)"),
        f"[...{COMPOSER}.querySelectorAll('#mention-picker li')].find((x) => x.querySelector('.nick').textContent === 'ilmar').scrollIntoView({{ block: 'nearest' }})",
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    *[(f'mention pick offline and author hats{suffix}', width, 720, [
        PAL_JS,
        HAT_GROUND_JS,
        OPEN_ROOM,
        "",
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.focus(); a.value = '@il'; a.setSelectionRange(3, 3); a.dispatchEvent(new Event('input')); }})()",
        "",
        f"[...{COMPOSER}.querySelectorAll('#mention-picker li')].find((x) => x.querySelector('.nick').textContent === 'ilmar').click()",
        "",
        ('a pick of someone away puts @ilmar in the field', f"{COMPOSER}.querySelector('textarea').value === '@ilmar '"),
        f"(() => {{ const a = {COMPOSER}.querySelector('textarea'); a.value = ''; a.dispatchEvent(new Event('input')); }})()",
        f"{PAL_ROW}('Asyncify is the fallback').scrollIntoView({{ block: 'center' }})",
        "",
        ("pavel's author line carries his hat after the name, 3:1 off its wash on the bubble", f"(() => {{ const r = {PAL_ROW}('Asyncify is the fallback').shadowRoot; const n = r.querySelector('.nick.nick--hats'); const h = n && n.querySelector('.hat'); const p = __pal; return !!h && h.textContent === 'Release captain' && h.getBoundingClientRect().left >= n.querySelector('.who').getBoundingClientRect().right && p.cr(p.css(h, 'color'), p.px(getComputedStyle(h).backgroundColor, HAT_GROUND(h.parentElement))) >= 3; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    ('occupant menu', 1100, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        ('the menu offers what the caps allow', f"{OVERLAYS}.querySelectorAll('.menu button.item').length >= 5"),
        "",
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        "",
        ('the hat lines, then Hats… before Copy address', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); const g = t.findIndex((x) => /^(Give hat|Take off) /.test(x)); return g >= 0 && t.at(-2) === 'Hats…' && t.indexOf('Hats…') > g && t.at(-1) === 'Copy address'; }})()"),
    ]),
    # "Auto-download their files" (the user, 2026-11-22): on contact info's
    # More for Reed, who is no mutual contact; picked, it shows checked and
    # Data and storage lists him under the auto-download switch with Remove.
    # In a room member's menu: offered for Reed, not for Mira (a mutual
    # contact), nor for Kalev (the room shows neither a JID nor an id).
    *[(f'trusted senders{suffix}', width, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'reed@example.net' })",
        "",
        f"{CI}.querySelector('.tile.more').click()",
        "",
        ('More offers Auto-download their files, a switch, off', f"(() => {{ const b = [...{OVERLAYS}.querySelectorAll('.menu button.item')].find((x) => x.textContent.trim() === 'Auto-download their files'); return !!b && b.getAttribute('role') === 'menuitemcheckbox' && b.getAttribute('aria-checked') === 'false'; }})()"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((x) => x.textContent.trim() === 'Auto-download their files').click()",
        "",
        f"{CI}.querySelector('.tile.more').click()",
        "",
        ('picked, it shows on', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((x) => x.textContent.trim() === 'Auto-download their files')?.getAttribute('aria-checked') === 'true'"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1; }})()"),
        "anotherim.store.ui.closeMenu(); anotherim.store.ui.closeAll(); anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=reed] .occupant-menu').click()",
        "",
        ("Reed's member menu has it after Mention, on", f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; const i = t.findIndex((x) => x.textContent.trim() === 'Auto-download their files'); return i > 0 && t[i - 1].textContent.trim() === 'Mention' && t[i].getAttribute('aria-checked') === 'true'; }})()"),
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        "",
        ("Mira's has none: a mutual contact's files come anyway", f"{OVERLAYS}.querySelectorAll('.menu button.item').length > 2 && ![...{OVERLAYS}.querySelectorAll('.menu button.item')].some((x) => x.textContent.trim() === 'Auto-download their files')"),
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=Kalev] .occupant-menu').click()",
        "",
        ("Kalev's has none: the room shows neither his JID nor an id", f"{OVERLAYS}.querySelectorAll('.menu button.item').length > 0 && ![...{OVERLAYS}.querySelectorAll('.menu button.item')].some((x) => x.textContent.trim() === 'Auto-download their files')"),
        "anotherim.store.ui.closeMenu(); anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences', { section: 'storage' })",
        "",
        ('Data and storage lists Reed, his address under his name, below the auto-download switch, with Remove', f"(() => {{ const c = {PREFS}.querySelector('.attachments'); const rows = [...c.querySelectorAll('.row')]; const a = rows.findIndex((r) => r.matches('.autofetch') || !!r.querySelector('.autofetch')); const n = rows.findIndex((r) => r.classList.contains('trusted-senders')); const t = c.querySelector('.trusted-sender'); return a >= 0 && n === a + 1 && !!t && rows.indexOf(t) === n + 1 && t.textContent.includes('Reed') && t.textContent.includes('reed@example.net') && t.querySelector('.trail .btn').textContent.trim() === 'Remove'; }})()"),
        ('the row inside the card', f"(() => {{ const c = {PREFS}.querySelector('.attachments').getBoundingClientRect(); const r = {PREFS}.querySelector('.trusted-sender').getBoundingClientRect(); return r.left >= c.left - 1 && r.right <= c.right + 1; }})()"),
        f"{PREFS}.querySelector('.trusted-sender').scrollIntoView({{ block: 'center' }})",
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # The same switch as the menus show it, for the eye: Reed's member menu.
    *[(f'trusted senders menu{suffix}', width, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=reed] .occupant-menu').click()",
        "",
        ('Auto-download their files, off, its glyph drawn', f"(() => {{ const b = [...{OVERLAYS}.querySelectorAll('.menu button.item')].find((x) => x.textContent.trim() === 'Auto-download their files'); return !!b && b.getAttribute('aria-checked') === 'false' && !!b.querySelector('svg'); }})()"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('night', ' phone', 380))],
    ('occupant menu phone', 380, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        "",
        "anotherim.store.ui.closeMenu()",
        f"{sheet('aim-muc-details')}.querySelector('[data-nick=mira] .occupant-menu').click()",
        "",
        ('the hat lines, then Hats… before Copy address', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); const g = t.findIndex((x) => /^(Give hat|Take off) /.test(x)); return g >= 0 && t.at(-2) === 'Hats…' && t.indexOf('Hats…') > g && t.at(-1) === 'Copy address'; }})()"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 1 && m.top >= 0 && m.bottom <= innerHeight + 1; }})()"),
    ]),
    # "Manage members" (the user, 2026-11-21: "How to manage members?"),
    # Fluux's Manage Membership ported: the affiliation lists as tabs, the
    # ban list with its reasons, the MUC/Sub subscribers of a room we
    # moderate, a search field at the top and add by address at the bottom.
    *[(f'room members manage{suffix}', 1100, 720, [
        "anotherim.store.ui.open('room-members', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('the tabs, Members open, Subscribers in this MUC/Sub room we own', f"(() => {{ const r = {RM}; const t = [...r.querySelectorAll('[role=tab]')]; return t.map((b) => b.dataset.tab).join() === 'owner,admin,member,outcast,subscriber' && r.querySelector('[role=tab][aria-selected=true]').dataset.tab === 'member' && t.every((b) => b.scrollWidth <= b.clientWidth + 1); }})()"),
        ('the members by name, the address under a nick, Add… at the bottom', f"(() => {{ const r = {RM}; const rows = [...r.querySelectorAll('.person')]; return rows.map((x) => x.dataset.jid).join() === 'mira@example.org,ilmar@another.im,kadri@example.org' && r.querySelector('[data-jid=\"ilmar@another.im\"] .l2').textContent === 'ilmar@another.im' && r.querySelector('.add-row').textContent.trim() === 'Add…'; }})()"),
        ('the search field at the top, always there', f"{RM}.querySelector('#members-filter').placeholder === 'Find by name or address' && {RM}.querySelector('#members-filter').getBoundingClientRect().top < {RM}.querySelector('.person').getBoundingClientRect().top"),
        ('nothing sideways', RM_SIDEWAYS_NOT),
        f"{RM}.querySelector('[data-jid=\"ilmar@another.im\"] .person-menu').click()",
        ('an owner\'s menu on a member', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.join() === 'Make owner,Make admin,Remove,Ban…,Copy address'; }})()"),
        "anotherim.store.ui.closeMenu()",
        f"{RM}.querySelector('.add-row').click()",
        "",
        ('the add form: the address with its example, Member chosen in this tab', f"(() => {{ const f = {RM}.querySelector('form.add'); return !!f && f.querySelector('input[name=address]').placeholder === 'someone@example.org' && f.querySelector('select').value === 'member' && f.querySelector('[type=submit]').disabled; }})()"),
        ('nothing sideways with the form open', RM_SIDEWAYS_NOT),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'room members banned{suffix}', 1100, 720, [
        "anotherim.store.ui.open('room-members', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{RM}.querySelector('[data-tab=outcast]').click()",
        "",
        ('the ban list with its reason under the address', f"(() => {{ const r = {RM}; const b = r.querySelector('[data-jid=\"spam@bad.example\"]'); return r.querySelector('[role=tab][aria-selected=true]').dataset.tab === 'outcast' && !!b && b.querySelector('.l1').textContent.trim() === 'spam@bad.example' && b.querySelector('.reason').textContent === 'Spam links'; }})()"),
        f"{RM}.querySelector('[data-jid=\"spam@bad.example\"] .person-menu').click()",
        ('Unban in its menu, no Ban', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Unban') && !t.includes('Ban…') && !t.includes('Remove'); }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'room members subscribers{suffix}', 1100, 720, [
        "anotherim.store.ui.open('room-members', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        f"{RM}.querySelector('[data-tab=subscriber]').click()",
        "",
        ('the subscribers: a nick alone where the room gives no address, without a menu', f"(() => {{ const r = {RM}; const o = r.querySelector('[data-nick=oskar]'); const m = r.querySelector('[data-jid=\"mira@example.org\"]'); return !!o && !o.querySelector('.person-menu') && !o.querySelector('.l2') && !!m && !!m.querySelector('.person-menu') && r.querySelector('.add-row').textContent.trim() === 'Subscribe someone…'; }})()"),
        f"{RM}.querySelector('.add-row').click()",
        "",
        ('the subscribe form asks an address and a nickname', f"(() => {{ const f = {RM}.querySelector('form.add'); return !!f && !!f.querySelector('input[name=address]') && !!f.querySelector('input[name=nick]') && !f.querySelector('select'); }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'room members phone{suffix}', 380, 720, [
        "anotherim.store.ui.open('room-members', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('the whole window, the five tabs inside it, each word whole', f"(() => {{ const t = [...{RM}.querySelectorAll('[role=tab]')]; return t.length === 5 && t.every((b) => {{ const q = b.getBoundingClientRect(); return q.left >= 0 && q.right <= innerWidth && b.scrollWidth <= b.clientWidth + 1; }}); }})()"),
        ('rows inside the window', f"[...{RM}.querySelectorAll('.person')].every((x) => x.getBoundingClientRect().right <= innerWidth)"),
        ('nothing sideways', RM_SIDEWAYS_NOT),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # The Hats sheet puts a hat on anyone by address, absent members too (the
    # user, 2026-11-21: "How to grant someone a hat?").
    *[(f'room hats put on{suffix}', 1100, 720, [
        "anotherim.store.ui.open('room-hats', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('each hat has Put on… beside Destroy', f"(() => {{ const r = {sheet('aim-room-hats')}; const rows = [...r.querySelectorAll('.hats-list > li')]; return rows.length === 2 && rows.every((li) => !!li.querySelector('.put-on') && !!li.querySelector('.destroy')); }})()"),
        f"{sheet('aim-room-hats')}.querySelector('[data-uri=\"urn:uuid:5b0e1c6e-hat-docs\"] .put-on').click()",
        "",
        ('Put on asks for an address', "anotherim.store.ui.state.dialog?.type === 'prompt' && anotherim.store.ui.state.dialog.title === 'Put on Docs'"),
        "anotherim.store.ui.cancelDialog()",
        "",
        ('each hat has a pencil (Edit hat) too, and New hat… is one line: its glyph beside its words', f"(() => {{ const r = {sheet('aim-room-hats')}; const n = r.querySelector('.new-hat'); const g = n.querySelector('svg').getBoundingClientRect(); const w = n.getBoundingClientRect(); return r.querySelectorAll('.hats-list > li .edit').length === 2 && w.height < 44 && g.top > w.top && g.bottom < w.bottom; }})()"),
        ('cancelled, nothing put on and the sheet as it was', f"!anotherim.store.ui.state.dialog && {sheet('aim-room-hats')}.querySelectorAll('.put-on').length === 2"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # XEP-0317 hats in colour (the user, 2026-11-21: "they don't have
    # colors"): New hat… is a name and a colour -- Auto, the XEP-0392
    # colour of the hat's URI, and eight hues sent as hats#hue -- with the
    # pill as it will look; each swatch and the pill filled with its hue,
    # the pill's words 4.5:1 on it, in Night and Day, a phone's width too.
    *[(f'room hat editor{suffix}', width, 720, [
        PAL_JS,
        "anotherim.store.ui.open('room-hat-edit', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('a name, then Auto and eight hues in one row inside the sheet, Auto picked', f"(() => {{ const r = {sheet('aim-room-hat-edit')}; const b = [...r.querySelectorAll('.hues [role=radio]')]; const top = b[0].getBoundingClientRect().top; return !!r.querySelector('input[type=text]') && b.length === 9 && b.every((x) => Math.abs(x.getBoundingClientRect().top - top) < 1 && x.getBoundingClientRect().right <= innerWidth) && b[0].getAttribute('aria-checked') === 'true'; }})()"),
        ('Create waits for a name', f"{sheet('aim-room-hat-edit')}.querySelector('.save').disabled"),
        f"(() => {{ const i = {sheet('aim-room-hat-edit')}.querySelector('input[type=text]'); i.value = 'Moderator on duty'; i.dispatchEvent(new Event('input')); {sheet('aim-room-hat-edit')}.querySelectorAll('.hues [role=radio]')[6].click(); }})()",
        "",
        ('every hue its own colour, filled', f"(() => {{ const p = __pal; const c = [...{sheet('aim-room-hat-edit')}.querySelectorAll('.hues [role=radio]:not(.auto)')].map((b) => p.css(b, 'background-color')); return new Set(c).size === 8; }})()"),
        ('the pill as it will look, in the picked hue, its words 4.5:1 on its fill', f"(() => {{ const p = __pal; const h = {sheet('aim-room-hat-edit')}.querySelector('.preview .hat'); return h.textContent === 'Moderator on duty' && h.classList.contains('hued') && p.cr(p.css(h, 'color'), p.css(h, 'background-color')) >= 4.5; }})()"),
        ('Create is open now', f"!{sheet('aim-room-hat-edit')}.querySelector('.save').disabled"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    # The pills in the members pane, Night and Day: filled, words 4.5:1.
    *[(f'room hat pills{suffix}', 1100, 720, [
        PAL_JS,
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        "",
        ('the hats filled in their hues, two hues, words 4.5:1 on each', f"(() => {{ const p = __pal; const h = [...{sheet('aim-muc-details')}.querySelectorAll('.occupant .hat.hued')]; return h.length >= 2 && new Set(h.map((x) => p.css(x, 'background-color'))).size >= 2 && h.every((x) => p.cr(p.css(x, 'color'), p.css(x, 'background-color')) >= 4.5); }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # MUC2 rooms with channels (lane UI, gc3): the mock's room `another`
    # owned, its three text channels under the room's row in the chat list
    # (the row's picture and name, "3 channels", the channels set in under
    # it), the room's page, a channel's presets, a new room, an invite link
    # made and the card a link opens. Night and Day, a phone's width too.
    *[(f'muc2 chat list{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        ('the room\'s row above its three channels, each set in under it, by its own name', f"(() => {{ const L = {LIST}; const h = L.querySelector('li.muc2-head[data-room=\"another@muc2.another.im\"]'); if (!h) return false; const lis = [...L.querySelectorAll('ul.chats > li')]; const at = lis.indexOf(h); const ch = lis.slice(at + 1, at + 4); return h.querySelector('.name').textContent === 'Another IM' && h.querySelector('.preview').textContent === '3 channels' && ch.every((li) => li.classList.contains('muc2-channel')) && ch.map((li) => li.querySelector('.name').textContent).join() === 'general,dev,releases' && ch.every((li) => li.querySelector('.face').getBoundingClientRect().left > h.querySelector('.face').getBoundingClientRect().left + 10); }})()"),
        ('the fold chevron inside the row, nothing sideways', f"(() => {{ const L = {LIST}; const f = L.querySelector('li.muc2-head .fold').getBoundingClientRect(); const h = L.querySelector('li.muc2-head').getBoundingClientRect(); const sc = L.querySelector('.scroll'); return f.right <= h.right + 0.5 && f.width > 0 && sc.scrollWidth <= sc.clientWidth + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    *[(f'muc2 chat list folded{suffix}', 1100, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        f"{LIST}.querySelector('li.muc2-head .fold').click()",
        "",
        ('folded: the row alone, the channels\' unread on it', f"(() => {{ const L = {LIST}; return L.querySelectorAll('li.muc2-channel').length === 0 && L.querySelector('li.muc2-head .badge')?.textContent === '2'; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'muc2 room{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        ('the room: its name, members, how one joins; its channels by category, the voice ones rows of their own', f"(() => {{ const r = {sheet('aim-muc2-room')}; return r.querySelector('.room-name')?.textContent === 'Another IM' && r.querySelector('.members').textContent === '42 members' && r.querySelector('.join-model').textContent === 'Anyone can join' && [...r.querySelectorAll('.channels li.text .l1')].map((x) => x.textContent).join() === 'general,dev,releases' && !r.querySelector('.channels li.later') && r.querySelectorAll('.channels li.voice aim-muc2-voice-channel').length === 2 && [...r.querySelectorAll('.channels .cat')].map((x) => x.textContent).join() === 'Text,Voice'; }})()"),
        ('the owner\'s verbs, each inside the sheet', f"(() => {{ const r = {sheet('aim-muc2-room')}; const b = [...r.querySelectorAll('.actions .btn')]; return b.map((x) => x.textContent.trim()).join() === 'New channel…,Invite link…,Room settings…,Hats…,Delete room…' && b.every((x) => x.getBoundingClientRect().right <= innerWidth); }})()"),
        ('a lock on each text channel for who may see and write', f"{sheet('aim-muc2-room')}.querySelectorAll('.channels li.text .access').length === 3"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # MUC2 voice channels (lane UIV, gc3): the room page's two voice
    # channels with who is in each call (the mock's Voice: Pavel's camera,
    # Mira muted, Kalev live; Stage: Liis's hand), an owner's menu button on
    # each row; then Voice joined into the group-call grid -- "Not
    # end-to-end encrypted" under its title, Camera, Mute, Deafen, Share
    # screen and Leave, four tiles with their marks, Pavel's menu with the
    # moderator's actions. Night and Day, a phone's width too.
    *[(f'muc2 voice room{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        ('Voice: three in it, each with their marks, a Live badge for the screen', f"(() => {{ const v = {sheet('aim-muc2-room')}.querySelector('li.voice[data-jid=\"another.voice@muc2.another.im\"] aim-muc2-voice-channel')?.shadowRoot; if (!v) return false; const m = (id) => [...v.querySelectorAll(`li[data-occupant=${{id}}] [data-mark]`)].map((x) => x.dataset.mark).join(); return v.querySelector('.l2')?.textContent === '3 in voice' && m('occ-pavel') === 'camera' && m('occ-mira') === 'muted' && m('occ-kalev') === 'screen' && v.querySelector('li[data-occupant=occ-kalev] .live')?.textContent === 'Live'; }})()"),
        ('Stage: a raised hand', f"!!{sheet('aim-muc2-room')}.querySelector('li.voice[data-jid=\"another.stage@muc2.another.im\"] aim-muc2-voice-channel')?.shadowRoot.querySelector('li[data-occupant=occ-liis] [data-mark=hand]')"),
        ('an owner\'s menu button on each row, inside the sheet, nothing sideways', f"(() => {{ const v = {sheet('aim-muc2-room')}.querySelector('li.voice[data-jid=\"another.voice@muc2.another.im\"] aim-muc2-voice-channel').shadowRoot; const b = [...v.querySelectorAll('[data-action=occupant-menu]')]; return b.length === 3 && b.every((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right <= innerWidth) && document.scrollingElement.scrollWidth <= innerWidth; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    *[(f'muc2 voice call{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        ('the Voice row is there to join', f"!!{sheet('aim-muc2-room')}.querySelector('li.voice[data-jid=\"another.voice@muc2.another.im\"] aim-muc2-voice-channel')?.shadowRoot.querySelector('li[data-occupant=occ-pavel]')"),
        f"{sheet('aim-muc2-room')}.querySelector('li.voice[data-jid=\"another.voice@muc2.another.im\"] aim-muc2-voice-channel').shadowRoot.querySelector('button.pick').click()",
        "",
        ('the grid: Voice, live, "Not end-to-end encrypted" under the title', f"(() => {{ const g = {sheet('aim-group-call-view')}; return g.querySelector('[data-testid=groupcall-title]')?.textContent === 'Voice' && g.querySelector('[data-testid=groupcall-e2ee]')?.textContent.trim() === 'Not end-to-end encrypted' && /\\d:\\d\\d$/.test(g.querySelector('.status').textContent.trim()); }})()"),
        ('Camera, Mute, Deafen, Share screen and Leave, inside the window', f"(() => {{ const b = [...{sheet('aim-group-call-view')}.querySelectorAll('.controls [data-action]')]; return b.map((x) => x.dataset.action).join() === 'camera,mute,deafen,screen,leave' && b.every((x) => x.getBoundingClientRect().right <= innerWidth && x.getBoundingClientRect().bottom <= innerHeight); }})()"),
        ('four tiles, Mira muted, Kalev sharing, a menu on the others\' tiles', f"(() => {{ const g = {sheet('aim-group-call-view')}; const t = (n) => g.querySelector(`aim-call-tile[data-tile=${{n}}]`); return g.querySelectorAll('aim-call-tile').length === 4 && !!t('mira').shadowRoot.querySelector('[data-mark=muted]') && !!t('kalev').shadowRoot.querySelector('[data-mark=screen]') && ['pavel', 'mira', 'kalev'].every((n) => !!t(n).shadowRoot.querySelector('.more')) && !t('self').shadowRoot.querySelector('.more'); }})()"),
        f"{sheet('aim-group-call-view')}.querySelector('[data-action=deafen]').click()",
        "",
        ('Deafen pressed, our tile deafened', f"(() => {{ const g = {sheet('aim-group-call-view')}; return g.querySelector('[data-action=deafen]').getAttribute('aria-pressed') === 'true' && !!g.querySelector('aim-call-tile[data-tile=self]').shadowRoot.querySelector('[data-mark=deaf]'); }})()"),
        f"{sheet('aim-group-call-view')}.querySelector('aim-call-tile[data-tile=pavel]').shadowRoot.querySelector('.more').click()",
        "",
        ('Pavel\'s menu: Mute, Stop camera, Deafen, Move to…, Disconnect, inside the window', f"(() => {{ const l = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; return l.map((b) => b.textContent.trim()).join('|') === 'Mute|Stop camera|Deafen|Move to…|Disconnect' && l.every((b) => b.getBoundingClientRect().right <= innerWidth + 0.5 && b.getBoundingClientRect().left >= -0.5); }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    *[(f'muc2 access{suffix}', 1100, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-access', { acc: 'ann@another.im', jid: 'another@muc2.another.im', channel: 'another.releases@muc2.another.im', name: 'releases' })",
        "",
        ('the four presets, announcements picked for releases', f"(() => {{ const r = {sheet('aim-muc2-access')}; const i = [...r.querySelectorAll('.presets input[type=radio]')]; return i.length === 4 && r.querySelector('input[value=announcements]').checked; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'muc2 create{suffix}', width, 720, [
        "anotherim.store.ui.open('muc2-create', { acc: 'ann@another.im' })",
        "",
        ('a name, a description, the channels to start with, who can join, listed', f"(() => {{ const r = {sheet('aim-muc2-create')}; return !!r.querySelector('input.name') && !!r.querySelector('input.description') && r.querySelectorAll('select.template option').length === 3 && r.querySelectorAll('select.join-model option').length === 4 && !!r.querySelector('input.listed') && r.querySelector('.create').disabled; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # A new room's address (lane SL, 2026-11-22): made from the name as it
    # is typed, a Russian one in Latin, between nothing and "@<service>",
    # the hint for a private group; a dot refused under the field; a taken
    # one said under the field with the dialog kept. Night and Day, phone too.
    *[(f'muc2 create address{suffix}', width, 720, [
        "anotherim.store.ui.open('muc2-create', { acc: 'ann@another.im' })",
        "",
        f"(() => {{ const i = {sheet('aim-muc2-create')}.querySelector('input.name'); i.value = 'Любит тебя'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the address made from the name, in Latin, the service after it, the hint for a private group, all inside the sheet', f"(() => {{ const r = {sheet('aim-muc2-create')}; const s = r.querySelector('input.slug'); const a = [...r.querySelectorAll('.address-row .affix')]; return s.value === 'lyubit-tebya' && a.map((x) => x.textContent).join() === '@muc2.another.im' && r.querySelector('.address .hint').textContent === 'Leave empty for a random address' && [s, ...a].every((x) => x.getBoundingClientRect().right <= innerWidth && x.getBoundingClientRect().width > 0) && document.documentElement.scrollWidth <= innerWidth + 1; }})()"),
        f"(() => {{ const i = {sheet('aim-muc2-create')}.querySelector('input.slug'); i.value = 'my.room'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('a dot refused under the field, Create shut', f"(() => {{ const r = {sheet('aim-muc2-create')}; return r.querySelector('.address .field-error')?.textContent === 'Letters, digits, - and _ only' && r.querySelector('.create').disabled && r.querySelector('input.slug').getAttribute('aria-invalid') === 'true'; }})()"),
        f"(() => {{ const i = {sheet('aim-muc2-create')}.querySelector('input.slug'); i.value = 'another'; i.dispatchEvent(new Event('input')); }})()",
        "",
        f"{sheet('aim-muc2-create')}.querySelector('form').requestSubmit()",
        "",
        ('a taken address said under its field, the dialog kept', f"(() => {{ const r = {sheet('aim-muc2-create')}; const e = r.querySelector('.address .field-error'); return e?.textContent === 'This address is taken' && e.getBoundingClientRect().right <= innerWidth && !r.querySelector('p.error'); }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    # A new channel's address: "<room>." before it, "@<service>" after.
    *[(f'muc2 channel address{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-channel-new', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        f"(() => {{ const i = {sheet('aim-muc2-channel-new')}.querySelector('input.name'); i.value = 'Новости'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the channel\'s address between the room and the service, inside the sheet', f"(() => {{ const r = {sheet('aim-muc2-channel-new')}; const s = r.querySelector('input.slug'); const a = [...r.querySelectorAll('.address-row .affix')]; return s.value === 'novosti' && a.map((x) => x.textContent).join() === 'another.,@muc2.another.im' && [s, ...a].every((x) => x.getBoundingClientRect().right <= innerWidth) && s.getBoundingClientRect().width >= 40 && document.documentElement.scrollWidth <= innerWidth + 1; }})()"),
        ('nothing to scroll in the sheet', f"(() => {{ const b = {sheet('aim-muc2-channel-new')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollHeight <= b.clientHeight + 1 && b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # A room joined has a tag of its own, every channel of the room under
    # it, the ones not joined dimmed; a press on one joins it and opens its
    # chat with no sheet between (the user, 2026-11-22).
    *[(f'muc2 room tag{suffix}', width, 720, [
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        f"{sheet('aim-muc2-room')}.querySelector('.join').click()",
        "",
        "anotherim.store.ui.closeKind('muc2-room')",
        "",
        ('the room\'s tag in the bar', f"[...{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelectorAll('.tab')].some((t) => t.textContent.includes('Another IM'))"),
        f"[...{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelectorAll('.tab')].find((t) => t.textContent.includes('Another IM')).click()",
        "",
        ('under it the room, its lobby, then dev, releases, Voice and Stage not joined, dimmed, in the room\'s order, the voice rows live', f"(() => {{ const L = {LIST}; const lis = [...L.querySelectorAll('ul.chats > li')]; const ch = lis.filter((li) => li.classList.contains('muc2-channel')); return lis[0]?.classList.contains('muc2-head') && ch.map((li) => li.querySelector('.name').textContent).join() === 'general,dev,releases,Voice,Stage' && ch.slice(1).every((li) => li.classList.contains('muc2-ghost')) && !L.querySelector('li.muc2-ghost.later') && [...L.querySelectorAll('li.muc2-ghost.voice button.row')].every((b) => b.getAttribute('aria-disabled') === 'false') && L.querySelector('.scroll').scrollWidth <= L.querySelector('.scroll').clientWidth + 1; }})()"),
        f"{LIST}.querySelector('li.muc2-ghost[data-jid=\"another.dev@muc2.another.im\"] button.row').click()",
        "",
        ('a press on dev joins it and opens its chat, no sheet', f"anotherim.store.state.openChat === 'another.dev@muc2.another.im' && anotherim.store.ui.state.sheets.length === 0 && !!{SHELL}.querySelector('aim-chat-view')"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # The same, left on the room's tag: the shot of the bar and the channels.
    *[(f'muc2 room tag list{suffix}', width, 720, [
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        f"{sheet('aim-muc2-room')}.querySelector('.join').click()",
        "",
        "anotherim.store.ui.closeKind('muc2-room')",
        "",
        ('the room\'s tag in the bar', f"[...{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelectorAll('.tab')].some((t) => t.textContent.includes('Another IM'))"),
        f"[...{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelectorAll('.tab')].find((t) => t.textContent.includes('Another IM')).click()",
        "",
        ('under it the room, its lobby, then dev, releases, Voice and Stage not joined, dimmed, in the room\'s order, the voice rows live', f"(() => {{ const L = {LIST}; const lis = [...L.querySelectorAll('ul.chats > li')]; const ch = lis.filter((li) => li.classList.contains('muc2-channel')); return lis[0]?.classList.contains('muc2-head') && ch.map((li) => li.querySelector('.name').textContent).join() === 'general,dev,releases,Voice,Stage' && ch.slice(1).every((li) => li.classList.contains('muc2-ghost')) && !L.querySelector('li.muc2-ghost.later') && [...L.querySelectorAll('li.muc2-ghost.voice button.row')].every((b) => b.getAttribute('aria-disabled') === 'false') && L.querySelector('.scroll').scrollWidth <= L.querySelector('.scroll').clientWidth + 1; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # A voice channel's row in the list (lane UIV): live, one press joins
    # its call into the group-call grid, as the room page's voice row does.
    *[(f'muc2 voice row{suffix}', width, 720, [
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        f"{sheet('aim-muc2-room')}.querySelector('.join').click()",
        "",
        "anotherim.store.ui.closeKind('muc2-room')",
        "",
        f"[...{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelectorAll('.tab')].find((t) => t.textContent.includes('Another IM')).click()",
        "",
        ('Voice\'s row is live, Stage\'s too', f"(() => {{ const L = {LIST}; const v = L.querySelector('li.muc2-ghost.voice[data-jid=\"another.voice@muc2.another.im\"] button.row'); return !!v && v.getAttribute('aria-disabled') === 'false' && L.querySelectorAll('li.muc2-ghost.voice').length === 2 && !L.querySelector('li.muc2-ghost.later'); }})()"),
        f"{LIST}.querySelector('li.muc2-ghost.voice[data-jid=\"another.voice@muc2.another.im\"] button.row').click()",
        "",
        ('one press: the grid of Voice, "Not end-to-end encrypted", Deafen among the buttons', f"(() => {{ const g = {sheet('aim-group-call-view')}; return g.querySelector('[data-testid=groupcall-title]')?.textContent === 'Voice' && !!g.querySelector('[data-testid=groupcall-e2ee]') && !!g.querySelector('.controls [data-action=deafen]') && g.querySelectorAll('aim-call-tile').length === 4; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    # The room's page: a channel picked closes it and opens the channel.
    *[(f'muc2 room channel click{suffix}', 1100, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-room', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        f"{sheet('aim-muc2-room')}.querySelector('li[data-jid=\"another.dev@muc2.another.im\"] button.pick').click()",
        "",
        ('the page gone, dev open', "anotherim.store.ui.state.sheets.length === 0 && anotherim.store.state.openChat === 'another.dev@muc2.another.im'"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'muc2 invite link{suffix}', width, 720, [
        "anotherim.backend.notify('mock', 'muc2_room', {})",
        "",
        "anotherim.store.ui.open('muc2-invite', { acc: 'ann@another.im', jid: 'another@muc2.another.im' })",
        "",
        f"{sheet('aim-muc2-invite')}.querySelector('form').requestSubmit()",
        "",
        ('the landing page with its code, the xmpp: address, when it expires', f"(() => {{ const r = {sheet('aim-muc2-invite')}; const l = r.querySelector('input.landing')?.value ?? ''; return l.startsWith('https://muc2.another.im/i/#xmpp:another@muc2.another.im?join;password=') && r.querySelector('input.uri').value === l.split('#')[1] && !!r.querySelector('aim-qr-code') && !!r.querySelector('.expires'); }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    *[(f'muc2 join card{suffix}', width, 720, [
        "anotherim.store.ui.open('muc2-join', { acc: 'ann@another.im', link: 'xmpp:pond@muc2.another.im?join;password=Zk3vQm9xT1bR4yW8nA2cEg' })",
        "",
        ('the card: the room, who invited, members and online, Join', f"(() => {{ const r = {sheet('aim-muc2-join')}; const c = r.querySelector('.preview-card'); return !!c && c.querySelector('.room-name').textContent === 'The duck pond' && c.querySelector('.inviter').textContent === 'Invited by pavel' && c.querySelectorAll('.chip').length === 2 && c.querySelector('.join').getBoundingClientRect().width > 0; }})()"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380))],
    *[(f'muc2 join listing{suffix}', 1100, 720, [
        "anotherim.store.ui.open('muc2-join', { acc: 'ann@another.im' })",
        "",
        ('the link field, then the public rooms', f"(() => {{ const r = {sheet('aim-muc2-join')}; return !!r.querySelector('#muc2-link') && [...r.querySelectorAll('.listing li')].map((li) => li.dataset.jid).join() === 'another@muc2.another.im,tcl9@muc2.another.im'; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # Invite… where it is looked for (the user, 2026-10-25: "i cannot invite
    # anyone there is just no option"): the members page's bar, on its left.
    ('room people invite', 1100, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('Invite… on the left of the bar along the bottom, its glyph and its word', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('[slot=actions].action.invite'); const c = r.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); const q = b.getBoundingClientRect(); return b.textContent.trim() === 'Invite…' && q.left - c.left < 40 && c.bottom - q.bottom < 30 && q.width > 60 && b.querySelector('svg').getBoundingClientRect().width === 20; }})()"),
        ('a right-click on a row is its menu at the pointer, never the webview\'s', f"(() => {{ const a = {sheet('aim-muc-details')}.querySelector('[data-nick=mira] aim-avatar'); const e = new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: 300, clientY: 200 }}); a.dispatchEvent(e); return e.defaultPrevented && anotherim.store.ui.state.menu?.title === 'mira'; }})()"),
        "anotherim.store.ui.closeMenu()",
        ('a right-click between the rows shows nothing', f"(() => {{ const m = {sheet('aim-muc-details')}.querySelector('.members'); const e = new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true }}); m.dispatchEvent(e); return e.defaultPrevented && !anotherim.store.ui.state.menu; }})()"),
    ]),
    ('room people invite phone', 380, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('Invite… along the bottom of the whole-window sheet, inside the screen', f"(() => {{ const q = {sheet('aim-muc-details')}.querySelector('.action.invite').getBoundingClientRect(); return q.left >= 0 && q.right <= innerWidth && q.bottom <= innerHeight && q.bottom > innerHeight - 70; }})()"),
    ]),
    # The invite picker: the contacts not in the room, multi-select, a line
    # to go with it, and someone outside the roster by address.
    ('invite picker', 1100, 720, [
        "anotherim.store.ui.open('muc-invite', { acc: 'ann@another.im', jid: 'tacky@conference.another.im', name: 'tacky' })",
        "",
        ('the heading names the room; Invite by address… leads; nobody in the room is offered', f"(() => {{ const s = {sheet('aim-chat-picker')}; const j = [...s.querySelectorAll('.picker-row[data-jid]')].map((b) => b.dataset.jid); return s.querySelector('aim-sheet').getAttribute('heading') === 'Invite to tacky' && s.querySelector('.picker-row').classList.contains('by-address') && j.length > 0 && !j.some((x) => ['pavel@another.im', 'mira@example.org', 'reed@example.net', 'ann@another.im'].includes(x)); }})()"),
        ('Select people waits, disabled, under the line to go with it', f"(() => {{ const s = {sheet('aim-chat-picker')}; const b = s.querySelector('.picker-action'); const w = s.querySelector('#invite-why').getBoundingClientRect(); return b.disabled && b.textContent.trim() === 'Select people' && w.height >= 30 && w.bottom <= b.getBoundingClientRect().top; }})()"),
        f"{sheet('aim-chat-picker')}.querySelector('.picker-row[data-jid]').click()",
        ('a tick, and the button names them', f"(() => {{ const s = {sheet('aim-chat-picker')}; return s.querySelectorAll('.picker-row[aria-pressed=true]').length === 1 && s.querySelector('.picker-action').textContent.trim().startsWith('Invite ') && !s.querySelector('.picker-action').disabled; }})()"),
        f"(() => {{ const i = {sheet('aim-chat-picker')}.querySelector('#new-chat-jid'); i.value = 'zoe@example.com'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('a typed address no row has is offered as Invite <address>', f"{sheet('aim-chat-picker')}.querySelector('.picker-address .name').textContent === 'Invite zoe@example.com'"),
        f"{sheet('aim-chat-picker')}.querySelector('.picker-address').click()",
        "",
        ('ticked under By address, the count on the button', f"(() => {{ const s = {sheet('aim-chat-picker')}; return [...s.querySelectorAll('.section')].some((x) => x.textContent.trim() === 'By address') && s.querySelector('.picker-row[data-jid=\"zoe@example.com\"]').getAttribute('aria-pressed') === 'true' && s.querySelector('.picker-action').textContent.trim() === 'Invite 2 people'; }})()"),
    ]),
    ('invite picker phone', 380, 720, [
        "anotherim.store.ui.open('muc-invite', { acc: 'ann@another.im', jid: 'tacky@conference.another.im', name: 'tacky' })",
        "",
        ("the picker's dots and badges sit on their 44px pictures' circles", faces_on_circle(sheet('aim-chat-picker'), need_dot=False)),
        f"{sheet('aim-chat-picker')}.querySelector('.picker-row[data-jid]').click()",
        ('the picker takes the whole window, nothing sideways', f"(() => {{ const s = {sheet('aim-chat-picker')}; const c = s.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); const l = s.querySelector('.picker-list'); return c.width === innerWidth && c.height === innerHeight && l.scrollWidth <= l.clientWidth + 1; }})()"),
        ('the line and the button along the bottom, inside the screen', f"(() => {{ const s = {sheet('aim-chat-picker')}; const w = s.querySelector('#invite-why').getBoundingClientRect(); const b = s.querySelector('.picker-action').getBoundingClientRect(); return w.left >= 0 && w.right <= innerWidth && b.width > innerWidth - 60 && b.bottom <= innerHeight && w.bottom <= b.top; }})()"),
    ]),
    # Find people is the server's people directory, one field (2026-10-21:
    # "I am queuing his name or his number or his isikukood and the server
    # returns a contact").
    ('find people', 1100, 720, [
        "anotherim.store.ui.open('find-people', { acc: 'ann@another.im' })",
        ('one line saying what it searches, one field and Search, no networks', f"(() => {{ const s = {FP}; return s.querySelector('.intro').textContent.trim() === 'People on another.im who chose to be listed, by name, phone or code.' && !!s.querySelector('#find-text') && !!s.querySelector('.search') && !s.querySelector('.section, .network'); }})()"),
        f"(() => {{ const i = {FP}.querySelector('#find-text'); i.value = 'Riho'; i.dispatchEvent(new Event('input')); }})()",
        f"{FP}.querySelector('.search').click()",
        ('a name finds Riho Moisaar, with Open chat and Add', f"(() => {{ const h = {FP}.querySelectorAll('.hits .hit'); return h.length === 1 && h[0].dataset.jid === 'riho@another.im' && h[0].querySelector('.l1').textContent === 'Riho Moisaar' && [...h[0].querySelectorAll('button')].map((b) => b.textContent.trim()).join() === 'Open chat,Add'; }})()"),
        f"(() => {{ const i = {FP}.querySelector('#find-text'); i.value = '38207162722'; i.dispatchEvent(new Event('input')); }})()",
        f"{FP}.querySelector('.search').click()",
        ('so does his personal code', f"[...{FP}.querySelectorAll('.hits .hit')].map((h) => h.dataset.jid).join() === 'riho@another.im'"),
        f"(() => {{ const i = {FP}.querySelector('#find-text'); i.value = '+372 5550 1234'; i.dispatchEvent(new Event('input')); }})()",
        f"{FP}.querySelector('.search').click()",
        ('and his phone number, spaces and all', f"[...{FP}.querySelectorAll('.hits .hit')].map((h) => h.dataset.jid).join() === 'riho@another.im'"),
        ('the rows fit the sheet', f"(() => {{ const b = {FP}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    # Add contact, from Contacts & Bookmarks: an address, a Matrix ID, a
    # Telegram @username once linked, a phone number.
    ('add contact', 1100, 720, [
        "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
        "",
        ('Add contact… leads the two ways in on the bar, no Find on Telegram beside them even linked', f"[...{CB}.querySelectorAll('[slot=actions].action')].map((b) => b.dataset.action).join() === 'add-contact,find-people'"),
        f"{CB}.querySelector('.action[data-action=add-contact]').click()",
        ('the sheet: one field, and what the server reaches under it', f"(() => {{ const s = {AC}; return !!s.querySelector('#add-text') && s.querySelector('.reach').textContent.trim() === 'another.im address · Telegram @username · phone (Telephone)'; }})()"),
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = 'zoe@example.net'; i.dispatchEvent(new Event('input')); }})()",
        ('an address is a row at once, with Add', f"(() => {{ const h = {AC}.querySelectorAll('.hits .hit'); return h.length === 1 && h[0].dataset.jid === 'zoe@example.net' && h[0].querySelector('.add').textContent.trim() === 'Add'; }})()"),
        # #59: someone in the roster is a contact already: Message, not Add.
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = 'Reed@example.net'; i.dispatchEvent(new Event('input')); }})()",
        ('a contact already: Message and "In your contacts", no Add', f"(() => {{ const h = {AC}.querySelectorAll('.hits .hit'); return h.length === 1 && h[0].classList.contains('known') && h[0].querySelector('.message').textContent.trim() === 'Message' && !h[0].querySelector('.add') && h[0].querySelector('.l2').textContent.includes('In your contacts'); }})()"),
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = '@alice_example'; i.dispatchEvent(new Event('input')); }})()",
        ('a Telegram @username is asked of the linked gateway; the contact it names is one already: Message', f"(() => {{ const h = {AC}.querySelector('.hits .hit[data-kind=telegram]'); return !!h && h.dataset.jid === '100200300@telegram.another.im' && !!h.querySelector('.message') && !h.querySelector('.add'); }})()"),
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = '+372 5550 0001'; i.dispatchEvent(new Event('input')); }})()",
        ('a phone number is the telephone gateway\'s address', f"(() => {{ const h = {AC}.querySelector('.hits .hit[data-kind=sip]'); return !!h && h.dataset.jid === '+37255500001@sip.another.im'; }})()"),
        ('the rows fit the sheet', f"(() => {{ const b = {AC}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    ('add contact known phone', 360, 720, [
        "anotherim.store.ui.open('add-contact', { acc: 'ann@another.im' })",
        "",
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = '@alice_example'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the Telegram contact found by @username offers Message, inside the screen', f"(() => {{ const h = {AC}.querySelector('.hits .hit[data-kind=telegram]'); const b = h && h.querySelector('.message'); return !!b && b.getBoundingClientRect().right <= window.innerWidth && h.querySelector('.l1').textContent === 'Mari Kask' && h.querySelector('.l2').textContent === 'In your contacts'; }})()"),
        ('nothing sideways', f"(() => {{ const b = {AC}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth; }})()"),
    ], '', None, 'day'),
    ('add contact unlinked', 1100, 720, [
        "anotherim.store.backend.request('gateway', 'unregister', { acc: 'ann@another.im', jid: 'telegram.another.im' })",
        "anotherim.store.ui.open('add-contact', { acc: 'ann@another.im' })",
        ('not linked: Telegram is not named', f"{AC}.querySelector('.reach').textContent.trim() === 'another.im address · phone (Telephone)'"),
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = '@alice_example'; i.dispatchEvent(new Event('input')); }})()",
        ('and an @username reaches nothing, but says to link Telegram under Service discovery, with the way there', f"!{AC}.querySelector('.hits') && !{AC}.querySelector('.unreachable') && {AC}.querySelector('.telegram-unlinked').textContent.includes('Link Telegram under Service discovery to add Telegram contacts.') && {AC}.querySelector('.telegram-unlinked .open-networks').textContent.trim() === 'Service discovery'"),
        ('the line and its button fit the sheet', f"(() => {{ const b = {AC}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{AC}.querySelector('.telegram-unlinked .open-networks').click()",
        "",
        ('the button opens Service discovery over Add contact, at its gateways, Telegram there with Link…', f"anotherim.store.ui.state.sheets.map((x) => x.kind).join() === 'add-contact,disco' && !!{DISCO}.querySelector('.card.gateways .row.gateway[data-kind=telegram] .link')"),
        "anotherim.store.ui.close()",
        f"(() => {{ const i = {AC}.querySelector('#add-text'); i.value = 'just words'; i.dispatchEvent(new Event('input')); }})()",
        ('anything else unreachable says so as before', f"!{AC}.querySelector('.telegram-unlinked') && !!{AC}.querySelector('.unreachable')"),
    ]),
    # Calls, from the account menu (since 2026-11-01, right after Saved
    # messages): the account's call log (calls-sheet.ts), the mock's five
    # logged calls with Pavel, newest first, under a day heading.
    ('calls sheet', 1100, 720, [
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        f"{LIST}.querySelector('.title .me').click()",
        f"[...{OVERLAYS}.querySelector('.menu').querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Calls').click()",
        "",
        # At 1100 under Auto the log is a companion beside the chat (design §3b).
        ("the account menu's Calls opens the log of the account in front, beside the chat", "(() => { const s = anotherim.store.ui.attached('details'); return !!s && s.kind === 'calls' && s.props.acc === 'ann@another.im' && !anotherim.store.ui.state.sheets.length; })()"),
        ('five calls with Pavel under a day heading, newest first', f"(() => {{ const s = {CS}; const r = [...s.querySelectorAll('li.call')]; return r.length === 5 && r.every((x) => x.dataset.jid === 'pavel@another.im' && x.querySelector('.name').textContent.trim() === 'Pavel') && s.querySelector('li.day') !== null && r[0].querySelector('.title-text').textContent.trim() === 'Missed video call'; }})()"),
        ('the arrows red for the missed and declined, green for the rest', f"[...{CS}.querySelectorAll('li.call .arrow')].map((a) => a.classList.contains('arrow--bad') ? 'r' : 'g').join('') === 'rgggr'"),
        ('a call back on each, the camera for a video call', f"[...{CS}.querySelectorAll('li.call .back')].map((b) => b.getAttribute('aria-label')).join() === 'Video call,Audio call,Video call,Audio call,Audio call'"),
        ('a row is one line of avatar, name over what, and the glyph', f"(() => {{ const r = {CS}.querySelector('li.call'); const a = r.querySelector('aim-avatar').getBoundingClientRect(); const b = r.querySelector('.back').getBoundingClientRect(); return Math.round(a.width) === 40 && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 3 && b.left > a.right; }})()"),
        ('the rows fit the sheet', f"(() => {{ const b = {CS}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{CS}.querySelector('li.call button.row').click()",
        ('a tap opens the chat, the log staying beside it', "anotherim.store.ui.attached('details')?.kind === 'calls' && anotherim.store.state.openChat === 'pavel@another.im'"),
        "anotherim.store.ui.detach('details')",
    ]),
    ('calls sheet phone', 380, 720, [
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "anotherim.store.ui.open('calls', { acc: 'ann@another.im' })",
        ('the log takes the whole window', f"(() => {{ const c = {CS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width === innerWidth && c.height === innerHeight; }})()"),
        ('the rows do not scroll sideways, the glyph inside the window', f"(() => {{ const b = {CS}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); const g = {CS}.querySelector('li.call .back').getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && g.right <= innerWidth; }})()"),
    ]),
    # Service discovery's Gateways to external networks (the user, 2026-10-25: "we merge these two as a 'Gateways to external networks' section in the Service discovery menu").
    ('service discovery gateways', 1100, 720, [
        "anotherim.store.ui.open('disco', { acc: 'ann@another.im', section: 'gateways' })",
        "",
        ('a row per gateway: Telegram linked (registered, XEP-0077) with Unlink…, the telephone through the server', f"(() => {{ const r = [...{DISCO}.querySelectorAll('.row.gateway')]; return r.map((x) => x.dataset.kind + ':' + x.dataset.standing).join() === 'telegram:linked,sip:server' && r[0].querySelector('.standing').textContent.trim() === 'Linked' && r[0].querySelector('.unlink').textContent.trim() === 'Unlink…' && !r[0].querySelector('.link') && !{DISCO}.querySelector('.unlock') && !r[1].querySelector('.link, .unlink') && r[1].querySelector('.standing').textContent.trim() === 'Through your server'; }})()"),
        ('each with its icon and a chevron in', f"[...{DISCO}.querySelectorAll('.row.gateway')].map((x) => x.querySelector('.look .icon [data-icon]').dataset.icon + (x.querySelector('.in') ? '>' : '')).join() === 'telegram>,sip>'"),
        ('the rows fit the sheet', f"(() => {{ const b = {DISCO}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{DISCO}.querySelector('.row.gateway[data-kind=telegram] .in').click()",
        "",
        ('the chevron is Service discovery on the gateway', f"{DISCO}.querySelector('input.target').value === 'telegram.another.im' && {DISCO}.querySelector('.here').textContent.trim() === 'Telegram'"),
    ]),
    # Link… registers with the gateway (XEP-0077, the user, 2026-10-25: "yes. please use standard things wherever possible."):
    # the mock answers as tackygram does, the phone, then the code's form in the refusal, "wrong code", then linked.
    ('service discovery link', 1100, 720, [
        "anotherim.store.backend.request('gateway', 'unregister', { acc: 'ann@another.im', jid: 'telegram.another.im' })",
        "anotherim.store.ui.open('disco', { acc: 'ann@another.im' })",
        "",
        ('not linked: Not linked, and Link…', f"(() => {{ const r = {DISCO}.querySelector('.row.gateway[data-kind=telegram]'); return r.dataset.standing === 'unlinked' && r.querySelector('.standing').textContent.trim() === 'Not linked' && r.querySelector('.link').textContent.trim() === 'Link…'; }})()"),
        f"{DISCO}.querySelector('.row.gateway[data-kind=telegram] .link').click()",
        "",
        ("Link registers with the gateway in its own sheet over Service discovery: the gateway's first form", f"anotherim.store.ui.state.sheets.map((x) => x.kind).join() === 'disco,gateway-register' && {GREG}.querySelector('aim-sheet').getAttribute('heading') === 'Link Telegram' && (() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const seen = [{GREG}.querySelector('.instructions'), d.querySelector('.instructions')].filter((x) => x && x.getBoundingClientRect().height > 0 && x.textContent.trim().startsWith('Link your Telegram account')); return seen.length === 1; }})() && !!{GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-phone') && {GREG}.querySelector('.next').textContent.trim() === 'Next'"),
        f"(() => {{ const f = {GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-phone'); f.value = '+372 5550 0001'; f.dispatchEvent(new Event('input')); }})()",
        f"{GREG}.querySelector('.next').click()",
        "",
        ('the next form is the code, with the gateway\'s words over it and no refusal', f"!!{GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-code') && (() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const seen = [{GREG}.querySelector('.instructions'), d.querySelector('.instructions')].filter((x) => x && x.getBoundingClientRect().height > 0 && x.textContent.includes('login code')); const code = d.querySelector('#f-code'); return seen.length === 1 && seen[0].getBoundingClientRect().bottom <= code.getBoundingClientRect().top + 1; }})() && !{GREG}.querySelector('.refused')"),
        ('no Back at the code either (#63)', f"!{GREG}.querySelector('.back') && {GREG}.querySelector('.dismiss').textContent.trim() === 'Cancel'"),
        f"(() => {{ const f = {GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-code'); f.value = '11111'; f.dispatchEvent(new Event('input')); }})()",
        f"{GREG}.querySelector('.next').click()",
        "",
        ('a wrong code asks again, saying so', f"{GREG}.querySelector('.refused').textContent.trim() === 'wrong code' && !!{GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-code')"),
        ('the sheet fits', f"(() => {{ const b = {GREG}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"(() => {{ const f = {GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-code'); f.value = '12345'; f.dispatchEvent(new Event('input')); }})()",
        f"{GREG}.querySelector('.next').click()",
        "",
        ('the right one links: said, Close alone', f"{GREG}.querySelector('.linked').textContent.trim() === 'Telegram is linked.' && !{GREG}.querySelector('.next') && {GREG}.querySelector('.dismiss').textContent.trim() === 'Close'"),
        f"{GREG}.querySelector('.dismiss').click()",
        "",
        ('and the row stands linked, with Unlink…', f"(() => {{ const r = {DISCO}.querySelector('.row.gateway[data-kind=telegram]'); return r.dataset.standing === 'linked' && !!r.querySelector('.unlink'); }})()"),
    ]),
    ('service discovery link qr', 1100, 720, [
        "anotherim.store.backend.request('gateway', 'unregister', { acc: 'ann@another.im', jid: 'telegram.another.im' })",
        "anotherim.store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram' })",
        "",
        f"{GREG}.querySelector('.next').click()",
        "",
        ('a QR code to scan, drawn under its label, with no Next: it goes again by itself', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const i = d.querySelector('img.media'); return !!i && i.naturalWidth > 0 && d.querySelector('.fixed .label').textContent === 'QR code' && !{GREG}.querySelector('.next'); }})()"),
        # #56: the code was a tiny square in the corner of the sheet: it is
        # centred in the form and at least 240 px wide (the screen allowing),
        # square, on white in either theme, the instructions said once.
        ('the QR code centred, at least 240 px (or the whole width on a narrow screen), square, on white', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const i = d.querySelector('img.media.code').getBoundingClientRect(); const f = d.querySelector('form').getBoundingClientRect(); const bg = getComputedStyle(d.querySelector('img.media.code')).backgroundColor; return Math.abs((i.left - f.left) - (f.right - i.right)) <= 2 && (i.width >= 240 || i.width >= f.width - 1) && Math.abs(i.width - i.height) <= 1 && bg === 'rgb(255, 255, 255)'; }})()"),
        ('the instructions once, and no red line while the code waits to be scanned', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const own = {GREG}.querySelector('.instructions'); const form = d.querySelector('.instructions'); return !(own && form && own.textContent.trim() === form.textContent.trim()) && !{GREG}.querySelector('.refused'); }})()"),
        # #63: no Back; Cancel drops the QR code, and Link again starts at the choice.
        ('no Back beside the QR code, Cancel', f"!{GREG}.querySelector('.back') && {GREG}.querySelector('.dismiss').textContent.trim() === 'Cancel'"),
        f"{GREG}.querySelector('.dismiss').click()",
        "",
        ('Cancel closes the sheet', "!anotherim.store.ui.state.sheets.some((x) => x.kind === 'gateway-register')"),
        "anotherim.store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram' })",
        "",
        ('Link again starts at the choice of QR code or phone number, with Next and no Back', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; return !!d.querySelector('select') && !!d.querySelector('#f-phone') && !d.querySelector('img.media') && !!{GREG}.querySelector('.next') && !{GREG}.querySelector('.back'); }})()"),
    ]),
    ('service discovery link qr phone', 360, 720, [
        "anotherim.store.backend.request('gateway', 'unregister', { acc: 'ann@another.im', jid: 'telegram.another.im' })",
        "anotherim.store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram' })",
        "",
        f"{GREG}.querySelector('.next').click()",
        "",
        # #56: the code was a tiny square in the corner of the sheet: it is
        # centred in the form and at least 240 px wide (the screen allowing),
        # square, on white in either theme, the instructions said once.
        ('the QR code centred, at least 240 px (or the whole width on a narrow screen), square, on white', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const i = d.querySelector('img.media.code').getBoundingClientRect(); const f = d.querySelector('form').getBoundingClientRect(); const bg = getComputedStyle(d.querySelector('img.media.code')).backgroundColor; return Math.abs((i.left - f.left) - (f.right - i.right)) <= 2 && (i.width >= 240 || i.width >= f.width - 1) && Math.abs(i.width - i.height) <= 1 && bg === 'rgb(255, 255, 255)'; }})()"),
        ('the instructions once, and no red line while the code waits to be scanned', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; const own = {GREG}.querySelector('.instructions'); const form = d.querySelector('.instructions'); return !(own && form && own.textContent.trim() === form.textContent.trim()) && !{GREG}.querySelector('.refused'); }})()"),
        ('nothing sideways', "document.documentElement.scrollWidth <= window.innerWidth"),
        # #63: no Back; Cancel drops the QR code, and Link again starts at the choice.
        ('no Back beside the QR code, Cancel', f"!{GREG}.querySelector('.back') && {GREG}.querySelector('.dismiss').textContent.trim() === 'Cancel'"),
        f"{GREG}.querySelector('.dismiss').click()",
        "",
        ('Cancel closes the sheet', "!anotherim.store.ui.state.sheets.some((x) => x.kind === 'gateway-register')"),
        "anotherim.store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram' })",
        "",
        ('Link again starts at the choice of QR code or phone number, with Next and no Back', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; return !!d.querySelector('select') && !!d.querySelector('#f-phone') && !d.querySelector('img.media') && !!{GREG}.querySelector('.next') && !{GREG}.querySelector('.back'); }})()"),
    ], '', None, 'day'),
    # #63 at phone width: the phone number chosen, the code asked, Cancel,
    # and Link again starts at the choice, not at the code.
    ('service discovery link phone cancel', 360, 720, [
        "anotherim.store.backend.request('gateway', 'unregister', { acc: 'ann@another.im', jid: 'telegram.another.im' })",
        "anotherim.store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram' })",
        "",
        ('the choice of method, Cancel and Next, no Back', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; return !!d.querySelector('select') && !!d.querySelector('#f-phone') && !!{GREG}.querySelector('.next') && !{GREG}.querySelector('.back') && {GREG}.querySelector('.dismiss').textContent.trim() === 'Cancel'; }})()"),
        f"(() => {{ const f = {GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-phone'); f.value = '+372 5550 0001'; f.dispatchEvent(new Event('input')); }})()",
        f"{GREG}.querySelector('.next').click()",
        "",
        ('the code asked, no Back', f"!!{GREG}.querySelector('aim-data-form').shadowRoot.querySelector('#f-code') && !{GREG}.querySelector('.back')"),
        ('nothing sideways', "document.documentElement.scrollWidth <= window.innerWidth"),
        f"{GREG}.querySelector('.dismiss').click()",
        "",
        ('Cancel closes the sheet', "!anotherim.store.ui.state.sheets.some((x) => x.kind === 'gateway-register')"),
        "anotherim.store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram' })",
        "",
        ('Link again starts at the choice, not at the code', f"(() => {{ const d = {GREG}.querySelector('aim-data-form').shadowRoot; return !!d.querySelector('select') && !d.querySelector('#f-code') && !!{GREG}.querySelector('.next'); }})()"),
    ], '', None, 'day'),
    # Contacts, the account menu's Contacts: one window (the user,
    # 2026-10-25: "make single window for contacts and bookmarks management.
    # interface should be light and minimalistic but useful"): the search,
    # the roster by group, No group, the bookmarks under Rooms, and the bar
    # with the two ways in on its left and Select on its right (2026-10-25:
    # "Add contact and Find people should be buttons in left bottom of
    # window - same row as Select").
    ('contacts', 1100, 720, [
        "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
        "",
        ('the heading, the search field, no ways in over the list; Find people enabled in the bar (the mock has a directory)', f"(() => {{ const s = {CB}; return s.querySelector('aim-sheet').getAttribute('heading') === 'Contacts' && !!s.querySelector('#contacts-search') && !s.querySelector('.contact-actions') && [...s.querySelectorAll('[slot=actions].action')].map((b) => b.dataset.action).join() === 'add-contact,find-people' && !s.querySelector('.action[data-action=find-people]').hasAttribute('aria-disabled'); }})()"),
        ('the roster under its group and the rest, each heading counted, then the bookmarked room under Rooms', f"(() => {{ const g = [...{CB}.querySelectorAll('.contact-list .group')].map((x) => x.querySelector('.group-name').textContent + ':' + x.querySelector('.group-count').textContent); return g[0] === 'Duck pond:2' && g[1] === 'No group:2' && g[2].startsWith('Rooms:') && g.length === 3 && !!{CB}.querySelector('.entry.room[data-jid=\"tacky@conference.another.im\"]'); }})()"),
        ("a subscription that is not both ways is said, dim; Pavel's is not", f"(() => {{ const s = {CB}; return s.querySelector('.entry.contact[data-jid=\"reed@example.net\"] .state').textContent.trim() === 'Sees you, asked' && !s.querySelector('.entry.contact[data-jid=\"pavel@another.im\"] .state'); }})()"),
        ('a group has its "…", No group none, Rooms its own', f"(() => {{ const s = {CB}; return !!s.querySelector('.group[data-group=\"Duck pond\"] .group-more') && !s.querySelector('.group[data-group=\"\"] .group-more') && !!s.querySelector('.group[data-section=rooms] .group-more'); }})()"),
        ('every row has its "…" at the right, inside the card, and no round check out of a selection', f"(() => {{ const c = {CB}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); const rows = [...{CB}.querySelectorAll('.entry')]; return rows.length >= 5 && !{CB}.querySelector('.row-check') && rows.every((r) => {{ const m = r.querySelector('.row-more').getBoundingClientRect(); return m.width === 34 && m.right <= c.right; }}); }})()"),
        ('the bar: Add contact… and Find people… on the left, Select on the right, one row, no New group… of its own', f"(() => {{ const c = {CB}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); const b = [...{CB}.querySelectorAll('[slot=actions]')]; const r = b.map((x) => x.getBoundingClientRect()); return b.map((x) => x.textContent.trim()).join() === 'Add contact…,Find people,Select' && r[0].left - c.left < 40 && c.right - r[2].right < 40 && r[2].left - r[1].right > 100 && r.every((x) => Math.abs(x.top - r[0].top) < 2); }})()"),
        f"{CB}.querySelector('.group[data-group=\"Duck pond\"] .group-toggle').click()",
        "",
        ('a tap folds the group away, its count kept', f"[...{CB}.querySelectorAll('.entry.contact')].map((r) => r.dataset.jid).join() === '100200300@telegram.another.im,reed@example.net' && {CB}.querySelector('.group[data-group=\"Duck pond\"] .group-count').textContent === '2'"),
        f"{CB}.querySelector('.group[data-group=\"Duck pond\"] .group-toggle').click()",
        "",
        f"{CB}.querySelector('.entry.contact[data-jid=\"reed@example.net\"] .row-more').click()",
        "",
        ("Reed's menu: Open chat first, Details…, Groups…, Rename…, his subscription's verbs, Remove… last", f"(() => {{ const l = [...{OVERLAYS}.querySelectorAll('.menu button.item .label')].map((l) => l.textContent.trim()); return l[0] === 'Open chat' && l.includes('Details') && l.slice(-5).join('|') === 'Groups|Rename…|Stop sharing presence|Stop receiving presence|Remove…'; }})()"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.includes('Groups')).click()",
        "",
        ('Groups… lists the groups, unticked, and New group…', f"[...{OVERLAYS}.querySelectorAll('.menu button.item .label')].map((l) => l.textContent.trim()).join('|') === 'Duck pond|New group…'"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')][0].click()",
        "",
        ('a tick puts Reed in Duck pond: the roster push moves him there, Mari Kask left in No group', f"[...{CB}.querySelectorAll('.group[data-group]')].map((x) => x.querySelector('.group-name').textContent + ':' + x.querySelector('.group-count').textContent).join('|') === 'Duck pond:3|No group:1' && !{CB}.querySelector('.roster-error')"),
        "anotherim.store.ui.closeMenu()",
        f"{CB}.querySelector('.group[data-section=rooms] .group-more').click()",
        "",
        ('the Rooms "…" is Add bookmark…', f"[...{OVERLAYS}.querySelectorAll('.menu button.item .label')].map((l) => l.textContent.trim()).join('|') === 'Add bookmark…'"),
        "anotherim.store.ui.closeMenu()",
        f"{CB}.querySelector('.entry.room[data-jid=\"tacky@conference.another.im\"] .row-more').click()",
        "",
        ("the room's menu: Open chat, Join automatically ticked, Edit bookmark…, Remove bookmark…", f"[...{OVERLAYS}.querySelectorAll('.menu button.item .label')].map((l) => l.textContent.trim()).join('|') === 'Open chat|Join automatically|Edit bookmark…|Remove bookmark…' && {OVERLAYS}.querySelectorAll('.menu button.item')[1].getAttribute('aria-checked') === 'true'"),
        "anotherim.store.ui.closeMenu()",
        f"(() => {{ const i = {CB}.querySelector('#contacts-search'); i.value = 'tacky'; i.dispatchEvent(new Event('input')); }})()",
        ('a search hides the groups it found no one in, leaving the room; the ways in stay in the bar', f"{CB}.querySelectorAll('[slot=actions].action').length === 2 && [...{CB}.querySelectorAll('.contact-list .group .group-name')].map((x) => x.textContent.trim()).join() === 'Rooms'"),
        ('the rows fit the sheet', f"(() => {{ const b = {CB}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    ('contacts phone', 380, 720, [
        "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
        "",
        ('the window takes the whole screen, the close button inside it, nothing sideways', f"(() => {{ const sh = {CB}.querySelector('aim-sheet').shadowRoot; const c = sh.querySelector('.card').getBoundingClientRect(); const b = sh.querySelector('.body'); const x = sh.querySelector('header .x').getBoundingClientRect(); return c.width === innerWidth && c.height === innerHeight && b.scrollWidth <= b.clientWidth + 1 && x.right <= innerWidth; }})()"),
        ('the sections, every "…" inside the screen; the bar one row, the ways in their glyphs, named', f"(() => {{ const s = {CB}; const b = [...s.querySelectorAll('[slot=actions]')]; const r = b.map((x) => x.getBoundingClientRect()); return [...s.querySelectorAll('.contact-list .group .group-name')].map((x) => x.textContent.trim()).join('|') === 'Duck pond|No group|Rooms' && [...s.querySelectorAll('.entry .row-more')].every((x) => {{ const q = x.getBoundingClientRect(); return q.left >= 0 && q.right <= innerWidth; }}) && b.length === 3 && r.every((x) => x.left >= 0 && x.right <= innerWidth && Math.abs(x.top - r[0].top) < 2) && s.querySelectorAll('[slot=actions].action .glyph svg').length === 2 && s.querySelector('[slot=actions].action .glyph').getBoundingClientRect().width > 0 && s.querySelector('[slot=actions].action .label').getBoundingClientRect().width <= 1; }})()"),
        f"{CB}.querySelector('.select').click()",
        "",
        f"{CB}.querySelector('.entry.contact[data-jid=\"reed@example.net\"] .row-check').click()",
        "",
        f"{CB}.querySelector('.entry.room[data-jid=\"tacky@conference.another.im\"] .open').click()",
        "",
        ('a selection on a phone: each heading its count and check, the bar the ways in, Cancel and Actions in one row, all inside the screen', f"(() => {{ const s = {CB}; const sh = s.querySelector('aim-sheet').shadowRoot; const b = sh.querySelector('.body'); const bar = [...s.querySelectorAll('[slot=actions]')]; const r = bar.map((x) => x.getBoundingClientRect()); return [...s.querySelectorAll('.group')].map((g) => g.querySelector('.selection-count').textContent.trim()).join('|') === '0 selected|1 selected|1 selected' && b.scrollWidth <= b.clientWidth + 1 && bar.map((x) => x.dataset.action ?? x.classList[x.classList.length - 1]).join() === 'add-contact,find-people,cancel,batch' && r.every((x) => Math.abs(x.top - r[0].top) < 2) && [...s.querySelectorAll('.row-check, .selection-count'), ...bar].every((x) => {{ const q = x.getBoundingClientRect(); return q.left >= 0 && q.right <= innerWidth; }}); }})()"),
    ]),
    # The selection: a contact and a room ticked, the bar, the Actions menu
    # with both kinds' verbs.
    ('contacts selection', 1100, 720, [
        "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
        "",
        f"{CB}.querySelector('.select').click()",
        "",
        ('Select: a round check on every row, each heading 0 selected and its own check on its right, the bar the ways in, Cancel and Actions (greyed)', f"(() => {{ const s = {CB}; const g = [...s.querySelectorAll('.group')]; return s.querySelectorAll('.entry .row-check').length === s.querySelectorAll('.entry').length && g.every((x) => x.querySelector('.selection-count').textContent.trim() === '0 selected' && !!x.querySelector('.section-check') && !x.querySelector('.group-more')) && [...s.querySelectorAll('[slot=actions]')].map((x) => x.textContent.trim()).join() === 'Add contact…,Find people,Cancel,Actions' && s.querySelector('.batch').disabled; }})()"),
        f"{CB}.querySelector('.entry.contact[data-jid=\"reed@example.net\"] .row-check').click()",
        "",
        ('a tap on a round check ticks Reed: No group says 1 selected, Actions enabled', f"(() => {{ const s = {CB}; return s.querySelector('.entry.contact[data-jid=\"reed@example.net\"] .row-check').getAttribute('aria-pressed') === 'true' && s.querySelector('.group[data-group=\"\"] .selection-count').textContent.trim() === '1 selected' && !s.querySelector('.batch').disabled; }})()"),
        f"{CB}.querySelector('.entry.contact[data-jid=\"pavel@another.im\"] .picker-row').click()",
        "",
        f"{CB}.querySelector('.entry.room[data-jid=\"tacky@conference.another.im\"] .picker-row').click()",
        "",
        ('a tap on a row ticks it, the room too: each heading counts its own, no "…" on the rows', f"[...{CB}.querySelectorAll('.group')].map((g) => g.querySelector('.selection-count').textContent.trim()).join('|') === '1 selected|1 selected|1 selected' && {CB}.querySelectorAll('.entry .row-check[aria-pressed=\"true\"]').length === 3 && !{CB}.querySelector('.entry .row-more')"),
        ('the headings\' checks in the column of the rows\' checks', f"(() => {{ const s = {CB}; const k = s.querySelector('.entry .row-check').getBoundingClientRect(); return [...s.querySelectorAll('.section-check')].every((x) => Math.abs(x.getBoundingClientRect().right - k.right) < 2); }})()"),
        ('the checks and the bar fit the sheet', f"(() => {{ const sh = {CB}.querySelector('aim-sheet').shadowRoot; const c = sh.querySelector('.card').getBoundingClientRect(); const b = sh.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && [...{CB}.querySelectorAll('.row-check, .selection-count, [slot=actions]')].every((x) => {{ const r = x.getBoundingClientRect(); return r.right <= c.right && r.left >= c.left; }}); }})()"),
        f"{CB}.querySelector('.batch').click()",
        "",
        ("Actions: the contacts' verbs, the groups, the deletes, then Remove bookmarks… for the room", f"(() => {{ const l = [...{OVERLAYS}.querySelectorAll('.menu button.item .label')].map((l) => l.textContent.trim()); return l.includes('Move to group…') && l.includes('Add to group…') && l.includes('Remove from group') && l.at(-3) === 'Delete from roster' && l.at(-2) === 'Unsubscribe and delete' && l.at(-1) === 'Remove bookmarks…'; }})()"),
        "anotherim.store.ui.closeMenu()",
        ("the room ticked is every room: the Rooms heading's check is pressed", f"{CB}.querySelector('.group[data-section=rooms] .section-check').getAttribute('aria-pressed') === 'true'"),
        f"{CB}.querySelector('.group[data-section=rooms] .section-check').click()",
        "",
        ("a tap on it lets every room go", f"(() => {{ const s = {CB}; return [...s.querySelectorAll('.entry.room .row-check')].every((x) => x.getAttribute('aria-pressed') === 'false') && s.querySelector('.group[data-section=rooms] .section-check').getAttribute('aria-pressed') === 'false' && s.querySelector('.group[data-section=rooms] .selection-count').textContent.trim() === '0 selected'; }})()"),
        f"{CB}.querySelector('.group[data-section=rooms] .section-check').click()",
        "",
        ("and another ticks them all again", f"[...{CB}.querySelectorAll('.entry.room .row-check')].every((x) => x.getAttribute('aria-pressed') === 'true')"),
        "anotherim.store.ui.back()",
        "",
        ('a step back (Esc, the back gesture) leaves the selection, the window stays', f"!{CB}.querySelector('.selection-count') && {CB}.querySelectorAll('.entry .row-check[aria-pressed=\"true\"]').length === 0 && anotherim.store.ui.state.sheets.length === 1"),
        # Back in a selection with Reed ticked, for the picture.
        f"{CB}.querySelector('.select').click()",
        "",
        f"{CB}.querySelector('.entry.contact[data-jid=\"reed@example.net\"] .row-check').click()",
        "",
        ('Select again: Reed ticked, No group says so', f"{CB}.querySelector('.group[data-group=\"\"] .selection-count').textContent.trim() === '1 selected'"),
    ]),
    # The bookmark editor, the one page inside Contacts (the user,
    # 2026-10-22: "manage bookmarks and manage roster should not open on
    # top"): the heading changes, a back arrow before it.
    ('bookmark editor', 1100, 720, [
        "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
        "",
        f"{CB}.querySelector('.entry.room[data-jid=\"tacky@conference.another.im\"] .row-more').click()",
        "",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.includes('Edit bookmark…')).click()",
        "",
        ('Edit bookmark, a page of the one sheet: the address fixed, the name and nick filled, joined automatically, Remove…, Cancel and Save, no notifications', f"(() => {{ const s = {CB}; return s.querySelector('aim-sheet').getAttribute('heading') === 'Edit bookmark' && s.querySelector('aim-sheet').dataset.page === 'bookmark' && anotherim.store.ui.state.sheets.length === 1 && s.querySelector('#bookmark-jid').disabled && s.querySelector('#bookmark-name').value === 'tacky' && s.querySelector('#bookmark-nick').value === 'ann' && s.querySelector('#bookmark-autojoin').checked && !!s.querySelector('.bookmark-remove') && !!s.querySelector('.bookmark-cancel') && !s.querySelector('.bookmark-save').disabled && !s.querySelector('#bookmark-notify') && !s.querySelector('select'); }})()"),
        ('the fields fit the sheet', f"(() => {{ const b = {CB}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('the back arrow before the heading, the close button at the right', f"(() => {{ const sh = {CB}.querySelector('aim-sheet').shadowRoot; const b = {CB}.querySelector('.back').getBoundingClientRect(); const h = sh.querySelector('h2').getBoundingClientRect(); const x = sh.querySelector('header .x').getBoundingClientRect(); return b.right <= h.left + 1 && x.left >= h.right - 1; }})()"),
        "anotherim.store.ui.back()",
        "",
        ('a step back (Esc, the back gesture) is the Contacts list again', f"{CB}.querySelector('aim-sheet').getAttribute('heading') === 'Contacts' && !{CB}.querySelector('.back') && anotherim.store.ui.state.sheets.length === 1"),
        f"{CB}.querySelector('.group[data-section=rooms] .group-more').click()",
        "",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')][0].click()",
        "",
        ("the Rooms heading's Add bookmark… is the editor, empty, Save waiting for an address", f"(() => {{ const s = {CB}; return s.querySelector('aim-sheet').getAttribute('heading') === 'Add bookmark' && s.querySelector('#bookmark-jid').value === '' && !s.querySelector('#bookmark-jid').disabled && s.querySelector('.bookmark-save').disabled; }})()"),
        f"{CB}.querySelector('.back').click()",
        "",
        ('and the arrow goes back to Contacts', f"{CB}.querySelector('aim-sheet').getAttribute('heading') === 'Contacts' && !{CB}.querySelector('.back')"),
    ]),
    ('new chat address', 1100, 720, [
        "anotherim.store.ui.open('new-chat', { acc: 'ann@another.im' })",
        # The account in front and no tabs (2026-10-22): Contacts and Rooms, one search; with one account no selector (2026-10-31).
        ('no account selector with one account and no tabs: the contacts, then the rooms', f"(() => {{ const s = {sheet('aim-chat-picker')}; const t = [...s.querySelectorAll('.picker-list .section')].map((x) => x.textContent.trim()); return !s.querySelector('.picker-accounts, .segment') && !s.querySelector('aim-account-select').shadowRoot.querySelector('button') && t[0] === 'Contacts' && t[1] === 'Rooms' && [...s.querySelectorAll('.picker-row')].some((b) => b.dataset.jid === 'reed@example.net'); }})()"),
        f"(() => {{ const i = {sheet('aim-chat-picker')}.querySelector('#new-chat-jid'); i.value = '100200300@telegram.another.im'; i.dispatchEvent(new Event('input')); }})()",
        ('a Telegram address typed leads the list as the address row, chosen', f"(() => {{ const r = {sheet('aim-chat-picker')}.querySelector('.picker-row'); return r.classList.contains('picker-address') && r.getAttribute('aria-pressed') === 'true' && r.querySelector('.name').textContent.includes('100200300@telegram.another.im'); }})()"),
        ('and resolves to Telegram via the gateway, with the network icon', f"(() => {{ const r = {sheet('aim-chat-picker')}.querySelector('.resolution'); return !!r && r.dataset.kind === 'telegram' && r.textContent.includes('via telegram.another.im') && !!r.querySelector('[data-icon=telegram]'); }})()"),
        ('Start chat is enabled', f"!{sheet('aim-chat-picker')}.querySelector('.start').disabled"),
        f"(() => {{ const i = {sheet('aim-chat-picker')}.querySelector('#new-chat-jid'); i.value = '+372 5550 0001'; i.dispatchEvent(new Event('input')); }})()",
        ('a number resolves by telephone, with the roster tick inside the address row', f"(() => {{ const s = {sheet('aim-chat-picker')}; const r = s.querySelector('.resolution'); return !!r && r.dataset.kind === 'sip' && r.textContent.includes('by telephone') && !!s.querySelector('.picker-list li:first-child #new-chat-add'); }})()"),
    ]),
    ('command', 1100, 720, [
        "anotherim.store.backend.request('gateway', 'unregister', { acc: 'ann@another.im', jid: 'telegram.another.im' })",
        "anotherim.store.ui.open('adhoc', { acc: 'ann@another.im', jid: 'telegram.another.im', name: 'Telegram', node: 'register' })",
        f"{sheet('aim-command-sheet')}.querySelector('[data-action=next]').click()",
        ('the second stage draws its QR image under its label', f"(() => {{ const d = {sheet('aim-command-sheet')}.querySelector('aim-data-form').shadowRoot; const i = d.querySelector('img.media'); return !!i && i.naturalWidth > 0 && d.querySelector('.fixed .label').textContent === 'QR code'; }})()"),
        ('with Next alone', f"[...{sheet('aim-command-sheet')}.querySelectorAll('.action')].map((b) => b.textContent.trim()).join() === 'Next'"),
    ]),
    ('command result', 1100, 720, [
        "anotherim.store.ui.open('adhoc', { acc: 'ann@another.im', jid: 'another.im', name: 'another.im', node: 'http://jabber.org/protocol/admin#get-online-users-list' })",
        f"{sheet('aim-command-sheet')}.querySelector('[data-action=complete]').click()",
        ('the result is a read-only table', f"(() => {{ const f = {sheet('aim-command-sheet')}.querySelector('aim-data-form'); return f.readonly && f.shadowRoot.querySelectorAll('table.result tbody tr').length === 2 && !f.shadowRoot.querySelector('input:not([hidden]), select, textarea'); }})()"),
        ('with Back to the list beside Close', f"!!{sheet('aim-command-sheet')}.querySelector('.back') && {sheet('aim-command-sheet')}.querySelector('.dismiss').textContent.trim() === 'Close'"),
    ]),
    ('invite', 1100, 720, [
        "anotherim.store.ui.open('invite', { acc: 'ann@another.im' })",
        ('the code is drawn', f"{sheet('aim-invite-sheet')}.querySelector('aim-qr-code').shadowRoot.querySelector('path').getAttribute('d').length > 100"),
        ('square, and filling its white box', f"(() => {{ const r = {sheet('aim-invite-sheet')}.querySelector('aim-qr-code').getBoundingClientRect(); return Math.abs(r.width - r.height) < 1 && r.width >= 200; }})()"),
    ]),
    ('join room', 1100, 720, [
        "anotherim.store.ui.open('join-room', { acc: 'ann@another.im' })",
        # The service the server announces (#119), not a guess while it is found out.
        ('the service is the one the server announces', f"{sheet('aim-join-room-sheet')}.querySelector('#join-room-service').value === 'conference.another.im'"),
        f"{sheet('aim-join-room-sheet')}.querySelector('.discover').click()",
        ('the service lists its rooms', f"{sheet('aim-join-room-sheet')}.querySelectorAll('.listed').length === 4"),
    ]),
    # New private group and New public channel (the user, 2026-11-09): in
    # the pencil's menu under New chat, the phone's floating pencil opening
    # the same menu upwards from itself, and the sheet of each kind.
    ('compose menu', 1100, 720, [
        f"{LIST}.querySelector('.title .compose').click()",
        ('New chat, New private group, New public channel, then Join room', f"[...{OVERLAYS}.querySelectorAll('.menu button.item .label')].map((l) => l.textContent.trim()).slice(0, 4).join('|') === 'New chat…|New private group…|New public channel…|Join room…'"),
    ]),
    ('compose menu phone', 380, 720, [
        f"{LIST}.querySelector('.fab').click()",
        ('the floating pencil opens that menu above itself, on screen', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); const f = {LIST}.querySelector('.fab').getBoundingClientRect(); return m.bottom <= f.top + 1 && m.top >= 0 && m.right <= innerWidth && {OVERLAYS}.querySelectorAll('.menu button.item').length >= 6; }})()"),
    ]),
    *[(f'create channel{suffix}', width, 720, [
        "anotherim.store.ui.open('create-room', { acc: 'ann@another.im', kind: 'channel' })",
        f"(() => {{ const i = {CR}.querySelector('#create-room-name'); i.value = 'Kohvik Tallinn'; i.dispatchEvent(new Event('input')); }})()",
        ("the address follows the name, on the server's MUC service", f"{CR}.querySelector('#create-room-local').value === 'kohvik-tallinn' && {CR}.querySelector('.service').textContent === '@conference.another.im'"),
        ('one line says a channel cannot be encrypted, and every field is on screen', f"{CR}.querySelector('.note').textContent.includes('cannot be end-to-end encrypted') && [...{CR}.querySelectorAll('input')].every((i) => {{ const r = i.getBoundingClientRect(); return r.width > 80 && r.right <= innerWidth; }})"),
        f"{CR}.querySelector('button.create').click()",
        ('made: the sheet gone, the new room open', f"!{OVERLAYS}.querySelector('aim-create-room-sheet') && anotherim.store.state.openChat.startsWith('kohvik-tallinn@conference.another.im')"),
    ]) for suffix, width in (('', 1100), (' phone', 360))],
    *[(f'create group{suffix}', width, 720, [
        "anotherim.store.ui.open('create-room', { acc: 'ann@another.im', kind: 'private' })",
        ('a name and Add members, no address, the encryption line', f"!!{CR}.querySelector('#create-room-name') && !{CR}.querySelector('#create-room-local') && !!{CR}.querySelector('.add-members') && {CR}.querySelector('.note').textContent.includes('end-to-end encrypted')"),
        f"{CR}.querySelector('.add-members').click()",
        ('the contacts picker, Members, over the sheet', f"{sheet('aim-chat-picker')}.querySelector('aim-sheet').getAttribute('heading') === 'Members' && {sheet('aim-chat-picker')}.querySelectorAll('.picker-row').length > 1"),
        f"{sheet('aim-chat-picker')}.querySelector('.picker-row[data-jid=\"pavel@another.im\"]').click()",
        f"{sheet('aim-chat-picker')}.querySelector('.picker-action').click()",
        ('Pavel back in the sheet as a member', f"[...{CR}.querySelectorAll('.member')].map((m) => m.dataset.jid).join() === 'pavel@another.im'"),
    ]) for suffix, width in (('', 1100), (' phone', 360))],
    # Contact info as Telegram lays its profile out (the user, 2026-10-12,
    # /tmp/tg.png), in our cards: on a desktop window a dialog in the
    # preferences' bare card, the close button floating in its corner.
    ('contact info', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('a bare card no wider than 460px, the close button in its corner', f"(() => {{ const sh = {CI}.querySelector('aim-sheet'); const c = sh.shadowRoot.querySelector('.card').getBoundingClientRect(); const x = sh.shadowRoot.querySelector('header .x').getBoundingClientRect(); return sh.hasAttribute('bare') && c.width <= 461 && c.right - x.right <= 24 && x.top - c.top <= 24; }})()"),
        ('the name and the line under the picture', f"{CI}.querySelector('.head .name').textContent.trim().length > 0 && !!{CI}.querySelector('.head .status-line')"),
        ('four equal tiles: Open chat, Call, Encryption, More (Mute on More, the user, 2026-10-25)', f"(() => {{ const t = [...{CI}.querySelectorAll('.tiles .tile')]; const w = t.map((x) => Math.round(x.getBoundingClientRect().width)); return t.map((x) => x.classList[1]).join() === 'message,call,encryption,more' && w.every((v) => Math.abs(v - w[0]) <= 1); }})()"),
        ('the address with its copy and QR tools', f"{CI}.querySelector('.fact.address .jid').textContent.trim() === 'pavel@another.im' && !!{CI}.querySelector('.fact.address .copy-address svg') && !!{CI}.querySelector('.fact.address .qr-toggle')"),
        ('the nickname he publishes over PEP, read only', f"{CI}.querySelector('.fact.pep-nick .caption').textContent === 'Nickname' && {CI}.querySelector('.fact.pep-nick .value').textContent === 'Pasha' && !{CI}.querySelector('.fact.pep-nick input')"),
        ('the name is centred under the picture', f"(() => {{ const n = {CI}.querySelector('.head .name-text').getBoundingClientRect(); const p = {CI}.querySelector('.head .picture').getBoundingClientRect(); return Math.abs((n.left + n.right) / 2 - (p.left + p.right) / 2) <= 2; }})()"),
        ('its pencil hidden until hover, faint where nothing hovers', f"getComputedStyle({CI}.querySelector('.head .pencil-mark')).opacity === (matchMedia('(hover: none)').matches ? '0.6' : '0')"),
        ('Devices: one line per device as the popover has them, the away one last with when it was seen', DEVICES_LINES),
        ('both ways shared: both switches on', f"{CI}.querySelector('.see-theirs').getAttribute('aria-checked') === 'true' && {CI}.querySelector('.share').getAttribute('aria-checked') === 'true'"),
        ('a media row per kind there is, with its glyph', f"(() => {{ const r = {CI}.querySelector('aim-media-rows'); const rows = [...r.shadowRoot.querySelectorAll('.media-row')]; return rows.length > 0 && rows.every((x) => !!x.querySelector('.glyph svg')); }})()"),
        ('Remove contact, then Block in red, last', f"(() => {{ const l = {CI}.querySelector('.card.last'); return !!l.querySelector('.remove-contact') && l.querySelector('.block-contact').classList.contains('danger'); }})()"),
        f"{CI}.querySelector('.fact.address .qr-toggle').click()",
        ('the QR tool draws the address code', f"{CI}.querySelector('aim-qr-code').shadowRoot.querySelector('path').getAttribute('d').length > 100"),
        f"{CI}.querySelector('.head .rename').click()",
        ('a click on the name makes it a field, focused, as wide as the head allows', f"(() => {{ const i = {CI}.querySelector('.head .name-input'); const h = {CI}.querySelector('.head').getBoundingClientRect(); const r = i.getBoundingClientRect(); return {CI}.activeElement === i && r.width > 100 && r.left >= h.left && r.right <= h.right; }})()"),
        f"{CI}.querySelector('.head .name-input').dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Escape', bubbles: true, composed: true }}))",
        ('Escape puts the name back and the page stays', f"!{CI}.querySelector('.head .name-input') && !!{CI}.querySelector('.head .rename')"),
        # Pin chat on More (the user, 2026-10-23: "no pin in contact menu.. there is a 'more' menu, why its not that").
        f"{CI}.querySelector('.tile.more').click()",
        ('More offers Mute… and then Pin chat, the chat menus\' own entries, after the secret chats\' starts; four tiles, no Mute among them (the user, 2026-10-25)', f"(() => {{ const l = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).filter((x) => !x.startsWith('Start secret chat')); return l[0] === 'Mute…' && (l[1] === 'Pin chat' || l[1] === 'Unpin chat') && {CI}.querySelectorAll('.tiles .tile').length === 4 && !{CI}.querySelector('.tile.mute'); }})()"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Mute…').click()",
        ('Mute… opens the durations', f"!!{OVERLAYS}.querySelector('aim-mute-sheet')"),
    ]),
    ('phone contact info', 360, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('the full-window sheet, with its title bar', f"(() => {{ const sh = {CI}.querySelector('aim-sheet'); return !sh.hasAttribute('bare') && sh.shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth; }})()"),
        ('Devices: one line per device at phone width', DEVICES_LINES),
        ('the sheet does not scroll sideways', f"(() => {{ const b = {CI}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('the four tiles fit the width', f"(() => {{ const t = {CI}.querySelector('.tiles').getBoundingClientRect(); return t.right <= innerWidth && {CI}.querySelectorAll('.tiles .tile').length === 4; }})()"),
        ('every tile word whole in its tile', TILE_WORDS_WHOLE),
    ]),
    # A phone a little wider (393px), where the tiles' words are a size down
    # too: none cut (the review of 2026-10-23; run under SMOKE_LANG=ru too).
    ('phone contact info 393', 393, 760, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('four tiles, every word whole in its tile', f"{CI}.querySelectorAll('.tiles .tile').length === 4 && {TILE_WORDS_WHOLE}"),
    ]),
    # Photos and Videos apart in the media browser (the user, 2026-10-22);
    # at phone width the five tabs scroll among themselves, not the page.
    ('phone media browser', 360, 720, [
        "anotherim.store.ui.open('media-browser', { acc: 'ann@another.im', jid: 'mira@example.org', name: 'Mira', tab: 'photo' })",
        ('Photos, Videos, Files, Voice, Links; Photos chosen', f"(() => {{ const r = {sheet('aim-media-browser')}; return [...r.querySelectorAll('.tab')].map((b) => b.dataset.tab).join() === 'photo,video,file,audio,link' && r.querySelector('.tab[aria-selected=true]').dataset.tab === 'photo'; }})()"),
        ('only photos in the grid', f"(() => {{ const c = [...{sheet('aim-media-browser')}.querySelectorAll('.cell')]; return c.length > 0 && c.every((x) => x.classList.contains('image')); }})()"),
        ('the sheet does not scroll sideways', f"(() => {{ const b = {sheet('aim-media-browser')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{sheet('aim-media-browser')}.querySelector('.tab[data-tab=video]').click()",
        ('Videos says it has none yet', f"{sheet('aim-media-browser')}.querySelector('.status').textContent.includes('No videos here yet.')"),
    ]),
    # A contact's OMEMO keys, in the OMEMO keys window (encryption-info.ts
    # over trust-list.ts; the user's mock of 2026-11-01 after Gajim's key
    # list, "WOW LOOKING COOL"): the state card a heading and one sentence,
    # no versions; a row per key -- label, id and versions, last seen, the
    # fingerprint in colour -- with the trust word at its end, a button
    # opening the trust menu; the inactive keys under a fold; "Set all
    # keys…" and "Remove unused keys…" at the foot. Night and Day.
    *[(f'encryption info{suffix}', 1100, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        ('the window is OMEMO keys', f"{sheet('aim-encryption-info')}.querySelector('aim-sheet').getAttribute('heading') === 'OMEMO keys'"),
        ('the state card is its heading and one sentence, with no versions', f"(() => {{ const r = {sheet('aim-encryption-info')}; return r.querySelectorAll('.status .why').length === 1 && !r.querySelector('[data-group=omemo-mode], .versions, .why.version'); }})()"),
        ("the list is headed by whose keys they are", f"{sheet('aim-encryption-info')}.querySelector('.card.keys h3').textContent.trim() === \"Pavel's keys\""),
        ('a shield and a trust word per key, the word a button opening a menu', f"(() => {{ const r = {KEYS}; const d = [...r.querySelectorAll('.devices:not(.inactive-devices) .device')]; return d.length === 3 && d.every((x) => x.querySelector('.shield svg') && x.querySelector('.trust')) && r.querySelectorAll('button.trust[aria-haspopup=menu]').length === 2; }})()"),
        ('line one says the versions: OMEMO 0.9, OMEMO 0.3 (axolotl), none for a key that says none', f"(() => {{ const m = [...{KEYS}.querySelectorAll('.device .name')].map((x) => x.querySelector('.mode')?.textContent.trim() ?? ''); return m.join('|') === '|· OMEMO 0.9|· OMEMO 0.3 (axolotl)'; }})()"),
        ('line two says when it was last seen', f"[...{KEYS}.querySelectorAll('.device > .seen')].every((x) => /^(Last seen|Not seen yet)/.test(x.textContent.trim()))"),
        ('every fingerprint group in its own colour, two rows of four', f"(() => {{ const f = {KEYS}.querySelector('.device.trust--undecided aim-fingerprint'); const g = [...f.shadowRoot.querySelectorAll('.groups span')]; const colours = new Set(g.map((x) => getComputedStyle(x).color)); const tops = new Set(g.map((x) => Math.round(x.getBoundingClientRect().top))); return f.hasAttribute('colored') && g.length === 8 && colours.size >= 4 && tops.size === 2; }})()"),
        ('the trust word sits at the end, centred over the three lines; a changed key\'s under its key', f"[...{KEYS}.querySelectorAll('.devices:not(.inactive-devices) .device:not(.trust--compromised)')].every((d) => {{ const c = d.querySelector('.controls').getBoundingClientRect(), r = d.getBoundingClientRect(), n = d.querySelector('.name').getBoundingClientRect(); return Math.abs((c.top + c.bottom) / 2 - (r.top + r.bottom) / 2) <= 6 && c.left >= n.left + 100 && c.right <= r.right + 1; }}) && (() => {{ const d = {KEYS}.querySelector('.device.trust--compromised'); return d.querySelector('.controls').getBoundingClientRect().top >= d.querySelector('aim-fingerprint').getBoundingClientRect().bottom - 1; }})()"),
        ('Verified in the positive colour, Undecided in the warning one, a changed key in red', f"(() => {{ const r = {KEYS}; const tone = (v) => {{ const p = document.createElement('span'); p.style.color = `var(${{v}})`; r.host.parentNode.append(p); const c = getComputedStyle(p).color; p.remove(); return c; }}; const w = (n) => getComputedStyle(r.querySelector(n)).color; return w('.trust.verified') === tone('--positive') && w('.trust.undecided') === tone('--warning') && w('.trust.compromised') === tone('--negative'); }})()"),
        ('the inactive key is under a folded "Inactive keys"', f"(() => {{ const r = {KEYS}; const f = r.querySelector('.fold'); return f.textContent.trim() === 'Inactive keys' && f.getAttribute('aria-expanded') === 'false' && !r.querySelector('.device.inactive'); }})()"),
        ('Remove unused keys… quiet, and Set all keys…, at the foot', f"(() => {{ const b = [...{KEYS}.querySelectorAll('.foot button')]; return b.map((x) => x.textContent.trim()).join('|') === 'Remove unused keys…|Set all keys…' && b[0].classList.contains('btn--quiet'); }})()"),
        ('no three-glyph picker and no Set all row', f"!{KEYS}.querySelector('aim-trust-picker, .set-all-picker')"),
        ('the verify tool over their keys', f"!!{sheet('aim-encryption-info')}.querySelector('.keys .verify')"),
        ('neither our devices nor the switch', f"!{sheet('aim-encryption-info')}.querySelector('aim-trust-list.ours, .switch, .toggle')"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # The trust menu, open on the verified key: Verified, Accepted and Not
    # trusted, each with what it means, the one in force ticked; no
    # Undecided (the user, 2026-11-01: "we are deciding right now").
    *[(f'encryption info menu{suffix}', 1100, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        f"{KEYS}.querySelector('button.trust.verified').scrollIntoView({{ block: 'center' }})",
        "",
        f"{KEYS}.querySelector('button.trust.verified').click()",
        "",
        ('three entries, each with what it means', f"(() => {{ const i = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; return i.map((x) => [x.querySelector('.line1')?.textContent.trim() ?? x.textContent.trim(), x.querySelector('.line2')?.textContent.trim() ?? ''].join(' ').trim()).join('|') === 'Verified checked by you|Accepted trusted, not checked|Not trusted'; }})()"),
        ('Verified ticked', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((x) => x.getAttribute('aria-checked')).join() === 'true,false,false'"),
        ('the menu under the trust word, inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(), b = {KEYS}.querySelector('button.trust.verified').getBoundingClientRect(); return m.top >= b.bottom - 1 && m.right <= innerWidth && m.left >= 0; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # The fold open: the inactive key dimmed, its trust a plain "Unused"
    # with the clock and no menu.
    ('encryption info inactive', 1100, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        f"{KEYS}.querySelector('.fold').click()",
        "",
        f"{sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body').scrollTop = 99999",
        ('the fold is open on the inactive key', f"{KEYS}.querySelector('.fold').getAttribute('aria-expanded') === 'true' && {KEYS}.querySelectorAll('.device.inactive').length === 1"),
        ('dimmed, "Unused" with the clock, no menu', f"(() => {{ const d = {KEYS}.querySelector('.device.inactive'); const t = d.querySelector('.trust'); return getComputedStyle(d.querySelector('.name')).opacity === '0.55' && t.tagName === 'SPAN' && t.textContent.trim() === 'Unused' && !!t.querySelector('svg[data-icon=schedule]'); }})()"),
    ]),
    # The rows at phone width: the trust word at the end of the name's line
    # (a changed key's long word under its key), the key under both, the
    # groups wrapped to the width there is, nothing scrolling sideways.
    *[(f'phone encryption info{suffix}', 360, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        ('each row has its trust word on its name\'s line and the key under it, a changed key\'s word under its key, inside the row', f"(() => {{ const rows = [...{KEYS}.querySelectorAll('.device')]; return rows.length > 0 && rows.every((r) => {{ const c = r.querySelector('.controls').getBoundingClientRect(); const n = r.querySelector('.name').getBoundingClientRect(); const k = r.querySelector('aim-fingerprint, .no-key').getBoundingClientRect(); const rr = r.getBoundingClientRect(); const place = r.classList.contains('trust--compromised') ? c.top >= k.bottom - 1 : c.top <= n.top + 6 && c.bottom <= k.top + 1 && c.left >= n.right - 1; return place && c.right <= rr.right + 1 && r.scrollWidth <= r.clientWidth + 1; }}); }})()"),
        ('the window does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # Our own keys, from the Encryption tile of contact info about
    # ourselves (where "My OMEMO keys" was): this device apart, the other
    # active one in the same row as a contact's with a bin, our inactive one
    # under the fold, and "Remove unused keys…" for it.
    ('own keys', 1100, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        ('the window is OMEMO keys', f"{sheet('aim-encryption-info')}.querySelector('aim-sheet').getAttribute('heading') === 'OMEMO keys'"),
        ('this device apart, with its name', f"!!{TRUST}.querySelector('.own .own-label')"),
        ('this device apart, the other two active ones listed, the inactive one folded', f"{TRUST}.querySelector('.own aim-fingerprint') !== null && {TRUST}.querySelectorAll('.device').length === 2 && {TRUST}.querySelector('.fold').getAttribute('aria-expanded') === 'false'"),
        ('our other devices have a bin beside the trust word', f"{TRUST}.querySelectorAll('.device .controls .remove').length > 0 && !!{TRUST}.querySelector('.device .controls button.trust')"),
        ('Remove unused keys…, quiet, at the foot', f"(() => {{ const b = {TRUST}.querySelector('.foot .clear-inactive'); return !!b && b.textContent.trim() === 'Remove unused keys…' && b.classList.contains('btn--quiet'); }})()"),
        ('fingerprints sit in 8-character groups', f"[...{TRUST}.querySelector('aim-fingerprint').shadowRoot.querySelectorAll('.groups span')].every((g) => g.textContent.length === 8)"),
        ('the rows draw their keys in colour', f"[...{TRUST}.querySelectorAll('.device aim-fingerprint')].every((f) => f.hasAttribute('colored'))"),
    ]),
    # Our own keys while no other device of ours is Verified (the mock's
    # other one is undecided): the line that the sync needs one Verified
    # (interop inspection 2026-11-09 item 8), on screen under the blind
    # trust switch; gone once that device is marked Verified from its menu.
    *[(f'own keys sync hint{suffix}', w, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        "",
        ('the line under the switch, inside the window', f"(() => {{ const h = {TRUST}.querySelector('.own .sync-hint'); if (!h) return false; const r = h.getBoundingClientRect(), s = {TRUST}.querySelector('.own .blind-trust').getBoundingClientRect(); return h.textContent.trim().startsWith('Verify your other devices') && r.top >= s.bottom && r.right <= innerWidth && r.width > 0; }})()"),
        ('the window does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{TRUST}.querySelector('.device .controls button.trust').click()",
        "",
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')][0].click()",
        "",
        ('gone once the other device is Verified', f"!{TRUST}.querySelector('.sync-hint') && !!{TRUST}.querySelector('.device .controls button.trust.verified')"),
    ]) for suffix, w in (('', 1100), (' phone', 360))],
    # -- unified dialogs (0.7.x): every modal kind at a desktop and a phone width
    # Each kind the unified dialogs moved (registerDialog with its meta, the
    # user, 2026-10-27: "the unification of *ALL* modal dialogs"), opened
    # through the store as a feature opens it: on a desktop its card as wide
    # (and high) as the meta says, at 360 px the whole window. A kind with a
    # scene of its own at a phone width already is checked here on the
    # desktop alone; contact info, a room's pages and the console are W2's,
    # the call is not ours. own-review is left out: the mock has no own
    # device waiting to be reviewed, and with none its list draws nothing.
    *[scene for kind, opens, width, height, phone in (
        ('verify-keys', ["anotherim.store.ui.open('verify-keys', { acc: 'ann@another.im', jid: 'pavel@another.im' })"], '440px', None, True),
        ('mtproto-key', [OPEN_SECRET, f"anotherim.store.ui.open('mtproto-key', {{ acc: 'ann@another.im', chat: '{SECRET_JS}' }})"], '380px', None, True),
        ('profile-setup', ["anotherim.store.ui.open('profile-setup', { acc: 'ann@another.im' })"], '400px', None, True),
        ('unreadable-info', [OPEN_PAVEL, "anotherim.store.ui.open('unreadable-info', { acc: 'ann@another.im', chat: 'pavel@another.im', count: 2, crypto: 2 })"], None, None, True),
        ('invite', ["anotherim.store.ui.open('invite', { acc: 'ann@another.im' })"], '380px', None, True),
        ('backup', ["anotherim.store.ui.open('backup', {})"], None, None, True),
        ('new-chat', ["anotherim.store.ui.open('new-chat', { acc: 'ann@another.im' })"], '560px', '80%', True),
        ('mute-chat', ["anotherim.store.ui.open('mute-chat', { acc: 'ann@another.im', jid: 'pavel@another.im', name: 'Pavel' })"], '420px', None, True),
        ('blocked-contacts', ["anotherim.store.ui.open('blocked-contacts', { acc: 'ann@another.im' })"], '480px', None, True),
        ('delivery', ["anotherim.store.ui.open('delivery', {})"], '560px', None, True),
        ('message-text', ["anotherim.store.ui.open('message-text', { text: 'See you at 8 by the pond.' })"], None, None, True),
        ('schedule-message', [OPEN_PAVEL, "anotherim.store.ui.open('schedule-message', { maxAt: Date.now() + 30 * 86400000 })"], '400px', None, True),
        ('media-browser', ["anotherim.store.ui.open('media-browser', { acc: 'ann@another.im', jid: 'mira@example.org', name: 'Mira', tab: 'photo' })"], '680px', None, False),
        ('presence', ["anotherim.store.ui.open('presence', { acc: 'ann@another.im' })"], '340px', None, True),
        ('find-people', ["anotherim.store.ui.open('find-people', { acc: 'ann@another.im' })"], '440px', None, True),
        ('join-room', ["anotherim.store.ui.open('join-room', { acc: 'ann@another.im' })"], '440px', None, True),
        ('create-room', ["anotherim.store.ui.open('create-room', { acc: 'ann@another.im', kind: 'channel' })"], '440px', None, True),
        ('share-contact', [OPEN_PAVEL, "anotherim.store.ui.open('share-contact', { acc: 'ann@another.im', jid: 'pavel@another.im' })"], '440px', None, True),
        ('adhoc', ["anotherim.store.ui.open('adhoc', { acc: 'ann@another.im', jid: 'another.im', name: 'another.im', node: 'http://jabber.org/protocol/admin#get-online-users-list' })"], '420px', None, True),
        ('relink-device', ["anotherim.store.ui.open('relink-device', { acc: 'ann@another.im' })"], '420px', None, True),
        ('message-history', [OPEN_PAVEL, "anotherim.store.ui.open('message-history', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: anotherim.store.state.messages[0].id })"], None, None, True),
        ('message-xml', [OPEN_PAVEL, "anotherim.store.ui.open('message-xml', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: anotherim.store.state.messages[0].id })"], None, None, True),
        ('log-view', ["anotherim.store.ui.open('log-view', {})"], '960px', None, True),
        ('threads', ["anotherim.store.settings.set('use_threads', '1')", "anotherim.store.openChat('mira@example.org')", "anotherim.store.ui.open('threads', { acc: 'ann@another.im', chat: 'mira@example.org' })"], '380px', None, True),
        ('sticker-pack', ["anotherim.store.ui.open('sticker-pack', { acc: 'ann@another.im', name: 'Pond' })"], '440px', None, True),
        ('reaction-picker', [OPEN_PAVEL, "anotherim.store.ui.open('reaction-picker', { mine: [], pick: () => {} })"], '400px', '70%', True),
        # Phone scenes of their own already: the desktop's card here.
        ('contacts', ["anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })"], '560px', '80%', False),
        ('disco', ["anotherim.store.ui.open('disco', { acc: 'ann@another.im', jid: 'another.im' })"], '640px', None, False),
        ('server-info', ["anotherim.store.ui.open('server-info', { acc: 'ann@another.im' })"], '720px', None, False),
        ('sticker-packs', ["anotherim.store.ui.open('sticker-packs', { acc: 'ann@another.im' })"], '520px', '80%', False),
        ('calls', ["anotherim.store.ui.open('calls', { acc: 'ann@another.im' })"], '480px', '80%', False),
        ('profile-edit', ["anotherim.store.ui.open('profile-edit', { acc: 'ann@another.im' })"], '520px', None, False),
        ('scheduled-messages', [OPEN_PAVEL, "anotherim.store.ui.open('scheduled-messages', { acc: 'ann@another.im', jid: 'pavel@another.im' })"], '520px', None, False),
        ('add-contact', ["anotherim.store.ui.open('add-contact', { acc: 'ann@another.im' })"], '440px', None, False),
        ('send-location', [OPEN_PAVEL, "anotherim.store.ui.open('send-location', { acc: 'ann@another.im', jid: 'pavel@another.im', fix: { lat: 59.43696, lon: 24.75353, accuracy: 18 } })"], '420px', None, False),
        ('account', ["anotherim.store.ui.open('account', { acc: 'ann@another.im' })"], '640px', None, False),
    ) for scene in dialog_scenes(kind, opens, width, height, phone=phone)],
] + [
    # At a phone's 360 px nothing is cut at the right edge (the user,
    # 2026-10-27: the Rename button, the fingerprint's columns and the trust
    # controls were): every part of our own rows inside the window, the
    # fingerprints' groups wrapped to the width there is.
    (f'phone own keys{suffix}', 360, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        "",
        ('the sheet does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('Rename, the name field and the id inside the window', f"[...{TRUST}.querySelectorAll('form.own-name > *')].every((e) => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth; }}) && !!{TRUST}.querySelector('form.own-name .rename')"),
        ('every fingerprint group inside the window', f"[...{TRUST}.querySelectorAll('aim-fingerprint')].every((f) => [...f.shadowRoot.querySelectorAll('.groups span')].every((g) => g.getBoundingClientRect().right <= innerWidth))"),
        ('every trust word and bin inside the window', f"[...{TRUST}.querySelectorAll('.device .controls, .device .controls > *')].every((c) => c.getBoundingClientRect().right <= innerWidth)"),
    ], '', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    (f'phone encryption info edges{suffix}', 360, 720, [
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        ('the window does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('every fingerprint group and trust word inside the window', f"(() => {{ const r = {sheet('aim-encryption-info')}.querySelector('aim-trust-list.theirs').shadowRoot; return [...r.querySelectorAll('aim-fingerprint')].every((f) => [...f.shadowRoot.querySelectorAll('.groups span')].every((g) => g.getBoundingClientRect().right <= innerWidth)) && [...r.querySelectorAll('.device .controls')].every((c) => c.getBoundingClientRect().right <= innerWidth); }})()"),
    ], '', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    # The padlock's two gestures, swapped (the user, 2026-11-01): a tap
    # opens the OMEMO keys window; a right click, a long press or the
    # context-menu key the selector, OMEMO or No encryption, two checked
    # radio entries and nothing else.
    ('padlock tap', 1100, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "void 0",
        ('the button is a closed lock, not a shield', f"!!{LOCK}.querySelector('svg[data-icon=lock]') && !{LOCK}.querySelector('svg.shield')"),
        ('its title says the tap and the hold', f"{LOCK}.title.endsWith('; tap for the OMEMO keys, hold to choose the encryption')"),
        f"{LOCK}.click()",
        "",
        ('a tap opens OMEMO keys, no menu', f"(() => {{ const r = {sheet('aim-encryption-info')}; return !{OVERLAYS}.querySelector('.menu') && r.querySelector('aim-sheet').getAttribute('heading').startsWith('OMEMO keys') && !r.querySelector('[data-group=omemo-mode]'); }})()"),
    ]),
    *[(f'padlock selector{suffix}', 1100, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "void 0",
        f"(() => {{ const l = {LOCK}; const b = l.getBoundingClientRect(); l.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: b.left, clientY: b.top }})); }})()",
        ('OMEMO and No encryption, OMEMO checked, then the OTR starter Pavel announces', f"(() => {{ const items = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; return items.length === 3 && items.map((i) => i.textContent.trim()).join('|') === 'OMEMO|No encryption|Start secret chat (OTR)…' && items.slice(0, 2).every((i) => i.getAttribute('role') === 'menuitemradio') && items.slice(0, 2).map((i) => i.getAttribute('aria-checked')).join() === 'true,false' && !{OVERLAYS}.querySelector('.menu .menu-title, .menu .item.sub'); }})()"),
        ('no window opened', f"!{OVERLAYS}.querySelector('aim-encryption-info')"),
        ('the menu is inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 0.5 && m.bottom <= innerHeight + 0.5; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    # The padlock's menu of a chat with no end-to-end encryption (the user,
    # 2026-11-04, on a Telegram contact's: "too much sloppy information
    # instead of just 'not end to end encrypted' ... but missing 'Start
    # secret chat…' button"): one line, the secret chats the contact can
    # take, no Encryption information; an another.im contact's selector
    # gains OTR, and MTProto once Expert settings allow it. Desktop and
    # phone, Night and Day.
    *[(f'padlock {what}{phone}{suffix}', w, 720, [
        f"anotherim.store.openChat('{jid}')",
        "void 0",
        *pre,
        "",
        LOCK_TAP if tap else LOCK_HOLD,
        "",
        (f'the menu: {title or "no title"}; {" | ".join(labels) or "no items"}', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu'); if (!m) return false; const t = m.querySelector('.menu-title strong'); const items = [...m.querySelectorAll('button.item')].map((i) => i.querySelector('.label').textContent.trim()); return (t ? t.textContent.trim() : '') === {title!r} && !m.querySelector('.menu-title span') && items.join('|') === {'|'.join(labels)!r}; }})()"),
        ('no Encryption information entry', f"![...{OVERLAYS}.querySelectorAll('.menu button.item')].some((i) => i.textContent.includes('Encryption information'))"),
        ('the menu is inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 0.5 && m.bottom <= innerHeight + 0.5; }})()"),
    ], '', None, theme)
        for what, jid, pre, tap, title, labels in (
            ('telegram', '100200300@telegram.another.im', [], True, 'Not end-to-end encrypted', ['Start secret chat…']),
            # Nadia's client, as libtacky would say of one with no OMEMO device, announcing no secret chat either.
            ('no omemo', 'nadia@example.org', ["anotherim.backend.notify('mock', 'emit', { module: 'omemo', name: 'ChatState', args: { acc: 'ann@another.im', jid: 'nadia@example.org', state: { jid: 'nadia@example.org', enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported', profiles: [], legacy_jids: [] } } })"], True, 'Not end-to-end encrypted', []),
            ('another.im', 'pavel@another.im', [], False, '', ['OMEMO', 'No encryption', 'Start secret chat (OTR)…']),
            ('another.im mtproto', 'pavel@another.im', ["anotherim.store.settings.set('secret_foreign_mtproto', '1')"], False, '', ['OMEMO', 'No encryption', 'Start secret chat (OTR)…', 'Start secret chat (MTProto)…']),
        )
        for w, phone in ((1100, ''), (360, ' phone'))
        for theme, suffix in (('night', ''), ('day', ' day'))],
    # The switch that lets the padlock offer MTProto to an XMPP contact:
    # Expert settings' Experimental card, off by default, after Telegram
    # secret chats (on) and Matrix E2E encryption (off; the user, 2026-11-07).
    *[(f'settings expert secret chats{phone}{suffix}', w, 760, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        ('an Experimental card: Telegram secret chats on, Matrix E2E encryption on (libtacky 1.3.0), the foreign switch off', f"(() => {{ const c = {PREFS}.querySelector('.card.experimental'); const t = [...(c?.querySelectorAll('.row.toggle .title') ?? [])].map((x) => x.textContent.trim()).slice(0, 3).join(); const on = (k) => c?.querySelector(`button.${{k}}`)?.getAttribute('aria-checked'); return t === 'Telegram secret chats,Matrix E2E encryption,Allow foreign E2EE in XMPP' && on('mtproto-enabled') === 'true' && on('matrix-e2e-enabled') === 'true' && on('secret-foreign-mtproto') === 'false'; }})()"),
        f"{PREFS}.querySelector('button.secret-foreign-mtproto').scrollIntoView({{ block: 'center' }})",
        f"{PREFS}.querySelector('button.secret-foreign-mtproto').click()",
        "",
        ('on, and stored', f"{PREFS}.querySelector('button.secret-foreign-mtproto').getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('secret_foreign_mtproto') === '1'"),
        ('nothing runs past the window', f"[...{PREFS}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().right <= innerWidth + 1)"),
    ], '', None, theme)
        for w, phone in ((1440, ''), (360, ' phone'))
        for theme, suffix in (('night', ''), ('day', ' day'))],
    # Expert settings' Custom CSS (the user, 2026-11-22; state/custom-css.ts,
    # docs/customization.md): the last card, a code field applied as it is
    # typed, a remote url() taken out and said, Reset; then the sample of
    # the docs in force across shadow roots (the parts, a token, a class
    # rule inside the list), and the same text left off in safe mode
    # (`?nocss`).
    *[(f'settings expert custom css{phone}{suffix}', w, 760, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        ('the last card is Custom CSS, its field in the monospace face, Reset off while empty', f"(() => {{ const cs = [...{PREFS}.querySelectorAll('.card')]; const c = cs.at(-1); const a = c?.querySelector('textarea.custom-css-text'); return c?.classList.contains('custom-css') && c.querySelector('h3').textContent.trim() === 'Custom CSS' && /mono/i.test(getComputedStyle(a).fontFamily) && c.querySelector('button.custom-css-reset').disabled; }})()"),
        CSS_TYPE(CSS_SAMPLE),
        ('the remote url() is taken out and said, the rest applied', f"(() => {{ const n = {PREFS}.querySelector('.custom-css-removed'); return !!n && n.textContent.trim() === 'Removed (loads from the network): https://tracker.example/p.png' && getComputedStyle(document.documentElement).getPropertyValue('--radius-bubble').trim() === '14px'; }})()"),
        ('Reset is on', f"!{PREFS}.querySelector('button.custom-css-reset').disabled"),
        f"{PREFS}.querySelector('button.custom-css-reset').scrollIntoView({{ block: 'end' }})",
        ('nothing runs past the window', f"[...{PREFS}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().right <= innerWidth + 1) && {PREFS}.querySelector('textarea.custom-css-text').getBoundingClientRect().right <= innerWidth + 1"),
    ], '', None, theme)
        for w, phone in ((1440, ''), (360, ' phone'))
        for theme, suffix in (('night', ''), ('day', ' day'))],
    *[(f'custom css applied{suffix}', width, 720, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        CSS_TYPE(CSS_SAMPLE),
        ('applied', "getComputedStyle(document.documentElement).getPropertyValue('--radius-bubble').trim() === '14px'"),
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        ("the list's rows, through ::part(chat-row), and a class rule inside its shadow root", f"(() => {{ const b = {LIST}.querySelector('li button.row'); return !!b && getComputedStyle(b).paddingTop === '3px' && getComputedStyle({LIST}.querySelector('li .name')).letterSpacing === '0.3px'; }})()"),
        OPEN_ROOM,
        ('messages drawn', f"{ROWS}.length > 0"),
        ("every bubble through ::part(bubble), ours through ::part(bubble-out)", f"(() => {{ const r = {ROWS}.filter((x) => x.shadowRoot.querySelector('.bubble')); const own = r.filter((x) => x.shadowRoot.querySelector('.row--own')); const b = (x) => getComputedStyle(x.shadowRoot.querySelector('.bubble')); return r.length > 2 && own.length > 0 && r.every((x) => b(x).paddingLeft === '13px') && own.every((x) => b(x).backgroundColor === 'rgb(123, 63, 191)'); }})()"),
        ("the token reaches the bubble's own styles", f"getComputedStyle({ROWS}.find((x) => x.shadowRoot.querySelector('.bubble')).shadowRoot.querySelector('.bubble')).getPropertyValue('--radius-bubble').trim() === '14px'"),
        ("the header through ::part(header), the composer's field through ::part(composer-field)", f"getComputedStyle({CHAT}.querySelector('header')).borderBottomWidth === '2px' && getComputedStyle({COMPOSER}.querySelector('textarea')).borderTopLeftRadius === '14px'"),
        *([("the sidebar through ::part(sidebar)", f"getComputedStyle({SHELL}.querySelector('.list-column')).borderRightWidth === '2px'")] if width > 600 else []),
        ('nothing remote reached the sheet', "[...document.adoptedStyleSheets].every((s) => ![...s.cssRules].some((r) => r.cssText.includes('tracker.example')))"),
    ], '', None, theme) for theme, suffix, width in (('night', '', 1100), ('day', ' day', 1100), ('night', ' phone', 380), ('day', ' phone day', 380))],
    ('custom css safe mode', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        CSS_TYPE(CSS_SAMPLE),
        ('kept, said, and not applied', f"!!{PREFS}.querySelector('.custom-css-safe') && localStorage.getItem('anotherim.custom-css').includes('--radius-bubble') && getComputedStyle(document.documentElement).getPropertyValue('--radius-bubble').trim() === '5px'"),
    ], '&nocss', None, 'night'),
    # The user, 2026-10-13: "in chats, remove placeholder like "Message Casino
    # Calavera" and increase system messages font by 1 point"; then 2026-10-25:
    # "there should be placeholder - 'Write a message...' like in telegram in
    # dimmed color", and the bar "3px less from top and 3px less from bottom".
    ('chat field and system lines', 1100, 720, [
        "anotherim.store.openChat('pavel@another.im')",
        "void 0",
        ("the field says Write a message… in the dim colour, and keeps the chat's name for a screen reader", f"(() => {{ const a = {CHAT}.querySelector('aim-composer').shadowRoot.querySelector('textarea'); const d = document.createElement('span'); d.style.color = 'var(--text-dim)'; a.parentElement.append(d); const dim = getComputedStyle(d).color; d.remove(); return a.placeholder === 'Write a message…' && a.getAttribute('aria-label') === 'Message Pavel' && getComputedStyle(a, '::placeholder').color === dim; }})()"),
        ('the bar is 5px above and below its 40px strip', f"(() => {{ const c = {CHAT}.querySelector('aim-composer'); const cs = getComputedStyle(c); return cs.paddingTop === '5px' && cs.paddingBottom === '5px' && c.shadowRoot.querySelector('textarea').getBoundingClientRect().height === 40; }})()"),
        ('the day heading is 12px, a point over the tiny size', f"getComputedStyle({CHAT}.querySelector('.daybreak span')).fontSize === '12px'"),
    ]),
    # "not end-to-end encrypted" as a card over the feed in the keys-to-review
    # card's style, closed for the chat on this device (the user, 2026-10-13;
    # its words end to end, 2026-10-25).
    ('not encrypted card up', 1100, 720, [
        "localStorage.removeItem('anotherim.plainNotice.closed'); anotherim.store.openChat('pavel@another.im')",
        "void 0",
        "anotherim.store.api.omemoSetEnabled('ann@another.im', 'pavel@another.im', false)",
        "",
        ('the card is up, with its close', f"!!{CHAT}.querySelector('.feed > .plain-card .close')"),
        ('it says not end-to-end encrypted', f"{CHAT}.querySelector('.feed > .plain-card .text').textContent.trim() === 'Messages in this chat are not end-to-end encrypted'"),
    ]),
    ('not encrypted card', 1100, 720, [
        "localStorage.removeItem('anotherim.plainNotice.closed'); anotherim.store.openChat('pavel@another.im')",
        "void 0",
        "anotherim.store.api.omemoSetEnabled('ann@another.im', 'pavel@another.im', false)",
        "",
        ('the card floats over the top of the feed, in the system pill', f"(() => {{ const c = {CHAT}.querySelector('.feed > .plain-card'); if (!c) return false; const b = c.querySelector('.bar').getBoundingClientRect(), f = {CHAT}.querySelector('.feed').getBoundingClientRect(); return getComputedStyle(c).position === 'absolute' && b.top - f.top < 16 && b.width < f.width - 20 && !c.querySelector('.link'); }})()"),
        ('the keys-to-review card sits under it, not over it', f"(() => {{ const r = {CHAT}.querySelector('aim-key-review-bar'); if (!r || r.hidden) return true; const a = {CHAT}.querySelector('.plain-card .bar').getBoundingClientRect(), b = r.shadowRoot.querySelector('.bar').getBoundingClientRect(); return b.top >= a.bottom; }})()"),
        f"{CHAT}.querySelector('.plain-card .close').click()",
        "",
        ('closed, it stays closed for the chat', f"!{CHAT}.querySelector('.plain-card') && localStorage.getItem('anotherim.plainNotice.closed').includes('pavel@another.im')"),
    ]),
    ('contact encryption tile', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('contact info has the Encryption tile and no key list', f"!!{CI}.querySelector('.tile.encryption') && !{CI}.querySelector('aim-trust-list')"),
        f"{CI}.querySelector('.tile.encryption').click()",
        ('the tile opens Encryption information on them', f"!!{OVERLAYS}.querySelector('aim-encryption-info') && !!{sheet('aim-encryption-info')}.querySelector('aim-trust-list.theirs')"),
    ]),
    # OMEMO in a room (state/omemo-room.ts, libtacky's room_status): the
    # mock's tacky is members-only and non-anonymous, so encrypted by
    # default; a room joined here is open to anyone and cannot be.
    ('room padlock', 1100, 720, [
        OPEN_ROOM,
        ('the header draws the padlock, closed', f"!!{LOCK} && !{LOCK}.classList.contains('lock--off')"),
        ('no "not encrypted" line', f"!{CHAT}.querySelector('.plain-notice, .plain-card')"),
    ]),
    ('room encryption info', 1100, 720, [
        OPEN_ROOM,
        # A tap opens the window (the user, 2026-11-01; a right click is the selector).
        f"{LOCK}.click()",
        ('the room window lists the members', f"{sheet('aim-encryption-info')}.querySelectorAll('.members .member').length === 2"),
        ('each member has a key list', f"[...{sheet('aim-encryption-info')}.querySelectorAll('.members aim-trust-list')].every((l) => l.shadowRoot.querySelectorAll('.device').length > 0)"),
        ('no switch here: it is the padlock menu', f"!{sheet('aim-encryption-info')}.querySelector('.toggle')"),
        ('OMEMO keys, with no versions', f"(() => {{ const r = {sheet('aim-encryption-info')}; return r.querySelector('aim-sheet').getAttribute('heading').startsWith('OMEMO keys') && !r.querySelector('[data-group=omemo-mode], .why.version'); }})()"),
        ("each member's card keeps its heading over the same key rows", f"[...{sheet('aim-encryption-info')}.querySelectorAll('.members .member')].every((m) => m.querySelector('h4.member-name').textContent.trim() && [...m.querySelector('aim-trust-list').shadowRoot.querySelectorAll('.device')].every((d) => d.querySelector('.controls .trust') && d.querySelector('aim-fingerprint[colored], .no-key')))"),
    ]),
    # A room send that some members' keys could not be reached for
    # (libtacky #12): one that went to the others has no "Not sent" banner,
    # its row names whom it missed (a contact by name, a stranger by JID)
    # and the room's window says it went; one they stopped keeps the
    # banner and the window says it was not sent.
    ('room send left out', 1100, 720, [
        OPEN_ROOM,
        ('messages drawn', f"{ROWS}.length > 0"),
        "anotherim.backend.notify('mock', 'roomLeftOut', { jid: 'tacky@conference.another.im', sent: true })",
        ('our row names whom it did not reach, by name where known', f"{ROWS}.some((r) => r.shadowRoot.querySelector('.left-out-line')?.textContent === 'Not delivered to Mira, zed@example.net')"),
        ('and no "Not sent" banner above the feed', f"!{CHAT}.querySelector('.plain-notice.unreachable')"),
        f"{LOCK}.click()",
        ('the window says it went to the others', f"(() => {{ const c = {sheet('aim-encryption-info')}.querySelector('.unreachable'); return c?.dataset.sent === 'true' && c.querySelector('h3').textContent === 'The last message did not reach everyone' && c.querySelectorAll('.who li').length === 2; }})()"),
    ]),
    ('room send stopped', 1100, 720, [
        OPEN_ROOM,
        ('messages drawn', f"{ROWS}.length > 0"),
        "anotherim.backend.notify('mock', 'roomLeftOut', { jid: 'tacky@conference.another.im', sent: false })",
        ('the banner says it was not sent, naming them', f"{CHAT}.querySelector('.plain-notice.unreachable')?.textContent.includes('Not sent: it could not be encrypted for Mira (no device with OMEMO keys), zed@example.net')"),
        ('our row failed, with no left-out line', f"{ROWS}.some((r) => r.message?.content?.body === 'Stopped by two members' && !!r.shadowRoot.querySelector('.failed-line') && !r.shadowRoot.querySelector('.left-out-line'))"),
        f"{LOCK}.click()",
        ('the window says it was not sent', f"(() => {{ const c = {sheet('aim-encryption-info')}.querySelector('.unreachable'); return c?.dataset.sent === 'false' && c.querySelector('h3').textContent === 'The last message was not sent'; }})()"),
    ]),
    *[(f'phone room encryption info{suffix}', 360, 720, [
        OPEN_ROOM,
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'tacky@conference.another.im', room: true })",
        ('the window does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, theme) for theme, suffix in (('night', ''), ('day', ' day'))],
    ('open room padlock', 1100, 720, [
        "anotherim.backend.notify('bookmarks', 'item', { acc: 'ann@another.im', jid: 'lobby@conference.another.im', name: 'Lobby', autojoin: 1 })",
        "anotherim.store.openChat('lobby@conference.another.im?join')",
        "void 0",
        ('the padlock is open', f"!!{LOCK}?.classList.contains('lock--off')"),
        # A room in the clear says nothing more (the user: no "not
        # encrypted" in rooms): the open padlock is the whole of it.
        ('and no "not encrypted" line', f"!{CHAT}.querySelector('.plain-notice, .plain-card')"),
    ]),
    ('open room encryption info', 1100, 720, [
        "anotherim.backend.notify('bookmarks', 'item', { acc: 'ann@another.im', jid: 'lobby@conference.another.im', name: 'Lobby', autojoin: 1 })",
        "anotherim.store.openChat('lobby@conference.another.im?join')",
        "void 0",
        # A room that cannot use OMEMO keeps its gestures: a right click opens the window.
        f"(() => {{ const l = {LOCK}; const b = l.getBoundingClientRect(); l.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: b.left, clientY: b.top }})); }})()",
        ('it says why', f"{sheet('aim-encryption-info')}.querySelector('.status .why').textContent.includes('members-only')"),
        ('no switch here: it is the padlock menu', f"!{sheet('aim-encryption-info')}.querySelector('.toggle')"),
    ]),
    ('room encryption row', 1100, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('room details has an Encryption information row', f"!!{sheet('aim-muc-details')}.querySelector('.row-button.encryption-info')"),
    ]),
    ('phone room details', 380, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('the sheet takes the whole window', f"{sheet('aim-muc-details')}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
    ]),
    ('phone room details long nick', 360, 720, [
        "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        LONG_NICK_IN('.my-nick'),
        "",
        ('a long nick ellipsises, both chips whole inside the card (the user, 2026-11-07)', YOU_CARD_FITS),
        ('the sheet\'s body does not scroll sideways', SIDEWAYS_NOT),
    ]),
    # A phone's room header: the subject under the name, cut to one line,
    # the People button with the count beside its icon while its sheet is
    # away (the user, 2026-11-10); the sheet's heading says it too.
    ('phone room header', 380, 720, [
        OPEN_ROOM,
        "",
        ('the subject under the name, cut to one line inside the header', f"(() => {{ const l = {CHAT}.querySelector('header .subject.room-line'); const r = l.getBoundingClientRect(); return l.textContent.trim().startsWith('Tacky in the browser') && r.height <= 20 && r.right <= innerWidth && l.scrollWidth > l.clientWidth; }})()"),
        ('the People button says how many, inside the header', f"(() => {{ const b = {CHAT}.querySelector('header .tool.people'); const c = b.querySelector('.people-count'); return !!c && c.textContent === '6' && b.getBoundingClientRect().right <= innerWidth; }})()"),
    ]),
    ('phone room members', 380, 720, [
        OPEN_ROOM,
        "",
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('Members with its count beside it', f"(() => {{ const h = {sheet('aim-muc-details')}.querySelector('aim-sheet').shadowRoot.querySelector('h2'); return h.querySelector('.heading-text').textContent === 'Members' && h.querySelector('.heading-count').textContent === '6'; }})()"),
        ('the search button and the close in the header, inside the screen, no field yet', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('.find-toggle').getBoundingClientRect(); return !r.querySelector('#occupant-filter') && b.left >= 0 && b.right <= innerWidth && b.width >= 28; }})()"),
        ('Offline members with what each is, inside the screen', f"(() => {{ const r = {sheet('aim-muc-details')}; const s = r.querySelector('[data-section=offline]'); return s.querySelector('.label').textContent === 'Offline members' && [...s.querySelectorAll('.l2.what')].every((l) => l.getBoundingClientRect().right <= innerWidth); }})()"),
    ]),
    # Settings, Notifications: the notices themselves, no push state.
    ('notifications', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        ('the page draws the notification settings', f"!!{PREFS}.querySelector('aim-notification-settings')"),
        ('in a browser, the permission\'s switch and the push\'s apart, or why it cannot', f"(() => {{ const r = {PREFS}.querySelector('aim-notification-settings'); return (!!r.querySelector('.notify-permission') && !!r.querySelector('.vendor-push')) || /cannot|blocked/.test(r.textContent); }})()"),
        # One card, no heading, no text-only cards, no Delivery card in a
        # browser, no account's push (the user, 2026-10-27).
        # Headed Notifications since it shares its page with the call devices (2026-11-22).
        ('one card, headed Notifications, no account rows, no Delivery card', f"(() => {{ const r = {PREFS}.querySelector('aim-notification-settings'); const c = r.querySelectorAll('.card'); return c.length === 1 && c[0].querySelector('header h3')?.textContent.trim() === 'Notifications' && !r.querySelector('.row.account') && !{PREFS}.querySelector('.delivery-card, .row.delivery, .card.desktop, .card.closed, .card.alerts'); }})()"),
    ]),
    # Telegram secret chats (the user, 2026-10-25: "Let's implement telegram
    # secret chats"; the design's §5): the mock's ready chat with Mari Kask,
    # her offer, the bar, the timer, the key sheet, the refusals.
    ('secret chat row', 1100, 720, [
        ("the ready chat is a row of its own, Telegram's blue lock after Mari's name, no plane", f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='{SECRET_JS}']`); const g = l.querySelector('.kind-lock'); return l.dataset.secret === 'ready' && l.querySelector('.name').textContent.trim() === 'Mari Kask' && {KIND_LOCK_IS}(g, 'telegram') && g.getAttribute('title') === 'Telegram secret chat' && !l.querySelector('.who svg[data-icon=telegram]') && getComputedStyle(g).color !== getComputedStyle(l.querySelector('.when')).color; }})()"),
        "anotherim.backend.notify('mock', 'mtprotoOffer', {})",
        "",
        ('her offer is a row with Decline and Accept under it, inside the list', f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='{OFFER_JS}']`); const o = l.querySelector('.secret-offer'); const r = o.getBoundingClientRect(); return l.dataset.secret === 'offered' && [...o.querySelectorAll('button')].map((b) => b.textContent.trim()).join() === 'Decline,Accept' && r.right <= l.getBoundingClientRect().right + 1 && r.height > 0; }})()"),
        ('the list does not scroll sideways', f"{LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1"),
    ]),
    ('secret chat', 1100, 720, [
        OPEN_SECRET,
        ('the header is Mari\'s, Telegram\'s blue lock and "Telegram secret chat" under her name, and no padlock or call button', f"{CHAT}.querySelector('header .secret-line').textContent.trim() === 'Telegram secret chat' && {KIND_LOCK_IS}({CHAT}.querySelector('header .secret-line .kind-lock'), 'telegram') && {KIND_LOCK_IS}({E2E}.querySelector('.glyph .kind-lock'), 'telegram') && !{CHAT}.querySelector('header .tool.lock') && !{CHAT}.querySelector('header .tool.call')"),
        ('the bar says it is end-to-end encrypted, its timer 30s and the key beside it', f"(() => {{ const b = {E2E}; return b.querySelector('.bar').dataset.state === 'ready' && b.querySelector('.state').textContent.trim() === 'End-to-end encrypted' && b.querySelector('.ttl .short').textContent.trim() === '30s' && !!b.querySelector('.key svg[data-icon=fingerprint]'); }})()"),
        ('the bar is one line under the header', f"(() => {{ const r = {E2E}.querySelector('.bar').getBoundingClientRect(); return r.height <= 40 && r.top >= {CHAT}.querySelector('header').getBoundingClientRect().bottom - 1; }})()"),
        ('her message with a timer shows it in its meta line', f"{ROWS}.some((r) => (r.shadowRoot.querySelector('.meta .ttl')?.title ?? '').includes('Self-destruct timer: 30 seconds') && !!r.shadowRoot.querySelector('.meta .ttl svg.ttl-pie'))"),
        ('no "not encrypted" card here', f"!{CHAT}.querySelector('.plain-card')"),
        ('the composer is there, its sticker button too', f"!!{CHAT}.querySelector('aim-composer') && !!{COMPOSER}.querySelector('.stickers, [data-tool=stickers], button[title*=ticker]')"),
        MENU_ON_SECRET,
        ('a message menu without Edit, Forward or reactions', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Reply') && !t.includes('Edit') && !t.includes('Forward…') && !{OVERLAYS}.querySelector('.quick'); }})()"),
    ]),
    # libtacky 1.1.3: a secret chat's file is fetched only when asked for,
    # through the gateway (`file download`), kept sealed and read back with
    # `file read`.
    ('secret chat file', 1100, 720, [
        OPEN_SECRET,
        "",
        ("Mari's picture waits for a tap: nothing fetched by itself", f"anotherim.store.state.transfers['{SECRET_PHOTO}']?.state === 'idle' && {ROWS}.some((r) => !!r.shadowRoot.querySelector('.shot--waiting'))"),
        f"anotherim.store.loadAttachment('{SECRET_PHOTO}', 'image/png')",
        "",
        ('tapped: downloaded, read back and drawn', f"anotherim.store.state.transfers['{SECRET_PHOTO}']?.state === 'done' && {ROWS}.some((r) => !!r.shadowRoot.querySelector('img.shot'))"),
    ]),
    ('secret chat timer', 1100, 720, [
        OPEN_SECRET,
        f"{E2E}.querySelector('.ttl').click()",
        ("the timer's menu: Telegram's eight, 30 seconds ticked", f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.length === 8 && t[0].startsWith('Off') && t[7].startsWith('1 week'); }})()"),
        ('and stays on screen', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.bottom <= innerHeight && r.right <= innerWidth && r.left >= 0; }})()"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim().startsWith('1 hour')).click()",
        "",
        ('picked: the button says 1h', f"{E2E}.querySelector('.ttl .short').textContent.trim() === '1h'"),
    ]),
    ('secret key sheet', 1100, 720, [
        OPEN_SECRET,
        f"{E2E}.querySelector('.key').click()",
        "",
        ('the identicon: 144 cells in Telegram\'s four colours, square', f"(() => {{ const svg = {KEY}.querySelector('svg.identicon'); const r = svg.getBoundingClientRect(); const fills = new Set([...svg.querySelectorAll('rect')].map((x) => x.getAttribute('fill'))); return svg.querySelectorAll('rect').length === 144 && fills.size === 4 && Math.abs(r.width - r.height) < 1 && r.width >= 150; }})()"),
        ('the five emoji, the hex in four lines, Telegram\'s words', f"{KEY}.querySelector('.emoji').textContent.trim().split(' ').length === 5 && {KEY}.querySelector('.hex').textContent.split('\\n').length === 4 && {KEY}.querySelector('.words').textContent.includes(\"match on Mari Kask's device\")"),
        ('the sheet fits', f"(() => {{ const b = {KEY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    ('secret key sheet phone', 380, 720, [
        OPEN_SECRET,
        f"{E2E}.querySelector('.key').click()",
        "",
        ('the identicon and the hex fit a phone', f"(() => {{ const b = {KEY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); const h = {KEY}.querySelector('.hex').getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && h.right <= innerWidth && {KEY}.querySelector('svg.identicon').getBoundingClientRect().right <= innerWidth; }})()"),
    ]),
    ('secret chat phone', 380, 720, [
        OPEN_SECRET,
        ('the bar fits a phone, its timer and key on screen', f"(() => {{ const b = {E2E}; const k = b.querySelector('.key').getBoundingClientRect(); return k.right <= innerWidth && b.querySelector('.bar').scrollWidth <= b.querySelector('.bar').clientWidth + 1; }})()"),
    ]),
    ('secret offer', 1100, 720, [
        "anotherim.backend.notify('mock', 'mtprotoOffer', {})",
        "",
        OPEN_OFFER,
        ('the composer gives way to Decline and Accept', f"(() => {{ const g = {CHAT}.querySelector('aim-e2e-gate').shadowRoot; return g.querySelector('.why').textContent.includes('invites you') && !{CHAT}.querySelector('aim-composer') && !!g.querySelector('.accept'); }})()"),
        ('no timer or key before it is accepted', f"!{E2E}.querySelector('.ttl') && !{E2E}.querySelector('.key')"),
        f"{CHAT}.querySelector('aim-e2e-gate').shadowRoot.querySelector('.accept').click()",
        "",
        ('accepted: ready, the composer back', f"{E2E}.querySelector('.bar').dataset.state === 'ready' && !!{CHAT}.querySelector('aim-composer')"),
    ]),
    ('secret start', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: '100200300@telegram.another.im' })",
        "",
        ('Mari\'s page lists the secret chat her phone owns', f"[...{CI}.querySelectorAll('.secret-elsewhere')].some((f) => f.textContent.includes('Telegram secret chat on phone'))"),
        "anotherim.store.ui.closeAll ? anotherim.store.ui.closeAll() : anotherim.store.ui.close()",
        "anotherim.store.openChat('100200300@telegram.another.im')",
        "",
        f"{CHAT}.querySelector('header .tool[title=\"Conversation details\"]').click()",
        "",
        ("her chat's menu has the one Start secret chat (the user, 2026-11-02)", f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).filter((x) => /secret chat/i.test(x)).join() === 'Start secret chat'"),
        f"{SECRET_START_ITEM}.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true }}))",
        "",
        ("its kinds: the Telegram secret chat hers and the tap's, OTR greyed, not through a gateway; no Telegram-style one while Expert settings do not allow it", f"{KINDS_ARE}([['OTR secret chat', 0, 0, 'Not through a gateway'], ['Telegram secret chat', 1, 1, '']])"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')][1].click()",
        "",
        ('the new chat opens, waiting for her', f"anotherim.store.state.openChat.includes('/e2e-') && {CHAT}.querySelector('aim-e2e-gate').shadowRoot.querySelector('.why').textContent.includes('Waiting for Mari Kask')"),
    ]),
    # #58: a Telegram contact's last seen as Telegram says it, in our words;
    # in the colour of the show it comes with since the user's 2026-11-07
    # "Now 'Last seen 4 hours ago' seems to be offline" (grey before).
    ('telegram last seen', 1100, 720, [
        "anotherim.store.openChat('100200300@telegram.another.im')",
        "",
        "anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.another.im', show: 'away', status: 'Last seen 2026-10-26 22:41 UTC' })",
        "",
        ('a Telegram contact last seen at a time: in our words and zone, not Away, not UTC, amber as the away it came with (the user, 2026-11-07)', f"(() => {{ const p = {CHAT}.querySelector('header .subject.presence'); const t = p.textContent.trim(); return t.startsWith('Last seen') && !t.includes('UTC') && !t.includes('Away') && p.classList.contains('presence--busy'); }})()"),
        "anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.another.im', show: 'xa', status: 'Last seen within a week' })",
        "",
        ("Telegram's within a week, in extended away's colour", f"(() => {{ const p = {CHAT}.querySelector('header .subject.presence'); return p.textContent.trim() === 'Last seen within a week' && p.classList.contains('presence--xa'); }})()"),
        "anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.another.im', show: 'away', status: '' })",
        "",
        ("an away with no words is Telegram's recently, not Away, amber", f"(() => {{ const p = {CHAT}.querySelector('header .subject.presence'); return p.textContent.trim() !== 'Away' && p.classList.contains('presence--busy'); }})()"),
    ]),
    ('telegram last seen phone', 360, 720, [
        "anotherim.store.openChat('100200300@telegram.another.im')",
        "",
        "anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.another.im', show: 'away', status: 'Last seen 2026-10-26 22:41 UTC' })",
        "",
        ('a Telegram contact last seen at a time: in our words and zone, not Away, not UTC, amber as the away it came with (the user, 2026-11-07)', f"(() => {{ const p = {CHAT}.querySelector('header .subject.presence'); const t = p.textContent.trim(); return t.startsWith('Last seen') && !t.includes('UTC') && !t.includes('Away') && p.classList.contains('presence--busy'); }})()"),
        "anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.another.im', show: 'xa', status: 'Last seen within a week' })",
        "",
        ("Telegram's within a week, in extended away's colour", f"(() => {{ const p = {CHAT}.querySelector('header .subject.presence'); return p.textContent.trim() === 'Last seen within a week' && p.classList.contains('presence--xa'); }})()"),
        "anotherim.backend.notify('mock', 'presence', { jid: '100200300@telegram.another.im', show: 'away', status: '' })",
        "",
        ("an away with no words is Telegram's recently, not Away, amber", f"(() => {{ const p = {CHAT}.querySelector('header .subject.presence'); return p.textContent.trim() !== 'Away' && p.classList.contains('presence--busy'); }})()"),
        ('nothing sideways', "document.documentElement.scrollWidth <= window.innerWidth"),
    ], '', None, 'day'),
    # OTR secret chats (the user, 2026-10-26: "There should be option to
    # start OTR secret chat. As it is explicit thing no blind trust ... SMP
    # preferred, but manual verification is also possible"): a row of its own
    # beside the contact's, the lock after the name in the trust's colour, the
    # start with a device picked, a request, SMP and the fingerprints, a
    # changed key.
    # A secret chat's lock by its protocol (the user, 2026-11-04: "Should be
    # just lock icon ... For OTR the green lock ..., for Telegram a blue lock
    # (same color as the default accent), and for Matrix the Element color"):
    # Mira's OTR row and Mari's Telegram one in the list, each a plain lock in
    # its colour, no plane. No row is a Matrix secret chat yet, so the third
    # is OTR's lock given Matrix's class after Nadia's name, a stand-in that
    # shows the token on the list's own style. Night and Day.
    *[(f'secret locks{suffix}', 1100, 720, [
        ("OTR's lock green, Telegram's the theme's default accent, two colours", f"(() => {{ const o = {LIST}.querySelector(`li[data-jid='{OTR_MIRA}'] .kind-lock`); const g = {LIST}.querySelector(`li[data-jid='{SECRET_JS}'] .kind-lock`); const accent = (() => {{ const d = document.createElement('span'); d.style.color = 'var(--accent)'; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }})(); return {KIND_LOCK_IS}(o, 'otr') && {KIND_LOCK_IS}(g, 'telegram') && getComputedStyle(g).color === accent && getComputedStyle(o).color !== getComputedStyle(g).color && getComputedStyle(o).color === '{otr}'; }})()"),
        ("no plane, no Telegram mark, on either secret row", f"![...{LIST}.querySelectorAll(`li[data-secret] .title svg`)].some((x) => x.dataset.icon !== 'lock' && x.dataset.icon !== 'group')"),
        f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='nadia@example.org'] .name`); const k = {LIST}.querySelector(`li[data-jid='{OTR_MIRA}'] .kind-lock`).cloneNode(true); k.className = 'kind-lock kind-lock--matrix'; k.dataset.kind = 'matrix'; k.dataset.standin = ''; k.title = 'Matrix (stand-in)'; l.after(k); }})()",
        ("Matrix's lock in Element's #0dbd8b", f"{KIND_LOCK_IS}({LIST}.querySelector('.kind-lock[data-standin]'), 'matrix') && getComputedStyle({LIST}.querySelector('.kind-lock[data-standin]')).color === 'rgb(13, 189, 139)'"),
    ], '', None, theme) for theme, suffix, otr in (('night', '', 'rgb(78, 194, 123)'), ('day', ' day', 'rgb(40, 135, 78)'))],
    ('otr row', 1100, 720, [
        ("Mira's secret chat is a row of its own, OTR's green lock before her name, its words not verified", f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='{OTR_MIRA}']`); const k = l.querySelector('.kind-lock'); const n = l.querySelector('.name'); return l.dataset.secret === 'encrypted' && n.textContent.trim() === 'Mira' && !!(k.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) && {KIND_LOCK_IS}(k, 'otr') && k.getAttribute('title') === 'Secret chat, not verified' && !!{LIST}.querySelector(`li[data-jid='mira@example.org']`); }})()"),
        "anotherim.backend.notify('mock', 'otrRequest', {})",
        "",
        ("Pavel's phone asks: a row with Decline and Accept under it, inside the list", f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='{OTR_PAVEL_PHONE}']`); const o = l.querySelector('.secret-offer'); const r = o.getBoundingClientRect(); return l.dataset.secret === 'pending' && l.querySelector('.secret-state').textContent.trim() === 'wants a secret chat' && [...o.querySelectorAll('button')].map((b) => b.textContent.trim()).join() === 'Decline,Accept' && r.right <= l.getBoundingClientRect().right + 1 && r.height > 0; }})()"),
        ('the list does not scroll sideways', f"{LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1"),
    ]),
    ('otr chat', 1100, 720, [
        OPEN_OTR,
        ("the header is Mira's: the lock after her name, the state and the device under it", f"(() => {{ const h = {CHAT}.querySelector('header'); return h.querySelector('.who-button.secret .name').textContent.trim() === 'Mira' && {KIND_LOCK_IS}({OTR_HEADER_LOCK}, 'otr') && h.querySelector('.secret-line').textContent.replace(/\\s+/g, ' ').trim() === 'Encrypted, not verified · desk'; }})()"),
        ('no search, call or OMEMO padlock; the verify tool instead', f"(() => {{ const h = {CHAT}.querySelector('header'); return !h.querySelector('.tool[title=\"Search this chat\"]') && !h.querySelector('.tool.call') && !h.querySelector('.tool.lock') && !!h.querySelector('.tool.secret-verify'); }})()"),
        ('the bar keeps "not verified" in view with Verify…, one line under the header', f"(() => {{ const b = {OTR_BAR}.querySelector('.unverified'); const r = b.getBoundingClientRect(); return b.textContent.includes('not verified') && b.querySelector('.verify').textContent.trim() === 'Verify…' && r.top >= {CHAT}.querySelector('header').getBoundingClientRect().bottom - 1 && r.height <= 44; }})()"),
        ('no "not encrypted" card, request bar or key review', f"!{CHAT}.querySelector('.plain-card') && !{CHAT}.querySelector('aim-request-bar') && !{CHAT}.querySelector('aim-key-review-bar')"),
        ('the composer is text only: no paperclip, stickers or microphone', f"!!{CHAT}.querySelector('aim-composer') && !{COMPOSER}.querySelector('.attach') && !{COMPOSER}.querySelector('.stickers') && !{COMPOSER}.querySelector('.mic, [data-action=record]')"),
        MENU_ON_SECRET,
        ('a message menu with Edit, without Forward or reactions', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Reply') && t.includes('Edit') && !t.includes('Forward…') && !{OVERLAYS}.querySelector('.quick'); }})()"),
    ]),
    ('otr verify smp', 1100, 720, [
        OPEN_OTR,
        f"{CHAT}.querySelector('header .tool.secret-verify').click()",
        "",
        ('the sheet opens on Question, Mira not verified', f"{OTR_VERIFY}.querySelector('.way-smp').getAttribute('aria-checked') === 'true' && {OTR_VERIFY}.querySelector('.status').textContent.includes('Not verified') && !!{OTR_VERIFY}.querySelector('#smp-question')"),
        ('the sheet fits', f"(() => {{ const b = {OTR_VERIFY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{OTR_TYPE}({OTR_VERIFY}, '#smp-question', 'Our duck?'); {OTR_TYPE}({OTR_VERIFY}, '#smp-secret', 'duck')",
        f"{OTR_VERIFY}.querySelector('.go').click()",
        "",
        "",
        ('Mira gave the same answer: verified, the lock blue in the sheet, the header\'s green one saying so', f"{OTR_VERIFY}.querySelector('.result--succeeded').textContent.includes('Mira gave the same answer') && {OTR_LOCK_IS}({OTR_VERIFY}.querySelector('.status .secret-lock'), 'smp') && {KIND_LOCK_IS}({OTR_HEADER_LOCK}, 'otr') && {OTR_HEADER_LOCK}.getAttribute('title') === 'Secret chat, verified by question (SMP)'"),
        ('the header says verified with a secret; the bar says so until the sheet is closed', f"{CHAT}.querySelector('header .secret-line').textContent.includes('Encrypted, verified with a secret') && !{OTR_BAR}.querySelector('.unverified') && !!{OTR_BAR}.querySelector('.smp-succeeded')"),
        f"{OTR_VERIFY}.querySelector('.done').click()",
        "",
        ('closed: no bar left over a verified chat', f"!{OTR_BAR}.querySelector('.bar')"),
    ]),
    ('otr verify manual', 1100, 720, [
        OPEN_OTR,
        f"{CHAT}.querySelector('header .tool.secret-verify').click()",
        "",
        f"{OTR_VERIFY}.querySelector('.way-manual').click()",
        "",
        ("both fingerprints in five groups of eight, Mira's emoji beside hers", f"(() => {{ const g = (w) => [...{OTR_VERIFY}.querySelectorAll(`.${{w}} .groups span`)].map((s) => s.textContent); return g('theirs').length === 5 && g('ours').length === 5 && g('theirs').every((x) => /^[0-9A-F]{{8}}$/.test(x)) && {OTR_VERIFY}.querySelector('.theirs .emoji').textContent.trim().split(' ').length === 7; }})()"),
        f"{OTR_VERIFY}.querySelector('.mark').click()",
        "",
        ('marked: the lock green in the sheet, the header\'s saying so', f"{OTR_LOCK_IS}({OTR_VERIFY}.querySelector('.status .secret-lock'), 'manual') && {OTR_HEADER_LOCK}.getAttribute('title') === 'Secret chat, verified by fingerprint' && !!{OTR_VERIFY}.querySelector('.unverify')"),
        f"{OTR_VERIFY}.querySelector('aim-sheet').shadowRoot.querySelector('header button.x').click()",
        "",
        ("the list's lock says so too", f"(() => {{ const k = {LIST}.querySelector(`li[data-jid='{OTR_MIRA}'] .kind-lock`); return {KIND_LOCK_IS}(k, 'otr') && k.getAttribute('title') === 'Secret chat, verified by fingerprint'; }})()"),
    ]),
    # Telegram-style secret chats between two XMPP contacts (the user,
    # 2026-10-26: "telegram secret chats between two XMPP contacts - why
    # not?"), experimental: started only from the menu -- since 2026-11-02
    # the one "Start secret chat"'s own menu (a right click, a long press),
    # where Pavel's devices announcing OTR too make OTR the tap's -- with one
    # device picked, the key compared by its picture before it counts as
    # verified.
    ('tgstyle start', 1100, 720, [
        # Expert settings' "Allow foreign E2EE in XMPP", off by default.
        "anotherim.store.settings.set('secret_foreign_mtproto', '1')",
        OPEN_PAVEL,
        "",
        f"{CHAT}.querySelector('header .tool[title=\"Conversation details\"]').click()",
        "",
        ("Pavel's chat menu has one Start secret chat", f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).filter((x) => /secret chat/i.test(x)).join() === 'Start secret chat'"),
        f"{SECRET_START_ITEM}.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true }}))",
        "",
        ("a right click lists every kind under its title: OTR the tap's, the Telegram-style one open and experimental, the Telegram one only for Telegram contacts", f"{KINDS_ARE}([['OTR secret chat', 1, 1, ''], ['Telegram-style secret chat', 1, 0, 'Experimental'], ['Telegram secret chat', 0, 0, 'Only with Telegram contacts']])"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')][1].click()",
        "",
        ("two devices: OTR's picker in its Telegram-style form asks which, with the badge, the app and the presence", f"(() => {{ const r = {OTR_START}; return r.querySelector('aim-sheet').getAttribute('heading') === 'Start secret chat' && !!r.querySelector('.caption .exp-badge') && [...r.querySelectorAll('button.device strong')].map((s) => s.textContent).join() === 'phone,laptop' && [...r.querySelectorAll('button.device small')].map((s) => s.textContent).join() === 'Another IM · Online,Another IM · Away'; }})()"),
        ('the picker fits', f"(() => {{ const b = {OTR_START}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"[...{OTR_START}.querySelectorAll('button.device')][1].click()",
        "",
        ('the new chat opens on the laptop, waiting for that device', f"/^pavel@another\\.im\\/mtproto-\\d+$/.test(anotherim.store.state.openChat) && {CHAT}.querySelector('aim-e2e-gate').shadowRoot.querySelector('.why').textContent.includes('Waiting for Pavel to accept on laptop')"),
        "anotherim.backend.notify('mock', 'mtprotoPeerAccepts', { chat: anotherim.store.state.openChat })",
        "",
        ('ready: the header says Telegram-style with the badge, the bar names the laptop and says Not verified in yellow', f"(() => {{ const b = {E2E}; return {CHAT}.querySelector('header .secret-line--direct').textContent.includes('Telegram-style secret chat') && !!{CHAT}.querySelector('header .secret-line--direct .exp-badge') && b.querySelector('.label').textContent === 'Telegram-style secret chat' && b.querySelector('.device').textContent === 'on laptop' && b.querySelector('.verify .short').textContent === 'Not verified' && {OTR_LOCK_IS}(b.querySelector('.verify .secret-lock'), 'unverified'); }})()"),
        ('text only: no paperclip or stickers', f"(() => {{ const c = {CHAT}.querySelector('aim-composer').shadowRoot; return !c.querySelector('.attach') && !c.querySelector('.stickers'); }})()"),
        ("a row of its own with the badge and Telegram's one lock, its words not verified", f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='${{anotherim.store.state.openChat}}']`); const k = l.querySelector('.kind-lock'); return !!l.querySelector('.exp-badge') && {KIND_LOCK_IS}(k, 'telegram') && l.querySelectorAll('.kind-lock, .secret-lock').length === 1 && k.getAttribute('title') === 'Telegram-style secret chat, key not verified'; }})()"),
    ]),
    ('tgstyle verify', 1100, 720, [
        TG_OPEN_MIRA,
        "",
        "",
        f"{E2E}.querySelector('.verify').click()",
        "",
        ('the key sheet: not verified yet, the badge, the picture and the words name the desk', f"(() => {{ const k = {KEY}; return k.querySelector('.trust').dataset.verified === 'false' && !!k.querySelector('.trust .exp-badge') && k.querySelector('svg.identicon').querySelectorAll('rect').length === 144 && k.querySelector('.words').textContent.includes(\"match on Mira's desk\") && !!k.querySelector('.mark'); }})()"),
        ('the sheet fits', f"(() => {{ const b = {KEY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"{KEY}.querySelector('.mark').click()",
        "",
        ('marked: the lock green in the sheet, the bar and the row', f"{OTR_LOCK_IS}({KEY}.querySelector('.trust .secret-lock'), 'manual') && {OTR_LOCK_IS}({E2E}.querySelector('.verify .secret-lock'), 'manual') && {E2E}.querySelector('.verify .short').textContent === 'Verified' && {TG_ROW}.querySelector('.kind-lock').getAttribute('title') === 'Telegram-style secret chat, key verified' && !!{KEY}.querySelector('.unverify')"),
    ]),
    ('tgstyle offer', 1100, 720, [
        "anotherim.backend.notify('mock', 'mtprotoDirectOffer', {})",
        "",
        f"anotherim.store.openChat('{TG_DIRECT_OFFER}')",
        "",
        ("Pavel's laptop asks: the gate names it, Decline and Accept in the composer's place", f"(() => {{ const g = {CHAT}.querySelector('aim-e2e-gate').shadowRoot; return g.querySelector('.why').textContent.includes('Telegram-style secret chat from laptop') && !{CHAT}.querySelector('aim-composer') && !!g.querySelector('.accept') && !!g.querySelector('.decline'); }})()"),
        ('the row says so, with the badge', f"(() => {{ const l = {LIST}.querySelector(`li[data-jid='{TG_DIRECT_OFFER}']`); return l.dataset.secret === 'offered' && !!l.querySelector('.exp-badge'); }})()"),
        f"{CHAT}.querySelector('aim-e2e-gate').shadowRoot.querySelector('.accept').click()",
        "",
        ('accepted: ready, not verified, the composer back', f"{E2E}.querySelector('.bar').dataset.state === 'ready' && {E2E}.querySelector('.verify').dataset.verified === 'false' && !!{CHAT}.querySelector('aim-composer')"),
    ]),
    ('tgstyle phone', 380, 720, [
        TG_OPEN_MIRA,
        "",
        "",
        ('the header and the bar fit a phone, the verification on screen', f"(() => {{ const h = {CHAT}.querySelector('header'); const b = {E2E}.querySelector('.bar'); return h.scrollWidth <= h.clientWidth + 1 && b.querySelector('.verify').getBoundingClientRect().right <= innerWidth && b.querySelector('.key').getBoundingClientRect().right <= innerWidth; }})()"),
    ]),
    ('tgstyle key phone', 380, 720, [
        TG_OPEN_MIRA,
        "",
        "",
        f"{E2E}.querySelector('.verify').click()",
        "",
        ('the key sheet and Mark as verified fit a phone', f"(() => {{ const b = {KEY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && {KEY}.querySelector('.mark').getBoundingClientRect().right <= innerWidth && {KEY}.querySelector('svg.identicon').getBoundingClientRect().right <= innerWidth; }})()"),
    ]),
    ('otr start', 1100, 720, [
        OPEN_PAVEL,
        "",
        f"{CHAT}.querySelector('header .tool[title=\"Conversation details\"]').click()",
        "",
        ("Pavel's chat menu offers Start secret chat", f"!!{SECRET_START_ITEM}"),
        # A tap: Pavel's devices announce OTR (https://ns.another.im/otr/0), so OTR.
        f"{SECRET_START_ITEM}.click()",
        "",
        ('online on two devices: the picker asks which, phone and laptop', f"[...{OTR_START}.querySelectorAll('button.device strong')].map((s) => s.textContent).join() === 'phone,laptop'"),
        ('the picker fits', f"(() => {{ const b = {OTR_START}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        f"[...{OTR_START}.querySelectorAll('button.device')][1].click()",
        "",
        ('the new chat opens on the laptop, the composer giving way while it is set up', f"anotherim.store.state.openChat === 'pavel@another.im/laptop' && (!{CHAT}.querySelector('aim-composer') || {CHAT}.querySelector('header .secret-line').textContent.includes('Encrypted'))"),
        "",
        "",
        ('encrypted: not verified, the composer back, a row of its own', f"{CHAT}.querySelector('header .secret-line').textContent.includes('Encrypted, not verified') && !!{CHAT}.querySelector('aim-composer') && !!{LIST}.querySelector(`li[data-jid='pavel@another.im/laptop'] .kind-lock--otr`)"),
    ]),
    ('otr request', 1100, 720, [
        "anotherim.backend.notify('mock', 'otrRequest', {})",
        "",
        f"anotherim.store.openChat('{OTR_PAVEL_PHONE}')",
        ('the composer gives way to Decline and Accept, the bar says who asks', f"(() => {{ const g = {OTR_GATE}; return !{CHAT}.querySelector('aim-composer') && !!g.querySelector('.accept') && !!g.querySelector('.decline') && {OTR_BAR}.querySelector('.state-line').textContent.includes('asks for a secret chat'); }})()"),
        f"{OTR_GATE}.querySelector('.accept').click()",
        "",
        "",
        ('accepted: encrypted, not verified, the composer back', f"{CHAT}.querySelector('header .secret-line').textContent.includes('Encrypted, not verified') && !!{CHAT}.querySelector('aim-composer')"),
    ]),
    ('otr key changed', 1100, 720, [
        OPEN_OTR,
        "anotherim.backend.notify('mock', 'otrKeyChange', {})",
        "",
        ("Mira's key changed: the bar says so, the composer gives way to Review key", f"{OTR_BAR}.querySelector('.key-changed').textContent.includes('Mira’s key changed') && !{CHAT}.querySelector('aim-composer') && !!{OTR_GATE}.querySelector('.review')"),
        f"{OTR_GATE}.querySelector('.review').click()",
        "",
        ('the sheet opens on the fingerprints with the change, Mark as verified and Keep unverified', f"{OTR_VERIFY}.querySelector('.way-manual').getAttribute('aria-checked') === 'true' && {OTR_VERIFY}.querySelector('.changed').textContent.includes(\"Mira's key changed\") && !!{OTR_VERIFY}.querySelector('.mark') && {OTR_VERIFY}.querySelector('.unverify').textContent.trim() === 'Keep unverified'"),
        f"{OTR_VERIFY}.querySelector('.unverify').click()",
        "",
        ('kept unverified: the chat writes again, the lock still saying so', f"!{OTR_VERIFY}.querySelector('.changed') && {OTR_HEADER_LOCK}.getAttribute('title') === 'Secret chat, not verified' && !!{CHAT}.querySelector('aim-composer')"),
    ]),
    ('otr smp asked', 1100, 720, [
        OPEN_OTR,
        "anotherim.backend.notify('mock', 'otrSmpAsk', { question: 'Name of our duck?' })",
        "",
        ("the bar shows Mira's question with Answer", f"{OTR_BAR}.querySelector('.smp-asked .question').textContent === 'Name of our duck?' && !!{OTR_BAR}.querySelector('.smp-asked .answer')"),
        f"{OTR_BAR}.querySelector('.smp-asked .answer').click()",
        "",
        ('the sheet shows her question and takes the answer', f"{OTR_VERIFY}.querySelector('.question').textContent === 'Name of our duck?' && !!{OTR_VERIFY}.querySelector('#smp-secret') && !{OTR_VERIFY}.querySelector('#smp-question')"),
        f"{OTR_TYPE}({OTR_VERIFY}, '#smp-secret', 'duck')",
        f"{OTR_VERIFY}.querySelector('.go').click()",
        "",
        "",
        ('answered alike: verified by question', f"{OTR_HEADER_LOCK}.getAttribute('title') === 'Secret chat, verified by question (SMP)'"),
    ]),
    ('otr chat phone', 380, 720, [
        OPEN_OTR,
        ('the header, its lock and its tools fit a phone', f"(() => {{ const h = {CHAT}.querySelector('header'); return {OTR_HEADER_LOCK}.getBoundingClientRect().right <= innerWidth && h.querySelector('.tool.secret-verify').getBoundingClientRect().right <= innerWidth && h.scrollWidth <= h.clientWidth + 1; }})()"),
        ('the bar fits, Verify… on screen', f"(() => {{ const b = {OTR_BAR}.querySelector('.bar'); return b.querySelector('.verify').getBoundingClientRect().right <= innerWidth && b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    ('otr verify phone', 380, 720, [
        OPEN_OTR,
        f"{CHAT}.querySelector('header .tool.secret-verify').click()",
        "",
        ('the question form fits a phone', f"(() => {{ const b = {OTR_VERIFY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && {OTR_VERIFY}.querySelector('#smp-secret').getBoundingClientRect().right <= innerWidth; }})()"),
        f"{OTR_VERIFY}.querySelector('.way-manual').click()",
        "",
        ('the fingerprints wrap inside a phone', f"(() => {{ const b = {OTR_VERIFY}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && [...{OTR_VERIFY}.querySelectorAll('.groups span')].every((s) => s.getBoundingClientRect().right <= innerWidth); }})()"),
    ]),
    ('otr start phone', 380, 720, [
        "anotherim.store.ui.open('secret-start', { acc: 'ann@another.im', jid: 'pavel@another.im', devices: ['pavel@another.im/phone', 'pavel@another.im/laptop'] })",
        "",
        ('the device picker fits a phone', f"(() => {{ const b = {OTR_START}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && [...{OTR_START}.querySelectorAll('button.device')].every((d) => d.getBoundingClientRect().right <= innerWidth); }})()"),
    ]),
    # A contact who announces no kind (the user, 2026-11-02: "legacy XMPP
    # contact (which still has 'start secret chat' button but its
    # inactive)"): Reed's page has the entry greyed, a click does nothing,
    # and a right click says why for each kind.
    ('secret start legacy', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'reed@example.net' })",
        "",
        f"{CI}.querySelector('.tile.more').click()",
        "",
        ('the entry is there, inactive, with why under it', f"(() => {{ const b = {SECRET_START_ITEM}; return !!b && b.getAttribute('aria-disabled') === 'true' && b.querySelector('.line2').textContent === 'Not available'; }})()"),
        f"{SECRET_START_ITEM}.click()",
        "",
        ('a click starts nothing and leaves the menu', f"!!{SECRET_START_ITEM} && !{OVERLAYS}.querySelector('aim-secret-start')"),
        f"{SECRET_START_ITEM}.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true }}))",
        "",
        ('every kind greyed with its reason (the Telegram-style one left out while Expert settings do not allow it)', f"{KINDS_ARE}([['OTR secret chat', 0, 0, 'No device of theirs announces it'], ['Telegram secret chat', 0, 0, 'Only with Telegram contacts']])"),
    ]),
    # The browser build has no mtproto module: the two MTProto kinds say so.
    ('secret start browser', 1100, 720, [
        OPEN_PAVEL,
        "",
        f"{CHAT}.querySelector('header .tool[title=\"Conversation details\"]').click()",
        "",
        f"{SECRET_START_ITEM}.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true }}))",
        "",
        ('OTR open and the tap\'s, the MTProto kinds not in the browser', f"{KINDS_ARE}([['OTR secret chat', 1, 1, ''], ['Telegram secret chat', 0, 0, 'Not available in the browser']])"),
    ], '&browser'),
    # The one "Start secret chat" on a phone: a finger held on it opens its
    # own menu of kinds (the user, 2026-11-02: "right click/long tap to it
    # allows to open any supported type"), and the lift picks nothing.
    ('secret start phone', 380, 720, [
        OPEN_PAVEL,
        "",
        f"{CHAT}.querySelector('header .tool[title=\"Conversation details\"]').click()",
        "",
        ("Pavel's chat menu has one Start secret chat", f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).filter((x) => /secret chat/i.test(x)).join() === 'Start secret chat'"),
        f"(() => {{ const b = {SECRET_START_ITEM}; window.__smokeHeld = b; const r = b.getBoundingClientRect(); b.dispatchEvent(new PointerEvent('pointerdown', {{ pointerType: 'touch', pointerId: 5, isPrimary: true, clientX: r.left + 20, clientY: r.top + 10, bubbles: true, composed: true, cancelable: true }})); }})()",
        "",
        ("held: the kinds' menu in its place, titled, OTR the tap's, on screen", f"(() => {{ const m = {OVERLAYS}.querySelector('.menu'); const b = [...m.querySelectorAll('button.item')]; const r = m.getBoundingClientRect(); return m.querySelector('.menu-title').textContent.trim() === 'Start secret chat' && b.length === 2 && b[0].getAttribute('aria-checked') === 'true' && r.left >= 0 && r.right <= innerWidth; }})()"),
        "(() => { const b = window.__smokeHeld; b.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch', pointerId: 5, isPrimary: true, bubbles: true, composed: true, cancelable: true })); const e = new Event('touchend', { bubbles: true, composed: true, cancelable: true }); b.dispatchEvent(e); window.__smokeLift = e.defaultPrevented; })()",
        "",
        ('the lift is swallowed', "window.__smokeLift === true"),
        ('the menu stays', f"!!{OVERLAYS}.querySelector('.menu .menu-title')"),
        ('nothing started', f"!{OVERLAYS}.querySelector('aim-secret-start')"),
        f"[...{OVERLAYS}.querySelectorAll('.menu button.item')][0].click()",
        "",
        ('OTR picked: its picker asks which of the two devices', f"[...{OTR_START}.querySelectorAll('button.device strong')].map((s) => s.textContent).join() === 'phone,laptop'"),
    ]),
    ('pwa', 1100, 720, [
        ('the page names its manifest', "!!document.querySelector('link[rel=manifest]')"),
        ('the manifest parses and has a 512px icon', "(() => { const x = new XMLHttpRequest(); x.open('GET', 'manifest.webmanifest', false); x.send(); const m = JSON.parse(x.responseText); return m.display === 'standalone' && m.icons.some((i) => i.sizes === '512x512'); })()"),
        ('the service worker script is served at the root', "(() => { const x = new XMLHttpRequest(); x.open('GET', 'sw.js', false); x.send(); return x.status === 200 && /showNotification/.test(x.responseText); })()"),
    ]),
    ('incoming call', 1100, 720, [
        "anotherim.backend.notify('mock', 'incomingCall', { from: 'pavel@another.im', video: 1 })",
        ('the call opens by itself as a sheet, in the shared chrome', f"!!{CALLSHEET} && {CALLSHEET}.shadowRoot.querySelector('.card[role=dialog]') !== null"),
        ('headed after the peer by name, with Minimize where Close would be', f"{CALLSHEET}.getAttribute('heading') === 'Call — Pavel' && {CALLSHEET}.shadowRoot.querySelector('header button.x').title === 'Minimize'"),
        ('it names a video call on the status line under the name', f"{CALLVIEW}.querySelector('.band .status').textContent === 'Incoming video call' && !{CALLVIEW}.querySelector('.lead')"),
        ('and has the focus, so Esc minimizes', f"{CALLSHEET}.shadowRoot.activeElement === {CALLSHEET}.shadowRoot.querySelector('.card')"),
        ('Decline and Answer are round and sized, Decline on the left', f"[...{CALLVIEW}.querySelectorAll('.disc')].every((d) => d.getBoundingClientRect().width === 56) && [...{CALLVIEW}.querySelectorAll('.cbtn')].map((b) => b.dataset.action).join() === 'reject,accept'"),
        ('no strip while the sheet shows the call', f"{DOCKROOT}.querySelectorAll('.strip').length === 0 && getComputedStyle({DOCK}).display === 'none'"),
    ]),
    ('call view', 1100, 720, [
        "anotherim.store.startCall('pavel@another.im')",
        ('the call opens as a sheet by itself', f"!!{OVERLAYS}.querySelector('[data-kind=call] aim-call-view')"),
        ('Mute and Hang up along the bottom, labelled, the gear in the corner', f"[...{CALLVIEW}.querySelectorAll('.cbtn')].map((b) => b.dataset.action).join() === 'mute,hangup' && [...{CALLVIEW}.querySelectorAll('.cbtn .label')].map((l) => l.textContent).join() === 'Mute,Hang up' && !!{CALLVIEW}.querySelector('.corner[data-action=settings]')"),
        ('ringing out, the status line says Calling or Ringing', f"['Calling…', 'Ringing…'].includes({CALLVIEW}.querySelector('.band .status').textContent)"),
        ('and the European ringback loops (state/call-sounds.ts)', "anotherim.store.feature('call-sounds', () => null)?.playing === 'ringback'"),
        f"{CALLVIEW}.querySelector('[data-action=settings]').click()",
        ('the gear opens the device rows', f"{CALLVIEW}.querySelectorAll('.panel--settings aim-audio-level-row').length >= 2"),
        ('each picker offers the system default first', f"[...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => !r.shadowRoot.querySelector('select') || r.shadowRoot.querySelector('option').textContent.trim() === 'System default')"),
        ('no row spills out of the sheet', f"[...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => r.getBoundingClientRect().right <= {OVERLAYS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().right + 0.5)"),
    ]),
    ('call view phone', 380, 720, [
        "anotherim.store.startCall('pavel@another.im')",
        ('the sheet takes the window', f"{OVERLAYS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
        f"{CALLVIEW}.querySelector('[data-action=settings]').click()",
        ('and every picker still fits', f"[...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => {{ const s = r.shadowRoot.querySelector('select'); return !s || s.getBoundingClientRect().right <= innerWidth; }})"),
    ]),
    # One call screen in every phase (r14, the user on 0.8.13: "it's three
    # different styles"): the name, one status line under it, the avatar in
    # the middle and the round buttons along the bottom, at a phone's width.
    # The Android app's IncomingCallActivity draws the incoming one natively
    # in the same places.
    *[(f'call phase {name}', 380, 720, [
        *steps,
        (f'the name, then the one status line: {status}', f"{CALLVIEW}.querySelector('.band .peer').textContent === 'Pavel' && {CALLVIEW}.querySelectorAll('.band .statusline').length === 1 && {CALLVIEW}.querySelector('.band .statusline').textContent.replace(/\\s+/g, ' ').trim().match(/^({status})/) && !{CALLVIEW}.querySelector('.lead')"),
        (f'the buttons: {buttons}', f"[...{CALLVIEW}.querySelectorAll('.controls .cbtn')].map((b) => b.dataset.action).join() === '{buttons}'"),
        ('the avatar in the middle, under the band and over the row', f"(() => {{ const a = {CALLVIEW}.querySelector('.center .ring').getBoundingClientRect(); const b = {CALLVIEW}.querySelector('.band').getBoundingClientRect(); const c = {CALLVIEW}.querySelector('.controls').getBoundingClientRect(); return Math.abs((a.left + a.right) / 2 - innerWidth / 2) < 2 && a.top >= b.bottom - 1 && a.bottom <= c.top + 1; }})()"),
    ]) for name, steps, status, buttons in (
        ('incoming', [RING], 'Incoming call', 'reject,accept'),
        ('calling', ["anotherim.store.startCall('pavel@another.im')"], 'Calling…|Ringing…', 'mute,hangup'),
        ('active', [RING, ANSWER, CONNECT], '0:\\d\\d', 'mute,hangup'),
        ('ended', [RING, ANSWER, CONNECT, f"{CALLVIEW}.querySelector('[data-action=hangup]').click()"], 'Call ended', 'again,dismiss'),
    )],
    # The call's security code, tapped open (call-view.ts #keysPanel): our
    # seven emoji with their names on an XMPP call, and on a call to a
    # Telegram user the gateway's four, no names, in words for their
    # Telegram app (libtacky 1.1.15, "A gateway's SAS").
    ('call security panel', 1100, 720, [
        RING,
        ANSWER,
        CONNECT,
        ('the band shows the seven emoji', f"{CALLVIEW}.querySelector('.keys')?.textContent.trim() === '🐓🌽🦁🚀🎁🤖🐢'"),
        f"{CALLVIEW}.querySelector('.keys').click()",
        ('seven emoji, each with its name', f"{CALLVIEW}.querySelectorAll('.panel--keys .sas span').length === 7 && [...{CALLVIEW}.querySelectorAll('.panel--keys .sas small')].map((x) => x.textContent).join() === 'Rooster,Corn,Lion,Rocket,Gift,Robot,Turtle'"),
        ('the seven-emoji words', f"{CALLVIEW}.querySelector('.panel--keys').textContent.includes('the same seven emoji')"),
    ]),
    ('call security panel gateway', 1100, 720, [
        RING_GATEWAY,
        ANSWER,
        f"anotherim.backend.notify('mock', 'callActive', {{ sid: {SID}, gateway: 1 }})",
        ('the band shows Telegram\'s four', f"{CALLVIEW}.querySelector('.keys')?.textContent.trim() === '🎅🍓🚲🦉'"),
        f"{CALLVIEW}.querySelector('.keys').click()",
        ('four emoji and no empty name slots', f"{CALLVIEW}.querySelectorAll('.panel--keys .sas span').length === 4 && {CALLVIEW}.querySelectorAll('.panel--keys .sas small').length === 0"),
        ('words for the other person\'s Telegram app, no "seven"', f"(() => {{ const t = {CALLVIEW}.querySelector('.panel--keys').textContent.replace(/\\s+/g, ' '); return t.includes(\"Compare these 4 emoji with the other person's Telegram app.\") && !t.includes('seven'); }})()"),
    ]),
    ('call security panel gateway phone', 380, 720, [
        RING_GATEWAY,
        ANSWER,
        f"anotherim.backend.notify('mock', 'callActive', {{ sid: {SID}, gateway: 1 }})",
        f"{CALLVIEW}.querySelector('.keys').click()",
        ('the panel fits a phone', f"(() => {{ const p = {CALLVIEW}.querySelector('.panel--keys'); return !!p && p.getBoundingClientRect().right <= innerWidth + 0.5 && p.scrollWidth <= p.clientWidth + 1; }})()"),
    ]),
    ('voice note', 1100, 720, [
        OPEN_PAVEL,
        ('a voice note draws as a player', f"{ROWS}.some((r) => r.shadowRoot.querySelector('aim-voice-note'))"),
        ('with its length, and a round play button', f"(() => {{ const v = {ROWS}.map((r) => r.shadowRoot.querySelector('aim-voice-note')).find(Boolean).shadowRoot; const b = v.querySelector('.play').getBoundingClientRect(); return v.querySelector('.time').textContent.trim() === '0:07' && b.width === 36 && b.height === 36; }})()"),
    ]),
    ('phone', 380, 720, [
        f"{LIST}.querySelectorAll('li button')[0].click()",
        ('one pane: the list gives way to the chat', f"getComputedStyle({SHELL}.querySelector('aim-chat-list')).display === 'none'"),
    ]),
    # Contact info about ourselves is what Account details was (the user,
    # 2026-10-12: "My omemo keys and Account details are the same").
    ('contact info self', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        ('the address is shown', f"{CI}.querySelector('.fact.address .jid').textContent.trim() === 'ann@another.im'"),
        ('the picture chip hangs over the avatar', f"(() => {{ const a = {CI}.querySelector('.tap').getBoundingClientRect(); const c = {CI}.querySelector('.chip-bar').getBoundingClientRect(); return c.top < a.bottom && c.bottom > a.bottom; }})()"),
        ('Open chat, Encryption and More; no Call', f"[...{CI}.querySelectorAll('.tiles .tile')].map((x) => x.classList[1]).join() === 'message,encryption,more'"),
        ('our name in the head is not a rename button', f"!{CI}.querySelector('.head .rename')"),
        ('our name with its pencil', f"!!{CI}.querySelector('.fact.own-name .pencil')"),
        ('under it Phone number, Personal code and the directory switch, off', f"!!{CI}.querySelector('.listing-phone input') && !!{CI}.querySelector('.listing-code input') && {CI}.querySelector('button.switch.listed').getAttribute('aria-checked') === 'false'"),
        ('no status switches, no Remove contact, no Block, no account settings', f"!{CI}.querySelector('.card.sharing, .card.last, aim-account-fields')"),
    ]),
    # Profile cards (vCards, XEP-0292 + XEP-0054; state/vcard-profiles.ts):
    # every field a contact published, and our own in My profile's editor.
    ('profile card', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('his card: pronouns, About, the place, the organisation and the job', f"{CI}.querySelector('.vcard-pronouns .value').textContent === 'he/him' && {CI}.querySelector('.vcard-place .value').textContent === 'Tartu, Estonia' && {CI}.querySelector('.vcard-org .value').textContent === 'another.im · Apps' && {CI}.querySelector('.vcard-title .value').textContent === 'Developer' && !!{CI}.querySelector('.vcard-desc .about')"),
        ('a phone is a tel: link with a copy tool, an email and a website links', f"{CI}.querySelector('.vcard-tel a.tel').getAttribute('href') === 'tel:+37255550101' && !!{CI}.querySelector('.vcard-tel .copy-tel svg') && {CI}.querySelector('.vcard-email a').getAttribute('href') === 'mailto:pavel@example.org' && {CI}.querySelector('.vcard-url a').getAttribute('href') === 'https://pavel.example.org'"),
        ('his birthday in words and the time it is where he is, as Mattermost writes it: "Local time (EEST)" over "10:51 PM (2 hr ahead)"', f"/1990/.test({CI}.querySelector('.vcard-bday .value').textContent) && /^Local time \\([A-Z][A-Z0-9:+\\u2212]+\\)$/.test({CI}.querySelector('.vcard-tz .caption').textContent) && /^\\d{{1,2}}[:.]\\d{{2}}(\\s?[AP]M)?( \\([\\d.]+ hr (ahead|behind)\\))?$/.test({CI}.querySelector('.vcard-tz .value').textContent.trim())"),
        ('a plain row: no icon, no tooltip', f"!{CI}.querySelector('.vcard-tz svg, .vcard-tz [title]')"),
        f"{CI}.querySelector('.vcard-tz').scrollIntoView()",
        "",
    ]),
    ('profile card phone', 360, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        f"{CI}.querySelector('.vcard-desc').scrollIntoView()",
        "",
        ('every fact fits a phone', f"[...{CI}.querySelectorAll('.fact.vcard')].every((f) => f.getBoundingClientRect().right <= innerWidth + 0.5)"),
        ('the sheet does not scroll sideways', f"(() => {{ const b = {CI}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, 'day'),
    ('telegram profile card', 360, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: '100200300@telegram.another.im' })",
        ('a gateway contact: the @username, the bio, the phone, a birthday with no year', f"{CI}.querySelector('.vcard-username .value').textContent === '@marikask' && {CI}.querySelector('.vcard-desc .value').textContent.trim() === 'Photographer in Tallinn.' && !!{CI}.querySelector('.vcard-tel a.tel') && !/\\d{{4}}/.test({CI}.querySelector('.vcard-bday .value').textContent)"),
        f"{CI}.querySelector('.vcard-username').scrollIntoView()",
        "",
    ]),
    # A contact's local time at night (r14, the user 2026-11-18; quiet and
    # off by default since 2026-11-19): his card says a TZ where it is 02:xx
    # now. With Appearance's "Show contact's time in chat" off (the default)
    # his chat says nothing; on, one plain line above the composer, worded
    # as Mattermost's "The time for Pavel is 2:.." -- no icon, no close.
    # Contact info's Local time row stays one plain row, night or day.
    ('local time hint', 1100, 720, [
        OPEN_PAVEL,
        f"anotherim.backend.notify('mock', 'vcardChanged', {{ jid: 'pavel@another.im', tz: {NIGHT_TZ} }})",
        "",
        ('off by default: nothing in the chat at night there', f"!{CHAT}.querySelector('aim-local-time-hint').shadowRoot.querySelector('.hint')"),
        "anotherim.store.settings.set('contact_time_in_chat', '1')",
        "",
        ('on: "The time for Pavel is 2:.." above the composer, no icon, no button', f"(() => {{ const h = {CHAT}.querySelector('aim-local-time-hint').shadowRoot.querySelector('.hint'); const c = {CHAT}.querySelector('aim-local-time-hint').getBoundingClientRect(); const m = {CHAT}.querySelector('aim-composer')?.getBoundingClientRect(); return !!h && !h.querySelector('svg, button') && /^The time for Pavel is 0?2[:.]\\d\\d/.test(h.textContent) && (!m || c.bottom <= m.top + 1); }})()"),
        ('one line, nothing cut', f"(() => {{ const t = {CHAT}.querySelector('aim-local-time-hint').shadowRoot.querySelector('.hint'); return t.scrollWidth <= t.clientWidth + 0.5 && t.getBoundingClientRect().height < 24; }})()"),
    ]),
    ('local time hint phone', 380, 720, [
        OPEN_PAVEL,
        "anotherim.store.settings.set('contact_time_in_chat', '1')",
        f"anotherim.backend.notify('mock', 'vcardChanged', {{ jid: 'pavel@another.im', tz: {NIGHT_TZ} }})",
        "",
        ('one line on a phone too, nothing cut', f"(() => {{ const t = {CHAT}.querySelector('aim-local-time-hint').shadowRoot.querySelector('.hint'); return !!t && t.scrollWidth <= t.clientWidth + 0.5 && t.getBoundingClientRect().right <= innerWidth; }})()"),
    ], '', None, 'day'),
    ('local time contact info', 1100, 720, [
        f"anotherim.backend.notify('mock', 'vcardChanged', {{ jid: 'pavel@another.im', tz: {NIGHT_TZ} }})",
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        ('at night there too a plain row: "Local time (..)" and his time, no moon', f"/^Local time \\(.+\\)$/.test({CI}.querySelector('.vcard-tz .caption').textContent) && /^0?2[:.]\\d\\d/.test({CI}.querySelector('.vcard-tz .value').textContent.trim()) && !{CI}.querySelector('.vcard-tz svg')"),
        f"{CI}.querySelector('.vcard-tz').scrollIntoView()",
        "",
    ]),
    ('local time contact info phone', 360, 720, [
        f"anotherim.backend.notify('mock', 'vcardChanged', {{ jid: 'pavel@another.im', tz: {NIGHT_TZ} }})",
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        "",
        f"{CI}.querySelector('.vcard-tz').scrollIntoView()",
        "",
        ('the row fits a phone', f"(() => {{ const f = {CI}.querySelector('.vcard-tz'); return !!f && f.getBoundingClientRect().right <= innerWidth + 0.5; }})()"),
    ], '', None, 'day'),
    ('my profile editor', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        ('My profile has a Profile card with Edit profile', f"!!{CI}.querySelector('.card.profile .edit-profile') && !!{CI}.querySelector('.card.profile .profile-empty')"),
        f"{CI}.querySelector('.card.profile .edit-profile').click()",
        "",
        ('the editor opens with the fields and a line saying who sees them, no choice of its own', f"!!{sheet('aim-profile-editor')}.querySelector('#pf-fn') && !{sheet('aim-profile-editor')}.querySelector('[data-group=profile-access]') && {sheet('aim-profile-editor')}.querySelector('.access-note').textContent.includes('Only your contacts')"),
        f"(() => {{ const r = {sheet('aim-profile-editor')}; const put = (sel, v) => {{ const i = r.querySelector(sel); i.value = v; i.dispatchEvent(new Event('input')); }}; put('#pf-fn', 'Ann Kask'); put('#pf-pronouns', 'she/her'); put('#pf-note', 'Weekend hikes, book club on Thursdays.'); put('#pf-email-0', 'ann@example.org'); put('#pf-tel-0', '+372 5555 0303'); put('#pf-org', 'another.im'); put('#pf-title', 'Designer'); put('#pf-locality', 'Tallinn'); put('#pf-country', 'Estonia'); put('#pf-tz', 'Europe/Tallinn'); }})()",
        "",
        f"{sheet('aim-profile-editor')}.querySelector('.pf-access').scrollIntoView()",
        "",
        ('the sheet does not scroll sideways', f"(() => {{ const b = {sheet('aim-profile-editor')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    ('my profile saved', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        f"{CI}.querySelector('.card.profile .edit-profile').click()",
        "",
        f"(() => {{ const r = {sheet('aim-profile-editor')}; const put = (sel, v) => {{ const i = r.querySelector(sel); i.value = v; i.dispatchEvent(new Event('input')); }}; put('#pf-fn', 'Ann Kask'); put('#pf-pronouns', 'she/her'); put('#pf-email-0', 'ann@example.org'); put('#pf-locality', 'Tallinn'); put('#pf-country', 'Estonia'); put('#pf-tz', '+02:00'); }})()",
        "",
        f"{sheet('aim-profile-editor')}.querySelector('button.save').click()",
        "",
        ('saved, the editor closed', f"!{OVERLAYS}.querySelector('aim-profile-editor')"),
        ('My profile shows the card and who can see it', f"{CI}.querySelector('.card.profile .vcard-place .value').textContent === 'Tallinn, Estonia' && {CI}.querySelector('.card.profile .vcard-pronouns .value').textContent === 'she/her' && {CI}.querySelector('.profile-access').textContent.trim() === 'Only your contacts see your picture, nickname and profile.'"),
        f"{CI}.querySelector('.card.profile').scrollIntoView()",
        "",
    ]),
    # Who sees my profile (libtacky 1.2.1's vcard visibility): one choice
    # of three on My profile, sent at once; the editor only says it.
    ('my profile visibility', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        "",
        ('three choices, Contacts only picked, and what it means', f"[...{CI}.querySelectorAll('[data-group=profile-visibility] [data-value]')].map((b) => b.dataset.value).join() === 'contacts,basic,public' && {CI}.querySelector('[data-group=profile-visibility] [aria-checked=true]').dataset.value === 'contacts' && {CI}.querySelector('.profile-access').textContent.includes('Only your contacts')"),
        f"{CI}.querySelector('[data-group=profile-visibility] [data-value=basic]').click()",
        "",
        ('Picture and nickname public is picked and said', f"{CI}.querySelector('[data-group=profile-visibility] [aria-checked=true]').dataset.value === 'basic' && {CI}.querySelector('.profile-access').textContent.includes('sees your picture and nickname') && !{CI}.querySelector('.visibility-error')"),
        f"{CI}.querySelector('.profile-visibility').scrollIntoView()",
        "",
    ]),
    ('my profile visibility phone', 360, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        "",
        f"{CI}.querySelector('.profile-visibility').scrollIntoView()",
        "",
        ('the three choices fit a phone', f"(() => {{ const bs = [...{CI}.querySelectorAll('[data-group=profile-visibility] button')]; return bs.length === 3 && bs.every((b) => b.getBoundingClientRect().right <= innerWidth + 0.5 && b.getBoundingClientRect().width > 0); }})()"),
        ('the sheet does not scroll sideways', f"(() => {{ const b = {CI}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, 'day'),
    ('my profile editor phone', 360, 720, [
        "anotherim.store.ui.open('profile-edit', { acc: 'ann@another.im' })",
        "",
        ('every field fits a phone', f"[...{sheet('aim-profile-editor')}.querySelectorAll('input, textarea')].filter((i) => i.getClientRects().length).every((i) => i.getBoundingClientRect().right <= innerWidth + 0.5)"),
        ('the sheet does not scroll sideways', f"(() => {{ const b = {sheet('aim-profile-editor')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('Save and Cancel on screen', f"(() => {{ const s = {sheet('aim-profile-editor')}.querySelector('button.save').getBoundingClientRect(); return s.right <= innerWidth && s.bottom <= innerHeight && s.width > 0; }})()"),
    ], '', None, 'day'),
    # One page per category since 2026-10-05 (Telegram's settings list): a
    # screen opens the page it looks at, and closes it before the next. On a
    # desktop window since 2026-10-12 the pages are a dialog, the categories
    # down its left side; at phone width the list (the next screen).
    ('preferences', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'appearance' })",
        ('the theme is one choice, System, Day and Night, Night picked (the user, 2026-10-27)', f"[...{PREFS}.querySelectorAll('.seg[data-group=\"theme\"] [data-value]')].map((o) => o.dataset.value).join() === 'system,day,night' && {PREFS}.querySelector('.seg[data-group=\"theme\"] [aria-checked=\"true\"]').dataset.value === 'night' && !{PREFS}.querySelector('.follow-system, .night-mode') && !{PICKER}.querySelector('.theme')"),
        ('Appearance has no heading repeating the page title, and no picture rows on the pattern', f"!{PREFS}.querySelector('.appearance > header h3') && !{PREFS}.querySelector('.wallpaper-picture, .wallpaper-forget')"),
        # How the chats look, on Appearance since 2026-11-12 (the user: "status dots and network badges (as well as show avatars) should go to appearance. as well as where dialogs open"); text formatting and stickers shown since 2026-11-22 (Appearance is how things look, Behaviour what they do).
        ('Appearance ends with a Chats card: avatars, status dots, network badges, contact time, text formatting, stickers, where dialogs open', f"(() => {{ const c = {PREFS}.querySelector('.pane .card.chat-look'); return !!c && c.querySelector('header h3')?.textContent.trim() === 'Chats' && [...c.querySelectorAll('.switch')].map((x) => x.classList[1]).join() === 'chat-avatars,status-dots,network-badges,contact-time-in-chat,message-styling,show-stickers' && !!c.querySelector('[data-group=\"dialog-mode\"]') && [...{PREFS}.querySelectorAll('.pane .card')].at(-1) === c; }})()"),
        ('nothing of what a chat does on Appearance: no Enter, offline send, threads or stickers download', f"!{PREFS}.querySelector('.pane .double-enter, .pane .send-offline, .pane .use-threads, .pane .autofetch-stickers')"),
        f"{PREFS}.querySelector('.nav-item[data-section=\"behaviour\"]').click()",
        # Behaviour, once Chats (the user, 2026-11-22): what a chat does.
        ('Behaviour is one card: stickers download, threads, send while offline, double Enter last', f"{PREFS}.querySelector('.page-title').textContent.trim() === 'Behaviour' && {PREFS}.querySelectorAll('.pane .card').length === 1 && [...{PREFS}.querySelectorAll('.pane .card.behaviour .switch')].map((x) => x.classList[1]).join() === 'autofetch-stickers,use-threads,send-offline,double-enter'"),
        f"{PREFS}.querySelector('.nav-item[data-section=\"appearance\"]').click()",
        ('ten accent swatches, Auto first, Custom… last, round 32px, one pressed', f"(() => {{ const a = {PICKER}.querySelectorAll('.accent'); const r = a[0].getBoundingClientRect(); return a.length === 10 && a[9].dataset.accent === 'custom' && a[0].dataset.accent === 'auto' && Math.round(r.width) === 32 && Math.round(r.height) === 32 && {PICKER}.querySelectorAll('.accent[aria-pressed=\"true\"]').length === 1; }})()"),
        ('no theme preview (the user, 2026-10-27)', f"!{PICKER}.querySelector('.preview-frame, .preview')"),
        ('the cards sit in one column no wider than 760px', f"[...{PREFS}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().width <= 760)"),
        f"{PREFS}.querySelector('.seg[data-group=\"theme\"] [data-value=\"system\"]').click()",
        ('System picked follows the system', "localStorage.getItem('anotherim.theme') === 'system'"),
        f"{PREFS}.querySelector('.seg[data-group=\"theme\"] [data-value=\"night\"]').click()",
        "anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences', { section: 'storage' })",
        ('Auto-download from mutual contacts is one switch, on; no host list, no other-servers row', f"{PREFS}.querySelector('.attachments .autofetch').getAttribute('aria-checked') === 'true' && !{PREFS}.querySelector('.autofetch-hosts, .autofetch-foreign, .seg[data-group=\"autofetch\"]')"),
        # Data and storage (the user, 2026-11-03): Network, then (a browser
        # keeps no cache) Encryption (2026-11-09) and Backup.
        ('Data and storage is the Network, Encryption and Backup cards', f"{PREFS}.querySelector('.page-title').textContent.trim() === 'Data and storage' && [...{PREFS}.querySelectorAll('.pane .card')].map((c) => c.getAttribute('aria-label')).join() === 'Network,Encryption,Backup' && !{PREFS}.querySelector('.keep-attachments-decrypted, .card.about, .card.diagnostics, .sent-files')"),
        ('the rows are one height', f"(() => {{ const h = [...{PREFS}.querySelectorAll('.row.toggle')].map((r) => r.getBoundingClientRect().height); return h.length > 1 && h.every((x) => x >= 52); }})()"),
        # The browser's plaintext store holds Attachments encryption off (the
        # user, 2026-11-02: "unencrypted database means attachment encryption
        # makes no sense because the decryption key for OMEMO file is in plain sqlite").
        ('Attachments encryption held off on the plaintext store', f"{PREFS}.querySelector('.database .attachments-encryption').getAttribute('aria-checked') === 'false' && {PREFS}.querySelector('.database .attachments-encryption').disabled"),
        f"{PREFS}.querySelector('.nav-item[data-section=\"privacy\"]').click()",
        # Privacy (the user, 2026-11-09): the privacy rules, then History.
        ('Privacy is the Messages and status and History cards, no encryption', f"{PREFS}.querySelector('.page-title').textContent.trim() === 'Privacy' && [...{PREFS}.querySelectorAll('.pane .card')].map((c) => c.getAttribute('aria-label')).join() === 'Messages and status,History' && !{PREFS}.querySelector('.attachments-encryption, .db-encryption') && !!{PREFS}.querySelector('.card.history .preserve-history') && !{PREFS}.querySelector('.card.privacy .preserve-history, .card.privacy .server-history, .card.privacy .retract-hint')"),
        f"{PREFS}.querySelector('.nav-item[data-section=\"expert\"]').click()",
        ('Expert settings is the Log, Experimental and Custom CSS cards, no version card; the log level select shows the stored level', f"{PREFS}.querySelector('.page-title').textContent.trim() === 'Expert settings' && [...{PREFS}.querySelectorAll('.pane .card')].map((c) => c.getAttribute('aria-label')).join() === 'Log,Experimental,Custom CSS' && {PREFS}.querySelector('.logs select[data-group=\"log-level\"]').value === 'warning'"),
        ('no log file in a browser, and no certificates card', f"{PREFS}.querySelector('.log-to-file') === null && {PREFS}.querySelector('.app-certificates') === null"),
        "anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences')",
        # Accounts is the first category again (the user, 2026-10-27, as up to 0.7.6).
        ('the dialog names seven categories down its left, each with its glyph, Accounts first and in front', f"{PREFS}.querySelectorAll('.side .nav-item.category').length === 7 && {PREFS}.querySelectorAll('.side .nav-item.category .glyph svg').length === 7 && [...{PREFS}.querySelectorAll('.side .nav-item.category .label')].map((l) => l.textContent.trim()).join() === 'Accounts,Appearance,Behaviour,Calls and notifications,Data and storage,Privacy,Expert settings' && {PREFS}.querySelector('.nav-item[aria-current=\"page\"]').dataset.section === 'accounts' && !{PREFS}.querySelector('.side .add-account')"),
        ('Accounts lists each account with its picture and dot, then Add an account', f"(() => {{ const rows = [...{PREFS}.querySelectorAll('.pane .card.accounts .rows > *')]; const a = rows.filter((r) => r.classList.contains('account-row')); return a.length >= 1 && a.every((r) => !!r.querySelector('aim-avatar') && !!r.querySelector('.dot')) && rows.at(-1).classList.contains('add-account') && rows.at(-1).textContent.includes('Add an account'); }})()"),
        # The version lines in the side's bottom left corner (the user, 2026-11-22: "put it in the left bottom corner"); Expert settings last of the categories.
        ('the version lines sit in the bottom left corner of the side, two dim lines: Version: … (Web) and Built on libtacky …', f"(() => {{ const f = {PREFS}.querySelector('.side > .version-foot'); const s = {PREFS}.querySelector('.side').getBoundingClientRect(); const r = f?.getBoundingClientRect(); const l = f ? [...f.querySelectorAll('span')].map((x) => x.textContent.trim()) : []; return !!f && l.length === 2 && /^Version: \\S+ \\(Web\\)/.test(l[0]) && !/\\+\\d/.test(l[0]) && /^Built on libtacky \\S/.test(l[1]) && s.bottom - r.bottom <= 40 && r.left - s.left <= 24 && getComputedStyle(f).color === getComputedStyle({PREFS}.querySelector('.nav-item:not([aria-current]) .glyph')).color; }})()"),
        "window.__copied = ''; anotherim.store.ui.copy = (text) => { window.__copied = text; return Promise.resolve(); }",
        f"{PREFS}.querySelector('.side > .version-foot').click()",
        ('a tap copies both lines', f"window.__copied === [...{PREFS}.querySelectorAll('.side > .version-foot span')].map((x) => x.textContent.trim()).join('\\n')"),
        ('Expert settings last of the categories, with its glyph', f"[...{PREFS}.querySelectorAll('.side .nav-item.category')].at(-1).dataset.section === 'expert' && {PREFS}.querySelector('.nav-item[data-section=\"expert\"] .glyph svg').dataset.icon === 'terminal'"),
        ('the dialog is a card inside the window with room around it', f"(() => {{ const c = {PREFS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.left >= 20 && c.top >= 20 && c.right <= innerWidth - 20 && c.bottom <= innerHeight - 20 && c.width > 900; }})()"),
        ('the categories column is 280px and the page beside it', f"(() => {{ const s = {PREFS}.querySelector('.side').getBoundingClientRect(); const p = {PREFS}.querySelector('.pane').getBoundingClientRect(); return Math.round(s.width) === 280 && p.left >= s.right - 1; }})()"),
        ('the close button floats in the top-right corner, clear of the title', f"(() => {{ const c = {PREFS}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); const x = {PREFS}.querySelector('aim-sheet').shadowRoot.querySelector('header .x').getBoundingClientRect(); const h = {PREFS}.querySelector('.page-title').getBoundingClientRect(); return c.right - x.right <= 24 && x.top - c.top <= 24 && h.right <= x.left; }})()"),
        ('the page title is in the accent', f"getComputedStyle({PREFS}.querySelector('.page-title')).color === getComputedStyle({PREFS}.querySelector('.nav-item[aria-current=\"page\"]')).color"),
        ('the Appearance card has no heading repeating the page title', f"!{PREFS}.querySelector('.card.appearance > header h3')"),
        f"{PREFS}.querySelector('.nav-item[data-section=\"privacy\"]').click()",
        ('the Privacy page\'s cards are headed Messages and status, then History', f"{PREFS}.querySelector('.card.privacy > header h3')?.textContent.trim() === 'Messages and status' && {PREFS}.querySelector('.card.history > header h3')?.textContent.trim() === 'History'"),
        ('a section heading is small upper-case', f"getComputedStyle({PREFS}.querySelector('.paned .card > header h3')).textTransform === 'uppercase'"),
        ('a category opens its page beside the list, titled, with no Back', f"{PREFS}.querySelector('.page-title').textContent.trim() === 'Privacy' && !{PREFS}.querySelector('.back') && !!{PREFS}.querySelector('.card.history') && !!{PREFS}.querySelector('.privacy .contacts-first') && {PREFS}.querySelector('.nav-item[aria-current=\"page\"]').dataset.section === 'privacy'"),
        f"{PREFS}.querySelector('.nav-item[data-section=\"notifications\"]').click()",
        # Calls and notifications, one page (the user, 2026-11-22): the call devices, then the notifications.
        ('Calls and notifications is the Calls card (the devices and a check of the microphone and the camera), then Notifications', f"{PREFS}.querySelector('.page-title').textContent.trim() === 'Calls and notifications' && !!{PREFS}.querySelector('.call-devices select[data-group=\"call-microphone\"]') && {PREFS}.querySelectorAll('.call-devices aim-device-test').length === 2 && [...{PREFS}.querySelectorAll('.pane .card')].map((c) => c.getAttribute('aria-label')).join() === 'Calls,Notifications'"),
        ("the device selects are one width, their left edges in line", f"(() => {{ const r = [...{PREFS}.querySelectorAll('.call-devices select')].map((x) => x.getBoundingClientRect()); return r.length >= 2 && r.every((b) => Math.abs(b.left - r[0].left) < 1 && Math.abs(b.width - r[0].width) < 1); }})()"),
        f"{PREFS}.querySelector('aim-device-test[kind=\"camera\"]').shadowRoot.querySelector('.start').click()",
        "",
        ("the camera's Start opens it or says why not", f"(() => {{ const r = {PREFS}.querySelector('aim-device-test[kind=\"camera\"]').shadowRoot; return !!r.querySelector('video') || !!r.querySelector('.sub.error'); }})()"),
    ]),
    ('preferences phone', 380, 720, [
        "anotherim.store.ui.open('preferences')",
        ('the list names seven categories, each with its glyph, Accounts first, nothing atop them', f"{PREFS}.querySelectorAll('.category').length === 7 && [...{PREFS}.querySelectorAll('.category .glyph svg')].length === 7 && {PREFS}.querySelector('.category').dataset.section === 'accounts' && !{PREFS}.querySelector('.side') && {PREFS}.querySelector('.settings > *:not(.search-box)').classList.contains('categories')"),
        ('the version lines under the list, two dim lines inside the window; Expert settings last of the categories', f"(() => {{ const f = {PREFS}.querySelector('.categories + .version-foot'); const l = f ? [...f.querySelectorAll('span')].map((x) => x.textContent.trim()) : []; return !!f && l.length === 2 && /^Version: /.test(l[0]) && /^Built on libtacky /.test(l[1]) && f.getBoundingClientRect().right <= innerWidth + 0.5 && [...{PREFS}.querySelectorAll('.category')].at(-1).dataset.section === 'expert'; }})()"),
        f"{PREFS}.querySelector('.category[data-section=\"accounts\"]').click()",
        ('Accounts opens with each account and Add an account last, Back ahead of the heading', f"(() => {{ const rows = [...{PREFS}.querySelectorAll('.card.accounts .rows > *')]; return {PREFS}.querySelector('aim-sheet').getAttribute('heading') === 'Accounts' && !!{PREFS}.querySelector('.back') && rows.some((r) => r.classList.contains('account-row')) && rows.at(-1).classList.contains('add-account'); }})()"),
        f"{PREFS}.querySelector('.back').click()",
        f"{PREFS}.querySelector('.category[data-section=\"privacy\"]').click()",
        ('a category opens its page, headed by its name, with Back ahead of it', f"{PREFS}.querySelector('aim-sheet').getAttribute('heading') === 'Privacy' && !!{PREFS}.querySelector('.back') && !!{PREFS}.querySelector('.card.history') && !!{PREFS}.querySelector('.privacy .contacts-first')"),
        f"{PREFS}.querySelector('.back').click()",
        ('Back is the list again', f"{PREFS}.querySelectorAll('.category').length === 7 && {PREFS}.querySelector('aim-sheet').getAttribute('heading') === 'Preferences'"),
        "anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences', { section: 'appearance' })",
        ('the sheet takes the whole window', f"(() => {{ const c = {OVERLAYS}.querySelector('aim-preferences').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width >= innerWidth - 1; }})()"),
        ('the cards keep a 16px gutter', f"(() => {{ const c = {PREFS}.querySelector('.card').getBoundingClientRect(); return Math.round(c.left) === 16 && Math.round(innerWidth - c.right) === 16; }})()"),
        ('the ten accents sit in one row', f"(() => {{ const a = [...{PICKER}.querySelectorAll('.accent')]; return a.length === 10 && new Set(a.map((x) => Math.round(x.getBoundingClientRect().top))).size === 1 && a.every((x) => {{ const r = x.getBoundingClientRect(); return Math.round(r.width) === Math.round(r.height) && r.width >= 24; }}); }})()"),
        ('the accents wrap without overflowing (the theme cards are gone, 1406eeaa)', f"(() => {{ return ['.accents'].every((s) => {{ const p = {PICKER}.querySelector(s); return p.scrollWidth <= p.clientWidth + 1; }}); }})()"),
    ]),
    ('storage gate', 1100, 720, [
        ('the gate, and nothing behind it', f"{SHELL}.querySelector('aim-storage-gate') !== null && {SHELL}.querySelector('aim-chat-list') === null"),
        ('the no-recovery warning', f"{GATE}.textContent.includes('no way to recover')"),
        ('a passphrase field and Cancel', f"{GATE}.querySelector('#pass') !== null && {GATE}.querySelector('.cancel') !== null"),
    ], '&storage=pending-encrypt'),
] + [
    # The waits that ask nothing (the user, 2026-10-27: "minimalistic loading
    # screen i.e. theme background and spinner with text like "Loading..." in
    # the screen center"): the gate as it is drawn before the store answered,
    # on the desktop and at phone width, in both themes.
    (f'storage gate loading{" phone" if w < 500 else ""}{" day" if theme == "day" else ""}', w, 720, [
        f"{SHELL}.querySelector('aim-storage-gate').status = ''",
        ('a spinner and Loading…, nothing else', f"(() => {{ const l = {GATE}.querySelector('.loading[role=status]'); return !!l && l.textContent.trim() === 'Loading…' && !!l.querySelector('.spinner') && !{GATE}.querySelector('.card, h2, form'); }})()"),
        ('in the middle of the window', f"(() => {{ const r = {GATE}.querySelector('.loading').getBoundingClientRect(); return Math.abs((r.left + r.right) / 2 - innerWidth / 2) < 2 && Math.abs((r.top + r.bottom) / 2 - innerHeight / 2) < 24; }})()"),
        ('on the theme\'s background', f"getComputedStyle({SHELL}.querySelector('aim-storage-gate')).backgroundColor !== 'rgba(0, 0, 0, 0)'"),
    ], '&storage=pending-encrypt', None, theme)
    for theme in ('night', 'day')
    for w in (1100, 360)
] + [
    # A store this device's key alone opens, whose key the keyring no longer
    # has (the user, 2026-10-25: no recovery key): said in plain words, Try
    # again and Start over, no passphrase field; Start over asks first.
    (f'storage gate lost key{" day" if theme == "day" else ""}', 1100, 720, [
        "",
        ('the gate, and nothing behind it', f"{SHELL}.querySelector('aim-storage-gate') !== null && {SHELL}.querySelector('aim-chat-list') === null"),
        ('your data cannot be opened, in plain words', f"{GATE}.querySelector('h2').textContent === 'Your data cannot be opened' && {GATE}.querySelector('.why').textContent.includes('could not open your data')"),
        ('Try again and Start over, no passphrase field and no recovery key', f"!!{GATE}.querySelector('.retry') && !!{GATE}.querySelector('.start-over') && !{GATE}.querySelector('#pass') && !/recovery key/i.test({GATE}.textContent)"),
        ('the card fits the window', f"(() => {{ const r = {GATE}.querySelector('.card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }})()"),
    ], '&storage=locked&keyring=linux&keyonly', None, theme)
    for theme in ('night', 'day')
] + [
    (f'storage gate start over{" day" if theme == "day" else ""}', 1100, 720, [
        "",
        f"{GATE}.querySelector('.start-over').click()",
        ('Start over asks first, Cancel beside the danger button', f"!!{GATE}.querySelector('.confirm-start-over') && {GATE}.querySelector('.confirm-start-over').getAttribute('role') === 'alertdialog' && !!{GATE}.querySelector('.cancel') && {GATE}.querySelector('.confirm').classList.contains('btn--danger')"),
        ('nothing destroyed yet', "anotherim.store.state.storageStatus === 'locked'"),
    ], '&storage=locked&keyring=linux&keyonly', None, theme)
    for theme in ('night', 'day')
] + [
    # Settings › Data and storage's Encryption card (since 2026-11-09;
    # Privacy and security's from 2026-11-03, Media and storage's Database
    # card from 2026-11-01, About before) over the stand-in keyring: encrypted at start, the status
    # line per platform; with no keyring, said so, the switch off and held:
    # no passphrase is offered (the user, 2026-10-25, again 2026-11-02).
    (f'settings database encryption {kind}{" day" if theme == "day" else ""}', 1440, 960, [
        # No keyring: the first start warned that the data stays plain (the
        # user, 2026-10-25), a dialog with OK; the other kinds show none.
        ('with no keyring, the first start warns that the data stays plain; otherwise no dialog',
         f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); return {json.dumps(kind == 'no keyring')} ? !!d && d.querySelector('h2').textContent === 'Your data is not encrypted' && /plain files until one does/.test(d.textContent) && anotherim.store.settings.get('plain_warned') === '1' : !d; }})()"),
        "anotherim.store.ui.cancelDialog()",
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{PREFS}.querySelector('.lock.storage').scrollIntoView()",
        "",
        ('the status line says where the key is kept, in its Database encryption row on the Encryption card, which has no help text', f"{PREFS}.querySelector('.storage-status').closest('.row').textContent.includes({json.dumps(words)}) && {PREFS}.querySelector('.storage-status').closest('.row').querySelector('.title').textContent.trim() === 'Database encryption' && {PREFS}.querySelector('.lock.storage').getAttribute('aria-label') === 'Encryption' && !{PREFS}.querySelector('.card.about') && !{PREFS}.querySelector('.lock.storage header .desc')"),
        # One switch (the user, 2026-11-02: "optional setting that disable
        # encryption after a confirmation"): on where the store is encrypted,
        # off and held with no keyring, where nothing could keep the key.
        ('the Database encryption switch on' if kind != 'no keyring' else 'the Database encryption switch off and held, no passphrase offered',
         f"{PREFS}.querySelector('.switch.db-encryption').getAttribute('aria-checked') === {json.dumps('true' if kind != 'no keyring' else 'false')} && {PREFS}.querySelector('.switch.db-encryption').disabled === {json.dumps(kind == 'no keyring')} && !{PREFS}.querySelector('.storage-action') && !/passphrase/i.test({PREFS}.querySelector('.lock.storage').textContent)"),
        # Nothing offers a recovery key, and no paragraph under the row on
        # what loses the key (the user, 2026-11-04: "Only the key this
        # computer keeps opens your messages ..." -> remove); the start's
        # gate says it where encryption begins.
        ('no recovery key offered, no key-loss paragraph under the row', f"!{PREFS}.querySelector('.key-loss') && !/recovery key|Keep a backup/i.test({PREFS}.textContent)"),
        ('no switch for the device key', f"!{PREFS}.querySelector('.device-unlock')"),
        # Attachment encryption follows the store's: on where it is encrypted,
        # held off with its reason where it stays plaintext (no keyring; the
        # user, 2026-11-02), the stored files then decrypted.
        ('attachment encryption on, as the store is encrypted' if kind != 'no keyring' else 'attachment encryption held off with its reason, the files kept decrypted',
         f"{ATT_SWITCH}.getAttribute('aria-checked') === 'true' && !{ATT_SWITCH}.disabled" if kind != 'no keyring'
         else f"{ATT_SWITCH}.getAttribute('aria-checked') === 'false' && {ATT_SWITCH}.disabled && {ATT_SWITCH}.closest('.row').textContent.includes('Needs database encryption.') && anotherim.store.settings.get('keep_attachments_decrypted') === '1'"),
        # No app lock (the user, 2026-10-25): the messages lock with the
        # device, one line where they do (Android, macOS, Windows), none on
        # Linux or with no keyring.
        ('no app lock anywhere', f"!{PREFS}.querySelector('.app-lock, .lock-status, [data-group=\"lock-timeout\"]') && !{PREFS}.textContent.includes('Lock application')"),
        ('the messages lock with the device, said in one line where they do' if lock else 'no line about locking with the device',
         f"(() => {{ const r = {PREFS}.querySelector('.device-lock'); return {json.dumps(lock)} ? !!r && r.textContent.includes({json.dumps(lock)}) : !r; }})()"),
    ], f'&keyring={param}', None, theme)
    for theme in ('night', 'day')
    for kind, param, words, lock in (
        ('linux', 'linux', 'Key in your login keyring, readable while you are logged in.', ''),
        ('macos', 'macos', 'Key in the Secure Enclave, behind Touch ID or your password.', 'Locks when the Mac sleeps; opens with Touch ID or your password.'),
        ('windows', 'windows', 'Key held by Windows Hello.', 'Locks when the PC sleeps; opens with Windows Hello.'),
        ('no keyring', 'none', 'No keyring was found on this system.', ''),
        # The phone's Keystore stand-in (`?keyring=android`, state/storage.ts's
        # mockDeviceUnlockShell): encrypted at start and split, no switch for
        # the device key (the user, 2026-10-25: "android - keychain").
        ('android', 'android', 'Key in StrongBox, behind your screen lock or fingerprint.', 'Locks with the phone and opens again with your screen lock.'),
        ('android keystore', 'android-keystore', 'Key in the Android Keystore, behind your screen lock or fingerprint.', 'Locks with the phone and opens again with your screen lock.'),
        # A phone with no secure screen lock: no line that would not be true, the honest note instead.
        ('android no lock', 'android-nolock', 'Key in the Android Keystore.', ''),
    )
] + [
    # Database encryption off and on again (the user, 2026-11-02: "Turning off
    # database encryption - optional setting that disable encryption after a
    # confirmation. This also automatically disables attachment
    # [encryption]"): the switch asks once, the store is decrypted, the
    # attachments' switch goes off and is held with its reason while their
    # files are decrypted in the background; on again is the Encrypt it was,
    # and attachment encryption is back on.
    (f'settings database decrypt {kind}{" day" if theme == "day" else ""}', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{PREFS}.querySelector('.lock.storage').scrollIntoView()",
        ('encrypted at start, its switch on', f"anotherim.store.state.storageStatus === 'unlocked' && {DB_SWITCH}.getAttribute('aria-checked') === 'true' && !{DB_SWITCH}.disabled"),
        f"{DB_SWITCH}.click()",
        ('turning it off asks once, saying what is lost', f"{HISTORY_DLG}?.querySelector('h2')?.textContent.trim() === 'Turn off database encryption?' && {HISTORY_DLG}.querySelectorAll('li').length === 2 && {HISTORY_DLG}.textContent.includes('stored attachments are decrypted too') && !{HISTORY_DLG}.querySelector('input.type-phrase')"),
        f"[...{HISTORY_DLG}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Turn off').click()",
        ('a yes decrypts the store and keeps the choice', "anotherim.store.state.storageStatus === 'plaintext' && anotherim.store.settings.get('store_plain') === '1'"),
        ('the switch reads off, its line says what that means', f"{DB_SWITCH}.getAttribute('aria-checked') === 'false' && !{DB_SWITCH}.disabled && {PREFS}.querySelector('.storage-status').closest('.row').textContent.includes('Anyone with the files can read your messages.') && !{PREFS}.querySelector('.key-loss')"),
        ('attachment encryption off and held, with its reason', f"anotherim.store.settings.get('keep_attachments_decrypted') === '1' && {ATT_SWITCH}.getAttribute('aria-checked') === 'false' && {ATT_SWITCH}.disabled && {ATT_SWITCH}.closest('.row').textContent.includes('Needs database encryption.')"),
        ('the stored attachments are decrypted in the background, the card counting them', f"/Decrypting stored attachments: \\d+ of \\d+/.test({PREFS}.querySelector('.attachments-unsealing')?.textContent ?? '')"),
        ('and the count goes once they are', f"!{PREFS}.querySelector('.attachments-unsealing')"),
        f"{DB_SWITCH}.click()",
        ('turning it on again encrypts the store, with no question', f"anotherim.store.state.storageStatus === 'unlocked' && !{OVERLAYS}.querySelector('.dialog') && {DB_SWITCH}.getAttribute('aria-checked') === 'true'"),
        ('attachment encryption is back on, its default', f"anotherim.store.settings.get('store_plain') === '0' && {ATT_SWITCH}.getAttribute('aria-checked') === 'true' && !{ATT_SWITCH}.disabled"),
    ], f'&keyring={param}', None, theme)
    for kind, param, theme in (('linux', 'linux', 'night'), ('linux', 'linux', 'day'), ('android', 'android', 'night'))
] + [
    # The browser build: no key store, a plaintext store, so attachment
    # encryption is held off (the user, 2026-11-02), the stored files
    # decrypted in the background; the database's switch is off and held,
    # its reason said, and no passphrase is offered (the user, 2026-11-02).
    ('settings database plaintext browser', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        ('the browser’s store is plaintext, its switch off and held with its reason', f"anotherim.store.state.storageStatus === 'plaintext' && {DB_SWITCH}.getAttribute('aria-checked') === 'false' && {DB_SWITCH}.disabled && {DB_SWITCH}.closest('.row').textContent.includes('Not available in the browser') && !/passphrase/i.test({PREFS}.querySelector('.lock.storage').textContent)"),
        ('attachment encryption held off with its reason', f"{ATT_SWITCH}.getAttribute('aria-checked') === 'false' && {ATT_SWITCH}.disabled && {ATT_SWITCH}.closest('.row').textContent.includes('Needs database encryption.')"),
        ('the stored files kept decrypted, by that hold', "anotherim.store.settings.get('keep_attachments_decrypted') === '1' && anotherim.store.settings.get('attachments_held_plain') === '1'"),
    ], '&browser'),
    ('settings database plaintext browser phone', 380, 760, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{ATT_SWITCH}.scrollIntoView()",
        ('attachment encryption held off, its reason on screen', f"(() => {{ const r = {ATT_SWITCH}.closest('.row').getBoundingClientRect(); return {ATT_SWITCH}.disabled && r.left >= 0 && r.right <= innerWidth; }})()"),
    ], '&browser', None, 'day'),
    # Privacy's "Keep metadata for legacy clients" (libtacky
    # 1.2.1's legacy_file_metadata, unset is off since 1.2.8).
    ('settings legacy file names', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy .legacy-file-metadata').scrollIntoView()",
        ('off while unset, with its words', f"{PREFS}.querySelector('.privacy .legacy-file-metadata').getAttribute('aria-checked') === 'false' && {PREFS}.querySelector('.privacy .legacy-file-metadata').closest('.row').textContent.includes('Keep metadata for legacy clients') && {PREFS}.querySelector('.privacy .legacy-file-metadata').closest('.row').textContent.includes('go unencrypted to apps with the old OMEMO')"),
        f"{PREFS}.querySelector('.privacy .legacy-file-metadata').click()",
        "",
        ('on writes 1', f"{PREFS}.querySelector('.privacy .legacy-file-metadata').getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('legacy_file_metadata') === '1'"),
        f"{PREFS}.querySelector('.privacy .legacy-file-metadata').click()",
        "",
        ('off again writes 0', f"{PREFS}.querySelector('.privacy .legacy-file-metadata').getAttribute('aria-checked') === 'false' && anotherim.store.settings.get('legacy_file_metadata') === '0'"),
    ]),
    ('settings legacy file names phone', 360, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy .legacy-file-metadata').scrollIntoView()",
        "",
        ('the row fits a phone', f"(() => {{ const r = {PREFS}.querySelector('.privacy .legacy-file-metadata').closest('.row').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 0; }})()"),
    ], '', None, 'day'),
    # Privacy's "Hide my IP address from contacts" (libtacky 1.2.13's
    # ice_relay_only, unset is off): the mock's server lists a TURN relay,
    # so the switch is offered with its one line.
    ('settings hide my ip', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy .ice-relay-only').scrollIntoView()",
        ('off while unset, with its words', f"{PREFS}.querySelector('.privacy .ice-relay-only').getAttribute('aria-checked') === 'false' && !{PREFS}.querySelector('.privacy .ice-relay-only').disabled && {PREFS}.querySelector('.privacy .ice-relay-only').closest('.row').textContent.includes('Hide my IP address from contacts') && {PREFS}.querySelector('.privacy .ice-relay-only').closest('.row').textContent.includes('Calls and direct files go through your server.')"),
        f"{PREFS}.querySelector('.privacy .ice-relay-only').click()",
        "",
        ('on writes 1', f"{PREFS}.querySelector('.privacy .ice-relay-only').getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('ice_relay_only') === '1'"),
        f"{PREFS}.querySelector('.privacy .ice-relay-only').click()",
        "",
        ('off again writes 0', f"{PREFS}.querySelector('.privacy .ice-relay-only').getAttribute('aria-checked') === 'false' && anotherim.store.settings.get('ice_relay_only') === '0'"),
    ]),
    ('settings hide my ip phone', 360, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy .ice-relay-only').scrollIntoView()",
        "",
        ('the row fits a phone', f"(() => {{ const r = {PREFS}.querySelector('.privacy .ice-relay-only').closest('.row').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 0; }})()"),
    ], '', None, 'day'),
    # Privacy's "Never send files unencrypted" (libtacky 1.2.9's
    # file_never_plain, unset is on): one short line under it.
    ('settings never plain', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy .file-never-plain').scrollIntoView()",
        ('on while unset, with its one line', f"{PREFS}.querySelector('.privacy .file-never-plain').getAttribute('aria-checked') === 'true' && {PREFS}.querySelector('.privacy .file-never-plain').closest('.row').textContent.includes('Never send files unencrypted') && {PREFS}.querySelector('.privacy .file-never-plain').closest('.row').textContent.includes('Files are encrypted before they reach a server.')"),
        f"{PREFS}.querySelector('.privacy .file-never-plain').click()",
        "",
        ('off writes 0', f"{PREFS}.querySelector('.privacy .file-never-plain').getAttribute('aria-checked') === 'false' && anotherim.store.settings.get('file_never_plain') === '0'"),
        f"{PREFS}.querySelector('.privacy .file-never-plain').click()",
        "",
        ('on again writes 1', f"{PREFS}.querySelector('.privacy .file-never-plain').getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('file_never_plain') === '1'"),
    ]),
    ('settings never plain phone', 360, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy .file-never-plain').scrollIntoView()",
        "",
        ('the row fits a phone', f"(() => {{ const r = {PREFS}.querySelector('.privacy .file-never-plain').closest('.row').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 0; }})()"),
    ], '', None, 'day'),
    # "If the upload fails, send directly" on Data and storage's Network
    # card (libtacky 1.2.9's file_direct_fallback, unset is on): no subtitle.
    ('settings direct fallback', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{PREFS}.querySelector('.file-direct-fallback').scrollIntoView()",
        ('"Send files directly" gone from here (on Expert settings since 2026-11-16)', f"!{PREFS}.querySelector('.file-transfer-p2p')"),
        ('on while unset, its title alone', f"{PREFS}.querySelector('.file-direct-fallback').getAttribute('aria-checked') === 'true' && {PREFS}.querySelector('.file-direct-fallback').closest('.row').textContent.trim() === 'If the upload fails, send directly'"),
        f"{PREFS}.querySelector('.file-direct-fallback').click()",
        "",
        ('off writes 0', f"{PREFS}.querySelector('.file-direct-fallback').getAttribute('aria-checked') === 'false' && anotherim.store.settings.get('file_direct_fallback') === '0'"),
        f"{PREFS}.querySelector('.file-direct-fallback').click()",
        "",
        ('on again writes 1', f"anotherim.store.settings.get('file_direct_fallback') === '1'"),
    ]),
    ('settings direct fallback phone', 360, 720, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{PREFS}.querySelector('.file-direct-fallback').scrollIntoView()",
        "",
        ('the row fits a phone', f"(() => {{ const r = {PREFS}.querySelector('.file-direct-fallback').closest('.row').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 0; }})()"),
    ], '', None, 'day'),
    # "Always send files directly" (file_transfer_p2p, off) on Expert
    # settings' Experimental card, "Send files directly" on Data and
    # storage until the user's 2026-11-16 ask; settings search finds it there.
    ('settings expert direct files', 1100, 760, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        f"{PREFS}.querySelector('.experimental .file-transfer-p2p').scrollIntoView({{ block: 'center' }})",
        ('on the Experimental card before Follow rooms for push, off, with its warning', f"(() => {{ const c = {PREFS}.querySelector('.card.experimental'); const t = [...c.querySelectorAll('.row.toggle .title')].map((x) => x.textContent.trim()); const r = c.querySelector('.file-transfer-p2p').closest('.row'); return t.at(-2) === 'Always send files directly' && t.at(-1) === 'Follow rooms for push' && r.textContent.includes('May break normal file sending.') && c.querySelector('.file-transfer-p2p').getAttribute('aria-checked') === 'false'; }})()"),
        f"{PREFS}.querySelector('.experimental .file-transfer-p2p').click()",
        "",
        ('on writes 1', f"{PREFS}.querySelector('.experimental .file-transfer-p2p').getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('file_transfer_p2p') === '1'"),
        f"{PREFS}.querySelector('.experimental .file-transfer-p2p').click()",
        "",
        ('off again writes 0', f"anotherim.store.settings.get('file_transfer_p2p') === '0'"),
    ]),
    ('settings expert direct files phone', 360, 720, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        f"{PREFS}.querySelector('.experimental .file-transfer-p2p').scrollIntoView({{ block: 'center' }})",
        "",
        ('the row fits a phone', f"(() => {{ const r = {PREFS}.querySelector('.experimental .file-transfer-p2p').closest('.row').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 0; }})()"),
    ], '', None, 'day'),
    ('settings search direct files', 1440, 960, [
        "anotherim.store.ui.open('preferences')",
        f"(() => {{ const i = {PREFS}.querySelector('input.search'); i.value = 'always send files'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the search finds Always send files directly on Expert settings', f"(() => {{ const g = [...{PREFS}.querySelectorAll('.result-group')].filter((x) => !x.classList.contains('search-miss')); return g.length === 1 && g[0].dataset.section === 'expert' && !!g[0].querySelector('.file-transfer-p2p'); }})()"),
    ], '&tray'),
    # A failed upload the contact's device could take (libtacky 1.2.9
    # <Status> direct 1, the fallback off): asked, Send directly or Cancel.
    ('upload failed send directly', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.backend.notify('mock', 'emit', { module: 'message', name: 'Status', args: { acc: 'ann@another.im', jid: 'pavel@another.im', id: 'ft-smoke-1', timestamp: 1700000000000001, server_status: 'failed', fail_reason: 'upload', error: 'HTTP 413', direct: '1' } })",
        ('the question names the reason and the contact, with Send directly', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); return !!d && d.textContent.includes('HTTP 413') && d.textContent.includes('Send directly') && !!d.querySelector('.cancel'); }})()"),
        ('everything in the dialog is inside its box', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); const r = d.getBoundingClientRect(); return [...d.querySelectorAll('h2, p, button')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }}); }})()"),
        f"{OVERLAYS}.querySelector('.dialog .cancel').click()",
        ('Cancel closes it', f"!{OVERLAYS}.querySelector('.dialog')"),
        "anotherim.backend.notify('mock', 'emit', { module: 'message', name: 'Status', args: { acc: 'ann@another.im', jid: 'pavel@another.im', id: 'ft-smoke-1', timestamp: 1700000000000001, server_status: 'failed', fail_reason: 'upload', error: 'HTTP 413', direct: '0' } })",
        ('no device online: said, nothing asked', f"!{OVERLAYS}.querySelector('.dialog') && anotherim.store.ui.state.toast.includes('HTTP 413')"),
    ]),
    ('upload failed send directly phone', 360, 720, [
        OPEN_PAVEL,
        "anotherim.backend.notify('mock', 'emit', { module: 'message', name: 'Status', args: { acc: 'ann@another.im', jid: 'pavel@another.im', id: 'ft-smoke-1', timestamp: 1700000000000001, server_status: 'failed', fail_reason: 'upload', error: 'HTTP 413', direct: '1' } })",
        ('the dialog fits a phone', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); if (!d) return false; const r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && [...d.querySelectorAll('h2, p, button')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }}); }})()"),
    ], '', None, 'day'),
    # Privacy's History card, "Let the server delete retracted messages" (libtacky
    # 1.2.4's account setting retract_hint, unset is on; interop #9 S14).
    ('settings retract hint', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        "",
        f"{PREFS}.querySelector('.history .retract-hint').scrollIntoView({{ block: 'center' }})",
        ('on while unset, with its words', f"{PREFS}.querySelector('.history .retract-hint').getAttribute('aria-checked') === 'true' && {PREFS}.querySelector('.history .retract-hint').closest('.row').textContent.includes('Let the server delete retracted messages') && {PREFS}.querySelector('.history .retract-hint').closest('.row').textContent.includes('deletes it from its archive')"),
        f"{PREFS}.querySelector('.history .retract-hint').click()",
        "",
        ('off is the account\'s, not the installation\'s', f"{PREFS}.querySelector('.history .retract-hint').getAttribute('aria-checked') === 'false' && anotherim.store.settings.get('retract_hint', '') === ''"),
        f"{PREFS}.querySelector('.history .retract-hint').click()",
        "",
        ('on again', f"{PREFS}.querySelector('.history .retract-hint').getAttribute('aria-checked') === 'true'"),
    ]),
    ('settings retract hint phone', 360, 720, [
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        "",
        f"{PREFS}.querySelector('.history .retract-hint').scrollIntoView({{ block: 'center' }})",
        "",
        ('the row fits a phone', f"(() => {{ const r = {PREFS}.querySelector('.history .retract-hint').closest('.row').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > 0; }})()"),
    ], '', None, 'day'),
    ('settings database decrypt cancel', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{DB_SWITCH}.click()",
        ('the confirm is up', f"{HISTORY_DLG}?.querySelector('h2')?.textContent.trim() === 'Turn off database encryption?'"),
        f"{HISTORY_DLG}.querySelector('.cancel').click()",
        ('Cancel leaves the store encrypted and the switch on', f"!{OVERLAYS}.querySelector('.dialog') && anotherim.store.state.storageStatus === 'unlocked' && {DB_SWITCH}.getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('store_plain') !== '1'"),
    ], '&keyring=linux'),
    # A decrypt the store refuses (`?decrypt=fail`, a staging out of room):
    # nothing changes, and the card says why.
    ('settings database decrypt fails', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'storage' })",
        f"{DB_SWITCH}.click()",
        f"[...{HISTORY_DLG}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Turn off').click()",
        ('the store stays encrypted, the choice undone', f"anotherim.store.state.storageStatus === 'unlocked' && anotherim.store.settings.get('store_plain') === '0' && {DB_SWITCH}.getAttribute('aria-checked') === 'true'"),
        ('and the card says why', f"{PREFS}.querySelector('.storage-error')?.textContent.includes('no space left on device') === true"),
        ('attachment encryption untouched', f"{ATT_SWITCH}.getAttribute('aria-checked') === 'true' && !{ATT_SWITCH}.disabled"),
    ], '&keyring=linux&decrypt=fail'),
] + [
    # Android's lost key (a Keystore wiped, a restore onto a new phone): the
    # same card as the desktop's, in a phone's words, and Start over's confirm.
    (f'storage gate lost key android{" day" if theme == "day" else ""}', 1100, 720, [
        "",
        ('the gate, and nothing behind it', f"{SHELL}.querySelector('aim-storage-gate') !== null && {SHELL}.querySelector('aim-chat-list') === null"),
        ('your data cannot be opened, in a phone\'s words', f"{GATE}.querySelector('h2').textContent === 'Your data cannot be opened' && {GATE}.querySelector('.lost .blurb').textContent.includes('reset or restored from another') && !/keyring/i.test({GATE}.textContent)"),
        ('Try again and Start over, no passphrase field and no recovery key', f"!!{GATE}.querySelector('.retry') && !!{GATE}.querySelector('.start-over') && !{GATE}.querySelector('#pass') && !/recovery key/i.test({GATE}.textContent)"),
        ('the card fits the window', f"(() => {{ const r = {GATE}.querySelector('.card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }})()"),
        f"{GATE}.querySelector('.start-over').click()",
        ('Start over asks first', f"!!{GATE}.querySelector('.confirm-start-over') && {GATE}.querySelector('.confirm').classList.contains('btn--danger')"),
        ('nothing destroyed yet', "anotherim.store.state.storageStatus === 'locked'"),
    ], '&storage=locked&keyring=android&keyonly', None, theme)
    for theme in ('night', 'day')
]

# The settings for a picture of them (SHOTS=...): the desktop dialog on four
# of its pages, and the phone's list and one page of it, in Day and in Night.
# The theme is the app's own pick (`anotherim.theme`, run_screen's `theme`),
# so the theme cards and the accent are drawn as a reader who picked it sees
# them. Each ends on what it shows, so the snapshot taken after the probe is
# Every word of these elements on one line: a label may wrap between its
# words, never inside one ("Unlimite d").
NO_WORD_BROKEN = ("((els) => els.every((el) => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; "
                  "while ((n = w.nextNode())) { for (const m of n.data.matchAll(/\\S+/g)) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); "
                  "const tops = new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))); if (tops.size > 1) return false; } } return true; }))")


# that page.
def settings_shots(pages):
    out = []
    for theme in ('day', 'night'):
        suffix = ' night' if theme == 'night' else ''
        # The desktop dialog, one picture per page, with the mock's stand-in
        # tray (`?tray`, boot.ts) as the desktop app has one.
        for page in pages:
            out.append((f'settings {page}{suffix}', 1440, 960, [
                f"anotherim.store.ui.open('preferences', {{ section: '{page}' }})",
                ('the page is drawn', f"{PREFS}.querySelector('.nav-item[aria-current=\"page\"]').dataset.section === '{page}'"),
                ('in the theme picked', f"document.documentElement.dataset.theme === '{theme}'"),
                # Data and storage with the apps' sent-file copies (`?uploads`): the cache rows on Storage.
                *([('Cache limit and Clear cache on Storage', f"[...{PREFS}.querySelectorAll('.cache .rows > *')].slice(-2).map((r) => r.querySelector('.title').textContent.trim()).join() === 'Cache limit,Clear cache…'")] if page == 'storage' else []),
            ], '&tray&uploads' if page == 'storage' else '&tray', None, theme))
        # Appearance with another accent: the pastel purple, made readable
        # for the theme (state/accent.ts).
        out.append((f'settings appearance purple{suffix}', 1440, 960, [
            "anotherim.store.ui.open('preferences', { section: 'appearance' })",
            f"{PREFS}.querySelector('aim-theme-picker').shadowRoot.querySelector('.accent[data-accent=\"purple\"]').click()",
            ('the purple is picked', f"{PREFS}.querySelector('aim-theme-picker').shadowRoot.querySelector('.accent[data-accent=\"purple\"]').getAttribute('aria-pressed') === 'true'"),
            ('and in force', "document.documentElement.style.getPropertyValue('--accent').trim() !== ''"),
        ], '&tray', None, theme))
        # The phone's list, and a page of it.
        out.append((f'settings phone list{suffix}', 400, 860, [
            "anotherim.store.ui.open('preferences')",
            ('the list is drawn', f"{PREFS}.querySelectorAll('.category').length > 3 && !!{PREFS}.querySelector('.categories')"),
        ], '', None, theme))
        # Every page at a phone's 360 px: drawn, and nothing wider than the window.
        for page in pages:
            out.append((f'settings phone {page}{suffix}', 360, 760, [
                f"anotherim.store.ui.open('preferences', {{ section: '{page}' }})",
                ('the page is drawn', f"!!{PREFS}.querySelector('.back')"),
                # Interop batch 1: Data and storage's "Largest image fetched" read "Unlimite d" at 360 px.
                ('no segment of a choice breaks a word', f"{NO_WORD_BROKEN}([...{PREFS}.querySelectorAll('.seg button')])"),
                ('nothing on it runs past the window or scrolls sideways', f"(() => {{ const body = {PREFS}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); const cards = [...{PREFS}.querySelectorAll('.card')]; return body.scrollWidth <= body.clientWidth + 1 && cards.every((c) => c.getBoundingClientRect().right <= innerWidth + 0.5); }})()"),
            ], '&tray&uploads' if page == 'storage' else '&tray', None, theme))
    return out


SCREENS += settings_shots(['appearance', 'behaviour', 'notifications', 'storage', 'privacy', 'expert'])

# Expert settings (the user, 2026-11-04: "let's make 'Expert settings' tab";
# the Experimental card with the log's rows, 2026-11-07), on the desktop
# dialog and at a phone's width. Its version card went to the foot of the
# categories (the user, 2026-11-22: "version information -- put it in the
# left bottom corner ... and remove this from Expert settings").
for _theme in ('night', 'day'):
    for _w, _h in ((1440, 960), (360, 760)):
        _phone = ' phone' if _w < 500 else ''
        SCREENS.append((f'settings expert page{_phone} {_theme}', _w, _h, [
            "anotherim.store.ui.open('preferences', { section: 'expert' })",
            ('the page is Expert settings: the Log, Experimental, then Custom CSS, no version card', f"{PREFS}.querySelector('aim-sheet').getAttribute('heading') === 'Expert settings' && [...{PREFS}.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label')).join() === 'Log,Experimental,Custom CSS' && !{PREFS}.querySelector('.version-info, .copy-version')"),
            ('the log level, with no log file in a browser', f"!!{PREFS}.querySelector('.card.logs select[data-group=\"log-level\"]') && !{PREFS}.querySelector('.log-to-file')"),
            ('nothing runs past the window', f"[...{PREFS}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().right <= innerWidth + 1)"),
        ], '&tray', None, _theme))

# The version lines at the foot of the categories (the user, 2026-11-22):
# the side's bottom left corner of the desktop dialog, the end of the
# phone's list, in Night and Day.
for _theme in ('night', 'day'):
    for _w, _h in ((1440, 960), (380, 900)):
        _phone = ' phone' if _w < 500 else ''
        _foot = f"{PREFS}.querySelector('.version-foot')"
        SCREENS.append((f'settings version foot{_phone} {_theme}', _w, _h, [
            "anotherim.store.ui.open('preferences')",
            *([f"{_foot}.scrollIntoView({{ block: 'end' }})"] if _phone else []),
            ('two lines: Version: … (Web) · commit, Built on libtacky … · commit, no tag +N', f"(() => {{ const l = [...{_foot}.querySelectorAll('span')].map((x) => x.textContent.trim()); return l.length === 2 && /^Version: \\S+ \\(Web\\)( · [0-9a-f]{{7,}}(-dirty)?)?$/.test(l[0]) && /^Built on libtacky \\S/.test(l[1]); }})()"),
            ('dim and small, inside the window', f"(() => {{ const f = {_foot}; const r = f.getBoundingClientRect(); return parseFloat(getComputedStyle(f).fontSize) < parseFloat(getComputedStyle({PREFS}.querySelector('.category .title, .nav-item .label')).fontSize) && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && r.height > 0; }})()"),
            *([] if _phone else [('in the bottom left corner of the side', f"(() => {{ const s = {PREFS}.querySelector('.side').getBoundingClientRect(); const r = {_foot}.getBoundingClientRect(); return {_foot}.parentElement.classList.contains('side') && s.bottom - r.bottom <= 40 && r.left - s.left <= 24; }})()")]),
        ], '&tray', None, _theme))

# Settings, Notifications (the user, 2026-10-12: Sound and throttling;
# #40: the built-in sounds with a preview; 2026-10-27: one card, Sound a
# picker with Off, "Combine notifications", "Stay connected when closed" the
# desktop's one delivery control), over the mock's desktop stand-in (`?tray`),
# which plays the app's sound as the desktop app does. The rows are drawn into
# the page's own tree, so the search finds them.
NOTICES = f"{PREFS}.querySelector('aim-notification-settings')"
STAY = f"{PREFS}.querySelector('.notices .stay-connected')"

# Every Settings page after the review of 2026-10-27 (items 1-18), on the
# desktop dialog and at 360px, in Night and Day: drawn, no card heading
# that repeats the page's title, nothing wider than the window; and an
# account's page with its Blocked contacts and no Certificates card while
# none is accepted.
SAFE_PAGES = ['appearance', 'behaviour', 'notifications', 'privacy', 'storage', 'expert']
NO_REPEAT = f"(() => {{ const head = {PREFS}.querySelector('aim-sheet').getAttribute('heading'); return [...{PREFS}.querySelectorAll('.card > header h3')].every((h) => h.textContent.trim() !== head); }})()"
for _theme in ('night', 'day'):
    for _w in (1440, 360):
        _phone = ' phone' if _w < 500 else ''
        for _page in SAFE_PAGES:
            SCREENS.append((f'settings safe {_page}{_phone} {_theme}', _w, 960 if _w > 500 else 800, [
                f"anotherim.store.ui.open('preferences', {{ section: '{_page}' }})",
                ('the page is drawn', f"{PREFS}.querySelectorAll('.card').length > 0 && ({_w > 500 and 'true' or 'false'} ? !!{PREFS}.querySelector('.nav-item[aria-current=\"page\"]') : !!{PREFS}.querySelector('.back'))"),
                ('no card heading repeats the page title', NO_REPEAT),
                ('no card wider than the window', f"[...{PREFS}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().right <= innerWidth + 1)"),
            ], '&tray', None, _theme))
        SCREENS.append((f'settings safe account page{_phone} {_theme}', _w, 960 if _w > 500 else 800, [
            "anotherim.store.ui.open('account', { acc: 'ann@another.im' })",
            "",
            ('the account page: Blocked contacts on it, no Certificates card with none accepted, the WebSocket disclosure', f"(() => {{ const r = {ACCT}.querySelector('aim-account-fields').shadowRoot; return !!r.querySelector('.card.blocked .blocked-contacts') && !r.querySelector('.card.certificates') && (r.querySelector('#advanced') ? r.querySelector('#advanced').textContent.includes('WebSocket') : !!r.querySelector('.websocket')); }})()"),
        ], '&tray', None, _theme))

# An account on a server without web push (r12, /tmp/push.png: a foreign
# server, Russian, the reason and the state word drawn over each other with a
# Retry beside them): one line saying so, no state word, no Retry, nothing
# overlapping, on the desktop dialog and a phone, in Night and Day. WebKitGTK
# has no PushManager, so the push state is stood in before the page opens; the
# reason in the pack being rendered.
_NO_WEBPUSH = 'This server offers no web push service.'
if lang:
    _NO_WEBPUSH = json.loads((pathlib.Path(__file__).resolve().parent.parent / 'ui/src/i18n' / f'{lang}.json').read_text()).get(_NO_WEBPUSH) or _NO_WEBPUSH
NO_PUSH_STANDIN = ("(() => { const p = anotherim.store.feature('push', () => null); "
                   "Object.defineProperty(p, 'state', { value: { ...p.state, permission: 'granted', enabled: true, "
                   f"accounts: {{ 'ann@another.im': {{ status: 'no-service', detail: {json.dumps(_NO_WEBPUSH)}, service: '' }} }} }}, configurable: true }}); }})()")
ACCT_PUSH = f"{ACCT}.querySelector('aim-account-fields > aim-account-push').shadowRoot"
for _theme in ('night', 'day'):
    for _w in (1440, 380):
        _phone = ' phone' if _w < 500 else ''
        SCREENS.append((f'account push no service{_phone} {_theme}', _w, 960 if _w > 500 else 800, [
            NO_PUSH_STANDIN,
            "anotherim.store.ui.open('account', { acc: 'ann@another.im' })",
            "",
            f"{ACCT_PUSH}.querySelector('.card.closed').scrollIntoView({{ block: 'center' }})",
            ('one line saying why, no state word, no Retry', f"(() => {{ const r = {ACCT_PUSH}.querySelector('.row.account'); const d = r.querySelectorAll('.detail'); return d.length === 1 && d[0].textContent.trim() === {json.dumps(_NO_WEBPUSH)} && !r.querySelector('.status') && !r.querySelector('.retry'); }})()"),
            ('the line sits under Push, inside the card, nothing drawn over it', f"(() => {{ const r = {ACCT_PUSH}.querySelector('.row.account'); const d = r.querySelector('.detail'); const b = d.getBoundingClientRect(); const a = r.querySelector('.acc').getBoundingClientRect(); const c = r.getBoundingClientRect(); return b.top >= a.bottom - 1 && b.left >= c.left && b.right <= c.right + 1 && d.scrollWidth <= d.clientWidth + 1; }})()"),
        ], '&tray', None, _theme))

# An account on another server pushing through another.im's public App Server
# (r12 FP-1): the row says so in one line, "Push through another.im", not the
# service's JID, with the state word beside it and no Retry.
_THROUGH = 'Push through {service}'
if lang:
    _THROUGH = json.loads((pathlib.Path(__file__).resolve().parent.parent / 'ui/src/i18n' / f'{lang}.json').read_text()).get(_THROUGH) or _THROUGH
_THROUGH = _THROUGH.replace('{service}', 'another.im')
PUBLIC_PUSH_STANDIN = ("(() => { const p = anotherim.store.feature('push', () => null); "
                       "Object.defineProperty(p, 'state', { value: { ...p.state, permission: 'granted', enabled: true, "
                       "accounts: { 'ann@another.im': { status: 'on', detail: '', service: 'push.another.im', public: true } } }, configurable: true }); })()")
for _theme in ('night', 'day'):
    for _w in (1440, 380):
        _phone = ' phone' if _w < 500 else ''
        SCREENS.append((f'account push public{_phone} {_theme}', _w, 960 if _w > 500 else 800, [
            PUBLIC_PUSH_STANDIN,
            "anotherim.store.ui.open('account', { acc: 'ann@another.im' })",
            "",
            f"{ACCT_PUSH}.querySelector('.card.closed').scrollIntoView({{ block: 'center' }})",
            ('one line, Push through another.im, no Retry', f"(() => {{ const r = {ACCT_PUSH}.querySelector('.row.account'); const d = r.querySelectorAll('.detail'); return d.length === 1 && d[0].textContent.trim() === {json.dumps(_THROUGH)} && !r.querySelector('.retry'); }})()"),
            ('the line sits under Push, inside the card, nothing drawn over it', f"(() => {{ const r = {ACCT_PUSH}.querySelector('.row.account'); const d = r.querySelector('.detail'); const b = d.getBoundingClientRect(); const a = r.querySelector('.acc').getBoundingClientRect(); const c = r.getBoundingClientRect(); return b.top >= a.bottom - 1 && b.left >= c.left && b.right <= c.right + 1 && d.scrollWidth <= d.clientWidth + 1; }})()"),
        ], '&tray', None, _theme))

SCREENS += [
    (f'settings notifications{suffix}', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        ('one card, headed Notifications (beside the call devices since 2026-11-22)', f"(() => {{ const c = {NOTICES}.querySelectorAll('.card'); return c.length === 1 && c[0].querySelector('header h3')?.textContent.trim() === 'Notifications'; }})()"),
        # (The mock is a browser tab, whose one line about notifying comes first.)
        ('Sound, Combine notifications, Filter muted chats on the server, Show icon in the tray and Stay connected when closed, in that order, and nothing else', f"(() => {{ const rows = [...{NOTICES}.querySelectorAll('.card.notices .rows > .row')].map((r) => r.querySelector('.title')?.textContent.trim()).filter(Boolean); return rows.join('|') === 'Sound|Combine notifications|Filter muted chats on the server|Show icon in the tray|Stay connected when closed'; }})()"),
        ('Sound says the rising pair', f"{NOTICES}.querySelector('.notify-sound').textContent.includes('Rising pair')"),
        ('Combine notifications, Off, with Off, 10 s, 30 s, 1 min and 5 min, one line under it', f"(() => {{ const s = {NOTICES}.querySelector('select[data-group=notify-throttle]'); return s.value === '0' && [...s.options].map((o) => o.textContent.trim()).join('|') === 'Off|10 seconds|30 seconds|1 minute|5 minutes' && s.closest('.row').textContent.includes('Messages this close together notify once.'); }})()"),
        ('no This device, no While the window is closed, no Delivery, no distributor card', f"!{PREFS}.querySelector('.card.desktop, .card.closed, .card.alerts, .delivery-card, .row.delivery') && !{NOTICES}.textContent.includes('New messages are announced')"),
        ('off, with no distributor, Stay connected says the UnifiedPush hint in one line', f"{STAY}.closest('.row').textContent.includes('messages arrive only while the window is open')"),
        f"(() => {{ const s = {NOTICES}.querySelector('select[data-group=notify-throttle]'); s.value = '30'; s.dispatchEvent(new Event('change')); }})()",
        ('a pick is kept', "anotherim.store.settings.get('notify_throttle') === '30'"),
        ('the select sits on the row, inside the card', f"(() => {{ const s = {NOTICES}.querySelector('select[data-group=notify-throttle]').getBoundingClientRect(); const c = {NOTICES}.querySelector('.card.notices').getBoundingClientRect(); return s.width > 0 && s.right <= c.right && s.left >= c.left; }})()"),
    ], '&tray', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    (f'settings notification sound{suffix}', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        f"{NOTICES}.querySelector('.notify-sound').click()",
        ('Off and the six sounds, each sound with its play button, inside the card', f"(() => {{ const c = {NOTICES}.querySelector('.card.notices').getBoundingClientRect(); const rows = [...{NOTICES}.querySelectorAll('.sound-choice')]; return rows.map((r) => r.dataset.sound).join('|') === 'off|rising-pair|soft-pop|chime|bell|click|drop' && rows.slice(1).every((r) => {{ const b = r.querySelector('.play').getBoundingClientRect(); return b.width > 0 && b.right <= c.right && !!r.querySelector('.play svg'); }}) && !rows[0].querySelector('.play'); }})()"),
        f"{NOTICES}.querySelector('.sound-choice[data-sound=chime] .pick').click()",
        ('a pick is kept and shown on the row', f"anotherim.store.settings.get('notify_sound_name') === 'chime' && {NOTICES}.querySelector('.notify-sound').textContent.includes('Chime')"),
        f"{NOTICES}.querySelector('.sound-choice[data-sound=off] .pick').click()",
        ('Off is the sound switched off, said on the row', f"anotherim.store.settings.get('notify_sound') === '0' && {NOTICES}.querySelector('.notify-sound .sub').textContent.trim() === 'Off'"),
    ], '&tray', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    (f'settings notifications phone{suffix}', 360, 760, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        f"{NOTICES}.querySelector('.notify-sound').click()",
        ('the card and its sound list fit the phone', f"(() => {{ const c = {NOTICES}.querySelector('.card.notices').getBoundingClientRect(); return c.right <= innerWidth + 0.5 && [...{NOTICES}.querySelectorAll('.sound-choice .play')].every((b) => b.getBoundingClientRect().right <= c.right + 0.5); }})()"),
    ], '&tray', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    (f'settings search notifications{suffix}', 1440, 960, [
        "anotherim.store.ui.open('preferences')",
        f"(() => {{ const i = {PREFS}.querySelector('input.search'); i.value = 'combine'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the search finds Combine notifications on Calls and notifications', f"(() => {{ const g = [...{PREFS}.querySelectorAll('.result-group')].filter((x) => !x.classList.contains('search-miss')); return g.length === 1 && g[0].dataset.section === 'notifications' && !!g[0].querySelector('select[data-group=notify-throttle]'); }})()"),
    ], '&tray', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
]

# No third party picked for the reader (the egress audit of 2026-11-12, L4,
# L5): the gms build's delivery step offers Google, staying connected and a
# push app, over the mock's stand-in (`?gms`, `?gms=chosen`); a browser's push
# is a switch of its own naming the vendor, off until turned on. WebKitGTK has
# no PushManager, so the browser's scene stands the push state in.
DLV = sheet('aim-delivery-sheet')
PUSH_STANDIN = ("(() => { const p = anotherim.store.feature('push', () => null); "
                "Object.defineProperty(p, 'state', { value: { ...p.state, permission: 'granted', enabled: false, vendor: 'Google' }, configurable: true }); "
                "return anotherim.store.feature('delivery', () => null).refresh(); })()")
for _theme in ('night', 'day'):
    for _w, _phone in ((1100, ''), (380, ' phone')):
        SCREENS.append((f'delivery gms choice{_phone} {_theme}', _w, 760, [
            "anotherim.store.ui.open('delivery', {})",
            ('three ways, Google named with what it sees, none picked', f"(() => {{ const r = {DLV}; return r.querySelector('.use-google')?.textContent.replace(/\\s+/g, ' ').includes('Google sees when messages arrive, not what they say.') && r.querySelector('.stay-connected-choice')?.textContent.includes('Uses more battery.') && r.querySelector('a.get-distributor')?.textContent.trim() === 'Install a push app' && !r.querySelector('.card.background') && !r.querySelector('.vendor-push'); }})()"),
            ('nothing wider than the window', f"[...{DLV}.querySelectorAll('.card')].every((c) => c.getBoundingClientRect().right <= innerWidth + 1)"),
        ], '&gms', None, _theme))
    SCREENS.append((f'delivery gms chosen {_theme}', 1100, 760, [
        "anotherim.store.ui.open('delivery', {})",
        ('Google picked: its switch, on, to turn it off again', f"(() => {{ const b = {DLV}.querySelector('.vendor-push'); return b?.getAttribute('aria-checked') === 'true' && b.closest('.row').textContent.includes('Push through Google'); }})()"),
        f"{DLV}.querySelector('.vendor-push').click()",
        ('turned off: the three ways again', f"!!{DLV}.querySelector('.use-google') && !{DLV}.querySelector('.vendor-push')"),
    ], '&gms=chosen', None, _theme))
    SCREENS.append((f'settings notifications gms {_theme}', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        ('Push through Google, on, changed here later', f"(() => {{ const b = {PREFS}.querySelector('.notices .vendor-push'); return b?.getAttribute('aria-checked') === 'true' && b.closest('.row').textContent.includes('Google sees when messages arrive'); }})()"),
    ], '&gms=chosen', None, _theme))
    SCREENS.append((f'delivery browser push switch {_theme}', 1100, 760, [
        PUSH_STANDIN,
        "anotherim.store.ui.open('delivery', {})",
        ('the vendor named, the switch off with notifications allowed', f"(() => {{ const b = {DLV}.querySelector('.vendor-push'); return b?.getAttribute('aria-checked') === 'false' && b.closest('.row').textContent.includes('Push through Google') && b.closest('.row').textContent.includes('Google sees when messages arrive'); }})()"),
        "anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences', { section: 'notifications' })",
        ('Settings: notifications allowed and greyed, push its own switch, off', f"(() => {{ const r = {PREFS}; const a = r.querySelector('.notices .notify-permission'); const v = r.querySelector('.notices .vendor-push'); return a?.getAttribute('aria-checked') === 'true' && v?.getAttribute('aria-checked') === 'false'; }})()"),
    ], '', None, _theme))

# Our own voice note's play button: a disc in the bubble's words colour that
# stands off the bubble, its glyph in the bubble's colour on it, as the bar
# and the time read (#134: Night's disc was the bubble's own blue; the
# user's screenshot of 2026-10-05 was white on white), playing too, in Day
# and in Night, on a desktop and a phone. Flipped to our own and read in one
# go: the feed redraws a row from the store when anything moves.
OWN_VOICE = f"{ROWS}.find((r) => r.shadowRoot.querySelector('aim-voice-note'))"
OWN_VOICE_READS = ("(() => {{ const r = " + OWN_VOICE + "; r.message = {{ ...r.message, is_outgoing: true }}; r.performUpdate(); "
                   "const v = r.shadowRoot.querySelector('aim-voice-note'); v.playing = {playing}; v.performUpdate(); "
                   "const p = v.shadowRoot.querySelector('.play'); const P = window.__pal; const disc = P.css(p, 'background-color'); "
                   "const bubble = P.css(r.shadowRoot.querySelector('.bubble'), 'background-color'); "
                   "return !!r.shadowRoot.querySelector('.row--own') && p.querySelector('svg') && P.cr(disc, bubble) >= 3 && P.cr(P.css(p, 'color'), disc) >= 3; }})()")
for _theme in ('day', 'night'):
    for _phone, _w in (('', 1100), (' phone', 380)):
        SCREENS.append((f'own voice note{_phone} {_theme}', _w, 720, [
            PAL_JS,
            OPEN_PAVEL,
            f"{OWN_VOICE}.scrollIntoView({{ block: 'center' }})",
            ('playing, the pause stands off its disc and the disc off the bubble', OWN_VOICE_READS.format(playing='true')),
            ('stopped, the play does too', OWN_VOICE_READS.format(playing='false')),
        ], '', None, _theme))

# Every select is drawn in the page's colours, not the GTK theme's (which put
# light words on a white box in Night): the Calls page holds several, some in
# components of their own.
for _theme in ('night', 'day'):
    SCREENS.append((f'selects in the theme {_theme}', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'calls' })",
        ('every select is the page\'s, words apart from its box, with its chevron and room for it', "(() => { const all = []; const walk = (r) => { r.querySelectorAll('select').forEach((s) => all.push(s)); r.querySelectorAll('*').forEach((e) => e.shadowRoot && walk(e.shadowRoot)); }; walk(document); const field = getComputedStyle(document.documentElement).getPropertyValue('--field').trim(); return all.length > 0 && all.every((s) => { const cs = getComputedStyle(s); return (cs.webkitAppearance || cs.appearance) === 'none' && cs.color !== cs.backgroundColor && cs.backgroundImage.startsWith('url(') && parseFloat(cs.paddingRight) >= 24; }); })()"),
        ('and the document says which scheme the engine draws its own parts in', f"getComputedStyle(document.documentElement).colorScheme === '{'dark' if _theme == 'night' else 'light'}'"),
    ], '', None, _theme))

# The tray's two settings (the user, 2026-10-12), over the mock's stand-in
# tray, side by side on the Notifications page since the review of
# 2026-10-27: "Show icon in the tray" where the system can show one, on by
# default and gone where it cannot, right above "Stay connected when
# closed", free while the icon is shown and greyed with its reason
# otherwise; and "Filter muted chats on the server" on the same card.
TRAY_ICON = f"{PREFS}.querySelector('.notices .tray-icon')"
SCREENS += [
    ('settings tray', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        ('"Show icon in the tray" is offered, on, right above "Stay connected when closed"', f"{TRAY_ICON}?.getAttribute('aria-checked') === 'true' && !!{TRAY_ICON}.closest('.row').nextElementSibling.querySelector('.stay-connected')"),
        ('"Stay connected when closed" can be turned on', f"!!{STAY} && !{STAY}.disabled && {STAY}.getAttribute('aria-checked') === 'false'"),
        f"{STAY}.click()",
        ('and is', f"{STAY}.getAttribute('aria-checked') === 'true'"),
        f"{TRAY_ICON}.click()",
        ('the icon off', f"{TRAY_ICON}.getAttribute('aria-checked') === 'false'"),
        ('greys "Stay connected when closed", saying where the icon is turned on', f"{STAY}.disabled && {STAY}.getAttribute('aria-checked') === 'false' && {STAY}.closest('.row').textContent.includes('Show icon in the tray')"),
        ('"Filter muted chats on the server" is on this card', f"!!{PREFS}.querySelector('.notices .server-mute-lists')"),
        "anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences', { section: 'appearance' })",
        ('no tray or muted-chats rows on Appearance', f"!{PREFS}.querySelector('.tray-icon, .server-mute-lists')"),
    ], '&tray', None, 'day'),
    ('settings tray icon', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'notifications' })",
        f"{TRAY_ICON}.scrollIntoView({{ block: 'center' }})",
        ('beside "Stay connected when closed", on', f"{TRAY_ICON}.getAttribute('aria-checked') === 'true'"),
    ], '&tray', None, 'night'),
    ('settings no tray', 1440, 960, [
        "anotherim.store.ui.closeAll(); anotherim.store.ui.open('preferences', { section: 'notifications' })",
        ('no "Show icon in the tray" where the system has no tray', f"{PREFS}.querySelector('.nav-item[aria-current=\"page\"]').dataset.section === 'notifications' && !{PREFS}.querySelector('.tray-icon')"),
        ('"Stay connected when closed" greyed, and why', f"{STAY}.disabled && {PREFS}.querySelector('.notices').textContent.includes('This desktop has no tray')"),
    ], '&tray=none', None, 'day'),
]

# The Linux window drawn as libadwaita's (styles/app.css, data-csd-frame;
# the user, 2026-10-10: "compare with nautilus -- nautilus has shadows and
# rounded borders"). The mock has no shell to say the window floats, so the
# root is marked as state/window-frame.ts marks it; then the body is the
# window, inset for the shadow, rounded, and WebKitGTK makes it the
# containing block of the overlays' fixed boxes inside their shadow roots,
# so a menu's scrim is the window and not the margin.
CSD_FRAME = ("(() => { const r = document.documentElement; r.setAttribute('data-csd-frame', ''); "
             "r.style.setProperty('--csd-inset', '28px'); r.style.setProperty('--csd-grip', '10px'); r.style.setProperty('--csd-k', '1'); })()")
BODY_RECT = "document.body.getBoundingClientRect()"
SCREENS += [
    ('csd frame', 1100, 720, [
        CSD_FRAME,
        ('the body is the window, 28px in from every edge',
         f"(() => {{ const b = {BODY_RECT}; return b.left === 28 && b.top === 28 && b.right === innerWidth - 28 && b.bottom === innerHeight - 28; }})()"),
        ('rounded at 12px', "getComputedStyle(document.body).borderTopLeftRadius === '12px' && getComputedStyle(document.body).borderBottomRightRadius === '12px'"),
        ('with a shadow, on a clear page', "getComputedStyle(document.body).boxShadow.includes('rgba') && getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)'"),
        ('and a hairline inside the edge', "getComputedStyle(document.body, '::before').boxShadow.includes('inset')"),
        # A selection dragged out of the window painted a dark strip over the
        # margin under it until cleared (the user, 2026-10-16): it ends in the
        # body now, the root being unselectable. Broadway has no mouse, so the
        # page matches (pointer: coarse) here and the rule is read, not applied.
        ('a mouse selection cannot end in the margin',
         "[...document.styleSheets].flatMap((s) => [...s.cssRules]).some((r) => r.media && r.media.mediaText.includes('not all and (pointer: coarse)')"
         " && [...r.cssRules].some((x) => x.selectorText === 'html[data-csd-frame]' && x.cssText.includes('user-select: none'))"
         " && [...r.cssRules].some((x) => x.selectorText === 'html[data-csd-frame] body' && x.cssText.includes('user-select: text')))"),
        f"{LIST}.querySelectorAll('li button')[0].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 1060, clientY: 690}}))",
        ('a fixed scrim fills the window, not the margin',
         f"(() => {{ const s = [...{OVERLAYS}.querySelectorAll('*')].find((e) => getComputedStyle(e).position === 'fixed'); if (!s) return false; const r = s.getBoundingClientRect(), b = {BODY_RECT}; return Math.abs(r.left - b.left) < 1 && Math.abs(r.top - b.top) < 1 && Math.abs(r.right - b.right) < 1 && Math.abs(r.bottom - b.bottom) < 1; }})()"),
        ('the menu opened at the corner stays inside the window',
         f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(), b = {BODY_RECT}; return m.left >= b.left && m.top >= b.top && m.right <= b.right && m.bottom <= b.bottom; }})()"),
    ]),
]

# The same window maximised, full screen or tiled, and its floating frame
# in Day too: the shell declares the margin to the compositor as the
# window's frame extents while the frame is drawn and none otherwise
# (src-tauri/src/frame_logic.rs frame_extents; the user, 2026-10-26: a big
# frame round the window under Blur my Shell), so the page leaves exactly
# that margin -- 28px floating, none at all when square -- and the window
# the compositor blurs, snaps and shows is the body.
CSD_SQUARE = ("(() => { const r = document.documentElement; r.setAttribute('data-csd', ''); r.removeAttribute('data-csd-frame'); "
              "for (const p of ['--csd-inset', '--csd-grip', '--csd-k']) r.style.removeProperty(p); r.style.setProperty('--csd-bar', 'flex'); })()")


def csd_window_screens(theme):
    return [
        (f'csd frame {theme}', 1100, 720, [
            CSD_FRAME,
            ('the body is the window, 28px in from every edge, the margin the shell declares',
             f"(() => {{ const b = {BODY_RECT}; return b.left === 28 && b.top === 28 && b.right === innerWidth - 28 && b.bottom === innerHeight - 28; }})()"),
            ('rounded, with a shadow and a hairline, on a clear page',
             "getComputedStyle(document.body).borderTopLeftRadius === '12px' && getComputedStyle(document.body).boxShadow.includes('rgba')"
             " && getComputedStyle(document.body, '::before').boxShadow.includes('inset') && getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)'"),
        ], '', None, theme),
        (f'csd maximised {theme}', 1100, 720, [
            CSD_SQUARE,
            ('the body fills the window: no margin, as the shell declares none',
             f"(() => {{ const b = {BODY_RECT}; return b.left === 0 && b.top === 0 && b.right === innerWidth && b.bottom === innerHeight; }})()"),
            ('square, with no shadow and no hairline',
             "getComputedStyle(document.body).borderTopLeftRadius === '0px' && getComputedStyle(document.body).boxShadow === 'none'"
             " && getComputedStyle(document.body, '::before').content === 'none'"),
            ('the page paints its own ground, nothing clear round it',
             "getComputedStyle(document.documentElement).backgroundColor !== 'rgba(0, 0, 0, 0)' && getComputedStyle(document.documentElement).paddingTop === '0px'"),
        ], '', None, theme),
    ]


SCREENS += csd_window_screens('night') + csd_window_screens('day')

# The chat header with the app's own title bar (window-frame.ts marks the
# root so; the mock has no shell to say it): the contact's button takes the
# bar up to the tools (the user, 2026-10-12: "let to open contact info not
# only with clicking on exact chat name but in whole header.. but we need to
# leave few pixels for movement of window"), and a strip above and below it
# is still the bar's, to drag the window by.
CSD_BAR = ("(() => { const r = document.documentElement; r.setAttribute('data-csd', ''); "
           "r.style.setProperty('--csd-bar', 'flex'); })()")
WHO = f"{CHAT}.querySelector('header .who-button')"
HEADER = f"{CHAT}.querySelector('header')"
SCREENS += [
    ('header csd', 1100, 720, [
        CSD_BAR,
        OPEN_PAVEL,
        ('the contact button reaches the tools',
         f"(() => {{ const w = {WHO}.getBoundingClientRect(), t = {CHAT}.querySelector('header .tools').getBoundingClientRect(); return t.left - w.right >= 2 && t.left - w.right <= 12; }})()"),
        ('a strip above and below it is the bar, to drag by',
         f"(() => {{ const w = {WHO}.getBoundingClientRect(), h = {HEADER}.getBoundingClientRect(); const x = w.left + w.width / 2; "
         f"const top = {CHAT}.elementFromPoint(x, h.top + 1), bottom = {CHAT}.elementFromPoint(x, h.bottom - 2); "
         f"return w.top - h.top >= 3 && h.bottom - w.bottom >= 3 && top === {HEADER} && bottom === {HEADER} && top.hasAttribute('data-window-drag'); }})()"),
        ('the bar is as tall as ever', f"Math.round({HEADER}.getBoundingClientRect().height) <= 53"),
        # The list's account button likewise (the user, 2026-10-12: "it
        # should be clickable along full width. now clickable only in
        # nickname"): from the window buttons to the gear left of the search glass (the "…" 2026-10-27, the gear 2026-11-01).
        ('the account button reaches the gear, the search glass right after it',
         f"(() => {{ const m = {LIST}.querySelector('.title .me').getBoundingClientRect(), d = {LIST}.querySelector('.title .settings').getBoundingClientRect(), f = {LIST}.querySelector('.title .find').getBoundingClientRect(); return d.left - m.right >= 0 && d.left - m.right <= 12 && f.left - d.right >= 0 && f.left - d.right <= 12; }})()"),
        ('and leaves a strip above and below it to drag by',
         f"(() => {{ const m = {LIST}.querySelector('.title .me').getBoundingClientRect(), h = {LIST}.querySelector('header').getBoundingClientRect(); return m.top - h.top >= 3 && h.bottom - m.bottom >= 3; }})()"),
    ]),
]

# The account menu from the account row (account-menu.ts; the user,
# 2026-10-12: "Reference is telegram ... So we have account selector and
# then Add account. After that: Set status; My profile; Saved messages;
# Contacts; Settings ... maybe we even need "More" burger dot menu"; Saved
# messages left it for My profile's Open chat on 2026-10-27 and came back,
# an entry alone, on 2026-10-29): every
# account with its dot and its status, then the rest; More in its place.
# Then Connection info's tabs, the account's page (from Settings, Accounts:
# Account settings left every menu on 2026-10-27) and Service discovery, in
# Night and in Day.
MENU = f"{OVERLAYS}.querySelector('.menu')"
SI = f"{OVERLAYS}.querySelector('aim-server-info').shadowRoot"
def account_screens(theme):
    return [
        # A click (the user, 2026-11-05: 'In the left click menu to the
        # account only stays what we have now from "Set status" to "Service
        # discovery"'), Calls above Contacts; with one account no Change
        # account › either, so nothing wears ›.
        (f'account menu {theme}', 1100, 720, [
            f"{LIST}.querySelector('.title .me').click()",
            ('Set status through Service discovery with Calls above Contacts, and nothing else with one account', f"(() => {{ const k = [...{MENU}.children].filter((c) => c.matches('button.item, .sep')).map((c) => c.matches('.sep') ? '-' : (c.querySelector('.label .line1') || c.querySelector('.label')).textContent.trim()); return k.join('|') === 'Set status…|My profile|Saved messages|Calls|Contacts|Bookmarks|Stickers|Service discovery'; }})()"),
            ('Service discovery wears the glass', f"[...{MENU}.querySelectorAll('button.item')].find((x) => x.querySelector('.label').textContent.trim() === 'Service discovery').querySelector('.icon-slot [data-icon]').dataset.icon === 'search'"),
            ('no account, no Night mode, nothing wears ›', f"!{MENU}.querySelector('.icon-slot aim-avatar') && {MENU}.querySelectorAll('.more-mark svg').length === 0 && ![...{MENU}.querySelectorAll('button.item .label')].some((l) => l.textContent.trim() === 'Night mode')"),
            ('Stickers wears the sticker glyph', f"[...{MENU}.querySelectorAll('button.item')].find((x) => x.querySelector('.label').textContent.trim() === 'Stickers').querySelector('.icon-slot [data-icon]').dataset.icon === 'sticker'"),
            ('My profile wears one person, Saved messages a bookmark, Calls the telephone, Contacts two', f"(() => {{ const b = [...{MENU}.querySelectorAll('button.item')]; const of = (l) => b.find((x) => x.querySelector('.label').textContent.trim() === l).querySelector('.icon-slot [data-icon]').dataset.icon; return of('My profile') === 'person' && of('Saved messages') === 'bookmark' && of('Calls') === 'call' && of('Contacts') === 'group'; }})()"),
            ('the menu stays on screen', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
            f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Service discovery').click()",
            "",
            ('Service discovery opens on the server', f"{DISCO}.querySelector('input.target').value === 'another.im'"),
        ], '', None, theme),
        # A right-click (the context-menu key, a long press): the accounts and
        # Add an account; the account's XML console, Disconnect, Log out; the
        # app's own items; the list's view checks (2026-11-05).
        (f'account menu aux {theme}', 1100, 720, [
            f"{LIST}.querySelector('.title .me').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
            ('the account first, with its picture, dot and status, ticked', f"(() => {{ const b = {MENU}.querySelector('button.item'); return !!b.querySelector('.icon-slot aim-avatar') && !!b.querySelector('.icon-slot .dot') && b.querySelector('.line2').textContent.trim().length > 0 && !!b.querySelector('.checked'); }})()"),
            ('then Add an account; a line, XML console, Disconnect, Log out; a line, Settings; a line, Show tags and Sort by name last', f"(() => {{ const k = [...{MENU}.children].filter((c) => c.matches('button.item, .sep')).map((c) => c.matches('.sep') ? '-' : (c.querySelector('.label .line1') || c.querySelector('.label')).textContent.trim()); const i = k.indexOf('Add an account…'); return i >= 1 && k.slice(i, i + 7).join('|') === 'Add an account…|-|XML console|Disconnect|Log out…|-|Settings' && k.slice(-3).join('|') === '-|Show tags|Sort by name'; }})()"),
            ('Show tags and Sort by name are switches, Show tags ticked with the tag bar out', f"(() => {{ const b = [...{MENU}.querySelectorAll('button.item')]; const of = (l) => b.find((x) => x.querySelector('.label').textContent.trim() === l); return of('Show tags').getAttribute('role') === 'menuitemcheckbox' && of('Sort by name').getAttribute('role') === 'menuitemcheckbox' && of('Show tags').getAttribute('aria-checked') === String(anotherim.store.settings.get('ui_tags_bar', '1') !== '0'); }})()"),
            ('Log out is the danger one', f"[...{MENU}.querySelectorAll('button.item')].find((x) => x.querySelector('.label').textContent.trim() === 'Log out…').classList.contains('danger')"),
            ('the menu stays on screen', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
        ], '', None, theme),
        # The gear left of the search glass, the "…" until 2026-11-01 (the
        # user: 'the "..." change to gearbox icon which should open settings
        # because except settings there is nothing'): Settings, no menu.
        (f'settings gear {theme}', 1100, 720, [
            ('the gear is named Settings and opens no menu', f"(() => {{ const b = {LIST}.querySelector('.title .settings'); return !!b && b.getAttribute('title') === 'Settings' && b.querySelector('.sr-only').textContent.trim() === 'Settings' && !b.hasAttribute('aria-haspopup') && b.querySelector('[data-icon]').dataset.icon === 'settings' && !{LIST}.querySelector('.title .app-menu'); }})()"),
            f"{LIST}.querySelector('.title .settings').click()",
            "",
            ('a click opens Settings, no menu', f"!{MENU} && anotherim.store.ui.state.sheets.at(-1)?.kind === 'preferences' && !!{OVERLAYS}.querySelector('aim-preferences')"),
        ], '', None, theme),
        # Stickers left Settings' Appearance for here (2026-10-27).
        (f'account menu stickers {theme}', 1100, 720, [
            f"{LIST}.querySelector('.title .me').click()",
            f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Stickers').click()",
            "",
            ("the account menu's Stickers opens the account's sticker packs", f"(() => {{ const s = {OVERLAYS}.querySelector('aim-sticker-packs-sheet'); return !!s && !!s.shadowRoot.querySelector('aim-sheet') && !{MENU}; }})()"),
        ], '', None, theme),
        (f'settings search stickers {theme}', 1440, 960, [
            "anotherim.store.ui.open('preferences', { section: 'appearance' })",
            ('Appearance keeps Show stickers, not the packs', f"!!{PREFS}.querySelector('.card.chat-look .show-stickers') && !{PREFS}.querySelector('.sticker-packs')"),
            f"(() => {{ const i = {PREFS}.querySelector('input.search'); i.value = 'stickers'; i.dispatchEvent(new Event('input')); }})()",
            "",
            ("the search still finds the packs, under Account settings", f"(() => {{ const r = {PREFS}.querySelector('.account-results .sticker-packs'); return !!r && !r.closest('.search-miss'); }})()"),
        ], '&tray', None, theme),
        (f'account menu stickers phone {theme}', 360, 760, [
            f"{LIST}.querySelector('.title .me').click()",
            ('the menu with Stickers fits the phone', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0 && r.bottom <= innerHeight && [...{MENU}.querySelectorAll('button.item .label')].some((l) => l.textContent.trim() === 'Stickers'); }})()"),
        ], '', None, theme),
        (f'stickers phone {theme}', 360, 760, [
            f"{LIST}.querySelector('.title .me').click()",
            f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Stickers').click()",
            "",
            ('the packs over the whole phone, nothing sideways', f"(() => {{ const s = {OVERLAYS}.querySelector('aim-sticker-packs-sheet'); const b = s && s.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return !!b && b.scrollWidth <= b.clientWidth + 1; }})()"),
        ], '', None, theme),
        (f'connection info {theme}', 1100, 800, [
            "anotherim.store.ui.open('server-info', { acc: 'ann@another.im' })",
            # One page, no tabs, since 2026-10-19 ("in the Connection info there shouldn't be any tabs").
            ('one page, no tabs', f"{SI}.querySelectorAll('.tab').length === 0"),
            ('the connection, the server, the XEP checklist, upload, push, contacts, our caps and the features, in that order', f"[...{SI}.querySelectorAll('.card')].map((c) => c.classList[1]).join() === 'connection,server,xeps,upload,push,contacts,caps,features' && {SI}.querySelectorAll('.xep').length > 10"),
        ], '', None, theme),
        (f'connection info xeps {theme}', 1100, 800, [
            "anotherim.store.ui.open('server-info', { acc: 'ann@another.im' })",
            ('the checklist with HTTP upload under it', f"{SI}.querySelectorAll('.xep').length > 10 && !!{SI}.querySelector('.card.upload .max-size')"),
        ], '', None, theme),
        # The Notifications tab went (its delivery check to Settings, Notifications; the push state to the account's page): the server's push is a card.
        (f'connection info push {theme}', 1100, 800, [
            "anotherim.store.ui.open('server-info', { acc: 'ann@another.im' })",
            ("the server's push, supported with its targets, and no delivery check here", f"(() => {{ const p = {SI}.querySelector('.card.push'); const t = p.textContent.replace(/\\s+/g, ' '); return t.includes('Supported Yes') && t.includes('Registered targets 1') && !{SI}.querySelector('.row.delivery'); }})()"),
        ], '', None, theme),
        (f'account page {theme}', 1440, 960, [
            "anotherim.store.ui.open('preferences', { section: 'accounts' })",
            f"{ACCT_ROW('ann@another.im')}.click()",
            "",
            ("the account's page from Settings, Accounts: its address, Account first, then Password on the server, push, blocked contacts, the danger zone last", f"(() => {{ const p = {ACCT}; const f = p.querySelector('aim-account-fields').shadowRoot; const k = [...f.querySelectorAll('.settings > .card, .settings > slot')].map((c) => c.tagName === 'SLOT' ? 'slot' : c.classList[1]); return p.querySelector('.account-jid').textContent === 'ann@another.im' && k[0] === 'account' && k[1] === 'change-password' && k[2] === 'slot' && k[3] === 'blocked' && k.at(-1) === 'danger' && !!p.querySelector('aim-account-fields > aim-account-push'); }})()"),
            ('a sheet no wider than its 640px, in the window', f"(() => {{ const c = {ACCT}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return c.width <= 641 && c.left >= 0 && c.right <= innerWidth; }})()"),
        ], '&tray', None, theme),
        # A right-click on an account in the switcher: no menu of its own where
        # no windows can be opened (Account settings left it on 2026-10-27), so
        # it only closes the switcher, as one anywhere else on the scrim.
        (f'account menu aux account {theme}', 1100, 720, [
            f"{LIST}.querySelector('.title .me').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
            f"{MENU}.querySelector('button.item').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
            "",
            ("the account has no menu of its own: the right-click closes the switcher", f"!{MENU}"),
            ("and opens nothing: no account page, no sheet", f"!{OVERLAYS}.querySelector('aim-account-page') && anotherim.store.ui.state.sheets.length === 0"),
        ], '', None, theme),
        (f'settings search account {theme}', 1440, 960, [
            "anotherim.store.ui.open('preferences')",
            f"(() => {{ const i = {PREFS}.querySelector('input.search'); i.value = 'blocked'; i.dispatchEvent(new Event('input')); }})()",
            "",
            ("Settings' search still finds Blocked contacts, under Account settings, named with the account", f"(() => {{ const r = {PREFS}.querySelector('.account-results .account-link--blocked'); const g = {PREFS}.querySelector('.account-results'); return !!r && !r.closest('.search-miss') && g.querySelector('.group-title').textContent.trim() === 'Account settings'; }})()"),
            f"{PREFS}.querySelector('.account-results .account-link--blocked').click()",
            "",
            ('and opens the account page over the search, at Blocked contacts', f"(() => {{ const p = {ACCT}; const c = p && p.querySelector('aim-account-fields').shadowRoot.querySelector('.card.blocked'); const r = c && c.getBoundingClientRect(); return !!r && r.top >= 0 && r.top < innerHeight && !!{OVERLAYS}.querySelector('aim-preferences'); }})()"),
        ], '&tray', None, theme),
        (f'service discovery {theme}', 1100, 800, [
            "anotherim.store.ui.open('disco', { acc: 'ann@another.im', jid: 'another.im' })",
            # The identity in one line on top, then the gateways and the services; the commands and the server's own nodes behind Commands in the bar (2026-10-25).
            ('the server: one identity line, its gateways, its services in words, nothing else', f"{DISCO}.querySelector('.identity .who').textContent.trim() === 'Chat server · ejabberd' && [...{DISCO}.querySelectorAll('.card')].map((c) => c.classList[1]).join() === 'gateways,items' && [...{DISCO}.querySelectorAll('.row.item .title')].map((t) => t.textContent).join('|') === 'Group chats|People directory' && !{DISCO}.textContent.includes('Announcements')"),
            ('no namespace on the first screen: Features (n), folded', f"!{DISCO}.querySelector('.ns') && /^Features \\(\\d+\\)$/.test({DISCO}.querySelector('.features-toggle').textContent.trim()) && {DISCO}.querySelector('.features-toggle').getAttribute('aria-expanded') === 'false'"),
            ('Commands in the bar at the bottom, on the left', f"(() => {{ const b = {DISCO}.querySelector('.commands-open'); const bar = {DISCO}.querySelector('aim-sheet').shadowRoot.querySelector('.actions').getBoundingClientRect(); const r = b.getBoundingClientRect(); return !b.disabled && b.textContent.trim() === 'Commands' && r.top >= bar.top && r.left - bar.left < 40; }})()"),
            ('the address queried is a field: the server', f"{DISCO}.querySelector('input.target').value === 'another.im'"),
            f"{DISCO}.querySelector('.row.gateway[data-kind=telegram] .look').click()",
            ('down into Telegram, the field following, with Back', f"{DISCO}.querySelector('.here').textContent.trim() === 'Telegram' && {DISCO}.querySelector('input.target').value === 'telegram.another.im' && !!{DISCO}.querySelector('.back')"),
            f"(() => {{ const i = {DISCO}.querySelector('input.target'); i.value = 'not an address'; i.dispatchEvent(new Event('input')); }})()",
            f"{DISCO}.querySelector('.go').click()",
            ('a bad address says so in one line, the level staying', f"{DISCO}.querySelector('.go-error').textContent === 'That is not an address.' && {DISCO}.querySelector('.here').textContent.trim() === 'Telegram'"),
            f"(() => {{ const i = {DISCO}.querySelector('input.target'); i.value = 'conference.another.im'; i.dispatchEvent(new Event('input')); }})()",
            f"{DISCO}.querySelector('.go').click()",
            ('another address typed is queried and shown', f"!{DISCO}.querySelector('.go-error') && {DISCO}.querySelector('input.target').value === 'conference.another.im' && {DISCO}.querySelector('.identity .who').textContent.trim() === 'Group chats · Chatrooms'"),
        ], '', None, theme),
        (f'service discovery commands {theme}', 1100, 800, [
            "anotherim.store.ui.open('disco', { acc: 'ann@another.im', jid: 'another.im' })",
            "",
            f"{DISCO}.querySelector('.commands-open').click()",
            "",
            ('a page of its own: the commands, then the server nodes, Back in the header', f"{DISCO}.querySelector('aim-sheet').getAttribute('heading') === 'Commands' && [...{DISCO}.querySelectorAll('.row.command .title')].map((t) => t.textContent).join('|') === 'Get list of online users|Ping|Send announcement to all users' && [...{DISCO}.querySelectorAll('.row.node-item .title')].map((t) => t.textContent).join('|') === 'API Commands|Announcements|Configuration' && !!{DISCO}.querySelector('.back')"),
        ], '', None, theme),
    ]
SCREENS += account_screens('night') + account_screens('day')

# The chat with oneself as a contact's chat (the user, 2026-10-27: "rename
# "Saved messages" - let it look like just like self raw contact. but the
# "Saved messages" button should still point to self contact; Saved
# messages button should be removed and moved to "Open chat" in My
# profile"), and "in my profile please add my current online devices - like
# for other contacts": My profile's Online on, this device marked, its Open
# chat opening the chat with ourselves, which the list and the header draw
# with our name, our picture and our address; a contact's page has Open chat
# too. Since 2026-10-29 (the user: "the button in account menu should stay.
# It should open chat with myself. And in chat with myself, my status is
# missing now") the account menu's Saved messages opens that chat, and its
# header says our status under our name. Desktop and phone, Night and Day.
SELF_LI = f"{LIST}.querySelector('li[data-jid=\"ann@another.im\"]')"
OPEN_SELF = f"{CI}.querySelector('.tile.message').click()"
MY_PROFILE = "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })"
# My profile's Sessions card (own-sessions.ts).
SESS = f"{CI}.querySelector('aim-own-sessions').shadowRoot"
def self_contact_screens(theme):
    no_saved = ('no "Saved messages" in the list or the chat', f"!{LIST}.textContent.includes('Saved messages') && !{CHAT}.textContent.includes('Saved messages')")
    profile_checks = [
        ('My profile: Open chat, Encryption, More', f"[...{CI}.querySelectorAll('.tiles .tile')].map((x) => x.classList[1] + ':' + x.textContent.trim()).join() === 'message:Open chat,encryption:Encryption,more:More'"),
        ('Sessions lists our two online devices, this one first and marked', f"(() => {{ const d = [...{SESS}.querySelectorAll('.online li.session')]; return d.length === 2 && d[0].classList.contains('here') && d[0].querySelector('.here-chip').textContent.trim() === 'this device' && !d[1].querySelector('.here-chip'); }})()"),
        ('every session line fits', f"[...{SESS}.querySelectorAll('li.session')].every((l) => l.getBoundingClientRect().right <= innerWidth + 0.5)"),
        ('the tiles fit the width', f"{CI}.querySelector('.tiles').getBoundingClientRect().right <= innerWidth + 0.5"),
    ]
    header_checks = [
        ('the header is ours: our name, our status under it (no last seen), our address in its title, our picture, no bookmark', f"(() => {{ const h = {CHAT}.querySelector('header'); const l = h.querySelector('.subject.self-line'); return h.querySelector('.name').textContent.trim() !== 'Saved messages' && !!l && l.textContent.trim().length > 0 && !l.textContent.includes('Last seen') && l.title === 'ann@another.im' && !h.querySelector('.self-address') && !h.querySelector('aim-avatar').mark; }})()"),
    ]
    return [
        (f'self contact profile {theme}', 1100, 720, [
            MY_PROFILE,
            "",
            "",
            *profile_checks,
            f"{CI}.querySelector('aim-own-sessions').scrollIntoView({{ block: 'center' }})",
            "",
        ], '', None, theme),
        (f'self contact chat {theme}', 1100, 720, [
            MY_PROFILE,
            "",
            OPEN_SELF,
            "",
            "",
            ('Open chat opened the chat with ourselves and closed the page', f"anotherim.store.state.openChat === 'ann@another.im' && !{OVERLAYS}.querySelector('aim-contact-info')"),
            ('the list row is ours: our name, no bookmark', f"(() => {{ const l = {SELF_LI}; return !!l && l.querySelector('.name').textContent.trim() !== 'Saved messages' && !l.querySelector('aim-avatar').mark; }})()"),
            *header_checks,
            no_saved,
            # Never a stranger's, "ask first" or not: the server always delivers it (the user, 2026-10-31).
            "anotherim.store.settings.set('contacts_first', '1')",
            "",
            ('with "ask first" on, the composer stays and no presence gate stands in its place', f"!!{CHAT}.querySelector('aim-composer') && !{CHAT}.querySelector('aim-presence-gate')"),
            "anotherim.store.settings.set('contacts_first', '0')",
            "",
        ], '', None, theme),
        (f'self contact contact page {theme}', 1100, 720, [
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
            "",
            ('a contact\'s page has Open chat first', f"{CI}.querySelector('.tiles .tile').classList.contains('message') && {CI}.querySelector('.tiles .tile').textContent.trim() === 'Open chat'"),
            f"{CI}.querySelector('.tiles .tile.message').click()",
            "",
            ('and it opens the chat with them', "anotherim.store.state.openChat === 'pavel@another.im'"),
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
            "",
        ], '', None, theme),
        (f'self contact menu {theme}', 1100, 720, [
            f"{LIST}.querySelector('.title .me').click()",
            "",
            ('Saved messages right after My profile, with a bookmark', f"(() => {{ const k = [...{MENU}.querySelectorAll('button.item .label')].map((l) => (l.querySelector('.line1') || l).textContent.trim()); return k.indexOf('Saved messages') === k.indexOf('My profile') + 1 && [...{MENU}.querySelectorAll('button.item')].find((x) => x.querySelector('.label').textContent.trim() === 'Saved messages').querySelector('.icon-slot [data-icon]').dataset.icon === 'bookmark'; }})()"),
        ], '', None, theme),
        (f'self contact profile phone {theme}', 360, 720, [
            MY_PROFILE,
            "",
            "",
            *profile_checks,
            f"{CI}.querySelector('aim-own-sessions').scrollIntoView({{ block: 'center' }})",
            "",
        ], '', None, theme),
        (f'self contact chat phone {theme}', 360, 720, [
            MY_PROFILE,
            "",
            OPEN_SELF,
            "",
            "",
            *header_checks,
        ], '', None, theme),
        (f'self contact list phone {theme}', 360, 720, [
            "anotherim.store.api.messageSend('ann@another.im', 'ann@another.im', 'A note to myself')",
            "",
            "",
            ('the row is ours, among the chats, with no bookmark', f"(() => {{ const l = {SELF_LI}; return !!l && l.querySelector('.name').textContent.trim() !== 'Saved messages' && !l.querySelector('aim-avatar').mark && l.getBoundingClientRect().right <= innerWidth + 0.5; }})()"),
        ], '', None, theme),
        (f'self contact menu phone {theme}', 360, 720, [
            f"{LIST}.querySelector('.title .me').click()",
            "",
            ('Saved messages right after My profile, with a bookmark', f"(() => {{ const k = [...{MENU}.querySelectorAll('button.item .label')].map((l) => (l.querySelector('.line1') || l).textContent.trim()); return k.indexOf('Saved messages') === k.indexOf('My profile') + 1 && [...{MENU}.querySelectorAll('button.item')].find((x) => x.querySelector('.label').textContent.trim() === 'Saved messages').querySelector('.icon-slot [data-icon]').dataset.icon === 'bookmark'; }})()"),
            ('the menu stays on screen', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
        ], '', None, theme),
    ]
SCREENS += self_contact_screens('night') + self_contact_screens('day')

# Saved messages from the account menu opens the chat with ourselves, whose
# header says our status, the dot and the words, and follows a change at
# once (the user, 2026-10-29). Desktop and phone, Night and Day.
def saved_status_screens(theme):
    st = sheet('aim-presence-sheet')
    def set_status(emoji, text):
        return [
            "anotherim.store.ui.open('presence', { acc: 'ann@another.im' })",
            "",
            f"{st}.querySelector('.emoji[data-emoji=\"{emoji}\"]').click()",
            f"(() => {{ const i = {st}.querySelector('#presence-status'); i.value = '{text}'; i.dispatchEvent(new Event('input')); }})()",
            f"{st}.querySelector('form').dispatchEvent(new Event('submit', {{ cancelable: true }}))",
            "",
            "",
        ]
    line = f"{CHAT}.querySelector('header .subject.self-line')"
    out = []
    for name, w in (('', 1100), ('phone ', 360)):
        out.append((f'saved messages {name}status {theme}', w, 720, [
            *set_status('🌴', 'On vacation'),
            f"{LIST}.querySelector('.title .me').click()",
            "",
            f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Saved messages').click()",
            "",
            "",
            ('Saved messages opened the chat with ourselves', "anotherim.store.state.openChat === 'ann@another.im'"),
            ('our status under our name, the dot after the name', f"{line}.textContent.trim() === '🌴 On vacation' && !{line}.querySelector('.dot') && !!{CHAT}.querySelector('header .who .title > .name + .dot')"),
            ('the line fits the header', f"{line}.getBoundingClientRect().right <= innerWidth + 0.5"),
            *set_status('🎧', 'Recording'),
            ('a new status shows at once', f"{line}.textContent.trim() === '🎧 Recording'"),
        ], '', None, theme))
    return out
SCREENS += saved_status_screens('night') + saved_status_screens('day')

# Sessions in My profile (the user, 2026-10-27, for 0.7.8: "in App it should
# go as a button in my profile (or like we're seeing devices of our contact -
# but with more details and close button?)", then "For now just show active
# sessions in My profile"): the mock server speaks XEP-0494
# (mock/sessions.ts), so the card lists this tab and the phone online, the
# tablet waiting to reconnect, Gajim and a push registration signed in but
# not connected, read only; with the server's XEP-0494 off, the devices
# online from our presence, and a line saying so. Desktop and phone, Night
# and Day.
SESS_SHOW = f"{CI}.querySelector('aim-own-sessions').scrollIntoView({{ block: 'start' }})"
# Each session that is one of our OMEMO devices shows its key and its trust
# (the user, 2026-11-20: "the devices should have its omemo fprint (elegant
# way) and trust lock itself"): the mock's own device 771003 is labelled
# "another.im (Js)", as every another.im install is, and libtacky last saw it
# sending from the phone's resource, so the phone shows its first two groups
# and Accepted, this tab its own key and no trust, and the rest nothing.
def sessions_keys():
    row = f"{SESS}.querySelectorAll('.online li.session')"
    return [
        ('this device: the first two groups of its own key, each in its colour, and no trust', f"(() => {{ const r = {row}[0]; const g = [...r.querySelectorAll('.key-peek .groups span')]; return g.length === 2 && g[0].textContent === '05c0ffee' && getComputedStyle(g[0]).color !== getComputedStyle(g[1]).color && !r.querySelector('.trust'); }})()"),
        ('the phone: its device\'s key and its trust, the Encryption window\'s button', f"(() => {{ const r = {row}[1]; const b = r.querySelector('button.trust'); return r.querySelector('.key-peek .groups').textContent.includes('05b7e41c') && !!b && b.textContent.trim() === 'Accepted' && b.getAttribute('aria-haspopup') === 'menu'; }})()"),
        ('the phone names the encryption device it is, as the Encryption window does, and so does its trust button (RV18 L1)', f"(() => {{ const r = {row}[1]; const b = r.querySelector('button.trust'); return r.querySelector('.key-of')?.textContent === 'another.im (Js) #771003' && b.getAttribute('aria-label') === 'Trust for device another.im (Js) #771003: Accepted'; }})()"),
        ('no device answers to the tablet, Gajim or the push registration: nothing more', f"[...{SESS}.querySelectorAll('.signed-in li.session')].every((r) => !r.querySelector('.omemo'))"),
        ('the key line fits its row', f"[...{SESS}.querySelectorAll('.omemo')].every((o) => o.getBoundingClientRect().right <= o.closest('li').getBoundingClientRect().right + 0.5)"),
    ]
def sessions_screens(theme):
    keys = sessions_keys()
    listed = [
        ('this device first among the online ones, marked', f"(() => {{ const d = [...{SESS}.querySelectorAll('.online li.session')]; return d.length === 2 && d[0].classList.contains('here') && !d[1].classList.contains('here'); }})()"),
        ('the tablet waiting to reconnect, Gajim and a push registration signed in apart', f"(() => {{ const d = [...{SESS}.querySelectorAll('.signed-in li.session')]; return d.length === 3 && d[0].classList.contains('hibernated'); }})()"),
        ('the phone says its platform and address', f"{SESS}.querySelectorAll('.online li.session')[1].querySelector('.details').textContent.includes('203.0.113.7')"),
        ('nothing to end a session: the only buttons are the keys and their trust', f"[...{SESS}.querySelectorAll('button')].every((b) => b.matches('.key-peek, .trust')) && !{SESS}.querySelector('.unmanaged')"),
        *keys,
        ('every session line fits', f"[...{SESS}.querySelectorAll('li.session')].every((l) => l.getBoundingClientRect().right <= innerWidth + 0.5)"),
    ]
    unfold = f"{SESS}.querySelectorAll('.online li.session')[1].querySelector('.key-peek').click()"
    unfolded = [
        ('a tap shows the whole key, in its colours, in the row', f"(() => {{ const r = {SESS}.querySelectorAll('.online li.session')[1]; const f = r.querySelector('aim-fingerprint'); return !!f && f.colored && f.shadowRoot.querySelectorAll('.groups span').length === 8 && r.querySelector('.key-peek').getAttribute('aria-expanded') === 'true'; }})()"),
        ('the whole key fits the row', f"(() => {{ const r = {SESS}.querySelectorAll('.online li.session')[1]; const f = r.querySelector('aim-fingerprint'); return [...f.shadowRoot.querySelectorAll('.groups span')].every((g) => g.getBoundingClientRect().right <= r.getBoundingClientRect().right + 0.5); }})()"),
    ]
    return [
        (f'sessions {theme}', 1100, 720, [MY_PROFILE, "", "", *listed, SESS_SHOW, ""], '', None, theme),
        (f'sessions phone {theme}', 360, 720, [MY_PROFILE, "", "", *listed, SESS_SHOW, ""], '', None, theme),
        (f'sessions key open {theme}', 1100, 720, [MY_PROFILE, "", "", unfold, "", *unfolded, SESS_SHOW, ""], '', None, theme),
        (f'sessions key open phone {theme}', 360, 720, [MY_PROFILE, "", "", unfold, "", *unfolded, SESS_SHOW, ""], '', None, theme),
        (f'sessions unmanaged {theme}', 1100, 720, [
            "anotherim.backend.notify('mock', 'clientAccess', { on: 0 })", "",
            MY_PROFILE, "", "",
            ('our two online devices from our presence, this one marked', f"(() => {{ const d = [...{SESS}.querySelectorAll('.online li.session')]; return d.length === 2 && d[0].classList.contains('here') && !{SESS}.querySelector('.signed-in'); }})()"),
            ('and a line saying the server lists no sessions', f"{SESS}.querySelector('.unmanaged').textContent.includes(\"doesn't list sessions\")"),
            SESS_SHOW, "",
        ], '', None, theme),
        (f'sessions unmanaged phone {theme}', 360, 720, [
            "anotherim.backend.notify('mock', 'clientAccess', { on: 0 })", "",
            MY_PROFILE, "", "",
            ('the line saying so', f"!!{SESS}.querySelector('.unmanaged')"),
            SESS_SHOW, "",
        ], '', None, theme),
    ]
SCREENS += sessions_screens('night') + sessions_screens('day')

# The XML console docked in the main window (state/xml-console-dock.ts; the
# user, 2026-10-25: "it should attach a window like MUC member list. in
# Android it should be fullscreen but detachable/hideable"): opened from the
# aux account menu (a right-click on the account row, since 2026-11-05),
# a column at the right edge beside the room's Members;
# on a phone the whole window, and put away it records on behind the chip.
XMLC_DOCKED = f"{SHELL}.querySelector('aside.console aim-xml-console')"
XMLC_OVER = f"{SHELL}.querySelector('aim-xml-console:not([docked])')"
XMLC_CHIP = f"{SHELL}.querySelector('aim-xml-console-chip')"
OPEN_XMLC = [
    f"{LIST}.querySelector('.title .me').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
    f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim().startsWith('XML console')).click()",
]
def xml_console_screens(theme):
    return [
        (f'xml console docked {theme}', 1440, 900, [
            OPEN_ROOM,
            *OPEN_XMLC,
            '',
            '',
            ('a column at the right edge, after the Members column, the chat keeping its room', f"(() => {{ const c = {SHELL}.querySelector('aside.console').getBoundingClientRect(); const m = {SHELL}.querySelector('aside.details').getBoundingClientRect(); const v = {SHELL}.querySelector('aim-chat-view').getBoundingClientRect(); return Math.abs(c.right - innerWidth) <= 1 && Math.abs(m.right - c.left) <= 4 && c.width >= 320 && v.width >= 380 && c.top <= 1 && Math.abs(c.bottom - innerHeight) <= 1; }})()"),
            ('its edge to drag, a separator', f"{SHELL}.querySelector('aim-column-divider').getAttribute('role') === 'separator'"),
            ('the stream drawn in it', f"{XMLC_DOCKED}.shadowRoot.querySelectorAll('.entry').length >= 1"),
            ('Minimize, Stop and Open in a window in its header', f"(() => {{ const r = {XMLC_DOCKED}.shadowRoot; const sh = r.querySelector('aim-sheet'); return sh.hasAttribute('inline') && !!sh.shadowRoot.querySelector('header .x') && !!r.querySelector('button.stop') && !!r.querySelector('button.pop-out'); }})()"),
            ('no chip while it is on screen', f"{XMLC_CHIP}.hidden"),
        ], '', None, theme),
        (f'xml console hidden {theme}', 1440, 900, [
            OPEN_ROOM,
            *OPEN_XMLC,
            "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }))",
            '',
            ('Esc put the console away, the Members column staying', f"!{SHELL}.querySelector('aside.console') && !!{SHELL}.querySelector('aside.details')"),
            ('the chip says it records, inside the window', f"(() => {{ const c = {XMLC_CHIP}; const r = c.getBoundingClientRect(); return !c.hidden && r.width > 0 && r.right <= innerWidth && r.bottom <= innerHeight && /\\d/.test(c.shadowRoot.querySelector('.count').textContent); }})()"),
        ], '', None, theme),
        (f'xml console phone {theme}', 360, 780, [
            *OPEN_XMLC,
            '',
            ('the whole window, over the list', f"(() => {{ const card = {XMLC_OVER}.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect(); return card.left <= 0.5 && card.top <= 0.5 && Math.abs(card.right - innerWidth) <= 1 && Math.abs(card.bottom - innerHeight) <= 1; }})()"),
            ('Minimize and Stop, no window to pop out to', f"(() => {{ const r = {XMLC_OVER}.shadowRoot; return !!r.querySelector('aim-sheet').shadowRoot.querySelector('header .x') && !!r.querySelector('button.stop') && !r.querySelector('button.pop-out'); }})()"),
            ('the controls fit the width', f"(() => {{ const c = {XMLC_OVER}.shadowRoot.querySelector('.controls'); return c.scrollWidth <= c.clientWidth + 1; }})()"),
        ], '', None, theme),
        (f'xml console phone hidden {theme}', 360, 780, [
            *OPEN_XMLC,
            f"{XMLC_OVER}.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('header .x').click()",
            '',
            '',
            ('hidden, recording on: the chip over the list, inside the window', f"(() => {{ const c = {XMLC_CHIP}; const r = c.getBoundingClientRect(); return !{XMLC_OVER} && !c.hidden && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && /\\d/.test(c.shadowRoot.querySelector('.count').textContent); }})()"),
            f"{XMLC_CHIP}.shadowRoot.querySelector('.show').click()",
            ('the chip brings it back with its log', f"{XMLC_OVER}.shadowRoot.querySelectorAll('.entry').length >= 1 && {XMLC_CHIP}.hidden"),
            f"{XMLC_OVER}.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('header .x').click()",
        ], '', None, theme),
    ]
SCREENS += xml_console_screens('night') + xml_console_screens('day')
# The calls in a chat as Telegram draws them (call-log-row.ts; the user,
# 2026-10-12: "Calls should be displayed like this"): the mock's five logged
# calls with Pavel, each a bubble on the side of whoever placed it -- ours
# right in our own bubble, his left in his -- a bold title, an arrow (out
# for ours, in for his; green when the call happened, red when it did not)
# with the time and the length, and the glyph at the right that rings back
# the same way. The glyph's start-call is caught before the shell takes it,
# so no call starts and the shot shows the chat.
CALLROWS = f"[...{CHAT}.querySelectorAll('aim-call-log-row')]"
CALL_ROOT = f"{CALLROWS}.map((r) => r.shadowRoot)"


# Each in the message bubbles' own geometry (bubble-styles.ts; the user,
# 2026-10-23: "loook at call items: they look inconssistent. use standart
# items"): the same edge as the messages on its side, the same padding,
# radius, width cap and time line, and no wider than its words and glyph;
# at a desktop's width and a phone's.
BUBBLE_OF = "((r) => r.shadowRoot.querySelector('.bubble'))"
CALL_LINES_UP = (
    f"(() => {{ const box = (e) => e.getBoundingClientRect(); const own = {ROWS}.map({BUBBLE_OF}).filter((b) => b.closest('.row--own')); "
    f"const his = {ROWS}.map({BUBBLE_OF}).filter((b) => !b.closest('.row--own')); const rs = {CALL_ROOT}.map((r) => r.querySelector('.bubble')); "
    "return own.length > 0 && his.length > 0 && rs.every((b) => b.closest('.row--own') ? Math.abs(box(b).right - box(own[0]).right) <= 1 : Math.abs(box(b).left - box(his[0]).left) <= 1); })()"
)
CALL_SAME_BOX = (
    f"(() => {{ const cs = getComputedStyle; const m = {ROWS}.map({BUBBLE_OF}).find((b) => !b.closest('.row--own')); const mo = {ROWS}.map({BUBBLE_OF}).find((b) => b.closest('.row--own')); "
    "const same = (a, b) => ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderRadius', 'maxWidth', 'boxShadow'].every((k) => cs(a)[k] === cs(b)[k]); "
    "const meta = (b) => cs(b.querySelector('.meta')).fontSize; "
    f"return {CALL_ROOT}.every((r) => {{ const b = r.querySelector('.bubble'); const ref = b.closest('.row--own') ? mo : m; return same(b, ref) && meta(b) === meta(ref) && cs(b).color === cs(ref).color; }}); }})()"
)
CALL_HUGS = (
    f"{CALL_ROOT}.every((r) => {{ const b = r.querySelector('.bubble').getBoundingClientRect(); const t = r.querySelector('.text').getBoundingClientRect(); "
    "const g = r.querySelector('.back').getBoundingClientRect(); return b.width <= t.width + g.width + 8 + 20 + 1 && b.height <= 56; })"
)


def call_bubble_screens(theme):
    return [call_bubble_screen(theme, kind, w) for kind, w in (('', 1100), (' phone', 380))]


def call_bubble_screen(theme, kind, w):
    return (f'call bubbles{kind} {theme}', w, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        f"{CALLROWS}[2].scrollIntoView({{ block: 'center' }})",
        ('five calls, each a bubble with a title over an arrow and the time', f"{CALL_ROOT}.length === 5 && {CALL_ROOT}.every((r) => r.querySelector('.bubble .title') && r.querySelector('.bubble .meta .arrow svg') && /\\d/.test(r.querySelector('.meta .when').textContent))"),
        ('titled as Telegram titles them', f"{CALL_ROOT}.map((r) => r.querySelector('.title').textContent).join() === 'Declined call,Incoming call,Outgoing video call,Outgoing call,Missed video call'"),
        ('ours on the right and his on the left of the feed', f"(() => {{ const f = {CHAT}.querySelector('.scroll').getBoundingClientRect(); const mid = (f.left + f.right) / 2; const rs = {CALL_ROOT}; const own = rs.filter((r) => r.querySelector('.row--own')); return own.length === 2 && rs.every((r) => {{ const b = r.querySelector('.bubble').getBoundingClientRect(); const c = (b.left + b.right) / 2; return r.querySelector('.row--own') ? c > mid : c < mid; }}); }})()"),
        ('each on the same edge as the message bubbles on its side', CALL_LINES_UP),
        ("each with a message bubble's padding, radius, width cap, shadow and time line", CALL_SAME_BOX),
        ('each no wider than its words and glyph, no taller than two lines', CALL_HUGS),
        ('an arrow out on ours and in on his', f"{CALL_ROOT}.every((r) => r.querySelector('.arrow svg').dataset.icon === (r.querySelector('.row--own') ? 'callMade' : 'callReceived'))"),
        ('the length after the time on a call that connected, the time alone otherwise', f"(() => {{ const w = {CALL_ROOT}.map((r) => r.querySelector('.when').textContent); return !w[0].includes(',') && w[1].endsWith(', 17 minutes') && w[2].endsWith(', 4 minutes') && w[3].endsWith(', 2 minutes') && !w[4].includes(','); }})()"),
        ('green where the call happened and red where it did not, on each side', f"(() => {{ const c = {CALL_ROOT}.map((r) => getComputedStyle(r.querySelector('.arrow')).color); const g = {CALL_ROOT}.map((r) => r.querySelector('.arrow').classList.contains('arrow--ok')); return g.join() === 'false,true,true,true,false' && c[0] === c[4] && c[1] !== c[0] && c[2] === c[3] && c[1] !== getComputedStyle({CALL_ROOT}[1].querySelector('.meta')).color; }})()"),
        ("his call is his bubble and ours our own, in the message bubbles' colours", f"(() => {{ const bg = (e) => getComputedStyle(e).backgroundColor; const own = {ROWS}.find((r) => r.shadowRoot.querySelector('.row--own .bubble')); const his = {ROWS}.find((r) => r.shadowRoot.querySelector('.row:not(.row--own) .bubble')); const rs = {CALL_ROOT}; return bg(rs[3].querySelector('.bubble')) === bg(own.shadowRoot.querySelector('.bubble')) && bg(rs[1].querySelector('.bubble')) === bg(his.shadowRoot.querySelector('.bubble')) && getComputedStyle(rs[1].querySelector('.bubble')).borderRadius === getComputedStyle(his.shadowRoot.querySelector('.bubble')).borderRadius; }})()"),
        ('the glyph sits at the right of the words, a phone or a camera as the call was', f"{CALL_ROOT}.every((r, i) => {{ const b = r.querySelector('.back'); const t = r.querySelector('.text').getBoundingClientRect(); const g = b.getBoundingClientRect(); const box = r.querySelector('.bubble').getBoundingClientRect(); return g.left >= t.right && g.right <= box.right && b.querySelector('svg').dataset.icon === ([2, 4].includes(i) ? 'videoCam' : 'call'); }})"),
        "window.__rang = []; window.__ring = (e) => { window.__rang.push(e.detail); e.stopImmediatePropagation(); }; window.addEventListener('start-call', window.__ring, true)",
        f"{CALL_ROOT}[2].querySelector('.back').click(); {CALL_ROOT}[3].querySelector('.back').click(); window.removeEventListener('start-call', window.__ring, true)",
        ('the camera rings Pavel back on video, the phone with audio', "JSON.stringify(window.__rang) === JSON.stringify([{ jid: 'pavel@another.im', video: true }, { jid: 'pavel@another.im', video: false }]) && Object.keys(anotherim.store.state.calls).length === 0"),
        f"(() => {{ const b = {CALL_ROOT}[1].querySelector('.bubble').getBoundingClientRect(); {CALL_ROOT}[1].querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, clientX: b.left + 20, clientY: b.top + 10 }})); }})()",
        ('a right-click opens its menu: Copy and Delete locally, and no reactions', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).join() === 'Copy,Delete locally' && {OVERLAYS}.querySelectorAll('.quick button').length === 0 && anotherim.store.feature('selection').count === 0"),
        "anotherim.store.ui.closeMenu()",
        ('the menu closed', f"!{OVERLAYS}.querySelector('.menu')"),
    ], '', None, theme)


SCREENS += call_bubble_screens('night') + call_bubble_screens('day')

# The encryption marks as shields (shield.ts; the design agreed with the
# user, 2026-10-12, "16px will be better"): a few OMEMO rows put into
# Pavel's feed by hand -- his OMEMO 2 with a verified key, OMEMO 2 and 0.3
# trusted without checking, ours in the double envelope to verified keys
# (solid since 2026-10-25, the half fill gone), and his from a key the user
# refused -- each with its 16px shield, the mark the trust and the fill the
# version; and the header's shield for the chat. A sixth from a key never
# decided on, which libtacky flags `untrusted_sender` once another of his
# devices is verified, keeps the undecided "!" (the user, 2026-10-25: "in
# encryption list - it is undecided"). A key the user trusted without
# verifying it is the plain check, never the "!", and so is ours to such
# keys; ours to a device no one decided about (an own one under blind
# trust) is the "!" and names it (the user, 2026-10-25: "mine shield is
# with warning... all theirs device trusted. all my devices are trusted").
# In Night and Day, at a desktop's width and a phone's.
SHIELD_ROWS = (
    "(() => { const feed = " + CHAT + ".querySelector('.scroll'); const box = document.createElement('div'); box.id = 'smoke-shields'; "
    "const add = (n, over, trust, weak = '') => { const r = document.createElement('aim-message-row'); "
    "r.message = { timestamp: 9000 + n, is_outgoing: false, from_jid: 'pavel@another.im', server_status: '', reactions: {}, encryption: 'omemo', content: { type: 'text', body: 'See you at eight' }, ...over }; "
    "r.senderTrust = trust; r.weakDevices = weak; box.append(r); }; "
    "add(1, { omemo_profiles: ['v2'], sender_fp: '05a1' }, 'verified'); "
    "add(2, { omemo_profiles: ['v2'], sender_fp: '05ff' }, 'trusted'); "
    "add(3, { omemo_profiles: ['legacy'], sender_fp: '05ff' }, 'trusted'); "
    "add(4, { is_outgoing: true, from_jid: '', remote_status: 'read', omemo_profiles: ['v2', 'legacy'] }, 'verified'); "
    "add(5, { omemo_profiles: ['v2'], sender_fp: '0500', untrusted_sender: true }, 'compromised'); "
    "add(6, { omemo_profiles: ['v2'], sender_fp: '05dd', untrusted_sender: true }, 'undecided'); "
    "add(7, { is_outgoing: true, from_jid: '', omemo_profiles: ['v2'] }, 'undecided', 'another.im (Qt) (you)'); "
    "add(8, { is_outgoing: true, from_jid: '', omemo_profiles: ['v2'] }, 'trusted'); "
    "feed.append(box); feed.scrollTop = feed.scrollHeight; })()"
)
SHIELDS = f"[...{CHAT}.querySelectorAll('#smoke-shields aim-message-row')].map((r) => r.shadowRoot.querySelector('.meta .omemo svg.shield'))"
TINT_OF = ("((el, v) => { const d = document.createElement('span'); d.style.color = `var(${v})`; el.parentElement.append(d); "
           "const c = getComputedStyle(d).color; d.remove(); return c === getComputedStyle(el).color; })")


def shield_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 380)):
        out.append((f'encryption shields{kind} {theme}', w, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            SHIELD_ROWS,
            ('eight shields, 16px each, and no padlock left in a meta line', f"(() => {{ const s = {SHIELDS}; return s.length === 8 && s.every((x) => x && Math.round(x.getBoundingClientRect().width) === 16) && ![...{CHAT}.querySelectorAll('#smoke-shields aim-message-row')].some((r) => r.shadowRoot.querySelector('.meta svg[data-icon=lock]')); }})()"),
            ('the mark is the trust and the fill the version', f"{SHIELDS}.map((x) => x.dataset.trust + '/' + x.dataset.fill).join() === 'verified/solid,trusted/solid,trusted/outline,verified/solid,refused/solid,unchecked/solid,unchecked/solid,trusted/solid'"),
            ('an undecided key the flag holds is no refusal: Undecided, the meta colour, not red', f"{SHIELDS}[5].closest('button').getAttribute('aria-label') === 'Undecided (OMEMO 2)' && getComputedStyle({SHIELDS}[5]).color === getComputedStyle({SHIELDS}[5].closest('.meta')).color && !{SHIELDS}[5].closest('.bubble--danger')"),
            # A refused key's row is red (red bubbles below): its shield is
            # drawn in the red bubble's words, the negative being its ground.
            ('verified in the accent, trusted and unchecked plain in the meta line\'s colour, refused in the red bubble\'s words', f"(() => {{ const s = {SHIELDS}; const meta = (x) => getComputedStyle(x).color === getComputedStyle(x.closest('.meta')).color; return {TINT_OF}(s[0], '--accent') && meta(s[1]) && meta(s[2]) && meta(s[6]) && meta(s[7]) && {TINT_OF}(s[4], '--bubble-danger-text'); }})()"),
            ('ours to a device no one decided about names it; ours to keys the user trusted is no warning', f"{SHIELDS}[6].closest('button').getAttribute('aria-label') === 'another.im (Qt) (you) · Undecided (OMEMO 2)' && {SHIELDS}[7].closest('button').getAttribute('aria-label') === 'Their devices · Trusted, not verified (OMEMO 2)'"),
            ("ours, verified, in the read ticks' colour that reads on our bubble", f"{TINT_OF}({SHIELDS}[3], '--receipt')"),
            ('the marks on a fill are cut out in the bubble', f"(() => {{ const s = {SHIELDS}[0]; const g = [...s.querySelectorAll('g')][0]; const b = s.closest('.bubble'); return getComputedStyle(g).stroke === getComputedStyle(b).backgroundColor; }})()"),
            ('the header shows the chat as a lock, its trust in the title', f"!!{LOCK}.querySelector('svg[data-icon=lock]') && /verified|trusted|refused|changed/.test({LOCK}.title)"),
            # One line, device first (the user, 2026-10-25: "'another.im (Js) · Verified (OMEMO 2)'"); these rows name no device.
            ('a shield says what it means, for a screen reader, with no native tooltip (the user, 2026-10-25: the popup that did not close)', f"{SHIELDS}[2].closest('button').getAttribute('aria-label') === 'Trusted, not verified (legacy OMEMO)' && {SHIELDS}[3].closest('button').getAttribute('aria-label') === 'Their devices · Verified (OMEMO 2)' && !{SHIELDS}[2].closest('button').hasAttribute('title')"),
            # Day outlines each shield in a darker shade of its colour, so it reads on a light bubble (the user, 2026-10-12).
            ('the outline: darker than the fill in Day, the colour itself in Night', f"(() => {{ const p = {SHIELDS}[1].querySelector('path'); const cs = getComputedStyle(p); const same = cs.stroke === cs.fill; return {'!same' if theme == 'day' else 'same'}; }})()"),
        ], '', None, theme))
    return out


SCREENS += shield_screens('night') + shield_screens('day')

# Our own row's shield on an account that kept every reinstall's device
# (the user, 2026-10-27: a menu of 23 "Trust Device 4826" lines): the mock
# gives our account thirteen more undecided devices (fourteen with the Qt
# one) and Pavel seven more with his verified key only trusted now, so
# blind trust sends to his undecided ones too -- eight. The shield's line
# counts them, and its menu says theirs and ours apart in one line, with
# Review devices…, Trust Pavel's new devices, Trust my new devices and
# Encryption information…, and no device by name. Then the Encryption
# information window on our own account: each device by its last activity,
# the live ones first, and Remove unused devices…, whose sheet ticks the ten
# silent a week or more or not seen yet though listed that long (one listed
# yesterday is left out). Night and Day, a desktop's width and a phone's.
MANY_DEVICES = (
    "anotherim.backend.notify('mock', 'omemoDevices', { n: 13 }); "
    "anotherim.backend.notify('mock', 'omemoDevices', { jid: 'pavel@another.im', n: 7, blind: true })"
)
OWN_V2_ROW = (f"[...{CHAT}.querySelectorAll('aim-message-row')].find((r) => r.message && r.message.is_outgoing "
              "&& r.message.encryption === 'omemo' && (r.message.omemo_profiles || []).includes('v2'))")
OWN_SHIELD = f"{OWN_V2_ROW}.shadowRoot.querySelector('.meta button.omemo')"
MENU_LABELS = f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim())"


def own_shield_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 360)):
        out.append((f'own shield summary{kind} {theme}', w, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            MANY_DEVICES,
            f"{OWN_SHIELD}.scrollIntoView({{ block: 'center' }})",
            f"{OWN_SHIELD}.click()",
            ('the line counts the devices', f"{OWN_SHIELD}.getAttribute('aria-label') === '22 devices · Undecided (OMEMO 2)'"),
            ('the menu says theirs and ours apart in one line', f"{OVERLAYS}.querySelector('.menu-title span').textContent === 'Sent to 8 devices of Pavel and 14 of yours that nobody has decided about'"),
            ('four items, no device by name', f"{MENU_LABELS}.join('|') === 'Review devices…|Trust Pavel\\'s new devices|Trust my new devices|Encryption information'"),
            ('the menu fits the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight + 1; }})()"),
        ], '', None, theme))
        out.append((f'own devices by activity{kind} {theme}', w, 720, [
            MANY_DEVICES,
            "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
            ('the live ones first: used today, then silent for days', f"(() => {{ const s = [...{TRUST}.querySelectorAll('.device .seen')].map((x) => x.textContent); return s.length === 15 && s[0].includes('Used today') && s[1].includes('Used today') && s[2].includes('Silent for 1 day') && s.at(-1).includes('Not seen yet'); }})()"),
            ('Remove unused devices… under this device', f"!!{TRUST}.querySelector('.remove-unused')"),
            ('the window does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
        ], '', None, theme))
    out.append((f'remove unused devices {theme}', 1100, 720, [
        MANY_DEVICES,
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        f"{TRUST}.querySelector('.remove-unused').click()",
        ('ten ticked, the one listed yesterday left out', f"(() => {{ const c = [...{OVERLAYS}.querySelectorAll('.dialog .check-row input')]; return c.length === 10 && c.every((x) => x.checked); }})()"),
        ('each says how long it was silent', f"[...{OVERLAYS}.querySelectorAll('.dialog .check-sub')].every((x) => /Silent for|Not seen yet/.test(x.textContent))"),
        ('the list scrolls inside the sheet, the buttons stay in view', f"(() => {{ const b = {OVERLAYS}.querySelector('.dialog .buttons').getBoundingClientRect(); return b.bottom <= innerHeight; }})()"),
    ], '', None, theme))
    return out


SCREENS += own_shield_screens('night') + own_shield_screens('day')

# The OMEMO keys column beside the chat in a 1280x800 window (interop
# batch 1, the GUI-VM's size: rows low in the column had their trust word
# under the window's edge, and the trust menu of a row near the bottom
# opened pushed up over its button). Pavel with nine keys more: every row's
# trust word on its name's line, the key under both; the last row's menu,
# its button 30 px over the bottom edge, opens above the button, all of it
# inside the window; our own column at 360 px keeps the word and the bin on
# the name's line.
KEYS_COL = f"{SHELL}.querySelector('aside.details aim-encryption-info').shadowRoot"
KEYS_COL_THEIRS = f"{KEYS_COL}.querySelector('aim-trust-list.theirs').shadowRoot"
KEYS_COL_BODY = f"{KEYS_COL}.querySelector('aim-sheet').shadowRoot.querySelector('.body')"
TRUST_ON_NAME_LINE = ("((root) => { const rows = [...root.querySelectorAll('.devices:not(.inactive-devices) .device:not(.trust--compromised)')]; "
                      "return rows.length > 0 && rows.every((r) => { const c = r.querySelector('.controls').getBoundingClientRect(); const n = r.querySelector('.name').getBoundingClientRect(); "
                      "const k = r.querySelector('aim-fingerprint, .no-key').getBoundingClientRect(); const rr = r.getBoundingClientRect(); "
                      "return c.top <= n.top + 6 && c.bottom <= k.top + 1 && c.right <= rr.right + 1 && r.scrollWidth <= r.clientWidth + 1; }); })")


def keys_column_screens(theme):
    last = f"[...{KEYS_COL_THEIRS}.querySelectorAll('button.trust')].at(-1)"
    return [(f'keys column 800 {theme}', 1280, 800, [
        OPEN_PAVEL,
        MANY_DEVICES,
        "anotherim.store.ui.show('encryption-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        '',
        ('the keys are the column beside the chat', f"!!{KEYS_COL_THEIRS} && {OVERLAYS}.querySelectorAll('aim-sheet').length === 0"),
        ('every row has its trust word on its name\'s line, the key under both', f"{TRUST_ON_NAME_LINE}({KEYS_COL_THEIRS})"),
        f"(() => {{ const b = {KEYS_COL_BODY}; const r = {last}.getBoundingClientRect(); b.scrollTop += r.bottom - (innerHeight - 30); }})()",
        '',
        ('the last trust word 30 px over the bottom edge', f"Math.abs({last}.getBoundingClientRect().bottom - (innerHeight - 30)) <= 2"),
        f"{last}.click()",
        '',
        ('its menu opens above it, not over it, inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(), b = {last}.getBoundingClientRect(); return m.bottom <= b.top + 1 && m.top >= 0 && m.right <= innerWidth && m.left >= 0; }})()"),
    ], '', None, theme), (f'own keys column phone {theme}', 360, 720, [
        MANY_DEVICES,
        "anotherim.store.ui.open('encryption-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        '',
        ('every row has its trust word and bin on its name\'s line, the key under them', f"{TRUST_ON_NAME_LINE}({TRUST})"),
        ('the window does not scroll sideways', f"(() => {{ const b = {sheet('aim-encryption-info')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, theme)]


SCREENS += keys_column_screens('night') + keys_column_screens('day')

# Red bubbles (message-row.ts `#danger`; the user, 2026-10-12: "if refused
# key - the *incoming message* bubble background should be red. as well as
# unencrypted message in encrypted conversation should be red"): in Pavel's
# encrypted chat, his forward that came in the clear (the mock leaves it
# plain), one of ours put in the clear by hand, and his from a key the user
# refused, each red with the line that says why; his OMEMO rows stay his
# colour. In Night and Day, at a desktop's width and a phone's.
RED_ROWS = (
    "(() => { const feed = " + CHAT + ".querySelector('.scroll'); const box = document.createElement('div'); box.id = 'smoke-red'; "
    "const add = (n, over, trust, exposed) => { const r = document.createElement('aim-message-row'); "
    "r.message = { timestamp: 9100 + n, is_outgoing: false, from_jid: 'pavel@another.im', server_status: '', reactions: {}, content: { type: 'text', body: 'See you at eight' }, ...over }; "
    "r.senderTrust = trust; r.exposed = exposed; box.append(r); }; "
    "add(1, { is_outgoing: true, from_jid: '', remote_status: 'read', content: { type: 'text', body: 'Sent before the switch flipped' } }, '', true); "
    "add(2, { encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '0500', untrusted_sender: true, content: { type: 'text', body: 'Open the door, it is me' } }, 'compromised', false); "
    "add(3, { encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05ff' }, 'trusted', false); "
    "add(4, { encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05dd', untrusted_sender: true, content: { type: 'text', body: 'From my new tablet' } }, 'undecided', false); "
    "add(5, { encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05ee', content: { type: 'text', body: 'I said no' } }, 'untrusted', false); "
    "add(6, { encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: '05cc', nick: 'Fmodf', content: { type: 'media', caption: 'Have a look if anyone needs it. The interesting part starts at 18:00', "
    "attachments: [{ type: 'file', url: 'https://another.im/f/ann-log.md', name: 'ann-log.md', mime: 'text/markdown', size: 71000, path: '', thumb: '', thumb_width: 0, thumb_height: 0 }] } }, 'compromised', false); "
    "const room = box.lastElementChild; room.showNick = true; room.author = 'Fmodf'; "
    "feed.append(box); feed.scrollTop = feed.scrollHeight; })()"
)
# A red bubble's last line (issue #69, comment 601): the warning at its
# start, the time line at its inline end -- the bubble's bottom right, or
# left right-to-left -- on the warning's line where both fit, else wrapped
# under it at the same end; never a line of its own at the start.
FOOT_OK = ("((r, sameLine) => { const root = r.shadowRoot; const b = root.querySelector('.bubble'); const f = root.querySelector('.foot'); if (!f) return false; "
           "const d = f.querySelector('.danger-line').getBoundingClientRect(); const m = f.querySelector('.meta').getBoundingClientRect(); const bb = b.getBoundingClientRect(); const cs = getComputedStyle(b); "
           "const rtl = getComputedStyle(f).direction === 'rtl'; const end = rtl ? m.left - bb.left - parseFloat(cs.paddingLeft) : bb.right - parseFloat(cs.paddingRight) - m.right; "
           "const bottom = bb.bottom - parseFloat(cs.paddingBottom) - m.bottom; const one = Math.abs((d.top + d.bottom) / 2 - (m.top + m.bottom) / 2) <= 2; "
           "const apart = rtl ? d.left >= m.right : d.right <= m.left; "
           "return Math.abs(end) <= 1 && bottom >= -1 && bottom <= 3 && (sameLine ? one && apart : (one ? apart : m.top >= d.bottom - 1)); })")
RED_OF = ("((r) => { const b = r.shadowRoot.querySelector('.bubble'); const d = document.createElement('span'); d.style.color = 'var(--bubble-danger)'; b.append(d); "
          "const c = getComputedStyle(d).color; d.remove(); return b.classList.contains('bubble--danger') && getComputedStyle(b).backgroundColor === c; })")
CONTRAST = ("((r) => { const b = r.shadowRoot.querySelector('.bubble'); const rgb = (s) => s.match(/[\\d.]+/g).slice(0, 3).map(Number); "
            "const L = (c) => { const [x, y, z] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * x + 0.7152 * y + 0.0722 * z; }; "
            "const a = L(rgb(getComputedStyle(b).color)), c = L(rgb(getComputedStyle(b).backgroundColor)); return (Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05) >= 4.5; })")
POND = f"[...{CHAT}.querySelectorAll('aim-message-row')].find((r) => r.message && r.message.encryption === '' && !r.message.is_outgoing)"
RED = f"[...{CHAT}.querySelectorAll('#smoke-red aim-message-row')]"


def red_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 380)):
        out.append((f'red bubbles{kind} {theme}', w, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            RED_ROWS,
            ("his forward in the clear is red in the encrypted chat, and says it is not encrypted", f"{RED_OF}({POND}) && {POND}.shadowRoot.querySelector('.danger-line').textContent.trim() === 'Not encrypted'"),
            ('ours in the clear is red too, with the same line', f"{RED_OF}({RED}[0]) && {RED}[0].shadowRoot.querySelector('.row--own .danger-line').textContent.trim() === 'Not encrypted'"),
            # Issue #69: a key that changed is no refusal; red, saying the key changed.
            ("his from a key that changed is red, and says the key changed, not that it was refused", f"{RED_OF}({RED}[1]) && {RED}[1].shadowRoot.querySelector('.danger-line').textContent.trim() === 'Sent from a device whose key changed'"),
            ("his from a refused key is red, and says so", f"{RED_OF}({RED}[4]) && {RED}[4].shadowRoot.querySelector('.danger-line').textContent.trim() === 'Sent from a key you refused'"),
            ('the words stand 4.5:1 off the red', f"{CONTRAST}({POND}) && {CONTRAST}({RED}[0]) && {CONTRAST}({RED}[1]) && {CONTRAST}({RED}[4])"),
            ("a room's file card with words from a key that changed: the nick, the card, the words, then the warning with the time line at the bottom right on its line",
             f"(() => {{ const r = {RED}[5]; const root = r.shadowRoot; return {RED_OF}(r) && !!root.querySelector('.nick') && root.querySelector('.danger-line').textContent.trim() === 'Sent from a device whose key changed' && {FOOT_OK}(r, {'true' if w > 500 else 'false'}); }})()"),
            ('every red bubble, ours or theirs, ends the same way: the time line at the bottom of its inline end', f"[{POND}, ...{RED}].filter((r) => r.shadowRoot.querySelector('.bubble--danger')).every((r) => {FOOT_OK}(r, {'true' if w > 500 else 'false'}))"),
            ('right-to-left, the time line keeps the inline end: the bottom left', f"(() => {{ const rows = [{POND}, ...{RED}].filter((r) => r.shadowRoot.querySelector('.bubble--danger')); rows.forEach((r) => {{ r.dir = 'rtl'; }}); const ok = rows.every((r) => {FOOT_OK}(r, false)); rows.forEach((r) => r.removeAttribute('dir')); return ok; }})()"),
            ('a bubble with no warning keeps its time line where it was, no foot', f"!{RED}[2].shadowRoot.querySelector('.foot') && !!{RED}[2].shadowRoot.querySelector('.bubble > .meta')"),
            ('an OMEMO row trusted without checking keeps its colour', f"!{RED}[2].shadowRoot.querySelector('.bubble--danger')"),
            # The user, 2026-10-25: "I set one as 'Trusted' and second device automatically became 'untrusted' in chat."
            ('one from a key never decided on keeps its colour too, flagged or not', f"!{RED}[3].shadowRoot.querySelector('.bubble--danger') && !{RED}[3].shadowRoot.querySelector('.danger-line')"),
            ('and none of the encrypted rows of the chat is red', f"[...{CHAT}.querySelectorAll('aim-message-row')].filter((r) => r.message && r.message.encryption === 'omemo' && !['untrusted', 'compromised'].includes(r.senderTrust)).every((r) => !r.shadowRoot.querySelector('.bubble--danger'))"),
        ], '', None, theme))
    return out


SCREENS += red_screens('night') + red_screens('day')

# Reactions on the time line (the user, 2026-11-09, of rc9's Telegram pills:
# smaller, centred with the shield, the time and the ticks, all on one line;
# two kinds or more folded into the most given and "+N"; ours at the line's
# start and the time at its end, someone else's mirrored). Rows put into
# Pavel's feed by hand -- his words with two kinds, his with ours among two,
# ours with two, his with nine, ours with six, his file with a caption, a
# room member's words under her nick, a sticker, his short words with one
# reaction, ours with one of ours, our picture with three kinds, his picture
# with one, and his edited words with three. In Night and Day, at a
# desktop's width and a 360 px phone's, and the phone right to left.
# Drawn as a room's rows (the user, 2026-11-17: a room's chip always
# counts, a lone 1 too; a 1:1's never does, its faces instead -- those are
# REACTION_DM_ROWS').
REACTION_ROWS = (
    "(() => { const feed = " + CHAT + ".querySelector('.scroll'); const box = document.createElement('div'); box.id = 'smoke-reactions'; "
    "const who = (n) => Array.from({ length: n }, (_, i) => `r${i}@another.im`); "
    "const pic = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); "
    "g.fillStyle = '#3a7bd5'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffd166'; g.fillRect(0, h * 7 / 8, w, h / 8); return c.toDataURL('image/png'); }; "
    "const photo = (url) => ({ type: 'image', url, name: 'shot.png', mime: 'image/png', size: 90000, path: '', thumb: pic(160, 120), thumb_width: 160, thumb_height: 120 }); "
    "const add = (n, over, set = () => {}) => { const r = document.createElement('aim-message-row'); "
    "r.message = { timestamp: 9300 + n, is_outgoing: false, from_jid: 'pavel@another.im', server_status: '', remote_status: '', edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'omemo', content: { type: 'text', body: 'Hey all! Any plans for New Year\\u2019s Eve?' }, ...over }; "
    "r.showNick = true; set(r); box.append(r); }; "
    "add(1, { reactions: { '\\u{1f44d}': { reactors: who(22), mine: false }, '\\u{1f929}': { reactors: who(6), mine: false } } }); "
    "add(2, { content: { type: 'text', body: 'I\\u2019m going to Lapland! Ho-ho-ho!' }, reactions: { '\\u{1f44d}': { reactors: ['ann@another.im', ...who(2)], mine: true }, '\\u{1f602}': { reactors: who(3), mine: false } } }); "
    "add(3, { is_outgoing: true, from_jid: '', server_status: 'acked', remote_status: 'read', content: { type: 'text', body: 'Not yet..' }, reactions: { '\\u{1f622}': { reactors: ['pavel@another.im'], mine: false }, '\\u{2764}\\u{fe0f}': { reactors: ['ann@another.im'], mine: true } } }); "
    "add(4, { content: { type: 'text', body: 'You might as well ask where I see myself in 5 years at this company' }, reactions: Object.fromEntries(['\\u{2764}\\u{fe0f}', '\\u{1f602}', '\\u{1f44d}', '\\u{1f525}', '\\u{1f389}', '\\u{1f914}', '\\u{1f44f}', '\\u{1f60d}', '\\u{1f4af}'].map((e, i) => [e, { reactors: who(i + 1), mine: i === 2 }])) }); "
    "add(5, { is_outgoing: true, from_jid: '', server_status: 'acked', remote_status: 'received', content: { type: 'text', body: 'Actually... I\\u2019m throwing a party, you\\u2019re all welcome to join.' }, reactions: Object.fromEntries(['\\u{1f44d}', '\\u{1f389}', '\\u{1f973}', '\\u{2764}\\u{fe0f}', '\\u{1f525}', '\\u{1f60e}'].map((e, i) => [e, { reactors: who(15 - i), mine: i === 1 }])) }); "
    "add(6, { content: { type: 'media', caption: 'The plan for the night', attachments: [{ type: 'file', url: 'https://another.im/f/plan.pdf', name: 'plan.pdf', mime: 'application/pdf', size: 71000, path: '', thumb: '', thumb_width: 0, thumb_height: 0 }] }, reactions: { '\\u{1f440}': { reactors: who(4), mine: false } } }); "
    "add(7, { from_jid: 'tacky@conference.another.im/Wendy', nick: 'Wendy', content: { type: 'text', body: 'Count me in' }, reactions: { '\\u{1f44d}': { reactors: who(15), mine: false } } }, (r) => { r.showNick = true; r.author = 'Wendy'; }); "
    "add(8, { sticker: true, content: { type: 'media', caption: '\\u{2744}\\u{fe0f}', attachments: [{ type: 'video', url: 'https://another.im/s/snow.webm', name: 'snow.webm', mime: 'video/webm', size: 9000, path: '', thumb: '', thumb_width: 0, thumb_height: 0 }] }, reactions: { '\\u{2744}\\u{fe0f}': { reactors: who(2), mine: true } } }); "
    "add(9, { content: { type: 'text', body: 'lol' }, reactions: { '\\u{1f62e}': { reactors: ['ann@another.im'], mine: false } } }); "
    "add(10, { is_outgoing: true, from_jid: '', server_status: 'acked', remote_status: 'read', content: { type: 'text', body: 'ok' }, reactions: { '\\u{2764}\\u{fe0f}': { reactors: ['ann@another.im'], mine: true } } }); "
    "add(11, { is_outgoing: true, from_jid: '', server_status: 'acked', remote_status: 'read', content: { type: 'media', caption: '', attachments: [photo('https://another.im/f/a.png')] }, reactions: { '\\u{1f525}': { reactors: who(3), mine: false }, '\\u{1f44d}': { reactors: who(1), mine: false }, '\\u{1f602}': { reactors: who(1), mine: false } } }, (r) => { r.transfers = { 'https://another.im/f/a.png': { state: 'done', loaded: 9, total: 9, src: pic(320, 240), width: 320, height: 240, error: '' } }; }); "
    "add(12, { content: { type: 'media', caption: '', attachments: [photo('https://another.im/f/b.png')] }, reactions: { '\\u{1f60d}': { reactors: ['ann@another.im'], mine: true } } }, (r) => { r.transfers = { 'https://another.im/f/b.png': { state: 'done', loaded: 9, total: 9, src: pic(320, 240), width: 320, height: 240, error: '' } }; }); "
    "add(13, { edited: true, content: { type: 'text', body: 'Fine.' }, reactions: { '\\u{1f44d}': { reactors: who(2), mine: false }, '\\u{1f44e}': { reactors: who(2), mine: false }, '\\u{1f914}': { reactors: who(1), mine: true } } }); "
    "feed.append(box); feed.scrollTop = feed.scrollHeight; })()"
)
REACTED = f"[...{CHAT}.querySelectorAll('#smoke-reactions aim-message-row')]"
# A colour as the bubble's tokens resolve it, and a pill's own.
TOKEN_IN = ("((el, v, prop = 'color') => { const d = document.createElement('span'); d.style[prop] = `var(${v})`; el.append(d); "
            "const c = getComputedStyle(d)[prop]; d.remove(); return c; })")
# A row's pill, time line and bubble boxes.
PARTS = ("((r) => { const root = r.shadowRoot; return { b: root.querySelector('.bubble').getBoundingClientRect(), "
         "p: root.querySelector('.reaction-foot .reaction').getBoundingClientRect(), m: root.querySelector('.reaction-foot > .meta').getBoundingClientRect(), "
         "own: r.message.is_outgoing, rtl: getComputedStyle(root.querySelector('.bubble')).direction === 'rtl' }; })")
FOLDED = [(0, '\\u{1f44d}', '+1'), (1, '\\u{1f44d}', '+1'), (2, '\\u{1f622}', '+1'), (3, '\\u{1f4af}', '+8'), (4, '\\u{1f44d}', '+5'),
          (10, '\\u{1f525}', '+2'), (12, '\\u{1f44d}', '+2')]


def reaction_screens(theme):
    out = []
    for kind, w, rtl in (('', 1100, False), (' phone', 360, False), (' phone rtl', 360, True)):
        if rtl and theme != 'night':
            continue
        # Tall enough for every row in one picture.
        out.append((f'reactions{kind} {theme}', w, 1900, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            *(["document.documentElement.dir = 'rtl'"] if rtl else []),
            REACTION_ROWS,
            ('thirteen rows, each one pill inside its bubble on the time line, under what the bubble holds', f"(() => {{ const rows = {REACTED}; return rows.length === 13 && rows.every((r) => {{ const root = r.shadowRoot; const b = root.querySelector('.bubble').getBoundingClientRect(); const f = root.querySelector('.bubble > .reaction-foot'); const before = f && f.previousElementSibling.getBoundingClientRect(); const pills = root.querySelectorAll('.bubble .reaction'); const q = pills[0]?.getBoundingClientRect(); return !!f && pills.length === 1 && !!f.querySelector(':scope > .meta') && before.bottom <= f.getBoundingClientRect().top + 1 && q.left >= b.left - 0.5 && q.right <= b.right + 0.5 && q.top >= b.top - 0.5 && q.bottom <= b.bottom + 0.5; }}); }})()"),
            ('one line: the pill centred on the time line, no taller than the shield and two', f"{REACTED}.every((r) => {{ const {{ p, m }} = {PARTS}(r); const f = r.shadowRoot.querySelector('.reaction-foot').getBoundingClientRect(); return Math.abs((p.top + p.bottom) / 2 - (m.top + m.bottom) / 2) <= 1.5 && p.height <= 20 && f.height <= Math.max(p.height, m.height) + 1; }})"),
            ('ours: the pill at the start, the time at the end; theirs mirrored' + (' (right to left)' if rtl else ''), f"{REACTED}.every((r) => {{ const {{ b, p, m, own, rtl }} = {PARTS}(r); const pillFirst = own !== rtl; const sticker = r.message.sticker; return pillFirst ? p.right <= m.left && (sticker || Math.abs(m.right - (b.right - 10)) <= 1.5) : m.right <= p.left && (sticker || Math.abs(p.right - (b.right - 10)) <= 1.5); }})"),
            ('two kinds or more fold into the most given and "+N"', f"[{', '.join(f'[{i}, {chr(39)}{e}{chr(39)}, {chr(39)}{n}{chr(39)}]' for i, e, n in FOLDED)}].every(([i, e, n]) => {{ const p = {REACTED}[i].shadowRoot.querySelector('.reaction'); return p.classList.contains('reaction--folded') && p.querySelector('.emoji').textContent === e && p.querySelector('.count').textContent === n && p.getAttribute('aria-haspopup') === 'true'; }})"),
            ('one kind: the emoji and its count, a lone 1 too', f"(() => {{ const one = (i) => {REACTED}[i].shadowRoot.querySelector('.reaction'); return [8, 9, 11].every((i) => one(i).querySelector('.count')?.textContent === '1' && !one(i).querySelector('.faces')) && one(5).querySelector('.count').textContent === '4' && one(6).querySelector('.count').textContent === '15' && one(7).querySelector('.count').textContent === '2'; }})()"),
            ('a pill is filled where one of the kinds is ours', f"[1, 2, 3, 4, 7, 9, 11, 12].every((i) => {REACTED}[i].shadowRoot.querySelector('.reaction').classList.contains('reaction--mine')) && [0, 5, 6, 8, 10].every((i) => !{REACTED}[i].shadowRoot.querySelector('.reaction--mine'))"),
            ("theirs on a wash of the accent with the count in the accent as words; ours filled with the accent, the count on it",
             f"(() => {{ const root = {REACTED}[1].shadowRoot; const b = root.querySelector('.bubble'); const mine = root.querySelector('.reaction'); const other = {REACTED}[5].shadowRoot.querySelector('.reaction'); const cs = getComputedStyle(mine); const os = getComputedStyle(other); "
             f"return cs.backgroundColor === {TOKEN_IN}(b, '--accent-fill', 'backgroundColor') && cs.color === {TOKEN_IN}(b, '--text-on-accent') && os.color === {TOKEN_IN}(b, '--accent-strong') && os.backgroundColor !== cs.backgroundColor && os.backgroundColor !== getComputedStyle(b).backgroundColor; }})()"),
            ("ours on our own bubble: the filled pill in the bubble's words, the count in its colour",
             f"(() => {{ const root = {REACTED}[2].shadowRoot; const b = root.querySelector('.bubble'); const mine = root.querySelector('.reaction--mine'); const cs = getComputedStyle(mine); return cs.backgroundColor === {TOKEN_IN}(b, '--bubble-out-text') && cs.color === getComputedStyle(b).backgroundColor; }})()"),
            ('a file under its caption, the room nick above the words, a picture above its line', f"!!{REACTED}[5].shadowRoot.querySelector('.body--caption + .reaction-foot') && !!{REACTED}[6].shadowRoot.querySelector('.nick') && [10, 11].every((i) => {{ const root = {REACTED}[i].shadowRoot; const img = root.querySelector('img.shot')?.getBoundingClientRect(); return !!img && img.bottom <= root.querySelector('.reaction-foot').getBoundingClientRect().top + 1; }})"),
            ("a sticker's pill under it on the chat's ground, its time beside it, shown", f"(() => {{ const root = {REACTED}[7].shadowRoot; const s = root.querySelector('.emoji-sticker').getBoundingClientRect(); const p = root.querySelector('.reaction').getBoundingClientRect(); const m = root.querySelector('.reaction-foot > .meta'); return root.querySelector('.bubble').classList.contains('bubble--sticker') && p.top >= s.bottom - 1 && getComputedStyle(m).position === 'static' && getComputedStyle(m).opacity === '1'; }})()"),
            ('"+N" reads left to right', f"getComputedStyle({REACTED}[0].shadowRoot.querySelector('.reaction .count')).direction === 'ltr'"),
            ('no bubble overflows, no line wraps', f"{REACTED}.every((r) => {{ const b = r.shadowRoot.querySelector('.bubble'); const f = r.shadowRoot.querySelector('.reaction-foot'); return b.scrollWidth <= b.clientWidth + 1 && f.scrollWidth <= f.clientWidth + 1; }})"),
        ], '', None, theme))
    # A tap on a folded pill: the whole list over it, every kind with its count, ours pressed.
    out.append((f'reactions list phone {theme}', 360, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        REACTION_ROWS,
        f"{REACTED}[3].scrollIntoView({{ block: 'center' }})",
        f"{REACTED}[3].shadowRoot.querySelector('.reaction--folded').click()",
        ('the list is open in the top layer with the nine kinds, most given first', f"(() => {{ const pop = {REACTED}[3].shadowRoot.querySelector('.reactions-pop'); if (!pop || !pop.matches(':popover-open')) return false; const c = [...pop.querySelectorAll('.reaction .count')].map((x) => x.textContent).join(); return c === '9,8,7,6,5,4,3,2,1' && pop.querySelectorAll('.reaction--mine').length === 1 && pop.querySelector('.reaction--mine').getAttribute('aria-pressed') === 'true'; }})()"),
        ('inside the window', f"(() => {{ const r = {REACTED}[3].shadowRoot.querySelector('.reactions-pop').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }})()"),
    ], '', None, theme))
    return out


SCREENS += reaction_screens('night') + reaction_screens('day')

# A 1:1's chips (the user, 2026-11-17): no number, the small faces of who
# gave it -- his alone, ours alone, both of us on the same emoji, and a
# folded pill with the most given's faces and "+N" -- and for a measure a
# room's chip with its lone 1.
REACTION_DM_ROWS = (
    "(() => { const feed = " + CHAT + ".querySelector('.scroll'); const box = document.createElement('div'); box.id = 'smoke-dm-reactions'; "
    "const ME = anotherim.store.state.activeAccount, HIM = 'pavel@another.im'; "
    "const add = (n, over, set = () => {}) => { const r = document.createElement('aim-message-row'); "
    "r.message = { timestamp: 9400 + n, is_outgoing: false, from_jid: HIM, server_status: '', remote_status: '', edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'omemo', content: { type: 'text', body: 'Dinner at eight?' }, ...over }; "
    "r.avatarAcc = ME; r.reactorNames = { [ME]: 'Ann', [HIM]: 'Pavel' }; set(r); box.append(r); }; "
    "add(1, { reactions: { '\\u{1f44d}': { reactors: [HIM], mine: false } } }); "
    "add(2, { is_outgoing: true, from_jid: '', server_status: 'acked', remote_status: 'read', content: { type: 'text', body: 'Sure, see you there' }, reactions: { '\\u{2764}\\u{fe0f}': { reactors: [HIM, ME], mine: true } } }); "
    "add(3, { content: { type: 'text', body: 'Booked the table' }, reactions: { '\\u{1f389}': { reactors: [ME], mine: true } } }); "
    "add(4, { is_outgoing: true, from_jid: '', server_status: 'acked', remote_status: 'read', content: { type: 'text', body: 'Bring the photos' }, reactions: { '\\u{1f44d}': { reactors: [HIM, ME], mine: true }, '\\u{1f602}': { reactors: [HIM], mine: false } } }); "
    "add(5, { from_jid: 'tacky@conference.another.im/Wendy', nick: 'Wendy', content: { type: 'text', body: 'Count me in' }, reactions: { '\\u{1f44d}': { reactors: ['tacky@conference.another.im/Lena'], mine: false } } }, (r) => { r.showNick = true; r.author = 'Wendy'; r.reactorNames = {}; }); "
    "feed.append(box); feed.scrollTop = feed.scrollHeight; })()"
)
DM_REACTED = f"[...{CHAT}.querySelectorAll('#smoke-dm-reactions aim-message-row')]"
DM_PILL = f"((i) => {DM_REACTED}[i].shadowRoot.querySelector('.reaction-foot .reaction'))"


def dm_reaction_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 360)):
        out.append((f'reactions 1:1{kind} {theme}', w, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            REACTION_DM_ROWS,
            ('five rows, one pill each', f"{DM_REACTED}.length === 5 && {DM_REACTED}.every((r) => r.shadowRoot.querySelectorAll('.bubble .reaction').length === 1)"),
            ('a 1:1 pill: no number, the faces of who gave it, ours and his', f"(() => {{ const faces = (i) => [...{DM_PILL}(i).querySelectorAll('.faces aim-avatar')].map((a) => a.jid); const me = anotherim.store.state.activeAccount; return [0, 1, 2].every((i) => !{DM_PILL}(i).querySelector('.count')) && faces(0).join() === 'pavel@another.im' && faces(1).join() === `pavel@another.im,${{me}}` && faces(2).join() === me; }})()"),
            ('ours is filled, his alone is not', f"!{DM_PILL}(0).classList.contains('reaction--mine') && [1, 2, 3].every((i) => {DM_PILL}(i).classList.contains('reaction--mine'))"),
            ('a folded 1:1 pill: the most given, its two faces and "+1"', f"(() => {{ const p = {DM_PILL}(3); return p.classList.contains('reaction--folded') && p.querySelectorAll('.faces aim-avatar').length === 2 && p.querySelector('.count').textContent === '+1'; }})()"),
            ("a room's pill: its lone 1, no faces", f"{DM_PILL}(4).querySelector('.count')?.textContent === '1' && !{DM_PILL}(4).querySelector('.faces')"),
            ("one height for all, the room's too; the faces inside the pill, overlapping", f"(() => {{ const h = {DM_REACTED}.map((_, i) => {DM_PILL}(i).getBoundingClientRect().height); const ok = h.every((x) => Math.abs(x - h[4]) <= 0.5 && x <= 20); const p = {DM_PILL}(1).getBoundingClientRect(); const [a, b] = [...{DM_PILL}(1).querySelectorAll('.faces aim-avatar')].map((x) => x.getBoundingClientRect()); return ok && a.top >= p.top - 0.5 && a.bottom <= p.bottom + 0.5 && b.right <= p.right + 0.5 && a.height >= 14 && a.height <= 17 && b.left < a.right; }})()"),
            ('the label still names who gave it', f"{DM_PILL}(0).getAttribute('aria-label') === '\\u{{1f44d}} pavel@another.im' && {DM_PILL}(1).querySelector('.faces').getAttribute('aria-hidden') === 'true'"),
            ('no bubble overflows, no line wraps', f"{DM_REACTED}.every((r) => {{ const b = r.shadowRoot.querySelector('.bubble'); const f = r.shadowRoot.querySelector('.reaction-foot'); const p = r.shadowRoot.querySelector('.reaction-foot .reaction').getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && f.scrollWidth <= f.clientWidth + 1 && p.height <= 20; }})"),
        ], '', None, theme))
    out.append((f'reactions 1:1 list phone {theme}', 360, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        REACTION_DM_ROWS,
        f"{DM_REACTED}[3].scrollIntoView({{ block: 'center' }})",
        f"{DM_PILL}(3).click()",
        ('the list shows each kind with its faces, no counts', f"(() => {{ const pop = {DM_REACTED}[3].shadowRoot.querySelector('.reactions-pop'); if (!pop || !pop.matches(':popover-open')) return false; const k = [...pop.querySelectorAll('.reaction')]; return k.length === 2 && k.every((b) => !b.querySelector('.count')) && k.map((b) => b.querySelectorAll('.faces aim-avatar').length).join() === '2,1'; }})()"),
    ], '', None, theme))
    return out


SCREENS += dm_reaction_screens('night') + dm_reaction_screens('day')

# A destroyed room (interop issue 1, comment 1015: destroyed from the room
# menu, the row stayed as if nothing happened and the next sign-in made the
# room again). The mock's destroy_room does what libtacky 1.2.2 does -- the
# room left, its bookmark's autojoin off, <Destroyed> with the new room the
# owner named -- and the chat says so: the header line, the gate over a
# disabled composer with "Go to the new room" and Remove and no Join, the
# row's name struck through and the row menu's line. Desktop and phone,
# Night and Day.
DESTROY_TACKY = ("anotherim.backend.notify('muc', 'destroy_room', { acc: 'ann@another.im', jid: 'tacky@conference.another.im', "
                 "altRoom: 'tacky2@conference.another.im', reason: 'Moved' })")
GONE_GATE = f"{CHAT}.querySelector('aim-room-gate')?.shadowRoot"
TACKY_ROW_NAME = f"[...{LIST}.querySelectorAll('li button.row')].find((b) => b.textContent.includes('tacky'))?.querySelector('.name')"


def destroyed_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 380)):
        out.append((f'destroyed room{kind} {theme}', w, 720, [
            OPEN_ROOM,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            DESTROY_TACKY,
            ('the header says the room was destroyed', f"{CHAT}.querySelector('header .room-line--destroyed')?.textContent.trim() === 'This room was destroyed'"),
            ('over the composer: why, Go to the new room and Remove, no Join', f"(() => {{ const g = {GONE_GATE}; return !!g && g.querySelector('.why').textContent === 'This room was destroyed.' && !!g.querySelector('.alt') && !!g.querySelector('.remove') && !g.querySelector('.join'); }})()"),
            ('the composer under it is disabled', f"{CHAT}.querySelector('aim-composer')?.disabled === true"),
            ('the buttons fit the gate', f"(() => {{ const g = {CHAT}.querySelector('aim-room-gate'); const r = g.getBoundingClientRect(); return [...g.shadowRoot.querySelectorAll('button')].every((b) => {{ const q = b.getBoundingClientRect(); return q.width > 0 && q.left >= r.left - 0.5 && q.right <= r.right + 0.5; }}) && g.scrollWidth <= g.clientWidth + 1; }})()"),
            *([] if w < 500 else [
                ("the row's name is struck through", f"(() => {{ const n = {TACKY_ROW_NAME}; return !!n && n.classList.contains('name--destroyed') && getComputedStyle(n).textDecorationLine.includes('line-through'); }})()"),
            ]),
        ], '', None, theme))
    return out


SCREENS += destroyed_screens('night') + destroyed_screens('day')

# Following a room without joining it (MUC/Sub, lane FS, interop d-sub-1):
# the mock's conference.another.im speaks it. Join room, a room's address
# typed: "Follow" beside Join once the service has said so. Follow: the
# room's row in the list with "Following" and its name not dimmed, its chat
# open with "Join to write" over a disabled composer; one tap joins. Then
# Expert settings' "Follow rooms for push", on. Desktop and phone, Night and
# Day.
JR = sheet('aim-join-room-sheet')
FOLLOW_ROOM_JID = 'pond@conference.another.im'
TYPE_FOLLOW_ROOM = (f"(() => {{ const i = {JR}.querySelector('#join-room-jid'); i.value = '{FOLLOW_ROOM_JID}'; i.dispatchEvent(new Event('input')); }})()")
POND_ROW = f"{LIST}.querySelector('li[data-jid=\"{FOLLOW_ROOM_JID}?join\"]')"
FOLLOW_GATE = f"{CHAT}.querySelector('aim-room-gate')?.shadowRoot"


def follow_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 380)):
        out.append((f'join room follow{kind} {theme}', w, 720, [
            "anotherim.store.ui.open('join-room', { acc: 'ann@another.im' })",
            TYPE_FOLLOW_ROOM,
            ('Follow stands beside Join once the service speaks MUC/Sub', f"[...{JR}.querySelectorAll('[slot=actions]')].map((b) => b.textContent.trim()).join('|') === 'Cancel|Follow|Join'"),
            ('the three buttons fit the sheet', f"(() => {{ const s = {JR}.querySelector('aim-sheet'); const r = s.getBoundingClientRect(); return [...{JR}.querySelectorAll('[slot=actions]')].every((b) => {{ const q = b.getBoundingClientRect(); return q.width > 0 && q.left >= r.left - 0.5 && q.right <= r.right + 0.5; }}); }})()"),
        ], '', None, theme))
        out.append((f'followed room{kind} {theme}', w, 720, [
            "anotherim.store.ui.open('join-room', { acc: 'ann@another.im' })",
            TYPE_FOLLOW_ROOM,
            ('Follow is offered', f"!!{JR}.querySelector('.follow')"),
            f"{JR}.querySelector('.follow').click()",
            ('the room is followed and its chat opens', f"anotherim.store.state.openChat === '{FOLLOW_ROOM_JID}?join' && anotherim.store.state.chats.some((c) => c.jid === '{FOLLOW_ROOM_JID}?join' && c.followed === true)"),
            ('over the composer: why, and Join to write', f"(() => {{ const g = {FOLLOW_GATE}; return !!g && g.querySelector('.why').textContent === 'Following, not joined.' && g.querySelector('.join')?.textContent.trim() === 'Join to write'; }})()"),
            ('the gate stands in for the composer: no field under it', f"!{CHAT}.querySelector('aim-composer')"),
            ('the why is one line', f"(() => {{ const w = {FOLLOW_GATE}.querySelector('.why'); return w.getClientRects().length === 1 && w.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(w).lineHeight || '20'); }})()"),
            ('the gate\'s button fits it', f"(() => {{ const g = {CHAT}.querySelector('aim-room-gate'); const r = g.getBoundingClientRect(); return [...g.shadowRoot.querySelectorAll('button')].every((b) => {{ const q = b.getBoundingClientRect(); return q.width > 0 && q.left >= r.left - 0.5 && q.right <= r.right + 0.5; }}); }})()"),
            *([] if w < 500 else [
                ('the row says Following, its name not dimmed', f"(() => {{ const r = {POND_ROW}; return !!r && r.querySelector('.kind--following')?.textContent.trim() === 'Following' && !r.querySelector('.name').classList.contains('name--idle'); }})()"),
                ('the mark stays inside the row', f"(() => {{ const r = {POND_ROW}; const m = r.querySelector('.kind--following').getBoundingClientRect(); const b = r.getBoundingClientRect(); return m.width > 0 && m.right <= b.right + 0.5; }})()"),
            ]),
        ], '', None, theme))
        out.append((f'followed room join{kind} {theme}', w, 720, [
            "anotherim.store.ui.open('join-room', { acc: 'ann@another.im' })",
            TYPE_FOLLOW_ROOM,
            ('Follow is offered', f"!!{JR}.querySelector('.follow')"),
            f"{JR}.querySelector('.follow').click()",
            ('Join to write', f"{FOLLOW_GATE}?.querySelector('.join')?.textContent.trim() === 'Join to write'"),
            f"{FOLLOW_GATE}.querySelector('.join').click()",
            ('one tap joins: the gate goes, the composer takes words, the room still followed', f"!{CHAT}.querySelector('aim-room-gate') && {CHAT}.querySelector('aim-composer')?.disabled === false && anotherim.store.state.chats.some((c) => c.jid === '{FOLLOW_ROOM_JID}?join' && c.followed === true && c.room_state === 'joined')"),
        ], '', None, theme))
    out.append((f'settings expert follow rooms {theme}', 1100, 760, [
        "anotherim.store.ui.open('preferences', { section: 'expert' })",
        ('the switch is drawn', f"!!{PREFS}.querySelector('button.follow-rooms')"),
        f"{PREFS}.querySelector('button.follow-rooms').scrollIntoView({{ block: 'center' }})",
        ('the Experimental card ends with Follow rooms for push, on', f"(() => {{ const c = {PREFS}.querySelector('.card.experimental'); const t = [...(c?.querySelectorAll('.row.toggle .title') ?? [])].map((x) => x.textContent.trim()); return t.at(-1) === 'Follow rooms for push' && c.querySelector('button.follow-rooms')?.getAttribute('aria-checked') === 'true'; }})()"),
    ], '', None, theme))
    return out


SCREENS += follow_screens('night') + follow_screens('day')

# A room's private message from a refused key (the user, 2026-10-25, of the
# bubble left undecided where the 1:1 chat draws it red: "fix it?"):
# libtacky reads Kalev's private message from the tacky room with his real
# JID's sessions, so its key is in kalev@another.im's list, which `omemo
# find_key` names; the chat view follows that list. Two of his rows put into
# the room/nick chat through the chat view's own messages, both flagged
# `untrusted_sender`: one from the key the user refused (the mock's Gajim),
# red; one from a key no list holds, undecided. The refusal taken back on
# his list turns the row, and refused again turns it red once more. In
# Night and Day, at a desktop's width and a phone's.
OPEN_KALEV_PM = "anotherim.store.openChat('tacky@conference.another.im/Kalev')"
PM_ROWS = (
    "(() => { const v = " + SHELL + ".querySelector('aim-chat-view'); const base = Date.now() * 1000; "
    "const row = (n, fp, body) => ({ timestamp: base + n, is_outgoing: false, from_jid: 'tacky@conference.another.im/Kalev', nick: 'Kalev', server_status: '', remote_status: '', "
    "edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'omemo', omemo_profiles: ['v2'], sender_fp: fp, untrusted_sender: true, content: { type: 'text', body } }); "
    "const mine = [row(1, '05ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca', 'Off the room: the key is on the wiki'), row(2, '05' + '7e'.repeat(31), 'And from the laptop')]; "
    "window.__smokePm = mine.map((m) => m.timestamp); v.messages = [...v.messages, ...mine]; "
    "return v.updateComplete.then(() => { const feed = v.shadowRoot.querySelector('.scroll'); feed.scrollTop = feed.scrollHeight; }); })()"
)
PM_HOSTS = f"window.__smokePm.map((ts) => {CHAT}.querySelector(`aim-message-row[data-ts=\"${{ts}}\"]`))"
PM_SHIELD = "((r) => r.shadowRoot.querySelector('.meta .omemo svg.shield'))"
KALEV_TRUST = "anotherim.store.api.omemoTrust(anotherim.store.state.activeAccount, 'kalev@another.im', 662001, '{0}')"


def pm_trust_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 380)):
        out.append((f'private message trust{kind} {theme}', w, 720, [
            OPEN_KALEV_PM,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            PM_ROWS,
            ('his row from the key he holds that the user refused is red, says so, and names his device', f"(() => {{ const r = {PM_HOSTS}[0]; return {RED_OF}(r) && r.shadowRoot.querySelector('.danger-line').textContent.trim() === 'Sent from a key you refused' && {PM_SHIELD}(r).dataset.trust === 'refused' && {PM_SHIELD}(r).closest('button').getAttribute('aria-label') === 'Gajim · Refused (OMEMO 2)'; }})()"),
            ('his row from a key no list holds is undecided, flagged or not: not red', f"(() => {{ const r = {PM_HOSTS}[1]; return !r.shadowRoot.querySelector('.bubble--danger') && {PM_SHIELD}(r).dataset.trust === 'unchecked' && / · Undecided \\(OMEMO 2\\)$/.test({PM_SHIELD}(r).closest('button').getAttribute('aria-label')); }})()"),
            KALEV_TRUST.format('undecided'),
            ('the refusal taken back on his list turns the row undecided', f"(() => {{ const r = {PM_HOSTS}[0]; return !r.shadowRoot.querySelector('.bubble--danger') && {PM_SHIELD}(r).dataset.trust === 'unchecked' && {PM_SHIELD}(r).closest('button').getAttribute('aria-label') === 'Gajim · Undecided (OMEMO 2)'; }})()"),
            KALEV_TRUST.format('untrusted'),
            ('and refused again, red again', f"{RED_OF}({PM_HOSTS}[0]) && {PM_SHIELD}({PM_HOSTS}[0]).dataset.trust === 'refused'"),
            ('the words stand 4.5:1 off the red', f"{CONTRAST}({PM_HOSTS}[0])"),
        ], '', None, theme))
    return out


SCREENS += pm_trust_screens('night') + pm_trust_screens('day')

# The delivery ticks and the read eye (the user, 2026-10-25: "in the chat
# list, let's have 0.7.0 behaviour of ticks - one dim = sent, two dim =
# delivered, two colored = read. in the chat itself, we have only color and
# instead of colouring read - we adding an eye"; "the eye, read indicator -
# it should be at the left side INSIDE bubble. color and shape is the same as
# omemo shield. should be aligned left side of bubble. and should be only ONE
# eye - in the last read message"; 2026-11-18: an eye on EVERY read
# message, rooms and 1:1 alike): four rows of ours put into Pavel's feed
# through the chat view's own messages, two read, one delivered, one sent, in
# OMEMO so none is red. In the bubbles the single and the pair, all in the
# meta line's dim colour with no edge, every one 16x12, the rows one height;
# an eye on each read row, inside its bubble in its meta line right
# before the shield, at half strength (2026-10-27: "semi-transparent", 50 %
# picked from the previews; then "move the eye (read marker) symbol from
# aligned left to: just before the omemo shield"), 16px and drawn as the
# shield, a gap from it on the line's centre, the time and the ticks after
# it; at a desktop's width and a phone's 360 px, in Pavel's chat and in a
# room, and at 360 px laid out right to left (the eye then at the shield's
# right, the line's start). The list's
# corner (Pavel's, on the desktop): a dim check, a dim pair, a pair in the accent.
TICK_ROWS = (
    "(() => { const v = " + SHELL + ".querySelector('aim-chat-view'); const base = Date.now() * 1000; "
    "const mine = [[1, 'read'], [2, 'read'], [3, 'delivered'], [4, '']].map(([n, rs]) => ({ timestamp: base + n, is_outgoing: true, from_jid: 'ann@another.im', server_status: '', remote_status: rs, "
    "edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'omemo', omemo_profiles: ['v2'], content: { type: 'text', body: 'See you at eight' } })); "
    "window.__smokeTicks = mine.map((m) => m.timestamp); v.messages = [...v.messages, ...mine]; "
    "return v.updateComplete.then(() => { const feed = v.shadowRoot.querySelector('.scroll'); feed.scrollTop = feed.scrollHeight; }); })()"
)
TICK_HOSTS = f"window.__smokeTicks.map((ts) => {CHAT}.querySelector(`aim-message-row[data-ts=\"${{ts}}\"]`))"
TICKS = f"{TICK_HOSTS}.map((r) => r.shadowRoot.querySelector('.meta svg.tick'))"
EYES = f"{TICK_HOSTS}.map((r) => r.shadowRoot.querySelector('.read-eye svg'))"
META_COLOUR = "((x) => getComputedStyle(x.closest('.meta')).color)"

LIST_CORNER = ("the list's corner: a dim check, a dim pair, the pair in the accent, no eye", f"(() => {{ const ts = [...{LIST}.querySelectorAll('.marks .tick')].filter((x) => /tick--(sent|delivered|read)/.test(x.className)); const tint = (x, v) => {{ const d = document.createElement('span'); d.style.color = `var(${{v}})`; x.parentElement.append(d); const c = getComputedStyle(d).color; d.remove(); return c === getComputedStyle(x).color; }}; const icon = (x) => x.querySelector('svg').getAttribute('data-icon'); return ts.length > 0 && ts.every((x) => x.classList.contains('tick--read') ? tint(x, '--accent') && icon(x) === 'doneAll' : tint(x, '--text-dim') && icon(x) === (x.classList.contains('tick--delivered') ? 'doneAll' : 'check')); }})()")


# The 1:1 eye's checks (2026-11-18: one on each read row, "1").
EYE_CHECKS = [
    ("an eye on each read row, inside its bubble's meta line right before the shield, a gap from it, centred with it", f"(() => {{ const e = {EYES}; const hosts = {TICK_HOSTS}; if (e.map((x) => x ? x.getAttribute('data-icon') : '-').join() !== 'eye,eye,-,-') return false; const x = e[1]; const eye = x.closest('.read-eye'); const r = eye.getBoundingClientRect(); const root = hosts[1].shadowRoot; const b = root.querySelector('.bubble').getBoundingClientRect(); const mark = root.querySelector('.meta .omemo'); const s = mark.querySelector('svg').getBoundingClientRect(); const rtl = getComputedStyle(eye.parentElement).direction === 'rtl'; const gap = rtl ? r.left - s.right : s.left - r.right; return !!x.closest('.bubble .meta') && !eye.previousElementSibling && eye.nextElementSibling === mark && gap >= 2 && gap <= 8 && r.left >= b.left && r.right <= b.right && Math.abs((r.top + r.bottom) / 2 - (s.top + s.bottom) / 2) <= 1.5; }})()"),
    ("the eye drawn as the shield, 16px, at 50 %, in its colour and with its edge and cut, labelled", f"(() => {{ const x = {EYES}[1]; const eye = x.closest('.read-eye'); const s = {TICK_HOSTS}[1].shadowRoot.querySelector('.meta .omemo svg'); const b = x.getBoundingClientRect(); const xp = getComputedStyle(x.querySelector('path')); const sp = getComputedStyle(s.querySelector('path')); return Math.round(b.width) === 16 && Math.round(b.height) === 16 && getComputedStyle(x).color === getComputedStyle(s).color && xp.stroke === sp.stroke && xp.fill === sp.fill && getComputedStyle(x.querySelector('circle')).stroke === getComputedStyle(s.querySelector('g')).stroke && getComputedStyle(eye).opacity === '0.5' && eye.getAttribute('aria-label') === 'Read by 1 person' && eye.tagName === 'BUTTON'; }})()"),
    ('no eye line of the feed\'s own', f"{CHAT}.querySelectorAll('.read-until').length === 0"),
    # 2026-10-29: "(eye) 1 which means "1 person read it"": a 1:1's
    # count is its one peer.
    ("the eye says 1, right after it, in the eye's colour and strength",
     f"(() => {{ const eye = {EYES}[1].closest('.read-eye'); const c = eye.querySelector('.read-count'); "
     + "if (!c || c.textContent !== '1' || eye.tagName !== 'BUTTON' || c.previousElementSibling.getAttribute('data-icon') !== 'eye') return false; const a = c.getBoundingClientRect(), b = eye.querySelector('svg').getBoundingClientRect(); const rtl = getComputedStyle(eye).direction === 'rtl'; const gap = rtl ? b.left - a.right : a.left - b.right; return gap >= 0 && gap <= 4 && getComputedStyle(c).color === getComputedStyle(eye).color && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) <= 2; })()"),
]


def tick_screens(theme):
    return [tick_screen(theme, kind, w, chat) for kind, w, chat in (('', 1100, OPEN_PAVEL), (' phone', 360, OPEN_PAVEL), (' room', 1100, OPEN_ROOM), (' room phone', 360, OPEN_ROOM), (' rtl phone', 360, OPEN_PAVEL))]


def tick_screen(theme, kind, w, chat):
    return (f'delivery ticks{kind} {theme}', w, 720, [
        *(["document.documentElement.dir = 'rtl'"] if 'rtl' in kind else []),
        chat,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        TICK_ROWS,
        ('read and delivered the pair, sent one check', f"{TICKS}.map((x) => x ? x.querySelectorAll(':scope > path').length : 0).join() === '2,2,2,1'"),
        ('titled Read, Read, Delivered, Sent', f"{TICKS}.map((x) => x.parentElement.title).join() === 'Read,Read,Delivered,Sent'"),
        ("every tick in the meta line's dim colour, no edge, 16x12, the rows one height", f"(() => {{ const t = {TICKS}; const hosts = {TICK_HOSTS}; const rows = hosts.map((r) => Math.round(r.getBoundingClientRect().height)); return t.every((x) => {{ const b = x.getBoundingClientRect(); return getComputedStyle(x).color === {META_COLOUR}(x) && !x.querySelector('.edge') && Math.round(b.width) === 16 && Math.round(b.height) === 12; }}) && new Set(rows).size === 1; }})()"),
    ] + (EYE_CHECKS if chat == OPEN_PAVEL else [
        # A room's eye counts its occupants' read points (2026-11-18): none
        # while no occupant has read, the read rows the pair alone.
        ('no eye in a room no occupant has read', f"{EYES}.filter(Boolean).length === 0"),
    ]) + ([LIST_CORNER] if chat == OPEN_PAVEL and w > 600 else []), '', None, theme)


# Who read it in a room, Telegram's way (the user, 2026-11-18: "Let it work
# like Telegram"; a tester's screenshots: one check sent, two read by
# anyone, the message's menu headed by "8 views" and faces, a tap lists
# them): the room's rows of ours as the tick screens put them, three
# occupants' displayed markers ahead of them (the mock's `readers`, tacky's
# <Readers>; told first, so the rows the mock marks read do not redraw the
# feed over the four). The read rows' eyes say 3 (2026-11-18: an eye on
# every read message, anyone's), the delivered and sent ones have none; the
# read row's menu (a right click, on a phone the long press's same event)
# starts with the pair, "3 views" and three faces, inside the window; a tap
# on that line turns the same menu, where it stands, into "Read by 3
# people" (the user, 2026-11-18: no second menu), Back atop, then the three
# by nick, newest read first, each with a face and when they read. The
# eye: a mouse over it shows the faces
# and names (' hover'), a tap the list at it (' eye').
READERS = ("anotherim.backend.notify('mock', 'readers', { jid: 'tacky@conference.another.im', nicks: ['reed', 'mira', 'Kalev'], timestamp: Date.now() * 1000 + 600e6 })")
VIEWS_ROW = f"{TICK_HOSTS}[1]"
VIEWS = f"{OVERLAYS}.querySelector('.menu button.views')"


def reader_screens(theme):
    return [reader_screen(theme, kind, w) for kind, w in (('', 1100), (' phone', 360), (' list', 1100), (' list phone', 360))] + [eye_screen(theme, kind, w) for kind, w in ((' hover', 1100), (' eye', 1100), (' eye phone', 360))]


# The room eye's own screens: a mouse over the read row's eye shows a card
# of the readers' faces and names over it, inside the window; a tap on it
# opens the readers' list as a menu at the eye, no Back (there is no menu
# under it).
VIEWS_EYE = f"{VIEWS_ROW}.shadowRoot.querySelector('button.read-eye')"


def eye_screen(theme, kind, w):
    hover = 'hover' in kind
    return (f'room eye{kind} {theme}', w, 720, [
        OPEN_ROOM,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        READERS,
        TICK_ROWS,
        ('the read row has its eye, 3', f"{VIEWS_EYE}?.querySelector('.read-count')?.textContent === '3'"),
        *([f"{VIEWS_EYE}.dispatchEvent(new PointerEvent('pointerenter', {{ pointerType: 'mouse' }}))",
           ('a mouse over the eye shows the three faces and names, inside the window', f"(() => {{ const c = {VIEWS_ROW}.shadowRoot.querySelector('.seen-pop'); if (!c) return false; const r = c.getBoundingClientRect(); return [...c.querySelectorAll('.seen-name')].map((x) => x.textContent).join() === 'Kalev,mira,reed' && c.querySelectorAll('li aim-avatar').length === 3 && c.querySelector('.seen-head').textContent === 'Read by 3 people' && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }})()")]
          if hover else
          [f"{VIEWS_EYE}.click()",
           ('a tap opens "Read by 3 people" at the eye: the three, faces and times, no Back', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu'); return !!m && m.querySelector('.menu-title strong').textContent === 'Read by 3 people' && [...m.querySelectorAll('button.item .label')].map((b) => b.textContent.trim()).join() === 'Kalev,mira,reed' && m.querySelectorAll('button.item aim-avatar').length === 3 && m.querySelectorAll('button.item .trail').length === 3 && !m.querySelector('button.views'); }})()")]),
    ], '', None, theme)


def reader_screen(theme, kind, w):
    # The picture: the menu with its views line, or (' list') the readers' list it opens.
    listed = 'list' in kind
    return (f'room views{kind} {theme}', w, 720, [
        OPEN_ROOM,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        READERS,
        TICK_ROWS,
        ('the read rows the pair and an eye saying 3, the others none', f"(() => {{ const t = {TICKS}; const e = {EYES}; return e.map((x) => x ? x.closest('.read-eye').querySelector('.read-count').textContent : '-').join() === '3,3,-,-' && e[1].closest('.read-eye').getAttribute('aria-label') === 'Read by 3 people' && t[0].parentElement.getAttribute('aria-label') === 'Read by 3 people' && t[1].parentElement.getAttribute('aria-label') === 'Read by 3 people' && t[1].querySelectorAll(':scope > path').length === 2; }})()"),
        ("others' messages the readers read carry an eye too", f"[...{CHAT}.querySelectorAll('aim-message-row')].some((r) => !r.message?.is_outgoing && r.shadowRoot.querySelector('.read-eye .read-count'))"),
        f"(() => {{ const b = {VIEWS_ROW}.shadowRoot.querySelector('.bubble').getBoundingClientRect(); {VIEWS_ROW}.shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: b.left + 10, clientY: b.top + 10 }})); }})()",
        ('the menu starts with the pair, "3 views" and three faces, labelled', f"(() => {{ const v = {VIEWS}; return !!v && v.querySelector('svg[data-icon=\"doneAll\"]') && v.querySelector('.label').textContent === '3 views' && v.querySelectorAll('.faces aim-avatar').length === 3 && v.getAttribute('aria-label') === 'Read by 3 people' && v.nextElementSibling?.classList.contains('item'); }})()"),
        ('inside the window, one line, faces overlapping', f"(() => {{ const v = {VIEWS}; const r = v.getBoundingClientRect(); const f = [...v.querySelectorAll('.faces aim-avatar')].map((a) => a.getBoundingClientRect()); return r.left >= 0 && r.right <= innerWidth && r.height < 48 && f[1].left < f[0].right; }})()"),
        *(["window.__smokeMenu = " + OVERLAYS + ".querySelector('.menu')",
        f"{VIEWS}.click()",
        ('a tap turns the same menu into who read it: Back, then newest first, each with a face and a time', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu'); return !!m && m === window.__smokeMenu && {OVERLAYS}.querySelectorAll('.menu').length === 1 && m.querySelector('.menu-title strong').textContent === 'Read by 3 people' && [...m.querySelectorAll('button.item .label')].map((b) => b.textContent.trim()).join() === 'Back,Kalev,mira,reed' && m.querySelectorAll('button.item aim-avatar').length === 3 && m.querySelectorAll('button.item .trail').length === 3 && !m.querySelector('button.views'); }})()"),
        ] if listed else []),
    ], '', None, theme)


SCREENS += reader_screens('night') + reader_screens('day')


# A 1:1 chat's reader (RV1, the user 2026-11-21: "in the right click menu
# of my friend [the avatar] is missing"): libtacky names the peer by their
# name as the reader's nick, which made the face `peer/name`, an initial.
# Pavel has a picture in the mock: the views line, the list and the eye's
# hover card show it, the one the header shows.
HAS_PICTURE = "((a) => !!a && !!a.shadowRoot.querySelector('.shape--picture img') && a.jid === 'pavel@another.im')"


def peer_reader_screen(theme, kind, w):
    listed, hover = 'list' in kind, 'hover' in kind
    steps = [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        # libtacky's own row for the peer (`message <Readers>`), his name as
        # its nick, read past the rows to come; told first, as the room's.
        "anotherim.backend.notify('mock', 'readers', { jid: 'pavel@another.im', timestamp: Date.now() * 1000 + 600e6 })",
        TICK_ROWS,
        ("the header's face is Pavel's picture", f"{HAS_PICTURE}({CHAT}.querySelector('header aim-avatar'))"),
        ("told: Pavel's row, his name as its nick", "anotherim.store.feature('readers', () => null)?.list('ann@another.im', 'pavel@another.im')[0]?.nick === 'Pavel'"),
    ]
    if hover:
        steps += [
            f"{VIEWS_EYE}.dispatchEvent(new PointerEvent('pointerenter', {{ pointerType: 'mouse' }}))",
            ("a mouse over the eye shows Pavel with his picture", f"(() => {{ const c = {VIEWS_ROW}.shadowRoot.querySelector('.seen-pop'); return !!c && [...c.querySelectorAll('.seen-name')].map((x) => x.textContent).join() === 'Pavel' && {HAS_PICTURE}(c.querySelector('li aim-avatar')); }})()"),
        ]
    else:
        steps += [
            f"(() => {{ const b = {VIEWS_ROW}.shadowRoot.querySelector('.bubble').getBoundingClientRect(); {VIEWS_ROW}.shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, cancelable: true, clientX: b.left + 10, clientY: b.top + 10 }})); }})()",
            ('the menu\'s "1 view" line shows his picture, not an initial', f"(() => {{ const v = {VIEWS}; return !!v && v.querySelector('.label').textContent === '1 view' && v.querySelectorAll('.faces aim-avatar').length === 1 && {HAS_PICTURE}(v.querySelector('.faces aim-avatar')); }})()"),
        ]
        if listed:
            steps += [
                f"{VIEWS}.click()",
                ('the list: Back, then Pavel with his picture, address and time', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu'); const it = [...m.querySelectorAll('button.item')]; return it.length === 2 && it[0].textContent.trim() === 'Back' && /^Pavel\\s*pavel@another\\.im/.test(it[1].textContent.trim()) && !!it[1].querySelector('.trail') && {HAS_PICTURE}(it[1].querySelector('aim-avatar')); }})()"),
            ]
    return (f'chat views{kind} {theme}', w, 720, steps, '', None, theme)


SCREENS += [peer_reader_screen(theme, kind, w) for theme in ('night', 'day') for kind, w in (('', 1100), (' phone', 360), (' list', 1100), (' hover', 1100))]


SCREENS += tick_screens('night') + tick_screens('day')

# Settings, Privacy, Read receipts off: no eye on our messages at all, since
# no marker of ours goes out either (the user, 2026-10-31); on again, it is back.
SCREENS += [
    ('read receipts off', 1100, 720, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        TICK_ROWS,
        ('an eye on each read row by default', f"{EYES}.filter(Boolean).length === 2"),
        "anotherim.store.settings.set('send_chat_markers', '0')",
        ('none once read receipts are off', f"{EYES}.filter(Boolean).length === 0"),
        "anotherim.store.settings.set('send_chat_markers', '1')",
        ('and back when they are on again', f"{EYES}.filter(Boolean).length === 2"),
    ]),
]

# The keys-to-review card (key-review-bar.ts; the user, 2026-10-12: "look
# at /tmp/review.png - you can do better"): over the top of Pavel's feed --
# the mock gives him an undecided device and a compromised one -- a light
# card with the plain "!" shield, what waits in words, and Review; it takes
# no height, so the feed under it starts right under the header. In Night
# and Day, at a desktop's width and a phone's.
REVIEW = f"{CHAT}.querySelector('aim-key-review-bar')"
REVIEW_BAR = f"{REVIEW}.shadowRoot.querySelector('.bar')"


def review_screens(theme):
    out = []
    for kind, w in (('', 1100), (' phone', 380)):
        out.append((f'review card{kind} {theme}', w, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            ('the card is up, saying what waits in words', f"!!{REVIEW_BAR} && {REVIEW_BAR}.querySelector('.text').textContent.trim() === '2 keys of Pavel to review'"),
            ('with the plain "!" shield, in the colour of what it sits in, and one action, Review', f"(() => {{ const s = {REVIEW_BAR}.querySelector('.glyph svg.shield'); return s.dataset.trust === 'unchecked' && getComputedStyle(s).color === getComputedStyle(s.parentElement).color && !{TINT_OF}(s, '--warning') && {REVIEW_BAR}.querySelectorAll('button, .go').length === 1 && {REVIEW_BAR}.querySelector('.go').textContent.trim() === 'Review'; }})()"),
            ("light: the surface's colour, not a brown strip, and not the window's width", f"(() => {{ const b = {REVIEW_BAR}; const d = document.createElement('span'); d.style.color = 'var(--surface)'; b.append(d); const c = getComputedStyle(d).color; d.remove(); return getComputedStyle(b).backgroundColor === c && b.getBoundingClientRect().width < {CHAT}.querySelector('.feed').getBoundingClientRect().width - 20; }})()"),
            ('it takes no room: laid over the feed, which starts right under the header', f"(() => {{ const f = {CHAT}.querySelector('.feed').getBoundingClientRect(); const above = {CHAT}.querySelector('header').getBoundingClientRect(); return getComputedStyle({REVIEW}).position === 'absolute' && {REVIEW}.parentElement === {CHAT}.querySelector('.feed') && Math.abs(f.top - above.bottom) < 1; }})()"),
            ('it floats over the top of the feed, inside the window', f"(() => {{ const b = {REVIEW_BAR}.getBoundingClientRect(); const f = {CHAT}.querySelector('.feed').getBoundingClientRect(); return b.top >= f.top && b.top - f.top < 16 && b.left >= f.left && b.right <= f.right; }})()"),
            f"window.__top = {CHAT}.querySelector('.scroll').scrollTop; {REVIEW}.style.display = 'none'",
            ('and the feed does not move when it goes', f"{CHAT}.querySelector('.scroll').scrollTop === window.__top"),
            f"{REVIEW}.style.display = ''",
        ], '', None, theme))
    return out


SCREENS += review_screens('night') + review_screens('day')

# A chat through a gateway (state/gateway-chat.ts; the user, 2026-10-25,
# deciding against faking OMEMO through gateways: "yes, let's say about
# it. but how do we tell about it? i mean, how do you differ telegram
# gateway from matrix gateway?"; 2026-10-26: "the padlock should say 'No
# end-to-end encryption' and not 'Via Telegram'"): the mock's Mari Kask is
# a Telegram user at telegram.another.im. Her contact card's Encryption
# tile says "Not encrypted", its hover naming Telegram, and
# opens the why in place of a device list; the chat's padlock is the open
# one in the same words, its menu with no OMEMO switch under the why
# naming the gateway; no red rows, no keys to review; the closable card
# says it in the gateway's words (the user, 2026-10-25: "be closable, but
# have no idea only with transports or in any chat"). A Telegram group at
# the gateway's domain (the mock's `gateway_room`, room_status reason
# `gateway` as libtacky's groups branch says) has the same padlock and
# menu, the gateway's Encryption information and the words on its
# details' row. In Night and Day, at a desktop's width and a phone's.
TG_PEER = '100200300@telegram.another.im'
TG_ROOM = '-1001234567@telegram.another.im'
NO_E2E = 'Not encrypted'
TG_WHY = 'Not end-to-end encrypted: the Telegram gateway at telegram.another.im reads your messages to pass them on.'
TG_CARD = 'Messages go through the Telegram gateway and are not end-to-end encrypted'
# The padlock's words and its tap menu (the user, 2026-11-04: "just 'not end
# to end encrypted'"): one line, no why under it, no switch and no Encryption
# information; a Telegram contact's has the Telegram secret chat under it, a
# gateway's room the line alone. The why is the window's, a right click away.
PADLOCK_LINE = 'Not end-to-end encrypted'
def gateway_menu(labels):
    return f"(() => {{ const items = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((i) => i.querySelector('.label').textContent.trim()); const head = {OVERLAYS}.querySelector('.menu .menu-title'); return items.join('|') === {'|'.join(labels)!r} && !{OVERLAYS}.querySelector('.menu [role=menuitemcheckbox]') && head.querySelector('strong').textContent === {PADLOCK_LINE!r} && !head.querySelector('span'); }})()"
GATEWAY_LOCK = f"!!{LOCK} && {LOCK}.classList.contains('lock--off') && !!{LOCK}.querySelector('svg[data-icon=lockOpen]') && {LOCK}.title === {PADLOCK_LINE!r}"
GATEWAY_WINDOW = f"(() => {{ const w = {sheet('aim-encryption-info')}; return w.querySelector('.status.gateway .title').textContent.trim() === {NO_E2E!r} && w.querySelector('.status.gateway .why').textContent.trim() === {TG_WHY!r} && !w.querySelector('aim-trust-list') && !w.querySelector('.members') && !w.querySelector('[data-group=omemo-mode]'); }})()"
LOCK_INSIDE_HEADER = f"(() => {{ const l = {LOCK}.getBoundingClientRect(); const h = {CHAT}.querySelector('header').getBoundingClientRect(); return l.width > 0 && l.left >= h.left && l.right <= h.right + 0.5 && l.top >= h.top && l.bottom <= h.bottom + 0.5; }})()"


def gateway_screens(theme, width=1100):
    phone = ' phone' if width < 600 else ''
    return [
        (f'gateway contact {theme}{phone}', width, 720, [
            f"anotherim.store.ui.open('contact-info', {{ acc: 'ann@another.im', jid: '{TG_PEER}' }})",
            "",
            ('the Encryption tile says Not encrypted under an open padlock, its hover naming Telegram', f"(() => {{ const t = {CI}.querySelector('.tiles .tile.encryption.gateway'); return !!t && t.querySelector('.word').textContent.trim() === {NO_E2E!r} && !!t.querySelector('svg[data-icon=lockOpen]') && t.title === {TG_CARD!r}; }})()"),
            ('its words are whole, inside the tile, on no more than three lines', f"(() => {{ const t = {CI}.querySelector('.tile.encryption'); const w = t.querySelector('.word'); const r = w.getBoundingClientRect(); const b = t.getBoundingClientRect(); return w.scrollWidth <= w.clientWidth + 0.5 && r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && r.bottom <= b.bottom + 0.5 && r.height <= 3 * 1.3 * parseFloat(getComputedStyle(w).fontSize); }})()"),
            ('the other tiles keep their size: Message is not shrunk for it', f"getComputedStyle({CI}.querySelector('.tile.message .word')).fontSize === getComputedStyle({CI}.querySelector('.tile.message')).fontSize"),
            ('the tiles are one height', f"new Set([...{CI}.querySelectorAll('.tiles .tile')].map((t) => Math.round(t.getBoundingClientRect().height))).size === 1"),
            ('every word is whole', TILE_WORDS_WHOLE),
            f"{CI}.querySelector('.tile.encryption').click()",
            ('it opens the why, naming the gateway, and no device list', GATEWAY_WINDOW),
            # Back to the card, so the picture is the tile.
            "anotherim.store.ui.close()",
            "void 0",
            ('back on the card', f"!!{CI}.querySelector('.tile.encryption.gateway')"),
        ], '', None, theme),
        (f'gateway chat {theme}{phone}', width, 720, [
            f"localStorage.removeItem('anotherim.plainNotice.closed'); anotherim.store.openChat('{TG_PEER}')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            ('the padlock is the open one, saying Not end-to-end encrypted', GATEWAY_LOCK),
            ('in the header', LOCK_INSIDE_HEADER),
            ('no red row, no keys to review', f"{ROWS}.length > 0 && {ROWS}.every((r) => !r.shadowRoot.querySelector('.bubble--danger, .danger-line')) && !{CHAT}.querySelector('aim-key-review-bar')?.shadowRoot?.querySelector('.bar')"),
            ('the closable card says the gateway, under the open padlock', f"(() => {{ const c = {CHAT}.querySelector('.feed > .plain-card'); return !!c && c.querySelector('.text').textContent.trim() === {TG_CARD!r} && !!c.querySelector('svg[data-icon=lockOpen]') && !!c.querySelector('.close'); }})()"),
            f"{LOCK}.click()",
            ('its menu is the line and Start secret chat…, no switch, no why, no Encryption information', gateway_menu(['Start secret chat…'])),
            ('the menu is inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth + 0.5 && m.bottom <= innerHeight + 0.5; }})()"),
        ], '', None, theme),
        (f'gateway room {theme}{phone}', width, 720, [
            "anotherim.backend.notify('mock', 'gateway_room', {})",
            f"anotherim.store.openChat('{TG_ROOM}')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "void 0",
            ("the Telegram group's padlock is the open one, saying Not end-to-end encrypted", GATEWAY_LOCK),
            ('in the header', LOCK_INSIDE_HEADER),
            f"{LOCK}.click()",
            ('its menu is the line alone', gateway_menu([])),
            "anotherim.store.ui.closeMenu()",
            LOCK_HOLD,
            "void 0",
            ('its Encryption information is the why, with no members and no versions', GATEWAY_WINDOW),
        ], '', None, theme),
        (f'gateway room details {theme}{phone}', width, 720, [
            "anotherim.backend.notify('mock', 'gateway_room', {})",
            "void 0",
            f"anotherim.store.ui.open('muc-details', {{ acc: 'ann@another.im', jid: '{TG_ROOM}' }})",
            "void 0",
            ("its details' encryption row says Not encrypted by the open padlock", f"(() => {{ const r = {sheet('aim-muc-details')}.querySelector('.row-button.encryption-info'); return !!r && r.classList.contains('off') && r.querySelector('.encryption-state').textContent.trim() === {NO_E2E!r} && !!r.querySelector('svg[data-icon=lockOpen]'); }})()"),
            ('the card fits the sheet', f"(() => {{ const r = {sheet('aim-muc-details')}; const b = r.querySelector('aim-sheet'); return b.shadowRoot.querySelector('.body').scrollWidth <= b.shadowRoot.querySelector('.body').clientWidth + 1; }})()"),
        ], '', None, theme),
    ]


SCREENS += gateway_screens('night') + gateway_screens('day') + gateway_screens('night', 380) + gateway_screens('day', 380)

# Room settings (the user, 2026-11-04: "it seems that it's impossible to edit
# room settings -- for example make it closed"): the owner's configuration
# form (XEP-0045 §10.2) from the room's details, as Conversations presents it
# -- the everyday fields as the app's own rows, the rest of the server's form
# folded under More settings (views/sheets/room-settings.ts). The mock's
# tacky room, which ann owns, answers with an ejabberd-shaped form.
RS = sheet('aim-room-settings')
RS_BODY = f"{RS}.querySelector('aim-sheet').shadowRoot.querySelector('.body')"
RS_DF = f"{RS}.querySelector('aim-data-form').shadowRoot"
OPEN_ROOM_SETTINGS = [
    "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
    "void 0",
    ('the room details offer Room settings to its owner', f"!!{sheet('aim-muc-details')}.querySelector('.row-button.room-settings')"),
    f"{sheet('aim-muc-details')}.querySelector('.row-button.room-settings').click()",
    "void 0",
    ('the room answers with its form', f"!!{RS}.querySelector('form#room-settings')"),
]


def room_settings_screens(theme, width=1100):
    phone = ' phone' if width < 600 else ''
    fits = ('the sheet does not scroll sideways', f"{RS_BODY}.scrollWidth <= {RS_BODY}.clientWidth + 1")
    out = [
        (f'room settings {theme}{phone}', width, 720, OPEN_ROOM_SETTINGS + [
            ('three cards of rows, then More settings', f"[...{RS}.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label')).join() === 'Room,Who can join,In the room,More settings'"),
            ("the name is the room's", f"{RS}.querySelector('#cfg-roomname').value === 'tacky'"),
            ('Members only is a switch, on (the mock room is closed)', f"{RS}.querySelector('.switch.cfg-membersonly').getAttribute('aria-checked') === 'true'"),
            ('who sees real addresses, in our words', f"[...{RS}.querySelectorAll('[data-group=cfg-whois] [role=radio]')].map((b) => b.textContent.trim()).join() === 'Moderators,Everyone'"),
            ('the rest is folded', f"{RS}.querySelector('#cfg-rest').hidden"),
            ('Save waits for a change', f"{RS}.querySelector('.save').disabled"),
            fits,
        ], '', None, theme),
        (f'room settings more {theme}{phone}', width, 720, OPEN_ROOM_SETTINGS + [
            f"{RS}.querySelector('.more-toggle').click()",
            "void 0",
            ("the rest is the server's form, drawn by the data form", f"!{RS}.querySelector('#cfg-rest').hidden && !!{RS_DF}.querySelector('[id=\"f-public_list\"]') && !{RS_DF}.querySelector('[id=\"f-muc#roomconfig_membersonly\"]')"),
            f"{RS}.querySelector('.more-toggle').scrollIntoView()",
            fits,
        ], '', None, theme),
    ]
    if width >= 600 and theme == 'night':
        out.append((f'room settings saved {theme}{phone}', width, 720, OPEN_ROOM_SETTINGS + [
            f"{RS}.querySelector('.switch.cfg-membersonly').click()",
            "void 0",
            ('a change wakes Save', f"!{RS}.querySelector('.save').disabled"),
            f"{RS}.querySelector('.save').click()",
            "void 0",
            ('saved: the sheet goes, the toast says so', f"!anotherim.store.ui.state.sheets.some((x) => x.kind === 'room-settings') && anotherim.store.ui.state.toast === 'Room settings saved'"),
            # Open again: the room keeps what it was told.
            f"{sheet('aim-muc-details')}.querySelector('.row-button.room-settings').click()",
            "void 0",
            ('the room is open to anyone now', f"{RS}.querySelector('.switch.cfg-membersonly').getAttribute('aria-checked') === 'false'"),
        ], '', None, theme))
    if theme == 'day' or width >= 600:
        out.append((f'room settings refused {theme}{phone}', width, 720, OPEN_ROOM_SETTINGS + [
            f"{RS}.querySelector('.more-toggle').click()",
            "void 0",
            f"(() => {{ const b = {RS_DF}.querySelector('[id=\"f-muc#roomconfig_passwordprotectedroom\"]'); b.checked = true; b.dispatchEvent(new Event('change')); }})()",
            "void 0",
            f"{RS}.querySelector('.save').click()",
            "void 0",
            ("the room's refusal stays on the sheet", f"{RS}.querySelector('.refused') && {RS}.querySelector('.refused').textContent.includes('needs a password') && anotherim.store.ui.state.sheets.some((x) => x.kind === 'room-settings')"),
            f"{RS}.querySelector('.refused').scrollIntoView()",
            fits,
        ], '', None, theme))
    return out


SCREENS += room_settings_screens('night') + room_settings_screens('day') + room_settings_screens('night', 380) + room_settings_screens('day', 380)

# The network's mark on a gateway contact's picture, at the top left and at
# the status dot's size, the dot kept at the bottom right
# (state/network-badge.ts; the user, 2026-10-25: "small telegram logo ...
# not only telegram - if this contact is from foreign network - show its
# network logo. option, enabled by default. nearby status circle in
# settings"; 2026-11-04: "it should be same size"; 2026-11-07: "the old
# style: the presence dot back in its usual corner for every contact,
# Telegram ones included, and the network badge in the top-left corner"):
# the chat list, the chat's header, the contact's card, the Contacts window,
# and the switch under Show status dots.
TG_FACE = f"[...{LIST}.querySelectorAll('.face')].find((f) => f.querySelector('aim-avatar').jid === '{TG_PEER}')"
BADGE_AT_TOP_LEFT = f"""(a) => {{ const n = ({NET})(a); if (!n) return false; const r = a.getBoundingClientRect(); const b = n.getBoundingClientRect(); return b.width >= 11.5 && b.width <= 25 && Math.abs(b.width - b.height) < 0.5 && b.left - r.left >= -1.5 && b.top - r.top >= -1.5 && b.left + b.width / 2 < r.left + r.width * 0.25 && b.top + b.height / 2 < r.top + r.height * 0.25; }}"""
def network_badge_screens(theme, width=1100):
    phone = ' phone' if width < 600 else ''
    out = [
        (f'network badge list {theme}{phone}', width, 720, [
            f"anotherim.store.settings.set('status_dots', '1')",
            # The mock's rows carry no presence: Mari online, her row wears the badge and the online dot.
            f"(() => {{ const l = {SHELL}.querySelector('aim-chat-list'); l.chats = l.chats.map((c) => c.jid === '{TG_PEER}' ? {{ ...c, presence: 'available' }} : c); }})()",
            ('her row keeps its status dot, green, at the bottom right, on the picture\'s circle', f"(() => {{ const f = {TG_FACE}; const d = f.querySelector('.dot.dot--good'); return !!d && {ON_CIRCLE}(d, f.querySelector('aim-avatar'), 'br'); }})()"),
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            ("the Telegram contact's row wears Telegram's mark at the picture's top left, opposite the dot", f"(() => {{ const f = {TG_FACE}; const a = f.querySelector('aim-avatar'); const n = ({NET})(a); return ({BADGE_AT_TOP_LEFT})(a) && n.classList.contains('net--telegram') && n.getAttribute('aria-label') === 'Telegram contact' && n.title === 'Telegram contact'; }})()"),
            ("it is the dot's size (12px on the 40px face), centred on the picture's circle at the top left, the dot's place mirrored", f"(() => {{ const f = {TG_FACE}; const a = f.querySelector('aim-avatar'); const b = ({NET})(a).getBoundingClientRect(); return Math.abs(b.width - 12) <= 0.5 && {ON_CIRCLE}(({NET})(a), a, 'tl'); }})()"),
            ('the badge and the dot do not overlap', f"(() => {{ const f = {TG_FACE}; const n = ({NET})(f.querySelector('aim-avatar')).getBoundingClientRect(); const d = f.querySelector('.dot').getBoundingClientRect(); return n.right <= d.left || n.bottom <= d.top; }})()"),
            ('no XMPP contact wears one', f"[...{LIST}.querySelectorAll('.face aim-avatar')].filter((a) => !!({NET})(a)).every((a) => a.jid.endsWith('@telegram.another.im'))"),
            # One ring for the dot, the badge and our own dot (the user,
            # 2026-11-05: "unificate the status and network circles ...
            # reduce the status border by 1px, make it not #000 but a bit
            # lighter ... and then add same to the badge").
            f"(() => {{ const l = {SHELL}.querySelector('aim-chat-list'); l.chats = l.chats.map((c) => c.jid === 'pavel@another.im' ? {{ ...c, presence: 'available' }} : c); }})()",
            ('a 1px ring of one colour on the dot, the badge and our own dot, lighter than the surface on Night and darker on Day',
             f"(() => {{ const f = [...{LIST}.querySelectorAll('.face')].find((x) => x.querySelector('aim-avatar')?.jid === 'pavel@another.im'); const els = [f?.querySelector('.dot'), ({NET})(({TG_FACE}).querySelector('aim-avatar')), {LIST}.querySelector('.me .state')]; if (els.some((e) => !e)) return false; const cs = els.map((e) => getComputedStyle(e)); const lum = (c) => c.match(/\\d+/g).slice(0, 3).reduce((a, b) => a + +b, 0); const ring = cs[0].borderTopColor; const surface = getComputedStyle({SHELL}.querySelector('aim-chat-list')).backgroundColor; return cs.every((c) => c.borderTopWidth === '1px' && c.borderTopStyle === 'solid' && c.borderTopColor === ring) && ring !== surface && ({json.dumps(theme == 'night')} ? lum(ring) > lum(surface) : lum(ring) < lum(surface)); }})()"),
            ("the dot and the badge are one box, mirrored corners", f"(() => {{ const f = [...{LIST}.querySelectorAll('.face')].find((x) => x.querySelector('aim-avatar')?.jid === 'pavel@another.im'); const d0 = f.querySelector('.dot').getBoundingClientRect(); const r0 = f.querySelector('aim-avatar').getBoundingClientRect(); const d = [d0.width, d0.height, r0.right - d0.right, r0.bottom - d0.bottom]; const ta = ({TG_FACE}).querySelector('aim-avatar'); const n0 = ({NET})(ta).getBoundingClientRect(); const r1 = ta.getBoundingClientRect(); const n = [n0.width, n0.height, n0.left - r1.left, n0.top - r1.top]; return d.every((v, i) => Math.abs(v - n[i]) <= 0.5); }})()"),
        ], '', None, theme),
        # #91: our own dot and line in Extended away's and Free to chat's colours, as Set status draws them, not grey and red.
        (f'own status colours {theme}{phone}', width, 720, [
            "void anotherim.store.api.presenceSet('ann@another.im', 'xa')",
            ('Extended away: our dot the orange ring and the line under our name in the same orange, not red',
             f"(() => {{ const l = {LIST}; const d = l.querySelector('.me .state'); const w = l.querySelector('.heading .presence'); if (!d || !w || !d.classList.contains('dot--xa')) return false; const p = document.createElement('span'); p.style.color = 'var(--negative)'; l.appendChild(p); const red = getComputedStyle(p).color; p.remove(); const c = getComputedStyle(w).color; return getComputedStyle(d).boxShadow.includes(c) && c !== red; }})()"),
            "void anotherim.store.api.presenceSet('ann@another.im', 'chat')",
            ('Free to chat: our dot and the line in its lighter green, not grey',
             f"(() => {{ const l = {LIST}; const d = l.querySelector('.me .state'); const w = l.querySelector('.heading .presence'); if (!d || !w || !d.classList.contains('dot--free')) return false; const p = document.createElement('span'); p.style.color = 'var(--text-dim)'; l.appendChild(p); const dim = getComputedStyle(p).color; p.remove(); const bg = getComputedStyle(d).backgroundColor; return bg === getComputedStyle(w).color && bg !== dim; }})()"),
            "void anotherim.store.api.presenceSet('ann@another.im', 'available')",
        ], '', None, theme),
    ]
    if phone:
        return out
    out += [
        (f'network badge chat {theme}', width, 720, [
            f"anotherim.store.openChat('{TG_PEER}')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            ("the chat header's picture wears it too", f"({BADGE_AT_TOP_LEFT})({CHAT}.querySelector('.who-button aim-avatar'))"),
            ("the pictures beside the messages wear none", f"[...{CHAT}.querySelectorAll('aim-message-row')].every((r) => [...r.shadowRoot.querySelectorAll('aim-avatar')].every((a) => !({NET})(a)))"),
        ], '', None, theme),
        (f'network badge contact info {theme}', width, 720, [
            f"anotherim.store.ui.open('contact-info', {{ acc: 'ann@another.im', jid: '{TG_PEER}' }})",
            "",
            ("the card's big picture wears it, scaled up to 24px, on the picture's circle", f"(() => {{ const a = {CI}.querySelector('.head aim-avatar'); return ({BADGE_AT_TOP_LEFT})(a) && Math.abs(({NET})(a).getBoundingClientRect().width - 24) <= 0.5 && {ON_CIRCLE}(({NET})(a), a, 'tl'); }})()"),
        ], '', None, theme),
        (f'network badge contacts {theme}', width, 720, [
            "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
            "",
            ("the Contacts window's row wears it", f"(() => {{ const a = [...{CB}.querySelectorAll('aim-avatar')].find((x) => x.jid === '{TG_PEER}'); return !!a && ({BADGE_AT_TOP_LEFT})(a); }})()"),
            ("every badge and dot in the Contacts window sits on its picture's circle, mirrored", faces_on_circle(CB, need_dot=False, need_badge=True)),
        ], '', None, theme),
        (f'network badge setting {theme}', width, 720, [
            "anotherim.store.ui.open('preferences', { section: 'appearance' })",
            "",
            # A switch each for the dots and the badges (the user, 2026-11-12; one switch from 2026-11-04 until then).
            ('two switches, "Show status dots" and "Show network badges", both on, no subtitles', f"(() => {{ const d = {PREFS}.querySelector('.status-dots'); const n = {PREFS}.querySelector('.network-badges'); if (!d || !n) return false; return d.getAttribute('aria-checked') === 'true' && n.getAttribute('aria-checked') === 'true' && d.closest('.row').querySelector('.title').textContent === 'Show status dots' && n.closest('.row').querySelector('.title').textContent === 'Show network badges' && !d.closest('.row').querySelector('.sub') && !n.closest('.row').querySelector('.sub'); }})()"),
            f"{PREFS}.querySelector('.network-badges').scrollIntoView({{ block: 'center' }})",
            "",
            f"{PREFS}.querySelector('.network-badges').click()",
            ('badges off: the list wears no badge', f"anotherim.store.settings.get('network_badges') === '0' && [...{LIST}.querySelectorAll('.face aim-avatar')].every((a) => !({NET})(a))"),
            f"(() => {{ const l = {SHELL}.querySelector('aim-chat-list'); l.chats = l.chats.map((c) => c.jid === '{TG_PEER}' ? {{ ...c, presence: 'available' }} : c); }})()",
            ('the dots kept', f"!!{LIST}.querySelector('.face .dot')"),
            f"{PREFS}.querySelector('.network-badges').click()",
            f"{PREFS}.querySelector('.status-dots').click()",
            ('dots off: no dot, the badges kept', f"anotherim.store.settings.get('status_dots', '1') === '0' && [...{LIST}.querySelectorAll('.face aim-avatar')].some((a) => !!({NET})(a)) && !{LIST}.querySelector('.face .dot')"),
            f"{PREFS}.querySelector('.status-dots').click()",
        ], '', None, theme),
    ]
    return out


# Every network's mark, on pictures of three sizes, for a look at them: the
# mock's gateways are Telegram's alone, so the others are listed here.
NET_KINDS = ['telegram', 'matrix', 'whatsapp', 'signal', 'discord', 'irc', 'sms', 'facebook', 'slack', 'skype', 'smtp', 'xyz']
def network_marks_screen(theme):
    services = [{'jid': f'{k}.gw.example', 'name': '', 'category': 'gateway', 'type': k, 'features': [], 'identities': [{'category': 'gateway', 'type': k, 'name': ''}]} for k in NET_KINDS]
    faces = ''.join(f'<div style="display:flex;gap:24px;align-items:center;padding:8px"><aim-avatar style="--size:{z}px" data-k="{k}"></aim-avatar></div>' for z in (28, 40, 72) for k in NET_KINDS)
    return (f'network badge marks {theme}', 1100, 720, [
        f"anotherim.store.feature('gateways', () => null).apply('ann@another.im', {json.dumps(services)})",
        f"""(() => {{ const d = document.createElement('div'); d.id = 'nb-marks'; d.style.cssText = 'position:fixed;inset:0;z-index:9999;background:var(--surface);display:grid;grid-template-columns:repeat(12, 88px);align-content:start;padding:16px'; d.innerHTML = {json.dumps(faces)}; document.body.appendChild(d); for (const a of d.querySelectorAll('aim-avatar')) {{ a.acc = 'ann@another.im'; a.jid = 'someone@' + a.dataset.k + '.gw.example'; a.name = a.dataset.k; }} }})()""",
        ('every picture wears its mark', "[...document.querySelectorAll('#nb-marks aim-avatar')].every((a) => !!a.shadowRoot.querySelector('.net svg'))"),
    ], '', None, theme)


SCREENS += [network_marks_screen('night'), network_marks_screen('day')]
SCREENS += network_badge_screens('night') + network_badge_screens('day') + network_badge_screens('night', 380) + network_badge_screens('day', 380)

# Matrix's own end-to-end encryption (matrix-e2ee-design.md §5; the user,
# 2026-10-25: "let's start the Matrix plan ...", "just go"), on the mock's
# Matrix world (mock/matrix.ts, added by `mock.matrix`): Bob of matrix.org in
# an encrypted DM (two devices, neither verified), Dave in a plain one, and
# the encrypted Matrix lounge. The DM's header wears the shield and its rows
# theirs; a message waiting for its key is the pill, and turns into the
# message when asked again; a retracted row says Show history; his file
# waits for a tap; the call button is there (the gateway carries calls);
# the Matrix keys window lists Bob's devices, each trust word opening
# Matrix's menu (0.8's OMEMO keys window's pattern); the emoji
# verification shows the seven emoji, and a request from Bob asks Accept or
# Ignore; a room says it is encrypted on Matrix. In Night and Day.
# Matrix end-to-end encryption is experimental, on unless the installation
# setting matrix_e2e_enabled is 0 (libtacky 1.3.0; off by default in 1.2,
# the user's 2026-11-07 "ship it into app, test it and switch off by
# default"): these screens switch it on first, and the "matrix off" ones
# switch it off and check that, off, Bob's chat is an ordinary gateway chat
# with nothing of Matrix's own encryption on it.
MX_ON = "anotherim.store.settings.set('matrix_e2e_enabled', '1')"
MX_OFF = "anotherim.store.settings.set('matrix_e2e_enabled', '0')"
MX_ADD = "anotherim.backend.notify('mock', 'matrix', {})"
MX_BOB = 'bob%matrix.org@matrix.another.im'
MX_DAVE = 'dave%matrix.org@matrix.another.im'
MX_ROOM = '!lounge%matrix.org@matrix.another.im'
MX = "anotherim.store.feature('matrix', () => null)"
MX_SAS = f"{SHELL}.querySelector('aim-matrix-sas').shadowRoot"
MX_EI = f"{OVERLAYS}.querySelector('aim-encryption-info').shadowRoot"
MX_UTD = f"{CHAT}.querySelector('aim-matrix-utd-row')"


def matrix_screens(theme):
    return [
        (f'matrix dm {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.openChat('{MX_BOB}')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            ('the padlock is the shield, not verified yet', f"{LOCK}.querySelector('.matrix-shield')?.dataset.matrixTrust === 'unverified'"),
            ('its title says Via Matrix, end-to-end encrypted', f"{LOCK}.querySelector('.sr-only').textContent.includes('Via Matrix, end-to-end encrypted')"),
            ("Bob's rows wear the Matrix shield", f"{ROWS}.some((r) => !r.message?.is_outgoing && r.shadowRoot.querySelector('.meta .omemo.matrix svg.shield'))"),
            ('the message waiting for its key is the pill', f"!!{MX_UTD} && {MX_UTD}.shadowRoot.querySelector('.pill .what').textContent === 'Waiting for the key…'"),
            ('the retracted row says Show history', f"{ROWS}.some((r) => r.message?.retracted && r.shadowRoot.querySelector('.show-history')?.textContent.trim() === 'Show history')"),
            ('no "not encrypted" card over the chat', f"!{CHAT}.querySelector('.plain-card')"),
            ("his file is an mxc share", f"{ROWS}.some((r) => !r.message?.is_outgoing && JSON.stringify(r.message ?? {{}}).includes('mxc://'))"),
            ('the call button is there', f"!!{CHAT}.querySelector('.tool.call')"),
        ], '', None, theme),
        (f'matrix key arrives {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.openChat('{MX_BOB}')",
            "",
            f"{MX_UTD}.shadowRoot.querySelector('.pill').click()",
            "",
            ('asked again, the key came and the pill is the message', f"!{MX_UTD} && {ROWS}.some((r) => r.message?.content?.body?.startsWith('The key came after all'))"),
        ], '', None, theme),
        (f'matrix encryption info {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.ui.open('encryption-info', {{ acc: 'ann@another.im', jid: '{MX_BOB}' }})",
            "",
            ('the window says Via Matrix, end-to-end encrypted', f"{MX_EI}.querySelector('.status.matrix .title').textContent.trim() === 'Via Matrix, end-to-end encrypted'"),
            ('the window is Matrix keys', f"{MX_EI}.querySelector('aim-sheet').getAttribute('heading') === 'Matrix keys'"),
            ("Bob's two devices, each with its trust word", f"{MX_EI}.querySelectorAll('.matrix-member[data-mxid=\"@bob:matrix.org\"] .mx-device button.trust').length === 2"),
            ('and Verify with emoji', f"!!{MX_EI}.querySelector('.matrix-member .verify-emoji')"),
            ('our own devices, cross-signed', f"{MX_EI}.querySelectorAll('.matrix-own .mx-device').length === 2"),
            f"{MX_EI}.querySelector('.matrix-member .mx-device button.trust').click()",
            "",
            ("the word opens Matrix's menu", "anotherim.store.ui.state.menu?.items.map((i) => i.label).join() === 'Verified,Not verified,Blocked'"),
        ], '', None, theme),
        (f'matrix verify {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.openChat('{MX_BOB}')",
            f"{MX}.verify('ann@another.im', '@bob:matrix.org')",
            "", "", "",
            ('the sheet shows the seven emoji with their names, in one row', f"(() => {{ const l = [...{MX_SAS}.querySelectorAll('.emoji li')]; return l.length === 7 && l[0].querySelector('.name').textContent === 'Dog' && l.every((x) => Math.abs(x.getBoundingClientRect().top - l[0].getBoundingClientRect().top) < 1); }})()"),
            ("named as their chat names Bob", f"{MX_SAS}.querySelector('aim-sheet').getAttribute('heading').startsWith('Verify Bob')"),
            ('with the numbers and They match', f"!!{MX_SAS}.querySelector('.decimal') && !!{MX_SAS}.querySelector('button.match')"),
        ], '', None, theme),
        (f'matrix verify phone {theme}', 380, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.openChat('{MX_BOB}')",
            f"{MX}.verify('ann@another.im', '@bob:matrix.org')",
            "", "", "",
            ('the seven emoji fit the phone, four and three', f"(() => {{ const l = [...{MX_SAS}.querySelectorAll('.emoji li')]; return l.length === 7 && l.every((x) => x.getBoundingClientRect().right <= innerWidth) && new Set(l.map((x) => Math.round(x.getBoundingClientRect().top))).size === 2; }})()"),
        ], '', None, theme),
        (f'matrix request {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            "anotherim.backend.notify('mock', 'matrixRequest', {})",
            "",
            ('Bob asks to verify: Accept or Ignore', f"{MX_SAS}.querySelector('aim-sheet').getAttribute('heading') === 'Verification request' && !!{MX_SAS}.querySelector('button.accept') && !!{MX_SAS}.querySelector('button.ignore')"),
        ], '', None, theme),
        (f'matrix room {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.openChat('{MX_ROOM}')",
            "",
            ('the room says it is encrypted on Matrix', f"{LOCK}.querySelector('.sr-only').textContent.includes('This room is encrypted on Matrix')"),
            ('with the mixed shield (Carol verified, Bob not)', f"{LOCK}.querySelector('.matrix-shield')?.dataset.matrixTrust === 'mixed'"),
        ], '', None, theme),
        (f'matrix plain {theme}', 1100, 720, [
            MX_ON,
            MX_ADD,
            f"anotherim.store.openChat('{MX_DAVE}')",
            "",
            ('the padlock is open, offering to encrypt', f"!!{LOCK}.querySelector('svg[data-icon=lockOpen]') && {LOCK}.querySelector('.sr-only').textContent.includes('Not encrypted')"),
        ], '', None, theme),
        (f'matrix off dm {theme}', 1100, 720, [
            MX_OFF,
            MX_ADD,
            f"anotherim.store.openChat('{MX_BOB}')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "",
            ('switched off', "anotherim.store.settings.get('matrix_e2e_enabled', '1') === '0'"),
            ('no Matrix shield on the padlock', f"!{LOCK}?.querySelector('.matrix-shield')"),
            ('the padlock says nothing of Matrix', f"!({LOCK}?.textContent ?? '').includes('Matrix')"),
            ("Bob's rows wear no Matrix shield", f"!{ROWS}.some((r) => r.shadowRoot.querySelector('.meta .omemo.matrix'))"),
            ('no Matrix key pill', f"!{MX_UTD}"),
        ], '', None, theme),
        (f'matrix off keys {theme}', 1100, 720, [
            MX_OFF,
            MX_ADD,
            f"anotherim.store.ui.open('encryption-info', {{ acc: 'ann@another.im', jid: '{MX_BOB}' }})",
            "",
            ('the window is no Matrix keys window', f"{MX_EI}.querySelector('aim-sheet')?.getAttribute('heading') !== 'Matrix keys' && !{MX_EI}.querySelector('.matrix-member, .matrix-own, .status.matrix')"),
        ], '', None, theme),
        (f'matrix off request {theme}', 1100, 720, [
            MX_OFF,
            MX_ADD,
            "anotherim.backend.notify('mock', 'matrixRequest', {})",
            "",
            ('a verification request is not taken in', f"!{MX_SAS}.querySelector('aim-sheet')"),
        ], '', None, theme),
    ]


SCREENS += matrix_screens('night') + matrix_screens('day')

# The desktop app's windows (state/windows.ts; the user, 2026-10-12: 'in
# "More..." account menu add "New window"'; since 2026-10-27 in the "…" and
# the aux account menu, and Ctrl+N), over the mock's stand-in
# (`?windows`, boot.ts), which lists the windows asked for and makes none:
# the aux account menu has Open new window right after Settings
# (2026-11-05; the click's menu before), Ctrl+N, and an account's right-click opens "Open in this
# window" and "Open in new window" (Account settings left it on
# 2026-10-27). Then a page booted as window 2 on the account, as the shell
# opens one: the chats, that account in front, and no notices of its own. Two real windows over one backend are the desktop
# app's alone, so nothing here shows the second window beside the first.
SCREENS += [
    ('account menu new window', 1100, 720, [
        f"{LIST}.querySelector('.title .me').click()",
        ('not in the menu a click opens', f"!!{MENU} && ![...{MENU}.querySelectorAll('button.item .label')].some((l) => l.textContent.trim() === 'Open new window')"),
        "anotherim.store.ui.closeMenu()",
        f"{LIST}.querySelector('.title .me').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
        ('the aux menu: a line, Settings, then Open new window', f"(() => {{ const k = [...{MENU}.children].filter((c) => c.matches('button.item, .sep')).map((c) => c.matches('.sep') ? '-' : (c.querySelector('.label .line1') || c.querySelector('.label')).textContent.trim()); const i = k.indexOf('Settings'); return i > 0 && k[i - 1] === '-' && k[i + 1] === 'Open new window'; }})()"),
        f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Open new window').click()",
        ('the window asked for on the account in front', "JSON.stringify(window.__openedWindows) === JSON.stringify(['ann@another.im'])"),
        "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, bubbles: true, composed: true, cancelable: true }))",
        ('Ctrl+N asks for another', "JSON.stringify(window.__openedWindows) === JSON.stringify(['ann@another.im', 'ann@another.im'])"),
        f"{LIST}.querySelector('.title .me').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
        f"{MENU}.querySelector('button.item').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
        ("the account's own menu: Open in this window, Open in new window", f"[...{MENU}.querySelectorAll('button.item .label')].map((l) => l.textContent.trim()).join('|') === 'Open in this window|Open in new window'"),
    ], '&windows'),
    ('second window', 1100, 720, [
        ('the chats, with the account asked for in front', f"!!{LIST} && anotherim.store.state.activeAccount === 'ann@another.im' && anotherim.store.state.chats.length > 0"),
        ('no notices of its own', "anotherim.store.feature('notifications', () => 'none') === 'none'"),
    ], '&window=2&acc=ann%40another.im'),
]
# The modal layers from the keyboard (views/modal-layer.ts; UI audit 0.7.9
# K1-K3): a sheet, the confirm dialog and the popup menu leave the window
# behind them inert (a chat row cannot take the focus), Tab goes round them,
# the focus comes back to what opened them, and the menu's Home, End and
# type-ahead. Synthetic keys: the engine moves nothing itself, the layer's
# own handlers do.
DEEP_ACTIVE = "(() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; })()"
def key_js(target, key, shift=False):
    return f"{target}.dispatchEvent(new KeyboardEvent('keydown', {{ key: '{key}', shiftKey: {'true' if shift else 'false'}, bubbles: true, composed: true, cancelable: true }}))"
LAYER_SHEET = f"{OVERLAYS}.querySelector('aim-presence-sheet').shadowRoot.querySelector('aim-sheet')"
ROW_TAKES_FOCUS = f"(() => {{ const b = {LIST}.querySelector('li button.row'); b.focus(); const ok = {DEEP_ACTIVE} === b; b.blur(); return ok; }})()"
IN_LAYER_SHEET = f"(() => {{ const s = {LAYER_SHEET}; for (let n = {DEEP_ACTIVE}; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if (n === s) return true; return false; }})()"
FOCUSED_LABEL = f"({DEEP_ACTIVE}.querySelector('.label .line1, .label') || {{}}).textContent?.trim()"
def keyboard_layer_screens(theme, width):
    return [(f'keyboard layers {width} {theme}', width, 720, [
        ('a chat row takes the focus with nothing over the window', ROW_TAKES_FOCUS),
        "anotherim.store.ui.open('presence', { acc: 'ann@another.im' })",
        "",
        ('the sheet is a modal dialog', f"{LAYER_SHEET}.shadowRoot.querySelector('.card').getAttribute('aria-modal') === 'true'"),
        ('behind the sheet a chat row cannot take the focus', f"!{ROW_TAKES_FOCUS}"),
        f"{LAYER_SHEET}.shadowRoot.querySelector('.card').focus()",
        key_js(LAYER_SHEET + ".shadowRoot.querySelector('.card')", 'Tab', True),
        ('Shift+Tab on the card goes to the sheet\'s last control, not behind it', f"{IN_LAYER_SHEET} && {DEEP_ACTIVE} !== {LAYER_SHEET}.shadowRoot.querySelector('.card')"),
        key_js(DEEP_ACTIVE, 'Tab'),
        ('Tab past the last control comes round to the first, in the sheet', f"{IN_LAYER_SHEET} && {DEEP_ACTIVE}.matches('button, input, [tabindex], a[href], select, textarea')"),
        key_js(DEEP_ACTIVE, 'Escape'),
        "",
        ('closed, the window takes the focus again', f"!{OVERLAYS}.querySelector('aim-presence-sheet') && {ROW_TAKES_FOCUS}"),
        f"{LIST}.querySelector('.title .me').focus()",
        f"{LIST}.querySelector('.title .me').click()",
        "",
        ('the account menu has the focus on its first item', f"{FOCUSED_LABEL} === 'Set status…'"),
        key_js(DEEP_ACTIVE, 'End'),
        ('End: the last item', f"{DEEP_ACTIVE} === [...{MENU}.querySelectorAll('button:not(:disabled)')].at(-1)"),
        key_js(DEEP_ACTIVE, 'Home'),
        ('Home: the first', f"{FOCUSED_LABEL} === 'Set status…'"),
        key_js(DEEP_ACTIVE, 's'),
        ('a letter: the next item starting with it', f"{FOCUSED_LABEL} === 'Saved messages'"),
        ('behind the menu a chat row cannot take the focus', f"!{ROW_TAKES_FOCUS}"),
        key_js(DEEP_ACTIVE, 'Tab'),
        "",
        ('Tab closes the menu, the focus back on the account row', f"!{MENU} && {DEEP_ACTIVE} === {LIST}.querySelector('.title .me')"),
        "void anotherim.store.ui.confirm({ title: 'Sure?', confirm: 'Yes' })",
        "",
        f"{OVERLAYS}.querySelector('.dialog button[type=submit]').focus()",
        key_js(f"{OVERLAYS}.querySelector('.dialog button[type=submit]')", 'Tab'),
        ('Tab past the dialog\'s last button comes round to its first', f"{DEEP_ACTIVE} === {OVERLAYS}.querySelector('.dialog .x')"),
        key_js(DEEP_ACTIVE, 'Escape'),
        "",
        ('the dialog gone, the focus back on the account row', f"!{OVERLAYS}.querySelector('.dialog') && {DEEP_ACTIVE} === {LIST}.querySelector('.title .me')"),
    ], '', None, theme)]


SCREENS += [s for _t in ('night', 'day') for _w in (1100, 360) for s in keyboard_layer_screens(_t, _w)]
# A second account beside ann, enabled, ann still in front (#62's screens).
TWO_ACCOUNTS = [
    "anotherim.store.api.accountAdd({ acc: 'bob@work.example', password: 'pw' })",
    "anotherim.store.api.accountEnable('bob@work.example')",
    "",
    ('two accounts, ann in front', "anotherim.store.state.accounts.length === 2 && anotherim.store.state.activeAccount === 'ann@another.im'"),
]
# The focused menu entry's name: an account's line1 alone, not its status under it.
FOCUSED_NAME = f"({DEEP_ACTIVE}.querySelector('.label .line1') || {DEEP_ACTIVE}.querySelector('.label') || {{}}).textContent?.trim()"
# One compact account selector in the header of the forward / new chat /
# share / invite picker and of the Contacts window (the user, 2026-10-31: "in
# forward ui, account selector is way too big", "'new chat' button does not
# have an account selector at all", the Contacts window "still missing
# account"): a 24px picture, the name, a chevron, in the sheet's header;
# the app's menu lists the accounts with their pictures, the one shown
# ticked. Nothing with one account (the "forward sheet" and "new chat
# address" screens).
def ACCOUNT_SELECT(root):
    return f"{root}.querySelector('aim-account-select')"


def ACCOUNT_SELECT_BTN(root):
    return f"{ACCOUNT_SELECT(root)}.shadowRoot.querySelector('button.account-select')"


def account_select_in_header(root):
    """The selector sits in the sheet's header after the heading, compact, its picture 24px, inside the card."""
    return (f"(() => {{ const sel = {ACCOUNT_SELECT(root)}; const b = {ACCOUNT_SELECT_BTN(root)}; const sh = {root}.querySelector('aim-sheet').shadowRoot; "
            f"const h = sh.querySelector('header').getBoundingClientRect(); const h2 = sh.querySelector('h2').getBoundingClientRect(); const c = sh.querySelector('.card').getBoundingClientRect(); const r = b.getBoundingClientRect(); "
            f"return sel.getAttribute('slot') === 'header' && r.height >= 32 && r.height <= 40 && Math.round(b.querySelector('aim-avatar').getBoundingClientRect().width) === 24 && !!b.querySelector('.chev svg') "
            f"&& r.top >= h.top && r.bottom <= h.bottom && r.left >= h2.right - 0.5 && r.right <= c.right + 0.5 && b.getAttribute('aria-haspopup') === 'menu' && !{root}.querySelector('.picker-accounts, .picker-account'); }})()")


def account_select_named(root, name):
    return f"{ACCOUNT_SELECT_BTN(root)}.querySelector('.name').textContent.trim() === '{name}'"


# The menu the selector opens: ann and bob with their pictures, `ticked` the one with the check.
def ACCOUNT_SELECT_MENU(ticked):
    return (f"(() => {{ const b = [...{MENU}.querySelectorAll('button.item')]; return b.length === 2 && b.map((x) => x.querySelector('.label').textContent.trim()).join() === 'ann,bob' "
            f"&& b.every((x) => !!x.querySelector('.icon-slot aim-avatar')) && b.map((x) => !!x.querySelector('.checked')).join() === '{'true,false' if ticked == 'ann' else 'false,true'}'; }})()")


PK = sheet('aim-chat-picker')
FORWARD_OPEN = "anotherim.store.ui.open('forward', { acc: 'ann@another.im', chat: 'pavel@another.im', messageKey: (anotherim.store.state.messages[0] || { id: '@1' }).id })"
SCREENS += [
    *[(f'forward account select {_w} {_t}', _w, 720, [
        *TWO_ACCOUNTS,
        "anotherim.store.openChat('pavel@another.im')",
        FORWARD_OPEN,
        "",
        ('the selector in the header, compact, on the message\'s account', account_select_in_header(sheet('aim-chat-picker'))),
        ('ann shown', account_select_named(PK, 'ann')),
        f"{ACCOUNT_SELECT_BTN(sheet('aim-chat-picker'))}.click()",
        "",
        ('the app\'s menu: ann ticked, bob, each with a picture', ACCOUNT_SELECT_MENU('ann')),
        ('the menu stays on screen', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
        f"[...{MENU}.querySelectorAll('button.item')][1].click()",
        "",
        ('bob shown, the menu gone', f"{account_select_named(PK, 'bob')} && !{MENU}"),
        ("a forward reaches only the message's account: bob's rows are listed disabled", f"(() => {{ const r = [...{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')]; return r.length > 0 && r.every((b) => b.disabled && b.querySelector('.sub').textContent === 'Another account'); }})()"),
    ], '', None, _t) for _t in ('night', 'day') for _w in (1100, 360)],
    *[(f'new chat account select {_w} {_t}', _w, 720, [
        *TWO_ACCOUNTS,
        "anotherim.store.ui.open('new-chat', { acc: 'ann@another.im' })",
        "",
        ('the selector in the header, compact, on the account in front', account_select_in_header(sheet('aim-chat-picker'))),
        ('ann shown', account_select_named(PK, 'ann')),
        ('the hint: contacts, rooms and chats first', f"{sheet('aim-chat-picker')}.querySelector('.search-hint').textContent.replace(/\\s+/g, ' ').trim().startsWith('Type a name to search your contacts, rooms and chats, or type an address.')"),
        ("ann's contacts", f"[...{sheet('aim-chat-picker')}.querySelectorAll('.picker-row')].some((b) => b.dataset.jid === 'reed@example.net')"),
        f"{ACCOUNT_SELECT_BTN(sheet('aim-chat-picker'))}.click()",
        "",
        ('the app\'s menu: ann ticked, bob', ACCOUNT_SELECT_MENU('ann')),
        f"[...{MENU}.querySelectorAll('button.item')][1].click()",
        "",
        "",
        # The mock's roster is every account's; the rows say whose they are.
        ("bob shown, bob's rows listed, nothing disabled: a new chat starts on any account", f"(() => {{ const p = {OVERLAYS}.querySelector('aim-chat-picker'); const r = p.rows(); return {account_select_named(PK, 'bob')} && r.length > 0 && r.every((x) => x.acc === 'bob@work.example') && ![...{PK}.querySelectorAll('.picker-row')].some((b) => b.disabled); }})()"),
    ], '', None, _t) for _t in ('night', 'day') for _w in (1100, 360)],
    ('share account select', 1100, 720, [
        *TWO_ACCOUNTS,
        "anotherim.store.ui.open('share-to', { id: 'smoke' })",
        "",
        ('the selector in the header, compact', account_select_in_header(sheet('aim-chat-picker'))),
        ('ann shown', account_select_named(PK, 'ann')),
    ], '', None, 'night'),
    *[(f'contacts account select {_w} {_t}', _w, 720, [
        *TWO_ACCOUNTS,
        "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })",
        "",
        ('the selector in the header, compact', account_select_in_header(CB)),
        ('ann shown, her roster listed', f"{account_select_named(CB, 'ann')} && {OVERLAYS}.querySelector('aim-contacts-sheet').acc === 'ann@another.im' && !!{CB}.querySelector('.entry.contact[data-jid=\"reed@example.net\"]')"),
        f"{ACCOUNT_SELECT_BTN(CB)}.click()",
        "",
        ('the app\'s menu: ann ticked, bob', ACCOUNT_SELECT_MENU('ann')),
        f"[...{MENU}.querySelectorAll('button.item')][1].click()",
        "",
        "",
        # The mock's roster is every account's: bob's lists the same people.
        ("bob shown and listed, the heading and the bar as they were", f"{account_select_named(CB, 'bob')} && {OVERLAYS}.querySelector('aim-contacts-sheet').acc === 'bob@work.example' && !!{CB}.querySelector('.entry.contact') && {CB}.querySelector('aim-sheet').getAttribute('heading') === 'Contacts' && [...{CB}.querySelectorAll('[slot=actions]')].length === 3"),
    ], '', None, _t) for _t in ('night', 'day') for _w in (1100, 360)],
]
SCREENS += [
    *[(f'account menu phone {_t}', 360, 720, [
        f"{LIST}.querySelector('.title .me').click()",
        ('the menu fits the phone', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0 && r.bottom <= innerHeight; }})()"),
    ], '', None, _t) for _t in ('night', 'day')],
    # The aux menu on a long press: a touch held on the account row.
    *[(f'account menu aux phone {_t}', 360, 720, [
        f"{LIST}.querySelector('.title .me').dispatchEvent(new PointerEvent('pointerdown', {{ pointerType: 'touch', clientX: 60, clientY: 20, bubbles: true, composed: true }}))",
        "",
        "",
        ('a long press brings up the accounts and the app items', f"!!{MENU} && !!{MENU}.querySelector('.icon-slot aim-avatar') && [...{MENU}.querySelectorAll('button.item .label')].some((l) => l.textContent.trim() === 'Settings')"),
        ('the menu fits the phone', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.left >= 0 && r.bottom <= innerHeight; }})()"),
        f"{LIST}.querySelector('.title .me').dispatchEvent(new PointerEvent('pointerup', {{ pointerType: 'touch', bubbles: true, composed: true }}))",
    ], '', None, _t) for _t in ('night', 'day')],
    # #62 (bmt: "other accounts are visible and switchable on a normal
    # click"), laid out again on 2026-11-01 and 2026-11-05: the click's menu
    # has no accounts at its head and ends with Change account › after a
    # line, there with more than one account alone; it (the arrow key or a click)
    # draws Back and every account in its place, the one in front ticked,
    # each with its picture, dot and status, then a line and Add an
    # account…; picking the other brings it to the front, Back (or the
    # Left arrow) the account menu again.
    *[(f'account menu two accounts {_w} {_t}', _w, 720, [
        *TWO_ACCOUNTS,
        f"{LIST}.querySelector('.title .me').focus()",
        f"{LIST}.querySelector('.title .me').click()",
        "",
        ('no account at the head: Set status first, Change account last after the line', f"(() => {{ const k = [...{MENU}.children].filter((c) => c.matches('button.item, .sep')).map((c) => c.matches('.sep') ? '-' : (c.querySelector('.label .line1') || c.querySelector('.label')).textContent.trim()); return !{MENU}.querySelector('.icon-slot aim-avatar') && k[0] === 'Set status…' && k.slice(-3).join('|') === 'Service discovery|-|Change account'; }})()"),
        ('the menu stays on screen', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
        key_js(DEEP_ACTIVE, 'Home'),
        ('Home: Set status', f"{FOCUSED_NAME} === 'Set status…'"),
        key_js(DEEP_ACTIVE, 'ArrowUp'),
        ('ArrowUp round the end: Change account', f"{FOCUSED_NAME} === 'Change account'"),
        key_js(DEEP_ACTIVE, 'ArrowRight'),
        "",
        ('ArrowRight: Back, ann ticked, bob with his picture, dot and status, a line, Add an account', f"(() => {{ const k = [...{MENU}.children].filter((c) => c.matches('button.item, .sep')).map((c) => c.matches('.sep') ? '-' : (c.querySelector('.label .line1') || c.querySelector('.label')).textContent.trim()); const b = [...{MENU}.querySelectorAll('button.item')]; return k.join('|') === 'Back|ann|bob|-|Add an account…' && !!b[0].querySelector('.icon-slot svg') && !!b[1].querySelector('.checked') && !b[2].querySelector('.checked') && !!b[2].querySelector('.icon-slot aim-avatar') && !!b[2].querySelector('.icon-slot .dot') && b[2].querySelector('.line2').textContent.trim().length > 0; }})()"),
        ('the accounts stay on screen', f"(() => {{ const r = {MENU}.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && r.left >= 0; }})()"),
        # Back: the Left arrow from anywhere in the menu, or the entry itself, draws the account menu again in the same place.
        key_js(DEEP_ACTIVE, 'End'),
        key_js(DEEP_ACTIVE, 'ArrowLeft'),
        "",
        ('ArrowLeft: the account menu again, Change account after the line', f"(() => {{ const k = [...{MENU}.children].filter((c) => c.matches('button.item, .sep')).map((c) => c.matches('.sep') ? '-' : (c.querySelector('.label .line1') || c.querySelector('.label')).textContent.trim()); return k[0] === 'Set status…' && k.slice(-3).join('|') === 'Service discovery|-|Change account'; }})()"),
    ], '', None, _t) for _t in ('night', 'day') for _w in (1100, 360)],
    # Enter on bob (the keyboard) and a tap on him (the phone) bring him to the front.
    ('account menu two accounts enter', 1100, 720, [
        *TWO_ACCOUNTS,
        f"{LIST}.querySelector('.title .me').focus()",
        f"{LIST}.querySelector('.title .me').click()",
        "",
        f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Change account').focus()",
        key_js(DEEP_ACTIVE, 'ArrowRight'),
        "",
        f"[...{MENU}.querySelectorAll('button.item')].find((b) => (b.querySelector('.label .line1') || {{}}).textContent?.trim() === 'bob').focus()",
        ('bob has the focus, a button, which Enter presses', f"{FOCUSED_NAME} === 'bob' && {DEEP_ACTIVE}.matches('button.item')"),
        # Enter is the focused button's own press (a key event made up in the page does not press it).
        f"{DEEP_ACTIVE}.click()",
        "",
        ('Enter brings bob to the front and closes the menu', f"anotherim.store.state.activeAccount === 'bob@work.example' && !{MENU}"),
    ], '', None, 'night'),
    ('account menu two accounts tap', 360, 720, [
        *TWO_ACCOUNTS,
        f"{LIST}.querySelector('.title .me').click()",
        "",
        f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Change account').click()",
        "",
        f"[...{MENU}.querySelectorAll('button.item')].find((b) => (b.querySelector('.label .line1') || {{}}).textContent?.trim() === 'bob').click()",
        "",
        ('a tap on bob brings him to the front and closes the menu', f"anotherim.store.state.activeAccount === 'bob@work.example' && !{MENU}"),
        f"{LIST}.querySelector('.title .me').click()",
        "",
        f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === 'Change account').click()",
        "",
        ("now bob is the ticked one", f"(() => {{ const b = [...{MENU}.querySelectorAll('button.item')].find((x) => x.querySelector('.checked')); return !!b && b.querySelector('.label .line1').textContent.trim() === 'bob'; }})()"),
    ], '', None, 'day'),
    *[(f'settings gear phone {_t}', 360, 720, [
        ('the gear and the header tools fit the phone', f"(() => {{ const g = {LIST}.querySelector('.title .settings').getBoundingClientRect(); return g.width > 0 && [...{LIST}.querySelectorAll('.title .tool')].every((b) => b.getBoundingClientRect().right <= innerWidth); }})()"),
        f"{LIST}.querySelector('.title .settings').click()",
        "",
        ('a tap opens Settings, no menu', f"!{MENU} && anotherim.store.ui.state.sheets.at(-1)?.kind === 'preferences'"),
    ], '', None, _t) for _t in ('night', 'day')],
    ('connection info phone', 380, 720, [
        "anotherim.store.ui.open('server-info', { acc: 'ann@another.im' })",
        ('the page scrolls inside the sheet, nothing sideways', f"(() => {{ const b = {SI}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    *[(f'account page phone {_t}', 360, 760, [
        "anotherim.store.ui.open('preferences', { section: 'accounts' })",
        f"{ACCT_ROW('ann@another.im')}.click()",
        "",
        ("the account's page, headed with the account, nothing sideways", f"(() => {{ const b = {ACCT}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return !!{ACCT}.querySelector('aim-account-fields') && {ACCT}.querySelector('aim-sheet').getAttribute('heading') !== 'Accounts & connection' && b.scrollWidth <= b.clientWidth + 1; }})()"),
        ('the cards keep a 16px gutter', f"(() => {{ const c = {ACCT}.querySelector('aim-account-fields').shadowRoot.querySelector('.card.account').getBoundingClientRect(); return Math.round(c.left) === 16 && Math.round(innerWidth - c.right) === 16; }})()"),
        # Android's back (the shell's onBack) closes the page and nothing else.
        "anotherim.store.ui.back()",
        "",
        ('Back closes the page alone, Settings under it', f"!{OVERLAYS}.querySelector('aim-account-page') && anotherim.store.ui.state.sheets.map((x) => x.kind).join() === 'preferences'"),
        f"{ACCT_ROW('ann@another.im')}.click()",
        "",
    ], '', None, _t) for _t in ('night', 'day')],
    *[(f'settings search account phone {_t}', 360, 760, [
        "anotherim.store.ui.open('preferences')",
        f"(() => {{ const i = {PREFS}.querySelector('input.search'); i.value = 'password'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ("the search finds the account's password row, nothing sideways", f"(() => {{ const r = {PREFS}.querySelector('.account-results .account-link--account'); const b = {PREFS}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return !!r && !r.closest('.search-miss') && b.scrollWidth <= b.clientWidth + 1; }})()"),
    ], '', None, _t) for _t in ('night', 'day')],
    ('service discovery phone', 380, 720, [
        "anotherim.store.ui.open('disco', { acc: 'ann@another.im', jid: 'another.im' })",
        "",
        ('nothing sideways, the gateway buttons inside the window', f"(() => {{ const b = {DISCO}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); const g = {DISCO}.querySelector('.row.gateway .in').getBoundingClientRect(); return b.scrollWidth <= b.clientWidth + 1 && g.right <= innerWidth; }})()"),
        ('Commands in the bar', f"!!{DISCO}.querySelector('.commands-open')"),
    ]),
    ('service discovery commands phone', 380, 720, [
        "anotherim.store.ui.open('disco', { acc: 'ann@another.im', jid: 'another.im' })",
        "",
        f"{DISCO}.querySelector('.commands-open').click()",
        "",
        ('the page, nothing sideways', f"(() => {{ const b = {DISCO}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1 && !!{DISCO}.querySelector('.row.command'); }})()"),
    ]),
]

# Disconnect, per account (the user, 2026-11-02: the account-wide offline
# mode goes away, disconnect per account stays): the aux account menu's
# Disconnect (a right-click or a long press on the account row, since
# 2026-11-05) takes the account down and keeps it so, its row saying so and
# no corner bubble; the menu then offers Reconnect, which dials again; no
# Offline mode there any more, and none of it in the menu a click opens.
# At a desktop's width and a phone's, Night and Day.
NOTICE = f"{SHELL}.querySelector('aim-connection-notice')"
AUX_MENU = f"{LIST}.querySelector('.title .me').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))"
MENU_ITEM = lambda label: f"[...{MENU}.querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim() === '{label}')"
SCREENS += [
    *[(f'disconnect account {_w} {_t}', _w, 720, [
        f"{LIST}.querySelector('.title .me').click()",
        ('the menu a click opens has no Disconnect, no Log out', f"!!{MENU} && !{MENU_ITEM('Disconnect')} && !{MENU_ITEM('Log out…')}"),
        "anotherim.store.ui.closeMenu()",
        AUX_MENU,
        ('the aux account menu offers Disconnect', f"!!{MENU_ITEM('Disconnect')} && !{MENU_ITEM('Reconnect')}"),
        f"{MENU_ITEM('Disconnect')}.click()",
        "",
        ('the account is down', "anotherim.store.state.connState['ann@another.im'] === 'disconnected'"),
        ('the account row says Disconnected', f"{LIST}.querySelector('.title .me .presence').textContent.trim() === 'Disconnected'"),
        ('no corner bubble', f"{NOTICE}.hidden"),
        AUX_MENU,
        ('the aux account menu offers Reconnect now', f"!!{MENU_ITEM('Reconnect')} && !{MENU_ITEM('Disconnect')}"),
        f"{MENU_ITEM('Reconnect')}.click()",
        "", "",
        ('Reconnect dials again', f"anotherim.store.state.connState['ann@another.im'] === 'connected' && {LIST}.querySelector('.title .me .presence').textContent.trim() !== 'Disconnected' && {NOTICE}.hidden"),
        AUX_MENU,
        ('the aux account menu has no Offline mode', f"!!{MENU} && !!{MENU_ITEM('Settings')} && !{MENU_ITEM('Offline mode')}"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')],
]

# Another session kept taking this one's place: libtacky stops with an
# <AuthError> whose words follow the stream error's own (RV18 M1); the
# corner says "Another session took over", not "Sign-in failed", with a
# Reconnect that connects again. Desktop and phone, Night and Day.
REPLACED_WHY = 'stream error: conflict: Replaced by new connection; replaced by another session 3 times within 5 minutes: not reconnecting'
SCREENS += [
    *[(f'connection notice replaced {_w} {_t}', _w, 720, [
        f"anotherim.backend.notify('mock', 'emit', {{ module: 'conn', name: 'AuthError', args: {{ acc: 'ann@another.im', message: '{REPLACED_WHY}' }} }})",
        "anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: 'ann@another.im', state: 'disconnected' } })",
        "", "",
        ('the corner says another session took over, with Reconnect', f"(() => {{ const n = {NOTICE}; const r = n.shadowRoot; return !n.hidden && r.querySelector('.line').textContent.trim() === 'Another session took over' && r.querySelector('button.reconnect')?.textContent.trim() === 'Reconnect'; }})()"),
        ('the bubble inside the window, nothing sideways', f"(() => {{ const b = {NOTICE}.shadowRoot.querySelector('.bubble').getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; }})()"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')],
    (f'connection notice replaced reconnects', 1100, 720, [
        f"anotherim.backend.notify('mock', 'emit', {{ module: 'conn', name: 'AuthError', args: {{ acc: 'ann@another.im', message: '{REPLACED_WHY}' }} }})",
        "anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: 'ann@another.im', state: 'disconnected' } })",
        "", "",
        f"{NOTICE}.shadowRoot.querySelector('button.reconnect').click()",
        "", "", "",
        ('Reconnect connects again and the corner goes', f"anotherim.store.state.connState['ann@another.im'] === 'connected' && {NOTICE}.hidden"),
    ], '&quiet', None, 'night'),
]

# The chat header's call button while we are offline or reconnecting (the
# user, 2026-10-31: "if we're offline and reconnecting we may show call
# button but inactive"): drawn greyed, its title saying why, and the old rule
# once the account is up again. Desktop and phone, Night and Day.
HEADER_CALL = f"{CHAT}.querySelector('header .tool.call')"
CONN_EMIT = "anotherim.backend.notify('mock', 'emit', {{ module: 'conn', name: 'State', args: {{ acc: 'ann@another.im', state: '{state}' }} }})"
SCREENS += [
    (f'call button offline {_w} {_t}', _w, 720, [
        OPEN_PAVEL,
        ('connected: the call button for Pavel, enabled', f"!!{HEADER_CALL} && !{HEADER_CALL}.disabled && {HEADER_CALL}.title === 'Call'"),
        "anotherim.store.api.accountDisable('ann@another.im')",
        "",
        ('offline: still there, greyed, titled Offline, focusable with its reason as its description (RV18 M4)', f"anotherim.store.state.connState['ann@another.im'] === 'disconnected' && !!{HEADER_CALL} && !{HEADER_CALL}.disabled && {HEADER_CALL}.getAttribute('aria-disabled') === 'true' && {HEADER_CALL}.title === 'Offline' && {CHAT}.getElementById({HEADER_CALL}.getAttribute('aria-describedby'))?.textContent === 'Offline' && Math.abs(parseFloat(getComputedStyle({HEADER_CALL}).opacity) - 0.4) < 0.05"),
        f"{HEADER_CALL}.click()",
        ('a press says why and opens no menu', f"anotherim.store.ui.state.toast === 'Offline' && !{MENU}"),
        ('inside the header', f"(() => {{ const h = {CHAT}.querySelector('header').getBoundingClientRect(); const r = {HEADER_CALL}.getBoundingClientRect(); return r.width > 0 && r.left >= h.left - 1 && r.right <= h.right + 1 && r.top >= h.top - 1 && r.bottom <= h.bottom + 1; }})()"),
        CONN_EMIT.format(state='waiting'),
        ('reconnecting: greyed, titled Reconnecting…', f"{HEADER_CALL}.getAttribute('aria-disabled') === 'true' && {HEADER_CALL}.title === 'Reconnecting…'"),
        # No "reconnecting" box in the corner (the user, 2026-11-22).
        ('and no corner bubble while it reconnects', f"{NOTICE}.hidden && !{NOTICE}.shadowRoot.querySelector('.bubble')"),
        CONN_EMIT.format(state='offline'),
        "", "",
        # No "No network" box either (the user, 2026-11-22): the account row says it.
        ('no network: no corner bubble', f"anotherim.store.state.connState['ann@another.im'] === 'offline' && {NOTICE}.hidden && !{NOTICE}.shadowRoot.querySelector('.bubble')"),
        ('the account row says so', f"(() => {{ const p = {LIST}.querySelector('.title .me .presence'); return !p || p.offsetParent === null || /network|offline/i.test(p.textContent) || 'row: ' + p.textContent.trim(); }})()"),
        "anotherim.store.api.accountEnable('ann@another.im')",
        "", "",
        ('back up: enabled again', f"anotherim.store.state.connState['ann@another.im'] === 'connected' && !{HEADER_CALL}.disabled && !{HEADER_CALL}.hasAttribute('aria-disabled') && {HEADER_CALL}.title === 'Call'"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')
]

# Sends while the account is not connected (the user, 2026-11-22: "by
# default, when we are connecting, we can't send a message, buttons are
# inactive, and when we press it, it asks a confirmation with an option to
# remember the decision"; state/offline-send.ts): reconnecting, the record
# button and Send are greyed yet focusable, titled why; a press asks "Send
# when back online?" with "Don't ask again", whose Send sends and turns
# Settings' "Send while offline" on. An account switched off greys them too
# and a press only says why. Desktop and phone, Night and Day; the pictures
# end on the greyed composer, the question, and the account off.
OS_COMPOSER = f"{CHAT}.querySelector('aim-composer').shadowRoot"
OS_TYPE = f"(() => {{ const a = {OS_COMPOSER}.querySelector('textarea'); a.value = 'see you soon'; a.dispatchEvent(new Event('input')); }})()"
OS_HELD = ("((b, why) => !!b && !b.disabled && b.classList.contains('held') && b.getAttribute('aria-disabled') === 'true' "
           "&& b.title === why && b.getAttribute('aria-description') === why && Math.abs(parseFloat(getComputedStyle(b).opacity) - 0.4) < 0.05)")
OS_DIALOG = f"{OVERLAYS}.querySelector('.dialog')"
OS_ASKS = (f"(() => {{ const d = {OS_DIALOG}; if (!d) return false; const r = d.getBoundingClientRect(); "
           "return d.querySelector('h2').textContent.trim() === 'Not connected' && d.querySelector('p').textContent.trim() === 'Send when back online?' "
           "&& d.querySelector('.option .check-label').textContent.trim() === \"Don't ask again\" && !d.querySelector('.option input').checked "
           "&& d.querySelector('button[type=submit]').textContent.trim() === 'Send' && d.querySelector('button.cancel').textContent.trim() === 'Cancel' "
           "&& r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth; })()")
SCREENS += [
    *[(f'composer offline {_w} {_t}', _w, 720, [
        OPEN_PAVEL,
        "",
        ('connected: the record button as ever', f"(() => {{ const b = {OS_COMPOSER}.querySelector('.mic'); return !!b && !b.classList.contains('held') && !b.hasAttribute('aria-disabled'); }})()"),
        CONN_EMIT.format(state='waiting'),
        "",
        ('reconnecting: the record button greyed, titled Reconnecting…, still pressable', f"{OS_HELD}({OS_COMPOSER}.querySelector('.mic'), 'Reconnecting…')"),
        OS_TYPE,
        "",
        ('the words typed in all the same', f"{OS_COMPOSER}.querySelector('textarea').value === 'see you soon'"),
        ('Send greyed, titled Reconnecting…, still pressable', f"{OS_HELD}({OS_COMPOSER}.querySelector('.send'), 'Reconnecting…')"),
        CONN_EMIT.format(state='connecting'),
        "",
        ('connecting: titled Connecting…', f"{OS_HELD}({OS_COMPOSER}.querySelector('.send'), 'Connecting…')"),
        ('the composer inside the window, nothing sideways', f"(() => {{ const f = {OS_COMPOSER}.querySelector('form').getBoundingClientRect(); return f.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth; }})()"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')],
    *[(f'composer offline ask {_w} {_t}', _w, 720, [
        OPEN_PAVEL,
        "",
        CONN_EMIT.format(state='waiting'),
        OS_TYPE,
        "",
        f"{OS_COMPOSER}.querySelector('.send').click()",
        "",
        ('a press asks, nothing sent yet, the words kept', f"{OS_ASKS} && {OS_COMPOSER}.querySelector('textarea').value === 'see you soon'"),
        f"{OS_DIALOG}.querySelector('button.cancel').click()",
        "",
        ('Cancel: no question, the words still in the field', f"!{OS_DIALOG} && {OS_COMPOSER}.querySelector('textarea').value === 'see you soon'"),
        f"{OS_COMPOSER}.querySelector('.send').click()",
        "",
        f"{OS_DIALOG}.querySelector('.option input').click()",
        "",
        ("Don't ask again ticked", f"{OS_DIALOG}.querySelector('.option input').checked"),
        f"{OS_DIALOG}.querySelector('button[type=submit]').click()",
        "", "",
        ('Send: the question gone, the field empty, Send while offline on', f"!{OS_DIALOG} && {OS_COMPOSER}.querySelector('textarea').value === '' && anotherim.store.settings.get('send_offline') === '1'"),
        ('nothing greyed any more', f"!{OS_COMPOSER}.querySelector('.held')"),
        ('the words sent', f"[...{CHAT}.querySelectorAll('aim-message-row')].some((r) => r.message?.is_outgoing && r.message.content?.body === 'see you soon')"),
        "anotherim.store.settings.set('send_offline', '0')",
        "",
        OS_TYPE,
        "",
        f"{OS_COMPOSER}.querySelector('.send').click()",
        "",
        ('turned off again in Settings, a press asks again (the picture)', OS_ASKS),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')],
    *[(f'composer account off {_w} {_t}', _w, 720, [
        OPEN_PAVEL,
        "",
        "anotherim.store.settings.set('send_offline', '1')",
        "anotherim.store.api.accountDisable('ann@another.im')",
        "", "",
        ('off: the record button greyed, titled Account is off, Send while offline or not', f"anotherim.store.state.connState['ann@another.im'] === 'disconnected' && {OS_HELD}({OS_COMPOSER}.querySelector('.mic'), 'Account is off')"),
        OS_TYPE,
        "",
        ('Send greyed, titled Account is off', f"{OS_HELD}({OS_COMPOSER}.querySelector('.send'), 'Account is off')"),
        f"{OS_COMPOSER}.querySelector('.send').click()",
        "",
        ('a press asks nothing and says why, the words kept', f"!{OS_DIALOG} && anotherim.store.ui.state.toast === 'Account is off' && {OS_COMPOSER}.querySelector('textarea').value === 'see you soon'"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')],
    # Settings, Behaviour (Chats until 2026-11-22; `chats` still leads there): "Send while offline", off by default, no subtitle.
    *[(f'settings chats send offline {_w} {_t}', _w, 960 if _w > 500 else 800, [
        "anotherim.store.ui.open('preferences', { section: 'chats' })",
        "",
        ('the switch in Behaviour, off, its words alone', f"(() => {{ const sw = {PREFS}.querySelector('.chats .switch.send-offline'); const row = sw?.closest('.row'); return !!sw && sw.getAttribute('aria-checked') === 'false' && row.textContent.trim() === 'Send while offline' && row.getBoundingClientRect().right <= innerWidth + 0.5; }})()"),
        f"{PREFS}.querySelector('.chats .switch.send-offline').scrollIntoView({{ block: 'center' }})",
        f"{PREFS}.querySelector('.chats .switch.send-offline').click()",
        "",
        ('a tap turns it on', f"{PREFS}.querySelector('.chats .switch.send-offline').getAttribute('aria-checked') === 'true' && anotherim.store.settings.get('send_offline') === '1'"),
    ], '&tray', None, _t) for _w in (1440, 360) for _t in ('night', 'day')],
]

# A contact who appears offline (the user, 2026-11-20, /tmp/bug1.png: "I
# can't call that appears offline, however I should be able to call with
# confirmation that it appears to be offline etc; and same in chat header,
# the call button should present, but be inactive (as in contact info) but
# be pressable with a warning (videocall too)"): Pavel's devices go, his row
# no longer callable; the header's button and contact info's Call tile are
# drawn as inactive ones are, yet pressed, and each asks before it rings.
# Desktop and phone, Night and Day.
PAVEL_GONE = "{ const c = anotherim.store.state.chats.find((c) => c.jid === 'pavel@another.im'); anotherim.backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: 'ann@another.im', item: { ...c, callable: false, presence: '', presence_stale: false } } }); }"
OFFLINE_ASK = f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); return !!d && d.querySelector('h2').textContent.trim() === 'Pavel appears to be offline. Call anyway?' && d.querySelector('button[type=submit]').textContent.trim() === 'Call' && !!d.querySelector('button.cancel'); }})()"
CI_CALL = f"{CI}.querySelector('.tile.call')"
SCREENS += [
    (f'call offline contact {_w} {_t}', _w, 720, [
        PAL_JS,
        OPEN_PAVEL,
        ('connected: the call button for Pavel, enabled', f"!!{HEADER_CALL} && !{HEADER_CALL}.disabled && {HEADER_CALL}.title === 'Call'"),
        PAVEL_GONE,
        "",
        ('he appears offline: the button is there, pressable, dimmer, its reason its description (RV18 M4)', f"!!{HEADER_CALL} && !{HEADER_CALL}.disabled && {HEADER_CALL}.classList.contains('call--away') && {HEADER_CALL}.title === 'Pavel appears to be offline' && Math.abs(parseFloat(getComputedStyle({HEADER_CALL}).opacity) - 0.72) < 0.05 && {CHAT}.getElementById({HEADER_CALL}.getAttribute('aria-describedby'))?.textContent === 'Pavel appears to be offline'"),
        ('inside the header', f"(() => {{ const h = {CHAT}.querySelector('header').getBoundingClientRect(); const r = {HEADER_CALL}.getBoundingClientRect(); return r.width > 0 && r.left >= h.left - 1 && r.right <= h.right + 1 && r.top >= h.top - 1 && r.bottom <= h.bottom + 1; }})()"),
        f"{HEADER_CALL}.click()",
        ('a press opens Audio call and Video call', f"!!{MENU} && !!{MENU_ITEM('Audio call')} && !!{MENU_ITEM('Video call')}"),
        f"{MENU_ITEM('Audio call')}.click()",
        ('Audio call asks first: "Pavel appears to be offline. Call anyway?", Call and Cancel', OFFLINE_ASK),
        ('the question inside the window', f"(() => {{ const r = {OVERLAYS}.querySelector('.dialog').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }})()"),
        f"{OVERLAYS}.querySelector('.dialog button.cancel').click()",
        ('Cancel: no call', f"!{OVERLAYS}.querySelector('.dialog') && Object.keys(anotherim.store.state.calls).length === 0"),
        f"{HEADER_CALL}.click()",
        f"window.__smokeNoVideo = {MENU_ITEM('Video call')}.disabled; if (window.__smokeNoVideo) anotherim.store.ui.closeMenu(); else {MENU_ITEM('Video call')}.click();",
        ('Video call asks the same, where the engine has video', f"window.__smokeNoVideo === true || {OFFLINE_ASK}"),
        f"{OVERLAYS}.querySelector('.dialog button.cancel')?.click()",
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('contact info: Call in the dim colour at 4.5:1 rather than faded, pressable, its reason its description (RV18 M4)', f"!!{CI_CALL} && !{CI_CALL}.disabled && {CI_CALL}.classList.contains('away') && {CI_CALL}.title === 'Pavel appears to be offline' && getComputedStyle({CI_CALL}).opacity === '1' && __pal.same(__pal.css({CI_CALL}.querySelector('svg'), 'color'), __pal.css({CI_CALL}.querySelector('.word'), 'color')) && __pal.cr(__pal.css({CI_CALL}.querySelector('.word'), 'color'), __pal.css({CI_CALL}, 'background-color')) >= 4.5 && {CI}.getElementById({CI_CALL}.getAttribute('aria-describedby'))?.textContent === 'Pavel appears to be offline'"),
        ('four tiles, every word whole in its tile', f"{CI}.querySelectorAll('.tiles .tile').length === 4 && {TILE_WORDS_WHOLE}"),
        f"{CI_CALL}.click()",
        ('the tile asks the same question', OFFLINE_ASK),
        f"{OVERLAYS}.querySelector('.dialog button.cancel').click()",
        ('Cancel: no call', f"!{OVERLAYS}.querySelector('.dialog') && Object.keys(anotherim.store.state.calls).length === 0"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')
]

# The same two ends left on screen, for their pictures: the question over
# the chat, and contact info with its Call tile drawn inactive.
SCREENS += [
    (f'call offline ask {_w} {_t}', _w, 720, [
        OPEN_PAVEL, PAVEL_GONE, "",
        f"{HEADER_CALL}.click()",
        f"{MENU_ITEM('Audio call')}.click()",
        ('the question is up', OFFLINE_ASK),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')
] + [
    (f'call offline contact info {_w} {_t}', _w, 720, [
        OPEN_PAVEL, PAVEL_GONE, "",
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        ('Call drawn inactive, yet pressable', f"!!{CI_CALL} && !{CI_CALL}.disabled && {CI_CALL}.classList.contains('away')"),
    ], '&quiet', None, _t) for _w in (1100, 360) for _t in ('night', 'day')
]

# Show status dots, off (the user, 2026-10-12: "status circles in roster
# should be optional and can be disabled in Appearance").
SCREENS += [
    ('status dots off', 1100, 720, [
        "anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ("the room's members wear their dots by default", f"{sheet('aim-muc-details')}.querySelectorAll('.occupant .dot').length > 0"),
        ("each on its 32px picture's circle at the bottom right, 12px", faces_on_circle(sheet('aim-muc-details'))),
        "anotherim.store.ui.closeAll(); anotherim.store.settings.set('status_dots', '0'); anotherim.store.ui.open('muc-people', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
        ('none once turned off, our own connection dot kept', f"{sheet('aim-muc-details')}.querySelectorAll('.occupant').length > 0 && {sheet('aim-muc-details')}.querySelectorAll('.occupant .dot').length === 0 && !!{LIST}.querySelector('.me .state')"),
        # The chat header's name-line dot and the contact page's follow the same switch (the user, 2026-10-31).
        "anotherim.store.ui.closeAll(); " + OPEN_PAVEL,
        ("the chat header's name line has no dot while the dots are off", f"(() => {{ const t = {CHAT}.querySelector('.title'); return !!t && !t.querySelector(':scope > .dot'); }})()"),
        "anotherim.store.settings.set('status_dots', '1')",
        ("and gets its dot back when they are on again", f"!!{CHAT}.querySelector('.title > .dot')"),
    ]),
]

# A stranger's self-chosen name with the address beside it (state/
# stranger-name.ts; the user, 2026-10-26: "yes, show the address beside a
# stranger's name"): Kadri Kask's name is the one her message carried; a
# stranger through the Telegram gateway calls themselves after the roster's
# Mari Kask and wears the Telegram mark before the name, no words (the
# user, 2026-11-02: "via Telegram" was "looking awful"), while the roster's
# Mari Kask has nothing beside her name; one with a long name and a long
# address keeps both readable on one line, the address cut in the middle.
# The list row (one height), the chat header (the address leads the line
# under the name) and the contact page (the address whole), in Night and
# Day, at a desktop's width and a phone's.
LONG_JID = 'mallory.with.a.rather.long.localpart@evil-but-official-looking.example'
MEET_STRANGERS = ("anotherim.backend.notify('mock', 'stranger', {}); "
                  "anotherim.backend.notify('mock', 'stranger', { jid: '100200399@telegram.another.im', name: 'Mari Kask' }); "
                  f"anotherim.backend.notify('mock', 'stranger', {{ jid: '{LONG_JID}', name: 'Pavel Ivanov from the office, the real one' }})")
SROW = "{LIST}.querySelector('li[data-jid=\"{jid}\"]')"
def srow(jid):
    return SROW.format(LIST=LIST, jid=jid)
# The row's address: there, on the name's line, both ends shown, the name not pushed out.
ROW_ADDRESS = ("(() => {{ const r = {row}; const a = r && r.querySelector('.title .addr'); if (!a || a.dataset.address !== {addr!r}) return false; "
               "const n = r.querySelector('.title .name').getBoundingClientRect(); const b = a.getBoundingClientRect(); const t = a.querySelector('.addr-tail'); "
               "return Math.abs((n.top + n.bottom) / 2 - (b.top + b.bottom) / 2) < 6 && n.width >= 30 && b.width >= 40 && (!t || t.scrollWidth <= t.clientWidth + 1) "
               "&& r.querySelector('.title').scrollWidth <= r.querySelector('.title').clientWidth + 1; }})()")
SAME_HEIGHT = ("(() => {{ const h = (j) => {LIST}.querySelector(`li[data-jid=\"${{j}}\"] button.row`).getBoundingClientRect().height; "
               "return Math.abs(h('kadri.kask@another.im') - h('pavel@another.im')) < 1 && Math.abs(h({long!r}) - h('pavel@another.im')) < 1; }})()").format(LIST=LIST, long=LONG_JID)
LIST_CHECKS = [
    ("Kadri's row has her address beside the name, on its line", ROW_ADDRESS.format(row=srow('kadri.kask@another.im'), addr='kadri.kask@another.im')),
    ('the Telegram stranger named after Mari Kask wears the Telegram mark before the name, no words, on its line',
     f"(() => {{ const r = {srow('100200399@telegram.another.im')}; const g = r && r.querySelector('.title .net-glyph'); if (!g || g.dataset.network !== 'telegram' || g.title !== 'Telegram' || r.querySelector('.addr')) return false; "
     "const n = r.querySelector('.title .name'); const a = g.getBoundingClientRect(); const b = n.getBoundingClientRect(); "
     "return g.nextElementSibling === n && a.right <= b.left + 1 && a.width >= 10 && a.width <= 20 && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 4 && !/via/.test(r.querySelector('.title').textContent); })()"),
    ('a long name and a long address both stay readable, the address cut in the middle', ROW_ADDRESS.format(row=srow(LONG_JID), addr=LONG_JID)
        + f" && {srow(LONG_JID)}.querySelector('.addr-head').scrollWidth > {srow(LONG_JID)}.querySelector('.addr-head').clientWidth"),
    ("the roster's Mari Kask and Pavel have none", f"!{srow('100200300@telegram.another.im')}.querySelector('.addr, .net-glyph') && !{srow('pavel@another.im')}.querySelector('.addr, .net-glyph')"),
    ('every row keeps one height', SAME_HEIGHT),
]
HEADER_ADDRESS = (f"(() => {{ const l = {CHAT}.querySelector('header .who .stranger-line'); return !!l && l.firstElementChild.dataset.address === 'kadri.kask@another.im' "
                  f"&& !!l.querySelector('.presence') && {CHAT}.querySelector('header .who .name').textContent === 'Kadri Kask'; }})()")
def stranger_name_screens(theme):
    return [
        (f'stranger name list {theme}', 1100, 720, [
            MEET_STRANGERS,
            "",
            f"anotherim.store.openChat('kadri.kask@another.im')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            *LIST_CHECKS,
            ('the header leads the line under her name with the address', HEADER_ADDRESS),
        ], '', None, theme),
        (f'stranger name contact {theme}', 1100, 720, [
            MEET_STRANGERS,
            "",
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'kadri.kask@another.im' })",
            ('the contact page has the address whole under the name', f"{CI}.querySelector('.head .stranger-address').textContent.trim() === 'kadri.kask@another.im'"),
        ], '', None, theme),
        (f'stranger name phone list {theme}', 380, 760, [
            MEET_STRANGERS,
            "",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            *LIST_CHECKS,
        ], '', None, theme),
        (f'stranger name phone chat {theme}', 360, 760, [
            MEET_STRANGERS,
            "",
            f"anotherim.store.openChat('{LONG_JID}')",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            ('the long address leads the header line, cut in the middle, the presence after it',
             f"(() => {{ const l = {CHAT}.querySelector('header .who .stranger-line'); const a = l && l.querySelector('.addr'); return !!a && a.dataset.address === {LONG_JID!r} "
             f"&& a.querySelector('.addr-head').scrollWidth > a.querySelector('.addr-head').clientWidth && a.querySelector('.addr-tail').getBoundingClientRect().right <= l.getBoundingClientRect().right + 1; }})()"),
            # The UI audit of 2026-10-27, C3: the address gave way last and
            # left the presence 0px wide; now it gives way first.
            ('and the presence after it is drawn, a word at least, inside the line',
             f"(() => {{ const l = {CHAT}.querySelector('header .who .stranger-line'); const p = l.querySelector('.rest > .subject').getBoundingClientRect(); return p.width >= 30 && p.right <= l.getBoundingClientRect().right + 1; }})()"),
        ], '', None, theme),
        (f'stranger name phone contact {theme}', 380, 760, [
            MEET_STRANGERS,
            "",
            f"anotherim.store.ui.open('contact-info', {{ acc: 'ann@another.im', jid: '{LONG_JID}' }})",
            ('the whole long address wraps under the name, nothing sideways',
             f"{CI}.querySelector('.head .stranger-address').textContent.trim() === {LONG_JID!r} && {CI}.querySelector('.head .stranger-address').scrollWidth <= {CI}.querySelector('.head .stranger-address').clientWidth + 1"),
        ], '', None, theme),
    ]
SCREENS += stranger_name_screens('night') + stranger_name_screens('day')

# Adding a stranger never copies their own name into the roster unasked
# (state/contact-name.ts; the user, 2026-10-26): Send contact request on
# Kadri's page opens the name dialog, her name in the field, her address
# read-only under it, nothing sent yet. In Night and Day, desktop and phone.
DLG = f"{OVERLAYS}.querySelector('.dialog')"
def contact_name_screens(theme, width=1100, height=720, suffix=''):
    return (f'contact name dialog{suffix} {theme}', width, height, [
        MEET_STRANGERS,
        "",
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'kadri.kask@another.im' })",
        f"{CI}.querySelector('.ask').click()",
        ('the name dialog: her name in the field, her address read-only under it',
         f"(() => {{ const d = {DLG}; return !!d && d.querySelector('#dlg-in').value === 'Kadri Kask' && d.querySelector('.dlg-address').textContent === 'kadri.kask@another.im' && d.querySelectorAll('input').length === 1; }})()"),
        ('nothing went into the roster yet', "anotherim.store.state.chats.find((c) => c.jid === 'kadri.kask@another.im').source !== 'roster'"),
        ('the dialog fits, nothing sideways', f"{DLG}.scrollWidth <= {DLG}.clientWidth + 1 && {DLG}.getBoundingClientRect().right <= innerWidth"),
    ], '', None, theme)
SCREENS += [contact_name_screens('night'), contact_name_screens('day'), contact_name_screens('night', 380, 760, ' phone'), contact_name_screens('day', 380, 760, ' phone')]

# Offline contacts left out by a tag (the user, 2026-11-05: the search row's
# "Show offline" became the tag editor's Left out › "Offline contacts", the
# host key `online`): the online contacts and every room stay.
SCREENS += [
    ('tags offline', 1100, 720, [
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "anotherim.store.settings.set('use_tags', '1')",
        "anotherim.store.settings.set('ui_tags_bar', '1')",
        "anotherim.backend.request('tags', 'select', { id: 'all' })",
        "",
        f"window.__allRows = [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid); window.__allRooms = {LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li .room-glyph').length",
        # Through the editor: libtacky 1.2.0-rc2 refuses `online` on tags set, so
        # the host keeps it by the tag's id (tag_online) and the mock refuses it too.
        "anotherim.store.ui.open('tag-editor', {})",
        "",
        f"(() => {{ const n = {sheet('aim-tag-editor-sheet')}.querySelector('#tag-name'); n.value = 'Online'; n.dispatchEvent(new Event('input')); }})()",
        "",
        f"{sheet('aim-tag-editor-sheet')}.querySelector('.skip-offline').click()",
        "",
        f"{sheet('aim-tag-editor-sheet')}.querySelector('form').dispatchEvent(new Event('submit', {{ cancelable: true }}))",
        "",
        ('the tag is saved, kept here by its id, and in front', f"!{OVERLAYS}.querySelector('aim-tag-editor-sheet') && !{SHELL}.querySelector('aim-tag-editor-sheet') && JSON.parse(anotherim.store.settings.get('tag_online', '[]')).length === 1 && [...{LIST}.querySelector('aim-tag-bar').shadowRoot.querySelectorAll('.tab')].some((t) => t.getAttribute('aria-selected') === 'true' && t.textContent.includes('Online'))"),
        ('the tag leaves out some of All chats, and every row it keeps is a room or an online contact', f"(() => {{ const by = new Map(anotherim.store.state.chats.map((c) => [c.jid, c])); const acc = anotherim.store.state.activeAccount; const now = [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => by.get(l.dataset.jid)).filter(Boolean); return now.length < window.__allRows.length && now.every((c) => c.groupchat || c.pm === true || c.self === 1 || c.self === true || c.jid === acc || (!!c.presence && c.presence !== 'offline')); }})()"),
        ('every room of All chats stays', f"window.__allRooms > 0 && {LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li .room-glyph').length === window.__allRooms"),
        ('every online contact of All chats stays', f"(() => {{ const by = new Map(anotherim.store.state.chats.map((c) => [c.jid, c])); const now = new Set([...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid)); return window.__allRows.filter((j) => {{ const c = by.get(j); return c && !c.groupchat && !!c.presence && c.presence !== 'offline'; }}).every((j) => now.has(j)); }})()"),
        "anotherim.backend.request('tags', 'select', { id: 'all' })",
    ]),
]

# Contact info in both themes, as a dialog and beside the chat (the user,
# 2026-10-12: "We will use telegram modal as a reference: /tmp/tg.png (and
# tg2.png as a modal) ... But please use our style"): Pavel, then ourselves;
# at phone width the full-window sheet. The details column is Preferences'
# `dialog_mode` at Auto on a window 1100 px wide or more, opened from the
# chat header's name.
CI_PANE = f"{SHELL}.querySelector('aside.details aim-contact-info').shadowRoot"
def contact_info_screens(theme):
    return [
        (f'contact info {theme}', 1100, 800, [
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
            ('the dialog is drawn', f"!!{CI}.querySelector('.tiles') && !!{CI}.querySelector('.card.info')"),
        ], '', None, theme),
        (f'contact info self {theme}', 1100, 800, [
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
            ('our own page is drawn', f"!!{CI}.querySelector('.fact.own-name')"),
        ], '', None, theme),
        (f'contact info side panel {theme}', 1280, 800, [
            OPEN_PAVEL,
            f"{CHAT}.querySelector('header .who-button').click()",
            ('the page is the column beside the chat, under its header, no scrim', f"(() => {{ const a = {SHELL}.querySelector('aside.details').getBoundingClientRect(); const c = {SHELL}.querySelector('aim-chat-view').getBoundingClientRect(); const h = {CHAT}.querySelector('header').getBoundingClientRect(); return a.width > 200 && Math.abs(a.right - c.right) <= 1 && Math.abs(a.top - h.bottom) <= 1 && Math.abs(a.bottom - c.bottom) <= 1 && !{OVERLAYS}.querySelector('aim-contact-info'); }})()"),
            ('with the same tiles and cards', f"{CI_PANE}.querySelectorAll('.tiles .tile').length === 4 && !!{CI_PANE}.querySelector('.card.sharing')"),
            ('it scrolls inside the column, nothing sideways', f"(() => {{ const sc = {CI_PANE}.querySelector('.scroll'); return sc.scrollWidth <= sc.clientWidth + 1; }})()"),
        ], '', None, theme),
    ]
SCREENS += contact_info_screens('night') + contact_info_screens('day')

# "Only devices with modern encryption" (the user, 2026-11-07): a chat's
# OMEMO mode as one switch, on a room's details under Encryption
# information and on a contact's page under the tiles, shown while the chat
# is encrypted with OMEMO; on is `modern`, off `auto`. Desktop and phone,
# Night and Day.
MODERN_ROOM = f"{sheet('aim-muc-details')}.querySelector('.card.encryption .switch.modern-only')"
MODERN_CI = f"{CI}.querySelector('.modern-only-card .switch.modern-only')"


def modern_only_screens(theme):
    sfx = '' if theme == 'night' else ' day'
    out = []
    for name, w in (('', 1100), ('phone ', 380)):
        out.append((f'{name}room modern-only switch{sfx}', w, 760, [
            "anotherim.store.ui.open('muc-details', { acc: 'ann@another.im', jid: 'tacky@conference.another.im' })",
            ('the switch under Encryption information, off, with its words', f"(() => {{ const s = {MODERN_ROOM}; if (!s) return false; const r = s.closest('.row'); return s.getAttribute('aria-checked') === 'false' && !s.disabled && r.querySelector('.title').textContent === 'Only devices with modern encryption' && r.querySelector('.sub').textContent.startsWith('Members on older apps') && r.getBoundingClientRect().top >= {sheet('aim-muc-details')}.querySelector('.row-button.encryption-info').getBoundingClientRect().bottom - 1; }})()"),
            ('the switch inside the card, nothing sideways', f"(() => {{ const c = {sheet('aim-muc-details')}.querySelector('.card.encryption').getBoundingClientRect(); const q = {MODERN_ROOM}.getBoundingClientRect(); const b = {sheet('aim-muc-details')}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return q.width === 40 && q.right <= c.right && q.left >= c.left && b.scrollWidth <= b.clientWidth + 1; }})()"),
            f"{MODERN_ROOM}.click()",
            ('on, and the room is modern', f"{MODERN_ROOM}.getAttribute('aria-checked') === 'true' && anotherim.store.feature('omemo-chat').mode('ann@another.im', 'tacky@conference.another.im') === 'modern'"),
            f"{MODERN_ROOM}.click()",
            ('off again, auto', f"{MODERN_ROOM}.getAttribute('aria-checked') === 'false' && anotherim.store.feature('omemo-chat').mode('ann@another.im', 'tacky@conference.another.im') === 'auto'"),
        ], '', None, theme))
        out.append((f'{name}contact modern-only switch{sfx}', w, 800, [
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
            ('the switch on its own card between the tiles and the info, off, with its words', f"(() => {{ const s = {MODERN_CI}; if (!s) return false; const r = s.closest('.row'); return s.getAttribute('aria-checked') === 'false' && !s.disabled && r.querySelector('.title').textContent === 'Only devices with modern encryption' && r.querySelector('.sub').textContent.startsWith('Older apps of theirs') && (() => {{ const c = s.closest('.card').getBoundingClientRect(); return c.top >= {CI}.querySelector('.tiles').getBoundingClientRect().bottom - 1 && c.bottom <= {CI}.querySelector('.card.info').getBoundingClientRect().top + 1; }})(); }})()"),
            ('the switch inside the card', f"(() => {{ const c = {MODERN_CI}.closest('.card').getBoundingClientRect(); const q = {MODERN_CI}.getBoundingClientRect(); return q.width === 40 && q.right <= c.right && q.left >= c.left; }})()"),
            f"{MODERN_CI}.click()",
            ('on, and the chat is modern', f"{MODERN_CI}.getAttribute('aria-checked') === 'true' && anotherim.store.feature('omemo-chat').mode('ann@another.im', 'pavel@another.im') === 'modern'"),
            f"{MODERN_CI}.click()",
            ('off again, auto', f"{MODERN_CI}.getAttribute('aria-checked') === 'false' && anotherim.store.feature('omemo-chat').mode('ann@another.im', 'pavel@another.im') === 'auto'"),
        ], '', None, theme))
    return out


SCREENS += modern_only_screens('night') + modern_only_screens('day')

# One status per person (the user, 2026-10-27: "there is only one status
# ... the pubsub announced one; maybe with some emoji"; libtacky 1.1.7's
# status module): the Set status sheet with its emoji row, the line it sets
# under our name in the list, the contact's one status under theirs, and
# the devices popover's rows -- the state, the device's own status, its
# last interaction. Desktop and phone, Night and Day.
STATUS_SHEET = sheet('aim-presence-sheet')
OPEN_STATUS = "anotherim.store.ui.open('presence', { acc: 'ann@another.im' })"
PICK_PALM = f"{STATUS_SHEET}.querySelector('.emoji[data-emoji=\"🌴\"]').click()"
TYPE_VACATION = (f"(() => {{ const i = {STATUS_SHEET}.querySelector('#presence-status'); i.value = 'On vacation'; "
                 "i.dispatchEvent(new Event('input')); })()")
SET_STATUS = f"{STATUS_SHEET}.querySelector('form').dispatchEvent(new Event('submit', {{ cancelable: true }}))"
POP = f"{CHAT}.querySelector('header .presence-pop')"
# Shown at once, without the hover's half-second delay (2026-11-01).
SHOW_POP = f"(() => {{ const p = {POP}; p.style.transition = 'none'; p.style.visibility = 'visible'; p.style.opacity = '1'; }})()"

# Each row of the popover and of the contact page's Devices, drawn alike.
SAME_ROWS = (f"(() => {{ const a = [...{POP}.querySelectorAll('.res')]; const b = [...{CI}.querySelectorAll('.fact.devices li.res')]; "
             "const look = (x) => { const c = getComputedStyle(x); const t = x.querySelector('.res-time'); const g = x.querySelector('svg'); "
             "return [x.querySelector('.res-name').textContent.replace(/\\s+/g, ' ').trim(), c.display, c.fontSize, c.columnGap, g.getBoundingClientRect().width, t ? t.textContent.trim() : ''].join('|'); }; "
             "return a.length === 3 && b.length === 3 && a.every((x, i) => look(x) === look(b[i])); })()")


def status_screens(theme):
    sfx = '' if theme == 'night' else ' day'
    sheet_checks = [
        ('the emoji row, the picked one pressed and shown beside the field', f"{STATUS_SHEET}.querySelectorAll('.emoji').length >= 18 && {STATUS_SHEET}.querySelector('.emoji[aria-pressed=\"true\"]').dataset.emoji === '🌴' && {STATUS_SHEET}.querySelector('.picked').textContent.trim() === '🌴'"),
        ('the emoji cells inside the sheet, nothing sideways', f"(() => {{ const f = {STATUS_SHEET}.querySelector('form').getBoundingClientRect(); return [...{STATUS_SHEET}.querySelectorAll('.emoji')].every((e) => {{ const r = e.getBoundingClientRect(); return r.width >= 30 && r.left >= f.left - 1 && r.right <= f.right + 1; }}); }})()"),
        ('the field beside the emoji on one row', f"(() => {{ const a = {STATUS_SHEET}.querySelector('.picked').getBoundingClientRect(); const b = {STATUS_SHEET}.querySelector('#presence-status').getBoundingClientRect(); return Math.abs(a.top - b.top) < 4 && b.left > a.right; }})()"),
        # Five shows, five dots (#73): online green, free to chat a lighter
        # green, away amber, extended away an orange ring, busy red; then
        # Offline (2026-11-05), the dim dot of no presence.
        ('each of the five shows has a dot of its own, Offline last', f"(() => {{ const d = [...{STATUS_SHEET}.querySelectorAll('.show .dot')].map((x) => {{ const c = getComputedStyle(x); return c.backgroundColor + '|' + c.boxShadow; }}); return d.length === 6 && new Set(d.slice(0, 5)).size === 5 && !d.slice(0, 5).includes(d[5]) && {STATUS_SHEET}.querySelector('.show:last-child').dataset.show === 'offline' && {STATUS_SHEET}.querySelector('.show:last-child').textContent.trim().startsWith('Offline'); }})()"),
        ('extended away is a ring', f"getComputedStyle({STATUS_SHEET}.querySelector('.show[data-show=\"xa\"] .dot')).boxShadow.includes('inset')"),
    ]
    out = []
    for name, w in (('', 1100), ('phone ', 360)):
        out.append((f'{name}status sheet{sfx}', w, 720, [
            OPEN_STATUS,
            ('the sheet is open', f"!!{OVERLAYS}.querySelector('aim-presence-sheet')"),
            PICK_PALM,
            TYPE_VACATION,
            *sheet_checks,
        ], '', None, theme))
        out.append((f'{name}status set{sfx}', w, 720, [
            OPEN_STATUS,
            ('the sheet is open', f"!!{OVERLAYS}.querySelector('aim-presence-sheet')"),
            PICK_PALM,
            TYPE_VACATION,
            SET_STATUS,
            ('the sheet closed', f"!{OVERLAYS}.querySelector('aim-presence-sheet')"),
            ('our line under our name is the status, emoji first', f"{LIST}.querySelector('.heading .presence').textContent.trim() === '🌴 On vacation'"),
            OPEN_STATUS,
            ('opened again, it comes apart into the emoji and the text, with Clear status', f"{STATUS_SHEET}.querySelector('.emoji[aria-pressed=\"true\"]').dataset.emoji === '🌴' && {STATUS_SHEET}.querySelector('#presence-status').value === 'On vacation' && !!{STATUS_SHEET}.querySelector('.clear-status')"),
        ], '', None, theme))
    # Offline (the user, 2026-11-05: "we should have possibility to set
    # offline status"): the account disconnected as the aux menu's
    # Disconnect does, ticked while it lasts; another show connects again.
    for name, w in (('', 1100), ('phone ', 360)):
        out.append((f'{name}status offline{sfx}', w, 720, [
            OPEN_STATUS,
            f"{STATUS_SHEET}.querySelector('.show[data-show=\"offline\"]').click()",
            ('Offline ticked, no Clear status', f"{STATUS_SHEET}.querySelector('.show[aria-checked=\"true\"]').dataset.show === 'offline' && !{STATUS_SHEET}.querySelector('.clear-status')"),
            SET_STATUS,
            "",
            "",
            ('the sheet closed, the account down, its row saying Disconnected', f"!{OVERLAYS}.querySelector('aim-presence-sheet') && anotherim.store.state.connState['ann@another.im'] === 'disconnected' && {LIST}.querySelector('.title .me .presence').textContent.trim() === 'Disconnected'"),
            OPEN_STATUS,
            "",
            ('opened again, Offline is the one ticked', f"{STATUS_SHEET}.querySelector('.show[aria-checked=\"true\"]').dataset.show === 'offline'"),
            f"{STATUS_SHEET}.querySelector('.show[data-show=\"available\"]').click()",
            SET_STATUS,
            "",
            "",
            ('Online connects the account again', "anotherim.store.state.connState['ann@another.im'] === 'connected'"),
        ], '&quiet', None, theme))
    out.append((f'status devices popover{sfx}', 1100, 720, [
        OPEN_PAVEL,
        ("Pavel's one status under his name: his phone's, he publishes no mood", f"{CHAT}.querySelector('header .subject.presence').textContent.trim() === 'On the bus'"),
        SHOW_POP,
        # One line a device (the user, 2026-11-01: "remove this traffic
        # lights ... remove the status line itself"): glyph, name, when seen.
        ('one line a device: no dot, no state or status line, the time on the name\'s line', f"(() => {{ const r = [...{POP}.querySelectorAll('.res')]; return r.length === 3 && r.every((x) => {{ const n = x.querySelector('.res-name').getBoundingClientRect(); const t = x.querySelector('.res-time'); return !x.querySelector('.res-show') && !x.querySelector('.dot') && n.width > 0 && (!t || Math.abs(t.getBoundingClientRect().top - n.top) < 4); }}); }})()"),
        ("the phone's row says when it was last seen", f"[...{POP}.querySelectorAll('.res-time')].some((x) => x.textContent.trim().startsWith('was seen '))"),
        ('the popover inside the window', f"(() => {{ const b = {POP}.getBoundingClientRect(); return b.right <= innerWidth && b.bottom <= innerHeight; }})()"),
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        # The contact page's "Devices" in the popover's look (2026-11-01).
        ("the contact page's Devices drawn as the popover's rows: the same names and times in the same order, size, columns' gap and glyph (the colours are each side's palette's, Day's chat side being Ocean's)", SAME_ROWS),
    ], '', None, theme))
    for name, w in (('', 1100), ('phone ', 360)):
        out.append((f'{name}status devices{sfx}', w, 720, [
            "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
            ("his one status under his name", f"{CI}.querySelector('.head .status-line').textContent.trim() === 'On the bus'"),
            f"{CI}.querySelector('.fact.devices').scrollIntoView({{ block: 'center' }})",
            ('Devices: one line per device as the popover has them, the away one last with when it was seen', DEVICES_LINES),
        ], '', None, theme))
    return out


SCREENS += status_screens('night') + status_screens('day')

# The line under a person's name (the user, 2026-10-27: "what we display
# under the name: "<presence icon> presence text", the color is same as
# now. in case of missing text - "Last seen recently" etc. If case of
# missing it - just "Online/Busy/Not available". colors same."): their
# status in quotes after the presence dot, else their last seen, else the
# state alone, in the chat header and on the contact page; and a long
# status in the devices' rows never pushing a device's name out (hx26's
# status, 2026-10-27), two lines at most. Desktop and phone, Night and Day.
PAVEL_LINE = f"{CHAT}.querySelector('header .subject.presence')"
CI_LINE = f"{CI}.querySelector('.head .status-line')"
# The presence dot moved to the name line, after the name (the user,
# 2026-10-31: "the status circle ... should be moved upstairs, to the nick
# line"), in the header and on the contact page alike.
PAVEL_NAME = f"{CHAT}.querySelector('header .who .title > .name')"
PAVEL_DOT = f"{CHAT}.querySelector('header .who .title > .name + .dot')"
CI_DOT = f"{CI}.querySelector('.head .name .presence-dot')"
LONG_STATUS = ('You have blocked this contact and cannot receive messages from them. '
               'This is a status text of two hundred characters, which goes on and on to see '
               'that it wraps and stops at two lines.')[:200]
DEVICES = "anotherim.backend.notify('mock', 'devices', {{ resource: {r!r}, show: {show!r}, status: {status!r} }})"
NO_STATUS = DEVICES.format(r='*', show='available', status='')
BUSY = DEVICES.format(r='*', show='dnd', status='')
LONG_PHONE = DEVICES.format(r='another.im.xac1wFQW-x', show='away', status=LONG_STATUS)
OPEN_PAVEL_INFO = "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'pavel@another.im' })"
# Each device row: one line (2026-11-01), the name whole in height and not
# pushed out (a name box at least 3em wide), its time beside it.
POP_ROWS_KEEP_NAMES = (f"(() => {{ const r = [...{POP}.querySelectorAll('.res')]; return r.length === 3 && r.every((x) => {{ "
                       "const n = x.querySelector('.res-name').getBoundingClientRect(); const t = x.querySelector('.res-time'); const lh = parseFloat(getComputedStyle(x).lineHeight) || 16; "
                       "return n.width >= 30 && n.height > 0 && (!t || Math.abs(t.getBoundingClientRect().top - n.top) < 4) && x.getBoundingClientRect().height <= lh + 6; }); })()")
DEVICES_KEEP_NAMES = (f"(() => {{ const r = [...{CI}.querySelectorAll('ul.devices > li.res')]; return r.length === 3 && r.every((x) => {{ "
                      "const n = x.querySelector('.res-name').getBoundingClientRect(); const t = x.querySelector('.res-time'); const lh = parseFloat(getComputedStyle(x).lineHeight) || 16; "
                      "return n.width >= 30 && n.height > 0 && (!t || Math.abs(t.getBoundingClientRect().top - n.top) < 4) && x.getBoundingClientRect().height <= lh + 6; }); })()")


def status_line_screens(theme):
    sfx = '' if theme == 'night' else ' day'
    out = []
    for name, w in (('', 1100), ('phone ', 360)):
        out.append((f'{name}status line header status{sfx}', w, 720, [
            OPEN_PAVEL,
            ('1. the status: the presence dot on the name line, his words plain under it, no quotes', f"{PAVEL_LINE}.textContent.trim() === 'On the bus' && !!{PAVEL_DOT} && !{PAVEL_LINE}.querySelector('.dot') && {PAVEL_LINE}.dataset.line === 'status'"),
            ('the dot in the colour of the words', f"getComputedStyle({PAVEL_DOT}).backgroundColor === getComputedStyle({PAVEL_LINE}).color || {PAVEL_LINE}.classList.contains('presence--off')"),
            ('no quote marks around it anywhere in the header (the user, 2026-10-29)', f"!/[“”«»„\"]/.test({CHAT}.querySelector('header').textContent)"),
            ('the dot right after the name, centred on its line, above the presence line', f"(() => {{ const d = {PAVEL_DOT}.getBoundingClientRect(); const n = {PAVEL_NAME}.getBoundingClientRect(); const l = {PAVEL_LINE}.getBoundingClientRect(); return d.width === 8 && d.left >= n.right && d.left - n.right < 10 && Math.abs((d.top + d.bottom) / 2 - (n.top + n.bottom) / 2) < 3 && d.bottom <= l.top + 1; }})()"),
        ], '', None, theme))
        out.append((f'{name}status line header seen{sfx}', w, 720, [
            OPEN_PAVEL,
            NO_STATUS,
            '',
            ('2. no status: the last seen, the dot on the name line in its colour, none in the line', f"{PAVEL_LINE}.textContent.trim() === 'Last seen recently' && {PAVEL_DOT}?.classList.contains('dot--recent') && !{PAVEL_LINE}.querySelector('.dot') && {PAVEL_LINE}.classList.contains('presence--recent')"),
        ], '', None, theme))
        out.append((f'{name}status line header state{sfx}', w, 720, [
            OPEN_PAVEL,
            BUSY,
            '',
            ('3. neither: the state alone, Busy, red, the dot red on the name line', f"{PAVEL_LINE}.textContent.trim() === 'Busy' && {PAVEL_DOT}?.classList.contains('dot--bad') && !{PAVEL_LINE}.querySelector('.dot') && {PAVEL_LINE}.classList.contains('presence--bad')"),
        ], '', None, theme))
        out.append((f'{name}status line contact status{sfx}', w, 720, [
            OPEN_PAVEL,
            OPEN_PAVEL_INFO,
            ('1. the status: the presence dot after his name, his words plain under it, no quotes', f"{CI_LINE}.textContent.trim() === 'On the bus' && !!{CI_DOT} && !{CI_LINE}.querySelector('.presence-dot')"),
        ], '', None, theme))
        out.append((f'{name}status line contact seen{sfx}', w, 720, [
            OPEN_PAVEL,
            NO_STATUS,
            '',
            OPEN_PAVEL_INFO,
            ('2. no status: the last seen, the dot after his name, none in the line', f"{CI_LINE}.textContent.trim() === 'Last seen recently' && !!{CI_DOT} && !{CI_LINE}.querySelector('.presence-dot')"),
        ], '', None, theme))
        out.append((f'{name}status line contact state{sfx}', w, 720, [
            OPEN_PAVEL,
            BUSY,
            '',
            OPEN_PAVEL_INFO,
            ('3. neither: the state alone, Busy, the dot after his name, none in the line', f"{CI_LINE}.textContent.trim() === 'Busy' && !!{CI_DOT} && !{CI_LINE}.querySelector('.presence-dot')"),
        ], '', None, theme))
        out.append((f'{name}status line long popover{sfx}', w, 720, [
            OPEN_PAVEL,
            LONG_PHONE,
            '',
            SHOW_POP,
            ('every device on one line, its name whole and its time beside it', POP_ROWS_KEEP_NAMES),
            ('the 200-character status is not in the popover (the header\'s line says the contact\'s)', f"!{POP}.textContent.includes('You have blocked this contact')"),
            ('the popover inside the window', f"(() => {{ const b = {POP}.getBoundingClientRect(); return b.right <= innerWidth && b.bottom <= innerHeight; }})()"),
        ], '', None, theme))
        out.append((f'{name}status line long devices{sfx}', w, 720, [
            OPEN_PAVEL,
            LONG_PHONE,
            '',
            OPEN_PAVEL_INFO,
            f"{CI}.querySelector('.fact.devices').scrollIntoView({{ block: 'center' }})",
            ('every device on one line, its name whole and its time beside it', DEVICES_KEEP_NAMES),
            ('the 200-character status is not in the list (the line under the name says the contact\'s)', f"!{CI}.querySelector('.fact.devices').textContent.includes('You have blocked this contact')"),
        ], '', None, theme))
    return out


SCREENS += status_line_screens('night') + status_line_screens('day')
SCREENS += [
    ('phone contact info self', 360, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', jid: 'ann@another.im' })",
        ('the full-window sheet', f"{CI}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
        ('nothing scrolls sideways', f"(() => {{ const b = {CI}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return b.scrollWidth <= b.clientWidth + 1; }})()"),
    ]),
    # A room's member, from their picture in the room: the same page, with
    # the room's facts and a private message in place of the chat.
    ('room member', 1100, 720, [
        "anotherim.store.ui.open('contact-info', { acc: 'ann@another.im', room: 'tacky@conference.another.im', nick: 'mira' })",
        ('the nick under the picture, with the role chip', f"{CI}.querySelector('.head .name').textContent.trim() === 'mira' && !!{CI}.querySelector('.chips .role')"),
        ('Private message, and no Call or Encryption tile', f"!!{CI}.querySelector('.tile.message') && !{CI}.querySelector('.tile.call, .tile.encryption')"),
        ('no status switches and no Block', f"!{CI}.querySelector('.card.sharing, .card.last')"),
    ]),
]

# Who is typing, as Telegram draws it (the user, 2026-10-12: "let's move
# typing notification to header bar and in chat list just same as
# Telegram"): the dots and the words in place of the header's presence line
# and of the rows' previews, in a light tint of the accent; no phantom row in the feed.
CHAT_STATE = "anotherim.backend.notify('mock', 'chatState', {jid})"
ACCENT_OF = ("(() => {{ const el = {el}; const d = document.createElement('span'); d.style.color = 'var(--accent)'; el.parentElement.append(d); "
             "const c = getComputedStyle(d).color; d.remove(); return c === getComputedStyle(el).color; }})()")
# The typing line's own colour: a light tint of the accent, as Telegram's
# sky blue (the user, 2026-10-13: "typing notification should be way too
# lighter") -- the same mix the page asks for, worked out by the engine.
TYPING_TINT_OF = ("(() => {{ const el = {el}; const d = document.createElement('span'); d.style.color = 'color-mix(in oklab, var(--accent) 72%, white)'; el.parentElement.append(d); "
           "const c = getComputedStyle(d).color; d.remove(); return c === getComputedStyle(el).color; }})()")
TYPING_LINE = f"{CHAT}.querySelector('header .subject.typing-line')"
ROW_TYPING = f"[...{LIST}.querySelectorAll('.preview .typing-line')]"
# Telegram's "··· typing" (the user, 2026-10-12: "now the first (...) is
# VERY big and in telegram its '··· typing' but not the '··· typing -··'"):
# three small dots no taller than the lowercase letters, level with their
# middle, and nothing after the word; in Night and Day, at a desktop's width
# and a phone's (where the list and the chat are separate pages).
def small_dots(line):
    return [
        ('three small dots, sized to the text', f"(() => {{ const fs = parseFloat(getComputedStyle({line}).fontSize); const d = [...{line}.querySelectorAll('.typing-dots i')].map((i) => i.getBoundingClientRect()); return d.length === 3 && d.every((r) => r.width >= 2 && r.width <= fs * 0.3 && r.height <= fs * 0.3); }})()"),
        ('nothing follows the word', f"!/[.…·-]\\s*$/.test({line}.textContent.trim()) && {line}.lastChild.nodeType === 3"),
        ('the dots sit level with the middle of the lowercase letters', f"(() => {{ const l = {line}; const r = document.createRange(); const t = [...l.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()); r.setStart(t, 0); r.setEnd(t, 1); const x = r.getBoundingClientRect(); const d = l.querySelector('.typing-dots i').getBoundingClientRect(); const mid = (d.top + d.bottom) / 2; return mid > x.top + x.height * 0.4 && mid < x.bottom - x.height * 0.1; }})()"),
    ]


def typing_screens(theme):
    sfx = '' if theme == 'night' else ' day'
    pavel = CHAT_STATE.format(jid="{ jid: 'pavel@another.im', state: 'composing' }")
    mira = CHAT_STATE.format(jid="{ jid: 'tacky@conference.another.im', nick: 'mira', state: 'composing' }")
    reed = CHAT_STATE.format(jid="{ jid: 'tacky@conference.another.im', nick: 'reed', state: 'composing' }")
    return [
        (f'typing{sfx}', 1100, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            pavel, mira, reed,
            ('the header says it in place of the presence line', f"!!{TYPING_LINE} && {CHAT}.querySelectorAll('header .subject').length === 1 && {TYPING_LINE}.textContent.trim() === 'typing'"),
            *small_dots(TYPING_LINE),
            ('in a light tint of the accent', TYPING_TINT_OF.format(el=TYPING_LINE)),
            ('on one line, in the bar', f"(() => {{ const l = {TYPING_LINE}.getBoundingClientRect(), h = {HEADER}.getBoundingClientRect(); return l.height < 24 && l.top >= h.top && l.bottom <= h.bottom; }})()"),
            ('the rows say it in place of the preview', f"{ROW_TYPING}.map((n) => n.textContent.trim()).sort().join('|') === 'mira and reed are typing|typing'"),
            *[(f'in the list: {k}', v) for k, v in small_dots(f"{ROW_TYPING}[0]")],
            ('in the same tint', TYPING_TINT_OF.format(el=f"{ROW_TYPING}[0]")),
            ('no phantom row in the feed', f"!{CHAT}.querySelector('.phantom')"),
            # The user, 2026-10-12: "the 'new messages' should be as other system messages".
            ('"New messages" is a system pill, as the day heading', f"(() => {{ const n = {CHAT}.querySelector('.newmark span'), d = {CHAT}.querySelector('.daybreak span'); if (!n || !d) return false; const a = getComputedStyle(n), b = getComputedStyle(d); return a.color === b.color && a.backgroundColor === b.backgroundColor && a.fontSize === b.fontSize; }})()"),
            ('with no rule across the feed', f"getComputedStyle({CHAT}.querySelector('.newmark'), '::before').content === 'none'"),
        ], '', None, theme),
        (f'typing phone{sfx}', 380, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            pavel,
            ('the header says it', f"!!{TYPING_LINE} && {TYPING_LINE}.textContent.trim() === 'typing'"),
            *small_dots(TYPING_LINE),
            ('in a light tint of the accent', TYPING_TINT_OF.format(el=TYPING_LINE)),
        ], '', None, theme),
        (f'typing list phone{sfx}', 380, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            pavel, mira, reed,
            ('the rows say it in place of the preview', f"{ROW_TYPING}.map((n) => n.textContent.trim()).sort().join('|') === 'mira and reed are typing|typing'"),
            *small_dots(f"{ROW_TYPING}[1]"),
            ('in a light tint of the accent', TYPING_TINT_OF.format(el=f"{ROW_TYPING}[0]")),
        ], '', None, theme),
    ]


SCREENS += typing_screens('night') + typing_screens('day')


# Clear history… and Delete locally (the user, 2026-11-07: "please add clear
# local history with confirmation and even possibility to delete single
# local message - or multi selected"): each asks first, a danger button
# beside Cancel, in the words of the "Keep message history" setting; Delete
# locally from a bubble's menu (one) and from the selection header (the
# count), Clear history… from the chat list's row menu with the setting off.
LD_DLG = f"{OVERLAYS}.querySelector('.dialog')"
LD_ITEM = "[...{o}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === '{label}')"
LD_SHOWS = ("(() => {{ const d = " + LD_DLG + "; if (!d) return false; const r = d.getBoundingClientRect(); "
            "return d.querySelector('h2').textContent.trim() === {title!r} && d.querySelector('p').textContent.trim() === {text!r} "
            "&& d.querySelector('button[type=submit]').classList.contains('btn--danger') && d.querySelector('button[type=submit]').textContent.trim() === {confirm!r} "
            "&& !!d.querySelector('.cancel') && r.right <= innerWidth && r.left >= 0 "
            "&& [...d.querySelectorAll('h2, p, button')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }}); }})()")
LD_CANCEL = f"{OVERLAYS}.querySelector('.dialog .cancel').click()"
LD_OK = f"{OVERLAYS}.querySelector('.dialog button[type=submit]').click()"
LD_KEEP_ONE = "The message leaves this chat but stays in this device's archive. Nothing is deleted elsewhere."
LD_KEEP_MANY = "The messages leave this chat but stay in this device's archive. Nothing is deleted elsewhere."
LD_GONE_MANY = 'The messages and their files are deleted from this device only.'


def local_delete_screens(theme, w=1100):
    phone = ' phone' if w < 600 else ''
    return [
        (f'delete locally{phone} {theme}', w, 720, [
            OPEN_PAVEL,
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "",
            "window.__ldRows = " + ROWS + ".length",
            MENU_ON_LAST,
            "",
            ('the bubble menu has Delete locally', f"!!{LD_ITEM.format(o=OVERLAYS, label='Delete locally')}"),
            f"{LD_ITEM.format(o=OVERLAYS, label='Delete locally')}.click()",
            "",
            ('it asks first, in the singular, the archive\'s words, a danger Delete beside Cancel, all inside the box',
             LD_SHOWS.format(title='Delete the message locally?', text=LD_KEEP_ONE, confirm='Delete')),
            LD_CANCEL,
            "",
            ('Cancel deleted nothing', f"!{LD_DLG} && {ROWS}.length === window.__ldRows"),
            MENU_ON_LAST,
            "",
            f"{LD_ITEM.format(o=OVERLAYS, label='Delete locally')}.click()",
            "",
            LD_OK,
            "",
            ('Delete took the row away', f"!{LD_DLG} && {ROWS}.length === window.__ldRows - 1"),
            f"(() => {{ const rows = {ROWS}.filter((r) => r.message && !r.message.retracted && r.message.content?.type === 'text'); const sel = anotherim.store.feature('selection'); sel.toggle(rows.at(-1).message); sel.toggle(rows.at(-2).message); }})()",
            "",
            ('the selection header has Delete locally', f"!!{CHAT}.querySelector('header button.tool[title=\"Delete locally\"]')"),
            f"{CHAT}.querySelector('header button.tool[title=\"Delete locally\"]').click()",
            "",
            ('it asks for the two, in the plural', LD_SHOWS.format(title='Delete 2 messages locally?', text=LD_KEEP_MANY, confirm='Delete')),
            LD_CANCEL,
            "",
            ('and Cancel left the rows', f"!{LD_DLG} && {ROWS}.length === window.__ldRows - 1"),
        ], '', None, theme),
        (f'clear history{phone} {theme}', w, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.closeChat()",
            "anotherim.store.settings.set('preserve_history', '0')",
            "",
            f"{LIST}.querySelector(`li[data-jid='pavel@another.im'] button.row`).dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 200, clientY: 200}}))",
            "",
            ('the row menu has Clear history…', f"!!{LD_ITEM.format(o=OVERLAYS, label='Clear history…')}"),
            f"{LD_ITEM.format(o=OVERLAYS, label='Clear history…')}.click()",
            "",
            ('it asks first, the deleted-with-files words, a danger Clear beside Cancel, all inside the box',
             LD_SHOWS.format(title='Clear the history?', text=LD_GONE_MANY, confirm='Clear')),
            LD_OK,
            "",
            OPEN_PAVEL,
            "",
            ('Clear emptied the chat', f"!{LD_DLG} && {ROWS}.length === 0"),
            "anotherim.store.settings.set('preserve_history', '1')",
        ], '', None, theme),
    ]


SCREENS += [s for _t in ('night', 'day') for _w in (1100, 380) for s in local_delete_screens(_t, _w)]

# Delete (for everyone) and Delete locally apart (interop batch 1: one above
# the other, the two were taken for each other): on our own message's
# menu, Delete under Edit and Delete locally last, past a divider; in a
# 1280x800 window and on a 360 px phone.
OWN_LAST = f"{ROWS}.filter((r) => r.message && r.message.is_outgoing && !r.message.retracted && r.message.content?.type === 'text').at(-1)"
MENU_ITEMS = f"[...{OVERLAYS}.querySelectorAll('.menu button.item')]"


def delete_apart_screens(theme):
    return [(f'message menu deletes apart{kind} {theme}', w, h, [
        OPEN_PAVEL,
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        f"{OWN_LAST}.scrollIntoView({{ block: 'center' }})",
        '',
        f"(() => {{ const b = {OWN_LAST}.shadowRoot.querySelector('.bubble').getBoundingClientRect(); {OWN_LAST}.shadowRoot.querySelector('.bubble').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, composed: true, clientX: b.left + 10, clientY: b.top + 10 }})); }})()",
        '',
        ('Delete and Delete locally both there, Delete locally last', f"(() => {{ const n = {MENU_ITEMS}.map((b) => b.textContent.trim()); return n.includes('Delete') && n.at(-1) === 'Delete locally' && n.indexOf('Delete locally') - n.indexOf('Delete') > 1; }})()"),
        ('a divider before Delete locally', f"{MENU_ITEMS}.at(-1).previousElementSibling?.classList.contains('sep')"),
        ('the menu inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.top >= 0 && m.right <= innerWidth && m.bottom <= innerHeight + 1; }})()"),
    ], '', None, theme) for kind, w, h in (('', 1280, 800), (' phone', 360, 720))]


SCREENS += delete_apart_screens('night') + delete_apart_screens('day')

# A file downloaded before is not offered for download again (interop batch
# 1: "after restarts aim offers Download again on Kaidan files it had
# downloaded"). What outlives a restart is the browser's cache of the bytes;
# the page's transfers do not, as they do not outlive leaving the chat. So
# the bytes of one file are put in the cache as a Download leaves them,
# then two plain files from Pavel arrive: the cached one is drawn with Save,
# the other with Download; the same after the chat is left and opened again.
HELD_URL = 'https://upload.another.im/kaidan/5tguSQyso9'
HELD_CARD = ("[...{c}.querySelectorAll('aim-message-row')].find((r) => (r.message?.content?.attachments || []).some((a) => a.url === '{u}'))"
             ".shadowRoot.querySelector('.attachment .link').textContent.trim()")
SCREENS += [('file downloaded before', 1100, 720, [
    f"caches.open('anotherim-attachments').then((c) => c.put('{HELD_URL}', new Response('held bytes')))",
    '',
    OPEN_PAVEL,
    '',
    "anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { from_jid: 'pavel@another.im', content: { type: 'media', caption: '', attachments: [{ type: 'file', url: '" + HELD_URL + "', name: 'pic-193013-kaidan.png.bin', mime: '', size: 10, path: '', thumb: '', thumb_width: 0, thumb_height: 0 }] } } })",
    "anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { from_jid: 'pavel@another.im', content: { type: 'media', caption: '', attachments: [{ type: 'file', url: 'https://upload.another.im/kaidan/never-fetched', name: 'notes.txt', mime: 'text/plain', size: 10, path: '', thumb: '', thumb_width: 0, thumb_height: 0 }] } } })",
    '',
    ('the file whose bytes are here offers Save, not Download', f"{HELD_CARD.format(c=CHAT, u=HELD_URL)} === 'Save'"),
    ('the one never fetched offers Download', f"{HELD_CARD.format(c=CHAT, u='https://upload.another.im/kaidan/never-fetched')} === 'Download'"),
    "anotherim.store.openChat('mira@example.org')",
    '',
    OPEN_PAVEL,
    '',
    ('opened again: still Save', f"{HELD_CARD.format(c=CHAT, u=HELD_URL)} === 'Save'"),
])]


# The chat list's tags (tag-bar.ts, tag-editor-sheet.ts; the user,
# 2026-10-26: Telegram's folder tabs): the tab bar under the header while
# Settings' Appearance "Use tags" is on (the default) and the account menu's
# "Show tags" check has it out, All chats and the mock's two
# tags, the one in front underlined; a tag narrows the rows; a tab's menu,
# All chats' with New tag…; "Use tags" off, no tabs row; and the editor
# sheet, at desk and phone width.
TAGBAR = f"{LIST}.querySelector('aim-tag-bar')"
TAGTABS = f"[...{TAGBAR}.shadowRoot.querySelectorAll('.tab')]"
TAGED = sheet('aim-tag-editor-sheet')


def tag_screens(theme):
    sfx = '' if theme == 'night' else ' day'
    bar_checks = [
        # The folder button is gone (2026-11-05): the account menu's "Show tags" check has the bar out.
        ('the tabs are drawn, and no folder button anywhere in the list', f"!!{TAGBAR} && !{LIST}.querySelector('.tags-toggle')"),
        ('the bar is under the title, inside the header', f"(() => {{ const b = {TAGBAR}.getBoundingClientRect(), t = {LIST}.querySelector('header .title').getBoundingClientRect(), h = {LIST}.querySelector('header').getBoundingClientRect(); return b.top >= t.bottom - 1 && b.bottom <= h.bottom + 1; }})()"),
        # The three built-ins in every app (the user, 2026-11-16), then the user's own.
        ('All, Unread and Groups first, then the two tags', f"{TAGTABS}.map((t) => t.querySelector('.name').textContent.trim()).join('|') === 'All|Unread|Groups|Duck pond|Work'"),
        ('the bar does not push the list sideways', f"{LIST}.querySelector('ul').scrollWidth <= {LIST}.querySelector('ul').clientWidth + 1"),
    ]
    return [
        (f'tags{sfx}', 1100, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.settings.set('use_tags', '1')",
            *bar_checks,
            f"{TAGTABS}[4].click()",
            ('Work is in front, underlined in the accent', f"(() => {{ const t = {TAGTABS}[4]; const u = getComputedStyle(t, '::after'); return t.getAttribute('aria-selected') === 'true' && u.content !== 'none' && u.backgroundColor === getComputedStyle(t).color; }})()"),
            ('the list holds Work’s two chats', f"[...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid).sort().join('|') === 'nadia@example.org|tacky@conference.another.im'"),
            f"{TAGTABS}[1].click()",
            ('Unread holds only chats with unread messages or marked unread', f"(() => {{ const by = new Map(anotherim.store.state.chats.map((c) => [c.jid, c])); const j = [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => by.get(l.dataset.jid)); return j.length > 0 && j.every((c) => c && (c.unread > 0 || c.marked_unread === true)); }})()"),
            f"{TAGTABS}[2].click()",
            ('Groups holds only rooms', f"(() => {{ const by = new Map(anotherim.store.state.chats.map((c) => [c.jid, c])); const j = [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => by.get(l.dataset.jid)); return j.length > 0 && j.every((c) => c && c.groupchat); }})()"),
            f"{TAGTABS}[0].click()",
        ], '', None, theme),
        (f'tags menu{sfx}', 1100, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.settings.set('use_tags', '1')",
            f"{TAGTABS}[0].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 160, clientY: 120}}))",
            ('All chats\' menu makes the first tag', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).join('|') === 'New tag…'"),
            "anotherim.store.ui.closeMenu()",
            f"{TAGTABS}[1].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 160, clientY: 120}}))",
            ('Unread, a built-in, only makes a tag', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).join('|') === 'New tag…'"),
            "anotherim.store.ui.closeMenu()",
            f"{TAGTABS}[3].dispatchEvent(new MouseEvent('contextmenu', {{bubbles: true, composed: true, clientX: 160, clientY: 120}}))",
            ('the tab menu edits, moves, deletes and makes', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()).join('|') === 'Edit tag…|Move right|Delete tag…|New tag…'"),
        ], '', None, theme),
        (f'tags phone{sfx}', 380, 760, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.settings.set('use_tags', '1')",
            *bar_checks,
            ('the tabs fit a phone or scroll in the bar alone', f"(() => {{ const l = {TAGBAR}.shadowRoot.querySelector('[role=tablist]'); return getComputedStyle(l).overflowX === 'auto' && document.documentElement.scrollWidth <= window.innerWidth + 1; }})()"),
        ], '', None, theme),
        (f'tags off{sfx}', 1100, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.settings.set('use_tags', '1')",
            "anotherim.store.ui.open('preferences', { section: 'appearance' })",
            "",
            ('Appearance has "Use tags", on', f"{PREFS}.querySelector('.appearance button.switch.use-tags').getAttribute('aria-checked') === 'true'"),
            f"{PREFS}.querySelector('.appearance button.switch.use-tags').click()",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "",
            ('"Use tags" off: no tabs row, and the list holds every chat', f"!{TAGBAR} && !{LIST}.querySelector('.tags-toggle') && [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].length > 2"),
            ('the header is the title and the search row alone', f"[...{LIST}.querySelector('header').children].every((c) => c.localName !== 'aim-tag-bar')"),
        ], '', None, theme),
        (f'tag editor{sfx}', 1100, 720, [
            "anotherim.store.ui.open('tag-editor', { id: 't0c0ffee0' })",
            ('the form opens on the tag', f"{TAGED}.querySelector('#tag-name').value === 'Work'"),
            ('Chosen is the choice, with its two chats', f"{TAGED}.querySelector('select[data-group=tag-show]').value === 'chosen' && {TAGED}.querySelectorAll('.tag-include .chip').length === 2"),
            ('Show lists All, the four kinds and Chosen (#84)', f"[...{TAGED}.querySelectorAll('select[data-group=tag-show] option')].map((o) => o.textContent.trim()).join('|') === 'All|People|Groups|Channels|Bots|Chosen'"),
            ('Left out has Muted chats, Read chats and Offline contacts, off', f"[...{TAGED}.querySelectorAll('.tag-exclude button.switch')].map((b) => b.classList.contains('skip-muted') ? 'm' : b.classList.contains('skip-read') ? 'r' : b.classList.contains('skip-offline') ? 'o' : '?').join('') === 'mro' && [...{TAGED}.querySelectorAll('.tag-exclude button.switch')].every((b) => b.getAttribute('aria-checked') === 'false')"),
            f"{TAGED}.querySelector('.add-exclude').click()",
            ('the chooser lists the chats to leave out', f"{TAGED}.querySelectorAll('.picker label.chat').length >= 3"),
        ], '', None, theme),
        (f'tag editor phone{sfx}', 360, 720, [
            "anotherim.store.ui.open('tag-editor', {})",
            ('Save waits for a name', f"{TAGED}.querySelector('button.save').disabled"),
            ('the sheet does not scroll sideways', f"(() => {{ const b = {TAGED}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return !b || b.scrollWidth <= b.clientWidth + 1; }})()"),
            ('the six choices fit the line, a select inside the sheet', f"(() => {{ const g = {TAGED}.querySelector('select[data-group=tag-show]'), b = {TAGED}.querySelector('.tag-include').getBoundingClientRect(), r = g.getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1; }})()"),
        ], '', None, theme),
        # A tag belongs to the accounts it shows in (#108): with a second
        # account the editor has an Accounts card, the account in front
        # alone ticked for a new tag; saved, its tab is in that account's bar
        # and not in the other's, and comes back in front on its own.
        *[(f'tag accounts{sfx}{w_sfx}', w, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.settings.set('use_tags', '1')",
            "anotherim.store.settings.set('ui_tags_bar', '1')",
            *TWO_ACCOUNTS,
            "anotherim.store.ui.open('tag-editor', {})",
            "",
            ('an Accounts card after the name, the account in front alone ticked', f"(() => {{ const k = [...{TAGED}.querySelectorAll('.settings > .card')].map((c) => c.classList[1]); const t = [...{TAGED}.querySelectorAll('.tag-accounts input[data-acc]')].map((i) => i.dataset.acc + '=' + i.checked); return k[0] === 'tag-name' && k[1] === 'tag-accounts' && t.join('|') === 'ann@another.im=true|bob@work.example=false' && !{TAGED}.querySelector('.tag-more .ticks.accounts'); }})()"),
            ('the ticks fit the card, nothing sideways', f"(() => {{ const c = {TAGED}.querySelector('.tag-accounts').getBoundingClientRect(); const b = {TAGED}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return [...{TAGED}.querySelectorAll('.tag-accounts label')].every((l) => {{ const r = l.getBoundingClientRect(); return r.width > 0 && r.left >= c.left - 0.5 && r.right <= c.right + 0.5; }}) && (!b || b.scrollWidth <= b.clientWidth + 1); }})()"),
            f"(() => {{ const n = {TAGED}.querySelector('#tag-name'); n.value = 'Job'; n.dispatchEvent(new Event('input')); }})()",
            "",
            f"{TAGED}.querySelector('form').dispatchEvent(new Event('submit', {{ cancelable: true }}))",
            "",
            ('saved for ann alone and in front in her bar', f"!{OVERLAYS}.querySelector('aim-tag-editor-sheet') && !{SHELL}.querySelector('aim-tag-editor-sheet') && {TAGTABS}.some((t) => t.getAttribute('aria-selected') === 'true' && t.textContent.includes('Job'))"),
            "anotherim.store.selectAccount('bob@work.example')",
            "",
            ('bob\'s bar has no Job tab, All chats in front', f"anotherim.store.state.activeAccount === 'bob@work.example' && !{TAGTABS}.some((t) => t.textContent.includes('Job')) && {TAGTABS}[0].getAttribute('aria-selected') === 'true'"),
            "anotherim.store.selectAccount('ann@another.im')",
            "",
            ('back on ann, Job is in front again', f"{TAGTABS}.some((t) => t.getAttribute('aria-selected') === 'true' && t.textContent.includes('Job'))"),
        ], '', None, theme) for w, w_sfx in ((1100, ''), (360, ' phone'))],
        # A list's chats as chips under its caption, open or not, at a phone's
        # 360 px, where they wrap soonest: three rows of 28 px at most, the
        # picker's search under them, each chip whole inside the card with its
        # name cut short rather than spilling.
        (f'tag editor chips{sfx}', 360, 720, [
            "anotherim.store.ui.open('tag-editor', { id: 't0c0ffee0' })",
            ('Work\'s two chats are chips under "Chosen chats" and "2 chosen", no rows', f"(() => {{ const c = {TAGED}.querySelector('.tag-include .caption'); return !!c && c.firstElementChild.textContent.trim() === 'Chosen chats' && c.querySelector('.count').textContent.trim() === '2 chosen' && {TAGED}.querySelectorAll('.tag-include .chips .chip').length === 2 && !{TAGED}.querySelector('.tag-include div.chat') && c.getBoundingClientRect().bottom <= {TAGED}.querySelector('.tag-include .chips').getBoundingClientRect().top + 0.5; }})()"),
            f"{TAGED}.querySelector('.add-include').click()",
            ('the picker opens under the chips, which stay', f"{TAGED}.querySelectorAll('.tag-include .chips .chip').length === 2 && {TAGED}.querySelector('.pick-search').getBoundingClientRect().top >= {TAGED}.querySelector('.tag-include .chips').getBoundingClientRect().bottom"),
            f"[...{TAGED}.querySelectorAll('.picker label.chat input')].filter((i) => !i.checked).forEach((i) => i.click())",
            ('every chat ticked is a chip', f"{TAGED}.querySelectorAll('.tag-include .chips .chip').length === {TAGED}.querySelectorAll('.picker label.chat input:checked').length && {TAGED}.querySelectorAll('.tag-include .chips .chip').length >= 5"),
            ('the chips wrap inside the card, at most three rows high, each with a size and inside the strip', f"(() => {{ const s = {TAGED}.querySelector('.tag-include .chips'); const r = s.getBoundingClientRect(); const c = [...s.querySelectorAll('.chip')].map((x) => x.getBoundingClientRect()); return r.height >= 27 && r.height <= 96.5 && s.scrollWidth <= s.clientWidth + 1 && new Set(c.map((b) => Math.round(b.top))).size >= 2 && c.every((b) => b.width > 40 && Math.round(b.height) === 28 && b.left >= r.left - 0.5 && b.right <= r.right + 0.5); }})()"),
            ('a chip\'s picture, name and cross are drawn, the name cut rather than spilling', f"(() => {{ const c = [...{TAGED}.querySelectorAll('.tag-include .chip')]; return c.length >= 5 && c.every((x) => {{ const a = x.querySelector('aim-avatar').getBoundingClientRect(), d = x.querySelector('.drop').getBoundingClientRect(), n = x.querySelector('.name'); return a.width >= 20 && d.width >= 16 && (n.scrollWidth <= n.clientWidth + 1 || getComputedStyle(n).textOverflow === 'ellipsis'); }}); }})()"),
            ('the search sits under the chips', f"{TAGED}.querySelector('.pick-search').getBoundingClientRect().top >= {TAGED}.querySelector('.tag-include .chips').getBoundingClientRect().bottom"),
            ('the sheet does not scroll sideways', f"(() => {{ const b = {TAGED}.querySelector('aim-sheet').shadowRoot.querySelector('.body'); return !b || b.scrollWidth <= b.clientWidth + 1; }})()"),
            f"{TAGED}.querySelector('.tag-include .chip[data-chat=\"nadia@example.org\"] .drop').click()",
            ('a chip\'s cross takes its chat out and unticks it', f"!{TAGED}.querySelector('.tag-include .chip[data-chat=\"nadia@example.org\"]') && !{TAGED}.querySelector('.picker label.chat[data-chat=\"nadia@example.org\"] input').checked"),
            f"{TAGED}.querySelector('.pick-done').click()",
            ('Done leaves the chips as they were', f"{TAGED}.querySelectorAll('.tag-include .chips .chip').length >= 4 && !{TAGED}.querySelector('.picker')"),
            f"{TAGED}.querySelector('.add-exclude').click()",
            ('Left out with none yet says so where the chips go', f"(() => {{ const n = {TAGED}.querySelector('.tag-exclude .chips .none'); return !!n && n.textContent.trim() === 'None yet: tick the chats below.' && n.getBoundingClientRect().height > 0; }})()"),
            f"{TAGED}.querySelector('.picker label.chat[data-chat=\"nadia@example.org\"] input').click()",
            f"{TAGED}.querySelector('.pick-done').click()",
            ('after Done the chat left out is a chip under "Chats left out"', f"(() => {{ const c = {TAGED}.querySelector('.tag-exclude .caption'); return !!c && c.firstElementChild.textContent.trim() === 'Chats left out' && !!{TAGED}.querySelector('.tag-exclude .chip[data-chat=\"nadia@example.org\"]'); }})()"),
        ], '', None, theme),
        # Folders by a chat's kind (anotherim-js #84): the mock's bot and
        # channel (`mock kinds`) in a Bots and a Channels tag, each alone,
        # and People and Groups without them.
        (f'tag kinds{sfx}', 1100, 720, [
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            "anotherim.store.settings.set('use_tags', '1')",
            "anotherim.backend.notify('mock', 'kinds', {})",
            *[f"anotherim.backend.request('tags', 'set', {{ name: '{n}', filter: {f} }})" for n, f in TAG_KINDS],
            "",
            ('a tab for each kind', f"{TAGTABS}.map((t) => t.querySelector('.name').textContent.trim()).join('|') === 'All|Unread|Groups|Duck pond|Work|People|Groups|Channels|Bots'"),
            ('the bot and the channel each count on their own tab', f"['Channels', 'Bots'].every((n) => {{ const t = {TAGTABS}.find((x) => x.querySelector('.name').textContent.trim() === n); return t && /1$/.test(t.textContent.trim()); }})"),
            f"{TAGTABS}[8].click()",
            "",
            ('Bots holds the mock bot alone', f"[...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid).join('|') === '100200500@telegram.another.im'"),
            f"{TAGTABS}[7].click()",
            "",
            ('Channels holds the mock channel alone', f"[...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid).join('|') === '-1009876543@telegram.another.im'"),
            f"{TAGTABS}[5].click()",
            "",
            ('People has Pavel and no bot or room', f"(() => {{ const j = [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid); return j.includes('pavel@another.im') && !j.includes('100200500@telegram.another.im') && !j.includes('tacky@conference.another.im') && !j.includes('-1009876543@telegram.another.im'); }})()"),
            f"{TAGTABS}[6].click()",
            "",
            ('Groups has tacky and not the channel', f"(() => {{ const j = [...{LIST}.querySelectorAll('.scroll > ul:not(.contacts) > li')].map((l) => l.dataset.jid); return j.includes('tacky@conference.another.im') && !j.includes('-1009876543@telegram.another.im') && !j.includes('pavel@another.im'); }})()"),
        ], '', None, theme),
    ]


# The four kinds' tags as the editor saves them (CONTRACT-kinds).
TAG_KINDS = [
    ('People', "{ kind: 'chat', bot: false }"),
    ('Groups', "{ kind: 'muc', channel: false }"),
    ('Channels', "{ kind: 'muc', channel: true }"),
    ('Bots', "{ kind: 'chat', bot: true }"),
]
SCREENS += tag_screens('night') + tag_screens('day')
SCREENS.append(('typing ends', 1100, 720, [
    OPEN_PAVEL,
    CHAT_STATE.format(jid="{ jid: 'pavel@another.im', state: 'composing' }"),
    ('the header says it', f"!!{TYPING_LINE}"),
    # Gone ends it at once; a pause only after typing.ts's LINGER_MS.
    CHAT_STATE.format(jid="{ jid: 'pavel@another.im', state: 'gone' }"),
    ('the presence line comes back', f"!{TYPING_LINE} && !!{CHAT}.querySelector('header .subject.presence')"),
]))


# Who is typing never overlaps the status (the user, 2026-10-29: "The typing
# notification is still sometime overlaps the status"): the header keeps one
# box under the name (.under), one line high whatever is in it, and the
# typing line and the line it stands for take turns in it -- the very same
# box before, during and after -- with no two runs of words in the header
# over one another; the dots beat by their offset and colour, never by a
# transform or opacity, which an engine draws on layers of their own apart
# from the line (typing-dots.ts). In a 1:1, for a stranger (the address
# leading the line), in a room with three typers; at a phone's 360px and a
# desktop's 1100px, in Night and Day.
UNDER = f"{CHAT}.querySelector('header .who .under')"
# Every run of words in the header's name column, but an address's head and
# tail (address-tag.ts lays its cut tail over the clipped head by design).
NO_OVERLAP = (f"(() => {{ const who = {CHAT}.querySelector('header .who'); const boxes = []; const w = document.createTreeWalker(who, NodeFilter.SHOW_TEXT); let n; "
              "while ((n = w.nextNode())) { if (!n.textContent.trim() || n.parentElement.closest('.addr')) continue; const r = document.createRange(); r.selectNodeContents(n); "
              "for (const b of r.getClientRects()) if (b.width && b.height) boxes.push(b); } "
              "return boxes.length >= 2 && boxes.every((a, i) => boxes.every((b, j) => j <= i || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5)); })()")
ONE_LINE_UNDER = f"(() => {{ const u = {UNDER}; return !!u && u === window.__under && {CHAT}.querySelectorAll('header .who .under').length === 1 && Math.abs(u.getBoundingClientRect().height - window.__underH) < 0.5; }})()"
DOTS_PAINTED = (f"(() => {{ const d = [...{CHAT}.querySelectorAll('header .typing-dots i')]; return d.length === 3 && d.every((i) => {{ const c = getComputedStyle(i); "
                "return c.transform === 'none' && c.opacity === '1' && c.position === 'relative' && /typing-dot/.test(c.animationName); }); })()")
def typing_overlap_screens():
    out = []
    keep = f"window.__under = {UNDER}; window.__underH = window.__under.getBoundingClientRect().height"
    for w in (360, 1100):
        for theme in ('night', 'day'):
            sfx = f'{w}' + ('' if theme == 'night' else ' day')
            pav = lambda st: CHAT_STATE.format(jid=f"{{ jid: 'pavel@another.im', state: '{st}' }}")
            out.append((f'typing overlap {sfx}', w, 720, [
                OPEN_PAVEL,
                "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
                keep,
                ('the status alone under the name', f"!!{UNDER}.querySelector(':scope > .subject.presence') && {UNDER}.children.length === 1"),
                pav('composing'),
                ('typing takes its place, in the same box, one line high', f"{ONE_LINE_UNDER} && {UNDER}.children.length === 1 && {UNDER}.firstElementChild.classList.contains('typing-line') && !{CHAT}.querySelector('header .presence')"),
                ('nothing in the header over anything else', NO_OVERLAP),
                ('the dots beat by offset and colour, not on layers of their own', DOTS_PAINTED),
                ('the box contains its paint', f"getComputedStyle({UNDER}).contain.includes('paint')"),
                pav('gone'),
                ('the status comes back in the same box, and typing is gone', f"{ONE_LINE_UNDER} && {UNDER}.children.length === 1 && !!{UNDER}.querySelector(':scope > .subject.presence') && !{CHAT}.querySelector('header .typing-line, header .typing-dots')"),
                ('nothing over anything after it either', NO_OVERLAP),
                pav('composing'),
                pav('paused'),
                pav('composing'),
                ('typing again after a pause, still one line', f"{ONE_LINE_UNDER} && {UNDER}.children.length === 1 && {UNDER}.firstElementChild.classList.contains('typing-line')"),
            ], '', None, theme))
            out.append((f'typing overlap stranger {sfx}', w, 720, [
                MEET_STRANGERS,
                "",
                f"anotherim.store.openChat('{LONG_JID}')",
                "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
                keep,
                CHAT_STATE.format(jid=f"{{ jid: '{LONG_JID}', state: 'composing' }}"),
                ('the address leads, typing after it in place of the status, one line', f"{ONE_LINE_UNDER} && !!{UNDER}.querySelector('.stranger-line .rest > .typing-line') && !{CHAT}.querySelector('header .presence')"),
                ('nothing in the header over anything else', NO_OVERLAP),
                CHAT_STATE.format(jid=f"{{ jid: '{LONG_JID}', state: 'gone' }}"),
                ('the status comes back after the address', f"{ONE_LINE_UNDER} && !!{UNDER}.querySelector('.stranger-line .rest > .presence') && !{CHAT}.querySelector('header .typing-line')"),
                ('nothing over anything after it either', NO_OVERLAP),
            ], '', None, theme))
            room = lambda n, st: CHAT_STATE.format(jid=f"{{ jid: 'tacky@conference.another.im', nick: '{n}', state: '{st}' }}")
            out.append((f'typing overlap room {sfx}', w, 720, [
                OPEN_ROOM,
                "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
                keep,
                room('mira', 'composing'), room('reed', 'composing'), room('kalev', 'composing'),
                ('three typers in place of the room line, one line', f"{ONE_LINE_UNDER} && {UNDER}.children.length === 1 && {UNDER}.textContent.trim() === '3 people are typing' && !{CHAT}.querySelector('header .room-line')"),
                ('nothing in the header over anything else', NO_OVERLAP),
                room('mira', 'gone'), room('reed', 'gone'),
                ('one left, still alone in the box', f"{ONE_LINE_UNDER} && {UNDER}.children.length === 1 && {UNDER}.textContent.trim() === 'kalev is typing'"),
                room('kalev', 'gone'),
                ('the room line comes back', f"{ONE_LINE_UNDER} && {UNDER}.children.length === 1 && !!{UNDER}.querySelector(':scope > .room-line') && !{CHAT}.querySelector('header .typing-line')"),
                ('nothing over anything after it either', NO_OVERLAP),
            ], '', None, theme))
    return out


SCREENS += typing_overlap_screens()

# A thread's root with "Use threads" on (the user, 2026-10-12: "the threads
# should be displayed like /tmp/mm.png (but to match our style)"): under
# reed's question in the room, the faces of the three who replied, stacked,
# the reply glyph and "3 replies" in the accent, a hairline, and when the last
# reply came, dim; in Night and in Day.
THREAD_ROOT = f"{ROWS}.find((r) => r.message && r.message.server_id === 'sid-tcl9')"
FOOTER = f"{THREAD_ROOT}.shadowRoot.querySelector('button.thread')"
def thread_footer_screen(theme):
    return (f'thread footer {theme}', 1100, 720, [
        "anotherim.store.settings.set('use_threads', '1')",
        "anotherim.store.settings.set('room_members', '0')",
        OPEN_ROOM,
        f"{THREAD_ROOT}.scrollIntoView({{ block: 'center' }})",
        ('the root wears the footer', f"!!{FOOTER}"),
        ('the replies are not on the timeline', f"!{ROWS}.some((r) => r.message && r.message.thread === 'sid-tcl9')"),
        ('three faces, each over the one before', f"(() => {{ const a = [...{FOOTER}.querySelectorAll('.faces aim-avatar')].map((x) => x.getBoundingClientRect()); return a.length === 3 && a.every((r, i) => r.width >= 18 && (i === 0 || r.left < a[i - 1].right)); }})()"),
        ('the reply glyph and "3 replies"', f"!!{FOOTER}.querySelector('.replies svg') && {FOOTER}.querySelector('.replies').textContent.trim() === '3 replies'"),
        ('in the accent colour', ACCENT_OF.format(el=f"{FOOTER}.querySelector('.replies')")),
        ('then when the last reply came', f"{FOOTER}.querySelector('.last').textContent.startsWith('Last reply ')"),
        ('on one line', f"{FOOTER}.getBoundingClientRect().height < 30"),
        ('in the theme picked', f"document.documentElement.dataset.theme === '{theme}'"),
    ], '', None, theme)
SCREENS += [thread_footer_screen('night'), thread_footer_screen('day')]

# The one client's sign-in screens (docs/one-client.md). The mock always has
# an account, so the welcome screen is reached the way a fresh install is:
# by removing it.
WELCOME = f"{SHELL}.querySelector('aim-welcome').shadowRoot"
CARD = f"{WELCOME}.querySelector('aim-signin-card').shadowRoot"
FORGET_ACCOUNT = "anotherim.store.api.accountRemove('ann@another.im')"
STRANGER = "kadri.kask@another.im"
MEET_STRANGER = f"anotherim.backend.notify('mock', 'stranger', {{}}); setTimeout(() => anotherim.store.openChat('{STRANGER}'), 100)"
PROFILE = sheet('aim-profile-setup')
# A picture the broker would have sent: the mock's round logo.
OPEN_PROFILE = ("const p = anotherim.store.feature('profile-setup'); p.loadProfile({ display_name: 'Mari Maasikas', "
                "given_name: 'Mari', family_name: 'Maasikas', photo: { type: 'image/png', data: "
                "'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAeklEQVR42u2ZyQ0AIAjAHMcRndg1dAUTbmwT/+0PYQwAAMjCXvO8vpLS6WI05EMiNMXdQyzlzSM85M0iPOVNAAAAAElFTkSuQmCC' } }); "
                "anotherim.store.ui.open('profile-setup', { acc: 'ann@another.im' })")
# The sign-in screen of 2026-10-12 ("rework our login screen"): the address
# and Continue (OAuth) first, the provider under it, then the QR code, the
# restore, the options and the sign-up; the organisation button only with a
# broker (a dist build names none, so the screen that wants it sets the
# setting). In the theme in force, Night and Day, wide and narrow.
CARD_BTN = f"{CARD}.querySelector"
WAYS = f"[...{CARD}.querySelectorAll('button.way')].map((b) => b.className.split(' ').at(-1)).join()"
CARD_SURFACE = ("(() => { const c = " + WELCOME + ".querySelector('.card'); const want = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim(); "
                "const d = document.createElement('div'); d.style.color = want; document.body.append(d); const rgb = getComputedStyle(d).color; d.remove(); "
                "return getComputedStyle(c).backgroundColor === rgb; })()")
BROKER = "anotherim.store.settings.set('sso_broker_url', 'https://sso.example.org')"
REG_FORM = f"{CARD}.querySelector('aim-data-form').shadowRoot"


def welcome_shots(name, width, height, theme):
    return (name, width, height, [
        FORGET_ACCOUNT,
        # The delivery sheet the mock account's first connection may have
        # opened is the shell's, not the welcome screen's.
        "anotherim.store.ui.closeAll()",
        ('the welcome screen covers the window', f"(() => {{ const w = {SHELL}.querySelector('aim-welcome'); const r = w.getBoundingClientRect(); return r.width === innerWidth && r.height === innerHeight; }})()"),
        ('the logo is drawn, on its accent tile', f"{WELCOME}.querySelector('.tile img').naturalWidth > 0"),
        ('the slogan', f"{WELCOME}.querySelector('.slogan').textContent.includes('Nobody runs this network.')"),
        ('I have an account, Create an account, Restore a backup', f"!!{WELCOME}.querySelector('.have') && !!{WELCOME}.querySelector('.create') && !!{WELCOME}.querySelector('.restore')"),
        ('the footer reads the code', f"{WELCOME}.querySelector('.source').textContent.includes('read the code')"),
        ('the buttons fit the width', f"(() => {{ const r = {WELCOME}.querySelector('.have').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }})()"),
    ], '', None, theme)


def signin_shots(name, width, height, theme):
    return (name, width, height, [
        FORGET_ACCOUNT,
        "anotherim.store.ui.closeAll()",
        f"{WELCOME}.querySelector('.have').click()",
        ('headed Sign in, with Back', f"{CARD}.querySelector('h2').textContent.trim() === 'Sign in' && !!{CARD}.querySelector('.back')"),
        ('the provider is another.im, with Change', f"{CARD}.querySelector('.provider-name').textContent === 'another.im' && !!{CARD}.querySelector('.change-provider')"),
        ('the address with the provider as its suffix', f"!!{CARD}.querySelector('#address') && {CARD}.querySelector('.suffix').textContent === '@another.im'"),
        ('the QR code is the other way in', f"{WAYS} === 'qr'"),
        ('no sign-up link: the welcome has its button', f"!{CARD}.querySelector('.register')"),
    ], '', None, theme)


SCREENS += [
    welcome_shots('welcome night', 1100, 720, 'night'),
    welcome_shots('welcome day', 1100, 720, 'day'),
    welcome_shots('welcome phone night', 380, 760, 'night'),
    welcome_shots('welcome phone day', 380, 760, 'day'),
    signin_shots('signin phone night', 380, 760, 'night'),
    signin_shots('signin phone day', 380, 760, 'day'),
    signin_shots('signin night', 1100, 720, 'night'),
    ('signin password', 380, 760, [
        FORGET_ACCOUNT,
        "anotherim.store.ui.closeAll()",
        f"{WELCOME}.querySelector('.have').click()",
        f"(() => {{ const i = {CARD}.querySelector('#address'); i.value = 'ann'; i.dispatchEvent(new Event('input')); }})()",
        # A page signs in on the server's page too (a popup), and offers the password beside it.
        ('Continue on another.im is the way in', f"{CARD}.querySelector('.oauth-go').textContent.includes('Continue on another.im') && !{CARD}.querySelector('#pw')"),
        f"{CARD}.querySelector('.use-password').click()",
        ('the password field in place of Continue', f"!!{CARD}.querySelector('#pw') && !!{CARD}.querySelector('.login') && {CARD}.querySelector('#address').value === 'ann'"),
    ], '', None, 'night'),
    ('signin provider', 380, 760, [
        FORGET_ACCOUNT,
        "anotherim.store.ui.closeAll()",
        f"{WELCOME}.querySelector('.have').click()",
        f"{CARD}.querySelector('.change-provider').click()",
        ('Provider: another.im chosen', f"{CARD}.querySelector('h2').textContent.trim() === 'Provider' && {CARD}.querySelector('.pick-default').checked"),
        # The connection by hand is under Advanced settings since the route chooser (a browser tab has no route to choose).
        ('the connection by hand waits under Advanced settings, and no route chooser in a browser tab', f"!{CARD}.querySelector('#ws') && {CARD}.querySelector('.advanced').getAttribute('aria-expanded') === 'false' && !{CARD}.querySelector('aim-route-chooser')"),
        f"{CARD}.querySelector('.advanced').click()",
        ('a browser tab asks only for a WebSocket URL', f"!!{CARD}.querySelector('#ws') && !{CARD}.querySelector('#server-host') && !{CARD}.querySelector('#server-port') && !{CARD}.querySelector('.segmented')"),
        f"(() => {{ const i = {CARD}.querySelector('#server-name'); i.value = 'jabber.example'; i.dispatchEvent(new Event('input')); }})()",
        ('typing a server picks it', f"{CARD}.querySelector('.pick-other').checked && {CARD}.querySelector('.provider-go').textContent.trim() === 'Use jabber.example'"),
    ], '', None, 'night'),
    # WebKit only: a min-height in percent on the form took the height its row
    # had grown to, so the form never shrank and Use stayed low after folding.
    ('signin provider folded', 380, 760, [
        FORGET_ACCOUNT,
        "anotherim.store.ui.closeAll()",
        f"{WELCOME}.querySelector('.have').click()",
        f"{CARD}.querySelector('.change-provider').click()",
        f"window.__useTop = {CARD}.querySelector('.provider-go').offsetTop",
        f"{CARD}.querySelector('.advanced').click()",
        ('the open fields push Use down', f"{CARD}.querySelector('.provider-go').offsetTop > window.__useTop"),
        f"{CARD}.querySelector('.advanced').click()",
        ('folded again, Use comes back up', f"{CARD}.querySelector('.provider-go').offsetTop === window.__useTop"),
    ], '', None, 'night'),
    ('signin provider day', 380, 760, [
        FORGET_ACCOUNT,
        "anotherim.store.ui.closeAll()",
        f"{WELCOME}.querySelector('.have').click()",
        f"{CARD}.querySelector('.change-provider').click()",
        ('Provider', f"{CARD}.querySelector('h2').textContent.trim() === 'Provider'"),
    ], '', None, 'day'),
    ('welcome qr', 380, 760, [
        FORGET_ACCOUNT,
        f"{WELCOME}.querySelector('.have').click()",
        f"{CARD}.querySelector('button.qr').click()",
        ('the QR screen says where the code comes from', f"{CARD}.querySelector('aim-signin-qr').shadowRoot.querySelector('.how').textContent.includes('Link a device')"),
    ]),
    ('welcome restore', 380, 760, [
        FORGET_ACCOUNT,
        f"{WELCOME}.querySelector('.restore').click()",
        ('the restore screen: a file and a passphrase', f"(() => {{ const r = {CARD}.querySelector('aim-signin-restore').shadowRoot; return !!r.querySelector('#backup-file') && !!r.querySelector('#backup-passphrase'); }})()"),
        f"{CARD}.querySelector('.back').click()",
        ('Back is the welcome again', f"!!{WELCOME}.querySelector('.have')"),
    ]),
    ('welcome organisation', 380, 760, [
        BROKER,
        FORGET_ACCOUNT,
        f"{WELCOME}.querySelector('.have').click()",
        ('a broker configured: the organisation button', f"{WAYS} === 'qr,sso'"),
    ]),
    # Encryption on by default (the user, 2026-10-25): the mock's stand-in
    # keyring (`?keyring=linux`, boot.ts) encrypts the store at start, and
    # the welcome has no "Protect your data" step and no recovery key.
    ('welcome first start', 380, 760, [
        FORGET_ACCOUNT,
        "anotherim.store.ui.closeAll()",
        ('the store was encrypted at start, with no question', "anotherim.store.state.storageStatus === 'unlocked'"),
        ('the welcome comes first: no encryption step, no recovery key', f"!!{WELCOME}.querySelector('.have') && !{WELCOME}.querySelector('aim-encryption-offer') && !/recovery key/i.test({WELCOME}.textContent)"),
    ], '&keyring=linux'),
    ('registration', 380, 760, [
        FORGET_ACCOUNT,
        f"{WELCOME}.querySelector('.create').click()",
        "",
        ('Create an account asks the provider at once', f"{CARD}.querySelector('h2').textContent.trim() === 'Create an account' && !!{CARD}.querySelector('.provider-row')"),
        ('the server\'s form, no hidden field drawn', f"{REG_FORM}.querySelector('#f-FORM_TYPE') === null && !!{REG_FORM}.querySelector('#f-username')"),
        ('the proof of work answers: no picture, the note says so', f"{REG_FORM}.querySelector('img.media') === null && !!{CARD}.querySelector('.pow-note')"),
        ('a visible Create account button, waiting for the answers', f"(() => {{ const b = {CARD}.querySelector('.register-go'); return b.textContent.trim() === 'Create account' && b.disabled; }})()"),
        ("Repeat password is a required field of the server's form, right after the password, not the card's own", f"(() => {{ const r = {REG_FORM}.querySelector('#f-password-repeat'); return !!r && r.required && r.type === 'password' && !!r.closest('.field').previousElementSibling.querySelector('#f-password') && {CARD}.querySelector('#repeat') === null; }})()"),
    ]),
    ('registration day', 380, 760, [
        FORGET_ACCOUNT,
        f"{WELCOME}.querySelector('.create').click()",
        "",
        ('the form', f"!!{REG_FORM}.querySelector('#f-username')"),
    ], '', None, 'day'),
    ('stranger', 1100, 720, [
        MEET_STRANGER,
        "",
        ('a stranger\'s chat keeps its composer on a plain deployment', f"{CHAT}.querySelector('aim-composer') !== null && {CHAT}.querySelector('aim-presence-gate') === null"),
        "anotherim.store.ui.open('preferences', { section: 'privacy' })",
        f"{PREFS}.querySelector('.privacy').scrollIntoView()",
        ('Preferences has the contacts-first switch, off', f"{PREFS}.querySelector('.contacts-first').getAttribute('aria-checked') === 'false'"),
    ]),
    # "Preserve complete history" (the user, 2026-10-25: preserve_history is
    # the master switch, on by default): on in Privacy's History card, and
    # turning it off says all it erases and waits for a typed phrase (the
    # user, 2026-10-26: "like to type "Yes, I understand"").
    ('history switch', 1100, 720, HISTORY_ASK + [
        ('Delete waits for the phrase', f"{HISTORY_DLG}.querySelector('button[type=submit]').disabled"),
        HISTORY_TYPE('yes, i understand'),
        ('the phrase in another case leaves it disabled', f"{HISTORY_DLG}.querySelector('button[type=submit]').disabled"),
        ('and the setting is still on while it asks', "anotherim.store.settings.get('preserve_history', '1') !== '0'"),
    ]),
    ('history switch day', 1100, 720, HISTORY_ASK + [
        HISTORY_TYPE('Yes, I understand'),
        ('the phrase as shown enables Delete', f"!{HISTORY_DLG}.querySelector('button[type=submit]').disabled"),
    ], '', None, 'day'),
    ('history switch phone', 380, 720, HISTORY_ASK + [
        ('the dialog fits the width', f"(() => {{ const r = {HISTORY_DLG}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }})()"),
        ('and its buttons are on screen, or scroll into it', f"(() => {{ const d = {HISTORY_DLG}; const b = d.querySelector('.buttons').getBoundingClientRect(); return d.getBoundingClientRect().bottom <= innerHeight && (b.bottom <= innerHeight || d.scrollHeight > d.clientHeight); }})()"),
    ]),
    ('history switch phone day', 380, 720, HISTORY_ASK + [
        HISTORY_TYPE('Yes, I understand'),
        ('the phrase enables Delete', f"!{HISTORY_DLG}.querySelector('button[type=submit]').disabled"),
    ], '', None, 'day'),
    ('history switch cancel', 1100, 720, HISTORY_ASK + [
        HISTORY_TYPE('Yes, I understand'),
        f"{HISTORY_DLG}.querySelector('.cancel').click()",
        ('Cancel closes it', f"!{OVERLAYS}.querySelector('.dialog')"),
        ('and leaves the switch on', f"anotherim.store.settings.get('preserve_history', '1') !== '0' && {PREFS}.querySelector('.history .preserve-history').getAttribute('aria-checked') === 'true'"),
    ]),
    ('history switch off', 1100, 720, HISTORY_ASK + [
        HISTORY_TYPE('Yes, I understand'),
        f"[...{HISTORY_DLG}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Delete').click()",
        ('a yes turns it off', "anotherim.store.settings.get('preserve_history') === '0'"),
        ('and the switch reads off', f"{PREFS}.querySelector('.history .preserve-history').getAttribute('aria-checked') === 'false'"),
    ]),
    ('profile sheet', 1100, 720, [
        OPEN_PROFILE,
        ('the sheet is up, headed "This is you"', f"{PROFILE}.querySelector('aim-sheet').getAttribute('heading') === 'This is you'"),
        ('the picture is round and 112px', f"(() => {{ const b = {PROFILE}.querySelector('.photo'); const r = b.getBoundingClientRect(); return r.width === 112 && getComputedStyle(b).borderRadius === '50%'; }})()"),
        ('the broker\'s photo decoded', f"{PROFILE}.querySelector('.photo img').naturalWidth > 0"),
        ('and is said to be the document photo', f"!!{PROFILE}.querySelector('.broker')"),
        ('the name is filled', f"{PROFILE}.querySelector('.name').value === 'Mari Maasikas'"),
        ('unlisted to begin with', f"{PROFILE}.querySelector('.listed').checked === false"),
    ]),
    ('profile phone', 380, 720, [
        OPEN_PROFILE,
        ('the sheet takes the window', f"{PROFILE}.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width === innerWidth"),
        ('and the name field fits it', f"{PROFILE}.querySelector('.name').getBoundingClientRect().right <= innerWidth"),
    ]),
]

# A call ringing at us, minimized: Answer and Decline on the strip.
SCREENS.append(('call strip ringing', 1100, 720, [
    RING,
    ('the ringtone loops while it rings (state/call-sounds.ts)', "anotherim.store.feature('call-sounds', () => null)?.playing === 'ring'"),
    ('both call tones are served as WAV', "['ring.wav', 'ringback.wav'].every((f) => { const x = new XMLHttpRequest(); x.open('GET', 'sounds/' + f, false); x.send(); return x.status === 200 && x.responseText.startsWith('RIFF'); })"),
    MINIMIZE,
    ('the strip offers Answer and Decline', f"[...{STRIP}.querySelectorAll('.quick button')].map((b) => b.dataset.action).join() === 'accept,reject' && {STRIP}.querySelector('.state').textContent === 'Incoming call'"),
    ('the state is a live region', f"{STRIP}.querySelector('.state').getAttribute('role') === 'status'"),
    f"{STRIP}.querySelector('[data-action=reject]').click()",
    ('declined from the strip: red, "Call ended"', f"{STRIP}.classList.contains('strip--over') && {STRIP}.querySelector('.state').textContent === 'Call ended'"),
    ('and the ringtone stopped', "anotherim.store.feature('call-sounds', () => null)?.playing === ''"),
]))

# The interface scale (state/scale.ts: `zoom` on <html>), each step at a
# desktop and a phone width, set the way the Appearance row keeps it: in
# localStorage before the page's scripts run. The user, 2026-10-01: "when
# selecting 125% interface ui, the input bar is not visible" -- the shell was
# 100dvh tall, which Chromium zooms with the page. Everything is measured in
# window pixels (rects, innerHeight), which is what the zoom draws to.
# The default is 100% here (the user, the same day: "125% only in android!
# desktop = 100%"; the Android app's 125 is in test/scale.test.ts), so the
# first pair of screens stores nothing and expects no zoom: what a fresh
# desktop page shows.
COMPOSER = f"{CHAT}.querySelector('aim-composer')"
CORNER_MENU = (f"{LIST}.querySelectorAll('li button')[0].dispatchEvent(new MouseEvent('contextmenu', "
               "{bubbles: true, composed: true, clientX: innerWidth - 20, clientY: innerHeight - 10}))")


def inside(parent, sel):
    """JS: every box `sel` finds under the element `parent` (a JS expression)
    sits inside it, a pixel of antialiasing allowed -- how a row that no
    longer fits its text, or a bar whose tools were pushed out, shows up."""
    return (f"(() => {{ const p = {parent}; const pr = p.getBoundingClientRect(); if (!(pr.height > 0)) return false; "
            f"const kids = [...p.querySelectorAll('{sel}')]; return kids.length > 0 && kids.every((el) => {{ const r = el.getBoundingClientRect(); "
            "return r.left >= pr.left - 1 && r.right <= pr.right + 1 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1; }); })()")


ROWS_FIT = f"[...{LIST}.querySelectorAll('li')].every((li) => {inside('li', '.name, .when, .preview')})"
LIST_HEADER_FIT = inside(f"{LIST}.querySelector('header .title')", '.me, .tool')
# The bar's height is its 40px avatar, 6px of padding above and below and
# the hairline: 53 of its own pixels (offsetHeight is in those, whatever the
# zoom). The name over the presence line must stay under the avatar, or the
# text, not the picture, sets the bar's height.
TOP_BAR_FIT = (f"(() => {{ const h = {CHAT}.querySelector('header'); const r = h.getBoundingClientRect(); "
               f"return h.offsetHeight <= 53 && h.querySelector('.who').offsetHeight <= 40 && r.top >= 0 && r.right <= innerWidth + 0.5 && {inside('h', '.who, .tools')}; }})()")
# The chat's own boxes at that scale (the UI audit of 2026-10-27, C1, C2,
# C4, C5): the name in the header drawn, not squeezed to nothing by the
# tools (narrow, Search leaves the bar for the details menu and then the
# picture goes); a voice note and a logged call inside their bubbles; and
# the composer's field wide enough for its placeholder's first words.
HEADER_NAME_SHOWN = (f"(() => {{ const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; const h = {CHAT}.querySelector('header'); const n = h.querySelector('.who .name').getBoundingClientRect(); const w = h.querySelector('.who').getBoundingClientRect(); "
                     "return n.width / z >= 40 && w.width / z >= 60 && w.right <= h.querySelector('.tools').getBoundingClientRect().left + 0.5; })()")
# Search leaves the bar only for a phone at 125 % or more; it is in the
# details menu then (chat-actions.ts, "Search this chat").
SEARCH_REACHABLE = (f"(() => {{ const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1; const s = {CHAT}.querySelector('header .tool.search'); "
                    "return (!!s && s.getBoundingClientRect().width > 0) || (z >= 1.25 && innerWidth < 600); })()")
BUBBLED = ("(() => {{ const rows = [...{CHAT}.querySelectorAll('{tag}')].filter((r) => r.shadowRoot.querySelector('{sel}')); if (!rows.length) return false; "
           "return rows.every((r) => {{ const b = r.shadowRoot.querySelector('.bubble').getBoundingClientRect(); return [...r.shadowRoot.querySelectorAll('{sel}')].every((e) => {{ const x = e.getBoundingClientRect(); "
           "return x.width > 0 && x.left >= b.left - 0.5 && x.right <= b.right + 0.5 && x.right <= innerWidth; }}); }}); }})()")
VOICE_NOTE = f"{ROWS}.map((r) => r.shadowRoot.querySelector('aim-voice-note')).find(Boolean)"
VOICE_BUBBLED = BUBBLED.format(CHAT=CHAT, tag='aim-message-row', sel='aim-voice-note, .sound .expand')
CALL_BUBBLED = BUBBLED.format(CHAT=CHAT, tag='aim-call-log-row', sel='.back, .text')
# A video note at that scale (issue #135, 150 % on a phone: "the video message
# bubble goes past the right edge of the message area"): one theirs, one ours,
# each circle inside its bubble, and each bubble on the line the text
# bubbles of its side keep -- ours no further right than our words, theirs no
# further left than theirs, and all of it in the window.
VIDEO_NOTES = ("(() => { const say = (out) => anotherim.backend.notify('mock', 'message', { jid: 'pavel@another.im', message: { is_outgoing: out, server_status: '', encryption: 'omemo', "
               "from_jid: out ? '' : 'pavel@another.im', content: { type: 'media', caption: '', attachments: [{ type: 'video', kind: 'video_note', url: 'https://upload.another.im/note/' + (out ? 'ours' : 'theirs') + '.mp4', "
               "name: 'video-note.mp4', mime: 'video/mp4', size: 400000, duration: 9000, path: '', thumb: '', thumb_width: 0, thumb_height: 0 }] } } }); say(false); say(true); })()")
VIDEO_NOTE_ROWS = f"{ROWS}.filter((r) => r.shadowRoot.querySelector('aim-video-note'))"
VIDEO_NOTE_FITS = (f"(() => {{ const notes = {VIDEO_NOTE_ROWS}; if (notes.length < 2) return false; "
                   f"const texts = {ROWS}.filter((r) => !r.shadowRoot.querySelector('aim-video-note, .player, .shot, aim-voice-note') && r.shadowRoot.querySelector('.bubble .body')); "
                   "const edge = (own) => texts.filter((r) => !!r.shadowRoot.querySelector('.row--own') === own).map((r) => r.shadowRoot.querySelector('.bubble').getBoundingClientRect()); "
                   "const ours = edge(true), theirs = edge(false); if (!ours.length || !theirs.length) return false; "
                   "const right = Math.max(...ours.map((b) => b.right)), left = Math.min(...theirs.map((b) => b.left)); "
                   "return notes.every((r) => { const own = !!r.shadowRoot.querySelector('.row--own'); const b = r.shadowRoot.querySelector('.bubble').getBoundingClientRect(); "
                   "const v = r.shadowRoot.querySelector('aim-video-note').getBoundingClientRect(); "
                   "return v.width > 40 && Math.abs(v.width - v.height) < 1 && v.left >= b.left - 0.5 && v.right <= b.right + 0.5 && b.left >= 0 && b.right <= innerWidth "
                   "&& (own ? b.right <= right + 0.5 : b.left >= left - 0.5); }); })()")
FIELD_ROOM = (f"(() => {{ const f = {COMPOSER}.shadowRoot.querySelector('textarea'); const c = {COMPOSER}.getBoundingClientRect(); "
              "return f.clientWidth >= 110 && f.getBoundingClientRect().width >= c.width * 0.45; })()")
# 75 was the smallest step until 0.9.0-beta5; one still stored reads as 85.
for _stored, _scale in ((None, 100), (75, 85), (85, 85), (100, 100), (125, 125), (150, 150)):
    for _layout, _w in (('wide', 1100), ('phone', 360)):
        SCREENS.append((f"scale {_stored or 'default'} {_layout}", _w, 720, [
            *([('nothing is stored: a fresh page', "localStorage.getItem('anotherim.scale') === null")] if _stored is None else []),
            *([('a stored 75 is written back as 85', "localStorage.getItem('anotherim.scale') === '85'")] if _stored == 75 else []),
            ('the scale is in force', f"Math.abs(parseFloat(getComputedStyle(document.documentElement).zoom || '1') - {_scale / 100}) < 0.001"),
            ('the shell is the window, no taller and no wider', f"(() => {{ const r = document.querySelector('aim-app-shell').getBoundingClientRect(); return Math.abs(r.top) < 1 && Math.abs(r.left) < 1 && Math.abs(r.bottom - innerHeight) < 1 && Math.abs(r.right - innerWidth) < 1; }})()"),
            # The list is on screen before a chat opens, at both widths.
            ('every chat list row keeps its name, stamp and preview inside it', ROWS_FIT),
            ("and the list's header its name and tools", LIST_HEADER_FIT),
            # The menu is only reachable from the list, which a phone hides
            # once a chat is open: so the menu first, then the chat.
            *([] if _layout == 'phone' else [
                CORNER_MENU,
                ('a menu opened in the corner stays inside the window', f"(() => {{ const r = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }})()"),
                "anotherim.store.ui.closeMenu()",
            ]),
            OPEN_PAVEL,
            ('the top bar keeps its height, the name and the tools inside it and in the window', TOP_BAR_FIT),
            ('the name and the line under it are drawn, clear of the tools', HEADER_NAME_SHOWN),
            ('Search is in the bar, or the bar is narrow and it is in the details menu', SEARCH_REACHABLE),
            f"{VOICE_NOTE}.scrollIntoView({{ block: 'center' }})",
            ('the voice note, its button and its time inside its bubble', VOICE_BUBBLED + f" && [...{VOICE_NOTE}.shadowRoot.querySelectorAll('.play, .track, .time')].every((e) => {{ const r = e.getBoundingClientRect(); const v = {VOICE_NOTE}.getBoundingClientRect(); return r.width > 0 && r.left >= v.left - 0.5 && r.right <= v.right + 0.5; }})"),
            f"{CHAT}.querySelector('aim-call-log-row').scrollIntoView({{ block: 'center' }})",
            ("a logged call's words and button inside its bubble", CALL_BUBBLED),
            VIDEO_NOTES,
            f"{VIDEO_NOTE_ROWS}.at(-1)?.scrollIntoView({{ block: 'center' }})",
            ('a video note, theirs and ours, inside its bubble and on the line of the text bubbles', VIDEO_NOTE_FITS),
            ("the composer's field has room for its words", FIELD_ROOM),
            ('the composer is in the window, along its bottom', f"(() => {{ const r = {COMPOSER}.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.bottom > innerHeight - 4; }})()"),
            ('and its field is drawn inside it', f"(() => {{ const f = {COMPOSER}.shadowRoot.querySelector('textarea'); const r = f.getBoundingClientRect(); return r.height > 0 && r.bottom <= innerHeight && r.right <= innerWidth; }})()"),
            ('the page itself does not scroll', "document.scrollingElement.scrollTop === 0 && document.scrollingElement.scrollHeight <= innerHeight + 1"),
        ], '', _stored))

# A connected call minimized to the strip (call-dock.ts), at a desktop and
# a phone width and at 100 and 125%: the sheet is put aside by its header
# button, the strip sits along the top of the window above the panes, the
# clock runs on it, and the composer of a chat opened under it is still
# whole along the bottom. Then the sheet is brought back from the strip.
for _scale in (100, 125):
    for _layout, _w in (('wide', 1100), ('phone', 380)):
        SCREENS.append((f'call strip {_scale} {_layout}', _w, 720, [
            RING,
            ANSWER,
            CONNECT,
            ('the call is connected, in its sheet', f"anotherim.store.state.calls[{SID}].state === 'active' && !!{CALLSHEET}"),
            MINIMIZE,
            ('the sheet is gone and the call lives on', f"!{CALLSHEET} && anotherim.store.state.calls[{SID}].state === 'active'"),
            ('a strip along the top of the window, inside it', f"(() => {{ const r = {STRIP}.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.top < 8 && r.left >= 0 && r.right <= innerWidth + 0.5 && r.width > innerWidth - 8; }})()"),
            ('the peer, the state and the clock on it, the clock running', f"(() => {{ const s = {STRIP}; return s.querySelector('.name').textContent === 'Pavel' && s.querySelector('.state').textContent === 'Connected' && /^\\d+:\\d\\d$/.test(s.querySelector('.time').textContent) && s.querySelector('.time').textContent !== '0:00'; }})()"),
            ('tinted green, with Mute and Hang up, a finger\'s 44 px on a phone or a touch screen', f"(() => {{ const s = {STRIP}; return !s.classList.contains('strip--over') && [...s.querySelectorAll('.quick button')].map((b) => b.dataset.action).join() === 'mute,hangup' && [...s.querySelectorAll('.quick button')].every((b) => Math.abs(b.getBoundingClientRect().width - (matchMedia('(pointer: coarse), (max-width: 600px)').matches ? 44 : 32) * (parseFloat(getComputedStyle(document.documentElement).zoom) || 1)) < 1); }})()"),
            ('nothing on the strip spills out of it', f"(() => {{ const s = {STRIP}; const r = s.getBoundingClientRect(); return [...s.querySelectorAll('button, aim-avatar')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }}); }})()"),
            OPEN_PAVEL,
            ('the strip stays over the open chat, and the chat starts under it', f"(() => {{ const s = {STRIP}.getBoundingClientRect(); const c = {SHELL}.querySelector('aim-chat-view').getBoundingClientRect(); return s.height > 0 && c.top >= s.bottom - 0.5; }})()"),
            ('the composer is whole along the bottom of the window', f"(() => {{ const r = {COMPOSER}.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 0.5 && r.bottom > innerHeight - 4; }})()"),
            f"{STRIP}.querySelector('.restore').click()",
            ('a tap on the strip brings the sheet back, and the strip goes', f"!!{CALLSHEET} && {DOCKROOT}.querySelectorAll('.strip').length === 0"),
            ('the sheet shows the connected call with its clock', f"/^\\d+:\\d\\d$/.test({CALLVIEW}.querySelector('.timer').textContent)"),
            MINIMIZE,
            ('and is put aside again, the strip back with the call still up', f"!{CALLSHEET} && !!{STRIP} && anotherim.store.state.calls[{SID}].state === 'active'"),
        ], '', _scale))

# The call screen (call-view.ts; the user, 2026-10-12: "we should rework the
# call UI -- something like [Signal's desktop call window] (if no video, then
# we can display user avatar just like telegram) - but we should have also
# settings ui that allow us to switch camera/mic and also button to show
# debug info. also call timer should be more visible - as well as you should
# add emojis and some fancy info"): a connected call without video (the
# avatar over its own wash), with a fake video (a canvas for each camera,
# put on the call as no peer connection could here), the settings panel and
# the debug overlay -- in Night and Day, at a desktop and a phone width.
STAGE = f"{CALLVIEW}.querySelector('.stage')"
CALLCARD = f"{CALLSHEET}.shadowRoot.querySelector('.card')"
# Two canvases standing in for the cameras: someone against a window for
# the peer, a darker room for the self-view; drawn on a timer so the stream
# has frames.
FAKE_VIDEO = (
    "(() => { const cam = (sky, wall, shirt) => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const g = c.getContext('2d'); "
    "const draw = (t) => { const bg = g.createLinearGradient(0, 0, 0, 480); bg.addColorStop(0, sky); bg.addColorStop(1, wall); g.fillStyle = bg; g.fillRect(0, 0, 640, 480); "
    "g.fillStyle = shirt; g.beginPath(); g.ellipse(320, 500, 200, 170, 0, 0, Math.PI * 2); g.fill(); "
    "const y = Math.sin(t / 400) * 3; g.fillStyle = '#3b2a20'; g.beginPath(); g.ellipse(320, 200 + y, 90, 100, 0, 0, Math.PI * 2); g.fill(); "
    "g.fillStyle = '#e0ac8a'; g.beginPath(); g.ellipse(320, 240 + y, 76, 92, 0, 0, Math.PI * 2); g.fill(); }; "
    "draw(0); setInterval(() => draw(performance.now()), 100); return c.captureStream(10); }; "
    f"anotherim.store.callEngine.showStreams({SID}, cam('#cfe0ee', '#efe6d8', '#c9a227'), cam('#3d4654', '#252a33', '#2f6f8f')); }})()"
)
TIMER = f"{CALLVIEW}.querySelector('.timer')"
CALL_CONNECTED = [
    RING,
    ANSWER,
    CONNECT,
    ('the call is connected, in its sheet', f"anotherim.store.state.calls[{SID}].state === 'active' && !!{CALLSHEET}"),
    ('no call tone once it is connected', "anotherim.store.feature('call-sounds', () => null)?.playing === ''"),
]
CALL_CHECKS = [
    ('the stage fills the card', f"(() => {{ const a = {STAGE}.getBoundingClientRect(); const c = {CALLCARD}.getBoundingClientRect(); return a.width > 0 && Math.abs(a.width - c.width) < 3 && a.height > 300; }})()"),
    # r14: the clock is the status line's ("Incoming call", "Calling…", the clock, "Call ended"), not a larger line of its own.
    ('the clock is on the status line under the name, at its size, in tabular figures', f"/^\\d+:\\d\\d$/.test({TIMER}.textContent) && !!{TIMER}.closest('.statusline') && parseFloat(getComputedStyle({TIMER}).fontSize) < parseFloat(getComputedStyle({TIMER}.closest('.band').querySelector('.peer')).fontSize) && getComputedStyle({TIMER}).fontVariantNumeric.includes('tabular-nums')"),
    ('the band has the seven-emoji security code', f"[...{CALLVIEW}.querySelector('.keys').textContent.trim()].length === 7"),
    ('the round buttons are 56px, inside the stage', f"[...{CALLVIEW}.querySelectorAll('.controls .disc')].every((d) => d.getBoundingClientRect().width === 56) && {inside(STAGE, '.controls .cbtn')}"),
    ('the band keeps the name inside the stage', inside(STAGE, '.band .peer')),
]


# A call that gains video mid-call and the peer's screen (#80, #81; libtacky
# 1.2.0-beta4's renegotiation, state/call-video.ts): the mock says what the
# backend would -- the round's <Renegotiated>, then <ScreenShare> -- and the
# canvases stand in for the pictures, since no peer connection connects here.
CALL_GAINS_VIDEO = [
    *CALL_CONNECTED,
    ('an audio call that is up has the Camera, off, where the page holds the media', f"anotherim.store.state.mediaEngine !== 'remote' || {CALLVIEW}.querySelector('[data-action=camera]')?.getAttribute('aria-pressed') === 'false'"),
    f"anotherim.backend.notify('mock', 'callEvent', {{ name: 'Renegotiated', sid: {SID}, video_local: 1, video_remote: 1 }})",
    FAKE_VIDEO,
    ('the video that came in mid-call fills the stage as a video call\'s does', f"{STAGE}.classList.contains('stage--video') && (() => {{ const v = {CALLVIEW}.querySelector('video.remote'); const r = v.getBoundingClientRect(); const a = {STAGE}.getBoundingClientRect(); return !v.hidden && Math.abs(r.width - a.width) < 1 && Math.abs(r.height - a.height) < 1; }})()"),
    ('the Camera leads the row', f"{CALLVIEW}.querySelector('.cbtn').dataset.action === 'camera'"),
    f"anotherim.backend.notify('mock', 'callEvent', {{ name: 'ScreenShare', sid: {SID}, jid: 'pavel@another.im', enabled: 1 }})",
    ('the peer\'s screen: whole, on a plain ground, "Sharing their screen" under the name', f"{STAGE}.classList.contains('peer-screen') && getComputedStyle({CALLVIEW}.querySelector('video.remote')).objectFit === 'contain' && {CALLVIEW}.querySelector('canvas.blur').hidden && {CALLVIEW}.querySelector('.band .sharing').textContent.trim() === 'Sharing their screen' && {inside(STAGE, '.band .sharing')}"),
    f"{CALLVIEW}.querySelector('.sinks').dispatchEvent(new MouseEvent('dblclick', {{ bubbles: true, composed: true }}))",
    ('a double tap leaves a screen whole', f"getComputedStyle({CALLVIEW}.querySelector('video.remote')).objectFit === 'contain'"),
    f"anotherim.backend.notify('mock', 'callEvent', {{ name: 'ScreenShare', sid: {SID}, jid: 'pavel@another.im', enabled: 0 }})",
    ('back to the camera, the words go', f"!{STAGE}.classList.contains('peer-screen') && !{CALLVIEW}.querySelector('.sharing')"),
]


def call_screens(theme):
    out = []
    for layout, w in (('desktop', 1100), ('phone', 380)):
        sfx = f'{layout} {theme}'
        out.append((f'call screen {sfx}', w, 720, [
            *CALL_CONNECTED,
            ('in the theme picked', f"document.documentElement.dataset.theme === '{theme}'"),
            ('no video: the avatar large in the middle, over its blurred wash', f"!{STAGE}.classList.contains('stage--video') && {CALLVIEW}.querySelector('.center aim-avatar').getBoundingClientRect().width === 136 && !!{CALLVIEW}.querySelector('.backdrop aim-avatar')"),
            *CALL_CHECKS,
            ('the debug button is in the corner the minimize ring is not', f"(() => {{ const d = {CALLVIEW}.querySelector('.corner').getBoundingClientRect(); const x = {CALLSHEET}.shadowRoot.querySelector('header button.x').getBoundingClientRect(); return d.width === 40 && d.left < x.left && Math.abs(d.top - x.top) < 2; }})()"),
        ], '', 100, theme))
        out.append((f'call video {sfx}', w, 720, [
            *CALL_CONNECTED,
            FAKE_VIDEO,
            ('the peer\'s video fills the stage', f"{STAGE}.classList.contains('stage--video') && (() => {{ const v = {CALLVIEW}.querySelector('video.remote'); const r = v.getBoundingClientRect(); const a = {STAGE}.getBoundingClientRect(); return !v.hidden && Math.abs(r.width - a.width) < 1 && Math.abs(r.height - a.height) < 1; }})()"),
            ('no avatar over it', f"!{CALLVIEW}.querySelector('.center')"),
            ('our tile is in the bottom right corner, over the stage', f"(() => {{ const v = {CALLVIEW}.querySelector('video.self'); const r = v.getBoundingClientRect(); const a = {STAGE}.getBoundingClientRect(); return !v.hidden && r.width > 80 && r.right <= a.right && r.left > a.left + a.width / 2 && r.bottom < a.bottom - 80; }})()"),
            ('the camera button leads the row, a switch that is on; Share screen beside it where the page can capture one', f"[...{CALLVIEW}.querySelectorAll('.cbtn')].map((b) => b.dataset.action).join() === (anotherim.store.screenShare ? 'camera,screen,mute,hangup' : 'camera,mute,hangup') && {CALLVIEW}.querySelector('[data-action=camera]').getAttribute('aria-pressed') === 'true'"),
            *CALL_CHECKS,
        ], '', 100, theme))
        out.append((f'call gains video {sfx}', w, 720, CALL_GAINS_VIDEO, '', 100, theme))
        out.append((f'call native video {sfx}', w, 720, [
            *CALL_CONNECTED,
            f"anotherim.backend.notify('mock', 'nativeVideo', {{ sid: {SID} }})",
            ('the native engine\'s frames fill the stage, drawn on its canvas', f"{STAGE}.classList.contains('stage--video') && (() => {{ const v = {CALLVIEW}.querySelector('canvas.remote'); const r = v.getBoundingClientRect(); const a = {STAGE}.getBoundingClientRect(); return !v.hidden && Number(v.dataset.frames) > 3 && v.width === 320 && Math.abs(r.width - a.width) < 1 && Math.abs(r.height - a.height) < 1; }})()"),
            ('our camera\'s frames in the corner tile', f"(() => {{ const v = {CALLVIEW}.querySelector('canvas.self'); const r = v.getBoundingClientRect(); const a = {STAGE}.getBoundingClientRect(); return !v.hidden && Number(v.dataset.frames) > 3 && r.width > 80 && r.right <= a.right && r.left > a.left + a.width / 2; }})()"),
            ('the videos stay hidden', f"{CALLVIEW}.querySelector('video.remote').hidden && {CALLVIEW}.querySelector('video.self').hidden"),
            *CALL_CHECKS,
        ], '', 100, theme))
        out.append((f'call settings {sfx}', w, 720, [
            *CALL_CONNECTED,
            f"{CALLVIEW}.querySelector('[data-action=settings]').click()",
            ('the gear opens the settings over the stage, in the theme\'s surface', f"!!{CALLVIEW}.querySelector('.panel--settings') && getComputedStyle({CALLVIEW}.querySelector('.panel--settings')).backgroundColor === getComputedStyle({CALLSHEET}.shadowRoot.querySelector('.card')).backgroundColor"),
            ('with the microphone and the speaker', f"{CALLVIEW}.querySelectorAll('.panel--settings aim-audio-level-row').length >= 2"),
            ('the panel and every picker are inside the stage', f"{inside(STAGE, '.panel--settings')} && [...{CALLVIEW}.querySelectorAll('aim-audio-level-row')].every((r) => {{ const s = r.shadowRoot.querySelector('select'); return !s || s.getBoundingClientRect().right <= {STAGE}.getBoundingClientRect().right; }})"),
            ('the gear shows it is open', f"{CALLVIEW}.querySelector('[data-action=settings]').getAttribute('aria-pressed') === 'true'"),
        ], '', 100, theme))
        out.append((f'call debug {sfx}', w, 720, [
            *CALL_CONNECTED,
            f"{CALLVIEW}.querySelector('[data-action=settings]').click()",
            f"{CALLVIEW}.querySelector('.panel--settings [data-action=stats]').click()",
            ('the debug overlay lists what the engine says', f"{CALLVIEW}.querySelectorAll('.panel--stats dt').length >= 6 && [...{CALLVIEW}.querySelectorAll('.panel--stats dt')].some((d) => d.textContent === 'Our DTLS fingerprint')"),
            ('says what it cannot', f"{CALLVIEW}.querySelector('.panel--stats .note').textContent.length > 20"),
            ('and has Copy', f"!!{CALLVIEW}.querySelector('.panel--stats [data-action=copy-stats]')"),
            ('the panel is inside the stage', inside(STAGE, '.panel--stats')),
        ], '', 100, theme))
        out += call_079_screens(layout, w, theme)
    return out


# The 0.7.9 call screen (the user, 2026-10-27: "UI video call should be
# fixed"; scope in scratchpad call-ui-audit-079.md): every button labelled,
# one switch language, the peer's picture whole over a blurred copy, our
# tile at the camera's shape and out of the row's way, Flip on it, the
# peer's own mute, camera and hold, the path coming back with the clock
# kept, the length on the ended screen and a failure in words.
CALL_EVENT = "anotherim.backend.notify('mock', 'callEvent', {{ name: '{name}', sid: " + SID + "{extra} }})"
# The peer's camera held upright (360x640), ours landscape: the shapes the
# old `cover` cut worst.
FAKE_PORTRAIT = FAKE_VIDEO.replace("c.width = 640; c.height = 480;", "c.width = w; c.height = h;").replace(
    "const cam = (sky, wall, shirt) =>", "const cam = (sky, wall, shirt, w = 640, h = 480) =>").replace(
    "cam('#cfe0ee', '#efe6d8', '#c9a227')", "cam('#cfe0ee', '#efe6d8', '#c9a227', 360, 640)")
BOXES_APART = (f"(() => {{ const r = [...{CALLVIEW}.querySelectorAll('.controls .cbtn')].map((b) => b.getBoundingClientRect()); "
               "return r.every((a, i) => r.every((b, j) => i === j || a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5)); })()")
LABELS_FIT = (f"[...{CALLVIEW}.querySelectorAll('.controls .cbtn')].every((b) => {{ const l = b.querySelector('.label'); const r = l.getBoundingClientRect(); const c = b.getBoundingClientRect(); "
              "return r.width > 0 && r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && l.scrollWidth <= l.clientWidth + 1; })")
SELF_CLEAR = (f"(() => {{ const t = {CALLVIEW}.querySelector('video.self').getBoundingClientRect(); const row = [...{CALLVIEW}.querySelectorAll('.controls .cbtn')].map((b) => b.getBoundingClientRect()); "
              "return t.height > 0 && row.every((b) => t.bottom <= b.top || t.right <= b.left || t.left >= b.right); })()")


def call_079_screens(layout, w, theme):
    sfx = f'{layout} {theme}'
    # The audit's narrowest phone.
    w = 360 if layout == 'phone' else w
    return [
        (f'call labels video {sfx}', w, 720, [
            *CALL_CONNECTED,
            FAKE_PORTRAIT,
            ('every button in the row labelled, none over another, each label inside its button', f"[...{CALLVIEW}.querySelectorAll('.controls .cbtn .label')].length === 3 && {BOXES_APART} && {LABELS_FIT}"),
            ('the row is inside the stage', inside(STAGE, '.controls .cbtn')),
            ('the peer\'s upright picture shown whole: contain, its frames 9:16', f"(() => {{ const v = {CALLVIEW}.querySelector('video.remote'); return getComputedStyle(v).objectFit === 'contain' && Math.abs(v.videoWidth / v.videoHeight - 0.5625) < 0.01; }})()"),
            ('with its blurred copy drawn behind it', f"(() => {{ const c = {CALLVIEW}.querySelector('canvas.blur'); if (c.hidden || !(c.getBoundingClientRect().width > 0)) return false; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) return true; return false; }})()"),
            ('our tile at our camera\'s 4:3', f"(() => {{ const r = {CALLVIEW}.querySelector('video.self').getBoundingClientRect(); return Math.abs(r.width / r.height - 4 / 3) < 0.05; }})()"),
            ('and clear of the row', SELF_CLEAR),
            ('Flip on our tile: the mock has two cameras', f"(() => {{ const f = {CALLVIEW}.querySelector('[data-action=flip-camera]').getBoundingClientRect(); const t = {CALLVIEW}.querySelector('video.self').getBoundingClientRect(); return f.width === 40 && f.left >= t.left - 1 && f.right <= t.right + 1 && f.top >= t.top - 1 && f.bottom <= t.bottom + 1; }})()"),
            f"{CALLVIEW}.querySelector('[data-action=mute]').click()",
            ('Mute pressed: the solid disc, the label kept', f"(() => {{ const b = {CALLVIEW}.querySelector('[data-action=mute]'); const d = getComputedStyle(b.querySelector('.disc')).backgroundColor; return b.getAttribute('aria-pressed') === 'true' && b.querySelector('.label').textContent === 'Mute' && d === getComputedStyle({CALLVIEW}.querySelector('[data-action=camera] .disc')).backgroundColor && d !== getComputedStyle({CALLVIEW}.querySelector('[data-action=hangup] .disc')).backgroundColor; }})()"),
            f"{CALLVIEW}.querySelector('.sinks').dispatchEvent(new MouseEvent('dblclick', {{ bubbles: true, composed: true }}))",
            ('a double tap fills the stage, no blur behind', f"getComputedStyle({CALLVIEW}.querySelector('video.remote')).objectFit === 'cover' && {CALLVIEW}.querySelector('canvas.blur').hidden"),
        ], '', 100, theme),
        (f'call peer state {sfx}', w, 720, [
            *CALL_CONNECTED,
            FAKE_VIDEO,
            CALL_EVENT.format(name='PeerState', extra=', audio_muted: 1'),
            ('the peer muted: a mic-off badge by the name, inside the band', f"(() => {{ const b = {CALLVIEW}.querySelector('.peer-muted').getBoundingClientRect(); const n = {CALLVIEW}.querySelector('.peer').getBoundingClientRect(); return b.width === 26 && b.left >= n.right && Math.abs((b.top + b.bottom) / 2 - (n.top + n.bottom) / 2) < 4; }})() && {inside(STAGE, '.band .who')}"),
            CALL_EVENT.format(name='PeerState', extra=', video_muted: 1'),
            ('the peer\'s camera off: the avatar back, our tile still up', f"!!{CALLVIEW}.querySelector('.center aim-avatar') && {CALLVIEW}.querySelector('video.remote').hidden && !{CALLVIEW}.querySelector('video.self').hidden && !{CALLVIEW}.querySelector('.peer-muted')"),
            CALL_EVENT.format(name='PeerState', extra=', held: 1'),
            ('on hold: a veil over the stage saying so, under the band and the row', f"(() => {{ const v = {CALLVIEW}.querySelector('.hold[data-veil=held]'); const r = v.getBoundingClientRect(); const a = {STAGE}.getBoundingClientRect(); return v.textContent.trim() === 'Pavel put the call on hold' && Math.abs(r.width - a.width) < 1 && Math.abs(r.height - a.height) < 1 && +getComputedStyle(v).zIndex < +getComputedStyle({CALLVIEW}.querySelector('.controls')).zIndex; }})()"),
            ('its words inside the stage', inside(STAGE, '.hold span')),
        ], '', 100, theme),
        (f'call reconnecting {sfx}', w, 720, [
            *CALL_CONNECTED,
            CALL_EVENT.format(name='Warning', extra=", reason: 'media path interrupted'"),
            ('a veil with a spinner says so, and the clock stays', f"!!{CALLVIEW}.querySelector('.hold[data-veil=reconnecting] .spin') && {CALLVIEW}.querySelector('.hold').textContent.trim() === 'Reconnecting…' && /^\\d+:\\d\\d$/.test({TIMER}.textContent)"),
            CALL_EVENT.format(name='Active', extra=''),
            ('gone once the path is back', f"!{CALLVIEW}.querySelector('.hold')"),
        ], '', 100, theme),
        (f'call ended {sfx}', w, 720, [
            *CALL_CONNECTED,
            CALL_EVENT.format(name='Ended', extra=''),
            ('the ended screen says how long it lasted', f"/^Call ended · \\d+:\\d\\d$/.test({CALLVIEW}.querySelector('.band .status').textContent)"),
            ('Call again and Close, labelled', f"[...{CALLVIEW}.querySelectorAll('.cbtn .label')].map((l) => l.textContent).join() === 'Call again,Close'"),
        ], '', 100, theme),
        (f'call failed {sfx}', w, 720, [
            *CALL_CONNECTED,
            CALL_EVENT.format(name='Failed', extra=", reason: 'media path failed (ICE/DTLS)'"),
            ('a failure in words, the engine\'s reason on hover', f"{CALLVIEW}.querySelector('.band .status').textContent === 'Call failed' && {CALLVIEW}.querySelector('.why--failed').textContent === 'The connection could not be made. Check the network and try again.' && {CALLVIEW}.querySelector('.why--failed').title === 'media path failed (ICE/DTLS)'"),
            ('inside the stage', inside(STAGE, '.why--failed')),
        ], '', 100, theme),
        (f'call routes {sfx}', w, 720, [
            # The Android app's four routes (worker CB's picker), faked onto
            # the page's NativeCalls: the shell is the app's, not here.
            "(() => { const n = anotherim.store.feature('native-calls', () => null); Object.defineProperty(n, 'available', { get: () => true }); Object.defineProperty(n, 'routes', { get: () => ['earpiece', 'speaker', 'wired', 'bluetooth'] }); Object.defineProperty(n, 'route', { get: () => 'bluetooth' }); })()",
            *CALL_CONNECTED,
            ('the speaker in the row, a switch that is off on a headset, named after it', f"(() => {{ const b = {CALLVIEW}.querySelector('[data-action=speaker]'); return b.getAttribute('aria-pressed') === 'false' && b.querySelector('.label').textContent === 'Bluetooth' && b.querySelector('svg').dataset.icon === 'volumeUp'; }})()"),
            ('the row\'s buttons labelled, apart and inside', f"{CALLVIEW}.querySelectorAll('.controls .cbtn').length === 3 && {BOXES_APART} && {LABELS_FIT} && {inside(STAGE, '.controls .cbtn')}"),
            f"{CALLVIEW}.querySelector('[data-action=settings]').click()",
            ('the four routes share one row inside the panel, each word inside its button', f"(() => {{ const b = [...{CALLVIEW}.querySelectorAll('.seg--many button')]; const p = {CALLVIEW}.querySelector('.panel--settings .content').getBoundingClientRect(); return b.length === 4 && b.every((x) => {{ const r = x.getBoundingClientRect(); return r.left >= p.left - 0.5 && r.right <= p.right + 0.5 && Math.abs(r.top - b[0].getBoundingClientRect().top) < 1 && x.scrollWidth <= x.clientWidth + 1; }}) && b[3].getAttribute('aria-pressed') === 'true'; }})()"),
        ], '', 100, theme),
        (f'call settings side {sfx}', w, 720, [
            *CALL_CONNECTED,
            f"{CALLVIEW}.querySelector('[data-action=settings]').click()",
            ('the settings leave the name, the clock and the row in view' if layout == 'desktop' else 'the settings come up from the bottom, over the row',
             f"(() => {{ const p = {CALLVIEW}.querySelector('.panel--settings').getBoundingClientRect(); const n = {CALLVIEW}.querySelector('.peer').getBoundingClientRect(); const t = {TIMER}.getBoundingClientRect(); const c = [...{CALLVIEW}.querySelectorAll('.controls .cbtn')].map((b) => b.getBoundingClientRect()); "
             + ("return [n, t, ...c].every((r) => r.right <= p.left); })()" if layout == 'desktop' else "return p.bottom >= innerHeight - 1 && p.left <= 1; })()")),
        ], '', 100, theme),
    ]


for _theme in ('night', 'day'):
    SCREENS += call_screens(_theme)


failures = 0

# The media viewer (views/media-viewer.ts; the user: "Please add simple media
# player. Should play images, audio, video."), over Mira's chat, with a
# picture drawn on a canvas and a second of VP8 in WebM (made with ffmpeg's
# testsrc; VP8 is gst-plugins-good's own, the H.264 screen below is
# gst-libav's) handed out as object URLs where the store's
# would be -- the mock's upload host is not on the network.
SMOKE_WEBM = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAArVEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEyTbuMU6uEHFO7a1Osggq/7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDFXQYxMYXZmNjMuMS4xMDFEiYhAgsAAAAAAABZUrmvXrgEAAAAAAABO14EBc8WIZtpfIZlWV/WcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgWC6gTaagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ/pzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAxc3PVY8CLY8WIZtpfIZlWV/VnyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAxIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuNjAwMDAwMDAwAB9DtnVJCOeBAKNGcYEAAIBwJgCdASpgADYAAAcIhYWIhYSIAgICdbscGF43+Cn6cfATSH4j9pP1m/p/PhMB85Xhb+N/hN/mvfF/kPyS+QPmA/2z+OfzP8YO0D5gf49/LP6z/iffO/qv8g9gP/K9QH+pfyj1Zv6B/AfcB/W72Af0X9JH/I/4b4Bv15/un+l+A7+V/1D5/9MB/kXZ1/S/w159f164trxn1o+4/k/tgPqB/oX5I/lBnHfw3+j/kVqQH5HfBPEA/yj/AfkB/QPhe/nPsz9gvx9/pP5h+AP2A/wv+S/3r+kfsz/Zv+/3APsA/o14945T9zCCZIlamtqCqoE8Vsec7Olng9fGjHnkdp1oG3rLmDCRauDOKhEODmBtk2fb6YDo7Oy6bc3seiKFKf5IXYUv/5C0F3+NVrjqRJ81VPaaKxbjYSsPoTR+IP7/xbYblgyAR3D+Cvl3hl7FRUJv//EV92ZHmqeEcuGacBa4tLseG7gRgYh9NTlji3S2lelFYobXTDdIe4hi6g3QfwmVmPVr/AE7pkwLtQm8C56W2zF+Xb5F3xNXedQ1u+1MgHnf7XQvbe2XRk2O0+mw2Hl3P+jP/5duUebM+Xv0GCcRZbA7IgCWRfC7Qg1utX+CD6kOsGTUEvDLs5TWR+G49zd2YO/RMkh//nmzk9nhZAexE5Pc4VSNgtDgJiAog9ZXcAog9X7y5BsmTIB10FgaLU8whsuQnGf7apNe3qlC7jfN8KPI6tK//73htICK+1d+N48ft9nn///NApHNw9mqH8O1nyYdaL1WUnrfbaOv6gwuq366EqeZoWh1AgeJ/URreT+zoaLQkDk+Dsvs2opU1jTFm7XSj0EBr7kF4Thoytlg/zOag/Gxn5mVaf1Ujz+mVAYop5ENmQ2xCFNDTvXWCSesEKSb14BlQ6Hm4Ow24ZSdvAMXZ1FOABsAAS2oAAI164AbRIAAAMsLc9Dbrbfo7vjuVm334CJPBDWx+35b6A4n5p/bQSaN/poj79t0v+iUK5DYRD8PMX0kLI5V5yX5c7IaP2y+KRdVVEEgwRiQj71wIEa4AMpqySyT+CDrlFmN1OXEzQmjz/kydJZgtXzBrYzluXLZi3EAEmw3hxAMwE2T82dwbwEBYb0IxCClxA8rzEqOD+OKL9/5S+B550cXF50cXF92/bPer9UbCsLfEmlJCdoi7G0P/mt4w5Xer1FbvgPdmnyfAb8D/F10sccuGCnVm/jmtF1CDa8ZoKq2wTAndoW5dyRTzTUNq4xs9F+CVQavpPKuq6n7/8egjik64SdPyBcbX9ocHp1ZwoK++QJn6LLaTAEAgN4Z/R3pSnMQDRoWLgBda4ad2EruaslsjJi+vw8wdLwjienS1OHOWWb2kCGYIgIxAzY+CAxg0x0oziQuxjbhqtWQkoCTulR9ev/zoBtM3H6kRJiprClMBwFcH60AYA2QS3Hp/4m9Wh/EJJITDMH6qfSKacK49M4oZZi+r1zb6UrPXJhNPXJhNPXJhNPF7/f2CcHQZv3RaQWGb7a8nBDoJqliVkQgyO+xFF8wErgWoOshzhb4KdvcItqybcHbMuCueOPXUGVgndj0q7EacJA/j88bP1/xM/rBOmLfhfvJcKKf9Gv0krm0Mpx7gsYznvZlrJYvbHDVkDWPs0y03dMqtA6RI6P3JJ1jiW0hQvwAq53AzlV6Hzu4l8utCrB+rx68Txb/OaNBQV0iHXdljHr3DVGGa4XC6gIgdkoSI/iv/7I1Z8qeeUef7SKXaAwbg+IL//zTKrSQnOC7Xt+iQI/eHAWPMgSLItsZpSwIoGLChhThWG7Iox0GFdJ/BW08CCXs8lb4agnn/PmcW6j54P2/lab+DKpkNDIB4C0fYMI2kpdTKii8yeMBgPGdE/jY6EgvHeadvAXSAQVPF0RIyDx4JnrbIZf2EiT0A5srhaE9iaMD18uhERq+DB0OnGZ+BMhYIR+0K2Q7AcOE/yjdf8ME3I0Ep/MlmKoVMtgRMVFrF21rN6fKV4QYuVdQgcfsjTv3CfrN+gAZ8JDdK1Y2iUgV6Ac4Z6bxlSHRzxEm8qamAzC3T7hRjNIY2bQh3eZusnSrm/7F+f2VkVvnLaelgaxUJkuEbd5WUcCxkHE5cDObhgt3P9ogUB0CR5ebpauQ1edC/R4WX0bxXmX9jAwBXNmMUcWw0MVDEJwU2w9iHw2dWH1+DSyw5O4Ao0EVgQDIALEEAAcQIAAcw3IGFCCRoNaSJNA6cWDsXCexa+Jn0pyFqXhk9hiu1NAlJpuRcAgcPK9D0+hPNQH4t6IAAHu4EV1QUue/SAB+J82oZnOWykUzhQUUTmJz21kiwAAABvW4VmO3sAAEaD56JMOF0mVEdWh9vN8K2Xv+4qxEorltmD9VciIAAf/yPDOMTA34B0AANxcQwAAAGZbjgCVpG2q80AUEAAAAQT2FNP/wAADVU5rTvqDeupJNf4kMf/fXQyNiMYAAAAAAAAAAp79YXeTb3k59hMNZ8DY1kAIbckVlzZAAAEfU32zep+W8c+jiMHgUfOHMnJZYMeixqy8wzNxAEqAoDV5lkf4JmxWAA65xosAAAKNBdoEBkADRBAAEEBwAGAmAN32y7BDwNkA1ABsG3lhaVD+vD2mrV95DIbW6kjAcABWgfkvJUl54Pm861b3jsvf7O4tI/ugACFEGvoL7bxEB7I1b1WTYFt+Ud4CgUs8/T64GexNTKrkuThEJoSLAAAAAn0FhsbKEzBwfBD1kzOXMBP8ASGLU6H7qYnUC/Cx4xEomCMV3RYeb+6BijWdZAQ+OXwkXy1CA6rvxAAVaZIpirCBYCAAAZ6D6BF/6nDxR7L84IANENEArB1HrDaghlTEgAfovBVQSOQ7YGjS5YtJtoP4CHRcDsnLg3+M+cpxr/x1u5wYITO+CACNt5Rj2is+mSlobPwQ+Lpwb44wGR9IooWr5XwO5xvYKGYDQFnvK2hmEkIjDRYF36mBcnu4MDwAK5QwMa/US/GAAAAA3gAAAAbQAAAAAAAAAAAAAAAAAAAAAAATwAAAAAAAAD9AAAAAAAAAAAAAAE0l6CzAAAAAAAAGSAAAAAAAAHFO7a5G7j7OBALeK94EB8YIBsfCBAw=='
VIEWER = sheet('aim-media-viewer')
VIEWER_CARD = f"{VIEWER}.querySelector('aim-sheet').shadowRoot.querySelector('.card')"
VIEWER_STAGE = f"{VIEWER}.querySelector('.stage')"
# A mouse click on the middle of the picture: pressed and let go in place (#30).
PHOTO_CLICK = (f"(() => {{ const i = {VIEWER}.querySelector('img.photo'); const s = {VIEWER_STAGE}; const r = i.getBoundingClientRect(); "
               "const at = { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; "
               "i.dispatchEvent(new PointerEvent('pointerdown', at)); s.dispatchEvent(new PointerEvent('pointerup', at)); i.dispatchEvent(new MouseEvent('click', at)); })()")
OPEN_VIEWER = (
    "anotherim.store.openChat('mira@example.org'); "
    "anotherim.store.openAttachment = async (url) => { "
    "if (url.endsWith('.webm')) { const b = Uint8Array.from(atob('SMOKE'), (c) => c.charCodeAt(0)); return URL.createObjectURL(new Blob([b], { type: 'video/webm' })); } "
    "const c = document.createElement('canvas'); c.width = 1600; c.height = 1000; const g = c.getContext('2d'); "
    "const f = g.createLinearGradient(0, 0, 1600, 1000); f.addColorStop(0, '#3a7bd5'); f.addColorStop(1, '#f6d365'); g.fillStyle = f; g.fillRect(0, 0, 1600, 1000); "
    "return URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/png'))); }; "
    "anotherim.store.closeAttachment = (src) => URL.revokeObjectURL(src); "
    "const at = (Date.now() - 3600e3) * 1000; "
    "const src = (ts) => ({ acc: anotherim.store.state.activeAccount, chat: 'mira@example.org', message: { timestamp: ts, is_outgoing: false, from_jid: 'mira@example.org', nick: '', retracted: false, content: { type: 'media', caption: '', attachments: [] } } }); "
    "anotherim.store.ui.open('media-viewer', { index: INDEX, items: ["
    "{ key: 'p', url: 'https://example.org/upload/pond.jpg', mime: 'image/jpeg', name: 'pond.jpg', kind: 'image', author: 'Mira', ts: at, poster: '', duration: 0, size: 184320, source: src(at) }, "
    "{ key: 'v', url: 'https://example.org/upload/ducks.webm', mime: 'video/webm', name: 'ducks.webm', kind: 'video', author: 'Mira', ts: at + 60e6, poster: '', duration: 600, size: 2821, source: src(at + 60e6) }] })"
).replace('SMOKE', SMOKE_WEBM)


# Where a window's own buttons are: the end of the chat's header bar, where
# window-controls.ts draws the Linux ones (three 34px targets), or Windows'
# title bar over the top right. The viewer's close must stay out of it (#31).
WINDOW_BUTTONS_BOX = (f"(() => {{ const h = {SHELL}.querySelector('aim-chat-view')?.shadowRoot?.querySelector('header'); "
                      "const bottom = Math.max(40, h ? h.getBoundingClientRect().bottom : 0); return { left: innerWidth - 3 * 34 - 16, right: innerWidth, top: 0, bottom }; })()")
VIEWER_SHUT = f"{VIEWER}.querySelector('.frame > .shut')"
VIEWER_FRAME = f"{VIEWER}.querySelector('.frame')"
VIEWER_BAND = f"{VIEWER}.querySelector('.band')"
VIEWER_INFO = f"{VIEWER}.querySelector('.band .info')"
VIEWER_TOOLS = f"{VIEWER}.querySelector('.band .tools')"
# Two boxes share no pixel.
APART = "((a, b) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1)"


def viewer_screens(width, theme):
    """The viewer in Telegram's arrangement (the user, 2026-10-25: "file
    name - above 'You 25 October 2.4 MB' (bottom left). counter - after file
    info, in same area. control buttons, like zoom, copy, save - bottom
    right. close button - top right. top right - only close button, yes."):
    the close alone at the top right, the name over author · date · size and
    the counter at the bottom left, the tools at the bottom right of a band
    that fades in over a picture's lower edge and that a video's player ends
    above. The picture's screen runs as the page that draws the window
    buttons on Linux (data-csd), whose close the viewer's must stay clear of
    (#31); the video's as one that does not, where the close sits in the
    corner."""
    phone = ' phone' if width < 600 else ''
    day = ' day' if theme == 'day' else ''
    if phone:
        frame = ('the viewer takes the whole window, dark', f"(() => {{ const c = {VIEWER_CARD}.getBoundingClientRect(); return c.width === innerWidth && c.height === innerHeight && getComputedStyle({VIEWER_CARD}).backgroundColor === 'rgb(13, 13, 13)'; }})()")
    else:
        frame = ('the viewer lies inset on a dim backdrop the chat shows through', f"(() => {{ const c = {VIEWER_CARD}.getBoundingClientRect(); const host = {VIEWER}.querySelector('aim-sheet'); "
                 f"return c.left === 24 && c.top === 24 && c.right === innerWidth - 24 && c.bottom === innerHeight - 24 && getComputedStyle({VIEWER_CARD}).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(host).backgroundColor === 'rgba(0, 0, 0, 0.82)'; }})()")

    def common(name, size, csd):
        # The user, 2026-10-25: in the very corner whether or not the window's
        # buttons show through, faded to a fifth until hovered.
        corner = ('in the very corner, 8px in, faded to a fifth at rest', f"(() => {{ const r = {VIEWER_SHUT}.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); return r.top - f.top === 8 && f.right - r.right === 8 && getComputedStyle({VIEWER_SHUT}).opacity === '0.2'; }})()")
        del csd
        checks = [
            frame,
            ('no title and no cross in the header: nothing is slotted into it', f"!{VIEWER_CARD}.querySelector('header .x') && !{VIEWER}.querySelector('[slot]') && getComputedStyle({VIEWER_CARD}.querySelector('h2')).display === 'none'"),
            ('the close is a 40px round at the top right', f"!!{VIEWER_SHUT} && {VIEWER_SHUT}.title === 'Close (Esc)' && (() => {{ const r = {VIEWER_SHUT}.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); "
             "return r.width === 40 && r.height === 40 && f.right - r.right <= 12 && r.top - f.top < 90 && r.left > f.left + f.width / 2; })() && " + f"getComputedStyle({VIEWER_SHUT}).borderRadius === '50%'"),
            corner,
            ('and the only thing up there: every other button and line sits lower', f"(() => {{ const s = {VIEWER_SHUT}.getBoundingClientRect(); return [...{VIEWER}.querySelectorAll('button, .info, .tools')].filter((x) => x !== {VIEWER_SHUT}).every((x) => {{ const r = x.getBoundingClientRect(); return r.height === 0 || r.top >= s.bottom; }}); }})()"),
            ('the band lies along the bottom, white text with a soft shadow', f"(() => {{ const b = {VIEWER_BAND}.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); const cs = getComputedStyle({VIEWER_BAND}); "
             "return Math.abs(b.bottom - f.bottom) <= 1 && b.left === f.left && b.right === f.right && cs.color === 'rgb(255, 255, 255)' && cs.textShadow !== 'none' && b.top > f.top + f.height / 2; })()"),
            ('at the bottom left, 16px in (over the tools where a phone wraps them): the name, then author · date · size', f"(() => {{ const i = {VIEWER_INFO}; const r = i.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); const n = i.querySelector('.name'); const m = i.querySelector('.meta'); "
             f"return r.left - f.left === 16 && (f.bottom - r.bottom < 24 || r.bottom <= {VIEWER_TOOLS}.getBoundingClientRect().top + 1) && n.textContent === '{name}' && /^Mira · .+, \\d{{1,2}}:\\d{{2}}.* · {size}$/.test(m.textContent) && n.getBoundingClientRect().bottom <= m.getBoundingClientRect().top + 1 && Math.abs(n.getBoundingClientRect().left - m.getBoundingClientRect().left) <= 1; }})()"),
            ('the counter after them, in the same area', f"(() => {{ const p = {VIEWER_INFO}.querySelector('.file + .pos'); const t = {VIEWER_INFO}.querySelector('.file').getBoundingClientRect(); const r = p.getBoundingClientRect(); "
             "return /^[12] of 2$/.test(p.textContent) && r.left >= t.right && Math.abs(r.bottom - t.bottom) <= 3; })()"),
            ('the tools at the bottom right, 16px in, clear of the file', f"(() => {{ const t = {VIEWER_TOOLS}.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); "
             f"return Math.abs(f.right - 16 - t.right) <= 1 && f.bottom - t.bottom < 24 && t.left > f.left + 16 && {APART}(t, {VIEWER_INFO}.getBoundingClientRect()); }})()"),
            ('every tool inside the frame', inside(VIEWER_FRAME, '.tools button')),
            ('the steps sit on the stage, clear of the band', inside(VIEWER_STAGE, '.step') + f" && [...{VIEWER}.querySelectorAll('.step')].every((s) => s.getBoundingClientRect().bottom <= {VIEWER_BAND}.getBoundingClientRect().top)"),
        ]
        if not phone:
            return checks
        # At phone width the band splits (the user, 2026-10-26: "the part with
        # file name and metadata should go top. and control buttons should stay
        # bottom. close button should stay as is - matches with metadata"):
        # the file's lines in the close's row at the top, the tools alone at
        # the bottom.
        keep = [c for c in checks if c[0] not in (
            'and the only thing up there: every other button and line sits lower',
            'the band lies along the bottom, white text with a soft shadow',
            'the tools at the bottom right, 16px in, clear of the file',
            'the steps sit on the stage, clear of the band',
        ) and not c[0].startswith('at the bottom left, 16px in')]
        return keep + [
            ('the file\'s lines at the top, in the close\'s row: white with a soft shadow, fading down', f"(() => {{ const i = {VIEWER_INFO}.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); const s = {VIEWER_SHUT}.getBoundingClientRect(); const cs = getComputedStyle({VIEWER_INFO}); "
             "return i.top === f.top && i.left === f.left && i.right === f.right && cs.color === 'rgb(255, 255, 255)' && cs.textShadow !== 'none' && cs.backgroundImage.startsWith('linear-gradient') && i.bottom < f.top + f.height / 3 && s.top >= i.top && s.bottom <= i.bottom; })()"),
            ('16px in: the name, then author · date · size, clear of the close', f"(() => {{ const i = {VIEWER_INFO}; const f = {VIEWER_FRAME}.getBoundingClientRect(); const t = i.querySelector('.file').getBoundingClientRect(); const n = i.querySelector('.name'); const m = i.querySelector('.meta'); const s = {VIEWER_SHUT}.getBoundingClientRect(); "
             f"return t.left - f.left === 16 && i.querySelector('.pos').getBoundingClientRect().right <= s.left && n.textContent === '{name}' && /^Mira · .+, \\d{{1,2}}:\\d{{2}}.* · {size}$/.test(m.textContent) && n.getBoundingClientRect().bottom <= m.getBoundingClientRect().top + 1 && Math.abs((t.top + t.bottom) / 2 - (s.top + s.bottom) / 2) <= 12; }})()"),
            ('the time dropped, the size whole', f"(() => {{ const m = {VIEWER_INFO}.querySelector('.meta'); return getComputedStyle(m.querySelector('.time')).display === 'none' && m.scrollWidth <= m.clientWidth && m.innerText.endsWith('{size}'); }})()"),
            ('the close stays where it was: no other button up there', f"(() => {{ const s = {VIEWER_SHUT}.getBoundingClientRect(); return [...{VIEWER}.querySelectorAll('button')].filter((x) => x !== {VIEWER_SHUT}).every((x) => {{ const r = x.getBoundingClientRect(); return r.height === 0 || r.top >= s.bottom; }}); }})()"),
            ('the tools alone along the bottom, centred', f"(() => {{ const t = {VIEWER_TOOLS}; const r = t.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); const b = [...t.querySelectorAll('button')].map((x) => x.getBoundingClientRect()).filter((x) => x.width); "
             "const mid = (b[0].left + b[b.length - 1].right) / 2; return Math.abs(r.bottom - f.bottom) <= 1 && r.left === f.left && r.right === f.right && Math.abs(mid - (f.left + f.right) / 2) <= 2; })()"),
            ('the steps sit on the stage, between the file\'s lines and the tools', inside(VIEWER_STAGE, '.step') + f" && [...{VIEWER}.querySelectorAll('.step')].every((s) => {{ const r = s.getBoundingClientRect(); return r.bottom <= {VIEWER_TOOLS}.getBoundingClientRect().top && r.top >= {VIEWER_INFO}.getBoundingClientRect().bottom; }})"),
        ]

    return [
        (f'media viewer image{phone}{day}', width, 720, [
            "document.documentElement.setAttribute('data-csd', '')",
            OPEN_VIEWER.replace('INDEX', '0'),
            "",
            ('the picture decoded, at its own size', f"(() => {{ const i = {VIEWER}.querySelector('img.photo'); return !!i && i.naturalWidth === 1600 && i.src.startsWith('blob:'); }})()"),
            ('and fitted inside the stage', inside(VIEWER_STAGE, 'img.photo')),
            ('the stage takes the whole frame, under the band', f"(() => {{ const s = {VIEWER_STAGE}.getBoundingClientRect(); const f = {VIEWER_FRAME}.getBoundingClientRect(); return s.top === f.top && s.bottom === f.bottom; }})()"),
            ('the band fades in over the picture', f"getComputedStyle({VIEWER_TOOLS if phone else VIEWER_BAND}).backgroundImage.startsWith('linear-gradient')"),
            *common('pond.jpg', '180 KB', True),
            ('the tools: zoom out, the percentage, zoom in, full screen, forward, copy, save, in that order', f"[...{VIEWER_TOOLS}.querySelectorAll('button')].map((b) => b.classList[1]).join() === 'zoom-out,pct,zoom-in,fs,forward,copy,save'"),
            ('Previous is disabled on the first', f"{VIEWER}.querySelector('.prev').disabled && !{VIEWER}.querySelector('.next').disabled"),
            ('the cursor over the picture says zoom in', f"getComputedStyle({VIEWER}.querySelector('img.photo')).cursor === 'zoom-in'"),
            ('the zoom buttons: out disabled at fit, the scale in percent', f"{VIEWER}.querySelector('.zoom-out').disabled && !{VIEWER}.querySelector('.zoom-in').disabled && /^\\d+%$/.test({VIEWER}.querySelector('.pct').textContent)"),
            PHOTO_CLICK,
            ('a click shows the picture at its own pixels: 100%', f"!{VIEWER}.querySelector('img.photo').style.transform.includes('scale(1)') && {VIEWER}.querySelector('.pct').textContent === '100%'"),
            ('and the cursor says zoom out', f"getComputedStyle({VIEWER}.querySelector('img.photo')).cursor === 'zoom-out'"),
            PHOTO_CLICK,
            ('and another fits it again', f"{VIEWER}.querySelector('img.photo').style.transform.includes('scale(1)')"),
            f"{VIEWER}.querySelector('.zoom-in').click()",
            ('Zoom in scales it by half again', f"{VIEWER}.querySelector('img.photo').style.transform.includes('scale(1.5)') && !{VIEWER}.querySelector('.zoom-out').disabled"),
            f"{VIEWER}.querySelector('.pct').click()",
            ('the percentage fits it again', f"{VIEWER}.querySelector('img.photo').style.transform.includes('scale(1)')"),
            f"{VIEWER}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'ArrowRight', bubbles: true, composed: true }}))",
            ('the right arrow steps on: the counter and the name follow', f"{VIEWER_INFO}.querySelector('.pos').textContent === '2 of 2' && {VIEWER_INFO}.querySelector('.name').textContent === 'ducks.webm'"),
            f"{VIEWER}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'ArrowLeft', bubbles: true, composed: true }}))",
            "",
        ], '', None, theme),
        (f'media viewer video{phone}{day}', width, 720, [
            OPEN_VIEWER.replace('INDEX', '1'),
            "",
            ('the video is a player with controls', f"(() => {{ const v = {VIEWER}.querySelector('video.movie'); return !!v && v.controls && v.src.startsWith('blob:'); }})()"),
            ('VP8 in WebM decodes here: its size is read', f"(() => {{ const v = {VIEWER}.querySelector('video.movie'); return !!v && v.readyState >= 1 && v.videoWidth === 96; }})()"),
            ('the player fills the stage and no more', inside(VIEWER_STAGE, 'video.movie')),
            ("and ends above the band: its own controls are not under it", f"{VIEWER}.querySelector('video.movie').getBoundingClientRect().bottom <= {VIEWER_TOOLS if phone else VIEWER_BAND}.getBoundingClientRect().top + 1"),
            *common('ducks.webm', '3 KB', False),
            ('the tools: full screen, forward and save, no zoom or copy for a video', f"[...{VIEWER_TOOLS}.querySelectorAll('button')].map((b) => b.classList[1]).join() === 'fs,forward,save'"),
            ('Next is disabled on the last', f"{VIEWER}.querySelector('.next').disabled && !{VIEWER}.querySelector('.prev').disabled"),
            f"{VIEWER}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'ArrowLeft', bubbles: true, composed: true }}))",
            ('the left arrow steps back to the picture', f"{VIEWER}.querySelector('.pos').textContent === '1 of 2' && !!{VIEWER}.querySelector('img.photo')"),
            f"{VIEWER_SHUT}.click()",
            ('the close button closes it', f"!{OVERLAYS}.querySelector('aim-media-viewer')"),
            # Open again on the video, for the picture.
            OPEN_VIEWER.replace('INDEX', '1'),
            "",
            ('opened again on the video', f"!!{VIEWER}.querySelector('video.movie') && {VIEWER_INFO}.querySelector('.pos').textContent === '2 of 2'"),
        ], '', None, theme),
    ]


for _theme in ('night', 'day'):
    SCREENS += viewer_screens(1100, _theme) + viewer_screens(380, _theme)


# The window's keys by where the focus is (the user, 2026-11-01, 2026-11-04):
# Ctrl+F searches the chat from inside the chat, and brings the chat list's
# box out from anywhere else; Ctrl+C copies the picked messages, and in the viewer the
# picture. Keys sent as the engine would, from the focused element up.
CTRL_F = "new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, composed: true, cancelable: true })"
CTRL_C = "new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, composed: true, cancelable: true })"
SCREENS.append(('keyboard search and copy', 1100, 720, [
    OPEN_PAVEL,
    "",
    f"{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('textarea').focus()",
    f"{CHAT}.querySelector('aim-composer').shadowRoot.querySelector('textarea').dispatchEvent({CTRL_F})",
    "",
    ('Ctrl+F in the input bar opens the search in the chat, the list\'s row left away', f"!!{CHAT}.querySelector('aim-chat-search-bar') && {LIST}.activeElement?.id !== 'chat-filter' && {LIST}.querySelector('.search-row').getBoundingClientRect().height === 0"),
    f"{CHAT}.querySelector('aim-chat-search-bar').shadowRoot.querySelector('input').blur()",
    f"document.body.dispatchEvent({CTRL_F})",
    "",
    ('Ctrl+F anywhere else: the chat list\'s search box out, with the caret in it, for this search only', f"{LIST}.querySelector('.search-row').getBoundingClientRect().height > 0 && {LIST}.activeElement?.id === 'chat-filter' && localStorage.getItem('anotherim.chatlist.searchBar') === null"),
    f"{LIST}.activeElement.blur(); getSelection().removeAllRanges(); window.__copied = []; anotherim.store.ui.copy = async (t) => void window.__copied.push(t)",
    "anotherim.store.feature('selection').toggle(anotherim.store.state.messages[0])",
    "",
    f"document.body.dispatchEvent({CTRL_C})",
    ('Ctrl+C copies the picked message as the header\'s Copy does, and leaves selection mode', "window.__copied.length === 1 && window.__copied[0].startsWith('pavel@another.im, [') && !anotherim.store.feature('selection').count"),
    "window.__img = null; anotherim.store.copyImage = async (src, mime) => { window.__img = [src, mime]; }",
    OPEN_VIEWER.replace('INDEX', '0'),
    "",
    f"document.body.dispatchEvent({CTRL_C})",
    ('Ctrl+C in the viewer copies the picture shown', "!!window.__img && window.__img[0].startsWith('blob:') && window.__img[1] === 'image/jpeg'"),
]))


# The viewer's controls fade (views/controls-fade.ts; the user, 2026-10-29:
# "controls should fade within 5 seconds or similar, because when we view
# screenshots in the phone the info pane overlaps the screenshot and it is
# not viewable at full"): shown as it opens, gone after 4.5 s with nothing
# done -- the close, the arrows, the file's lines and the tools, the picture
# whole -- and back for a tap on the picture. The empty steps let the real
# clock run past the wait.
FADED = (f"(() => {{ const f = {VIEWER_FRAME}; if (!f.classList.contains('chrome-off')) return false; "
         f"return [{VIEWER_SHUT}, {VIEWER_INFO}, {VIEWER_TOOLS}, ...{VIEWER}.querySelectorAll('.step')].every((x) => getComputedStyle(x).opacity === '0' && getComputedStyle(x).pointerEvents === 'none'); }})()")
SHOWN = (f"(() => {{ const f = {VIEWER_FRAME}; return !f.classList.contains('chrome-off') && getComputedStyle({VIEWER_INFO}).opacity === '1' && getComputedStyle({VIEWER_TOOLS}).opacity === '1'; }})()")
PHOTO_TAP = (f"(() => {{ const i = {VIEWER}.querySelector('img.photo'); const s = {VIEWER_STAGE}; const r = i.getBoundingClientRect(); "
             "const at = { pointerId: 5, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; "
             "i.dispatchEvent(new PointerEvent('pointerdown', at)); s.dispatchEvent(new PointerEvent('pointerup', at)); i.dispatchEvent(new MouseEvent('click', at)); })()")
MOUSE_MOVE = f"{VIEWER_STAGE}.dispatchEvent(new PointerEvent('pointermove', {{ pointerId: 1, pointerType: 'mouse', bubbles: true, composed: true, clientX: 300, clientY: 300 }}))"
IDLE_WAIT = [''] * 8  # 4.8 s of the virtual clock: past the 4.5 s wait, whose timer the steps then wait for
SCREENS += [
    ('phone viewer controls fade', 380, 720, [
        OPEN_VIEWER.replace('INDEX', '0'),
        ('the picture decoded', f"(() => {{ const i = {VIEWER}.querySelector('img.photo'); return !!i && i.naturalWidth === 1600; }})()"),
        ('the controls show as it opens: the file at the top, the tools at the bottom', SHOWN),
        *IDLE_WAIT,
        ('after the wait they are gone: no close, arrows, file lines or tools over the picture, none takes a tap', FADED),
        ('still in the page for a screen reader', f"{VIEWER_INFO}.querySelector('.name').textContent.trim() === 'pond.jpg' && !!{VIEWER_SHUT}"),
        PHOTO_TAP,
        '',
        ('a tap on the picture brings them back', SHOWN),
        PHOTO_TAP,
        '',
        ('another tap hides them again', FADED),
        PHOTO_TAP,
        '',
        ('and back', SHOWN),
        *IDLE_WAIT,
        ('and gone again on their own: the shot shows the picture whole', FADED),
    ]),
    ('viewer controls fade mouse', 1100, 720, [
        OPEN_VIEWER.replace('INDEX', '0'),
        ('the controls show as it opens', SHOWN),
        *IDLE_WAIT,
        ('gone after the wait', FADED),
        MOUSE_MOVE,
        ('the mouse moving brings them back', SHOWN),
        *IDLE_WAIT,
        ('and they go once it rests', FADED),
        f"{VIEWER}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'ArrowRight', bubbles: true, composed: true }}))",
        ('a key shows them', SHOWN),
    ]),
]


# The clip a phone sends: H.264 (constrained baseline) with AAC in MP4, 0.6 s
# of ffmpeg's testsrc at 96x54 and a 440 Hz tone (`ffmpeg -f lavfi -i
# testsrc=size=96x54:rate=10:d=0.6 -f lavfi -i sine=frequency=440:d=0.6
# -c:v libx264 -profile:v baseline -crf 40 -c:a aac -b:a 16k -ac 1 -ar 22050
# -movflags +faststart`). The build image carries gst-libav over a
# decoders-only FFmpeg for it (docker/web.Dockerfile; the user: "h264 - why
# not?"), the same plugin the AppImage bundles, so this is the AppImage's
# engine deciding: the type is playable, the metadata reads, a frame decodes.
SMOKE_MP4 = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAXPbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAlgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAn10cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAlgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAGAAAAA2AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAJYAAAAAAABAAAAAAH1bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAGABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABoG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAWBzdGJsAAAAvHN0c2QAAAAAAAAAAQAAAKxhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAGAANgBIAAAASAAAAAAAAAABDExhdmMgbGlieDI2NAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAMmF2Y0MBQsAK/+EAGWdCwAqmERifmwEQAAADABAAAAMBQPEiYRgBAAZoyEIDksgAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAABCWgAAAAAAAAAYc3R0cwAAAAAAAAABAAAABgAABAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAsc3RzegAAAAAAAAAAAAAABgAABHkAAAAbAAAAHQAAABoAAAAYAAAAFwAAAChzdGNvAAAAAAAAAAYAAAacAAAMdwAADUEAAA4RAAAPBgAAD80AAAKhdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAAJYAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAACWAAABAAAAQAAAAACGW1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAViIAADeuVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAcRtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYhzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAABABAAAAAAViIAAAAAADZlc2RzAAAAAAOAgIAlAAIABICAgBdAFQAAAAAARjEAAEYxBYCAgAUTiFblAAaAgIABAgAAABRidHJ0AAAAAAAARjEAAEYxAAAAIHN0dHMAAAAAAAAAAgAAAA0AAAQAAAAAAQAAA64AAAA0c3RzYwAAAAAAAAADAAAAAQAAAAEAAAABAAAAAgAAAAMAAAABAAAAAwAAAAIAAAABAAAATHN0c3oAAAAAAAAAAAAAAA4AAACdAAAAhAAAAGUAAAB5AAAAUgAAAF0AAABdAAAAVgAAAFsAAACAAAAAUgAAAF0AAABgAAAAYQAAACxzdGNvAAAAAAAAAAcAAAX/AAALFQAADJIAAA1eAAAOKwAADx4AAA/kAAAAGnNncGQBAAAAcm9sbAAAAAIAAAAB//8AAAAcc2JncAAAAAByb2xsAAAAAQAAAA4AAAABAAAAPXVkdGEAAAA1bWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAIaWxzdAAAAAhmcmVlAAAKrm1kYXTeAgBMYXZjNjEuMTkuMTAxAAJUolURy6n6cWzn5/eeZKiufNZJEStUMVierdV49xnsXopoy2ka1kcdwOVcdzr4HscN6j3a23qhqzFVibFWZ64z1ZkqzHRsc1VGVSlUpNKTSk0SUSUDA3yb5N8m0MDAwMDAwMDAwMDGzYMDIkUsssssssssssssssssssssssssssssssssssssssvAAAACcwYF//9v3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTAgcmVmPTE2IGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDE6MHgxMzEgbWU9dW1oIHN1Ym1lPTEwIHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MjQgY2hyb21hX21lPTEgdHJlbGxpcz0yIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MiBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yNTAga2V5aW50X21pbj0xMCBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTYwIHJjPWNyZiBtYnRyZWU9MSBjcmY9NDAuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAAf5liIIT/4f0jooA/FD+FypYFAtF4Tc+weGxAHZGaee5faUPDQqPLy3eB4wgQVBUhkdj/gfMxGU8f8ZgPSDTBoGIEC3vEhYxIWPD//DUUD8V40AAQH4gZveJCxEhY/ef/BZcXeBQLBEYFOhZ74BCrQyLtv+HpT8Nli/n8DAzBIACUUvh6u4kNjAThJnUu/9pfDgqIaIF+75bCaaeFgzCLdPM66md+/j+hcOCsADO99OqT7Jqrr9eGcrVc2n7f9u4PwrMgrI7fEgTPp//wViK+PpgAUJZK73wsRIWP+kfXCBemKajvpVTXISCwoYANG3GlVLBLYmmHF2R//VAElgtS8JRMJBYXWyyty+OKNuo/4BgHBaNrBXywFlBCUDFcbboG/oB0ExIpdsbv/ADgB4dVzY2grdt2DgAEwVgEG4wV0DBXRB0JgDf0NRhdCgG+5Xjn1Bo/82m0JXBAwOI9KPy3Vr2H44Bw2fbih5sHWoZnAwjj1U8LEKK8FUv8P/YaGz740AMQABLuXWx42HHmxMgOIf+NFPm4r+uHDBgMIeJMKDOGEBB+XmAt/UGwCNcxWHxTANYBAcAC9LeK46Exg6ExlDD/2CwbfEgACArEACEzavI6JhR0TH5N/4cFdTL+GAqsDAx4VFBLHgNX4gFmkMAVwVimAoIYACll8Xlw2MeGxgBEpLaynNkubJc2S5f/0//v8dXL17//1v/f664u9fn/+r/8/frjV9f0//q//j7da1fAdvaTDIMDAwMDKBlT1+pivYTi2BGRjEaiKjXFR9IqPpFR9NcRUG+mvjFQs5uNT8kb0pgJtRGZFGyKN6KN6JT0UQDz3KLoDz0BroTFTzzzzz/Lm4BGvEZpVZc/bJ4z88/49reVzSaq5bSVqA8ccfDFK3d3cQZqW1+8v57cJO3Bxf+PgJ9/chk+DD394Rk+Mwz+8If+Gxn94Rk+Gw77wjJ8fAz++gH+PgO++gHyWge+gH+Gwn30AfGbgE+MQAsayolVoJ//J7ftab//t+P/X+dbklXhxzcM6oAApbd4kt2ffELDsCTwF/RkgFbkzDSDg2L+hgYHkRAwMjdtI3QOPEXN0Gpte5qCSxCENVK0EQJ/vwamMpgEQDpuLmLyym+net3P/fBWgMc+aCdiOqZYri+jcAAAAAXQZocJ3gIb8p3k6xfVj6mTYQ/1b6lSeAA6jERLkQgxYend+//9vn/3/8pJN3xtTVPXtHr2ClWpBiwwZ88145H5t+xkgBh48kPYTTLW2ezZbfG292WXUW2G9YNm2K5aEW4kiKkKEiMiynAAO4xCPJicZ109ZXOv/7v2/+3+buXUvJV1V86q98YEZcf3FFFG3gebdz9effoJEUUUXdFyii5ECcQEXRHSUhdlzwTLEiQkYjyefBs6YQdgZuG9j6yLD1WCkl0y7suAAAAGUGaKg3GvHdf/rSr6WX4JG7vyAf68y+pUngA7DElhPM6Tfir7n/9n7f+X/lURLpJV13xHfnAmlYTCJjbo7dHrvMx+U/vmXqEhLoooNRRQag1FFFC3QsKwNavro6BX/zsvB3R5GVVSeDG4C0YWPNGO9scxbGtTecA7jEJDlJQrTW/Vb5r/+z7/+X/td2W71rKmd+156+MCE1ZUfL5fLHqnxv377cSPlF8vlVl4q47EbMsQQRFD8xzXalK6p0AwyjG5TRHFArS4ykdRQUC3AAAABZBmjsEcb6xKvrkq+pk14U/rEXL6lSeAOwxCNZiSbUvnvI5//uc//b94aqSUy1ZqUgPLdeeeGQsTlc1whSv1xlKgDwoQpe+jz0BvN4y3oHmMwtSmotYjoJ7acyQ+3lw2xk6bDKWR0Kw/KoZ1JkJUSjzOAE+MQAoWzIMmMFBwFBP//de+ea3//c5//P2dbSkXUktCA8XbXrz3OITX1e/Wg5an885/1uVkblevXv2XJOqeeedoKnUpdYOoIAOqeup+dr1rwnoNAtX/kyXZyPXve4hu5/tjQzP004lB5FMK1djCE5t45XXbDseiGj/KEmlcOQcAAAAFEGaSQFca9cFFVVVr8frv+tV6/IiAOwxFYNlTvec9+//x+n/6f+9VcV1zcqbvx7J9vvsZNLXV1dXVrevudg0a9euevXLXKXplKeZnnrdT0zxzl1QOKQYazzkpTqVWQFCGs+iaRVPgADqMQjWZEm1Tebb3/6fb/3/zZIlN6lX3xG9B9WTnn9R0CNIngBXtn5FHyqfAGKQYGBh4YWDEgYWzbLLrXpRrIqlKXE0q140Zj3baUakqpaRdraCPfqIrs1Zm8jfgAAAABNBmllB3G+r/a2P1MijXhbXqVSeARAxES5CiJA8Uvv/x6/9v5q7lpJIl9+Tn2Djeg/2PHEl4d6KNy/VPPBp4XXGLSyjq2Rft6iueLueXRPVFpvoOqLFlHVPx7ngAIu/nonqieYs96yOwofh6K67N+9N0p7eAUQxEUWEqsym/Hj9+NakklpJJa0kBIMSlRcpIZN3sPRA9Fln6NzzkU7VHOyLmno53oss9G55GWdrc85FzNUc/fFzT0bnoss/RuecyztUc7kXNPRzvRfKejc8jLO1ueci4A=='
OPEN_H264 = (
    "anotherim.store.openChat('mira@example.org'); "
    "anotherim.store.openAttachment = async () => { const b = Uint8Array.from(atob('SMOKE'), (c) => c.charCodeAt(0)); return URL.createObjectURL(new Blob([b], { type: 'video/mp4' })); }; "
    "anotherim.store.closeAttachment = (src) => URL.revokeObjectURL(src); "
    "anotherim.store.ui.open('media-viewer', { index: 0, items: ["
    "{ key: 'h', url: 'https://example.org/upload/phone.mp4', mime: 'video/mp4', name: 'phone.mp4', kind: 'video', author: 'Mira', ts: (Date.now() - 3600e3) * 1000, poster: '', duration: 600, size: 4261 }] })"
).replace('SMOKE', SMOKE_MP4)
H264_VIDEO = f"{VIEWER}.querySelector('video.movie')"

SCREENS.append(('media viewer h264', 1100, 720, [
    OPEN_H264,
    "",
    ('the engine says it plays H.264 with AAC in MP4', "document.createElement('video').canPlayType('video/mp4; codecs=\"avc1.42E01E, mp4a.40.2\"') !== ''"),
    ('the clip is a player, not the cannot-be-shown notice', f"!!{H264_VIDEO} && !{VIEWER}.querySelector('.notice.unsupported')"),
    ('its metadata reads: 96x54, about 0.6 s', f"(() => {{ const v = {H264_VIDEO}; return v.readyState >= 1 && v.videoWidth === 96 && v.videoHeight === 54 && v.duration > 0.5 && v.duration < 0.8; }})()"),
    ('and a frame decodes', f"{H264_VIDEO}.readyState >= 2 && !{H264_VIDEO}.error"),
    f"{H264_VIDEO}.muted = true; {H264_VIDEO}.play().catch(() => {{}})",
    "",
    ('it plays: the clock moves, nothing went wrong', f"{H264_VIDEO}.currentTime > 0 && !{H264_VIDEO}.error"),
]))

# A picture of ours going up (message-row.ts `#uploading`; the user,
# 2026-10-02: "the canvas is strange" -- a bubble far wider than its
# picture, the picture dimmed in a grey frame with a bar under it): the
# page's row and the sent row side by side, each from a 1600x1000 picture at
# its full size, the worst case (the rows normally hold the 320-pixel scaled
# copy). The two bubbles and the two pictures are one size, the bubble no
# wider than its picture, and the progress lies over the picture. Sizes are
# read in CSS pixels (window pixels over the zoom an earlier scale screen
# may have stored), as the call strip's are.
UPLOAD_ROWS = (
    "const c = document.createElement('canvas'); c.width = 1600; c.height = 1000; const g = c.getContext('2d'); "
    "g.fillStyle = '#3a7bd5'; g.fillRect(0, 0, 1600, 1000); const src = c.toDataURL('image/png'); "
    "const box = document.createElement('div'); box.id = 'smoke-up'; "
    "box.style.cssText = 'position: fixed; left: 0; top: 0; width: 900px; z-index: 99; background: var(--surface, #fff)'; "
    "const up = document.createElement('aim-message-row'); "
    "up.upload = { id: 'up-1', chat: 'pavel@another.im', name: 'shot.png', size: 4, mime: 'image/png', preview: src, width: 1600, height: 1000, url: '', path: '', loaded: 1, total: 4, error: '' }; "
    "const url = 'https://example.org/upload/shot.png'; "
    "const sent = document.createElement('aim-message-row'); "
    "sent.message = { timestamp: 1, is_outgoing: true, from_jid: '', body: '', server_status: '', content: { type: 'media', caption: '', attachments: [{ type: 'image', url, name: 'shot.png', mime: 'image/png', size: 4, path: '' }] } }; "
    "sent.transfers = { [url]: { state: 'done', loaded: 4, total: 4, src, width: 1600, height: 1000, error: '' } }; "
    "box.append(up, sent); document.body.append(box)"
)
UP_ROW = "document.querySelectorAll('#smoke-up aim-message-row')[0].shadowRoot"
SENT_ROW = "document.querySelectorAll('#smoke-up aim-message-row')[1].shadowRoot"
SCREENS.append(('upload bubble', 1100, 720, [
    UPLOAD_ROWS,
    ('the picture going up is no wider than the 320-pixel box', f"(() => {{ const z = (parseFloat(getComputedStyle(document.documentElement).zoom) || 1); const r = {UP_ROW}.querySelector('img.shot').getBoundingClientRect(); const w = r.width / z; return w > 300 && w <= 320.5 && Math.abs(r.height - r.width * 1000 / 1600) < 1.5 * z; }})()"),
    ('its bubble is the picture and the padding, not wider', f"(() => {{ const b = {UP_ROW}.querySelector('.bubble').getBoundingClientRect(); const i = {UP_ROW}.querySelector('img.shot').getBoundingClientRect(); return (b.width - i.width) / (parseFloat(getComputedStyle(document.documentElement).zoom) || 1) <= 24; }})()"),
    ('the sent bubble is the same size: nothing moves when it takes over', f"(() => {{ const a = {UP_ROW}.querySelector('.bubble').getBoundingClientRect(); const b = {SENT_ROW}.querySelector('.bubble').getBoundingClientRect(); const i = {UP_ROW}.querySelector('img.shot').getBoundingClientRect(); const j = {SENT_ROW}.querySelector('img.shot').getBoundingClientRect(); return Math.abs(a.width - b.width) < 1 && Math.abs(i.width - j.width) < 1 && Math.abs(i.height - j.height) < 1 && Math.abs(i.left - j.left) < 1; }})()"),
    ('the progress lies over the picture, the cancel in it', f"(() => {{ const v = {UP_ROW}.querySelector('.veil').getBoundingClientRect(); const i = {UP_ROW}.querySelector('img.shot').getBoundingClientRect(); const r = {UP_ROW}.querySelector('.ring').getBoundingClientRect(); return Math.abs(v.width - i.width) < 1 && Math.abs(v.height - i.height) < 1 && r.left >= i.left && r.right <= i.right && r.top >= i.top && r.bottom <= i.bottom; }})()"),
    ('and nothing but the footer line under it', f"(() => {{ const i = {UP_ROW}.querySelector('img.shot').getBoundingClientRect(); const m = {UP_ROW}.querySelector('.meta').getBoundingClientRect(); return !{UP_ROW}.querySelector('.bubble > progress') && m.top - i.bottom < 8; }})()"),
    ('the picture is not dimmed to grey', f"getComputedStyle({UP_ROW}.querySelector('img.shot')).opacity === '1'"),
    ('the cancel draws its cross', f"(() => {{ const i = {UP_ROW}.querySelector('.ring-cancel svg'); const r = i.getBoundingClientRect(); return r.width >= 16 && getComputedStyle(i).stroke !== 'none' && i.children.length > 0; }})()"),
]))

# Albums (anotherim-desktop 7db7a0b): several pictures in one message, as a
# grid of square cells two across -- an odd first one across the row -- and
# the caption under it; and our own forward's header, a button back to the
# original. Pictures of different shapes, each drawn from its finished
# transfer, at the desktop's width and a phone's.
ALBUM_ROWS = (
    "const pic = (w, h, c) => { const k = document.createElement('canvas'); k.width = w; k.height = h; const g = k.getContext('2d'); g.fillStyle = c; g.fillRect(0, 0, w, h); return k.toDataURL('image/png'); }; "
    "const box = document.createElement('div'); box.id = 'smoke-album'; "
    "box.style.cssText = 'position: fixed; left: 0; top: 0; right: 0; bottom: 0; overflow: auto; z-index: 99; background: var(--surface, #fff)'; "
    "const row = (n, caption, out, extra) => { const atts = []; const transfers = {}; "
    "  const shapes = [[1600, 1000, '#3a7bd5'], [800, 1200, '#d53a7b'], [1000, 1000, '#7bd53a'], [1200, 900, '#d5a33a']]; "
    "  for (let i = 0; i < n; i++) { const [w, h, c] = shapes[i]; const url = `https://example.org/upload/a${n}-${i}.png`; "
    "    atts.push({ type: 'image', url, name: `a${i}.png`, mime: 'image/png', size: 4, path: '' }); "
    "    transfers[url] = { state: 'done', loaded: 4, total: 4, src: pic(w, h, c), width: w, height: h, error: '' }; } "
    "  const r = document.createElement('aim-message-row'); "
    "  r.message = Object.assign({ timestamp: n, is_outgoing: out, from_jid: out ? '' : 'pavel@another.im', body: '', server_status: '', content: { type: 'media', caption, attachments: atts } }, extra || {}); "
    "  r.transfers = transfers; return r; }; "
    "box.append(row(2, 'Two from the pond', false), row(3, '', true), row(4, 'Four, with words under them', false), "
    "  (() => { const r = document.createElement('aim-message-row'); r.message = { timestamp: 9, is_outgoing: true, from_jid: '', body: '', server_status: '', forward_author: 'Mira', forward_from: 'mira@example.org', forward_date: 1, forward_chat: 'mira@example.org', forward_timestamp: 5, content: { type: 'text', body: 'The pond froze over.' } }; return r; })()); "
    "document.body.append(box)"
)
ALBUM_ROW = lambda i: f"document.querySelectorAll('#smoke-album aim-message-row')[{i}].shadowRoot"
ALBUM_CHECKS = [
    ('each album is a grid, its pictures in it', f"[0, 1, 2].every((i) => {{ const r = document.querySelectorAll('#smoke-album aim-message-row')[i].shadowRoot; const g = r.querySelector('.album'); return !!g && getComputedStyle(g).display === 'grid' && g.querySelectorAll('img').length === [2, 3, 4][i]; }})"),
    ('two pictures: side by side, square, the same size', f"(() => {{ const im = [...{ALBUM_ROW(0)}.querySelectorAll('.album img')].map((e) => e.getBoundingClientRect()); return im.length === 2 && Math.abs(im[0].top - im[1].top) < 1 && Math.abs(im[0].width - im[1].width) < 1 && Math.abs(im[0].width - im[0].height) < 1.5 && im[1].left > im[0].right - 1; }})()"),
    ('three: the first across the row, the other two under it', f"(() => {{ const g = {ALBUM_ROW(1)}.querySelector('.album').getBoundingClientRect(); const im = [...{ALBUM_ROW(1)}.querySelectorAll('.album img')].map((e) => e.getBoundingClientRect()); return Math.abs(im[0].width - g.width) < 1.5 && im[1].top >= im[0].bottom - 1 && Math.abs(im[1].top - im[2].top) < 1; }})()"),
    ('the caption under the grid, not over it', f"(() => {{ const r = {ALBUM_ROW(0)}; const g = r.querySelector('.album').getBoundingClientRect(); const b = r.querySelector('.body'); return !!b && b.getBoundingClientRect().top >= g.bottom - 1 && b.textContent.includes('Two from the pond'); }})()"),
    ('the grid stays inside its bubble', f"[0, 1, 2].every((i) => {{ const r = document.querySelectorAll('#smoke-album aim-message-row')[i].shadowRoot; const g = r.querySelector('.album').getBoundingClientRect(); const b = r.querySelector('.bubble').getBoundingClientRect(); return g.left >= b.left - 0.5 && g.right <= b.right + 0.5; }})"),
    ('every picture drew', "[...document.querySelectorAll('#smoke-album aim-message-row')].every((e) => [...e.shadowRoot.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0))"),
    ('our forward\'s header is a button back to the original', f"(() => {{ const b = {ALBUM_ROW(3)}.querySelector('button.forwarded.linked'); return !!b && b.getBoundingClientRect().height > 8 && b.textContent.includes('Mira'); }})()"),
    ('nothing scrolls sideways', "(() => { const b = document.getElementById('smoke-album'); return b.scrollWidth <= b.clientWidth + 1; })()"),
]
SCREENS.append(('album', 1100, 900, [ALBUM_ROWS, *ALBUM_CHECKS]))

# A Telegram GIF through the gateway (#65): the mock's Telegram chat has one
# (fixtures.ts, IMG_5649.MOV, video/mp4, kind `animation` as libtacky reads
# https://ns.another.im/animation/0). The page's XHR is a stand-in that serves it the
# H.264 clip above (the mock's upload host is not on the network), so the
# auto-download fetches it as from any contact, and the row plays it in place
# at once, muted and looping, with no controls, play button, name, length or
# size -- WebKit's autoplay policy lets a muted clip play by itself. The clip
# is the one above without its sound track (its AAC trak cut out of the moov,
# the video's chunk offsets moved by as much), as a Telegram GIF has none.
# `loop` over an H.264 MP4 hangs this WebKit's web process, sound or not,
# so the row loops by hand, from `ended`; the screen sees it play on.
SMOKE_GIF = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMubW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAlgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAn10cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAlgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAGAAAAA2AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAJYAAAAAAABAAAAAAH1bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAGABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABoG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAWBzdGJsAAAAvHN0c2QAAAAAAAAAAQAAAKxhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAGAANgBIAAAASAAAAAAAAAABDExhdmMgbGlieDI2NAAAAAAAAAAAAAAAAAAAAAAAAAAAGP//AAAAMmF2Y0MBQsAK/+EAGWdCwAqmERifmwEQAAADABAAAAMBQPEiYRgBAAZoyEIDksgAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAABCWgAAAAAAAAAYc3R0cwAAAAAAAAABAAAABgAABAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAABxzdHNjAAAAAAAAAAEAAAABAAAAAQAAAAEAAAAsc3RzegAAAAAAAAAAAAAABgAABHkAAAAbAAAAHQAAABoAAAAYAAAAFwAAAChzdGNvAAAAAAAAAAYAAAP7AAAJ1gAACqAAAAtwAAAMZQAADSwAAAA9dWR0YQAAADVtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAAhpbHN0AAAACGZyZWUAAAqubWRhdN4CAExhdmM2MS4xOS4xMDEAAlSiVRHLqfpxbOfn955kqK581kkRK1QxWJ6t1Xj3GexeimjLaRrWRx3A5Vx3Ovgexw3qPdrbeqGrMVWJsVZnrjPVmSrMdGxzVUZVKVSk0pNKTRJRJQMDfJvk3ybQwMDAwMDAwMDAwMbNgwMiRSyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy8AAAAJzBgX//2/cRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MTYgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MToweDEzMSBtZT11bWggc3VibWU9MTAgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0yNCBjaHJvbWFfbWU9MSB0cmVsbGlzPTIgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0yIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTEwIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NjAgcmM9Y3JmIG1idHJlZT0xIGNyZj00MC4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAB/mWIghP/h/SOigD8UP4XKlgUC0XhNz7B4bEAdkZp57l9pQ8NCo8vLd4HjCBBUFSGR2P+B8zEZTx/xmA9INMGgYgQLe8SFjEhY8P/8NRQPxXjQABAfiBm94kLESFj95/8Flxd4FAsERgU6FnvgEKtDIu2/4elPw2WL+fwMDMEgAJRS+Hq7iQ2MBOEmdS7/2l8OCohogX7vlsJpp4WDMIt08zrqZ37+P6Fw4KwAM7306pPsmquv14ZytVzaft/27g/CsyCsjt8SBM+n//BWIr4+mABQlkrvfCxEhY/6R9cIF6YpqO+lVNchILChgA0bcaVUsEtiaYcXZH/9UASWC1LwlEwkFhdbLK3L44o26j/gGAcFo2sFfLAWUEJQMVxtugb+gHQTEil2xu/8AOAHh1XNjaCt23YOAATBWAQbjBXQMFdEHQmAN/Q1GF0KAb7leOfUGj/zabQlcEDA4j0o/LdWvYfjgHDZ9uKHmwdahmcDCOPVTwsQorwVS/w/9hobPvjQAxAAEu5dbHjYcebEyA4h/40U+biv64cMGAwh4kwoM4YQEH5eYC39QbAI1zFYfFMA1gEBwAL0t4rjoTGDoTGUMP/YLBt8SAAICsQAITNq8jomFHRMfk3/hwV1Mv4YCqwMDHhUUEseA1fiAWaQwBXBWKYCghgAKWXxeXDYx4bGAESktrKc2S5slzZLl//T/+/x1cvXv//W/9/rri71+f/6v/z9+uNX1/T/+r/+Pt1rV8B29pMMgwMDAwMoGVPX6mK9hOLYEZGMRqIqNcVH0io+kVH01xFQb6a+MVCzm41PyRvSmAm1EZkUbIo3oo3olPRRAPPcougPPQGuhMVPPPPPP8ubgEa8RmlVlz9snjPzz/j2t5XNJqrltJWoDxxx8MUrd3dxBmpbX7y/ntwk7cHF/4+An39yGT4MPf3hGT4zDP7wh/4bGf3hGT4bDvvCMnx8DP76Af4+A776AfJaB76Af4bCffQB8ZuAT4xACxrKiVWgn/8nt+1pv/+34/9f51uSVeHHNwzqgAClt3iS3Z98QsOwJPAX9GSAVuTMNIODYv6GBgeREDAyN20jdA48Rc3Qam17moJLEIQ1UrQRAn+/BqYymARAOm4uYvLKb6d63c/98FaAxz5oJ2I6pliuL6NwAAAABdBmhwneAhvyneTrF9WPqZNhD/VvqVJ4ADqMREuRCDFh6d37//2+f/f/ykk3fG1NU9e0evYKVakGLDBnzzXjkfm37GSAGHjyQ9hNMtbZ7Nlt8bb3ZZdRbYb1g2bYrloRbiSIqQoSIyLKcAA7jEI8mJxnXT1lc6//u/b/7f5u5dS8lXVXzqr3xgRlx/cUUUbeB5t3P159+gkRRRRd0XKKLkQJxARdEdJSF2XPBMsSJCRiPJ58GzphB2Bm4b2PrIsPVYKSXTLuy4AAAAZQZoqDca8d1/+tKvpZfgkbu/IB/rzL6lSeADsMSWE8zpN+Kvuf/2ft/5f+VREuklXXfEd+cCaVhMImNujt0eu8zH5T++ZeoSEuiig1FFBqDUUUULdCwrA1q+ujoFf/Oy8HdHkZVVJ4MbgLRhY80Y72xzFsa1N5wDuMQkOUlCtNb9Vvmv/7Pv/5f+13ZbvWsqZ37Xnr4wITVlR8vl8seqfG/fvtxI+UXy+VWXirjsRsyxBBEUPzHNdqUrqnQDDKMblNEcUCtLjKR1FBQLcAAAAFkGaOwRxvrEq+uSr6mTXhT+sRcvqVJ4A7DEI1mJJtS+e8jn/+5z/9v3hqpJTLVmpSA8t1554ZCxOVzXCFK/XGUqAPChCl76PPQG83jLegeYzC1Kai1iOgntpzJD7eXDbGTpsMpZHQrD8qhnUmQlRKPM4AT4xAChbMgyYwUHAUE//91755rf/9zn/8/Z1tKRdSS0IDxdtevPc4hNfV79aDlqfzzn/W5WRuV69e/Zck6p5552gqdSl1g6ggA6p66n52vWvCeg0C1f+TJdnI9e97iG7n+2NDM/TTiUHkUwrV2MITm3jlddsOx6IaP8oSaVw5BwAAAAUQZpJAVxr1wUVVVWvx+u/61Xr8iIA7DEVg2VO95z37//H6f/p/71VxXXNypu/Hsn2++xk0tdXV1dWt6+52DRr16569ctcpemUp5meet1PTPHOXVA4pBhrPOSlOpVZAUIaz6JpFU+AAOoxCNZkSbVN5tvf/p9v/f/NkiU3qVffEb0H1ZOef1HQI0ieAFe2fkUfKp8AYpBgYGHhhYMSBhbNssutelGsiqUpcTSrXjRmPdtpRqSqlpF2toI9+oiuzVmbyN+AAAAAE0GaWUHcb6v9rY/UyKNeFtepVJ4BEDERLkKIkDxS+//Hr/2/mruWkkiX35OfYON6D/Y8cSXh3oo3L9U88GnhdcYtLKOrZF+3qK54u55dE9UWm+g6osWUdU/HueAAi7+eieqJ5iz3rI7Ch+Horrs3703Snt4BRDERRYSqzKb8eP341qSSWkklrSQEgxKVFykhk3ew9ED0WWfo3PORTtUc7Iuaejneiyz0bnkZZ2tzzkXM1Rz98XNPRueiyz9G55zLO1RzuRc09HO9F8p6NzyMs7W55yLg'
FAKE_GIF_XHR = (
    "window.XMLHttpRequest = class { constructor() { this.l = {}; this.upload = { addEventListener() {} }; this.status = 0; this.statusText = ''; this.response = null; this.responseType = ''; this.timeout = 0; } "
    "open(m, u) { this.u = u; } setRequestHeader() {} addEventListener(k, f) { (this.l[k] = this.l[k] || []).push(f); } "
    "getResponseHeader(h) { return h.toLowerCase() === 'content-type' && this.status === 200 ? 'video/mp4' : null; } abort() {} "
    "send() { setTimeout(() => { if (this.u.endsWith('/IMG_5649.MOV')) { this.status = 200; this.response = Uint8Array.from(atob('SMOKE'), (c) => c.charCodeAt(0)).buffer; } else { this.status = 404; this.statusText = 'Not Found'; } "
    "(this.l.load || []).forEach((f) => f()); }, 50); } }; "
    "anotherim.store.openChat('100200300@telegram.another.im')"
).replace('SMOKE', SMOKE_GIF)
GIF_ROW = f"{ROWS}.find((r) => r.message?.content?.attachments?.[0]?.kind === 'animation')"
GIF_VIDEO = f"{GIF_ROW}?.shadowRoot.querySelector('video.clip.animation')"


def gif_screens(width, theme):
    phone = ' phone' if width < 600 else ''
    day = ' day' if theme == 'day' else ''
    return (f'telegram gif{phone}{day}', width, 760, [
        FAKE_GIF_XHR,
        '',
        ('the GIF arrived as an animation, fetched by itself: a video in place', f"!!{GIF_VIDEO}"),
        ('it plays at once: not paused, the clock moves', f"(() => {{ const v = {GIF_VIDEO}; return !v.paused && v.currentTime > 0 && !v.error; }})()"),
        ('muted, inline, with no controls', f"(() => {{ const v = {GIF_VIDEO}; return v.muted && v.hasAttribute('playsinline') && !v.controls; }})()"),
        f"{GIF_VIDEO}.addEventListener('ended', () => {{ window.__gifEnds = (window.__gifEnds || 0) + 1; }})",
        ('and looping: past its end (0.6 s) it plays on from the start', f"(window.__gifEnds || 0) >= 1 && !{GIF_VIDEO}.paused && !{GIF_VIDEO}.error"),
        ('no play button, name, length or size: none of the video card', f"(() => {{ const r = {GIF_ROW}.shadowRoot; return !r.querySelector('.play, .clip-name, .clip-meta, .attachment, .gif-badge') && !r.textContent.includes('IMG_5649') && !/\\d+ KB/.test(r.textContent); }})()"),
        ('it keeps its shape (480x270) and stays inside its bubble and the window', f"(() => {{ const v = {GIF_VIDEO}.getBoundingClientRect(); const b = {GIF_ROW}.shadowRoot.querySelector('.bubble').getBoundingClientRect(); "
         "return v.width > 60 && Math.abs(v.height / v.width - 270 / 480) < 0.05 && v.left >= b.left - 0.5 && v.right <= b.right + 0.5 && v.right <= innerWidth; })()"),
        ('nothing scrolls sideways', "document.documentElement.scrollWidth <= innerWidth + 1"),
    ], '', None, theme)


for _w in (1100, 360):
    for _theme in ('night', 'day'):
        SCREENS.append(gif_screens(_w, _theme))
SCREENS.append(('album phone', 360, 900, [ALBUM_ROWS, *ALBUM_CHECKS]))

# The media bubbles keep their size (message-row.ts shotBox, clipBox; the
# user, 2026-10-02: "when we uploading file - the bubble is small but then it
# become bigger and it leads to unneccessary scroll up", and "video previews
# are broken ... just fix the ugliness. also encryption warning should be
# displayed"). A phone screenshot of ours, 1080x2400, as three rows draw it:
# the backend's row going up by path with only the 72x160 wire thumbnail and
# the upload's progress, the row reading it back with the thumbnail and the
# fetch's bar, and the sent row with the 144x320 copy. The three pictures and
# bubbles are one size, the bars over the pictures. Beside them two clips in
# the clear, one with no thumbnail and one upright: a tile in pixels, the play
# button round and inside it, the time under it, the open padlock beside it.
MEDIA_ROWS = (
    "const pic = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); "
    "g.fillStyle = '#3a7bd5'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffd166'; g.fillRect(0, 0, w, h / 8); return c.toDataURL('image/png'); }; "
    "const thumb = pic(72, 160); const copy = pic(144, 320); "
    "const box = document.createElement('div'); box.id = 'smoke-media'; "
    "box.style.cssText = 'position: fixed; left: 0; top: 0; width: 1100px; height: 720px; overflow: auto; z-index: 99; background: var(--background, #222); display: grid; grid-template-columns: repeat(6, 1fr); align-items: end'; "
    "const url = 'https://upload.another.im/a/shot.png'; "
    "const att = (over) => ({ type: 'image', url, name: 'shot.png', mime: 'image/png', size: 900000, path: '', thumb, thumb_width: 72, thumb_height: 160, ...over }); "
    "const m = (over) => ({ timestamp: 1, is_outgoing: true, from_jid: '', body: '', server_status: 'sent', edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, ...over }); "
    "const row = (span = 2) => { const r = document.createElement('aim-message-row'); r.style.gridColumn = `span ${span}`; return r; }; "
    "const up = row(); up.message = m({ server_status: 'uploading', content: { type: 'media', caption: '', attachments: [att({ url: '', path: '/keep/shot.png' })] } }); "
    "up.direct = { id: 1, message: 1, acc: 'ann@another.im', direction: 'upload', state: 'active', loaded: 3, total: 9, transport: 'http', peer: '', url: '', error: '' }; "
    "const back = row(); back.message = m({ content: { type: 'media', caption: '', attachments: [att({})] } }); "
    "back.transfers = { [url]: { state: 'active', loaded: 3, total: 9, src: '', width: 0, height: 0, error: '' } }; "
    "const sent = row(); sent.message = m({ content: { type: 'media', caption: '', attachments: [att({})] } }); "
    "sent.transfers = { [url]: { state: 'done', loaded: 9, total: 9, src: copy, width: 1080, height: 2400, error: '' } }; "
    "const clip = (over) => { const r = row(3); r.message = m({ is_outgoing: false, from_jid: 'sofia@another.im', content: { type: 'media', caption: '', attachments: [{ type: 'file', url: 'https://tg.another.im/f/IMG_4471.mp4', name: 'IMG_4471.mp4', mime: 'video/mp4', size: 3400000, duration: 14000, path: '', thumb: '', thumb_width: 0, thumb_height: 0, ...over }] } }); return r; }; "
    "box.append(up, back, sent, clip({}), clip({ name: 'a very long name of a clip recorded on a phone.mp4', thumb: pic(90, 160), thumb_width: 90, thumb_height: 160 })); "
    "document.body.append(box)"
)
MEDIA = "document.querySelectorAll('#smoke-media aim-message-row')"
SCREENS.append(('media bubbles', 1100, 720, [
    MEDIA_ROWS,
    ('going up, reading back and sent: one picture size', f"(() => {{ const r = [0, 1, 2].map((i) => {MEDIA}[i].shadowRoot.querySelector('img.shot').getBoundingClientRect()); return r.every((x) => Math.abs(x.width - r[2].width) < 0.5 && Math.abs(x.height - r[2].height) < 0.5) && r[2].height > 300; }})()"),
    ('and one bubble size', f"(() => {{ const b = [0, 1, 2].map((i) => {MEDIA}[i].shadowRoot.querySelector('.bubble').getBoundingClientRect()); return b.every((x) => Math.abs(x.width - b[2].width) < 0.5 && Math.abs(x.height - b[2].height) < 0.5); }})()"),
    ('the bars lie over the pictures', f"(() => {{ const i = {MEDIA}[1].shadowRoot.querySelector('img.shot').getBoundingClientRect(); const p = {MEDIA}[1].shadowRoot.querySelector('.shot-frame > progress').getBoundingClientRect(); return p.top >= i.top && p.bottom <= i.bottom && !{MEDIA}[1].shadowRoot.querySelector('.bubble > progress'); }})()"),
    ('a clip with no thumbnail is a 16:9 tile, not a sliver', f"(() => {{ const t = {MEDIA}[3].shadowRoot.querySelector('.clip').getBoundingClientRect(); return t.width >= 300 && Math.abs(t.height - t.width * 9 / 16) < 1.5; }})()"),
    ('its play button is round and inside it', f"(() => {{ for (const i of [3, 4]) {{ const s = {MEDIA}[i].shadowRoot; const t = s.querySelector('.clip').getBoundingClientRect(); const p = s.querySelector('.clip .play').getBoundingClientRect(); if (!(p.left >= t.left && p.right <= t.right && p.top >= t.top && p.bottom <= t.bottom && Math.abs(p.width - p.height) < 0.5 && getComputedStyle(s.querySelector('.clip .play')).borderRadius !== '0px')) return false; }} return true; }})()"),
    ('the name and the length sit inside the tile', f"(() => {{ for (const i of [3, 4]) {{ const s = {MEDIA}[i].shadowRoot; const t = s.querySelector('.clip').getBoundingClientRect(); for (const q of ['.clip-name', '.clip-meta']) {{ const r = s.querySelector(q).getBoundingClientRect(); if (r.left < t.left || r.right > t.right + 0.5 || r.top < t.top || r.bottom > t.bottom) return false; }} }} return true; }})()"),
    ('the time is under the tile, not over it', f"(() => {{ for (const i of [3, 4]) {{ const s = {MEDIA}[i].shadowRoot; if (s.querySelector('.meta').getBoundingClientRect().top < s.querySelector('.clip').getBoundingClientRect().bottom) return false; }} return true; }})()"),
    ('an upright clip is upright', f"(() => {{ const t = {MEDIA}[4].shadowRoot.querySelector('.clip').getBoundingClientRect(); return t.height > t.width && t.width >= 160; }})()"),
    # One mark rule for every message: a lock when encrypted, nothing in the clear (the user, 2026-10-12).
    ('a clip in the clear wears no padlock, as text in the clear does', f"!{MEDIA}[3].shadowRoot.querySelector('.meta .plain, .meta .omemo')"),
]))

# A picture already drawn is never drawn again (the user, 2026-10-25: "when
# open a chat (i tried chat with myself) - the attachment previews are in
# place. but then it blinks with blue for 0.5 sec and then shows again").
# A picture of ours goes to the chat with ourselves and is drawn there; the chat is
# left and opened again, and a probe watches the picture for a second from
# the open: one <img>, one src, its transfer never fetching again (what
# took the half second: the original read and decoded on every open), and
# once drawn never an unfinished image in its place. The
# chat list's row for it is the glyph and "Picture", no thumbnail, and
# every row keeps one height. The picture is larger than a row's 320-pixel
# copy, as a photograph is: a smaller one is its own copy and kept nowhere.
SELF_PIC = "location.origin + '/icons/icon-512.png'"
SELF_SEND = (
    "const c = document.createElement('canvas'); c.width = 72; c.height = 160; "
    "const g = c.getContext('2d'); g.fillStyle = '#c0392b'; g.fillRect(0, 0, 72, 160); "
    "anotherim.store.api.messageSendFile('ann@another.im', 'ann@another.im', "
    f"{{ url: {SELF_PIC}, name: 'self.png', mime: 'image/png', size: 4000, thumb: c.toDataURL('image/png'), thumbWidth: 72, thumbHeight: 160 }})"
)
SELF_PROBE = (
    f"const url = {SELF_PIC}; window.__probe = {{ els: [], srcs: [], states: [], blank: 0, seen: false, samples: 0, done: false }}; "
    # The cache answers in half a second, as the desktop's `file read
    # -path` of a photograph does: a picture read again shows in the probe.
    "const match = Cache.prototype.match; Cache.prototype.match = function (...a) { return new Promise((r) => setTimeout(r, 500)).then(() => match.apply(this, a)); }; "
    "const stop = anotherim.store.subscribe(() => { const s = anotherim.store.state.transfers[url]?.state || ''; if (s !== window.__probe.states.at(-1)) window.__probe.states.push(s); }); "
    f"const pic = () => {{ const r = {ROWS}.filter((x) => x.message?.content?.attachments?.[0]?.url === url).at(-1); return r ? r.shadowRoot.querySelector('img.shot, .shot--waiting') : null; }}; "
    "const t0 = performance.now(); "
    "const tick = () => { const p = window.__probe; const el = pic(); if (el) { p.samples++; if (el !== p.els.at(-1)) p.els.push(el); "
    "const src = el.tagName === 'IMG' ? el.getAttribute('src') || '' : ''; const drawn = !!src && el.complete && el.naturalWidth > 0; if (drawn) p.seen = true; else if (p.seen) p.blank++; "
    "if (src && src !== p.srcs.at(-1)) p.srcs.push(src); } "
    "if (performance.now() - t0 < 1000) setTimeout(tick, 4); else { p.done = true; stop(); Cache.prototype.match = match; } }; "
    "anotherim.store.openChat('ann@another.im'); tick()"
)
SELF_ROW = f"{LIST}.querySelector('li[data-jid=\"ann@another.im\"]')"
SCREENS.append(('saved messages picture', 1100, 720, [
    SELF_SEND,
    "anotherim.store.openChat('ann@another.im')",
    "void 0",
    "void 0",
    ('our picture is drawn in the chat with ourselves', f"{ROWS}.some((r) => {{ const i = r.shadowRoot.querySelector('img.shot'); return r.message?.content?.attachments?.[0]?.url === {SELF_PIC} && !!i && i.complete && i.naturalWidth > 0; }})"),
    OPEN_PAVEL,
    SELF_PROBE,
    "void 0",
    "void 0",
    "void 0",
    ('opened again, the picture is one element with one src from the first paint', "window.__probe.done && window.__probe.samples > 20 && window.__probe.els.length === 1 && window.__probe.srcs.length === 1 && window.__probe.els[0].tagName === 'IMG'"),
    ('nothing read or decoded again: its transfer is drawn from the kept thumbnail, never fetching', "window.__probe.states.length > 0 && !window.__probe.states.includes('active') && window.__probe.states.at(-1) === 'done'"),
    ('and once drawn, never an unfinished image in its place', "window.__probe.seen && window.__probe.blank === 0"),
    ('the chat list row is the glyph and "Picture", no thumbnail', f"(() => {{ const p = {SELF_ROW}.querySelector('.preview'); return !p.querySelector('img') && p.querySelector('.media svg')?.getAttribute('data-icon') === 'image' && p.textContent.replace(/\\s+/g, ' ').trim() === 'Me: Picture'; }})()"),
    ('every chat list row is one height', f"(() => {{ const h = [...{LIST}.querySelectorAll('li > button.row')].map((b) => b.getBoundingClientRect().height); return h.length >= 4 && Math.max(...h) - Math.min(...h) < 0.5; }})()"),
]))

# Stickers (the user, 2026-10-21: "stickers workflow should be redesigned.
# first of all interface is ugly", WhatsApp's Stickers page the model): the
# picker over the composer, its packs as their first sticker's picture and
# the clock of the ones sent; the Stickers page, the server's public packs
# (the mock's three, one held) as rows of five pictures with the round
# button; and a sticker Mira sent, whose tap opens its pack, not the
# media viewer. In Night and Day, the picker at phone width too.
STK_COMPOSER = f"{CHAT}.querySelector('aim-composer').shadowRoot"
STK_PICKER_EL = f"({CHAT}.querySelector('aim-sticker-picker') || {OVERLAYS}.querySelector('aim-sticker-picker'))"
STK_PICKER = f"{STK_PICKER_EL}.shadowRoot"
STK_PACK = sheet('aim-sticker-pack-sheet')
STK_PAGE = sheet('aim-sticker-packs-sheet')
STK_MIRA = f"{ROWS}.find((r) => r.message && r.message.sticker)"


def STK_INSIDE(box, root, sel):
    """JS: every box `sel` finds in the shadow root `root` sits inside the element `box`."""
    return (f"(() => {{ const pr = {box}.getBoundingClientRect(); const kids = [...{root}.querySelectorAll('{sel}')]; "
            "return kids.length > 0 && kids.every((el) => { const r = el.getBoundingClientRect(); "
            "return r.left >= pr.left - 1 && r.right <= pr.right + 1 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1; }); })()")


def sticker_screens(theme):
    suffix = f' {theme}'
    return [
        (f'sticker picker{suffix}', 1100, 720, [
            OPEN_PAVEL,
            # The delivery sheet the mock's first connection may open is not the picker's.
            "anotherim.store.ui.closeAll()",
            f"{STK_COMPOSER}.querySelector('.stickers').click()",
            "",
            ('the picker floats over the field, 400 by 420 at most', f"(() => {{ const r = {STK_PICKER_EL}.getBoundingClientRect(); return {STK_PICKER_EL}.hasAttribute('floating') && r.width <= 400.5 && r.width > 300 && r.height <= 420.5 && r.height > 300; }})()"),
            ('it opens at the bar\'s right end, over the stickers button', f"(() => {{ const p = {STK_PICKER_EL}.getBoundingClientRect(); const b = {STK_COMPOSER}.querySelector('.stickers').getBoundingClientRect(); return p.left <= b.left && p.right >= b.right - 0.5 && p.bottom <= b.top + 4.5; }})()"),
            ('a search field over the tabs', f"!!{STK_PICKER}.querySelector('.search input[type=search]')"),
            ('the held pack\'s tab is its first sticker, 28px, named by the pack', f"(() => {{ const t = {STK_PICKER}.querySelector('[role=tab].pack'); const i = t && t.querySelector('img'); return !!i && t.title === 'Signs' && Math.round(i.getBoundingClientRect().width) === 28 && i.naturalWidth > 0; }})()"),
            ('the pack\'s name over its grid of square 72px cells, every picture drawn', f"(() => {{ const h = {STK_PICKER}.querySelector('h3'); const c = [...{STK_PICKER}.querySelectorAll('.grid button')]; return h && h.textContent === 'Signs' && c.length === 5 && c.every((b) => {{ const r = b.getBoundingClientRect(); const i = b.querySelector('img'); return Math.abs(r.height - 72) < 0.5 && r.width >= 71.5 && i && i.naturalWidth > 0; }}); }})()"),
            ('the cells sit inside the picker', STK_INSIDE(STK_PICKER_EL, STK_PICKER, '.grid button')),
            f"{STK_PICKER}.querySelectorAll('.grid button')[2].click()",
            ('a tap sends it and puts the picker away', f"!{CHAT}.querySelector('aim-sticker-picker') && {ROWS}.some((r) => r.message && r.message.sticker && r.message.is_outgoing)"),
            "anotherim.store.ui.closeAll()",
            f"{STK_COMPOSER}.querySelector('.stickers').click()",
            "",
            ('opened again, the clock comes first and shows the one sent', f"(() => {{ const t = {STK_PICKER}.querySelectorAll('[role=tab]'); return t[0].classList.contains('recent') && t[0].getAttribute('aria-selected') === 'true' && {STK_PICKER}.querySelectorAll('.grid button').length === 1; }})()"),
            f"(() => {{ const i = {STK_PICKER}.querySelector('.search input'); i.value = 'yes'; i.dispatchEvent(new Event('input')); }})()",
            ('the search finds a sticker by its suggestion', f"{STK_PICKER}.querySelectorAll('.grid button').length === 1 && {STK_PICKER}.querySelector('.grid button').title === '\\u{{1f44d}}'"),
        ], '', None, theme),
        (f'sticker picker phone{suffix}', 380, 720, [
            OPEN_PAVEL,
            f"{STK_COMPOSER}.querySelector('.stickers').click()",
            "",
            ('on a phone the picker is the stickers sheet, the whole window wide', f"(() => {{ const p = {OVERLAYS}.querySelector('.sheet-slot[data-kind=stickers] aim-sticker-picker'); return !!p && Math.abs(p.getBoundingClientRect().width - innerWidth) < 1; }})()"),
            ('its cells sit inside it', STK_INSIDE(STK_PICKER_EL, STK_PICKER, '.grid button')),
        ], '', None, theme),
        (f'stickers page{suffix}', 1100, 720, [
            "anotherim.store.ui.open('sticker-packs', { acc: 'ann@another.im', tab: 'all' })",
            "",
            ('two tabs, All stickers picked', f"[...{STK_PAGE}.querySelectorAll('[role=tab]')].map((t) => t.textContent.trim() + ':' + t.getAttribute('aria-selected')).join() === 'All stickers:true,My stickers:false'"),
            ('the catalogue\'s three packs are rows', f"[...{STK_PAGE}.querySelectorAll('.pack .name')].map((n) => n.textContent).join() === 'Signs,Ducks,Cats'"),
            ('each with five 56px pictures, drawn', f"[...{STK_PAGE}.querySelectorAll('.pack')].every((r) => {{ const i = [...r.querySelectorAll('.thumbs img')]; return i.length === 5 && i.every((x) => x.naturalWidth > 0 && x.getBoundingClientRect().width <= 56.5); }})"),
            ('the name and the summary on one line', f"(() => {{ const r = {STK_PAGE}.querySelectorAll('.pack')[1]; const n = r.querySelector('.name').getBoundingClientRect(); const s = r.querySelector('.summary').getBoundingClientRect(); return s.left >= n.right && Math.abs(n.bottom - s.bottom) < 4; }})()"),
            ('the held pack wears the tick, the others the round download button at the right', f"(() => {{ const b = [...{STK_PAGE}.querySelectorAll('.pack .get')]; const r = b[1].getBoundingClientRect(); return b[0].classList.contains('held') && !!b[0].querySelector('svg[data-icon=check]') && !!b[1].querySelector('svg[data-icon=download]') && Math.abs(r.width - r.height) < 0.5 && getComputedStyle(b[1]).borderRadius === '50%'; }})()"),
            ('the rows and their buttons sit inside the sheet', STK_INSIDE(f"{STK_PAGE}.querySelector('aim-sheet').shadowRoot.querySelector('.card')", STK_PAGE, '.pack, .pack .get')),
            f"{STK_PAGE}.querySelectorAll('.pack .get')[1].click()",
            "",
            ('the arrow imports the pack: it wears the tick now', f"{STK_PAGE}.querySelectorAll('.pack .get')[1].classList.contains('held')"),
            f"{STK_PAGE}.querySelector('[data-tab=mine]').click()",
            ('My stickers: the two held packs and Create pack', f"[...{STK_PAGE}.querySelectorAll('.pack .name')].map((n) => n.textContent).join() === 'Signs,Ducks' && !!{STK_PAGE}.querySelector('.create')"),
        ], '', None, theme),
        # The time and the marks of a sticker on a pill of the accent over
        # the picture's bottom right, shown on hover (the user, 2026-10-25,
        # Telegram's sticker the model): hidden at rest; the shot holds it
        # shown, as the pointer would, by a style put into the row.
        (f'sticker time{suffix}', 1100, 720, [
            OPEN_PAVEL,
            "anotherim.store.ui.closeAll()",
            f"{STK_COMPOSER}.querySelector('.stickers').click()",
            "",
            f"{STK_PICKER}.querySelector('.grid button').click()",
            "",
            ('hidden at rest', f"(() => {{ const r = {ROWS}.filter((x) => x.message && x.message.sticker && x.message.is_outgoing).pop(); const m = r && r.shadowRoot.querySelector('.bubble--sticker .meta'); return !!m && getComputedStyle(m).opacity === (matchMedia('(hover: none)').matches ? '1' : '0'); }})()"),
            f"(() => {{ const r = {ROWS}.filter((x) => x.message && x.message.sticker && x.message.is_outgoing).pop(); const s = document.createElement('style'); s.textContent = '.bubble--sticker .meta {{ opacity: 1 !important; transition: none !important; }}'; r.shadowRoot.appendChild(s); r.scrollIntoView({{ block: 'center' }}); }})()",
            "",
            ('shown, it lies on the picture\'s bottom right corner, on the accent', f"(() => {{ const r = {ROWS}.filter((x) => x.message && x.message.sticker && x.message.is_outgoing).pop(); const i = r.shadowRoot.querySelector('img.shot--sticker').getBoundingClientRect(); const m = r.shadowRoot.querySelector('.bubble--sticker .meta'); const b = m.getBoundingClientRect(); return b.right <= i.right + 0.5 && b.bottom <= i.bottom + 0.5 && i.right - b.right < 10 && i.bottom - b.bottom < 10 && getComputedStyle(m).backgroundColor !== 'rgba(0, 0, 0, 0)'; }})()"),
        ], '', None, theme),
        (f'sticker pack sheet{suffix}', 1100, 720, [
            "anotherim.store.openChat('mira@example.org')",
            "anotherim.backend.notify('mock', 'sticker', {})",
            "",
            # The mock's pictures are data: URLs; a sticker the policy waits on is asked for as a tap would.
            f"(() => {{ const r = {STK_MIRA}; const a = r.message.content.attachments[0]; if (!r.shadowRoot.querySelector('img.shot--sticker')) anotherim.store.loadAttachment(a.url, a.mime); r.scrollIntoView({{ block: 'center' }}); }})()",
            ('Mira\'s sticker is drawn alone, no bubble, at most 192px', f"(() => {{ const i = {STK_MIRA}.shadowRoot.querySelector('img.shot--sticker'); const r = i && i.getBoundingClientRect(); return !!i && i.naturalWidth > 0 && r.width <= 192.5 && r.height <= 192.5; }})()"),
            f"{STK_MIRA}.shadowRoot.querySelector('img.shot--sticker').click()",
            "",
            ('the tap opens its pack, not the media viewer', f"!!{OVERLAYS}.querySelector('.sheet-slot[data-kind=sticker-pack]') && !{OVERLAYS}.querySelector('aim-media-viewer')"),
            ('the pack is named, counted and drawn as a grid', f"(() => {{ const h = {STK_PACK}.querySelector('aim-sheet').getAttribute('heading'); const c = [...{STK_PACK}.querySelectorAll('.grid .cell img')]; return h === 'Pond friends' && {STK_PACK}.querySelector('.count').textContent.includes('4') && c.length === 4 && c.every((i) => i.naturalWidth > 0); }})()"),
            ('one primary button: Add to my stickers', f"{STK_PACK}.querySelector('[slot=actions]').textContent.trim() === 'Add to my stickers'"),
            f"{STK_PACK}.querySelector('[slot=actions]').click()",
            "",
            ('added, the button says so', f"(() => {{ const b = {STK_PACK}.querySelector('[slot=actions]'); return b.textContent.trim() === 'Added' && b.disabled; }})()"),
            f"{STK_PACK}.querySelector('.more').click()",
            ('and the menu offers Open picture, Add stickers and Remove', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((x) => x.textContent); return t.length === 3 && t[0].includes('Open picture') && t[1].includes('Add stickers') && t[2].includes('Remove pack'); }})()"),
        ], '', None, theme),
    ]


SCREENS += sticker_screens('night') + sticker_screens('day')

# Stickers' own auto-download (the user, 2026-10-27: stickers did not
# auto-load at all, not even a contact's on another server): Settings, Chats
# has "Auto-download stickers from mutual contacts", one switch, on by default
# (2026-11-08: from contacts only, as pictures; no Everyone), right after
# Show stickers; Mira (a contact at example.org) sends one of her pack, whose
# pictures are on her own server (stickers.example.org), and it is drawn by
# itself, with no tap; her pack's pictures too.
SCREENS += [
    (f'settings chats stickers{suffix}', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'chats' })",
        # Behaviour's first row since 2026-11-22; Show stickers (how one is drawn) went to Appearance.
        ('Auto-download stickers from mutual contacts first on Behaviour, one switch, on; no Everyone, no choice of whose', f"(() => {{ const b = {PREFS}.querySelector('.card.chats .autofetch-stickers'); if (!b) return false; const row = b.closest('.row'); return !row.previousElementSibling && !{PREFS}.querySelector('.show-stickers') && b.getAttribute('role') === 'switch' && b.getAttribute('aria-checked') === 'true' && row.textContent.includes('Auto-download stickers from mutual contacts') && !{PREFS}.querySelector('.seg[data-group=\"autofetch-stickers\"], [data-value=\"everyone\"], [data-value=\"anyone\"]'); }})()"),
        f"{PREFS}.querySelector('.autofetch-stickers').scrollIntoView({{ block: 'center' }})",
    ], '&tray', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    (f'sticker from a contact on another server{suffix}', 1100, 720, [
        "anotherim.store.openChat('mira@example.org')",
        "anotherim.backend.notify('mock', 'sticker', {})",
        "",
        "",
        ('Mira is a contact on another server, her sticker on hers', f"(() => {{ const a = {STK_MIRA}.message.content.attachments[0]; return anotherim.store.state.roster.some((r) => r.jid === 'mira@example.org' && r.subscription === 'both') && a.url.startsWith('https://stickers.example.org/'); }})()"),
        ('drawn by itself, with no tap', f"(() => {{ const r = {STK_MIRA}; const a = r.message.content.attachments[0]; const i = r.shadowRoot.querySelector('img.shot--sticker'); return anotherim.store.state.transfers[a.url]?.state === 'done' && !!i && i.naturalWidth > 0; }})()"),
        f"{STK_MIRA}.scrollIntoView({{ block: 'center' }})",
    ], '', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    # A custom accent (the user, 2026-10-27): Custom… after the presets; a
    # colour from the system's chooser (here put into its input, as the
    # chooser does) in force at once, its words white or near-black by
    # contrast, in Day and Night.
    (f'settings appearance custom accent{suffix}', 1440, 960, [
        "anotherim.store.ui.open('preferences', { section: 'appearance' })",
        ('Custom… last among the accents, a ring of hues before a colour is chosen', f"(() => {{ const a = [...{PICKER}.querySelectorAll('.accent')]; const c = a.at(-1); return c.dataset.accent === 'custom' && c.getAttribute('aria-label') === 'Custom…' && !c.classList.contains('has-colour'); }})()"),
        f"(() => {{ const i = {PICKER}.querySelector('input.accent-input'); i.value = '#e0115f'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the colour picked is in force and Custom pressed', f"{PICKER}.querySelector('.accent[data-accent=\"custom\"]').getAttribute('aria-pressed') === 'true' && document.documentElement.style.getPropertyValue('--accent').trim() !== '' && localStorage.getItem('anotherim.accent.custom') === '#e0115f'"),
        ('its words white or near-black', "['#ffffff', '#111111'].includes(document.documentElement.style.getPropertyValue('--text-on-accent').trim())"),
        ('no preview', f"!{PICKER}.querySelector('.preview-frame, .preview')"),
    ], '&tray', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
] + [
    (f'settings appearance custom accent phone{suffix}', 360, 760, [
        "anotherim.store.ui.open('preferences', { section: 'appearance' })",
        f"(() => {{ const i = {PICKER}.querySelector('input.accent-input'); i.value = '#2e7d32'; i.dispatchEvent(new Event('input')); }})()",
        "",
        ('the ten accents in one row, inside the window', f"(() => {{ const a = [...{PICKER}.querySelectorAll('.accent')]; return a.length === 10 && new Set(a.map((x) => Math.round(x.getBoundingClientRect().top))).size === 1 && a.every((x) => x.getBoundingClientRect().right <= innerWidth - 16); }})()"),
    ], '', None, theme)
    for theme, suffix in (('night', ''), ('day', ' day'))
]

# The input bar as Telegram Desktop's (the user, 2026-10-25: "first of all
# remove rounding; second - put attachments button inside inputbar, as the
# stickers button; same for send message/voice button"): one flat strip in
# the bar's --surface, the paperclip at its far left, the words filling the
# middle, the stickers and the mic or Send at its right, no gaps between
# them, all 40px on the strip's bottom line. No border and no rounding on
# the words' box, focused or not (the old accent border blinked with the
# caret); the glyphs dim, Send the accent's plane on no fill. Empty, and
# with three lines typed, at desktop and phone width, in Night and Day.
BAR_ROOT = f"{CHAT}.querySelector('aim-composer').shadowRoot"
BAR_PARTS = (f"(() => {{ const r = {BAR_ROOT}; const g = (s) => r.querySelector(s).getBoundingClientRect(); "
             "const go = r.querySelector('.send') || r.querySelector('.mic'); "
             "return { a: g('.attach'), t: g('textarea'), s: g('.stickers'), b: go.getBoundingClientRect(), f: g('form'), h: r.host.getBoundingClientRect(), go }; })()")
BAR_ORDER = (f"(() => {{ const p = {BAR_PARTS}; const near = (x, y) => Math.abs(x - y) <= 1; "
             "return [...p.go.parentElement.children].filter((e) => e.matches('button, .words')).map((e) => e.matches('.words') ? 't' : e.classList[0]).join() === ['attach', 't', 'stickers', p.go.classList[0]].join() "
             "&& near(p.a.left, p.h.left + 8) && near(p.b.right, p.h.right - 8) "
             "&& near(p.t.left, p.a.right) && near(p.s.left, p.t.right) && near(p.b.left, p.s.right) "
             "&& [p.a, p.s, p.b].every((x) => near(x.bottom, p.t.bottom)) "
             "&& [p.a, p.s, p.b].every((x) => near(x.height, 40) && near(x.width, 40)); })()")
BAR_FLAT = (f"(() => {{ const r = {BAR_ROOT}; const t = r.querySelector('textarea'); const f = r.querySelector('form'); "
            "const probe = document.createElement('i'); probe.style.cssText = 'background: var(--surface)'; r.append(probe); "
            "const surface = getComputedStyle(probe).backgroundColor; probe.remove(); "
            "const flat = (e) => { const cs = getComputedStyle(e); return ['Top', 'Right', 'Bottom', 'Left'].every((k) => parseFloat(cs[`border${k}Width`]) === 0) "
            "&& ['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].every((k) => parseFloat(cs[`border${k}Radius`]) === 0) && (cs.outlineStyle === 'none' || cs.outlineWidth === '0px'); }; "
            "const clear = (e) => ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(e).backgroundColor); "
            "return !r.querySelector('.field') && flat(t) && flat(f) && clear(t) && clear(f) && getComputedStyle(r.host).backgroundColor === surface; })()")
BAR_DIM = (f"(() => {{ const r = {BAR_ROOT}; const go = r.querySelector('.send') || r.querySelector('.mic'); "
           "const probe = document.createElement('i'); probe.style.cssText = 'color: var(--text-dim); background: var(--accent)'; r.append(probe); "
           "const dim = getComputedStyle(probe).color; const accent = getComputedStyle(probe).backgroundColor; probe.remove(); "
           "const clear = (e) => ['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(e).backgroundColor); "
           "const want = go.matches('.send') ? accent : dim; "
           "return getComputedStyle(r.querySelector('.attach')).color === dim && getComputedStyle(r.querySelector('.stickers')).color === dim "
           "&& getComputedStyle(go).color === want && clear(go) && clear(r.querySelector('.attach')) && clear(r.querySelector('.stickers')) "
           "&& r.querySelector('.attach svg').dataset.icon === 'paperclip'; })()")
BAR_TYPE = f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); a.focus(); a.value = 'one line\\ntwo lines\\nand a third that runs on a little'; a.dispatchEvent(new Event('input')); }})()"
BAR_FOCUS = f"{BAR_ROOT}.querySelector('textarea').focus()"
# Nothing paints for the focus (the user's photo, 2026-10-25: the old pill's
# accent border came and went along its top edge with the caret): the
# border, outline, box-shadow and fill of the words' box, the strip and the
# bar are taken blurred, then again focused, and must be the same.
BAR_LOOK = (f"(() => {{ const r = {BAR_ROOT}; return JSON.stringify([r.querySelector('textarea'), r.querySelector('form'), r.host].map((e) => {{ "
            "const cs = getComputedStyle(e); return ['borderTop', 'borderRight', 'borderBottom', 'borderLeft', 'borderRadius', 'outlineStyle', 'outlineWidth', 'outlineColor', 'boxShadow', 'backgroundColor'].map((k) => cs[k]).join('|'); })); })()")
BAR_BLUR = f"(() => {{ {BAR_ROOT}.querySelector('textarea').blur(); window.__barBlurred = {BAR_LOOK}; }})()"
BAR_SAME = f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); return {BAR_ROOT}.activeElement === a && !!window.__barBlurred && {BAR_LOOK} === window.__barBlurred; }})()"


# libtacky 1.1.5's richer content (views/rows/*, the attach menu, captions;
# albums-captions-spec.md §5.4, content-spec.md §1-5, §7.5, §8-9): `mock
# content` puts one of each new row into the Telegram contact's chat -- a
# pin's service line, a venue, a live location, a contact card, a die, a
# poll and a closed one, a timer and a joined line, a hidden link and a
# spoiler, an album announced before its sources -- and each screen looks
# at a part of it, in Night and Day, at a desktop's width and a phone's.
CMP = f"{CHAT}.querySelector('aim-composer').shadowRoot"
CONTENT_OPEN = [
    "anotherim.backend.notify('mock', 'content', { bot: 1 })",
    f"anotherim.store.openChat('{TG_PEER}')",
    "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
    "void 0",
]
def ROW_WITH(sel):
    return f"{ROWS}.find((r) => r.shadowRoot.querySelector('{sel}'))"
def CARD_OF(tag):
    return f"{ROW_WITH(tag)}.shadowRoot.querySelector('{tag}')"
def INNER(tag):
    return f"{CARD_OF(tag)}.shadowRoot"
def INSIDE_BUBBLE(tag):
    return (f"(() => {{ const c = {CARD_OF(tag)}; const b = c.closest('.bubble').getBoundingClientRect(); const r = c.getBoundingClientRect(); "
            f"return r.width > 100 && r.left >= b.left - 0.5 && r.right <= b.right + 0.5 && c.shadowRoot.firstElementChild && [...c.shadowRoot.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= b.right + 0.5); }})()")
SERVICE = f"[...{CHAT}.querySelectorAll('aim-service-row')]"
CENTRED = (f"(() => {{ const s = {SERVICE}; const f = {CHAT}.querySelector('.feed').getBoundingClientRect(); "
           "return s.length >= 3 && s.every((x) => { const p = x.shadowRoot.querySelector('.pill').getBoundingClientRect(); return Math.abs((p.left + p.right) / 2 - (f.left + f.right) / 2) < 24 && p.right <= f.right; }); })()")
SHOW = lambda tag: f"{CARD_OF(tag)}.scrollIntoView({{ block: 'center' }})"


def content_screens(theme, width=1100):
    phone = ' phone' if width < 600 else ''
    return [
        (f'content place and contact {theme}{phone}', width, 720, CONTENT_OPEN + [
            SHOW('aim-location-card'),
            "",
            ('the venue: its name, address, coordinates and Open in maps', f"(() => {{ const c = {INNER('aim-location-card')}; return c.querySelector('.title').textContent === 'Town Hall Square' && !!c.querySelector('.address') && !!c.querySelector('.coords') && c.querySelector('a.open-maps').getAttribute('href').startsWith('https://www.openstreetmap.org/'); }})()"),
            ('no map drawn, no words beside the card', f"!{CARD_OF('aim-location-card')}.shadowRoot.querySelector('img, iframe') && !{ROW_WITH('aim-location-card')}.shadowRoot.querySelector('.body')"),
            ('the card is inside its bubble', INSIDE_BUBBLE('aim-location-card')),
            ('the live location says until when and when it moved', f"{ROWS}.some((r) => {{ const c = r.shadowRoot.querySelector('aim-location-card'); return c && /^Live until .+ · updated .+/.test(c.shadowRoot.querySelector('.live')?.textContent ?? ''); }})"),
            ('the contact card: its picture, name, address, phone, Message and Add contact', f"(() => {{ const c = {INNER('aim-contact-card')}; return !!c.querySelector('aim-avatar') && c.querySelector('.title').textContent === 'Jaan Tamm' && !!c.querySelector('.tel') && !!c.querySelector('button.message') && !!c.querySelector('button.add'); }})()"),
            ('the contact card is inside its bubble', INSIDE_BUBBLE('aim-contact-card')),
            # Message on a card of someone with no chat here opens a chat
            # with them, drawn by the card's name (#72).
            f"{INNER('aim-contact-card')}.querySelector('button.message').click()",
            "",
            "",
            ("Message opened the card's person's chat, not the empty screen", f"!{CHAT}.textContent.includes('Pick a conversation') && {CHAT}.querySelector('header .who .title > .name').textContent.trim() === 'Jaan Tamm' && anotherim.store.state.openChat !== '{TG_PEER}'"),
        ], '', None, theme),
        (f'content poll {theme}{phone}', width, 720, CONTENT_OPEN + [
            SHOW('aim-poll-card'),
            "",
            ('the poll asks: its question, three options to tick each with its emoji, Vote off until one is', f"(() => {{ const c = {INNER('aim-poll-card')}; return c.querySelector('.question').textContent === 'Lunch?' && c.querySelectorAll('button.option').length === 3 && c.querySelectorAll('button.option .emoji').length === 3 && c.querySelector('button.option .emoji').textContent === '\\u{{1F355}}' && c.querySelector('button.vote').disabled; }})()"),
            ('the poll is inside its bubble', INSIDE_BUBBLE('aim-poll-card')),
            ('the open poll says when it ends, dim, between the question and its kind', f"(() => {{ const c = {INNER('aim-poll-card')}; const e = c.querySelector('.question + .ends'); return !!e && /^Ends .+/.test(e.textContent) && e.nextElementSibling.classList.contains('kind') && getComputedStyle(e).color !== getComputedStyle(c.querySelector('.question')).color; }})()"),
            f"{INNER('aim-poll-card')}.querySelectorAll('button.option')[1].click()",
            f"{INNER('aim-poll-card')}.querySelector('button.vote').click()",
            "",
            ('voted: the results with bars, ours ticked, Retract vote', f"(() => {{ const c = {INNER('aim-poll-card')}; return c.querySelectorAll('.result .bar span').length === 3 && c.querySelector('.result.chosen .label').textContent.includes('Ramen') && !!c.querySelector('button.retract') && c.querySelector('.count').textContent === '4 votes' && /^Ends .+/.test(c.querySelector('.ends')?.textContent ?? ''); }})()"),
            ('the closed poll: final results, its description, each option with its emoji, no quiz marks', f"{ROWS}.some((r) => {{ const c = r.shadowRoot.querySelectorAll('aim-poll-card')[0]; return c && c.shadowRoot.querySelector('.kind')?.textContent === 'Final results' && !!c.shadowRoot.querySelector('.description') && c.shadowRoot.querySelectorAll('.result .emoji').length === 3 && !c.shadowRoot.querySelector('.correct, .solution') && !c.shadowRoot.querySelector('.ends'); }})"),
        ], '', None, theme),
        (f'content album and lines {theme}{phone}', width, 720, CONTENT_OPEN + [
            f"{CHAT}.querySelector('.scroll').scrollTop = 1e9",
            "",
            ('the service lines are centred notices, in our words', CENTRED),
            ('the pin line names what was pinned and is a button to it', f"{SERVICE}.some((x) => x.shadowRoot.querySelector('button.pill')?.textContent.includes('pinned “See you at 8'))"),
            ('the timer line words the period', f"{SERVICE}.some((x) => x.shadowRoot.textContent.includes('auto-delete after 1 day'))"),
            ('the album waits: two veiled tiles in a grid, the PDF under it, the caption last', f"(() => {{ const r = {ROW_WITH('.shot--pending')}.shadowRoot; const kids = [...r.querySelector('.bubble').children].map((k) => k.classList[0]); return r.querySelectorAll('.album .shot--pending').length === 2 && !!r.querySelector('.attachment--pending') && kids.indexOf('album') < kids.indexOf('attachment') && kids.indexOf('attachment') < kids.indexOf('body'); }})()"),
            ('the hidden link is a link over its words, the spoiler veiled', f"(() => {{ const r = {ROW_WITH('.spoiler')}.shadowRoot; return r.querySelector('a.link--hidden').textContent === 'the manual' && !r.querySelector('.spoiler').classList.contains('revealed') && getComputedStyle(r.querySelector('.spoiler')).filter.includes('blur'); }})()"),
            f"{ROW_WITH('.spoiler')}.shadowRoot.querySelector('.spoiler').click()",
            ('a tap shows the spoiler', f"{ROW_WITH('.spoiler')}.shadowRoot.querySelector('.spoiler').classList.contains('revealed')"),
            ('a share this app cannot open: its whole name and why, no Download, inside its bubble', f"(() => {{ const r = {ROW_WITH('.attachment--unreadable')}.shadowRoot; const c = r.querySelector('.attachment--unreadable'); const b = r.querySelector('.bubble').getBoundingClientRect(); const x = c.getBoundingClientRect(); const n = c.querySelector('.grow'); return n.textContent === 'minutes.pdf' && n.scrollWidth <= n.clientWidth && c.querySelector('.why').textContent === 'Encrypted in a way this app cannot open' && !c.querySelector('button') && x.left >= b.left - 0.5 && x.right <= b.right + 0.5 && x.right <= innerWidth; }})()"),
        ], '', None, theme),
        (f'attach menu {theme}{phone}', width, 720, CONTENT_OPEN + [
            f"{CMP}.querySelector('button.attach').dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, composed: true }}))",
            "",
            ('a right click on the paperclip opens File and Contact, no Poll, no Dice', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return ['File', 'Contact'].every((w) => t.some((x) => x.startsWith(w))) && !t.some((x) => x.startsWith('Poll') || x.startsWith('Dice')); }})()"),
            ('the menu is inside the window', f"(() => {{ const m = {OVERLAYS}.querySelector('.menu').getBoundingClientRect(); return m.left >= 0 && m.top >= 0 && m.right <= innerWidth + 0.5 && m.bottom <= innerHeight + 0.5; }})()"),
        ], '', None, theme),
        (f'bot profile {theme}{phone}', width, 720, CONTENT_OPEN + [
            f"anotherim.store.ui.open('contact-info', {{ acc: 'ann@another.im', jid: '{TG_PEER}' }})",
            "",
            "void 0",
            ('the Bot badge under the name', f"{CI}.querySelector('.chips .chip.bot')?.textContent === 'Bot'"),
            ('About, Phone, Birthday, Username and Website', f"['vcard-desc', 'vcard-tel', 'vcard-bday', 'vcard-username', 'vcard-url'].every((c) => !!{CI}.querySelector(`.fact.${{c}}`))"),
            ('every fact inside the card', f"[...{CI}.querySelectorAll('.fact.vcard')].every((f) => f.getBoundingClientRect().right <= f.closest('.card').getBoundingClientRect().right + 0.5)"),
            f"{CI}.querySelector('.tile.more').click()",
            "",
            ("More lists the gateway's commands for them", f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return ['Block', 'Refresh profile', 'Restart'].every((w) => t.includes(w)); }})()"),
        ], '', None, theme),
        (f'bot commands {theme}{phone}', width, 720, CONTENT_OPEN + [
            "void 0",
            "",
            ('the composer has the / button', f"!!{CMP}.querySelector('button.commands')"),
            f"(() => {{ const a = {CMP}.querySelector('textarea'); a.focus(); a.value = '/'; a.dispatchEvent(new Event('input')); }})()",
            "",
            ("\"/\" lists the bot's commands with what they do", f"(() => {{ const l = [...{CMP}.querySelectorAll('#command-picker li strong')].map((s) => s.textContent); return l.join() === '/start,/today,/week'; }})()"),
            ('the list is inside the window', f"(() => {{ const r = {CMP}.querySelector('#command-picker').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5; }})()"),
        ], '', None, theme),
        (f'send location {theme}{phone}', width, 720, CONTENT_OPEN + [
            f"anotherim.store.ui.open('send-location', {{ acc: 'ann@another.im', jid: '{TG_PEER}', fix: {{ lat: 59.43696, lon: 24.75353, accuracy: 18 }} }})",
            "",
            ('the fix as a card with its accuracy, a name and an address to add, Send on', f"(() => {{ const r = {sheet('aim-send-location')}; return r.querySelector('.coords').textContent === '59.43696, 24.75353' && r.querySelector('.fix').textContent.includes('18 m') && !!r.querySelector('input.name') && !!r.querySelector('input.address') && !r.querySelector('button.send').disabled; }})()"),
        ], '', None, theme),
    ]


SCREENS += content_screens('night') + content_screens('day') + content_screens('night', 380) + content_screens('day', 380)


# App 0.7.9 (x9): disappearing messages (XEP-0466), Block…'s spam box (XEP-0377)
# and Keep history on the server (XEP-0441), on the mock's `mock ephemeral`
# rows in Mira's chat.
MIRA = 'mira@example.org'
HEAD = f"{CHAT}.querySelector('header')"
IN_WINDOW = "(() => {{ const r = {}.getBoundingClientRect(); return r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5; }})()"


def x9_screens(theme, width=1100):
    phone = ' phone' if width < 600 else ''
    return [
        (f'x9 disappearing {theme}{phone}', width, 720, [
            f"anotherim.store.openChat('{MIRA}')",
            "",
            f"anotherim.backend.notify('mock', 'ephemeral', {{ jid: '{MIRA}', seconds: 86400 }})",
            "",
            f"{CHAT}.querySelector('.scroll').scrollTop = 1e9",
            "",
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",

            ('the header carries the timer under the name, as Signal writes it', f"{HEAD}.querySelector('.under .ephemeral-mark')?.textContent.trim() === '1d'"),
            ('the mark is inside the header', IN_WINDOW.format(f"{HEAD}.querySelector('.ephemeral-mark')")),
            ("the notice row says who set it and how long", f"{SERVICE}.some((x) => x.shadowRoot.textContent.includes('set messages to disappear after 1 day'))"),
            ('both disappearing rows carry the timer pie, their time left in its title', f"{ROWS}.filter((r) => {{ const m = r.shadowRoot.querySelector('.meta .ttl'); return m && m.title.startsWith('Disappearing message') && !!m.querySelector('svg.ttl-pie'); }}).length >= 2"),
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
            f"{HEAD}.querySelector('.tool[title=\"Conversation details\"]').click()",
            "",
            ('the chat menu says the timer in force', f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].some((b) => b.textContent.trim() === 'Disappearing messages: 1 day')"),
            f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Disappearing messages: 1 day').click()",
            "",
            ('the timers: Off and six lengths, 1 day ticked', f"(() => {{ const b = [...{OVERLAYS}.querySelectorAll('.menu button.item')]; return b.length === 7 && b[0].textContent.trim().startsWith('Off') && b.filter((x) => x.querySelector('.checked')).map((x) => x.textContent.trim()).join() === '1 day'; }})()"),
            ('the menu is inside the window', IN_WINDOW.format(f"{OVERLAYS}.querySelector('.menu')")),
        ], '', None, theme),
        (f'x9 block report {theme}{phone}', width, 720, [
            "void 0",
            "",
            "anotherim.store.openChat('lena@example.org')",
            "",
            f"{HEAD}.querySelector('.tool[title=\"Conversation details\"]').click()",
            "",
            ('a stranger\'s chat menu has Block…, no Report spam…', f"(() => {{ const t = [...{OVERLAYS}.querySelectorAll('.menu button.item')].map((b) => b.textContent.trim()); return t.includes('Block…') && !t.some((x) => /report/i.test(x)); }})()"),
            f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Block…').click()",
            "",
            ('Block… asks with Conversations\' box, off', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); const c = d?.querySelector('.option input[type=checkbox]'); return !!c && !c.checked && d.querySelector('.option .check-label').textContent.trim() === 'Report this XMPP address for spamming' && d.querySelector('button[type=submit]').textContent.trim() === 'Block'; }})()"),
            ('the dialog is inside the window', IN_WINDOW.format(f"{OVERLAYS}.querySelector('.dialog')")),
            ('everything in the dialog is inside its box', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); const r = d.getBoundingClientRect(); return [...d.querySelectorAll('h2, p, label, button')].every((e) => {{ const b = e.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 0.5; }}); }})()"),
            f"{OVERLAYS}.querySelector('.dialog .option input').click()",
            "",
            ('a click ticks it', f"{OVERLAYS}.querySelector('.dialog .option input').checked === true"),
            f"{OVERLAYS}.querySelector('.dialog .cancel').click()",
            "",
            "anotherim.store.openChat('pavel@another.im')",
            "",
            f"{HEAD}.querySelector('.tool[title=\"Conversation details\"]').click()",
            "",
            f"[...{OVERLAYS}.querySelectorAll('.menu button.item')].find((b) => b.textContent.trim() === 'Block…').click()",
            "",
            ('a contact\'s Block… has the box too, off, as Conversations has it', f"(() => {{ const c = {OVERLAYS}.querySelector('.dialog .option input[type=checkbox]'); return !!c && !c.checked; }})()"),
        ], '', None, theme),
        (f'x9 request decline {theme}{phone}', width, 720, [
            "void 0",
            "",
            "anotherim.store.openChat('lena@example.org')",
            "",
            ('the request bar has Decline and Accept, no Report', f"(() => {{ const r = {CHAT}.querySelector('aim-request-bar').shadowRoot; return !r.querySelector('button.report') && ['button.decline', 'button.accept'].every((q) => !!r.querySelector(q)); }})()"),
            ('its buttons are inside the window', f"[...{CHAT}.querySelector('aim-request-bar').shadowRoot.querySelectorAll('.buttons .btn')].every((b) => {{ const r = b.getBoundingClientRect(); return r.right <= innerWidth + 0.5 && r.left >= 0; }})"),
            f"{CHAT}.querySelector('aim-request-bar').shadowRoot.querySelector('button.decline').click()",
            "",
            ('Decline asks with the box, off', f"(() => {{ const d = {OVERLAYS}.querySelector('.dialog'); const c = d?.querySelector('.option input[type=checkbox]'); return !!c && !c.checked && d.querySelector('button[type=submit]').textContent.trim() === 'Decline' && d.querySelector('h2').textContent.toLowerCase().includes('lena'); }})()"),
            ('the dialog is inside the window', IN_WINDOW.format(f"{OVERLAYS}.querySelector('.dialog')")),
        ], '', None, theme),
        (f'x9 server history {theme}{phone}', width, 720, [
            "anotherim.store.ui.open('preferences', { section: 'privacy' })",
            "",
            "void 0",
            "",
            ('Keep history on the server: on, on the History card after Preserve complete history', f"(() => {{ const sw = {PREFS}.querySelector('.history .switch.server-history'); const rows = [...{PREFS}.querySelectorAll('.history .row')]; const i = rows.findIndex((r) => r.contains(sw)); return !!sw && sw.getAttribute('aria-checked') === 'true' && rows[i - 1].querySelector('.switch.preserve-history') !== null; }})()"),
            f"{PREFS}.querySelector('.history .switch.server-history').click()",
            "",
            ('a click turns it off', f"{PREFS}.querySelector('.history .switch.server-history').getAttribute('aria-checked') === 'false'"),
            f"{PREFS}.querySelector('.history .switch.server-history').scrollIntoView()",
        ], '', None, theme),
    ]


SCREENS += x9_screens('night') + x9_screens('day') + x9_screens('night', 360) + x9_screens('day', 360)


def composer_screens(theme):
    suffix = f' {theme}'
    out = []
    for label, width in (('', 1100), (' phone', 380)):
        out.append((f'composer{label}{suffix}', width, 720, [
            OPEN_PAVEL,
            "anotherim.store.ui.closeAll()",
            BAR_BLUR,
            BAR_FOCUS,
            "",
            ('focused, the box, the strip and the bar paint exactly as blurred', BAR_SAME),
            ('paperclip, words, stickers, mic: one strip, 8px from the edges, no gaps, 40px on one line', BAR_ORDER),
            ('the focused field has no border, no rounding and no fill, the strip is the bar\'s --surface', BAR_FLAT),
            ('the glyphs dim on no fill, the mic too', BAR_DIM),
        ], '', None, theme))
        out.append((f'composer typed{label}{suffix}', width, 720, [
            OPEN_PAVEL,
            "anotherim.store.ui.closeAll()",
            BAR_TYPE,
            "",
            ('three lines grow the field', f"{BAR_PARTS}.t.height >= 78"),
            ('and Send stands at the right, the buttons on the words\' bottom line', f"{BAR_ROOT}.querySelector('.send') && !{BAR_ROOT}.querySelector('.send').disabled && {BAR_ORDER}"),
            ('still flat while focused and typed in', BAR_FLAT),
            ('Send is the accent plane on no fill, the rest dim', BAR_DIM),
        ], '', None, theme))
        # The field is laid out of the strip's flow in a box (.words) that
        # #fit() sizes: past the cap (composerCap: eight lines or 40 % of the
        # page) the box stops and the field scrolls, and
        # emptied it is the 40px line again.
        out.append((f'composer long{label}{suffix}', width, 720, [
            OPEN_PAVEL,
            "anotherim.store.ui.closeAll()",
            f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); a.focus(); a.value = Array.from({{ length: 40 }}, (_, i) => `line ${{i + 1}}`).join('\\n'); a.dispatchEvent(new Event('input')); }})()",
            "",
            ('forty lines stop the field at the cap, eight lines or 40 % of the page, and it scrolls', f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); const h = a.getBoundingClientRect().height; "
             "return Math.abs(h - Math.min(8 * 20 + 20, Math.floor(innerHeight * 0.4))) <= 1 && a.classList.contains('scrolls') && a.scrollHeight > a.clientHeight + 400 && getComputedStyle(a).overflowY === 'auto'; })()"),
            ('the buttons stay on its bottom line', f"(() => {{ const p = {BAR_PARTS}; return [p.a, p.s, p.b].every((x) => Math.abs(x.bottom - p.t.bottom) <= 1); }})()"),
            f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); a.value = ''; a.dispatchEvent(new Event('input')); }})()",
            "",
            ('emptied, it is the 40px line again, no scroller', f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); return a.getBoundingClientRect().height === 40 && !a.classList.contains('scrolls') && a.scrollHeight === 40; }})()"),
            f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); a.value = Array.from({{ length: 40 }}, (_, i) => `line ${{i + 1}}`).join('\\n'); a.dispatchEvent(new Event('input')); a.scrollTop = a.scrollHeight; }})()",
            "",
        ], '', None, theme))
        # Recording, the bar stands in the strip in place of the words: the
        # strip (sized by #fit(), its layout contained) is its 40px line
        # whatever was typed, the lock hint over the mic where it stood
        # against the bar (the strip is its containing block now), and the
        # words come back at their height.
        out.append((f'composer recording{label}{suffix}', width, 720, [
            OPEN_PAVEL,
            "anotherim.store.ui.closeAll()",
            BAR_TYPE,
            "",
            "window.__barTyped = " + BAR_ROOT + ".querySelector('form').getBoundingClientRect().height",
            f"{BAR_ROOT}.host.rec = {{ since: Date.now(), level: 0, locked: false, lift: 0, kind: 'voice' }}",
            "",
            ('the strip is the recording bar\'s 40px line', f"(() => {{ const r = {BAR_ROOT}; const f = r.querySelector('form').getBoundingClientRect(); const b = r.querySelector('.recording').getBoundingClientRect(); "
             "return window.__barTyped >= 78 && f.height === 40 && b.top >= f.top - 0.5 && b.bottom <= f.bottom + 0.5 && r.querySelector('.words').hidden; })()"),
            ('the lock hint stands over the mic, gutter in from the bar\'s side and 60px over its bottom', f"(() => {{ const r = {BAR_ROOT}; const h = r.host.getBoundingClientRect(); const g = parseFloat(getComputedStyle(r.host).paddingRight); "
             "const l = r.querySelector('.lock-hint').getBoundingClientRect(); return Math.abs(l.right - (h.right - g)) <= 0.5 && Math.abs(l.bottom - (h.bottom - 60)) <= 0.5; })()"),
            f"{BAR_ROOT}.host.rec = null",
            "",
            ('done, the words are back at their height', f"(() => {{ const r = {BAR_ROOT}; return r.querySelector('form').getBoundingClientRect().height === window.__barTyped && r.querySelector('textarea').getBoundingClientRect().height === window.__barTyped; }})()"),
        ], '', None, theme))
        # Send and show (the final audit of 2026-10-27, M5): a typed link is
        # offered with Show preview, nothing read until it is tapped.
        offer_in = IN_WINDOW.format(BAR_ROOT + ".querySelector('.link-chip.offer .x')")
        out.append((f'composer link offer{label}{suffix}', width, 720, [
            OPEN_PAVEL,
            "anotherim.store.ui.closeAll(); anotherim.store.settings.set('link_previews', 'always')",
            "",
            f"(() => {{ const a = {BAR_ROOT}.querySelector('textarea'); a.focus(); a.value = 'the walk https://trails.example.org/lake-loop'; a.dispatchEvent(new Event('input')); }})()",
            "",
            ('the link is offered: its host, Show preview and the cross, inside the window', f"(() => {{ const c = {BAR_ROOT}.querySelector('.link-chip.offer'); return !!c && c.querySelector('strong').textContent === 'trails.example.org' && !!c.querySelector('.show') && !!c.querySelector('.x') && {offer_in}; }})()"),
            ('Show preview and the cross do not overlap the words', f"(() => {{ const c = {BAR_ROOT}.querySelector('.link-chip.offer'); const t = c.querySelector('.text').getBoundingClientRect(); const b = c.querySelector('.show').getBoundingClientRect(); const x = c.querySelector('.x').getBoundingClientRect(); return t.right <= b.left + 0.5 && b.right <= x.left + 0.5; }})()"),
            f"{BAR_ROOT}.querySelector('.link-chip.offer .show').click()",
            "",
            "",
            ('tapped, the preview read is the chip', f"(() => {{ const c = {BAR_ROOT}.querySelector('.link-chip'); return !!c && !c.classList.contains('offer') && c.textContent.includes('Lake loop'); }})()"),
            "anotherim.store.settings.set('link_previews', 'sender')",
        ], '', None, theme))
    return out


SCREENS += composer_screens('night') + composer_screens('day')

# The XML console's own window (`?view=xml-console`, console-window.ts):
# the console alone, fed over the BroadcastChannel its opener would answer
# on (state/xml-console-window.ts), which a step here stands in for -- the
# window is waiting for it to say the console is on.
CONSOLE = "document.querySelector('aim-xml-console[windowed]')"
CONSOLE_HOST = (
    "window.__smokeHost = new BroadcastChannel('anotherim.xml-console.smoke'); "
    "window.__smokeHost.postMessage({ t: 'state', enabled: true }); "
    "window.__smokeHost.postMessage({ t: 'event', e: { acc: 'ann@another.im', dir: 'in', xml: \"<message from='mira@another.im' to='ann@another.im'><body>Hi</body></message>\", bytes: 74, ts: Date.now() } }); "
    "window.__smokeHost.postMessage({ t: 'event', e: { acc: 'ann@another.im', dir: 'out', xml: '<r xmlns=\"urn:xmpp:sm:3\"/>', bytes: 26, ts: Date.now() } })"
)
SCREENS.append(('xml console window', 900, 640, [
    CONSOLE_HOST,
    ('the console is the page, with no sheet around it', f"!!{CONSOLE} && !{CONSOLE}.shadowRoot.querySelector('aim-sheet') && !document.querySelector('aim-app-shell')"),
    ('it fills the window', f"(() => {{ const r = {CONSOLE}.getBoundingClientRect(); return r.width >= innerWidth - 1 && r.height >= innerHeight - 1; }})()"),
    ('the elements its opener passed on are drawn', f"{CONSOLE}.shadowRoot.querySelectorAll('.entry').length === 2"),
    ('the traffic bar, the filter and the controls are there', f"['.traffic', '.filter', '.dir-filter', '.pause', '.clear', '.autoscroll'].every((s) => {CONSOLE}.shadowRoot.querySelector(s))"),
    ('no error: the opener answered', f"!{CONSOLE}.shadowRoot.querySelector('.error')"),
    ('its XML is selectable', f"{USER_SELECT}({CONSOLE}.shadowRoot.querySelector('pre')) === 'text'"),
    ('the log scrolls inside the window, not the page', f"document.scrollingElement.scrollHeight <= innerHeight + 1"),
], '&view=xml-console&acc=ann%40another.im&ch=smoke'))


# The system's face, the default on every platform (theme.css `--font`; the
# user, 2026-10-02: "I wish fonts to be beautiful and "system" in all
# platforms"). The desktop app's system face is GTK's gtk-font-name -- what
# the desktop's XSETTINGS or settings portal says, "Ubuntu 10" on Ubuntu --
# and WebKitGTK hands it to the page as -webkit-system-font, not as
# system-ui (theme.css says why). Broadway has no desktop to ask, so the
# screen sets gtk-font-name itself, to a face this machine has that is not
# fontconfig's default sans, and checks that the text the app draws is drawn
# in it: as wide as that face named outright, and not as the default sans.


def _gtk_face():
    """An installed face that is not fontconfig's default sans (what system-ui
    comes to), so a pass means gtk-font-name was followed, not that the
    fallback happened to be the same face. The build image has DejaVu alone,
    hence its serif and mono at the end."""
    def fc(*a):
        return subprocess.run(['fc-' + a[0], *a[1:]], capture_output=True, text=True).stdout
    names = {n.strip() for line in fc('list', ':', 'family').splitlines() for n in line.split(',')}
    default = fc('match', '-f', '%{family[0]}', 'sans-serif').strip()
    wanted = ('Ubuntu', 'Cantarell', 'Noto Sans', 'Liberation Sans', 'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono')
    return next((f for f in wanted if f in names and f != default), None), default


GTK_FACE, DEFAULT_SANS = _gtk_face()
_gtk_font_was = [None]


def _set_gtk_font():
    st = Gtk.Settings.get_default()
    _gtk_font_was[0] = st.get_property('gtk-font-name')
    st.set_property('gtk-font-name', f'{GTK_FACE} 11')


def _restore_gtk_font():
    Gtk.Settings.get_default().set_property('gtk-font-name', _gtk_font_was[0])


BUBBLE = f"{ROWS}.at(-1).shadowRoot.querySelector('.bubble')"
TOP_NAME = f"{CHAT}.querySelector('header .who .name')"
LIST_NAME = f"{LIST}.querySelector('li button.row .name')"


def drawn_like(family_js, face):
    """JS: a line set in the family list `family_js` evaluates to is exactly as
    wide as the same line in `face` -- the chain reaches that face."""
    return ("(() => { const w = (ff) => { const s = document.createElement('span'); "
            "s.style.cssText = 'position:absolute;white-space:nowrap;font-size:20px'; s.style.fontFamily = ff; "
            "s.textContent = 'Hamburgefonstiv quick brown fox 0123456789'; document.body.append(s); "
            f"const x = s.getBoundingClientRect().width; s.remove(); return x; }}; return Math.abs(w({family_js}) - w({json.dumps(json.dumps(face))})) < 0.01; }})()")


if GTK_FACE:
    SCREENS.append(('system font', 1100, 720, [
        _set_gtk_font,
        OPEN_PAVEL,
        ('a message, a chat list row and the top bar name -webkit-system-font first, then system-ui',
         f"[{BUBBLE}, {LIST_NAME}, {TOP_NAME}].every((el) => /^-webkit-system-font, \"?Segoe UI Variable Text\"?, system-ui,/.test(getComputedStyle(el).fontFamily))"),
        (f"a message is drawn in GTK's face ({GTK_FACE}), not in the default sans ({DEFAULT_SANS})",
         f"{drawn_like(f'getComputedStyle({BUBBLE}).fontFamily', GTK_FACE)} && !{drawn_like(f'getComputedStyle({BUBBLE}).fontFamily', DEFAULT_SANS)}"),
        ("so is a chat list row's name", drawn_like(f"getComputedStyle({LIST_NAME}).fontFamily", GTK_FACE)),
        ("so is the top bar's name", drawn_like(f"getComputedStyle({TOP_NAME}).fontFamily", GTK_FACE)),
        _restore_gtk_font,
    ]))
else:
    print(' --   system font: no face installed besides the default sans to tell apart; skipped')


# A room's people beside the chat, and a window too narrow for them (the
# user, 2026-10-16: "Then I open people in group chat and resize window it is
# overlaying the chat. At some point only contacts and people stays"): with
# no room for 380px of chat beside the column, the column steps out of the
# way (state/details.ts setRoom, app-shell.ts measuring) and the chat keeps
# its width; at 1300px it is there.
SHELL_ROOT = "document.querySelector('aim-app-shell').shadowRoot"
PEOPLE_BUTTON = f"{CHAT}.querySelector('header .tool.people')"
SCREENS += [
    ('people beside the chat', 1300, 720, [
        OPEN_ROOM,
        "",
        ('the column is up as the room opens', f"!!{SHELL_ROOT}.querySelector('aside.details')"),
        ('the chat keeps room beside it', f"{SHELL_ROOT}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
    ]),
    ('people in a narrow window', 900, 720, [
        OPEN_ROOM,
        f"{PEOPLE_BUTTON}.click()",
        ('the column stepped out of the way', f"!{SHELL_ROOT}.querySelector('aside.details')"),
        ('the chat is not a sliver', f"{SHELL_ROOT}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
    ]),
]

# A group call's invitation in a room (rows/call-invite-row.ts, the mock's
# mira call in tacky): a card with Decline and Join, inside the chat at a
# phone width too, naming the call room's server; Join asks, then puts us
# in it and the card offers Leave.
INVITE = f"{CHAT}.querySelector('aim-call-invite-row')"
INVITE_CARD = f"{INVITE}.shadowRoot.querySelector('.card')"


def invite_screens(theme):
    out = []
    for layout, w in (('desktop', 1100), ('phone', 360)):
        out.append((f'room group call {layout} {theme}', w, 720, [
            OPEN_ROOM,
            f"{INVITE}?.scrollIntoView({{block: 'center'}})",
            ('the invite is a card in the room', f"!!{INVITE_CARD} && {INVITE_CARD}.textContent.includes('Group call')"),
            ('with Decline and Join', f"[...{INVITE}.shadowRoot.querySelectorAll('button')].map((b) => b.dataset.action).join() === 'decline,join'"),
            ('the card is inside the chat, nothing scrolls sideways', f"(() => {{ const c = {INVITE_CARD}.getBoundingClientRect(); const v = {CHAT}.querySelector('.scroll'); const r = v.getBoundingClientRect(); return c.width > 0 && c.left >= r.left && c.right <= r.right + 1 && v.scrollWidth <= v.clientWidth + 1; }})()"),
            ('its buttons are a finger high, their words whole', f"[...{INVITE}.shadowRoot.querySelectorAll('button')].every((b) => b.getBoundingClientRect().height >= 36 && b.scrollWidth <= b.clientWidth + 1)"),
            ('the words do not run out of the card', f"(() => {{ const c = {INVITE_CARD}.getBoundingClientRect(); return [...{INVITE}.shadowRoot.querySelectorAll('.title, .status')].every((e) => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.right <= c.right + 1 && r.left >= c.left - 1; }}); }})()"),
            ('the card names the call room\'s server', f"{INVITE}.shadowRoot.querySelector('.where')?.textContent.includes('muc.')"),
            f"{INVITE}.shadowRoot.querySelector('button[data-action=join]').click()",
            ('Join asks first: the call room is not the group', f"!!{OVERLAYS}.querySelector('.dialog') && {OVERLAYS}.querySelector('.dialog').textContent.includes('Join this call?')"),
            f"{OVERLAYS}.querySelector('.dialog button[type=submit]').click()",
            ('Join puts us in the call, and the card offers Leave', f"[...{INVITE}.shadowRoot.querySelectorAll('button')].map((b) => b.dataset.action).join() === 'leave' && {INVITE_CARD}.textContent.includes('You are in this call')"),
        ], '', 100, theme))
    return out


for _theme in ('night', 'day'):
    SCREENS += invite_screens(_theme)

# A room invitation kept as a row (rows/room-invite-row.ts, the mock's
# direct one from Mira in her chat): a card naming the room, who invites
# and their line, with Decline and Join, inside the chat at a phone width
# too; Join (muc accept_invite) bookmarks the room and the card reads
# joined with no button (the user, 2026-11-10: the app sends one direct
# invitation, so it is answered where it lands).
ROOM_INVITE = f"{CHAT}.querySelector('aim-room-invite-row')"
ROOM_INVITE_CARD = f"{ROOM_INVITE}.shadowRoot.querySelector('.card')"


def room_invite_screens(theme):
    out = []
    for layout, w in (('desktop', 1100), ('phone', 360)):
        out.append((f'room invitation {layout} {theme}', w, 720, [
            "anotherim.store.openChat('mira@example.org')",
            f"{ROOM_INVITE}?.scrollIntoView({{block: 'center'}})",
            ('the invitation is a card in the chat', f"!!{ROOM_INVITE_CARD} && {ROOM_INVITE_CARD}.textContent.includes('Invitation to design@conference.another.im') && {ROOM_INVITE_CARD}.textContent.includes('The redesign crew')"),
            ('with Decline and Join', f"[...{ROOM_INVITE}.shadowRoot.querySelectorAll('button')].map((b) => b.dataset.action).join() === 'decline,join'"),
            ('the card is inside the chat, nothing scrolls sideways', f"(() => {{ const c = {ROOM_INVITE_CARD}.getBoundingClientRect(); const v = {CHAT}.querySelector('.scroll'); const r = v.getBoundingClientRect(); return c.width > 0 && c.left >= r.left && c.right <= r.right + 1 && v.scrollWidth <= v.clientWidth + 1; }})()"),
            ('its buttons are a finger high, their words whole', f"[...{ROOM_INVITE}.shadowRoot.querySelectorAll('button')].every((b) => b.getBoundingClientRect().height >= 36 && b.scrollWidth <= b.clientWidth + 1)"),
            ('the words do not run out of the card', f"(() => {{ const c = {ROOM_INVITE_CARD}.getBoundingClientRect(); return [...{ROOM_INVITE}.shadowRoot.querySelectorAll('.title, .status, .reason')].every((e) => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.right <= c.right + 1 && r.left >= c.left - 1; }}); }})()"),
            f"{ROOM_INVITE}.shadowRoot.querySelector('button[data-action=join]').click()",
            ('Join bookmarks the room: its row comes to the list', "anotherim.store.state.chats.some((c) => c.jid === 'design@conference.another.im?join' && c.groupchat)"),
            "anotherim.store.openChat('mira@example.org')",
            f"{ROOM_INVITE}?.scrollIntoView({{block: 'center'}})",
            ('the card reads joined, with no button', f"!!{ROOM_INVITE_CARD} && {ROOM_INVITE_CARD}.textContent.includes('You joined') && !{ROOM_INVITE}.shadowRoot.querySelector('button')"),
        ], '', 100, theme))
    return out


for _theme in ('night', 'day'):
    SCREENS += room_invite_screens(_theme)

# -- unified dialogs (0.7.x): the attached kinds (W2)
# The columns beside the chat as views/attached-columns.ts draws them from
# Ui's slots (state/ui.ts `attached`): at 1100x720 the details column
# (dialog_mode at Auto, 1100 wide) and the members column with its count, the
# console docked at the edge -- taking its share first, so the members step
# aside at this width -- and Esc putting the console away before the
# details column; at 360x720 the same openers give the full-window sheets
# and the console over the window, and nothing in the panes.
ESC = "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }))"
FULL_WINDOW = "((card) => { const r = card.getBoundingClientRect(); return r.left <= 0.5 && r.top <= 0.5 && Math.abs(r.right - innerWidth) <= 1 && Math.abs(r.bottom - innerHeight) <= 1; })"
NO_COLUMNS = f"!{SHELL}.querySelector('.panes aside') && !{SHELL}.querySelector('.panes > aim-column-divider')"
SCREENS += [
    ('attached details column', 1100, 720, [
        OPEN_PAVEL,
        f"{CHAT}.querySelector('header .who-button').click()",
        '',
        ('the contact page is the column at the right edge, 340 wide, no sheet', f"(() => {{ const a = {SHELL}.querySelector('aim-chat-view > aside.details'); const r = a.getBoundingClientRect(); return !!a.querySelector('aim-contact-info[inline]') && r.width === 340 && Math.abs(r.right - innerWidth) <= 1 && {OVERLAYS}.querySelectorAll('aim-sheet').length === 0; }})()"),
        ('the chat keeps its 380 beside it', f"{SHELL}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
        ('a column, not a dialog: no aria-modal', f"(() => {{ const c = {SHELL}.querySelector('aside.details aim-contact-info').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card'); return c.getAttribute('role') === 'complementary' && !c.hasAttribute('aria-modal'); }})()"),
        ESC,
        '',
        ('Esc puts the column away', f"!{SHELL}.querySelector('aside.details')"),
    ]),
    ('attached members column', 1100, 720, [
        OPEN_ROOM,
        '',
        ('the members column, 264 wide, at the right edge', f"(() => {{ const a = {SHELL}.querySelector('aim-chat-view > aside.details.members'); const r = a.getBoundingClientRect(); return !!a.querySelector('aim-muc-details[people][inline]') && r.width === 264 && Math.abs(r.right - innerWidth) <= 1; }})()"),
        ('the count beside its heading', f"(() => {{ const h = {SHELL}.querySelector('aside.details aim-muc-details').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('h2'); return h.querySelector('.heading-text').textContent === 'Members' && h.querySelector('.heading-count').textContent === '6'; }})()"),
        ('no sheet over it', f"{OVERLAYS}.querySelectorAll('aim-sheet').length === 0"),
    ]),
    ('attached console docked', 1100, 720, [
        OPEN_ROOM,
        *OPEN_XMLC,
        '',
        '',
        ('the console docks at the right edge, its narrowest or more', f"(() => {{ const c = {SHELL}.querySelector('.panes > aside.console').getBoundingClientRect(); return !!{XMLC_DOCKED} && Math.abs(c.right - innerWidth) <= 1 && c.width >= 320 && !{XMLC_OVER}; }})()"),
        ('taking its share first: the members step aside, the chat keeps its 380', f"!{SHELL}.querySelector('aside.details') && {SHELL}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
        ('its edge to drag before it', f"(() => {{ const d = {SHELL}.querySelector('.panes > aim-column-divider'); return !!d && d.nextElementSibling === {SHELL}.querySelector('aside.console'); }})()"),
        ESC,
        '',
        ('Esc puts the console away first, recording on, and the members come back', f"!{SHELL}.querySelector('aside.console') && !{SHELL}.querySelector('aim-xml-console') && !{XMLC_CHIP}.hidden && !!{SHELL}.querySelector('aside.details.members')"),
        ESC,
        '',
        ('then the members column', f"!{SHELL}.querySelector('aside.details') && !{XMLC_CHIP}.hidden"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
    ]),
    ('attached details phone', 360, 720, [
        "anotherim.store.settings.set('dialog_mode', 'attached')",
        OPEN_PAVEL,
        f"{CHAT}.querySelector('header .who-button').click()",
        '',
        ('the contact page is the full-window sheet, whatever the preference', f"({FULL_WINDOW})({OVERLAYS}.querySelector('aim-contact-info').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card'))"),
        ('nothing in the panes', NO_COLUMNS),
    ]),
    ('attached members phone', 360, 720, [
        OPEN_ROOM,
        '',
        ('a room opens with no column at phone width', NO_COLUMNS),
        f"{CHAT}.querySelector('header .tool.people').click()",
        '',
        ('the People button gives the full-window sheet, with its count', f"(() => {{ const s = {OVERLAYS}.querySelector('aim-muc-details[people]').shadowRoot.querySelector('aim-sheet'); return ({FULL_WINDOW})(s.shadowRoot.querySelector('.card')) && s.shadowRoot.querySelector('h2 .heading-count').textContent === '6'; }})()"),
        ('nothing in the panes', NO_COLUMNS),
    ]),
    ('attached console phone', 360, 720, [
        *OPEN_XMLC,
        '',
        ('the console over the whole window, not in the panes', f"!!{XMLC_OVER} && ({FULL_WINDOW})({XMLC_OVER}.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card')) && {NO_COLUMNS}"),
        ESC,
        '',
        ('Esc puts it away, recording on', f"!{XMLC_OVER} && !{XMLC_CHIP}.hidden"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
    ]),
]

# -- unified dialogs (0.8): Settings > Chats > "Where dialogs open" (W2)
# The user, 2026-10-27: "the mode depends on platform, resolution and
# settings we have"; design §3b, in 0.8.0-beta1 by the ruling of
# 2026-11-02, with that day's answers: under Auto the details, the members
# and the console keep 0.7's rule, beside the chat wherever they fit (the
# 1100 px threshold is the 0.8 companions'); the Android app is always
# Auto, a tablet keeping the columns and docking the console as a desktop
# does (the user's answer, 2026-11-02), a phone drawing it over the
# window. Auto at 1280 and 1080 puts the members, the contact page and the
# console beside the chat; at 900 there is no room for them; Beside the
# chat at 1080 the same, and Popups takes them off at once; Popups on a
# wide window keeps them over it; a phone's window has popups whatever the
# setting; an Android tablet (the shell's object faked once the page is
# up) has the members column with Popups stored and docks the console; an
# Android phone has the console over the window.
MEMBERS_COL = f"{SHELL}.querySelector('aim-chat-view > aside.details.members')"
PEOPLE_SHEET = f"{OVERLAYS}.querySelector('aim-muc-details[people]')"
CARD_OF = "((el) => el.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card'))"
# A card over the window rather than the whole window: a desktop popup.
CARD_POPUP = "((card) => { const r = card.getBoundingClientRect(); return r.width > 200 && r.width < innerWidth - 40 && r.left > 0; })"
DIALOG_MODE_ROW = f"{PREFS}.querySelector('.card.chat-look [data-group=\"dialog-mode\"]')"
SCREENS += [
    ('dialog mode setting', 1100, 720, [
        "anotherim.store.ui.open('preferences', { section: 'appearance' })",
        f"{DIALOG_MODE_ROW}.scrollIntoView()",
        ('"Where dialogs open" on Appearance: Auto, Popups, Beside the chat, Auto picked', f"(() => {{ const g = {DIALOG_MODE_ROW}; return !!g && [...g.querySelectorAll('button')].map((b) => b.textContent.trim()).join('|') === 'Auto|Popups|Beside the chat' && g.querySelector('[data-value=\"auto\"]').getAttribute('aria-checked') === 'true'; }})()"),
        ('the old details switch is gone', f"!{PREFS}.querySelector('.switch.details-pane') && !{PREFS}.querySelector('.switch.room-members')"),
        f"{DIALOG_MODE_ROW}.querySelector('[data-value=\"modal\"]').click()",
        '',
        ('Popups picked is stored', "anotherim.store.settings.get('dialog_mode') === 'modal'"),
    ]),
    ('dialog mode auto 1280', 1280, 720, [
        OPEN_ROOM,
        '',
        ('Auto on a wide window: a room opens with its members beside the chat', f"!!{MEMBERS_COL} && !{PEOPLE_SHEET}"),
        OPEN_PAVEL,
        f"{CHAT}.querySelector('header .who-button').click()",
        '',
        ('the contact page is the column, no sheet', f"!!{SHELL}.querySelector('aim-chat-view > aside.details aim-contact-info[inline]') && {OVERLAYS}.querySelectorAll('aim-sheet').length === 0"),
        *OPEN_XMLC,
        '',
        ('the console docks at the edge', f"!!{XMLC_DOCKED} && !{XMLC_OVER}"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
    ]),
    ('dialog mode auto 900', 900, 720, [
        OPEN_ROOM,
        '',
        ('Auto at 900: no room for a column beside the chat', NO_COLUMNS),
        f"{CHAT}.querySelector('header .tool.people').click()",
        '',
        ('the People button gives a popup card', f"!!{PEOPLE_SHEET} && ({CARD_POPUP})({CARD_OF}({PEOPLE_SHEET})) && {NO_COLUMNS}"),
        ESC,
        '',
        *OPEN_XMLC,
        '',
        ('the console over the window', f"!!{XMLC_OVER} && !{XMLC_DOCKED}"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
    ]),
    ('dialog mode auto 1080', 1080, 720, [
        OPEN_ROOM,
        '',
        ("Auto at 1080: the members beside the chat where they fit, as in 0.7", f"!!{MEMBERS_COL} && {SHELL}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
    ]),
    ('dialog mode android tablet', 1080, 720, [
        "window.AndroidShell = new Proxy({ pushStatus: () => '' }, { get: (t, k) => (k in t ? t[k] : () => '') })",
        "anotherim.store.settings.set('dialog_mode', 'modal')",
        OPEN_ROOM,
        '',
        ('a room opens with its members beside the chat, Popups stored or not', f"!!{MEMBERS_COL} && !{PEOPLE_SHEET}"),
        *OPEN_XMLC,
        '',
        ('the console docks at the edge as on a desktop (the user, 2026-11-02), taking its share first', f"(() => {{ const c = {SHELL}.querySelector('.panes > aside.console')?.getBoundingClientRect(); return !!{XMLC_DOCKED} && !{XMLC_OVER} && !!c && Math.abs(c.right - innerWidth) <= 1 && c.width >= 320 && {SHELL}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380; }})()"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
        'delete window.AndroidShell',
    ]),
    ('dialog mode android phone', 360, 720, [
        "window.AndroidShell = new Proxy({ pushStatus: () => '' }, { get: (t, k) => (k in t ? t[k] : () => '') })",
        OPEN_ROOM,
        '',
        ('an Android phone: no column', NO_COLUMNS),
        *OPEN_XMLC,
        '',
        ('the console over the whole window', f"!!{XMLC_OVER} && !{XMLC_DOCKED} && ({FULL_WINDOW})({XMLC_OVER}.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card'))"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
        'delete window.AndroidShell',
    ]),
    ('dialog mode beside 1080', 1080, 720, [
        "anotherim.store.settings.set('dialog_mode', 'attached')",
        OPEN_ROOM,
        '',
        ('Beside the chat at 1080: the members beside the chat where they fit', f"!!{MEMBERS_COL} && {SHELL}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
        OPEN_PAVEL,
        f"{CHAT}.querySelector('header .who-button').click()",
        '',
        ('the contact page is the column', f"!!{SHELL}.querySelector('aim-chat-view > aside.details aim-contact-info[inline]') && {OVERLAYS}.querySelectorAll('aim-sheet').length === 0"),
        "anotherim.store.settings.set('dialog_mode', 'modal')",
        '',
        ('switched to Popups, the column goes at once', NO_COLUMNS),
    ]),
    ('dialog mode popups', 1280, 720, [
        "anotherim.store.settings.set('dialog_mode', 'modal')",
        OPEN_ROOM,
        '',
        ('Popups: no column on a wide window', NO_COLUMNS),
        f"{CHAT}.querySelector('header .tool.people').click()",
        '',
        ('the People button gives a popup card', f"!!{PEOPLE_SHEET} && ({CARD_POPUP})({CARD_OF}({PEOPLE_SHEET}))"),
        ESC,
        '',
        OPEN_PAVEL,
        f"{CHAT}.querySelector('header .who-button').click()",
        '',
        ('the contact page is a popup', f"!!{OVERLAYS}.querySelector('aim-contact-info') && {NO_COLUMNS}"),
        ESC,
        '',
        *OPEN_XMLC,
        '',
        ('the console over the window', f"!!{XMLC_OVER} && !{XMLC_DOCKED}"),
        f"{XMLC_CHIP}.shadowRoot.querySelector('.stop').click()",
    ]),
    ('dialog mode phone', 360, 720, [
        "anotherim.store.settings.set('dialog_mode', 'attached')",
        OPEN_ROOM,
        '',
        ('a phone: no column, Beside the chat or not', NO_COLUMNS),
        f"{CHAT}.querySelector('header .tool.people').click()",
        '',
        ('the People button gives the full-window sheet', f"!!{PEOPLE_SHEET} && ({FULL_WINDOW})({CARD_OF}({PEOPLE_SHEET}))"),
    ]),
]


# -- unified dialogs (0.8): the companions beside the chat (W3)
# Design §3b's kinds that gain a column (the user, 2026-10-27: "all of these
# dialogs - can be in two modes -- default (modal popups) or attached (like
# the muc members or so on). and the mode depends on platform, resolution and
# settings we have"): at 1100x720 under Auto each opens in the right column
# (`aside.details.companion[data-kind]`), its own element inline at its
# column's width, at the window's edge, the chat keeping its 380, the focus
# in the column and Esc pressed there putting it away; at 900 (Auto under
# 1100) the same opener gives its sheet over the window; Popups gives the
# sheet at 1100; a phone the full window.
def COMPANION(kind):
    return f"{SHELL}.querySelector('aim-chat-view > aside.details.companion[data-kind=\"{kind}\"]')"


def COMPANION_SHEET(kind, tag):
    return f"{COMPANION(kind)}.querySelector('{tag}').shadowRoot.querySelector('aim-sheet')"


COMPANIONS = [
    # kind, element, props, column width
    ('contacts', 'aim-contacts-sheet', "{ acc: 'ann@another.im' }", 380),
    ('calls', 'aim-calls-sheet', "{ acc: 'ann@another.im' }", 340),
    ('media-browser', 'aim-media-browser', "{ acc: 'ann@another.im', jid: 'pavel@another.im', name: 'Pavel' }", 380),
    ('disco', 'aim-disco-browser', "{ acc: 'ann@another.im', jid: 'another.im' }", 380),
    ('server-info', 'aim-server-info', "{ acc: 'ann@another.im' }", 380),
    ('scheduled-messages', 'aim-scheduled-view', "{ acc: 'ann@another.im', jid: 'pavel@another.im' }", 340),
    ('threads', 'aim-threads-sheet', "{ acc: 'ann@another.im', chat: 'pavel@another.im' }", 340),
    ('encryption-info', 'aim-encryption-info', "{ acc: 'ann@another.im', jid: 'pavel@another.im' }", 380),
]


def companion_screens(kind, tag, props, width):
    sheet = COMPANION_SHEET(kind, tag)
    return [
        (f'companion {kind} beside the chat', 1100, 720, [
            OPEN_PAVEL,
            '',
            ('Auto puts it beside the chat', f"anotherim.store.ui.show('{kind}', {props}) === 'attached'"),
            '',
            (f'the column at the right edge, {width} wide, its element inline, no sheet over the window', f"(() => {{ const a = {COMPANION(kind)}; const r = a.getBoundingClientRect(); return !!a.querySelector('{tag}[inline]') && Math.abs(r.width - {width}) <= 1 && Math.abs(r.right - innerWidth) <= 1 && {OVERLAYS}.querySelectorAll('aim-sheet').length === 0; }})()"),
            ('a column, not a dialog: no scrim, no aria-modal, the full height', f"(() => {{ const s = {sheet}; const c = s.shadowRoot.querySelector('.card'); return s.inline && c.getAttribute('role') === 'complementary' && !c.hasAttribute('aria-modal') && getComputedStyle(s).position === 'static' && Math.abs(c.getBoundingClientRect().height - {COMPANION(kind)}.getBoundingClientRect().height) <= 1; }})()"),
            ('its body scrolls on its own, nothing sideways', f"(() => {{ const b = {sheet}.shadowRoot.querySelector('.body'); return getComputedStyle(b).overflowY === 'auto' && b.scrollWidth <= b.clientWidth + 1; }})()"),
            ('the chat keeps its 380 beside it', f"{SHELL}.querySelector('aim-chat-view').getBoundingClientRect().width >= 380"),
            ('the column has the focus', f"(() => {{ let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; const a = {COMPANION(kind)}; for (let n = e; n; n = n.parentNode ?? n.host) if (n === a) return true; return false; }})()"),
            f"{sheet}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Escape', bubbles: true, composed: true, cancelable: true }}))",
            '',
            ('Esc in the column puts it away', f"!{COMPANION(kind)} && anotherim.store.ui.state.attached.length === 0"),
        ]),
        (f'companion {kind} narrow window', 900, 720, [
            OPEN_PAVEL,
            '',
            ('under 1100, Auto gives the sheet', f"anotherim.store.ui.show('{kind}', {props}) === 'modal'"),
            '',
            ('over the window, nothing in the panes', f"!!{OVERLAYS}.querySelector('{tag}') && !{OVERLAYS}.querySelector('{tag}').hasAttribute('inline') && !{SHELL}.querySelector('aim-chat-view > aside.companion')"),
            "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        ]),
    ]


for _c in COMPANIONS:
    SCREENS += companion_screens(*_c)

SCREENS += [
    ('companion popups', 1100, 720, [
        "anotherim.store.settings.set('dialog_mode', 'modal')",
        OPEN_PAVEL,
        '',
        ('Popups: the Contacts window over the window, even at 1100', "anotherim.store.ui.show('contacts', { acc: 'ann@another.im' }) === 'modal'"),
        '',
        ('as its 560 card, nothing in the panes', f"Math.abs({OVERLAYS}.querySelector('aim-contacts-sheet').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card').getBoundingClientRect().width - 560) <= 1 && !{SHELL}.querySelector('aim-chat-view > aside.companion')"),
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "anotherim.store.settings.set('dialog_mode', 'auto')",
    ]),
    ('companion contacts page back', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.ui.show('contacts', { acc: 'ann@another.im' })",
        '',
        f"{COMPANION('contacts')}.querySelector('aim-contacts-sheet').push({{ kind: 'bookmark', jid: '' }})",
        '',
        ('a page of its own in the column', f"{COMPANION_SHEET('contacts', 'aim-contacts-sheet')}.dataset.page === 'bookmark'"),
        f"{COMPANION_SHEET('contacts', 'aim-contacts-sheet')}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Escape', bubbles: true, composed: true, cancelable: true }}))",
        '',
        ('Esc steps back to the list first, the column stays', f"!!{COMPANION('contacts')} && {COMPANION_SHEET('contacts', 'aim-contacts-sheet')}.dataset.page === 'contacts'"),
        f"{COMPANION_SHEET('contacts', 'aim-contacts-sheet')}.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Escape', bubbles: true, composed: true, cancelable: true }}))",
        '',
        ('then the column goes', f"!{COMPANION('contacts')}"),
    ]),
    ('companion contacts pick stays', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.ui.show('contacts', { acc: 'ann@another.im' })",
        '',
        f"{COMPANION('contacts')}.querySelector('aim-contacts-sheet').shadowRoot.querySelector('.entry.contact[data-jid=\"reed@example.net\"] button.open').click()",
        '',
        ('a contact opened from the column leaves the column standing', f"!!{COMPANION('contacts')} && anotherim.store.state.openChat === 'reed@example.net'"),
    ]),
    # A companion moving between its column and the popup keeps its element,
    # so its state (audit 2026-11-02 UI3-4): the bookmark editor's page and
    # its fields as typed, service discovery's path.
    # Drawn over the window from the right column's place, which is in the
    # chat view (PR #105): at phone width with the list in front, the
    # view gives way to the list and the companion stays on screen.
    ('companion over the list at phone width', 600, 720, [
        "anotherim.store.ui.attach('contacts', { acc: 'ann@another.im' })",
        '',
        ('its card is on screen over the list', f"(() => {{ const c = {SHELL}.querySelector('.attached-over aim-contacts-sheet')?.shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card'); const r = c?.getBoundingClientRect(); return !!r && r.width > 100 && r.height > 100 && !!{SHELL}.elementFromPoint(r.left + r.width / 2, r.top + 20)?.closest('.attached-over'); }})()"),
        ('the list keeps the window under it', f"{SHELL}.querySelector('aim-chat-list').getBoundingClientRect().width === innerWidth"),
        "anotherim.store.ui.detach('details')",
        '',
        ('and goes with it, the chat view out of sight again', f"getComputedStyle({SHELL}.querySelector('aim-chat-view')).display === 'none'"),
    ]),
    ('companion keeps its state over the window', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.ui.show('contacts', { acc: 'ann@another.im' })",
        '',
        f"{COMPANION('contacts')}.querySelector('aim-contacts-sheet').push({{ kind: 'bookmark', jid: '' }})",
        '',
        f"(() => {{ const i = {COMPANION('contacts')}.querySelector('aim-contacts-sheet').shadowRoot.querySelector('input'); if (i) i.value = 'typed here'; }})()",
        "anotherim.store.settings.set('dialog_mode', 'modal')",
        '',
        ('Popups: over the window, still on the bookmark editor, the field as typed', f"(() => {{ const e = {SHELL}.querySelector('.attached-over aim-contacts-sheet'); const i = e?.shadowRoot.querySelector('input'); return !!e && !e.hasAttribute('inline') && e.page === 'bookmark' && (!i || i.value === 'typed here') && !{COMPANION('contacts')}; }})()"),
        ('drawn as its card over the window', f"(() => {{ const c = {SHELL}.querySelector('.attached-over aim-contacts-sheet').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card'); const r = c.getBoundingClientRect(); return Math.abs(r.width - 560) <= 1 && r.left > 0 && r.right < innerWidth; }})()"),
        "anotherim.store.settings.set('dialog_mode', 'auto')",
        '',
        ('back beside the chat, the same page', f"(() => {{ const e = {COMPANION('contacts')}?.querySelector('aim-contacts-sheet'); return !!e && e.hasAttribute('inline') && e.page === 'bookmark'; }})()"),
        "anotherim.store.ui.detach('details')",
        "anotherim.store.ui.show('disco', { acc: 'ann@another.im', jid: 'another.im' })",
        '',
        f"{COMPANION('disco')}.querySelector('aim-disco-browser').path = [{{ jid: 'another.im', node: '', name: '' }}, {{ jid: 'conference.another.im', node: '', name: '' }}]",
        "anotherim.store.settings.set('dialog_mode', 'modal')",
        '',
        ('service discovery over the window keeps its path', f"{SHELL}.querySelector('.attached-over aim-disco-browser')?.path.length === 2"),
        "anotherim.store.settings.set('dialog_mode', 'auto')",
        '',
        ('and beside the chat again', f"{COMPANION('disco')}?.querySelector('aim-disco-browser').path.length === 2"),
        "anotherim.store.ui.detach('details')",
    ]),
    # A chat-bound companion goes with its chat (audit 2026-11-02 U4-4, UI3-2).
    ('companion of one chat goes with it', 1100, 720, [
        OPEN_PAVEL,
        "anotherim.store.ui.show('scheduled-messages', { acc: 'ann@another.im', jid: 'pavel@another.im' })",
        '',
        ('beside the chat, its heading names the chat', f"(() => {{ const h = {COMPANION_SHEET('scheduled-messages', 'aim-scheduled-view')}.getAttribute('heading'); return h.startsWith('Scheduled messages — '); }})()"),
        "anotherim.store.openChat('reed@example.net')",
        '',
        ('another chat opened: the column is gone', f"!{COMPANION('scheduled-messages')} && anotherim.store.ui.state.attached.length === 0"),
    ]),
    ('companion contacts phone', 360, 720, [
        "anotherim.store.settings.set('dialog_mode', 'attached')",
        ('Beside the chat still gives a phone the sheet', "anotherim.store.ui.show('contacts', { acc: 'ann@another.im' }) === 'modal'"),
        '',
        ('the full window, nothing in the panes', f"({FULL_WINDOW})({OVERLAYS}.querySelector('aim-contacts-sheet').shadowRoot.querySelector('aim-sheet').shadowRoot.querySelector('.card')) && {NO_COLUMNS}"),
        "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()",
        "anotherim.store.settings.set('dialog_mode', 'auto')",
    ]),
]


def check(name, ok, detail=''):
    global failures
    _counts['ok' if ok else 'fail'] += 1
    print(f"{' ok ' if ok else 'FAIL'}  {name}{f' -- {detail}' if detail else ''}")
    if not ok:
        failures += 1


# -- waiting for the page rather than for the clock --------------------------------
#
# The screens used to sleep: 1.5s once the shell was up, 600ms after every
# action and 50ms after every check -- most of a run's time. They now keep
# that schedule as a virtual clock instead of sleeping it: every setTimeout
# the page makes is stamped with the virtual time it would have fired at
# (the step's virtual time, or the timer's it was made in, plus its delay),
# and before a step runs every timer the old schedule had fired by then must
# have fired here too. That is what the old sleeps were for (the mock answers
# on setTimeout, its connection comes up in a chain of them, the app
# debounces on them), so the screens see the same order of things, only
# without the dead time between. After an action the page must also be
# quiet: no fetch in flight, no finite animation or transition running, the
# fonts loaded, and two frames drawn. No wait outlasts the old schedule: once
# a screen's real time reaches its virtual time, it goes on as the sleep did.
# A check is then read until it holds, for at most SMOKE_CHECK_MS (3s), and
# fails with what it last said; the closing probe likewise until it finds
# nothing wrong. GTK's own settings (a callable step) still get a fixed
# 600ms: the page hears of them through WebKit, nothing it could wait on.
CHECK_MS = int(os.environ.get('SMOKE_CHECK_MS') or 3000)
DEBUG = bool(os.environ.get('SMOKE_DEBUG'))
IDLE_JS = r"""
(() => {
    const pending = new Map();
    let fetches = 0, frames = 0, seen = -1, current = null, asked = false;
    window.__smokeV = 0;
    // Frames counted only while waited for: a requestAnimationFrame loop
    // left running starves a canvas's captureStream of frames here (the
    // call screens' fake cameras never started).
    const ask = () => { if (!asked) { asked = true; requestAnimationFrame(() => { asked = false; frames++; }); } };
    const st = window.setTimeout, ct = window.clearTimeout;
    window.setTimeout = function (fn, ms, ...rest) {
        if (typeof fn !== 'function') return st.call(window, fn, ms, ...rest);
        const due = (current ?? window.__smokeV) + Math.max(0, Number(ms) || 0);
        const id = st.call(window, function () {
            pending.delete(id);
            current = due;
            try { return fn.apply(this, arguments); } finally {
                // And for what its promises go on to start.
                queueMicrotask(() => queueMicrotask(() => { if (current === due) current = null; }));
            }
        }, ms, ...rest);
        pending.set(id, due);
        return id;
    };
    window.clearTimeout = function (id) { pending.delete(id); return ct.call(window, id); };
    const f = window.fetch;
    if (f) window.fetch = function () {
        fetches++;
        const p = f.apply(this, arguments);
        const done = () => { fetches--; };
        p.then(done, done);
        return p;
    };
    const finite = (a) => { try { return a.playState === 'running' && a.effect && Number.isFinite(a.effect.getComputedTiming().endTime); } catch (e) { return false; } };
    // What still has to happen before virtual time `v`; with `full`, the
    // page's own quiet too (fetches, animations, fonts, two frames).
    window.__smokeBusy = (v, full, fresh) => {
        const why = [];
        if (fresh) seen = -1;
        const due = [...pending.values()].filter((t) => t <= v);
        if (due.length) why.push('timers ' + due.map((t) => Math.round(t)).join(','));
        if (full) {
            if (fetches > 0) why.push('fetch ' + fetches);
            if (document.getAnimations && document.getAnimations().some(finite)) why.push('animation');
            if (document.fonts && document.fonts.status !== 'loaded') why.push('fonts');
            if (why.length) seen = -1;
            else if (seen < 0) { seen = frames; why.push('frame'); ask(); }
            else if (frames < seen + 2) { why.push('frame'); ask(); }
        }
        return why.join('; ');
    };
})();
"""


# Long messages (the user, 2026-10-29: "some servers have stanza limit ...
# split a message or attach as text"): past 32 KB Send asks in the shared
# dialog -- Send as a text file first and the default, Split into N
# messages, Cancel -- every button on a phone's screen, and Cancel keeps
# the words; a row the server's limit refused (the mock's 256 KiB, as
# libtacky's) offers the same two ways in place of Retry.
LONG_WORDS = "'Long text. '.repeat(4000)"
LONG_COMPOSER = f"{CHAT}.querySelector('aim-composer').shadowRoot"
LONG_DLG = f"{OVERLAYS}.querySelector('.dialog')"
LONG_TYPE = f"(() => {{ const a = {LONG_COMPOSER}.querySelector('textarea'); a.focus(); a.value = {LONG_WORDS}; a.dispatchEvent(new Event('input')); }})()"
LONG_ASKED = ('Send asks: Long message, its size, the text file first and the default, the split with its count, Cancel',
              f"(() => {{ const d = {LONG_DLG}; if (!d) return false; const b = [...d.querySelectorAll('.buttons button')]; "
              "return d.querySelector('h2').textContent.trim() === 'Long message' && d.textContent.includes('This message is long (43 KB).') "
              "&& b.map((x) => x.textContent.trim()).join('|') === 'Cancel|Split into 3 messages|Send as a text file' && b.at(-1).type === 'submit'; })()")
LONG_FITS = ('the dialog and each of its buttons inside the window',
             f"(() => {{ const d = {LONG_DLG}.getBoundingClientRect(); return d.left >= 0 && d.right <= innerWidth + 0.5 && d.bottom <= innerHeight + 0.5 "
             f"&& [...{LONG_DLG}.querySelectorAll('.buttons button')].every((x) => {{ const r = x.getBoundingClientRect(); return r.width > 0 && r.left >= d.left - 0.5 && r.right <= d.right + 0.5 && x.scrollWidth <= x.clientWidth + 1; }}); }})()")


def long_message_screens(theme):
    out = []
    for w, h, tag in ((360, 720, ' phone'), (1100, 720, '')):
        out.append((f'long message{tag} {theme}', w, h, [
            OPEN_PAVEL,
            '',
            LONG_TYPE,
            f"{LONG_COMPOSER}.querySelector('.send').click()",
            LONG_ASKED,
            LONG_FITS,
            f"{LONG_DLG}.querySelector('.buttons .cancel').click()",
            ('Cancel keeps the words in the field, nothing sent', f"!{LONG_DLG} && {LONG_COMPOSER}.querySelector('textarea').value.length === 44000 && !{ROWS}.some((r) => r.message?.is_outgoing && (r.message.content?.body ?? '').includes('Long text. Long text.'))"),
            f"{LONG_COMPOSER}.querySelector('.send').click()",
            LONG_ASKED,
            f"{LONG_DLG}.querySelector('.buttons .alternate').click()",
            ('Split sent three numbered parts in order and emptied the field', f"(() => {{ const b = {ROWS}.filter((r) => r.message?.is_outgoing && / \\(\\d\\/3\\)$/.test(r.message.content?.body ?? '')).map((r) => r.message.content.body); "
             f"return b.length === 3 && b.every((x, i) => x.endsWith(` (${{i + 1}}/3)`) && new TextEncoder().encode(x).length <= 16384) && {LONG_COMPOSER}.querySelector('textarea').value === ''; }})()"),
        ], '', None, theme))
    out.append((f'long message refused phone {theme}', 360, 720, [
        OPEN_PAVEL,
        '',
        "anotherim.store.send('Refused words. '.repeat(20000))",
        ('the refused row says why and offers the two ways, no Retry', f"(() => {{ const r = {ROWS}.filter((x) => x.message?.fail_reason === 'too-large').at(-1); const l = r?.shadowRoot.querySelector('.failed-line.too-long'); "
         "return !!l && l.querySelector('.why').textContent.trim() === 'Too long for your server' && [...l.querySelectorAll('button')].map((b) => b.textContent.trim()).join('|') === 'Send as a text file|Split into 19 messages'; })()"),
        ('its buttons inside the bubble’s column at a phone’s width', f"(() => {{ const r = {ROWS}.filter((x) => x.message?.fail_reason === 'too-large').at(-1); return [...r.shadowRoot.querySelectorAll('.failed-line button')].every((b) => {{ const x = b.getBoundingClientRect(); return x.left >= 0 && x.right <= innerWidth + 0.5; }}); }})()"),
        f"{ROWS}.filter((x) => x.message?.fail_reason === 'too-large').at(-1).shadowRoot.querySelector('.long-split').click()",
        ('Split sent the words again in nineteen parts', f"{ROWS}.filter((r) => r.message?.is_outgoing && / \\(\\d+\\/19\\)$/.test(r.message.content?.body ?? '') && r.message.server_status !== 'failed').length === 19"),
    ], '', None, theme))
    return out


SCREENS += long_message_screens('night') + long_message_screens('day')


def _probe_clean(text, name):
    try:
        p = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return False
    return (p.get('dpr') == 1 and not p['bad'] and all(i['ok'] for i in p['imgs'])
            and (p['icons'] > 0 or name.startswith('storage gate loading'))
            and not p['overflow'] and not p['pageScrollsSideways'])


def forget_storage():
    """Empties what the pages stored (localStorage, IndexedDB, caches), so
    what one screen leaves there (a scale, a hint dismissed) never reaches
    the next -- whichever screen a worker happens to run next."""
    done = []
    WebKit2.WebContext.get_default().get_website_data_manager().clear(
        WebKit2.WebsiteDataTypes.ALL, 0, None, lambda m, res: done.append(m.clear_finish(res)))
    end = time.monotonic() + 10
    while not done and time.monotonic() < end:
        GLib.MainContext.default().iteration(True)


MOCK_DAY_TZ_JS = ("window.__ANOTHERIM_MOCK_TZ__ = (() => { "
                  "const day = (z) => { const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: '2-digit', hourCycle: 'h23' }).format(new Date())); return h >= 8 && h < 20; }; "
                  "return { 'pavel@another.im': ['Europe/Tallinn', 'America/New_York', 'Asia/Tokyo'].find(day) || 'Europe/Tallinn' }; })();")


def run_screen(name, width, height, steps, query='', scale=None, theme=None):
    """Runs one screen in a fresh window and WebView; returns the seconds it
    spent waiting for the page to settle."""
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(width, height)
    view = WebKit2.WebView()
    ucm = view.get_user_content_manager()
    ucm.add_script(WebKit2.UserScript(
        IDLE_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    if lang:
        ucm.add_script(WebKit2.UserScript(
            f"try {{ localStorage.setItem('anotherim.language', {json.dumps(lang)}) }} catch (e) {{}}",
            WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    if scale:
        ucm.add_script(WebKit2.UserScript(
            f"try {{ localStorage.setItem('anotherim.scale', '{scale}') }} catch (e) {{}}",
            WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    # The theme the screen is drawn in: its own when it names one, else
    # Night picked by hand -- the screens were written for Night, the default
    # until the app followed the system (2026-10-12) -- so no screen depends
    # on the container's light or dark and one screen's pick never carries
    # into the next.
    # The accent is the theme's own at every start; a screen that shows
    # another picks it in a step, so it never carries into the next screen.
    # And the delivery step that a device's first connection opens
    # (delivery.ts, watchFirstRun) is taken as seen: with the storage
    # emptied for every screen each would be a first run, where it used to
    # cover only the list's first screen and stand in front of none other
    # (it took the keyboard focus from "list header" when that ran first).
    # Pavel's card names a zone where it is day by the wall clock now
    # (Tallinn when it is, else New York or Tokyo, 08:00-19:59 there): at
    # night there his chat would carry the local-time hint (r14,
    # views/local-time-hint.ts) and every screen of it would change with
    # the hour the smoke runs at. The screen that shows the hint says night
    # itself (mock.vcardChanged's tz).
    ucm.add_script(WebKit2.UserScript(
        MOCK_DAY_TZ_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    ucm.add_script(WebKit2.UserScript(
        f"try {{ localStorage.setItem('anotherim.theme', '{theme or 'night'}'); localStorage.removeItem('anotherim.accent'); localStorage.removeItem('anotherim.accent.custom'); localStorage.setItem('anotherim.delivery.seen', '1') }} catch (e) {{}}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    results = {}
    waited = [0.0]
    # load-changed can report FINISHED more than once for one page (a
    # service-worker or a hash change), and a timer must not touch the view
    # once the screen is over: both used to abort the process.
    started = [False]
    alive = [True]

    def later(ms, fn, *a):
        def fire():
            if alive[0]:
                fn(*a)
            return False
        GLib.timeout_add(ms, fire)

    def evaluate(js, then):
        def done(v, res):
            if not alive[0]:
                return
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    # The old schedule: virtual milliseconds since the shell came up, and the
    # real moment it did.
    clock = {'v': 0, 'start': None}

    def settle(v, full, then):
        """then() once everything the old schedule had done by virtual time
        v has happened (and, `full`, the page is quiet), or once the real
        time catches up with v."""
        t0 = time.monotonic()
        deadline = clock['start'] + v / 1000
        fresh = ['true']

        def look():
            evaluate(f"window.__smokeBusy ? __smokeBusy({v}, {'true' if full else 'false'}, {fresh[0]}) : ''", seen)
            fresh[0] = 'false'

        first = [None]

        def seen(why):
            now = time.monotonic()
            if first[0] is None:
                first[0] = why
            if why == '' or now >= deadline:
                waited[0] += now - t0
                if DEBUG:
                    print(f'settle {name} @{v}: {(now - t0) * 1000:.0f}ms{" GAVE UP: " + why if why else ""}; first: {first[0]}', file=sys.stderr)
                then()
            else:
                later(8, look)
        if not full and time.monotonic() >= deadline:
            then()
            return
        look()

    queue = list(steps)

    def next_step():
        if not queue:
            settle(clock['v'], True, lambda: probe(time.monotonic()))
            return
        step = queue.pop(0)
        if callable(step):
            # A step on this side of the page: the GTK settings a desktop
            # would give. The page hears of it through WebKit, not through
            # anything it is waiting on, so this one keeps its fixed 600ms.
            step()
            clock['v'] += 600
            later(600, next_step)
            return
        if lang and not isinstance(step, tuple) and ('textContent' in step or '[title=' in step or '[aria-label=' in step):
            # An action that finds its button by its English caption cannot run
            # in another language; the rest of the screen depends on it.
            print(f' --   {name}: the remaining steps find a button by its English caption; skipped under --lang {lang}')
            queue.clear()
            later(0, next_step)
            return
        if isinstance(step, tuple):
            label, js = step
            if lang and ('.includes(' in js or 'textContent' in js):
                print(f' --   {name}: {label} (reads English; skipped under --lang {lang})')
                later(0, next_step)
                return

            def run_check():
                t0 = time.monotonic()

                def read(v):
                    if v == 'true' or (time.monotonic() - t0) * 1000 >= CHECK_MS:
                        check(f'{name}: {label}', v == 'true', '' if v in ('true', 'false') else v)
                        clock['v'] += 50
                        next_step()
                    else:
                        later(25, evaluate, f'String(!!({js}))', read)
                evaluate(f'String(!!({js}))', read)
            settle(clock['v'], False, run_check)
        else:
            v = clock['v']
            clock['v'] += 600
            evaluate(f'window.__smokeV = {v}; (() => {{ {step}; return "" }})()', lambda _: settle(clock['v'], True, next_step))

    def probe(t0):
        def read(text):
            if _probe_clean(text, name) or (time.monotonic() - t0) * 1000 >= CHECK_MS:
                probed(text)
            else:
                later(50, evaluate, PROBE, read)
        evaluate(PROBE, read)

    def probed(text):
        results['probe'] = text
        if shots:
            view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, shot)
        else:
            loop.quit()

    def shot(v, res):
        v.get_snapshot_finish(res).write_to_png(str(shots / f"{name.replace(' ', '-')}.png"))
        loop.quit()

    def poll_shell():
        # The app's shell, or the XML console's own window, which is
        # the console alone (console-window.ts).
        evaluate("String(!!document.querySelector('aim-app-shell, aim-xml-console[windowed]'))", shell_up)

    tries = [0]

    def shell_up(v):
        if v == 'true' or tries[0] > 100:
            clock['start'] = time.monotonic()
            clock['v'] = 1500
            settle(1500, True, next_step)
        else:
            tries[0] += 1
            later(100, poll_shell)

    def loaded(v, ev):
        if ev == WebKit2.LoadEvent.FINISHED and not started[0]:
            started[0] = True
            # Boot is two stages (main.ts awaits the language pack, then
            # imports boot.js), so wait for the shell to exist before the
            # clock starts: the mock connects 400ms after that and answers
            # avatars 30ms after a mark.
            poll_shell()

    view.connect('load-changed', loaded)
    # (With the view made: asked of a context with no view yet, WebKit
    # crashes.)
    forget_storage()
    view.load_uri(base + query)
    GLib.timeout_add(int(os.environ.get('SMOKE_SCREEN_MS') or 60000), loop.quit)
    loop.run()
    alive[0] = False
    win.destroy()
    # The WebView and every closure over it, freed here and now, on the main
    # thread, while there is still a main loop to finish their teardown in.
    del view
    del win
    gc.collect()
    while GLib.MainContext.default().pending():
        GLib.MainContext.default().iteration(False)

    try:
        p = json.loads(results.get('probe', '{}'))
    except json.JSONDecodeError:
        check(f'{name}: the probe ran', False, results.get('probe', ''))
        return waited[0]
    check(f'{name}: sane pixel ratio', p.get('dpr') == 1, str(p.get('dpr')))
    check(f'{name}: every element has a real size', not p['bad'], '; '.join(p['bad'][:5]))
    bad_imgs = [i['src'] for i in p['imgs'] if not i['ok']]
    check(f"{name}: every image decoded ({len(p['imgs'])})", not bad_imgs, ', '.join(bad_imgs))
    # The plain wait draws a spinner and a word, and no icon, on purpose.
    check(f"{name}: icons drawn ({p['icons']})", p['icons'] > 0 or name.startswith('storage gate loading'))
    check(f'{name}: no inline ellipsis', not p['overflow'], '; '.join(p['overflow'][:3]))
    check(f'{name}: the page does not scroll sideways', not p['pageScrollsSideways'])
    return waited[0]


try:
    # SMOKE_ONLY="chat list,room" runs those screens alone: a minute, not ten,
    # when one screen is being worked on.
    if os.environ.get('SMOKE_ONLY'):
        wanted = os.environ['SMOKE_ONLY'].split(',')
        missing = [w for w in wanted if w not in {x[0] for x in SCREENS}]
        if missing:
            sys.exit(f"SMOKE_ONLY names no screen called {', '.join(repr(m) for m in missing)}")
        SCREENS = [x for x in SCREENS if x[0] in wanted]
    if WORKER is not None:
        # One of the dispatcher's: say what there is, then run the screens
        # it names, one index a line, until it closes the pipe.
        print('@@screens ' + json.dumps([[s[0], len(s[3])] for s in SCREENS]), flush=True)
        for line in sys.stdin:
            i = int(line)
            t0 = time.monotonic()
            waited = run_screen(*SCREENS[i])
            print(f'@@done {i} {time.monotonic() - t0:.3f} {waited:.3f}', flush=True)
    else:
        started = time.monotonic()
        stats = {}
        for i, s in enumerate(SCREENS):
            t0 = time.monotonic()
            waited = run_screen(*s)
            stats[i] = (time.monotonic() - t0, waited)
finally:
    server.shutdown()
    stop_broadway()

if WORKER is not None:
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0)
# Straight out, without GTK's and WebKit's teardown: that has aborted after
# the last check (a core dump at exit) and made a run with every check green
# look like a failure. Everything this run had to say is printed already.
summarise([s[0] for s in SCREENS], stats, time.monotonic() - started, 1, [])
