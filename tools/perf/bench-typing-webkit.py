#!/usr/bin/env python3
"""Time a keystroke in the composer in WebKitGTK (the Tauri engine), and what the processes spend on it.

The user, 2026-11-05: "in Linux, Wayland, Intel - when we typing we have 50%
CPU usage - 30% from webkit process and 20% from anotherim, and while it is
maximized - its almost 100%". This loads the mock build (`make build-mock`)
in WebKit2GTK 4.1 over broadway, as tools/perf/bench-lists-webkit.py does,
opens a chat, puts the caret in the composer and types a sentence into it
through `document.execCommand('insertText')` -- the editing command a key
runs, so the field's own `input` event, the page's handlers and WebKit's
layout and paint follow as they do under a real key -- at BENCH_RATE_MS a
key, then deletes it again key by key. Per keystroke, from inside the page:
the time to the frame after it, the handlers' own synchronous time (script
and the layouts it forces), and with BENCH_PROBE=1 the main thread's busy
time in that span and its longest task (the probe is a loop that costs a
core itself, so it is off when the CPU is being read); and over the whole
span, counted in the page, the Lit updates by element (BENCH_TRACE=1), the
backend requests and notifications by name, and, read from /proc by this process, the CPU seconds of the
WebKitWebProcess (the user's "webkit process"), of this process (the UI
process, the user's "anotherim") and of broadwayd (standing in for the
compositor), against the wall seconds of the span.

Modes (BENCH_MODES): `type` (the sentence typed and deleted), `caret` (the
caret in the field, nothing typed, BENCH_IDLE_MS of it: what a blinking
caret costs per frame) and `blur` (the same with the caret out of the field:
the floor); `anims`, not in the default set, lists what animates on the open
chat's page instead of timing anything.

    BENCH_SIZE=3840x2160 make bench-typing
    docker/run.sh env BENCH_SIZE=3840x2160 python3 tools/perf/bench-typing-webkit.py build/ui-mock
    BENCH_MODES=type,caret,blur BENCH_REPS=3 BENCH_SIZE=1400x800 BENCH_BIG=2000,5000,20000
    BENCH_DAMAGE=keep|compositing|all  # keep: WebKit's own default, both on, as the shell runs since WebKitGTK 2.54.2;
                                     # compositing: UseDamagingInformationForCompositing off (0.8 to 0.9.0-beta10); all: both off (0.7.20)
    BENCH_CHAT=<jid>                 # the chat to type in (default: the long chat under BENCH_BIG, else the first)
    BENCH_DISPLAY=broadway|wayland   # wayland: a headless weston, GL by Mesa's software renderer, WebKit's accelerated path
    BENCH_TARGET=composer|filter|plain|plainchat|plainlist|plainform|plaincomposer
    BENCH_PATCH=noinput,norender,noevent,fixheight,nowall,noanim,plainfocus,noattrs,nostyle,...  # every one in the comment at PATCH below
    BENCH_CSS='textarea { ... }'     # a stylesheet appended to the composer's shadow tree
    BENCH_TEXT='...' BENCH_RATE_MS=100 BENCH_IDLE_MS=5000 BENCH_TRACE=1 BENCH_PROBE=1

Broadway gives GTK no GL, so WebKit takes its non-accelerated path there;
BENCH_DISPLAY=wayland has the accelerated one, on Mesa's software GL. Either
way a whole-frame cost scales with the window as it does under a software or
starved driver, not as under a working one. A benchmark, not a check:
nothing is asserted.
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
MODES = (os.environ.get('BENCH_MODES') or 'type,caret,blur').split(',')
REPS = int(os.environ.get('BENCH_REPS') or 3)
BIG = os.environ.get('BENCH_BIG') or ''
WIDTH, HEIGHT = (int(x) for x in (os.environ.get('BENCH_SIZE') or '1400x800').split('x'))
DAMAGE = os.environ.get('BENCH_DAMAGE') or 'keep'
CHAT = os.environ.get('BENCH_CHAT') or ''
TEXT = os.environ.get('BENCH_TEXT') or 'The quick brown fox jumps over the lazy dog, and then it types some more'
RATE_MS = int(os.environ.get('BENCH_RATE_MS') or 100)
IDLE_MS = int(os.environ.get('BENCH_IDLE_MS') or 5000)
TRACE = os.environ.get('BENCH_TRACE') == '1'
# BENCH_PROBE=1: the main thread's busy spans, by a MessageChannel loop that itself keeps the web process at a core; off by
# default, since the CPU of the processes is what this measures, and a stub then answers 0 for busy and longest.
PROBE_ON = os.environ.get('BENCH_PROBE') == '1'
# BENCH_TARGET: where the keys go -- the composer (default), the chat list's filter field, or a plain textarea
# with the app's page torn down (what WebKit alone costs per key at this window size), or one of our own put into the chat
# view's or the chat list's shadow tree (plainchat, plainlist: the surroundings' share).
TARGET = os.environ.get('BENCH_TARGET') or 'composer'
# BENCH_PATCH: parts of the composer's keystroke switched off in the page, to see which costs (a bisect, comma-separated):
# noinput (its input handler never runs), norender (its draft/value never change, so Lit draws nothing), noevent (the
# chat view hears no draft-input), fixheight (its textarea and host heights pinned by !important, so #fit changes no style),
# nowall (the chat view's wallpaper element removed), opaque (the textarea's background the bar's own instead of transparent),
# nofeed / noheader / nolist (the feed, the chat header or the chat list made visibility:hidden: laid out, not painted),
# nocontainer (the form no longer a CSS size container, so its @container rule is never re-evaluated), noanim (every
# animation and transition on the page paused: the keystroke's own cost, without the page's beat), plainfocus (the
# composer's field focused as any element is, not through focusAtEnd), noattrs / nostyle (the composer's textarea stripped
# of its attributes but style, or of its inline style), plainstatic (the injected textarea in flow rather than absolute), copyattrs / rows1 (the injected textarea given the
# composer field's attributes, or rows=1 alone), noaudio (every audio/video element removed).
PATCH = [x for x in (os.environ.get('BENCH_PATCH') or '').split(',') if x]
# BENCH_CSS: a stylesheet of one's own appended to the composer's shadow tree (a bisect of its rules).
CSS = os.environ.get('BENCH_CSS') or ''
# BENCH_CSS_CHAT: the same, into the chat view's shadow tree.
CSS_CHAT = os.environ.get('BENCH_CSS_CHAT') or ''
# BENCH_JS: script of one's own run in the page once the chat is open (an async function body; CHATV() is the chat
# view's shadow tree, sleep(ms) waits): a nudge to the feed, say, to see what stops a beat. What it puts in
# window.__jsout is printed with the run's timeline.
JS = os.environ.get('BENCH_JS') or ''

# At document start: the busy probe (a MessageChannel loop; a gap over 2 ms between its turns
# is the thread held by script, style or layout).
PROBE_STUB = "window.__probe = { busy: [], span: () => 0, longest: () => 0 };"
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
})();
"""

