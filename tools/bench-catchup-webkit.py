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

A mode with `spread` in its name (live+spread, archive+spread) hands
each stanza's frames to the page in a task of its own, as the desktop
shell does (src-tauri/src/frame_batch.rs), rather than a page's at once.

Steady-state scenarios (the user, 2026-10-30: "sometimes the js/tauri
version takes too much cpu" -- in ordinary use, not a catch-up) are modes
too, named in SCENARIOS below: idle on a list of 40 chats, on an open chat
of 200 messages, a contact typing, presences every second, a voice note or
a GIF playing, a call, messages ticking the unread badge, readers in a
room, the Contacts window, two accounts, the XML console docked or put
away. A scenario's span is BENCH_SPAN ms (default 20000) unless it names
its own. The probe run also traces what runs (BENCH_TRACE=0: not): timer,
animation-frame and observer callbacks by where they were set, Lit
renders by element, media/scroll events by type, and the CSS animations
still running at the end, and prints the top of each.

    BENCH_MODES="list40,chat200,typing" BENCH_REPS=3 python3 tools/bench-catchup-webkit.py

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
import functools

print = functools.partial(print, flush=True)  # noqa: A001 -- lines as they come, under make's pipe

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'build/ui-mock').resolve()
if not (root / 'index.html').exists():
    sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
PAGES = int(os.environ.get('BENCH_PAGES') or 10)
GAP = int(os.environ.get('BENCH_GAP') or 1450)
CHATS = int(os.environ.get('BENCH_CHATS') or 40)
MODES = (os.environ.get('BENCH_MODES') or 'idle,archive,archive+console,live').split(',')
OPEN = os.environ.get('BENCH_OPEN') or 'pavel@another.im'
SPAN = int(os.environ.get('BENCH_SPAN') or 20000)
TRACE = os.environ.get('BENCH_TRACE', '1') != '0'


def _smoke_gif() -> str:
    """tools/smoke-webkit.py's FAKE_GIF_XHR (the looping MP4 the GIF screens play), read without running it."""
    import ast
    tree = ast.parse((pathlib.Path(__file__).parent / 'smoke-webkit.py').read_text())
    ns: dict = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and node.targets[0].id in ('SMOKE_GIF', 'FAKE_GIF_XHR'):
            ns[node.targets[0].id] = eval(compile(ast.Expression(node.value), 'smoke-webkit.py', 'eval'), {}, ns)
    return ns['FAKE_GIF_XHR']


SHELL = "document.querySelector('aim-app-shell').shadowRoot"
CHATV = f"{SHELL}.querySelector('aim-chat-view').shadowRoot"
ROWS = f"[...{CHATV}.querySelectorAll('aim-message-row')]"
OVERLAYS = f"{SHELL}.querySelector('aim-overlays').shadowRoot"
CALLVIEW = f"{OVERLAYS}.querySelector('[data-kind=call] aim-call-view').shadowRoot"
CALLSHEET = f"{OVERLAYS}.querySelector('[data-kind=call] aim-sheet')"
SID = "Object.keys(anotherim.store.state.calls)[0]"
WORLD = "anotherim.backend.notify('mock', 'steadyWorld', { chats: 40, jid: 'pavel@another.im', messages: 200 })"
CLOSE_SHEETS = "while (anotherim.store.ui.state.sheets.length) anotherim.store.ui.close()"
OPEN_XMLC = [
    f"{SHELL}.querySelector('aim-chat-list').shadowRoot.querySelector('.title .me').click()",
    f"[...{OVERLAYS}.querySelector('.menu').querySelectorAll('button.item')].find((b) => b.querySelector('.label').textContent.trim().startsWith('XML console')).click()",
]
ESC = "document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }))"
# drive: run at the start of the span; whatever it sets going it keeps on window.__drive (cleared at the end).
EVERY = "window.__drive = setInterval(() => {{ {js} }}, {ms}); window.__driveN = 0;"
PRESENCE = ("const n = ++window.__driveN; for (const jid of ['pavel@another.im', 'mira@another.im', 'reed@another.im', 'peer01@another.im', 'peer02@another.im']) "
            "anotherim.backend.notify('mock', 'presence', { jid, show: n % 2 ? 'away' : '', status: n % 2 ? 'Back soon' : '' });")
