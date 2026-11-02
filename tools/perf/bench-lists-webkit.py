#!/usr/bin/env python3
"""Time the big lists in WebKitGTK (the Tauri engine): the chat list and a long chat.

The user, 2026-11-02: "please all the attention on optimization and
speed". This loads the mock build (`make build-mock`) under `?big`
(ui/src/protocol/mock/big-world.ts: 2000 chats, 5000 roster contacts, a
chat of 20000 rows with pictures, albums, files, voice notes, polls,
reactions and quotes) in WebKit2GTK 4.1 over broadway, as
tools/bench-catchup-webkit.py does, and times, in the page:

- boot:   navigation to the chat list's first rows drawn with every chat loaded (the list drawn whole, or
          its window of it), and on to the page quiet (no 50 ms of work in a
          second: the pictures coming in); the main thread's busy time until each;
- search: each keystroke of a filter typed in the list's field, to the frame after it;
- tags:   a tag tab put in front (Unread, All, Work, All ...), to the frame after it;
- update: one chat's `chatlist <Item>` (a new last message), to the frame after it;
- open:   the long chat opened, to its feed drawn;
- scroll: the long chat scrolled upwards for BENCH_SCROLL_MS (default 12000) at 40 px a frame,
          paging older history as it goes: frames per second, the worst frame, main-thread busy,
          rows held at the end;
- page:   one older page (50 rows) landing on a window already holding 1000 rows, to the frame after it;
- jump:   a jump to a row 3000 rows up (`history.gotoTimestamp`, as a quote or a pin does), to the frame it is drawn in.

    python3 tools/perf/bench-lists-webkit.py [build/ui-mock]
    BENCH_MODES=boot,search BENCH_REPS=5 BENCH_BIG=2000,5000,20000 ...

Each mode runs in a fresh view; BENCH_REPS times (default 5); per mode the
median, min and max of every number, and the load average at the start.
A benchmark, not a check: nothing is asserted.
"""
import atexit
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

print = functools.partial(print, flush=True)  # noqa: A001

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
MODES = (os.environ.get('BENCH_MODES') or 'boot,search,tags,update,open,scroll,page,jump').split(',')
REPS = int(os.environ.get('BENCH_REPS') or 5)
BIG = os.environ.get('BENCH_BIG') or '2000,5000,20000'
SCROLL_MS = int(os.environ.get('BENCH_SCROLL_MS') or 12000)
WIDTH, HEIGHT = 1400, 800
# BENCH_TRACE=1: Lit's updates by element, and their time, inside the timed spans (costs time of its own).
TRACE = os.environ.get('BENCH_TRACE') == '1'

SHELL = "document.querySelector('aim-app-shell').shadowRoot"

# At document start: the busy probe (a MessageChannel loop; a gap over 2 ms between its turns
# is the thread held by script, style or layout), and the boot watch.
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
    P.span = (a, b) => P.busy.reduce((s, [x, y]) => s + Math.max(0, Math.min(y, b) - Math.max(x, a)), 0);
    P.longest = (a, b) => P.busy.reduce((m, [x, y]) => (y > a && x < b ? Math.max(m, Math.min(y, b) - Math.max(x, a)) : m), 0);
    const list = () => { try { return document.querySelector('aim-app-shell').shadowRoot.querySelector('aim-chat-list').shadowRoot; } catch (e) { return null; } };
    const watch = () => {
        const l = list();
        const n = l ? l.querySelectorAll('li[data-jid]').length : 0;
        const want = window.anotherim && anotherim.store ? anotherim.store.state.chats.length : 0;
        if (want > 100 && n >= Math.min(want, 30)) {
            const c = new MessageChannel();
            c.port1.onmessage = () => { window.__boot = { t: performance.now(), rows: n }; };
            c.port2.postMessage(0);
            return;
        }
        requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
})();
"""

TRACE_JS = r"""
(() => {
    const T = window.__trace = { on: true, renders: {} };  // on from the start for boot; the other modes reset it
    const def = customElements.define.bind(customElements);
    customElements.define = function (name, cls, opts) {
        // update (render and commit) and updated (what runs after, measuring), each on its own line.
        for (const [hook, label] of [['update', name], ['updated', name + '.updated']]) {
            const p = cls.prototype, orig = p[hook];
            if (typeof orig !== 'function') continue;
            Object.defineProperty(p, hook, { configurable: true, writable: true, value: function (ch) {
                if (!T.on) return orig.call(this, ch);
                const t = performance.now();
                try { return orig.call(this, ch); } finally { const e = T.renders[label] || (T.renders[label] = [0, 0]); e[0]++; e[1] += performance.now() - t; }
            } });
        }
        return def(name, cls, opts);
    };
})();
"""

# The page's side of every mode: helpers, then the mode's body, which sets window.__result.
HELPERS = r"""
const SHELL = document.querySelector('aim-app-shell').shadowRoot;
const LIST = () => SHELL.querySelector('aim-chat-list').shadowRoot;
const CHATV = () => SHELL.querySelector('aim-chat-view').shadowRoot;
const P = window.__probe;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The frame after now: a rAF callback runs before the frame's style and layout, a message posted from it after its paint.
const painted = () => new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => r(performance.now()); c.port2.postMessage(0); }));
const until = async (fn, ms = 90000) => { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error('timed out'); await new Promise((r) => requestAnimationFrame(r)); } };
const idle = async () => { for (let i = 0; i < 3; i++) await painted(); await sleep(300); };
// Quiet: no 50 ms of work in the last second (up to two minutes), so a mode does not time the start-up's tail.
const quiet = async () => {
    let since = performance.now();
    for (const t0 = performance.now(); performance.now() - t0 < 120000;) {
        await sleep(250);
        const now = performance.now();
        if (P.span(now - 1000, now) > 50) since = now;
        else if (now - since >= 1000) return since;
    }
    return since;
};
const timed = async (act, ready = () => true) => {
    if (window.__trace) window.__trace.on = true;
    const t0 = performance.now();
    act();
    const sync = performance.now() - t0;
    await until(ready);
    const t1 = await painted();
    if (window.__trace) window.__trace.on = false;
    return { ms: t1 - t0, sync, busy: P.span(t0, t1), longest: P.longest(t0, t1) };
};
const LONGJID = 'long@another.im';
const feedRows = () => CHATV().querySelectorAll('.rows [data-ts]').length;
"""

MODE_JS = {
    # BENCH_MODES=eval BENCH_JS='return ...': a line of one's own in the same world, for looking around.
    # BENCH_JS=@file reads it from a file (make expands a $ in a command-line variable).
    'eval': (pathlib.Path(os.environ['BENCH_JS'][1:]).read_text() if os.environ.get('BENCH_JS', '').startswith('@')
             else os.environ.get('BENCH_JS') or 'return {}'),
    'boot': r"""