TRACE_JS = r"""
(() => {
    const T = window.__trace = { on: false, renders: {} };
    const def = customElements.define.bind(customElements);
    customElements.define = function (name, cls, opts) {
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

HELPERS = r"""
const SHELL = document.querySelector('aim-app-shell').shadowRoot;
const CHATV = () => SHELL.querySelector('aim-chat-view').shadowRoot;
const P = window.__probe;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const painted = () => new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => r(performance.now()); c.port2.postMessage(0); }));
const until = async (fn, ms = 90000) => { const t = performance.now(); while (!fn()) { if (performance.now() - t > ms) throw new Error('timed out'); await new Promise((r) => requestAnimationFrame(r)); } };
const idle = async () => { for (let i = 0; i < 3; i++) await painted(); await sleep(300); };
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
    const t0 = performance.now();
    act();
    const sync = performance.now() - t0;
    await until(ready);
    const t1 = await painted();
    return { ms: t1 - t0, sync, busy: P.span(t0, t1), longest: P.longest(t0, t1) };
};
// The backend's traffic by name, while counting.
const CALLS = { on: false, by: {} };
(() => {
    const b = anotherim.backend;
    const proto = Object.getPrototypeOf(b);
    for (const name of Object.getOwnPropertyNames(proto)) {
        if (!/^(notify|request|call|send)$/.test(name) || typeof proto[name] !== 'function') continue;
        const orig = proto[name];
        proto[name] = function (...args) {
            if (CALLS.on) { const k = name + ' ' + String(args[0]) + '.' + String(args[1]); CALLS.by[k] = (CALLS.by[k] || 0) + 1; }
            return orig.apply(this, args);
        };
    }
})();
// What moves per frame: rAF callbacks run, and DOM mutations by target (every shadow tree watched).
const BEAT = { rafs: 0, muts: 0, by: {} };
(() => {
    const orig = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => orig((t) => { BEAT.rafs++; return cb(t); });
    const mo = new MutationObserver((ms) => { for (const m of ms) { BEAT.muts++; const el = m.target.nodeType === 1 ? m.target : m.target.parentElement; const k = (el ? el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '') : '?') + ' ' + (m.attributeName ? '@' + m.attributeName : m.type); BEAT.by[k] = (BEAT.by[k] || 0) + 1; } });
    const watch = (root) => { mo.observe(root, { attributes: true, childList: true, characterData: true, subtree: true }); root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) watch(el.shadowRoot); }); };
    watch(document);
    BEAT.scrolls = 0;
    // The feed's scroll events: counted in the span, and stamped from the chat's opening on (BEAT.scrollAt, page ms).
    BEAT.scrollAt = [];
    const onScroll = () => { BEAT.scrolls++; };
    const stamp = (e) => { BEAT.scrollAt.push([Math.round(performance.now()), e.target.className || e.target.tagName]); };
    const early = setInterval(() => { try { const r = CHATV(); clearInterval(early); r.addEventListener('scroll', stamp, true); } catch (e) {} }, 5);
    BEAT.reset = () => { BEAT.rafs = 0; BEAT.muts = 0; BEAT.by = {}; BEAT.scrolls = 0; try { CHATV().removeEventListener('scroll', onScroll, true); CHATV().addEventListener('scroll', onScroll, true); } catch (e) {} };
    BEAT.top = () => Object.fromEntries(Object.entries(BEAT.by).sort((a, b) => b[1] - a[1]).slice(0, 10));
})();
// nosmooth: every scrollTo/scrollIntoView made instant, before the chat opens (a smooth scroll as a frame source).
if (PATCH.includes('nosmooth')) {
    const o = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (a, ...r) { if (a && typeof a === 'object') a = { ...a, behavior: 'instant' }; return o.call(this, a, ...r); };
    const i = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (a) { if (a && typeof a === 'object') a = { ...a, behavior: 'instant' }; return i.call(this, a); };
}
const feedRows = () => CHATV().querySelectorAll('.rows [data-ts]').length;
const chatJid = () => CHATJID || (BIG ? 'long@another.im' : anotherim.store.state.chats[0].jid);
const openChat = async () => {
    anotherim.store.openChat(chatJid());
    await until(() => SHELL.querySelector('aim-chat-view') && feedRows() >= 10);
    await idle();
};
const composer = () => CHATV().querySelector('aim-composer');
const LIST = () => SHELL.querySelector('aim-chat-list').shadowRoot;
let plain = null;
const area = () => TARGET.startsWith('plain') ? plain : TARGET === 'filter' ? LIST().querySelector('#chat-filter') : composer().shadowRoot.querySelector('textarea');
const focusTarget = async () => {
    if (TARGET === 'plain') {
        document.body.innerHTML = '<textarea style="position:fixed;left:16px;bottom:16px;width:60%;height:3em"></textarea>';
        plain = document.body.firstElementChild;
    }
    // A textarea of our own inside the chat view's or the chat list's shadow tree, over the page as it is.
    if (TARGET === 'plainchat' || TARGET === 'plainlist' || TARGET === 'plainform' || TARGET === 'plaincomposer') {
        const rootEl = TARGET === 'plainchat' ? CHATV() : TARGET === 'plainlist' ? LIST() : TARGET === 'plainform' ? composer().shadowRoot.querySelector('form') : composer().shadowRoot;
        plain = document.createElement('textarea');
        plain.style.cssText = 'position:absolute;left:16px;bottom:16px;width:60%;height:3em;z-index:5';
        // plainstatic: in flow, so inside the form it is a flex item like the composer's own field.
        if (PATCH.includes('plainstatic')) plain.style.cssText = 'width:60%;height:3em';
        // copyattrs: the composer field's own attributes (but style) on it; rows1: rows=1 alone.
        if (PATCH.includes('copyattrs')) for (const { name, value } of composer().shadowRoot.querySelector('textarea').attributes) if (name !== 'style') plain.setAttribute(name, value);
        if (PATCH.includes('rows1')) plain.setAttribute('rows', '1');
        rootEl.append(plain);
    }
    patch();
    if (TARGET === 'composer' && !PATCH.includes('plainfocus')) composer().focusAtEnd(); else area().focus();
};
const stop = (e) => e.stopImmediatePropagation();
const animations = () => { try { return document.getAnimations(); } catch (e) { return []; } };
const patch = () => {
    if (PATCH.includes('noanim')) for (const a of animations()) a.pause();
    if (CSS_CHAT) { const st = document.createElement('style'); st.textContent = CSS_CHAT; CHATV().append(st); }
    if (JS) USERJS().catch((e) => console.error(e));
    // noaudio: every <audio>/<video> of every shadow tree taken out (a media element's own pipeline or controls as a frame source).
    if (PATCH.includes('noaudio')) { const rm = (root) => { for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) rm(el.shadowRoot); if (/^(AUDIO|VIDEO)$/.test(el.tagName)) { try { el.pause(); } catch (e) {} el.remove(); } } }; rm(document); }
    if (TARGET !== 'composer') return;
    const c = composer();
    if (PATCH.includes('noinput')) c.shadowRoot.addEventListener('input', stop, true);
    if (PATCH.includes('norender')) for (const k of ['draft', 'value']) Object.defineProperty(c, k, { get: () => area().value, set: () => {}, configurable: true });
    if (PATCH.includes('noevent')) CHATV().addEventListener('draft-input', stop, true);
    if (PATCH.includes('nowall')) CHATV().querySelector('.wallpaper')?.remove();
    if (PATCH.includes('opaque')) { const st = document.createElement('style'); st.textContent = 'textarea { background: var(--surface) !important }'; c.shadowRoot.append(st); }
    const hide = (el) => { if (el) el.style.visibility = 'hidden'; };
    if (PATCH.includes('nofeed')) hide(CHATV().querySelector('.scroll'));
    if (PATCH.includes('noheader')) hide(CHATV().querySelector('header'));
    if (PATCH.includes('nolist')) hide(SHELL.querySelector('aim-chat-list'));
    if (PATCH.includes('nocontainer')) { const st = document.createElement('style'); st.textContent = 'form { container: none !important }'; c.shadowRoot.append(st); }
    if (CSS) { const st = document.createElement('style'); st.textContent = CSS; c.shadowRoot.append(st); }
    if (PATCH.includes('noattrs')) for (const a of [...area().attributes].map((x) => x.name)) if (a !== 'style') area().removeAttribute(a);
    if (PATCH.includes('nostyle')) area().removeAttribute('style');
    // nofilter: no CSS filter anywhere (a filtered layer as a frame source); rowsA / rowsB: the feed's first or second half of rows hidden.
    if (PATCH.includes('nofilter')) { const add = (root) => { const st = document.createElement('style'); st.textContent = '* { filter: none !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important }'; root.append(st); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) add(el.shadowRoot); }; add(document.body); add(document.head); }
    for (const half of ['rowsA', 'rowsB']) if (PATCH.includes(half)) { const rows = [...CHATV().querySelectorAll('.rows [data-ts]')]; const n = Math.ceil(rows.length / 2); for (const r of (half === 'rowsA' ? rows.slice(0, n) : rows.slice(n))) r.style.visibility = 'hidden'; }
    if (PATCH.includes('fixheight')) { const st = document.createElement('style'); st.textContent = ':host { height: 50px !important; box-sizing: border-box !important } textarea { height: 40px !important }'; c.shadowRoot.append(st); }
};
const hasCaret = () => TARGET === 'composer' ? composer().hasCaret : document.activeElement === area();
const mark = (m) => { window.__mark = m; };
"""

MODE_JS = {
    # anims: what animates on the open chat's page (CSS animations and transitions, by element and name).
    'anims': r"""
