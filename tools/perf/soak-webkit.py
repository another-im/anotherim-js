#!/usr/bin/env python3
"""What an open app keeps hold of under ordinary use, in WebKitGTK (the Tauri engine).

The perf pass of 2026-11-02 (the user: "please all the attention on
optimization and speed"), idle and memory: the mock build (`make
build-mock`) in WebKit2GTK 4.1, as tools/bench-catchup-webkit.py loads it,
played a cycle of what a person does again and again -- switch chats, a
contact typing and their presence changing, a contact's details, a room's,
the settings, the Contacts window, the media viewer on a picture and on a
video, a reconnect, a message in -- for SOAK_CYCLES cycles. Before the
first counted cycle, and every SOAK_EVERY cycles after, the engine collects
its garbage and the page reports what is still held:

- object URLs made and not revoked (URL.createObjectURL);
- listeners on the long-lived targets (window, document, document.body,
  visualViewport, media queries), by event type;
- observers (Mutation/Resize/Intersection) observing and not disconnected,
  and how many of them watch only nodes no longer in the page;
- intervals set and not cleared, timeouts pending;
- the page's custom elements: created, collected, in the page, and the
  rest (alive, out of the page: held by something, a leak when it grows
  with the cycles), by element;
- the web process's resident memory.

A count that grows by the same amount each cycle is a leak; the report
gives each counter's growth per cycle over the counted span. It also gives
the wakeups the page asks for at rest after the last cycle (timers and
animation frames per second over SOAK_REST ms) and the process's
context switches per second over the same span.

    make build-mock
    docker/run.sh env SOAK_CYCLES=40 python3 tools/perf/soak-webkit.py build/ui-mock
    SOAK_CYCLES=40 SOAK_EVERY=10 SOAK_REST=10000 SOAK_ONLY=viewer,contacts ...

The counts are taken after collections repeated until the held count stops
falling: JavaScriptCore keeps an old object until a full collection, so a
single nudge reads as a leak of whatever the last cycles closed.

Nothing is asserted: a measurement, not a check.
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
import functools

print = functools.partial(print, flush=True)  # noqa: A001

root = pathlib.Path(next((a for a in sys.argv[1:] if not a.startswith('--')), 'build/ui-mock')).resolve()
if '--steps' not in sys.argv and not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
CYCLES = int(os.environ.get('SOAK_CYCLES') or 40)
EVERY = int(os.environ.get('SOAK_EVERY') or 10)
WARM = int(os.environ.get('SOAK_WARM') or 2)
REST = int(os.environ.get('SOAK_REST') or 10000)
STEP = int(os.environ.get('SOAK_STEP') or 350)
ACC = 'ann@another.im'

# tools/smoke-webkit.py's one second of VP8, for the viewer's video.
def _smoke_webm() -> str:
    import ast
    tree = ast.parse((pathlib.Path(__file__).parent.parent / 'smoke-webkit.py').read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and node.targets[0].id == 'SMOKE_WEBM':
            return ast.literal_eval(node.value)
    sys.exit('SMOKE_WEBM not found in tools/smoke-webkit.py')


CLOSE = "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()"
# The viewer's attachments made here, as the smoke makes them: the mock's upload host is not on the network.
ATTACH = (
    "anotherim.store.openAttachment = async (url) => { "
    "if (url.endsWith('.webm')) { const b = Uint8Array.from(atob('SMOKE'), (c) => c.charCodeAt(0)); return URL.createObjectURL(new Blob([b], { type: 'video/webm' })); } "
    "const c = document.createElement('canvas'); c.width = 1600; c.height = 1000; const g = c.getContext('2d'); g.fillStyle = '#3a7bd5'; g.fillRect(0, 0, 1600, 1000); "
    "return URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/png'))); }; "
    "anotherim.store.closeAttachment = (src) => URL.revokeObjectURL(src);"
).replace('SMOKE', _smoke_webm())
VIEWER = ("anotherim.store.ui.open('media-viewer', { index: INDEX, items: ["
          "{ key: 'p', url: 'https://example.org/upload/pond.jpg', mime: 'image/jpeg', name: 'pond.jpg', kind: 'image', author: 'Mira', ts: (Date.now() - 3600e3) * 1000, poster: '', duration: 0, size: 184320 }, "
          "{ key: 'v', url: 'https://example.org/upload/ducks.webm', mime: 'video/webm', name: 'ducks.webm', kind: 'video', author: 'Mira', ts: (Date.now() - 3500e3) * 1000, poster: '', duration: 600, size: 2821 }] })")


def conn(state, extra=''):
    return f"anotherim.backend.notify('mock', 'emit', {{ module: 'conn', name: 'State', args: {{ acc: '{ACC}', state: '{state}'{extra} }} }})"


def presence(show):
    return f"anotherim.backend.notify('mock', 'presence', {{ jid: 'pavel@another.im', show: '{show}', status: '{'Back soon' if show else ''}' }})"


# One cycle: each part's statements in turn, each followed by STEP ms ('' waits
# twice that). SOAK_ONLY=contact-info,viewer plays those parts alone.
PARTS = {
    'chats': ["anotherim.store.openChat('pavel@another.im')", "anotherim.store.openChat('mira@example.org')",
              "anotherim.store.openChat('tacky@conference.another.im')"],
    'typing': ["anotherim.store.openChat('pavel@another.im')",
               "anotherim.backend.notify('mock', 'chatState', { jid: 'pavel@another.im', state: 'composing' })", presence('away'),
               "anotherim.backend.notify('mock', 'chatState', { jid: 'pavel@another.im', state: 'paused' })", presence('')],
    'contact-info': [f"anotherim.store.ui.open('contact-info', {{ acc: '{ACC}', jid: 'pavel@another.im' }})", CLOSE],
    'viewer': ["anotherim.store.openChat('mira@example.org')", VIEWER.replace('INDEX', '0'), '', CLOSE, VIEWER.replace('INDEX', '1'), '', CLOSE],
    'muc-details': ["anotherim.store.openChat('tacky@conference.another.im')",
                    f"anotherim.store.ui.open('muc-details', {{ acc: '{ACC}', jid: 'tacky@conference.another.im' }})", CLOSE],
    'preferences': ["anotherim.store.ui.open('preferences')", CLOSE],
    'contacts': [f"anotherim.store.ui.open('contacts', {{ acc: '{ACC}' }})", CLOSE],
    'text-sheet': ["anotherim.store.ui.open('message-text', { text: 'See you at 8 by the pond.' })", CLOSE],
    'mute-sheet': [f"anotherim.store.ui.open('mute-chat', {{ acc: '{ACC}', jid: 'pavel@another.im', name: 'Pavel' }})", CLOSE],
    'reconnect': [conn('waiting', ', retry_in: 2000'), conn('connecting'), conn('connected')],
    'incoming': ["anotherim.store.openChat('pavel@another.im')", "anotherim.backend.notify('mock', 'incoming', {})"],
}
ONLY = [p for p in (os.environ.get('SOAK_ONLY') or '').split(',') if p] or list(PARTS)
for _p in ONLY:
    if _p not in PARTS:
        sys.exit(f'SOAK_ONLY: no part {_p!r} (parts: {", ".join(PARTS)})')
CYCLE = [js for p in ONLY for js in PARTS[p]]

# `--steps`: the setup and the cycle as JSON, for tools/perf/soak-chromium.mjs.
if '--steps' in sys.argv:
    print(json.dumps({'setup': f"anotherim.backend.notify('mock', 'steadyWorld', {{ chats: 40, jid: 'pavel@another.im', messages: 200 }}); {ATTACH}",
                      'cycle': CYCLE, 'step': STEP}))
    sys.exit(0)

PROBE_JS = r"""
(() => {
    const S = window.__soak = { urls: new Set(), lst: new Map(), obs: new Set(), ivs: new Set(), tos: new Set(),
                                made: {}, gone: {}, wake: { timeout: 0, interval: 0, raf: 0 } };
    const cu = URL.createObjectURL, ru = URL.revokeObjectURL;
    URL.createObjectURL = function (o) { const u = cu.call(URL, o); S.urls.add(u); return u; };
    URL.revokeObjectURL = function (u) { S.urls.delete(u); return ru.call(URL, u); };
    const longLived = (t) => t === window || t === document || t === document.body || t === window.visualViewport ||
                             (window.MediaQueryList && t instanceof MediaQueryList);
    const name = (t) => t === window ? 'window' : t === document ? 'document' : t === document.body ? 'body' :
                        t === window.visualViewport ? 'visualViewport' : 'mediaQuery';
    const keyOf = (t, type, fn, opt) => [t, type, fn, typeof opt === 'boolean' ? opt : !!(opt && opt.capture)];
    const ael = EventTarget.prototype.addEventListener, rel = EventTarget.prototype.removeEventListener;
    const per = new WeakMap();  // target -> Map(type -> Map(fn -> Set(capture)))
    const bump = (t, type, d) => { const k = name(t) + ' ' + type; S.lst.set(k, (S.lst.get(k) || 0) + d); };
    EventTarget.prototype.addEventListener = function (type, fn, opt) {
        if (fn && longLived(this)) {
            const [, , , cap] = keyOf(this, type, fn, opt);
            let a = per.get(this); if (!a) per.set(this, a = new Map());
            let b = a.get(type); if (!b) a.set(type, b = new Map());
            let c = b.get(fn); if (!c) b.set(fn, c = new Set());
            if (!c.has(cap)) {
                c.add(cap); bump(this, type, 1);
                const drop = () => { if (c.delete(cap)) bump(this, type, -1); if (!c.size) b.delete(fn); };
                if (opt && opt.once) ael.call(this, type, drop, { once: true, capture: cap });
                if (opt && opt.signal) ael.call(opt.signal, 'abort', drop, { once: true });
            }
        }
        return ael.call(this, type, fn, opt);
    };
    EventTarget.prototype.removeEventListener = function (type, fn, opt) {
        if (fn && longLived(this)) {
            const [, , , cap] = keyOf(this, type, fn, opt);
            const b = per.get(this)?.get(type), c = b?.get(fn);
            if (c && c.delete(cap)) bump(this, type, -1);
            // Not kept here once gone: the probe must hold no listener (and what it closes over) itself.
            if (c && !c.size) b.delete(fn);
        }
        return rel.call(this, type, fn, opt);
    };
    for (const n of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
        const O = window[n];
        if (!O) continue;
        window[n] = class extends O {
            constructor(...a) { super(...a); this.__kind = n; this.__targets = []; }
            observe(t, ...a) { this.__targets.push(new WeakRef(t)); S.obs.add(this); return super.observe(t, ...a); }
            unobserve(t) { this.__targets = this.__targets.filter((r) => r.deref() && r.deref() !== t); if (!this.__targets.length) S.obs.delete(this); return super.unobserve(t); }
            disconnect() { this.__targets = []; S.obs.delete(this); return super.disconnect(); }
        };
    }
    const st = window.setTimeout, ct = window.clearTimeout, si = window.setInterval, ci = window.clearInterval, raf = window.requestAnimationFrame;
    window.setTimeout = function (fn, ms, ...a) {
        const id = st.call(window, function (...b) { S.tos.delete(id); S.wake.timeout++; return typeof fn === 'function' ? fn.apply(this, b) : undefined; }, ms, ...a);
        S.tos.add(id); return id;
    };
    window.clearTimeout = function (id) { S.tos.delete(id); return ct.call(window, id); };
    window.setInterval = function (fn, ms, ...a) {
        const id = si.call(window, function (...b) { S.wake.interval++; return typeof fn === 'function' ? fn.apply(this, b) : undefined; }, ms, ...a);
        S.ivs.add(id); return id;
    };
    window.clearInterval = function (id) { S.ivs.delete(id); return ci.call(window, id); };
    window.requestAnimationFrame = function (fn) { return raf.call(window, function (t) { S.wake.raf++; return fn(t); }); };
    // Functions handed to a Set, a Map, an array's push or a promise's then, by where:
    // still alive after a collection, they are held by something; a site whose count
    // grows with the cycles keeps a callback (and what it closes over) for good.
    S.fns = new Map();  // site -> Set(WeakRef)
    const fseen = new WeakSet();
    const siteOf = () => {
        const s = (new Error().stack || '').split('\n').map((l) => l.trim()).filter(Boolean);
        return s.slice(2, 6).map((l) => l.replace(/^.*?@/, '')).join(' < ');
    };
    const note = (v) => {
        if (typeof v !== 'function' || fseen.has(v)) return;
        fseen.add(v);
        const k = siteOf();
        let set = S.fns.get(k); if (!set) S.fns.set(k, set = new Set());
        set.add(new WeakRef(v));
    };
    const sAdd = Set.prototype.add, mSet = Map.prototype.set, aPush = Array.prototype.push, pThen = Promise.prototype.then;
    Set.prototype.add = function (v) { if (this !== S.fns && !(v instanceof WeakRef)) note(v); return sAdd.call(this, v); };
    Map.prototype.set = function (k, v) { if (this !== S.fns) { note(v); note(k); } return mSet.call(this, k, v); };
    Array.prototype.push = function (...v) { for (const x of v) note(x); return aPush.apply(this, v); };
    Promise.prototype.then = function (a, b) { note(a); note(b); return pThen.call(this, a, b); };
    // Each custom element counted as it is made and as it is collected.
    const fin = new FinalizationRegistry((n) => { S.gone[n] = (S.gone[n] || 0) + 1; });
    S.live = new Map();  // name -> Set(WeakRef)
    const def = customElements.define.bind(customElements);
    customElements.define = function (n, cls, opts) {
        const sub = class extends cls {
            constructor(...a) {
                super(...a);
                S.made[n] = (S.made[n] || 0) + 1;
                fin.register(this, n);
                let s = S.live.get(n); if (!s) S.live.set(n, s = new Set());
                s.add(new WeakRef(this));
            }
        };
        return def(n, sub, opts);
    };
})();
"""

GC_JS = "(() => { let a = []; for (let i = 0; i < 40; i++) a.push(new Array(250000).fill(i)); a = null; return ''; })()"

SAMPLE_JS = r"""
(() => {
    const S = window.__soak;
    const roots = [document];
    for (let i = 0; i < roots.length; i++) for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    const nodes = roots.reduce((n, r) => n + r.querySelectorAll('*').length, 0);
    const detached = {};
    let held = 0;
    for (const [n, set] of S.live) {
        for (const r of [...set]) {
            const el = r.deref();
            if (!el) { set.delete(r); continue; }
            if (!el.isConnected) { detached[n] = (detached[n] || 0) + 1; held++; }
        }
    }
    let staleObs = 0;
    for (const o of S.obs) if (!o.__targets.some((r) => r.deref() && r.deref().isConnected)) staleObs++;
    const lst = {}; let listeners = 0;
    for (const [k, v] of S.lst) if (v) { lst[k] = v; listeners += v; }
    const fns = {}; let kept = 0;
    for (const [k, set] of S.fns) {
        let n = 0;
        for (const r of [...set]) { if (r.deref()) n++; else set.delete(r); }
        if (n) { fns[k] = n; kept += n; }
    }
    return JSON.stringify({ urls: S.urls.size, listeners, lst, observers: S.obs.size, staleObs, intervals: S.ivs.size, timeouts: S.tos.size, pending: (window.anotherim && anotherim.backend && anotherim.backend.pendingCount) || 0,
                            nodes, held, detached, fns, kept, made: Object.values(S.made).reduce((a, b) => a + b, 0), wake: { ...S.wake } });
})()
"""


_maps: dict = {}


def _sourcemap(path: pathlib.Path):
    """A bundle's source map as {line: [(col, source, src_line), ...]} (the mock build writes .map files)."""
    if path in _maps:
        return _maps[path]
    try:
        sm = json.loads(path.with_name(path.name + '.map').read_text())
    except (OSError, ValueError):
        _maps[path] = None
        return None
    B64 = {c: i for i, c in enumerate('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/')}
    table = {}
    src = sline = 0
    for ln, group in enumerate(sm['mappings'].split(';'), 1):
        col = 0
        row = []
        for seg in group.split(','):
            if not seg:
                continue
            vals, shift, acc = [], 0, 0
            for ch in seg:
                d = B64[ch]
                acc += (d & 31) << shift
                if d & 32:
                    shift += 5
                    continue
                vals.append(-(acc >> 1) if acc & 1 else acc >> 1)
                acc = shift = 0
            col += vals[0]
            if len(vals) >= 4:
                src += vals[1]
                sline += vals[2]
                row.append((col, sm['sources'][src], sline + 1))
        table[ln] = row
    _maps[path] = table
    return table