await until(() => window.__boot, 60000);
const B = window.__boot;
// Then until the page is quiet: the pictures and colours coming in after the rows.
const settled = await quiet();
return { ms: B.t, busy: P.span(0, B.t), longest: P.longest(0, B.t), rows: B.rows, settled, settledBusy: P.span(0, settled) };
""",
    'search': r"""
const input = LIST().querySelector('#chat-filter');
input.focus();
const out = [];
const word = 'person 12';
let v = '';
for (const ch of [...word, ...[...word].map(() => '\b')]) {
    v = ch === '\b' ? v.slice(0, -1) : v + ch;
    out.push(await timed(() => { input.value = v; input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: ch === '\b' ? null : ch, inputType: ch === '\b' ? 'deleteContentBackward' : 'insertText' })); }));
    await sleep(120);
}
return { per: out };
""",
    'tags': r"""
const T = anotherim.store.feature('tags', () => { throw new Error('no tags') });
const out = [];
for (const id of ['unread', 'all', 't0c0ffee0', 'all', 'groupchats', 'all', 'unread', 'all']) {
    out.push(await timed(() => T.select(id)));
    await sleep(300);
}
return { per: out };
""",
    'update': r"""
const out = [];
const chats = anotherim.store.state.chats;
for (let i = 0; i < 8; i++) {
    const c = chats[200 + i * 37];
    const m = { ...c.last_message, timestamp: Date.now() * 1000 + i, content: { type: 'text', body: 'a fresh line ' + i } };
    out.push(await timed(() => anotherim.backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: 'ann@another.im', jid: c.jid, item: { ...c, last_message: m, last_activity: m.timestamp } } })));
    await sleep(300);
}
return { per: out };
""",
    'open': r"""
const r = await timed(() => anotherim.store.openChat(LONGJID), () => SHELL.querySelector('aim-chat-view') && feedRows() >= 40);
await idle();
return { ...r, rows: feedRows() };
""",
    'scroll': r"""