# The same presence again and again, the open chat's peer among them (mira: the mock gives her no devices, whose idle stamps would move): what a reconnect's or a gateway's repeats cost.
PRESENCE_SAME = ("for (const jid of ['pavel@another.im', 'mira@another.im', 'reed@another.im', 'peer01@another.im', 'peer02@another.im']) "
                 "anotherim.backend.notify('mock', 'presence', { jid, show: 'away', status: 'Back soon' });")
SCENARIOS = {
    # name: open (chat or ''), setup (statements, ~0.4 s apart), drive (at the start of the span), span, hidden
    'list40': {'open': '', 'setup': [WORLD]},
    'chat200': {'setup': [WORLD]},
    'chat200-hidden': {'setup': [WORLD], 'hidden': True},
    'typing': {'setup': [WORLD], 'drive': "anotherim.backend.notify('mock', 'chatState', { jid: 'pavel@another.im', state: 'composing' })"},
    'typing-list': {'open': 'mira@another.im', 'setup': [WORLD], 'drive': "anotherim.backend.notify('mock', 'chatState', { jid: 'pavel@another.im', state: 'composing' })"},
    'presence': {'setup': [WORLD], 'drive': EVERY.format(js=PRESENCE, ms=1000)},
    'presence-same': {'open': 'mira@another.im', 'setup': [WORLD, PRESENCE_SAME], 'drive': EVERY.format(js=PRESENCE_SAME, ms=250)},
    'voice': {'setup': [WORLD, f"{ROWS}.map((r) => r.shadowRoot.querySelector('aim-voice-note')).find(Boolean).scrollIntoView({{ block: 'center' }})"],
              'drive': f"{ROWS}.map((r) => r.shadowRoot.querySelector('aim-voice-note')).find(Boolean).shadowRoot.querySelector('.play').click()"},
    'gif': {'open': '', 'setup': [WORLD, _smoke_gif(), '']},
    # The same GIF scrolled out of sight under 40 newer lines.
    'gif-away': {'open': '', 'setup': [WORLD, _smoke_gif(), '', "for (let i = 0; i < 40; i++) anotherim.backend.notify('mock', 'threadReply', { jid: '100200300@telegram.example.org', body: 'a newer line ' + i })", '',
                                       f"(() => {{ const v = {ROWS}.map((r) => r.shadowRoot.querySelector('video.clip.animation')).find(Boolean); window.__gifSeen = v ? v.getBoundingClientRect().bottom : -1; }})()"]},
    'call': {'setup': [WORLD, "anotherim.backend.notify('mock', 'incomingCall', { from: 'pavel@another.im', video: 0 })", f"{CALLVIEW}.querySelector('[data-action=accept]').click()",
                       f"anotherim.backend.notify('mock', 'callActive', {{ sid: {SID} }})"]},
    'call-docked': {'setup': [WORLD, "anotherim.backend.notify('mock', 'incomingCall', { from: 'pavel@another.im', video: 0 })", f"{CALLVIEW}.querySelector('[data-action=accept]').click()",
                              f"anotherim.backend.notify('mock', 'callActive', {{ sid: {SID} }})", f"{CALLSHEET}.shadowRoot.querySelector('header button.x').click()"]},
    'unread': {'open': 'mira@another.im', 'setup': [WORLD], 'drive': EVERY.format(js="anotherim.backend.notify('mock', 'incoming', {})", ms=2000)},
    'lastseen': {'setup': [WORLD], 'span': 65000},
    'readers': {'open': 'tacky@conference.another.im', 'setup': [WORLD],
                'drive': EVERY.format(js="const n = ++window.__driveN; anotherim.backend.notify('mock', 'readers', { jid: 'tacky@conference.another.im', nick: 'reader' + n })", ms=2000)},
    'contacts': {'setup': [WORLD, "anotherim.store.ui.open('contacts', { acc: 'ann@another.im' })"]},
    'accounts2': {'setup': [WORLD, "anotherim.store.api.accountAdd({ acc: 'bob@work.example', password: 'pw' })", "anotherim.store.api.accountEnable('bob@work.example')"]},
    'console-docked': {'setup': [WORLD, *OPEN_XMLC], 'drive': EVERY.format(js="anotherim.backend.notify('mock', 'xmlConsole', {})", ms=1000)},
    'waiting': {'setup': [WORLD, "anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: 'ann@another.im', state: 'waiting', retry_in: 600000 } })"]},
    'catching-up': {'setup': [WORLD, "anotherim.backend.notify('mock', 'emit', { module: 'message', name: 'CatchupStarted', args: { acc: 'ann@another.im', jid: '' } })"]},
    # The window hidden (minimised, put in the tray) with an animation running: does the engine still draw it?
    'typing-list-hidden': {'open': 'mira@another.im', 'setup': [WORLD], 'hidden': True, 'drive': "anotherim.backend.notify('mock', 'chatState', { jid: 'pavel@another.im', state: 'composing' })"},
    'waiting-hidden': {'setup': [WORLD, "anotherim.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: 'ann@another.im', state: 'waiting', retry_in: 600000 } })"], 'hidden': True},
    'catching-up-hidden': {'setup': [WORLD, "anotherim.backend.notify('mock', 'emit', { module: 'message', name: 'CatchupStarted', args: { acc: 'ann@another.im', jid: '' } })"], 'hidden': True},
    # A big public room on another server opened and joined (mock/big-room.ts; the owner's ru@chat.404.city, 2026-12-17):
    # 500 occupants' presences in one burst, 1000 long lines of history, 300 unread. BENCH_BIG="occupants,messages,unread".
    'bigroom': {'open': '', 'setup': [WORLD, "anotherim.backend.notify('mock', 'bigRoom', {{ occupants: {0}, messages: {1}, unread: {2} }})".format(*(os.environ.get('BENCH_BIG') or '500,1000,300').split(','))],
                # Two phases, each its busy time and longest task in `extra`: the open (its first pages drawn), then the join's burst.
                'drive': "const M = window.__burst.marks; M.push(performance.now()); anotherim.store.openChat('ru@chat.example.net'); "
                         "setTimeout(() => { M.push(performance.now()); anotherim.backend.notify('mock', 'bigRoomJoin', {}); }, 3000); "
                         "window.__extra = () => { const P = window.__probe, B = window.__burst; const ph = (a, b) => { const g = P.busy.filter(([x, y]) => y > a && x < b); "
                         "return { busy: Math.round(g.reduce((s, [x, y]) => s + Math.min(y, b) - Math.max(x, a), 0)), longest: Math.round(g.reduce((m, [x, y]) => Math.max(m, y - x), 0)) }; }; "
                         "return { open: ph(M[0], M[1]), join: ph(M[1], B.ended), joinSync: Math.round(window.__bigJoinMs || 0), ...(window.__extraMore ? window.__extraMore() : {}) }; }",
                'span': 9000},
    # The same room's burst in the background, a 1:1 chat open, with a tier switch's 95 replayed presences (the second freeze, 2026-12-17 09:30).
    'bigroom-bg': {'setup': [WORLD, "anotherim.backend.notify('mock', 'bigRoom', { occupants: 500, messages: 1000, unread: 300 })"],
                   'drive': "for (let i = 0; i < 95; i++) anotherim.backend.notify('mock', 'presence', { jid: 'peer' + String(i % 40).padStart(2, '0') + '@another.im', show: i % 2 ? 'away' : '', status: 'replayed ' + i }); "
                            "anotherim.backend.notify('mock', 'bigRoomJoin', {});", 'span': 5000},
    'console-away': {'setup': [WORLD, *OPEN_XMLC, '', ESC], 'drive': EVERY.format(js="anotherim.backend.notify('mock', 'xmlConsole', {})", ms=1000)},
}

