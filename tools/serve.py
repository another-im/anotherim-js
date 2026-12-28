#!/usr/bin/env python3
"""A static server for dist/web, for looking at the thing.

Python's own `http.server` would almost do, and the "almost" is the reason this
exists: it has no MIME type for `.wasm`, so the 10MB module arrives as
`application/octet-stream` and `WebAssembly.instantiateStreaming` refuses it.
Emscripten catches that and falls back to downloading the whole thing into an
ArrayBuffer first, so the page still works -- slower, with a console warning
that looks like a bug in the build. Naming the type costs three lines.

The rest is what a demo server owes you: no caching, so a rebuild is one
reload rather than a puzzle, and a log line per request.

Not a deployment. It is single-threaded, it serves the tree as it finds it, and
it binds the loopback interface unless a host is named: `0.0.0.0` opens it to
the local network, for a phone on the same Wi-Fi. Mind that a browser treats
only localhost as a secure context: over a LAN address the page loads but the
service worker and Web Push do not, so a phone test of push goes through
`adb reverse tcp:8000 tcp:8000` and http://localhost:8000 on the phone instead.

    tools/serve.py [directory] [port] [host]
"""
import functools
import http.server
import mimetypes
import os
import re
import socketserver
import sys

mimetypes.add_type("application/wasm", ".wasm")
# Emscripten's preloaded filesystem. Its type does not matter to the browser --
# the loader fetches it as an ArrayBuffer -- but octet-stream is the honest
# answer and saves the guessing.
mimetypes.add_type("application/octet-stream", ".data")

# The same policy ui/index.html carries in its <meta>, as a header on every
# response. The meta tag governs the page alone; the worker that runs the wasm
# backend and the service worker take theirs from the headers of their own
# scripts, which is why a server has to send it too. Kept in step with the
# meta by hand -- the comment there says what each source is for.
CSP = (
    "default-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "media-src 'self' blob:; "
    "connect-src 'self' https: wss: ipc: http://ipc.localhost; "
    "worker-src 'self'; "
    "frame-src 'self'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)
# A webxdc app's frame (ui/public/xdc-frame.html, docs/webxdc.md) has a
# policy of its own in place of CSP: sandboxed, inline code (the app is one
# document), nothing on the network, framed by this site alone. The same as
# docker/web-image.nginx.conf's and ui/src/protocol/webxdc.ts's XDC_FRAME_CSP.
# A gateway's web app in a browser tab (ui/public/web-frame.html,
# docs/webapps.md): the page of ours that frames the app's https page, as
# docker/web-image.nginx.conf serves it.
WEB_FRAME_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; "
    "frame-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
)
# An app with an origin of its own (docs/webxdc.md): the page of ours that
# frames that origin, and what the origin itself answers with
# (docker/web-image.apps.conf). Here it is http://<name>.apps.localhost.
XDC_RELAY_CSP = (
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; "
    "frame-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
)
XDC_BOOT_CSP = "default-src 'none'; script-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors "
SITES = "http://localhost:* http://127.0.0.1:*"
XDC_FRAME_CSP = (
    "default-src 'none'; "
    "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' data: blob:; "
    "style-src 'unsafe-inline' data: blob:; "
    "img-src data: blob:; media-src data: blob:; font-src data: blob:; "
    "connect-src data: blob:; frame-src 'none'; object-src 'none'; "
    "form-action 'none'; base-uri 'none'; webrtc 'block'; frame-ancestors 'self'; "
    "sandbox allow-scripts allow-forms allow-modals"
)
# ANOTHER_IM_SERVE_CONNECT adds sources to connect-src, for a test rig whose
# servers a deployment would not have (tools/e2e-web-voice: a loopback SFU
# on plain ws:); the page's meta must say the same to let them through.
if os.environ.get("ANOTHER_IM_SERVE_CONNECT"):
    CSP = CSP.replace("connect-src 'self' https: wss:", "connect-src 'self' https: wss: " + os.environ["ANOTHER_IM_SERVE_CONNECT"], 1)


