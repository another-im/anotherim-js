#!/usr/bin/env python3
"""Time the main window's start-up in WebKitGTK (the Tauri engine), A against B.

Beside tools/perf/startup-webkit.py (the page's own startup-trace marks and
the desktop shell's steps): this one needs no marks in the build, so it
compares any two (or more) trees as they are, run in turn A B A B, and
reads the module graph's time (`defined`), the language pack's (`pack`) and
the main thread's busy time from outside the page.

The performance pass of 2026-11-02 (the user: "please all the attention on
optimization and speed"). Loads the mock build (`make build-mock`) as
tools/bench-catchup-webkit.py does, each run in a fresh web process (an
ephemeral context: no memory cache, no JIT state carried over -- an app
launch with the files in the OS cache), and measures from navigation start:

- entry:   the entry chunk's response end;
- fetched: the last script before `defined` in (so defined - fetched is
           mostly the module graph's parse, compile and evaluation);
- pack:    with STARTUP_LANG, from the language pack's chunk in to the
           language in force (the pack's parse and evaluation);
- defined: aim-app-shell defined, i.e. boot's module graph fetched, parsed,
           compiled and evaluated;
- chats:   the frame the store first holds chats (the backend answered:
           here the mock, in the shells libtacky) -- so list - chats is the
           first list's render and layout;
- list:    the first chat-list row in a frame (requestAnimationFrame polls),
           the first useful paint;
- busy:    the main thread's busy time up to `list` (a MessageChannel loop;
           every gap over 2 ms between its turns counted), and its longest
           single block, which is mostly the module graph's evaluation;
- js:      bytes of script the page fetched up to `list`.

    python3 tools/perf/startup-ab-webkit.py [build/ui-mock [other-tree ...]]   (STARTUP_REPS=9)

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

# Several trees (A B ...) are run in turn, A B A B ..., so a machine whose
# load changes under the runs weighs on each alike.
roots = [pathlib.Path(a).resolve() for a in (sys.argv[1:] or ['build/ui-mock'])]
for root in roots:
    if not (root / 'index.html').exists():
        sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
REPS = int(os.environ.get('STARTUP_REPS') or 9)
QUERY = os.environ.get('STARTUP_QUERY') or '?backend=mock&quiet'
# STARTUP_LANG=ru: the page in that language (its pack is a chunk of its own, loaded before boot).
LANG = os.environ.get('STARTUP_LANG') or ''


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


def serve(root: pathlib.Path) -> str:
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=str(root), **kw)

        def log_message(self, *a):
            pass

    Quiet.extensions_map['.js'] = 'text/javascript'
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f'http://127.0.0.1:{server.server_address[1]}/{QUERY}'


urls = [serve(root) for root in roots]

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
try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1'); if ('@LANG@') localStorage.setItem('anotherim.language', '@LANG@') } catch (e) {}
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
    // The language pack in force (i18n/index.ts setLanguage marks <html lang>).
    new MutationObserver(() => { if (!S.lang && document.documentElement.lang && document.documentElement.lang !== 'en') S.lang = performance.now(); })
        .observe(document, { attributes: true, subtree: true, attributeFilter: ['lang'] });
    const frame = () => {
        const a = window.anotherim;
        if (!S.chats && a && a.store && a.store.state.chats.length) S.chats = performance.now();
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
        entry: entry ? entry.responseEnd : 0, chats: S.chats || S.list,
        pack: (() => { const e = res.find((x) => /assets\/(ru|uk|et|es)-/.test(x.name)); return e && S.lang ? S.lang - e.responseEnd : 0; })(),
        fetched: js.filter((e) => e.responseEnd <= S.defined).reduce((m, e) => Math.max(m, e.responseEnd), 0),
        defined: S.defined, list: S.list,
        busy: busy.reduce((s, [a, b]) => s + Math.min(b, S.list) - a, 0),
        longest: busy.reduce((m, [a, b]) => Math.max(m, b - a), 0),
        js: js.reduce((s, e) => s + (e.encodedBodySize || e.transferSize || 0), 0),
        chunks: js.length, renders: S.renders,
    });
})()
"""


def run(url: str) -> dict:
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(1400, 800)
    view = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
    view.get_user_content_manager().add_script(WebKit2.UserScript(
        PROBE.replace('@LANG@', LANG) + (TRACE if TRACING else ''), WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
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


KEYS = ('entry', 'fetched', 'pack', 'defined', 'chats', 'list', 'busy', 'longest')
runs = [[] for _ in roots]
for i in range(REPS + 1):
  for n, url in enumerate(urls):
    r = run(url)
    if 'error' in r:
        sys.exit(f'run {i} of {roots[n]}: {r["error"]}')
    line = '  '.join(f'{k} {r[k]:7.1f}' for k in KEYS) + f'  js {r["js"] / 1024:7.1f} KiB in {r["chunks"]}'
    # The first round warms the OS cache and the servers; it is printed, not counted.
    print(f'{"ABCDEFGH"[n]} run {i}{" (warm-up, not counted)" if i == 0 else ""}: {line}')
    if i:
        runs[n].append(r)
    if TRACING and r.get('renders'):
        top = sorted(r['renders'].items(), key=lambda kv: -kv[1][1])[:12]
        print('    renders: ' + '; '.join(f'{k} x{c} {ms:.0f} ms' for k, (c, ms) in top))


def med(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2]


for n, root in enumerate(roots):
    print(f'{"ABCDEFGH"[n]} = {root}: median of {REPS} (min..max), ms from navigation start; load {open("/proc/loadavg").read().split()[:3]}:')
    for k in KEYS:
        xs = [r[k] for r in runs[n]]
        print(f'  {k:8} {med(xs):7.1f}  ({min(xs):.1f}..{max(xs):.1f})')
    print(f'  js       {runs[n][0]["js"] / 1024:7.1f} KiB in {runs[n][0]["chunks"]} chunks')