await openChat();
await idle();
const describe = (el) => { let s = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''); let h = el.getRootNode().host; while (h) { s = h.tagName.toLowerCase() + ' > ' + s; h = h.getRootNode().host; } return s; };
mark('typing');
await sleep(400);
// Every element of every shadow tree asked itself: WebKit's document.getAnimations() stops at shadow roots.
const all = [];
const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
walk(document);
const list = [];
for (const el of all) {
    for (const a of (el.getAnimations ? el.getAnimations({ subtree: false }) : [])) list.push({ what: describe(el), name: a.animationName || a.transitionProperty || a.id || a.constructor.name, state: a.playState, pseudo: a.effect && a.effect.pseudoElement || '' });
    const cs = getComputedStyle(el);
    if (cs.animationName && cs.animationName !== 'none') list.push({ what: describe(el), css: cs.animationName, iter: cs.animationIterationCount });
    for (const ps of ['::before', '::after']) { const c = getComputedStyle(el, ps); if (c.animationName && c.animationName !== 'none') list.push({ what: describe(el) + ps, css: c.animationName, iter: c.animationIterationCount }); }
}
const census = {};
for (const el of all) { const t = el.tagName.toLowerCase(); if (/^(video|audio|canvas|img|svg|animate|animatetransform|animatemotion|marquee|iframe|object|embed)$/.test(t)) census[t] = (census[t] || 0) + 1; }
const imgs = {}; for (const el of all) if (el.tagName === 'IMG' && el.src) { const k = el.src.replace(/^data:([^;,]*).*/, 'data:$1').replace(/^(https?:\/\/[^/]+\/[^?]*?)(\.[a-z0-9]+)?(\?.*)?$/i, '$1'); imgs[k] = (imgs[k] || 0) + 1; }
mark('done');
return { animations: list, count: list.length, census, imgs: Object.fromEntries(Object.entries(imgs).slice(0, 12)) };
""",
    'type': r"""
