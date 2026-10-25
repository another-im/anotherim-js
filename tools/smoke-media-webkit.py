#!/usr/bin/env python3
"""Record a voice message and play media files in WebKitGTK -- the engine the
Linux app draws with -- with a given set of GStreamer plugins, and check what
came out.

WebKitGTK answers isTypeSupported and canPlayType from what it believes its
GStreamer can do, and is wrong in both directions when a plugin is missing:
the recorder says yes to Ogg and WebM Opus and then throws NotSupportedError
without gst-plugins-bad's transcodebin, and a video that should play stays
black. So the AppImage's plugin set is checked by doing, not by asking:

    python3 tools/smoke-media-webkit.py [--plugins DIR] [--play DIR] [--x11]

--plugins DIR makes DIR the only GStreamer plugin directory -- an extracted
AppImage's squashfs-root/usr/lib/gstreamer-1.0, say -- so what works here
works in the AppImage. Without it the system's plugins are used.

Recording: for each container ui/src/state/voice-recorder.ts asks for, in its
order, whether isTypeSupported says yes, what MediaRecorder made of 1.5 s of
WebKit's mock microphone (its type and size), and how long the file is when
decoded again (decodeAudioData). The recorder tries the offered types in
that order until one starts, so this fails unless one of them records and
decodes. getUserMedia is granted by the embedder, as
src-tauri/src/app.rs grants it for the app's own page. A WebM recording is
then rewritten as Ogg Opus by ui/src/state/ogg-opus.ts, as the app sends a
voice note, and that is decoded too, and turned back into WebM (what the
voice note player hands an engine that plays no Ogg) and decoded again; the
type the recorder lands on must survive both. The module is bundled with
the UI's esbuild (ui/node_modules, `make ui-install`).

Playing (--play DIR): every file in DIR goes into a muted <video>, once by
its http URL and once from a blob: URL as the app plays an attachment, and
must reach its end or 1.2 s of playback without an error; for a video the
frames are counted and one is drawn to a canvas, which must not be blank.
tools/media-samples/ is such a directory: two seconds of ffmpeg's testsrc2
picture at 160x120 and a 440 Hz tone, as a phone sends them -- H.264 + AAC in
MP4 (libx264 high profile), HEVC + AAC in an iPhone's .mov (libx265, hvc1),
VP8 and VP9 + Opus in WebM, Opus in Ogg and AAC in M4A -- made with

    S="-f lavfi -i testsrc2=size=160x120:rate=25:duration=2
       -f lavfi -i sine=frequency=440:duration=2:sample_rate=48000"
    ffmpeg $S -c:v libx264 -profile:v high -pix_fmt yuv420p -b:v 100k \
        -c:a aac -b:a 32k -movflags +faststart h264-aac.mp4
    ffmpeg $S -c:v libx265 -tag:v hvc1 -pix_fmt yuv420p -b:v 100k \
        -c:a aac -b:a 32k -movflags +faststart hevc-aac.mov
    ffmpeg $S -c:v libvpx -b:v 100k -c:a libopus -b:a 32k vp8-opus.webm
    ffmpeg $S -c:v libvpx-vp9 -b:v 100k -c:a libopus -b:a 32k vp9-opus.webm
    (and the tone alone: -c:a libopus opus.ogg, -c:a aac aac.m4a)

The GStreamer and WebKit warnings printed on the way (the web process's
stderr) are left on stderr: "WebKit wasn't able to find ..." is what a
missing plugin looks like at start.

Needs python-gobject, webkit2gtk-4.1 and broadwayd (gtk3), as
tools/smoke-webkit.py does.
"""
import atexit
import http.server
import json
import os
import pathlib
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time

args = sys.argv[1:]


def opt(name):
    if name not in args:
        return None
    i = args.index(name)
    p = pathlib.Path(args[i + 1]).resolve()
    del args[i:i + 2]
    if not p.is_dir():
        sys.exit(f'{p} is not a directory')
    return p


plugins = opt('--plugins')
play = opt('--play')
# --x11: draw on the X display in $DISPLAY (an Xvfb with Mesa, say) rather
# than broadway, which has no GL: WebKit's GL video sink is only tried where
# GTK has a GL context.
x11 = '--x11' in args
if x11:
    args.remove('--x11')

here = pathlib.Path(__file__).resolve().parent.parent
m = re.search(r'const AUDIO_TYPES = \[([^\]]*)\]', (here / 'ui/src/state/voice-recorder.ts').read_text())
if not m:
    sys.exit('no AUDIO_TYPES list in ui/src/state/voice-recorder.ts')
TYPES = re.findall(r"'([^']+)'", m.group(1))
esbuild = here / 'ui/node_modules/.bin/esbuild'
if not esbuild.exists():
    sys.exit('no ui/node_modules/.bin/esbuild: make ui-install first')
