#!/usr/bin/env python3
"""The desktop half of tools/perf/first-picture: juliet in the desktop app
itself (the release binary: Tauri, WebKitGTK, libtacky linked in) under
broadway and a session bus of its own, the senders on libtacky's native
client (native.tcl, driven through files as browser.mjs drives it).

    desktop.py STATE APP FP_ACCOUNT XMPP_PORT CA

APP is src-tauri/target/release/anotherim, FP_ACCOUNT the example that puts
juliet's account in a fresh store (src-tauri/examples/fp_account.rs). The
app runs with --debug-level info, so the page's timing lines reach its
stderr: one `timing: painted` line per picture (state/media-timing.ts),
each stage in ms from the row's ask (`want`); the line's arrival here is
also timed from the moment the chat was asked for (the app's start with
`xmpp:JID`, or a second launch with it, which the running app takes).

Scenarios: cold (twenty pictures sent while the app is closed, then the app
started on that chat), restart (started on it again), live (twenty more
from another sender while the app is open, then that chat opened by a
second launch). Results: STATE/results-desktop.txt.
"""
import json, os, pathlib, re, shutil, socket, subprocess, sys, tempfile, threading, time

state = pathlib.Path(sys.argv[1]).resolve()
app, seed, port, ca = sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]
ACC, ROMEO, TEST = 'juliet@example.local', 'romeo@example.local', 'test@example.local'
only = os.environ.get('FP_ONLY', '').split()
out = state / 'results-desktop.txt'
n = 0


def native(*argv, timeout=600):
    global n
    n += 1
    tmp = state / f'web.cmd.{n}.tmp'
    tmp.write_text(json.dumps([str(a) for a in argv]))
    tmp.rename(state / f'web.cmd.{n}')
    end = time.monotonic() + timeout
    res = state / f'native.res.{n}'
    while time.monotonic() < end:
        if res.exists():
            r = json.loads(res.read_text())
            if 'error' in r:
                raise RuntimeError(f'native {argv[0]}: {r["error"]}')
            return r['ok']
        time.sleep(0.2)
    raise RuntimeError(f'native never answered {argv}')