await openChat();
await focusTarget();
await idle();
const keys = [...TEXT, ...[...TEXT].map(() => '\b')];
if (window.__trace) { __trace.renders = {}; __trace.on = true; }
CALLS.on = true;
BEAT.reset();
mark('typing');
const t0 = performance.now();
const per = [];
for (const ch of keys) {
    per.push(await timed(() => { if (ch === '\b') document.execCommand('delete'); else document.execCommand('insertText', false, ch); }));
    await sleep(RATE_MS);
}
const t1 = performance.now();
mark('done');
CALLS.on = false;
if (window.__trace) __trace.on = false;
return { per, wall: t1 - t0, busy: P.span(t0, t1), keys: keys.length, calls: CALLS.by, rafs: BEAT.rafs, scrolls: BEAT.scrolls, scrollAt: BEAT.scrollAt.map(([t, w]) => [Math.round(t - t0), w]), jsout: window.__jsout, muts: BEAT.muts, mutsBy: BEAT.top(), rows: TARGET.startsWith('plain') ? 0 : feedRows(), left: area().value.length };
""",
    'caret': r"""
await openChat();
await focusTarget();
await idle();
if (window.__trace) { __trace.renders = {}; __trace.on = true; }
CALLS.on = true;
BEAT.reset();
mark('typing');
const t0 = performance.now();
await sleep(IDLE_MS);
const t1 = performance.now();
mark('done');
CALLS.on = false;
if (window.__trace) __trace.on = false;
return { wall: t1 - t0, busy: P.span(t0, t1), calls: CALLS.by, rows: TARGET.startsWith('plain') ? 0 : feedRows(), caret: hasCaret(), rafs: BEAT.rafs, scrolls: BEAT.scrolls, scrollAt: BEAT.scrollAt.map(([t, w]) => [Math.round(t - t0), w]), jsout: window.__jsout, muts: BEAT.muts, mutsBy: BEAT.top() };
""",
    'blur': r"""
