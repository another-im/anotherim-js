#!/usr/bin/env python3
"""Time the page under an account catch-up, in WebKitGTK (the Tauri engine).

The user, 2026-10-30, after a day offline: "the sync takes long time and
took many CPU" -- the shell at 123 % and WebKitWebProcess at 91 %. This
loads the mock build (`make build-mock`) in WebKit2GTK 4.1 as
tools/smoke-webkit.py does, opens a chat, and plays the mock's
`catchupBurst` (ui/src/protocol/mock/catchup.ts): pages of 250 archived
results' frames at a real walk's pace, into a list of ~40 chats. Measured:

- the page's main thread: a MessageChannel loop that never yields for
  long, and every gap over 2 ms between its turns counted as busy (script,
  style, layout -- whatever held the thread), per page and in all;
- the web process's CPU (every thread, from /proc), over the same span.

    python3 tools/bench-catchup-webkit.py [build/ui-mock]
    BENCH_MODES="archive,archive+console,live" BENCH_PAGES=10 ...

Each mode runs in a fresh view; the numbers go to stdout, one line each.
Nothing is asserted: a benchmark, not a check.
"""
import gc
import http.server
import json
import os
import pathlib
import socket
import subprocess
import sys
import threading
import time
import atexit

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
PAGES = int(os.environ.get('BENCH_PAGES') or 10)
GAP = int(os.environ.get('BENCH_GAP') or 1450)
CHATS = int(os.environ.get('BENCH_CHATS') or 40)
MODES = (os.environ.get('BENCH_MODES') or 'idle,archive,archive+console,live').split(',')
OPEN = os.environ.get('BENCH_OPEN') or 'pavel@another.im'


def free_display() -> int:
    for n in range(60, 120):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')