def broadway():
    for d in range(60, 120):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + d)) != 0:
                break
    p = subprocess.Popen(['broadwayd', f':{d}'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        with socket.socket() as s:
            if s.connect_ex(('127.0.0.1', 8080 + d)) == 0:
                break
        time.sleep(0.1)
    return p, {'GDK_BACKEND': 'broadway', 'BROADWAY_DISPLAY': f':{d}'}


home = pathlib.Path(tempfile.mkdtemp(prefix='fp-desktop-'))
run = home / 'run'
run.mkdir(mode=0o700)
os.environ['XDG_RUNTIME_DIR'] = str(run)
bw, disp = broadway()
env = dict(os.environ, HOME=str(home), XDG_DATA_HOME=f'{home}/.local/share', XDG_CONFIG_HOME=f'{home}/.config',
           XDG_CACHE_HOME=f'{home}/.cache', ANOTHERIM_TRACE_START='1', **disp)
for k in ('WAYLAND_DISPLAY', 'DISPLAY', 'ANOTHERIM_DEBUG_FILE', 'ANOTHER_IM_PROFILE'):
    env.pop(k, None)
# One session bus for the app and its second launches (the single-instance hand-over is on it).
bus = subprocess.Popen(['dbus-daemon', '--session', '--nofork', '--print-address'], stdout=subprocess.PIPE, text=True, env=env)
env['DBUS_SESSION_BUS_ADDRESS'] = bus.stdout.readline().strip()

timing = re.compile(r'timing: (painted|done) (.*)$')


class App:
    """The app running on JID, its stderr read as it comes."""

    def __init__(self, jid, tag):
        self.lines = []
        self.pics = {}
        self.t0 = time.monotonic()
        self.log = open(state / f'desktop-{tag}.log', 'w')
        self.proc = subprocess.Popen([app, '--debug-level', os.environ.get('FP_DEBUG_LEVEL') or 'info', f'xmpp:{jid}'], env=env, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.PIPE, text=True, errors='replace')
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for l in self.proc.stderr:
            now = time.monotonic()
            self.log.write(f'{now - self.t0:8.3f} {l}')
            m = timing.search(l)
            if not m:
                continue
            f = dict(p.split('=', 1) for p in m.group(2).split() if '=' in p)
            name = by_size(f.get('bytes', ''), f.get('pic') or f.get('url', ''))
            e = self.pics.setdefault(name, {})
            e.setdefault(m.group(1), now)
            e.setdefault('fields', f)
            if m.group(1) == 'painted':
                e['fields'] = f

    def wait(self, names, since, secs=40):
        end = time.monotonic() + secs
        while time.monotonic() < end and not all('painted' in self.pics.get(x, {}) for x in names):
            time.sleep(0.05)
        time.sleep(0.5)
        return {x: self.pics.get(x, {}) for x in names}

    def stop(self):
        self.proc.terminate()
        try:
            self.proc.wait(10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        self.log.close()


STAGES = ['kept-ask', 'kept-answer', 'cache-read', 'download-start', 'download-done', 'decrypt-done',
          'decode-wait', 'decode-start', 'decode-done', 'done', 'paint']


def report(name, pics, since, visible):
    rows = []
    for x, e in pics.items():
        f = e.get('fields', {})
        rows.append([x, f.get('via', ''), 'y' if x in visible else '-',
                     round((e['painted'] - since) * 1000) if 'painted' in e else '',
                     *[f.get(k, '') for k in STAGES]])
    vis = [r for r in rows if r[2] == 'y' and r[3] != '']
    worst = max((r[3] for r in vis), default=None)
    text = [f'== desktop {name}: in view (as the web run lays them out) painted by {worst} ms after the chat was asked for',
            '\t'.join(['name', 'via', 'inview', 'painted-since-ask', *STAGES])]
    text += ['\t'.join(map(str, r)) for r in rows]
    s = '\n'.join(text)
    print(s, flush=True)
    with open(out, 'a') as fh:
        fh.write(s + '\n\n')


PICS = pathlib.Path(os.environ['FP_PICS'])


def names():
    return [l.split('\t')[0] for l in (PICS / 'manifest.tsv').read_text().split('\n') if l]


def by_size(n, fallback):
    """The picture a timing line is about, by the bytes fetched: the file's, or its AES-GCM ciphertext's (16 more)."""
    try:
        n = int(n)
    except ValueError:
        return fallback
    for x in names():
        size = (PICS / x).stat().st_size
        if n in (size, size + 16):
            return x
    return fallback


rc = 0
try:
    while not (state / 'native.up').exists():
        time.sleep(0.25)
    native('ping')
    r = subprocess.run([seed, ACC, 'julietpass', '127.0.0.1', port, ca], env=env, capture_output=True, text=True, timeout=180)
    print('fp_account:', r.stdout.strip().replace('\n', ' | ')[:600], r.stderr.strip()[-400:], flush=True)
    if r.returncode != 0:
        raise RuntimeError('fp_account failed')
    native('devices', ROMEO, 2)
    native('devices', TEST, 2)
    pics = names()
    if not only or 'cold' in only:
        print('romeo sent in', native('send', ROMEO, 'cold'), 'ms', flush=True)
        a = App(ROMEO, 'cold')
        got = a.wait(pics, a.t0)
        a.stop()
        report('cold (since the app was started)', got, a.t0, pics[-3:])
    if not only or 'restart' in only or 'live' in only:
        a = App(ROMEO, 'restart')
        got = a.wait(pics, a.t0)
        if not only or 'restart' in only:
            report('restart (since the app was started)', got, a.t0, pics[-3:])
        if not only or 'live' in only:
            time.sleep(2)
            print('test sent in', native('send', TEST, 'live'), 'ms', flush=True)
            time.sleep(2)
            a.pics.clear()
            t = time.monotonic()
            subprocess.run([app, f'xmpp:{TEST}'], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
            got = a.wait(pics, t)
            report('live (since the second launch asked for the chat)', got, t, pics[:3])
        a.stop()
except Exception as e:  # noqa: BLE001
    rc = 1
    print('FAIL', e, flush=True)
    with open(out, 'a') as fh:
        fh.write(f'FAIL desktop: {e}\n')
finally:
    bus.kill()
    bw.kill()
    shutil.rmtree(home, ignore_errors=True)
sys.exit(rc)