await openChat();
await focusTarget();
area().blur();
document.body.focus();
await idle();
if (window.__trace) { __trace.renders = {}; __trace.on = true; }
CALLS.on = true;
BEAT.reset();
mark('typing');
const t0 = performance.now();
await sleep(IDLE_MS);
const t1 = performance.now();
mark('done');
CALLS.on = false;
if (window.__trace) __trace.on = false;
return { wall: t1 - t0, busy: P.span(t0, t1), calls: CALLS.by, rows: TARGET.startsWith('plain') ? 0 : feedRows(), caret: hasCaret(), rafs: BEAT.rafs, scrolls: BEAT.scrolls, scrollAt: BEAT.scrollAt.map(([t, w]) => [Math.round(t - t0), w]), jsout: window.__jsout, muts: BEAT.muts, mutsBy: BEAT.top() };
""",
}


def free_display() -> int:
    for n in range(60, 120):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')


# BENCH_DISPLAY=wayland: a headless weston instead of broadway, so GTK has GL (Mesa's software one) and WebKit takes
# its accelerated path, compositor and damage features included; needs weston in the image (ANOTHER_IM_IMAGE_SUFFIX=-weston).
DISPLAY_KIND = os.environ.get('BENCH_DISPLAY') or 'broadway'
if DISPLAY_KIND == 'wayland':
    rt = os.environ.get('XDG_RUNTIME_DIR')
    if not rt:
        rt = f'/tmp/bench-xdg-{os.getpid()}'
        os.makedirs(rt, mode=0o700, exist_ok=True)
        os.environ['XDG_RUNTIME_DIR'] = rt
    sock = f'bench-{os.getpid()}'
    broadway = subprocess.Popen(['weston', '--backend=headless', f'--socket={sock}', f'--width={WIDTH}', f'--height={HEIGHT}',
                                 '--idle-time=0', '--renderer=gl'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    atexit.register(broadway.kill)
    for _ in range(200):
        if os.path.exists(os.path.join(rt, sock)):
            break
        time.sleep(0.1)
    else:
        sys.exit('weston did not come up')
    os.environ['GDK_BACKEND'] = 'wayland'
    os.environ['WAYLAND_DISPLAY'] = sock
    os.environ.pop('BROADWAY_DISPLAY', None)
else:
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
base = f'http://127.0.0.1:{server.server_address[1]}/?backend=mock&quiet' + (f'&big={BIG}' if BIG else '')

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('Gdk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
gc.disable()
Gtk.Settings.get_default().set_property('gtk-xft-dpi', 96 * 1024)
Gdk.Screen.get_default().set_resolution(96.0)

TICK = os.sysconf('SC_CLK_TCK')


def cpu_of(pid: int) -> float:
    """CPU seconds (user + system) of a process, from /proc."""
    try:
        with open(f'/proc/{pid}/stat') as f:
            fields = f.read().rsplit(')', 1)[1].split()
        return (int(fields[11]) + int(fields[12])) / TICK
    except OSError:
        return 0.0


def descendants(pid: int) -> dict[int, str]:
    """Every process under `pid`, by its comm."""
    kids: dict[int, list[int]] = {}
    comm: dict[int, str] = {}
    for p in os.listdir('/proc'):
        if not p.isdigit():
            continue
        try:
            with open(f'/proc/{p}/stat') as f:
                raw = f.read()
            name = raw[raw.index('(') + 1:raw.rindex(')')]
            ppid = int(raw.rsplit(')', 1)[1].split()[1])
        except (OSError, ValueError):
            continue
        comm[int(p)] = name
        kids.setdefault(ppid, []).append(int(p))
    out: dict[int, str] = {}
    stack = [pid]
    while stack:
        q = stack.pop()
        for k in kids.get(q, []):
            out[k] = comm[k]
            stack.append(k)
    return out


def threads_of(pid: int) -> dict[str, float]:
    """CPU seconds of a process's threads, by their names (WebKit names its compositor, raster and main threads)."""
    out: dict[str, float] = {}
    try:
        for tid in os.listdir(f'/proc/{pid}/task'):
            try:
                with open(f'/proc/{pid}/task/{tid}/stat') as f:
                    raw = f.read()
                name = raw[raw.index('(') + 1:raw.rindex(')')]
                fields = raw.rsplit(')', 1)[1].split()
                out[name] = out.get(name, 0.0) + (int(fields[11]) + int(fields[12])) / TICK
            except (OSError, ValueError):
                continue
    except OSError:
        pass
    return out