TRACE_JS = r"""
(() => {
    const T = window.__trace = { on: false, cbs: {}, renders: {}, events: {} };
    const add = (bag, k, ms) => { const e = bag[k] || (bag[k] = [0, 0]); e[0]++; e[1] += ms; };
    const site = () => {
        const s = (new Error().stack || '').split('\n').map((l) => l.trim()).filter(Boolean);
        return (s.find((l, i) => i >= 2 && !l.includes('__trace')) || s[s.length - 1] || '?').replace(/^.*?@/, '');
    };
    const wrap = (kind, fn, where) => function (...a) {
        if (!T.on) return fn.apply(this, a);
        const t = performance.now();
        try { return fn.apply(this, a); } finally { add(T.cbs, kind + ' ' + where, performance.now() - t); }
    };
    const st = window.setTimeout, si = window.setInterval, raf = window.requestAnimationFrame;
    window.setTimeout = function __traceT(fn, ms, ...a) { return st.call(window, typeof fn === 'function' ? wrap('timeout', fn, site()) : fn, ms, ...a); };
    window.setInterval = function __traceI(fn, ms, ...a) { return si.call(window, typeof fn === 'function' ? wrap('interval' + ms, fn, site()) : fn, ms, ...a); };
    window.requestAnimationFrame = function __traceR(fn) { return raf.call(window, wrap('raf', fn, site())); };
    for (const name of ['MutationObserver', 'ResizeObserver', 'IntersectionObserver']) {
        const O = window[name];
        if (!O) continue;
        window[name] = class extends O { constructor(cb, ...a) { super(wrap(name, cb, site()), ...a); } };
    }
    const TYPES = new Set(['timeupdate', 'progress', 'scroll', 'resize', 'animationiteration', 'animationend', 'transitionend', 'durationchange', 'visibilitychange', 'pointermove', 'wheel']);
    const wrapped = new WeakMap();
    const ael = EventTarget.prototype.addEventListener, rel = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opt) {
        if (TYPES.has(type) && typeof fn === 'function') {
            let w = wrapped.get(fn);
            if (!w) { const t0 = type; w = function (...a) { if (!T.on) return fn.apply(this, a); const t = performance.now(); try { return fn.apply(this, a); } finally { add(T.events, t0, performance.now() - t); } }; wrapped.set(fn, w); }
            return ael.call(this, type, w, opt);
        }
        return ael.call(this, type, fn, opt);
    };
    EventTarget.prototype.removeEventListener = function (type, fn, opt) { return rel.call(this, type, (fn && wrapped.get(fn)) || fn, opt); };
    const def = customElements.define.bind(customElements);
    customElements.define = function (name, cls, opts) {
        const p = cls.prototype, orig = p.update;
        if (typeof orig === 'function') {
            Object.defineProperty(p, 'update', { configurable: true, writable: true, value: function (ch) {
                if (!T.on) return orig.call(this, ch);
                const t = performance.now();
                try { return orig.call(this, ch); } finally { add(T.renders, name, performance.now() - t); }
            } });
        }
        return def(name, cls, opts);
    };
})();
"""