OGG_OPUS = subprocess.run([str(esbuild), str(here / 'ui/src/state/ogg-opus.ts'), '--bundle', '--format=iife',
                           '--global-name=OggOpus', '--log-level=warning'], check=True, capture_output=True, text=True).stdout

# Before GStreamer is loaded anywhere, in this process or the web process
# WebKit spawns (which inherits the environment): only DIR, and a registry of
# its own so one cached from the system's plugins is not reused.
if plugins:
    os.environ['GST_PLUGIN_SYSTEM_PATH_1_0'] = str(plugins)
    os.environ['GST_PLUGIN_PATH_1_0'] = ''
    os.environ.pop('GST_PLUGIN_PATH', None)
    reg = tempfile.mkdtemp(prefix='gst-registry-')
    os.environ['GST_REGISTRY_1_0'] = f'{reg}/registry.bin'

# -- a display with no screen (as tools/smoke-webkit.py) ------------------------

if x11:
    os.environ['GDK_BACKEND'] = 'x11'
else:
    def free_display() -> int:
        for n in range(60, 100):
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
    else:
        sys.exit(f'broadwayd :{display} did not come up')
    os.environ['GDK_BACKEND'] = 'broadway'
    os.environ['BROADWAY_DISPLAY'] = f':{display}'

# -- the page, over http on localhost: a secure context, as tauri:// is ---------

FILES = sorted(p.name for p in play.iterdir() if p.is_file()) if play else []

PAGE = """<!doctype html><meta charset=utf-8><body><script>%s</script><script>
const TYPES = %s, FILES = %s;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const why = (e) => (e && e.name ? e.name + ': ' : '') + ((e && e.message) || String(e));
async function record(stream, type) {
    const row = { type, supported: MediaRecorder.isTypeSupported(type) };
    if (!row.supported) return row;
    try {
        const rec = new MediaRecorder(stream, { mimeType: type });
        const chunks = [];
        rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
        const stopped = new Promise((r) => { rec.onstop = r; });
        const failed = new Promise((_, no) => { rec.onerror = (e) => no(e.error || e); });
        rec.start(250);
        await Promise.race([sleep(1500), failed]);
        rec.stop();
        await Promise.race([stopped, failed, sleep(5000).then(() => { throw new Error('no stop event'); })]);
        const blob = new Blob(chunks, { type: (rec.mimeType || type).split(';')[0] });
        row.mime = rec.mimeType;
        row.bytes = blob.size;
        if (blob.size) {
            const decode = async (bytes) => {
                const ctx = new AudioContext();
                try {
                    const buf = await ctx.decodeAudioData(bytes.slice().buffer);
                    return Math.round(buf.duration * 100) / 100;
                } finally {
                    await ctx.close();
                }
            };
            const bytes = new Uint8Array(await blob.arrayBuffer());
            row.container = OggOpus.sniffContainer(bytes);
            row.decoded = await decode(bytes);
            if (row.container === 'webm') {
                const ogg = OggOpus.webmToOggOpus(bytes);
                if (!ogg) row.ogg = 'not rewritten';
                else {
                    try { row.ogg = await decode(ogg); } catch (e) { row.ogg = 'FAILED ' + why(e); }
                    const back = OggOpus.oggOpusToWebm(ogg);
                    try { row.webm = back ? await decode(back) : 'not rewritten'; } catch (e) { row.webm = 'FAILED ' + why(e); }
                }
            }
        }
    } catch (e) {
        row.error = why(e);
    }
    return row;
}
async function playOne(name, viaBlob) {
    const row = { name: viaBlob ? name + ' (blob:)' : name };
    const v = document.createElement('video');
    v.muted = true;
    v.width = 320; v.height = 240;
    document.body.append(v);
    try {
        const done = new Promise((ok, no) => {
            v.onerror = () => no(new Error('MediaError ' + (v.error && v.error.code) + ' ' + ((v.error && v.error.message) || '')));
            v.onended = ok;
            v.ontimeupdate = () => { if (v.currentTime >= 1.2) ok(); };
        });
        // The app plays a fetched (and decrypted) file from a blob: URL
        // (state/attachments.ts), so each file is played that way too.
        v.src = viaBlob ? URL.createObjectURL(await (await fetch(name)).blob()) : name;
        await v.play();
        await Promise.race([done, sleep(10000).then(() => { throw new Error('stalled at ' + v.currentTime + ' s'); })]);
        row.played = Math.round(v.currentTime * 100) / 100;
        row.size = v.videoWidth + 'x' + v.videoHeight;
        if (v.videoWidth) {
            const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
            row.frames = q ? q.totalVideoFrames : null;
            const c = document.createElement('canvas');
            c.width = 32; c.height = 24;
            const g = c.getContext('2d');
            g.drawImage(v, 0, 0, 32, 24);
            const px = g.getImageData(0, 0, 32, 24).data;
            let lit = 0;
            for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 60) lit++;
            row.lit = lit;
        }
    } catch (e) {
        row.error = why(e);
    }
    v.remove();
    return row;
}
(async () => {
    const out = { rows: [], plays: [] };
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const t of TYPES) out.rows.push(await record(stream, t));
        for (const t of stream.getTracks()) t.stop();
    } catch (e) {
        out.error = why(e);
    }
    for (const f of FILES) {
        out.plays.push(await playOne(f, false));
        out.plays.push(await playOne(f, true));
    }
    window.webkit.messageHandlers.done.postMessage(JSON.stringify(out));
})();
</script>""" % (OGG_OPUS, json.dumps(TYPES), json.dumps(FILES))

