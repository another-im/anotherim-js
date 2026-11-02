#!/usr/bin/env python3
"""Time the main window's start-up in WebKitGTK (the Tauri engine).

The performance pass of 2026-11-02 (the user: "please all the attention on
optimization and speed"). Loads the mock build (`make build-mock`) as
tools/bench-catchup-webkit.py does, each run in a fresh web process (an
ephemeral context: no memory cache, no JIT state carried over -- an app
launch with the files in the OS cache), and measures from navigation start:

- entry:   the entry chunk's response end;
- fetched: the last script before `defined` in (so defined - fetched is
           mostly the module graph's parse, compile and evaluation);
- defined: aim-app-shell defined, i.e. boot's module graph fetched, parsed,
           compiled and evaluated;
- list:    the first chat-list row in a frame (requestAnimationFrame polls),
           the first useful paint;
- busy:    the main thread's busy time up to `list` (a MessageChannel loop;
           every gap over 2 ms between its turns counted), and its longest
           single block, which is mostly the module graph's evaluation;
- js:      bytes of script the page fetched up to `list`.

    python3 tools/perf/startup-webkit.py [build/ui-mock]   (STARTUP_REPS=9)

Each run's numbers go to stdout, then the median and the spread (min..max)
of each, and the load average. Nothing is asserted: a benchmark.
"""
import functools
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

print = functools.partial(print, flush=True)  # noqa: A001

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
REPS = int(os.environ.get('STARTUP_REPS') or 9)
QUERY = os.environ.get('STARTUP_QUERY') or '?backend=mock&quiet'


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
url = f'http://127.0.0.1:{server.server_address[1]}/{QUERY}'

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
gc.disable()  # as the smoke: a WebView finalised off the main thread aborts WebKit
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

PROBE = r"""
try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}
(() => {
    const S = window.__startup = { busy: [], last: performance.now(), on: true };
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
        const now = performance.now();
        if (now - S.last > 2) S.busy.push([S.last, now]);
        S.last = now;
        if (S.on) ch.port2.postMessage(0);
    };
    ch.port2.postMessage(0);
    customElements.whenDefined('aim-app-shell').then(() => { S.defined = performance.now(); });
    const frame = () => {
        const shell = document.querySelector('aim-app-shell');
        const list = shell && shell.shadowRoot && shell.shadowRoot.querySelector('aim-chat-list');
        if (list && list.shadowRoot && list.shadowRoot.querySelector('li')) {
            S.list = performance.now();
            S.on = false;
            return;
        }
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
})();
"""

# STARTUP_TRACE=1: Lit renders by element up to `list` too (their own time,
# children's included), to see where the time after `defined` goes.
TRACE = r"""
(() => {
    const S = window.__startup, R = S.renders = {};
    const def = customElements.define.bind(customElements);
    customElements.define = function (name, cls, opts) {
        const p = cls.prototype, orig = p.update;
        if (typeof orig === 'function') {
            Object.defineProperty(p, 'update', { configurable: true, writable: true, value: function (ch) {
                if (S.list) return orig.call(this, ch);
                const t = performance.now();
                try { return orig.call(this, ch); } finally { const e = R[name] || (R[name] = [0, 0]); e[0]++; e[1] += performance.now() - t; }
            } });
        }
        return def(name, cls, opts);
    };
})();
"""
TRACING = os.environ.get('STARTUP_TRACE') == '1'

REPORT = r"""
(() => {
    const S = window.__startup;
    const res = performance.getEntriesByType('resource').filter((e) => e.responseEnd <= S.list);
    const js = res.filter((e) => /\.m?js$/.test(e.name));
    const entry = js.find((e) => /assets\/index-/.test(e.name));
    const busy = S.busy.filter(([a]) => a < S.list);
    return JSON.stringify({
        entry: entry ? entry.responseEnd : 0,
        fetched: js.filter((e) => e.responseEnd <= S.defined).reduce((m, e) => Math.max(m, e.responseEnd), 0),
        defined: S.defined, list: S.list,
        busy: busy.reduce((s, [a, b]) => s + Math.min(b, S.list) - a, 0),
        longest: busy.reduce((m, [a, b]) => Math.max(m, b - a), 0),
        js: js.reduce((s, e) => s + (e.encodedBodySize || e.transferSize || 0), 0),
        chunks: js.length, renders: S.renders,
    });
})()
"""


def run() -> dict:
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(1400, 800)
    view = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
    view.get_user_content_manager().add_script(WebKit2.UserScript(
        PROBE + (TRACE if TRACING else ''), WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    out = {}
    t0 = time.monotonic()

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    def poll():
        def seen(v):
            if v == 'true':
                evaluate(REPORT, got)
            elif time.monotonic() - t0 > 90:
                out['error'] = f'no chat list after 90 s: {v}'
                loop.quit()
            else:
                GLib.timeout_add(100, lambda: (poll(), False)[1])
        evaluate('String(!!(window.__startup && window.__startup.list))', seen)

    def got(v):
        try:
            out.update(json.loads(v))
        except ValueError:
            out['error'] = v
        loop.quit()

    view.load_uri(url)
    GLib.timeout_add(200, lambda: (poll(), False)[1])
    loop.run()
    win.destroy()
    gc.collect()
    return out


KEYS = ('entry', 'fetched', 'defined', 'list', 'busy', 'longest')
runs = []
for i in range(REPS + 1):
    r = run()
    if 'error' in r:
        sys.exit(f'run {i}: {r["error"]}')
    line = '  '.join(f'{k} {r[k]:7.1f}' for k in KEYS) + f'  js {r["js"] / 1024:7.1f} KiB in {r["chunks"]}'
    # The first run warms the OS cache and the server; it is printed, not counted.
    print(f'run {i}{" (warm-up, not counted)" if i == 0 else ""}: {line}')
    if i:
        runs.append(r)
    if TRACING and r.get('renders'):
        top = sorted(r['renders'].items(), key=lambda kv: -kv[1][1])[:12]
        print('    renders: ' + '; '.join(f'{k} x{c} {ms:.0f} ms' for k, (c, ms) in top))


def med(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2]


print(f'median of {REPS} (min..max), ms from navigation start; load {open("/proc/loadavg").read().split()[:3]}:')
for k in KEYS:
    xs = [r[k] for r in runs]
    print(f'  {k:8} {med(xs):7.1f}  ({min(xs):.1f}..{max(xs):.1f})')
print(f'  js       {runs[0]["js"] / 1024:7.1f} KiB in {runs[0]["chunks"]} chunks')