TRACE_REPORT = r"""
(() => {
    const T = window.__trace;
    if (!T) return '{}';
    T.on = false;
    const describe = (a) => {
        const e = a.effect && a.effect.target;
        const root = e && e.getRootNode && e.getRootNode();
        const r = e && e.getBoundingClientRect ? e.getBoundingClientRect() : null;
        const cls = e && typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : '';
        return (a.animationName || a.transitionProperty || a.id || 'animation') + ' on ' + (root && root.host ? root.host.localName + ' > ' : '') +
               (e ? e.localName + cls : '?') + (r && r.width && r.height ? '' : ' (no box)');
    };
    // document.getAnimations() leaves out the shadow trees in WebKit: each root asked on its own.
    const roots = [document];
    for (let i = 0; i < roots.length; i++) {
        for (const el of roots[i].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
    }
    const anims = roots.flatMap((r) => r.getAnimations()).filter((a) => a.playState === 'running').map(describe);
    const media = roots.flatMap((r) => [...r.querySelectorAll('video, audio')]).map((v) => {
        const b = v.getBoundingClientRect();
        return v.localName + (v.paused ? ' paused' : ' playing') + (b.bottom <= 0 || b.top >= innerHeight || !b.width ? ' out of sight' : ' in sight');
    });
    return JSON.stringify({ cbs: T.cbs, renders: T.renders, events: T.events, anims, media });
})()
"""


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
                            longest, wall: B.ended - B.started, cost: B.cost, chats: anotherim.store.state.chats.length,
                            extra: typeof window.__extra === 'function' ? window.__extra() : null });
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


def own_ticks() -> int:
    """utime+stime of this process, every thread: the UI process's side of the view (GTK, as the shell's main thread)."""
    rest = open('/proc/self/stat').read().rsplit(')', 1)[1].split()
    return int(rest[11]) + int(rest[12])