class Handler(http.server.SimpleHTTPRequestHandler):
    # Whether the host asked for is one under the apps' host: nothing but the loader is there.
    def app_origin(self):
        return re.match(r"^([0-9a-f]{32}\.|.*\.apps\.localhost(:|$))", self.headers.get("Host") or "") is not None

    def end_headers(self):
        # A browser that cached tacky.wasm across a rebuild is the single most
        # confusing thing that can happen here: the page looks fine and the
        # backend is last week's.
        self.send_header("Cache-Control", "no-store")
        path = self.path.partition("?")[0].partition("#")[0]
        if self.app_origin():
            self.send_header("Content-Security-Policy", XDC_BOOT_CSP + SITES)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            if path == "/xdc-app/sw.js":
                self.send_header("Service-Worker-Allowed", "/")
            super().end_headers()
            return
        relay = path.endswith("/xdc-relay.html")
        xdc = path.endswith("/xdc-frame.html")
        web = path.endswith("/web-frame.html")
        self.send_header("Content-Security-Policy", XDC_FRAME_CSP if xdc else WEB_FRAME_CSP if web else relay_csp() if relay else CSP)
        if xdc or web or relay:
            self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    # Single-page app: the UI has no routes yet, but a 404 on a reload is a
    # trap worth closing before it is one.
    def send_head(self):
        if self.app_origin():
            if self.path.partition("?")[0] not in ("/xdc-app/boot.html", "/xdc-app/boot.js", "/xdc-app/sw.js"):
                self.send_error(404)
                return None
            return super().send_head()
        # Nothing of the site goes into a frame but the loader pages
        # (docs/webxdc.md, docs/webapps.md): an app navigating its frame to a
        # page of ours gets nothing (docker/web-image.nginx.conf does the same).
        if self.headers.get("Sec-Fetch-Dest") == "iframe" and not self.path.partition("?")[0].endswith(("/xdc-frame.html", "/web-frame.html", "/xdc-relay.html")):
            self.send_error(403)
            return None
        # A conference link (ui/src/state/guest-link.ts): /m/ROOM/TOKEN and
        # the landing pages /m/ and /i/ go to the app's root, the link in the
        # fragment (docker/web-image.nginx.conf does the same).
        to = guest_redirect(self.path.partition("?")[0])
        if to is not None:
            self.send_response(302)
            self.send_header("Location", to)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        # A browser tab's OAuth sign-in comes back to /oauth/callback, which
        # is oauth/callback.html (docker/web-image.nginx.conf does the same).
        bare, _, query = self.path.partition("?")
        if bare == "/oauth/callback":
            self.path = "/oauth/callback.html" + ("?" + query if query else "")
        path = self.translate_path(self.path)
        if not os.path.exists(path) and "." not in os.path.basename(path):
            self.path = "/"
        return super().send_head()


def relay_csp():
    """XDC_RELAY_CSP, and http on *.localhost, which only this server has."""
    return XDC_RELAY_CSP.replace("frame-src https:", "frame-src https: http://*.localhost:*")


def guest_redirect(path):
    """Where a conference link's path goes, or None: `/m/ROOM/TOKEN` to the
    root with `#xmpp:ROOM?join;password=TOKEN`, `/m/` and `/i/` (whose
    fragment carries the link, kept by the browser across the redirect) to
    the root, `/m/TOKEN`, which names no room, to `#m/TOKEN` for the app to
    say so, and anything else under them to the root. Under any prefix the
    app is served at."""
    # The room and the token by a strict class (no CR, LF or quote ever reaches the header).
    m = re.match(r"^(.*?)/m/([A-Za-z0-9._~-]+(?:@|%40)[A-Za-z0-9.-]+)/([A-Za-z0-9._~-]+)/?$", path)
    if m:
        return f"{m.group(1)}/#xmpp:{m.group(2).replace('%40', '@')}?join;password={m.group(3)}"
    m = re.match(r"^(.*?)/m/([A-Za-z0-9._~-]+)/?$", path)
    if m:
        return f"{m.group(1)}/#m/{m.group(2)}"
    m = re.match(r"^(.*?)/[mi](?:/.*)?$", path)
    if m:
        return f"{m.group(1)}/"
    return None


class Server(socketserver.TCPServer):
    # Without this, restarting inside the kernel's TIME_WAIT window fails with
    # "address already in use", which for a demo server is pure friction.
    allow_reuse_address = True


def main(argv):
    root = argv[1] if len(argv) > 1 else "dist/web"
    port = int(argv[2]) if len(argv) > 2 else 8000  # 0 = any free one
    host = argv[3] if len(argv) > 3 else "127.0.0.1"
    if not os.path.isdir(root):
        sys.exit(f"{root} is not there yet -- `make web` builds it")
    handler = functools.partial(Handler, directory=root)
    with Server((host, port), handler) as httpd:
        # The port actually bound, which is not the one asked for when that was
        # 0 -- tools/smoke-web.mjs asks for 0 so that two runs cannot collide,
        # and reads the answer back off this line.
        #
        # Flushed, because it is also the readiness signal and python buffers
        # stdout whenever it is a pipe rather than a terminal.
        bound = httpd.server_address[1]
        shown = "localhost" if host in ("127.0.0.1", "localhost") else host
        print(f"serving {root} at http://{shown}:{bound}/  (ctrl-c to stop)", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print()


if __name__ == "__main__":
    main(sys.argv)