serve = pathlib.Path(tempfile.mkdtemp(prefix='media-smoke-'))
(serve / 'index.html').write_text(PAGE)
for f in FILES:
    (serve / f).symlink_to(play / f)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(serve), **kw)

    def log_message(self, *a):
        pass


Quiet.extensions_map.update({'.webm': 'video/webm', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
                             '.mp4': 'video/mp4', '.mov': 'video/quicktime'})
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Quiet)
threading.Thread(target=server.serve_forever, daemon=True).start()

import gi  # noqa: E402

gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

Gtk.init([])
result = {}
loop = GLib.MainLoop()
content = WebKit2.UserContentManager()
content.register_script_message_handler('done')


def on_done(_mgr, js):
    result.update(json.loads(js.get_js_value().to_string()))
    loop.quit()


content.connect('script-message-received::done', on_done)
view = WebKit2.WebView.new_with_user_content_manager(content)
settings = view.get_settings()
settings.set_property('enable-media-stream', True)
settings.set_property('enable-mock-capture-devices', True)
settings.set_property('enable-mediasource', True)


def on_permission(_view, request):
    # As src-tauri/src/app.rs answers it for the app's own page.
    if isinstance(request, WebKit2.UserMediaPermissionRequest):
        request.allow()
        return True
    return False


view.connect('permission-request', on_permission)
win = Gtk.Window()
win.set_default_size(400, 300)
win.add(view)
win.show_all()
view.load_uri(f'http://localhost:{server.server_address[1]}/index.html')
GLib.timeout_add(120000, loop.quit)
loop.run()

if not result:
    sys.exit('FAIL: the page never answered')
print(f'plugins: {plugins or "the system ones"}')
failed = []
if result.get('error'):
    failed.append(f'getUserMedia: {result["error"]}')
print('recording (in voice-recorder.ts order):')
for r in result['rows']:
    if not r['supported']:
        print(f'  {r["type"]:30} not offered')
    elif r.get('error'):
        print(f'  {r["type"]:30} offered, FAILED: {r["error"]}')
    else:
        line = f'  {r["type"]:30} recorded as {r.get("mime")}, {r.get("bytes", 0)} bytes ({r.get("container") or "unknown"}), decodes to {r.get("decoded")} s'
        if 'ogg' in r:
            line += f'; as Ogg Opus {r["ogg"]} s, back as WebM {r.get("webm")} s'
        print(line)
# The recorder tries every offered type in order until one starts
# (voice-recorder.ts): the first that records is the one it lands on.
works = lambda r: r['supported'] and not r.get('error') and r.get('bytes') and r.get('decoded')  # noqa: E731
picked = next((r for r in result['rows'] if works(r)), None)
if not any(r['supported'] for r in result['rows']):
    failed.append('no recording type offered')
elif not picked:
    failed.append('no offered type records')
else:
    print(f'  ok: the recorder lands on {picked["type"]}, which records and decodes')
    # What the app sends: WebM rewritten as Ogg Opus, which must decode
    # here, and as WebM again for a player that plays no Ogg.
    if 'ogg' in picked:
        if not isinstance(picked['ogg'], (int, float)) or not picked['ogg']:
            failed.append(f'its Ogg Opus rewrite does not decode: {picked["ogg"]}')
        elif not isinstance(picked.get('webm'), (int, float)) or not picked['webm']:
            failed.append(f'the Ogg rewritten back as WebM does not decode: {picked.get("webm")}')
        else:
            print('  ok: rewritten as Ogg Opus and back as WebM, both decode')
if FILES:
    print('playing:')
for r in result['plays']:
    if r.get('error'):
        print(f'  {r["name"]:24} FAILED: {r["error"]}')
        failed.append(f'{r["name"]} does not play')
        continue
    line = f'  {r["name"]:24} played to {r["played"]} s'
    if r.get('size') and r['size'] != '0x0':
        line += f', {r["size"]}, {r.get("frames")} frames decoded, {r.get("lit")}/768 sampled pixels lit'
        if not r.get('lit'):
            failed.append(f'{r["name"]} plays black')
            line += ' (BLACK)'
    print(line)
if failed:
    sys.exit('FAIL: ' + '; '.join(failed))
print('ok')
