#!/usr/bin/env python3
"""Time the start, in WebKitGTK (the Tauri engine): process start -> first
paint -> store open -> chat list drawn -> a chat opened and drawn.

Two subjects:

- `page` (default): the mock build (`make build-mock`) served over HTTP and
  loaded in a fresh WebKit2GTK 4.1 view with an ephemeral context of its
  own, so every run starts a new web process with an empty memory cache;
  the page's own marks (ui/src/startup-trace.ts, `?trace=start`) are read
  back, and the first chat row is clicked once the list is drawn.

      python3 tools/perf/startup-webkit.py page [build/ui-mock]

- `shell`: the desktop app's binary (`cargo build --release --features
  desktop`) under broadway, with ANOTHERIM_TRACE_START=1 and a store of its
  own under a scratch HOME; the shell's steps and the page's line are read
  off its stderr. PERF_ARGS are the app's arguments: `xmpp:JID` opens that
  chat at the start, and the run then goes on until it is drawn (`chat`). A run whose store has no account stops at the welcome
  screen (`open`); PERF_HOME=<dir> reuses a prepared home (copied for each run).

      python3 tools/perf/startup-webkit.py shell [src-tauri/target/release/anotherim]

PERF_REPS (default 7) runs; PERF_LANG picks a language pack (page); PERF_QUERY adds to the page's query (e.g.
`keyring=linux`, `lang=ru`). Every step is printed per run, then the median
and the spread (min..max) per step, with the load average. A benchmark, not
a check: nothing is asserted. docker/run.sh passes no PERF_* variable into
the container: `docker/run.sh web env PERF_REPS=9 python3 tools/perf/...`.
"""
import functools
import http.server
import json
import os
import pathlib
import re
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import atexit

print = functools.partial(print, flush=True)  # noqa: A001

SUBJECT = sys.argv[1] if len(sys.argv) > 1 else 'page'
REPS = int(os.environ.get('PERF_REPS') or 7)
QUERY = os.environ.get('PERF_QUERY', '')
# PERF_LANG=ru (page): the language picked, so its pack is loaded at the start.
LANG = os.environ.get('PERF_LANG', '')
STEPS = ['run', 'setup', 'window', 'tacky', 'ready', 'first-frame', 'page', 'script', 'language', 'views', 'shell', 'paint', 'backend', 'open', 'begun', 'list', 'click', 'chat']


def free_display() -> int:
    for n in range(60, 120):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + n)) != 0:
                return n
    sys.exit('no free broadway display')


def start_broadway() -> None:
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


def summary(runs: list[dict]) -> None:
    print(f'load average: {open("/proc/loadavg").read().split()[:3]}')
    keys = [k for k in STEPS if any(k in r for r in runs)] + sorted({k for r in runs for k in r if k not in STEPS and isinstance(r[k], (int, float))})
    for k in keys:
        vals = [r[k] for r in runs if isinstance(r.get(k), (int, float))]
        if vals:
            unit = 'KB' if k.startswith('kb-') else '' if k.startswith('res-') else 'ms'
            print(f'  {k:>14}: median {statistics.median(vals):7.0f} {unit:2}   spread {min(vals):.0f}..{max(vals):.0f}   n={len(vals)}')


# PERF_TRACE=1 (page): what held the main thread before the list was drawn --
# every Lit element's updates (render and commit) by element, and every task
# over 2 ms seen by a MessageChannel loop -- printed for the first run.
RENDERS_JS = r"""
(() => {
    const T = window.__startRenders = {};
    const def = customElements.define.bind(customElements);
    customElements.define = function (name, cls, opts) {
        const p = cls.prototype, orig = p.update, render = p.render;
        // render() alone as well, `<name>.render`: the template's own work, apart from the commit to the DOM.
        if (typeof render === 'function' && Object.prototype.hasOwnProperty.call(p, 'render')) {
            Object.defineProperty(p, 'render', { configurable: true, writable: true, value: function () {
                if (performance.getEntriesByName('aim:chat').length) return render.call(this);
                const key = (performance.getEntriesByName('aim:list').length ? 'chat ' : 'list ') + name + '.render';
                const t = performance.now();
                try { return render.call(this); } finally { const d = performance.now() - t, e = T[key] || (T[key] = [0, 0, 0]); e[0]++; e[1] += d; e[2] = Math.max(e[2], d); }
            } });
        }
        if (typeof orig === 'function') {
            Object.defineProperty(p, 'update', { configurable: true, writable: true, value: function (ch) {
                if (performance.getEntriesByName('aim:chat').length) return orig.call(this, ch);
                const key = (performance.getEntriesByName('aim:list').length ? 'chat ' : 'list ') + name;
                const t = performance.now();
                try { return orig.call(this, ch); } finally { const d = performance.now() - t, e = T[key] || (T[key] = [0, 0, 0]); e[0]++; e[1] += d; e[2] = Math.max(e[2], d); }
            } });
        }
        return def(name, cls, opts);
    };
    const B = window.__startBusy = [];
    let last = performance.now();
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
        const now = performance.now();
        if (now - last > 2) B.push([Math.round(last), Math.round(now - last)]);
        last = now;
        if (!performance.getEntriesByName('aim:chat').length) ch.port2.postMessage(0);
    };
    ch.port2.postMessage(0);
})();
"""