display = free_display()
broadway = subprocess.Popen(['broadwayd', f':{display}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
atexit.register(broadway.kill)
for _ in range(100):
    with socket.socket() as s:
        if s.connect_ex(('127.0.0.1', 8080 + display)) == 0:
            break
    time.sleep(0.1)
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
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock&quiet'

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
# As tools/smoke-webkit.py: no collection off the main thread, where a
# finalised WebView aborts WebKit; collected after each run instead.
gc.disable()
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

PROBE = r"""
(() => {
    const P = window.__probe = { busy: [], last: performance.now(), on: true };
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
        const now = performance.now();
        if (now - P.last > 2) P.busy.push([P.last, now]);
        P.last = now;
        if (P.on) ch.port2.postMessage(0);
    };
    ch.port2.postMessage(0);
    return '';
})()
"""

REPORT = r"""
(() => {
    const P = window.__probe, B = window.__burst;
    P.on = false;
    const span = (a, b) => P.busy.reduce((s, [x, y]) => s + Math.max(0, Math.min(y, b) - Math.max(x, a)), 0);
    const marks = B.marks;
    const pages = marks.map((t, i) => span(t, i + 1 < marks.length ? marks[i + 1] : B.ended));
    const longest = P.busy.reduce((m, [x, y]) => Math.max(m, y - x), 0);
    return JSON.stringify({ frames: B.frames, pages, during: span(B.started, B.ended), after: span(B.ended, performance.now()),
                            longest, wall: B.ended - B.started, cost: B.cost, chats: anotherim.store.state.chats.length });
})()
"""


def web_process_ticks() -> int:
    """utime+stime, in clock ticks, of every WebKitWebProcess under this process."""
    me = os.getpid()
    total = 0
    for pid in os.listdir('/proc'):
        if not pid.isdigit():
            continue
        try:
            stat = open(f'/proc/{pid}/stat').read()
        except OSError:
            continue
        name = stat[stat.index('(') + 1:stat.rindex(')')]
        rest = stat[stat.rindex(')') + 2:].split()
        ppid = int(rest[1])
        if 'WebKitWeb' in name and ppid == me:
            total += int(rest[11]) + int(rest[12])
    return total


def run(mode: str, probe: bool) -> dict:
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(1400, 800)
    view = WebKit2.WebView()
    ucm = view.get_user_content_manager()
    ucm.add_script(WebKit2.UserScript(
        "try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    out = {}

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    def later(ms, fn):
        GLib.timeout_add(ms, lambda: (fn(), False)[1])

    def poll(js, then, deadline=60.0, t0=None):
        t0 = t0 or time.monotonic()

        def seen(v):
            if v == 'true':
                then()
            elif time.monotonic() - t0 > deadline:
                out['error'] = f'timed out waiting for {js}: {v}'
                loop.quit()
            else:
                later(50, lambda: poll(js, then, deadline, t0))
        evaluate(f'String(!!({js}))', seen)

    def ready():
        setup = f"anotherim.store.openChat('{OPEN}'); {os.environ.get('BENCH_SETUP', '')};"
        if 'console' in mode:
            setup += " anotherim.store.feature('xml-console-dock', () => { throw new Error('no dock') }).open('ann@another.im');"
        evaluate(f'(() => {{ {setup} return "" }})()', lambda _: later(2500, start))

    def start():
        evaluate(PROBE if probe else "window.__probe = { busy: [], on: false }; ''", lambda _: later(500, go))

    def go():
        out['ticks0'] = web_process_ticks()
        out['t0'] = time.monotonic()
        # `bracket`: the walk's CatchupStarted ... CatchupDone with no pages in it.
        args = {'per': 0 if mode == 'bracket' else 250, 'pages': PAGES, 'gap': GAP, 'chats': CHATS, 'open': OPEN,
                'console': 1 if 'console' in mode else 0, 'mode': 'live' if 'live' in mode else 'archive'}
        # `idle`: the same span with nothing played, for what the page costs anyway.
        kick = ("(() => { const B = window.__burst = { frames: 0, done: false, started: performance.now(), ended: 0, marks: [] }; "
                f"setTimeout(() => {{ B.done = true; B.ended = performance.now(); }}, {PAGES * GAP}); return ''; }})()"
                if mode == 'idle' else f"anotherim.backend.notify('mock', 'catchupBurst', {json.dumps(args)}); ''")
        evaluate(kick,
                 lambda _: poll('window.__burst && window.__burst.done', settled, deadline=PAGES * GAP / 1000 + 120))

    def settled():
        # What the last page and the closing CatchupDones set going, until it is done.
        later(3000, report)

    def report():
        out['ticks1'] = web_process_ticks()
        out['t1'] = time.monotonic()

        def got(v):
            try:
                out.update(json.loads(v))
            except ValueError:
                out['error'] = v
            loop.quit()
        evaluate(REPORT, got)

    view.load_uri(base)
    poll("window.anotherim && anotherim.store && anotherim.store.state.chats.length > 0", ready)
    loop.run()
    win.destroy()
    gc.collect()
    return out


hz = os.sysconf('SC_CLK_TCK')
REPS = int(os.environ.get('BENCH_REPS') or 1)


def median(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else 0


for mode in MODES:
    for rep in range(REPS):
        # The probe keeps the thread turning, which is CPU of its own: the
        # process's CPU is read from a run without it.
        r = run(mode, True)
        plain = run(mode, False)
        if 'error' in r or 'error' in plain:
            print(f'bench-catchup {mode}: ERROR {r.get("error") or plain.get("error")}')
            continue
        cpu = (plain['ticks1'] - plain['ticks0']) * 1000 / hz
        span = (plain['t1'] - plain['t0']) * 1000
        pages = r['pages']
        print(f'bench-catchup {mode}: {len(pages)} pages, {r["frames"]} frames, {r["chats"]} chats; '
              f'main thread busy {r["during"]:.0f} ms during + {r["after"]:.0f} ms after '
              f'(per page median {median(pages):.1f} ms, max {max(pages, default=0):.1f} ms, longest task {r["longest"]:.1f} ms); '
              f'web process CPU {cpu:.0f} ms over {span:.0f} ms wall ({cpu * 100 / span:.0f} %)')
        cost = r.get('cost') or {}
        if cost:
            print('    synchronous in the handlers: ' + ', '.join(f'{k} {v:.0f} ms' for k, v in sorted(cost.items(), key=lambda kv: -kv[1]) if v >= 1))