anotherim.store.openChat(LONGJID);
await until(() => SHELL.querySelector('aim-chat-view') && feedRows() >= 40);
await idle();
const el = CHATV().querySelector('.scroll');
const frames = [];
const t0 = performance.now();
let last = t0;
await new Promise((done) => {
    const step = (now) => {
        frames.push(now - last);
        last = now;
        el.scrollTop = Math.max(0, el.scrollTop - 40);
        if (now - t0 < SCROLL_MS) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
});
const t1 = performance.now();
const sorted = [...frames].sort((a, b) => a - b);
return { fps: frames.length * 1000 / (t1 - t0), p95: sorted[Math.floor(sorted.length * 0.95)], worst: sorted.at(-1),
         janky: frames.filter((f) => f > 50).length, busy: P.span(t0, t1) * 1000 / (t1 - t0), longest: P.longest(t0, t1),
         held: anotherim.store.history.state.messages.length, dom: feedRows() };
""",
    'page': r"""
anotherim.store.openChat(LONGJID);
await until(() => SHELL.querySelector('aim-chat-view') && feedRows() >= 40);
await idle();
const H = anotherim.store.history;
while (H.state.messages.length < 1000) {
    const n = H.state.messages.length;
    H.loadOlder();
    await until(() => H.state.messages.length > n && !H.state.loadingOlder);
}
await idle();
const out = [];
for (let i = 0; i < 4; i++) {
    const n = H.state.messages.length;
    out.push(await timed(() => H.loadOlder(), () => H.state.messages.length > n && feedRows() > n - 5));
    await idle();
}
return { per: out, held: H.state.messages.length };
""",
    'jump': r"""
anotherim.store.openChat(LONGJID);
await until(() => SHELL.querySelector('aim-chat-view') && feedRows() >= 40);
await idle();
const all = anotherim.store.history.state.messages;
const quoting = all.filter((m) => m.reply_to_ts).at(-1);
// A row about 3000 up: the quoted rows of the fixture are ~300 up, so the jump is to the row itself.
const big = window.__bigRows; // the long chat's rows, as big-world.ts made them
const target = big[big.length - 3000].timestamp;
const r = await timed(() => anotherim.store.history.gotoTimestamp(target), () => CHATV().querySelector(`[data-ts="${target}"]`));
await idle();
return { ...r, rows: feedRows(), quoted: !!quoting };
""",
}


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
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock&quiet&big={BIG}'

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
gc.disable()
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)


def run(mode: str) -> dict:
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(WIDTH, HEIGHT)
    view = WebKit2.WebView()
    ucm = view.get_user_content_manager()
    ucm.add_script(WebKit2.UserScript(
        "try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    ucm.add_script(WebKit2.UserScript(PROBE, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                      WebKit2.UserScriptInjectionTime.START, None, None))
    if TRACE:
        ucm.add_script(WebKit2.UserScript(TRACE_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                          WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    out: dict = {}

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    def later(ms, fn):
        GLib.timeout_add(ms, lambda: (fn(), False)[1])

    def poll(js, then, deadline=120.0, t0=None):
        t0 = t0 or time.monotonic()

        def seen(v):
            if v not in ('', 'null', 'undefined') and not v.startswith('JSERR'):
                then(v)
            elif time.monotonic() - t0 > deadline:
                out['error'] = f'timed out waiting for {js}: {v}'
                loop.quit()
            else:
                later(100, lambda: poll(js, then, deadline, t0))
        evaluate(js, seen)

    def ready(_):
        body = 'window.__result = null; ' + ('' if mode == 'boot' else "if (window.__trace) { __trace.on = false; __trace.renders = {}; } ")
        js = ("(() => { " + body + "(async () => { const SCROLL_MS = " + str(SCROLL_MS) + "; " + HELPERS +
              ('' if mode == 'boot' else 'await quiet(); ') + MODE_JS[mode] + " })().then((r) => { if (window.__trace) r.trace = window.__trace.renders; window.__result = JSON.stringify(r) }, (e) => { window.__result = JSON.stringify({ error: String(e) + ' ' + String(e && e.stack) }) }); return '' })()")
        evaluate(js, lambda _: poll("window.__result || ''", got))

    def got(v):
        try:
            out.update(json.loads(v))
        except ValueError:
            out['error'] = v
        loop.quit()

    view.load_uri(base)
    poll("(window.anotherim && anotherim.store && anotherim.store.state.chats.length > 100) ? 'yes' : ''", ready)
    loop.run()
    win.destroy()
    gc.collect()
    return out


def stats(xs):
    xs = sorted(x for x in xs if x is not None)
    if not xs:
        return 'n/a'
    return f'{xs[len(xs) // 2]:.1f} [{xs[0]:.1f}..{xs[-1]:.1f}]'


def summarise(mode, runs):
    if not runs:
        return f'{mode}: no runs'
    if mode == 'eval':
        return f'{mode}: ' + json.dumps(runs)
    if 'per' in runs[0]:
        ms = [p['ms'] for r in runs for p in r['per']]
        busy = [p['busy'] for r in runs for p in r['per']]
        lg = [p['longest'] for r in runs for p in r['per']]
        extra = f", held {stats([r.get('held') for r in runs])}" if 'held' in runs[0] else ''
        return f'{mode}: to frame ms {stats(ms)}; busy ms {stats(busy)}; longest task ms {stats(lg)} (n={len(ms)}){extra}'
    keys = [k for k in runs[0] if isinstance(runs[0][k], (int, float)) and not isinstance(runs[0][k], bool)]
    return f'{mode}: ' + '; '.join(f'{k} {stats([r.get(k) for r in runs])}' for k in keys) + f' (n={len(runs)})'


print(f'bench-lists: big={BIG}, {REPS} reps, load average {open("/proc/loadavg").read().split()[0:3]}')
for mode in MODES:
    runs = []
    for rep in range(REPS):
        r = run(mode)
        if 'error' in r:
            print(f'  {mode} rep {rep}: ERROR {r["error"][:400]}')
            continue
        runs.append(r)
        if r.get('trace'):
            top = sorted(r['trace'].items(), key=lambda kv: -kv[1][1])[:10]
            print(f'  {mode} rep {rep} renders: ' + '; '.join(f'{k} x{c} {ms:.0f} ms' for k, (c, ms) in top))
    print('bench-lists ' + summarise(mode, runs))