def where(site: str) -> str:
    """A bundle position (url:line:col) as the source file and line it came from (as tools/bench-catchup-webkit.py)."""
    import bisect
    import re
    m = re.match(r'.*?/(assets/[^:]+):(\d+):(\d+)$', site)
    if not m:
        return site[-60:]
    row = (_sourcemap(root / m[1]) or {}).get(int(m[2])) or []
    i = bisect.bisect_right([c for c, _, _ in row], int(m[3]) - 1) - 1
    if i < 0:
        return site[-60:]
    _, source, line = row[i]
    return f'{source.split("ui/src/")[-1].replace("../", "")}:{line}'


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
gc.disable()
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)


def web_pids() -> list:
    me = os.getpid()
    out = []
    for pid in os.listdir('/proc'):
        if not pid.isdigit():
            continue
        try:
            stat = open(f'/proc/{pid}/stat').read()
        except OSError:
            continue
        name = stat[stat.index('(') + 1:stat.rindex(')')]
        if 'WebKitWeb' in name and int(stat[stat.rindex(')') + 2:].split()[1]) == me:
            out.append(pid)
    return out


def rss_kb(pid) -> int:
    for line in open(f'/proc/{pid}/status'):
        if line.startswith('VmRSS:'):
            return int(line.split()[1])
    return 0