def run(mode: str, probe: bool) -> dict:
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(*[int(x) for x in (os.environ.get('BENCH_SIZE') or '1400x800').split('x')])
    view = WebKit2.WebView()
    ucm = view.get_user_content_manager()
    ucm.add_script(WebKit2.UserScript(
        "try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    if probe and TRACE:
        ucm.add_script(WebKit2.UserScript(TRACE_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                          WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    out = {}
    scenario = SCENARIOS.get(mode)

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
        if scenario is not None:
            steps = list(scenario.get('setup', []))
            chat = scenario.get('open', OPEN)
            # The world first, then the chat opened in it, then the rest.
            steps[1:1] = [f"anotherim.store.openChat('{chat}')", ''] if chat else [CLOSE_SHEETS]
            if os.environ.get('BENCH_SETUP'):
                steps.append(os.environ['BENCH_SETUP'])

            def step(i=0):
                if i == len(steps):
                    if scenario.get('hidden'):
                        win.hide()
                    later(2500, start)
                    return
                js = steps[i]
                if not js:
                    later(600, lambda: step(i + 1))
                    return

                def done(v):
                    if v.startswith('JSERR'):
                        out['error'] = f'setup step {i} ({js[:80]}): {v}'
                        loop.quit()
                        return
                    later(500, lambda: step(i + 1))
                evaluate(f'(() => {{ {js}; return "" }})()', done)
            step()
            return
        setup = f"anotherim.store.openChat('{OPEN}'); {os.environ.get('BENCH_SETUP', '')};"
        if 'console' in mode:
            setup += " anotherim.store.feature('xml-console-dock', () => { throw new Error('no dock') }).open('ann@another.im');"
        evaluate(f'(() => {{ {setup} return "" }})()', lambda _: later(2500, start))

    def start():
        evaluate(PROBE if probe else "window.__probe = { busy: [], on: false }; ''", lambda _: later(500, go))

    def go():
        out['ticks0'] = web_process_ticks()
        out['ui0'] = own_ticks()
        out['t0'] = time.monotonic()
        # `bracket`: the walk's CatchupStarted ... CatchupDone with no pages in it.
        args = {'per': 0 if mode == 'bracket' else 250, 'pages': PAGES, 'gap': GAP, 'chats': CHATS, 'open': OPEN,
                'console': 1 if 'console' in mode else 0, 'mode': 'live' if 'live' in mode else 'archive',
                'spread': 1 if 'spread' in mode else 0}
        # `idle`: the same span with nothing played, for what the page costs anyway.
        span = scenario.get('span', SPAN) if scenario is not None else PAGES * GAP
        if scenario is not None:
            kick = ("(() => { const B = window.__burst = { frames: 0, done: false, started: performance.now(), ended: 0, marks: [] }; "
                    "if (window.__trace) window.__trace.on = true; "
                    f"try {{ {scenario.get('drive', '')} }} catch (e) {{ B.error = String(e) }} "
                    f"setTimeout(() => {{ B.done = true; B.ended = performance.now(); clearInterval(window.__drive); }}, {span}); "
                    "return B.error || ''; })()")
            evaluate(kick, lambda v: (out.__setitem__('error', f'drive: {v}'), loop.quit()) if v else
                     poll('window.__burst && window.__burst.done', settled, deadline=span / 1000 + 120))
            return
        kick = ("(() => { const B = window.__burst = { frames: 0, done: false, started: performance.now(), ended: 0, marks: [] }; "
                f"setTimeout(() => {{ B.done = true; B.ended = performance.now(); }}, {PAGES * GAP}); return ''; }})()"
                if mode == 'idle' else f"if (window.__trace) window.__trace.on = true; anotherim.backend.notify('mock', 'catchupBurst', {json.dumps(args)}); ''")
        evaluate(kick,
                 lambda _: poll('window.__burst && window.__burst.done', settled, deadline=PAGES * GAP / 1000 + 120))

    def settled():
        # What the last page and the closing CatchupDones set going, until it is done.
        later(3000 if scenario is None else 0, report)

    def report():
        out['ticks1'] = web_process_ticks()
        out['ui1'] = own_ticks()
        out['t1'] = time.monotonic()

        def got(v):
            try:
                out.update(json.loads(v))
            except ValueError:
                out['error'] = v
                loop.quit()
                return
            if not (probe and TRACE):
                loop.quit()
                return

            def traced(t):
                try:
                    out['trace'] = json.loads(t)
                except ValueError:
                    out['trace_error'] = t
                loop.quit()
            evaluate(TRACE_REPORT, traced)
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


_maps: dict = {}


def _sourcemap(path: pathlib.Path):
    """A bundle's source map as {line: [(col, source, src_line), ...]} (the mock build writes .map files)."""
    if path in _maps:
        return _maps[path]
    table = None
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
    """A bundle position (url:line:col) as the source file and line it came from."""
    import bisect
    import re
    m = re.match(r'.*?/(assets/[^:]+):(\d+):(\d+)$', site)
    if not m:
        return site[-60:]
    table = _sourcemap(root / m[1])
    row = (table or {}).get(int(m[2])) or []
    i = bisect.bisect_right([c for c, _, _ in row], int(m[3]) - 1) - 1
    if i < 0:
        return site[-60:]
    _, source, line = row[i]
    return f'{source.split("ui/src/")[-1].replace("../", "")}:{line}'


def top(bag: dict, n: int = 6, label=lambda k: k) -> str:
    rows = sorted(bag.items(), key=lambda kv: (-kv[1][1], -kv[1][0]))[:n]
    return '; '.join(f'{label(k)} x{c} {ms:.0f} ms' for k, (c, ms) in rows)


def trace_lines(t: dict) -> list:
    out = []
    if t.get('cbs'):
        def cb(k):
            kind, _, site = k.partition(' ')
            return f'{kind} {where(site)}'
        out.append('    callbacks: ' + top(t['cbs'], 8, cb))
    if t.get('renders'):
        out.append('    renders: ' + top(t['renders'], 10))
    if t.get('events'):
        out.append('    events: ' + top(t['events']))
    if t.get('anims'):
        from collections import Counter
        out.append('    running animations: ' + '; '.join(f'{a} x{n}' for a, n in Counter(t['anims']).most_common(8)))
    if t.get('media'):
        from collections import Counter
        out.append('    media: ' + '; '.join(f'{a} x{n}' for a, n in Counter(t['media']).most_common(8)))
    return out


runs: dict = {}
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
        ui = (plain['ui1'] - plain['ui0']) * 1000 / hz
        if mode in SCENARIOS:
            secs = r['wall'] / 1000
            print(f'bench-steady {mode}: web process CPU {cpu * 100 / span:.1f} % of a core ({cpu:.0f} ms over {span:.0f} ms), '
                  f'UI process {ui * 100 / span:.1f} %; main thread busy {r["during"] / secs:.1f} ms/s, longest task {r["longest"]:.0f} ms')
            if r.get('extra') is not None:
                print(f'    extra: {json.dumps(r["extra"])}')
            for line in trace_lines(r.get('trace') or {}):
                print(line)
            runs.setdefault(mode, []).append((r['during'], cpu, r['longest']))
            continue
        pages = r['pages']
        print(f'bench-catchup {mode}: {len(pages)} pages, {r["frames"]} frames, {r["chats"]} chats; '
              f'main thread busy {r["during"]:.0f} ms during + {r["after"]:.0f} ms after '
              f'(per page median {median(pages):.1f} ms, max {max(pages, default=0):.1f} ms, longest task {r["longest"]:.1f} ms); '
              f'web process CPU {cpu:.0f} ms over {span:.0f} ms wall ({cpu * 100 / span:.0f} %)')
        cost = r.get('cost') or {}
        if cost:
            print('    synchronous in the handlers: ' + ', '.join(f'{k} {v:.0f} ms' for k, v in sorted(cost.items(), key=lambda kv: -kv[1]) if v >= 1))
        for line in trace_lines(r.get('trace') or {}):
            print(line)
        runs.setdefault(mode, []).append((r['during'] + r['after'], cpu, r['longest']))

# Each mode's repeats in one line: median and range, as a shared machine's numbers want reading.
for mode, rs in runs.items():
    if len(rs) < 2:
        continue
    cols = list(zip(*rs))
    fmt = lambda xs: f'{median(xs):.0f} ({min(xs):.0f}..{max(xs):.0f})'
    print(f'bench-catchup {mode} x{len(rs)}: main thread busy {fmt(cols[0])} ms, web process CPU {fmt(cols[1])} ms, longest task {fmt(cols[2])} ms')