def sample() -> dict:
    """CPU seconds of the UI process (this one), the web processes (and their threads), the network process and the display."""
    s = {'ui': cpu_of(os.getpid()), 'web': 0.0, 'net': 0.0, 'broadway': cpu_of(broadway.pid), 'threads': {}}
    for pid, name in descendants(os.getpid()).items():
        if pid == broadway.pid:
            continue
        if 'WebKitWebProcess' in name or 'WebKitWebProces' in name:
            s['web'] += cpu_of(pid)
            for t, v in threads_of(pid).items():
                s['threads'][t] = s['threads'].get(t, 0.0) + v
        elif 'Network' in name:
            s['net'] += cpu_of(pid)
    return s


def apply_damage(settings: WebKit2.Settings) -> list[str]:
    """The damage features as BENCH_DAMAGE asks; what was turned off."""
    off = {'compositing': ['UseDamagingInformationForCompositing'],
           'all': ['UseDamagingInformationForCompositing', 'PropagateDamagingInformation'],
           'keep': []}[DAMAGE]
    done = []
    if not hasattr(settings, 'get_all_features'):
        return ['no feature API']
    fl = settings.get_all_features()
    for i in range(fl.get_length()):
        f = fl.get(i)
        if f.get_identifier() in off:
            settings.set_feature_enabled(f, False)
            done.append(f.get_identifier())
    return done