def ctx_switches(pid) -> int:
    """Context switches of the process's main thread, where the page's script runs: how often it woke.
    (Its other threads come and go, and a thread's count leaves with it.)"""
    n = 0
    for line in open(f'/proc/{pid}/status'):
        if line.startswith(('voluntary_ctxt_switches', 'nonvoluntary_ctxt_switches')):
            n += int(line.split()[1])
    return n


def ticks(pid) -> int:
    rest = open(f'/proc/{pid}/stat').read().rsplit(')', 1)[1].split()
    return int(rest[11]) + int(rest[12])


def main():
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(1400, 800)
    view = WebKit2.WebView()
    ucm = view.get_user_content_manager()
    ucm.add_script(WebKit2.UserScript(
        "try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    ucm.add_script(WebKit2.UserScript(PROBE_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                      WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    samples = []
    out = {}

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except Exception as e:  # noqa: BLE001 -- a GLib.Error, or a value with no string
                then(f'JSERR {e}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    def later(ms, fn):
        GLib.timeout_add(ms, lambda: (fn(), False)[1])

    def poll(js, then, t0=None):
        t0 = t0 or time.monotonic()

        def seen(v):
            if v == 'true':
                then()
            elif time.monotonic() - t0 > 60:
                out['error'] = f'timed out waiting for {js}: {v}'
                loop.quit()
            else:
                later(50, lambda: poll(js, then, t0))
        evaluate(f'String(!!({js}))', seen)

    def run_js(js, then):
        def done(v):
            if v.startswith('JSERR'):
                out['error'] = f'{js[:100]}: {v}'
                loop.quit()
                return
            then()
        evaluate(f'(() => {{ {js}; return "" }})()', done)

    def sample(cycle, then):
        def got(v):
            try:
                s = json.loads(v)
            except ValueError:
                out['error'] = v
                loop.quit()
                return
            s['rss'] = sum(rss_kb(p) for p in web_pids())
            s['cycle'] = cycle
            samples.append(s)
            print(f'soak cycle {cycle}: rss {s["rss"] / 1024:.1f} MB, nodes {s["nodes"]}, elements held out of the page {s["held"]}, '
                  f'object URLs {s["urls"]}, listeners {s["listeners"]}, observers {s["observers"]} ({s["staleObs"]} on gone nodes), '
                  f'intervals {s["intervals"]}, timeouts {s["timeouts"]}, backend calls unanswered {s["pending"]}')
            then()

        # WebKitGTK's API has no garbage collection call: the page makes 80 MB of
        # garbage, which has JavaScriptCore collect, and again after a turn (the
        # first collection's finalisers run in between) until what is held stops
        # falling twice running -- an object old enough to be in the old space goes
        # only in a full collection, which a little garbage does not always bring.
        rounds = {'n': 0, 'held': None, 'same': 0}

        def counted(v):
            try:
                held = json.loads(v)['held']
            except (ValueError, KeyError):
                return got(v)
            rounds['n'] += 1
            rounds['same'] = rounds['same'] + 1 if held == rounds['held'] else 0
            rounds['held'] = held
            if rounds['same'] >= 2 or rounds['n'] >= 8:
                return got(v)
            collect()

        def collect():
            evaluate(GC_JS, lambda _: later(300, lambda: evaluate(GC_JS, lambda _: later(700, lambda: evaluate(SAMPLE_JS, counted)))))
        collect()

    def cycle(i):
        steps = list(CYCLE)
        if os.environ.get('SOAK_DEBUG'):
            print(f'soak: cycle {i + 1}')

        def step(k=0):
            if k == len(steps):
                n = i + 1
                if n == WARM or (n > WARM and (n - WARM) % EVERY == 0) or n == CYCLES:
                    sample(n, lambda: cycle(n) if n < CYCLES else rest_inspect(rest))
                else:
                    cycle(n)
                return
            js = steps[k]
            if not js:
                later(STEP * 2, lambda: step(k + 1))
                return
            if os.environ.get('SOAK_DEBUG'):
                print(f'soak:   {js[:90]}')
            run_js(js, lambda: later(STEP, lambda: step(k + 1)))
        step()

    def rest_inspect(then):
        if not os.environ.get('SOAK_INSPECT'):
            return then()
        evaluate(pathlib.Path(os.environ['SOAK_INSPECT']).read_text(), lambda v: (print(v), then()))

    def rest():
        run_js(f"{CLOSE}; anotherim.store.openChat('pavel@another.im')", lambda: later(3000, rest_start))

    def rest_start():
        pids = web_pids()

        def got0(v):
            w0 = json.loads(v)
            c0 = sum(ctx_switches(p) for p in pids)
            k0 = sum(ticks(p) for p in pids)
            t0 = time.monotonic()

            def end():
                def got1(v1):
                    w1 = json.loads(v1)
                    secs = time.monotonic() - t0
                    out['rest'] = {k: (w1[k] - w0[k]) / secs for k in w0}
                    out['rest']['ctx'] = (sum(ctx_switches(p) for p in pids) - c0) / secs
                    out['rest']['cpu'] = (sum(ticks(p) for p in pids) - k0) * 100 / os.sysconf('SC_CLK_TCK') / secs
                    loop.quit()
                evaluate("JSON.stringify(window.__soak.wake)", got1)
            later(REST, end)
        evaluate("JSON.stringify(window.__soak.wake)", got0)

    def ready():
        run_js(f"anotherim.backend.notify('mock', 'steadyWorld', {{ chats: 40, jid: 'pavel@another.im', messages: 200 }}); {ATTACH}",
               lambda: later(1500, lambda: cycle(0)))

    view.load_uri(base)
    poll("window.anotherim && anotherim.store && anotherim.store.state.chats.length > 0", ready)
    loop.run()
    if 'error' in out:
        print(f'soak: ERROR {out["error"]}')
        sys.exit(1)
    a, b = samples[0], samples[-1]
    n = b['cycle'] - a['cycle']
    if n > 0:
        def per(k):
            return (b[k] - a[k]) / n
        print(f'soak growth per cycle over cycles {a["cycle"]}..{b["cycle"]}: rss {per("rss"):+.0f} kB, nodes {per("nodes"):+.2f}, '
              f'held {per("held"):+.2f}, object URLs {per("urls"):+.2f}, listeners {per("listeners"):+.2f}, observers {per("observers"):+.2f}, '
              f'intervals {per("intervals"):+.2f}, timeouts {per("timeouts"):+.2f}, unanswered calls {per("pending"):+.2f}')
        grew = {k: b['detached'].get(k, 0) - a['detached'].get(k, 0) for k in set(a['detached']) | set(b['detached'])}
        grew = {k: v for k, v in grew.items() if v}
        if grew:
            print('    held out of the page, growth by element: ' + ', '.join(f'{k} {v:+d}' for k, v in sorted(grew.items(), key=lambda kv: -abs(kv[1]))[:12]))
        if b['detached']:
            print('    held out of the page at the end: ' + ', '.join(f'{k} {v}' for k, v in sorted(b['detached'].items(), key=lambda kv: -kv[1])[:12]))
        lg = {k: b['lst'].get(k, 0) - a['lst'].get(k, 0) for k in set(a['lst']) | set(b['lst'])}
        lg = {k: v for k, v in lg.items() if v}
        if lg:
            print('    listeners, growth by target and type: ' + ', '.join(f'{k} {v:+d}' for k, v in sorted(lg.items(), key=lambda kv: -abs(kv[1]))[:12]))
        fg = {k: b['fns'].get(k, 0) - a['fns'].get(k, 0) for k in set(a['fns']) | set(b['fns'])}
        fg = {k: v for k, v in fg.items() if v > 0}
        print(f'    functions alive that went into a Set, a Map, a push or a then: {a["kept"]} -> {b["kept"]}')
        for k, v in sorted(fg.items(), key=lambda kv: -kv[1])[:10]:
            print(f'      {v:+d} put in at ' + ' < '.join(where(x) for x in k.split(' < ')))
    r = out['rest']
    print(f'soak rest {REST} ms on an open chat: timeouts {r["timeout"]:.1f}/s, interval ticks {r["interval"]:.1f}/s, animation frames {r["raf"]:.1f}/s, '
          f'web process main thread woken {r["ctx"]:.0f}/s, CPU {r["cpu"]:.1f} % of a core')
    win.destroy()


main()