def page() -> None:
    # Several builds are loaded in turn, one run of each per round, so a
    # before and an after see the same load.
    roots = [pathlib.Path(r).resolve() for r in (sys.argv[2:] or ['build/ui-mock'])]
    for root in roots:
        if not (root / 'index.html').exists():
            sys.exit(f'{root}/index.html is missing; run `make build-mock` first')
    start_broadway()
    # PERF_BACKEND=worker: the web build (dist/web, the wasm worker under
    # tacky/) on a fresh store, which stops at the welcome screen: PERF_UNTIL=open.
    backend = os.environ.get('PERF_BACKEND') or 'mock'
    until = os.environ.get('PERF_UNTIL') or 'list'
    urls = {}
    for root in roots:
        class Quiet(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *a, root=root, **kw):
                super().__init__(*a, directory=str(root), **kw)

            def log_message(self, *a):
                pass

        Quiet.extensions_map['.js'] = 'text/javascript'
        Quiet.extensions_map['.wasm'] = 'application/wasm'
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        urls[root] = f'http://127.0.0.1:{server.server_address[1]}/?backend={backend}&quiet&trace=start' + (f'&{QUERY}' if QUERY else '')

    import gc
    import gi
    gi.require_version('Gtk', '3.0')
    gi.require_version('WebKit2', '4.1')
    from gi.repository import GLib, Gtk, WebKit2
    Gtk.init([])
    gc.disable()  # as tools/smoke-webkit.py: collected between runs, never under WebKit
    shell = "document.querySelector('aim-app-shell').shadowRoot"
    first_row = f"{shell}.querySelector('aim-chat-list').shadowRoot.querySelector('li button')"
    read = ("JSON.stringify({ renders: window.__startRenders || {}, busy: window.__startBusy || [], requests: window.__aimStartRequests || '', origin: performance.timeOrigin, marks: Object.fromEntries(performance.getEntriesByType('mark')"
            ".filter((m) => m.name.startsWith('aim:')).map((m) => [m.name.slice(4), m.startTime])),"
            " res: performance.getEntriesByType('resource').map((r) => [r.name.replace(location.origin, ''), r.initiatorType, r.startTime, r.responseEnd, r.encodedBodySize || r.transferSize || 0]) })")
    runs: dict = {r: [] for r in roots}
    for rep, root in ((n, r) for n in range(REPS) for r in roots):
        url = urls[root]
        loop = GLib.MainLoop()
        win = Gtk.Window()
        win.set_default_size(1400, 800)
        view = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
        view.get_user_content_manager().add_script(WebKit2.UserScript(
            "try { localStorage.setItem('anotherim.theme', 'night'); localStorage.setItem('anotherim.delivery.seen', '1');"
            + (f" localStorage.setItem('anotherim.language', '{LANG}');" if LANG else '') + " } catch (e) {}",
            WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
        if os.environ.get('PERF_TRACE'):
            view.get_user_content_manager().add_script(WebKit2.UserScript(
                RENDERS_JS, WebKit2.UserContentInjectedFrames.TOP_FRAME, WebKit2.UserScriptInjectionTime.START, None, None))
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

        def poll(js, then, t0=None):
            t0 = t0 or time.monotonic()

            def seen(v):
                if v == 'true':
                    then()
                elif time.monotonic() - t0 > 60:
                    out['error'] = f'timed out: {js}'
                    loop.quit()
                else:
                    GLib.timeout_add(20, lambda: (poll(js, then, t0), False)[1])
            evaluate(f'String(!!({js}))', seen)

        def listed():
            # The click as a person's: on the first row, its time marked first.
            evaluate(f"performance.mark('aim:click'); {first_row}.click(); ''", lambda _: poll("performance.getEntriesByName('aim:chat').length > 0", done))

        def done():
            def got(v):
                d = json.loads(v)
                shift = d['origin'] - out['t0']
                r = {'page': shift}
                r.update({k: v + shift for k, v in d['marks'].items()})
                if 'chat' in d['marks']:
                    r['click->chat'] = d['marks']['chat'] - d['marks']['click']
                before = [x for x in d['res'] if x[3] <= d['marks'][until]]
                r[f'res-before-{until}'] = len(before)
                r[f'kb-before-{until}'] = round(sum(x[4] for x in before) / 1024)
                out['run'] = r
                out['res'] = d['res']
                out['requests'] = d['requests']
                out['renders'] = d['renders']
                out['busy'] = d['busy']
                loop.quit()
            evaluate(read, got)

        out['t0'] = time.time() * 1000
        view.load_uri(url)
        poll(f"performance.getEntriesByName('aim:{until}').length > 0", listed if until == 'list' else done)
        GLib.timeout_add(90_000, lambda: (out.setdefault('error', 'run timed out'), loop.quit(), False)[2])
        loop.run()
        win.destroy()
        gc.collect()
        if 'error' in out:
            print(f'run {rep}: {out["error"]}')
            continue
        r = out['run']
        runs[root].append(r)
        print(f'run {rep} {root.name}: ' + ' '.join(f'{k}={v:.0f}' for k, v in r.items()))
        if rep == 0:
            print('   ', out['requests'])
            if out['renders']:
                for phase in ('list', 'chat'):
                    top = sorted(((k[len(phase) + 1:], v) for k, v in out['renders'].items() if k.startswith(phase + ' ')), key=lambda kv: -kv[1][1])[:12]
                    print(f'    renders before {phase}: ' + ', '.join(f'{k} {n}x {ms:.0f}ms (max {mx:.0f})' for k, (n, ms, mx) in top))
                print('    tasks over 2 ms (start, ms): ' + ' '.join(f'{a + out["run"]["page"]:.0f}:{b}' for a, b in out['busy']))
        if rep == 0 and os.environ.get('PERF_RESOURCES'):
            for name, kind, s, e, size in sorted(out['res'], key=lambda x: x[2]):
                print(f'    {s:7.0f} {e:7.0f} {size / 1024:7.1f} KB {kind:>8} {name}')
    for root in roots:
        print(root.name)
        summary(runs[root])


def shell() -> None:
    # Several binaries are run in turn, one run of each per round, so a
    # before and an after see the same load.
    binaries = [pathlib.Path(b).resolve() for b in (sys.argv[2:] or ['src-tauri/target/release/anotherim'])]
    for binary in binaries:
        if not binary.exists():
            sys.exit(f'{binary} is missing')
    # broadwayd's socket is under the runtime directory, which GLib takes
    # from the cache directory when unset: one of its own, shared with the app.
    os.environ.setdefault('XDG_RUNTIME_DIR', tempfile.mkdtemp(prefix='perf-run-'))
    os.chmod(os.environ['XDG_RUNTIME_DIR'], 0o700)
    for k in ('WAYLAND_DISPLAY', 'DISPLAY', 'ANOTHERIM_DEBUG_LEVEL', 'ANOTHERIM_DEBUG_FILE', 'ANOTHER_IM_PROFILE'):
        os.environ.pop(k, None)
    start_broadway()
    prepared = os.environ.get('PERF_HOME')
    # Until the list is drawn where the store has an account, else the
    # welcome screen's `open` (the page says its line at `list` only, so a
    # store with no account is read from the shell's steps and the page's
    # requests alone, and given PERF_WAIT seconds).
    wait = float(os.environ.get('PERF_WAIT') or 8)
    runs: dict = {b: [] for b in binaries}
    step = re.compile(r'anotherim: start (\S+) \+(\d+)')
    marks = re.compile(r'start: (page=.*?)(?:\s+\S+=frontend\.start)?$')
    asked = re.compile(r'start requests: (.*)$')
    for rep, binary in ((r, b) for r in range(REPS) for b in binaries):
        home = tempfile.mkdtemp(prefix='perf-start-')
        if prepared:
            shutil.copytree(prepared, home, dirs_exist_ok=True, symlinks=True)
        env = dict(os.environ, HOME=home, XDG_DATA_HOME=f'{home}/.local/share', XDG_CONFIG_HOME=f'{home}/.config',
                   XDG_CACHE_HOME=f'{home}/.cache', ANOTHERIM_TRACE_START='1')
        if os.environ.get('PERF_DEBUG_LEVEL'):
            env['ANOTHERIM_DEBUG_LEVEL'] = os.environ['PERF_DEBUG_LEVEL']
        proc = subprocess.Popen(['dbus-run-session', '--', str(binary), *os.environ.get('PERF_ARGS', '').split()], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        r: dict = {}
        said = {'requests': ''}

        def read():
            for l in proc.stderr:
                l = l.rstrip('\n')
                if os.environ.get('PERF_VERBOSE'):
                    print('   ', l[:300])
                if m := step.search(l):
                    r.setdefault(m.group(1), int(m.group(2)))
                elif m := asked.search(l):
                    said['requests'] = m.group(1)
                elif m := marks.search(l):
                    for part in m.group(1).split():
                        k, _, v = part.partition('=')
                        try:
                            r[k] = float(v)
                        except ValueError:
                            pass
        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        deadline = time.monotonic() + (60 if prepared else wait)
        until = 'chat' if 'xmpp:' in os.environ.get('PERF_ARGS', '') else 'list'
        while time.monotonic() < deadline and not (until in r if prepared else False):
            time.sleep(0.05)
        time.sleep(0.5)
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(home, ignore_errors=True)
        runs[binary].append(r)
        print(f'run {rep} {binary.name}: ' + ' '.join(f'{k}={v:.0f}' for k, v in r.items()))
        if rep == 0 and said['requests']:
            print('   ', said['requests'])
    for binary in binaries:
        print(binary.name)
        summary(runs[binary])


{'page': page, 'shell': shell}[SUBJECT]()