def run(mode: str) -> dict:
    loop = GLib.MainLoop()
    win = Gtk.Window()
    win.set_default_size(WIDTH, HEIGHT)
    view = WebKit2.WebView()
    off = apply_damage(view.get_settings())
    ucm = view.get_user_content_manager()
    ucm.add_script(WebKit2.UserScript(
        "try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1') } catch (e) {}",
        WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
    ucm.add_script(WebKit2.UserScript(PROBE if PROBE_ON else PROBE_STUB, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                      WebKit2.UserScriptInjectionTime.START, None, None))
    if TRACE:
        ucm.add_script(WebKit2.UserScript(TRACE_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                          WebKit2.UserScriptInjectionTime.START, None, None))
    win.add(view)
    win.show_all()
    out: dict = {'damage_off': off}
    cpu: dict = {}
    # The view's draws, as GTK clips them: the update rects of the non-accelerated path, the propagated damage of the
    # accelerated one. Counted with their area, between the marks, as the CPU is.
    draws = {'n': 0, 'area': 0.0, 'full': 0, 'at': []}

    def on_draw(_w, cr):
        x1, y1, x2, y2 = cr.clip_extents()
        area = max(0.0, x2 - x1) * max(0.0, y2 - y1)
        draws['n'] += 1
        draws['at'].append(time.monotonic())
        draws['area'] += area
        if area >= 0.9 * WIDTH * HEIGHT:
            draws['full'] += 1
        return False
    view.connect('draw', on_draw)

    def evaluate(js, then):
        def done(v, res):
            try:
                then(v.evaluate_javascript_finish(res).to_string())
            except GLib.Error as e:
                then(f'JSERR {e.message}')
        view.evaluate_javascript(js, -1, None, None, None, done)

    def later(ms, fn):
        GLib.timeout_add(ms, lambda: (fn(), False)[1])

    def poll(js, then, deadline=120.0, t0=None, every=100):
        t0 = t0 or time.monotonic()

        def seen(v):
            if v not in ('', 'null', 'undefined') and not v.startswith('JSERR'):
                then(v)
            elif time.monotonic() - t0 > deadline:
                out['error'] = f'timed out waiting for {js}: {v}'
                loop.quit()
            else:
                later(every, lambda: poll(js, then, deadline, t0, every))
        evaluate(js, seen)

    def ready(_):
        consts = (f"const TEXT = {json.dumps(TEXT)}; const RATE_MS = {RATE_MS}; const IDLE_MS = {IDLE_MS}; "
                  f"const BIG = {json.dumps(BIG)}; const CHATJID = {json.dumps(CHAT)}; const TARGET = {json.dumps(TARGET)}; const PATCH = {json.dumps(PATCH)}; const CSS = {json.dumps(CSS)}; const CSS_CHAT = {json.dumps(CSS_CHAT)}; const JS = {json.dumps(JS)}; "
                  "const USERJS = async () => { " + JS + "\n}; ")
        js = ("(() => { window.__result = null; window.__mark = ''; (async () => { " + consts + HELPERS +
              'await quiet(); ' + MODE_JS[mode] +
              " })().then((r) => { if (window.__trace) r.trace = window.__trace.renders; window.__result = JSON.stringify(r) }, "
              "(e) => { window.__result = JSON.stringify({ error: String(e) + ' ' + String(e && e.stack) }) }); return '' })()")
        evaluate(js, lambda _: poll("(window.__mark === 'typing' || window.__result) ? 'yes' : ''", typing, every=50))

    def typing(_):
        # The span begins: the processes' clocks now, and again when the page says it ended.
        # (A page that already answered threw before its span began: read the answer, which carries the error.)
        cpu['start'] = sample()
        cpu['draws'] = dict(draws)
        cpu['t0'] = time.monotonic()
        poll("(window.__mark === 'done' || window.__result) ? 'yes' : ''", done, every=250)

    def done(_):
        cpu['end'] = sample()
        cpu['t1'] = time.monotonic()
        poll("window.__result || ''", got)

    def got(v):
        try:
            out.update(json.loads(v))
        except ValueError:
            out['error'] = v
        if 'start' in cpu:
            wall = cpu['t1'] - cpu['t0']
            out['cpu'] = {k: (cpu['end'][k] - cpu['start'][k]) for k in cpu['start'] if k != 'threads'}
            out['cpu_pct'] = {k: 100 * v / wall for k, v in out['cpu'].items()}
            th = {t: 100 * (cpu['end']['threads'].get(t, 0.0) - v0) / wall for t, v0 in cpu['start']['threads'].items()}
            out['threads_pct'] = dict(sorted(th.items(), key=lambda kv: -kv[1])[:8])
            n = draws['n'] - cpu['draws']['n']
            out['draws'] = {'per_s': n / wall, 'full_per_s': (draws['full'] - cpu['draws']['full']) / wall,
                            'mean_pct': (100 * (draws['area'] - cpu['draws']['area']) / n / (WIDTH * HEIGHT)) if n else 0.0}
            out['cpu_wall'] = wall
            # The draws per second of the span, second by second (a beat that fades shows as a tail of zeros).
            secs = [0] * max(1, int(wall + 0.999))
            for t in draws['at']:
                if cpu['t0'] <= t < cpu['t1']:
                    secs[min(len(secs) - 1, int(t - cpu['t0']))] += 1
            out['draws']['by_second'] = secs
            # And from 8 s before the span (the chat's opening) to its end, as ms offsets of each draw, for a timeline.
            out['draws']['at_ms'] = [round(1000 * (t - cpu['t0'])) for t in draws['at'] if cpu['t0'] - 8 <= t < cpu['t1']]
        loop.quit()

    view.load_uri(base)
    poll("(window.anotherim && anotherim.store && anotherim.store.state.chats.length > 0) ? 'yes' : ''", ready)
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
    lines = []
    if 'per' in runs[0]:
        ms = [p['ms'] for r in runs for p in r['per']]
        sync = [p['sync'] for r in runs for p in r['per']]
        busy = [p['busy'] for r in runs for p in r['per']]
        lg = [p['longest'] for r in runs for p in r['per']]
        lines.append(f'per key: to frame ms {stats(ms)}; sync ms {stats(sync)}; busy ms {stats(busy)}; longest task ms {stats(lg)} (n={len(ms)})')
    if 'wall' not in runs[0]:
        return f'{mode}: ' + json.dumps(runs[0])
    lines.append('main thread busy % ' + stats([100 * r['busy'] / r['wall'] for r in runs]))
    for k in ('web', 'ui', 'broadway', 'net'):
        lines.append(f'cpu {k} % ' + stats([r['cpu_pct'][k] for r in runs if 'cpu_pct' in r]))
    th: dict[str, list] = {}
    for r in runs:
        for t, v in r.get('threads_pct', {}).items():
            th.setdefault(t, []).append(v)
    if th:
        lines.append('web threads % ' + ', '.join(f'{t} {stats(v)}' for t, v in sorted(th.items(), key=lambda kv: -max(kv[1]))[:6] if max(v) >= 0.5))
    if 'draws' in runs[0]:
        lines.append('view draws/s ' + stats([r['draws']['per_s'] for r in runs]) + ', whole-window draws/s ' + stats([r['draws']['full_per_s'] for r in runs]) + ', mean draw area % of window ' + stats([r['draws']['mean_pct'] for r in runs]))
    if 'draws' in runs[0]:
        lines.append('draws by second ' + ' | '.join(' '.join(str(n) for n in r['draws'].get('by_second', [])) for r in runs))
    if 'scrolls' in runs[0]:
        lines.append('feed scroll events ' + stats([r['scrolls'] for r in runs]))
    if 'rafs' in runs[0]:
        lines.append('rAF ' + stats([r['rafs'] * 1000 / r['wall'] for r in runs]) + '/s; mutations ' + stats([r['muts'] * 1000 / r['wall'] for r in runs]) + '/s; by ' + json.dumps(runs[0].get('mutsBy')))
    calls = {}
    for r in runs:
        for k, n in r.get('calls', {}).items():
            calls[k] = calls.get(k, 0) + n
    keys = sum(r.get('keys', 0) for r in runs) or None
    lines.append('backend: ' + (', '.join(f'{k} x{n}' for k, n in sorted(calls.items(), key=lambda kv: -kv[1])) or 'nothing') + (f' over {keys} keys' if keys else ''))
    return f'{mode} ({DISPLAY_KIND} {WIDTH}x{HEIGHT}, damage {DAMAGE}, big {BIG or "-"}, target {TARGET}{", patch " + ",".join(PATCH) if PATCH else ""}{", css " + CSS if CSS else ""}{", css_chat " + CSS_CHAT if CSS_CHAT else ""}{", js " + JS if JS else ""}): ' + '; '.join(lines)


print(f'bench-typing: {DISPLAY_KIND}, {WIDTH}x{HEIGHT}, damage={DAMAGE}, big={BIG or "-"}, {REPS} reps, rate {RATE_MS} ms, '
      f'webkit {WebKit2.get_major_version()}.{WebKit2.get_minor_version()}.{WebKit2.get_micro_version()}, '
      f'load average {open("/proc/loadavg").read().split()[0:3]}')
for mode in MODES:
    runs = []
    for rep in range(REPS):
        r = run(mode)
        if 'error' in r:
            print(f'  {mode} rep {rep}: ERROR {r["error"][:400]}')
            continue
        runs.append(r)
        if rep == 0:
            print(f'  {mode}: damage off {r.get("damage_off")}, rows {r.get("rows")}')
        if 'scrollAt' in r:
            print(f'  {mode} rep {rep} timeline (ms from the span): feed scrolls {r["scrollAt"]}; js {r.get("jsout")}; draws at {r.get("draws", {}).get("at_ms")}')
        if r.get('trace'):
            top = sorted(r['trace'].items(), key=lambda kv: -kv[1][0])[:12]
            print(f'  {mode} rep {rep} renders: ' + '; '.join(f'{k} x{c} {ms:.0f} ms' for k, (c, ms) in top))
    print('bench-typing ' + summarise(mode, runs))
