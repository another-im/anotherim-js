#!/usr/bin/env python3
"""`make xdc-seal`: opens tools/xdc-seal-page.mjs's page in Chromium (CHROME)
and in Firefox (FIREFOX, where given), served as tools/serve.py serves it, and
checks that each window of an app is as its page should be (docs/webxdc.md
"A browser tab"). The page around it must differ, or the browser proves nothing.

    tools/xdc-seal.py DIR
"""
import functools
import json
import os
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

from serve import Handler, Server

WINDOWS = ("page", "window", "window in a window", "window by script", "window in a window by script")
# Windows an app makes otherwise: whichever of these it answers.
OTHERS = (
    "marked up: empty", "marked up: blank", "marked up: script address", "marked up: data address", "marked up: object",
    "empty by script", "blank by script", "old frame", "written",
    "script address", "script address, its page", "script address, spelt otherwise", "old frame, script address", "script address, as markup",
    "script address, the app busy", "script address, in a window", "script address, later", "script address, sent there", "script address, by a link",
    "data address", "blob address", "blob address, later",
    "object", "object, its page", "object, script address", "embed", "embed, its page",
    "opened", "opened, script address", "opened, the browser's own", "opened, the browser's own, script address",
)
NONE = ("undefined", "out of reach", "no window", "did not run")
WANTED = {"this page": ("function",), "its own scripts": ("run",), **{w: ("undefined",) for w in WINDOWS}, **{w: NONE for w in OTHERS}}


class Threads(socketserver.ThreadingMixIn, Server):
    daemon_threads = True


def run(root, argv):
    said = {}

    class Page(Handler):
        def do_GET(self):
            if self.path.startswith("/said?"):
                name, has = json.loads(urllib.parse.unquote(self.path[6:]))
                said[name] = has
            super().do_GET()

        def log_message(self, *args):
            pass

    with Threads(("127.0.0.1", 0), functools.partial(Page, directory=root)) as httpd, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        url = f"http://localhost:{httpd.server_address[1]}/"
        browser = subprocess.Popen([a.format(profile=profile) for a in argv] + [url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        end = time.monotonic() + 60
        while time.monotonic() < end and not WANTED.keys() <= said.keys():
            time.sleep(0.2)
        browser.terminate()
        browser.wait(20)
        httpd.shutdown()
    return said


failed = 0
chrome = [os.environ.get("CHROME") or "chromium", "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", "--user-data-dir={profile}"]
browsers = {"chromium": chrome}
if os.environ.get("FIREFOX"):
    browsers["firefox"] = [os.environ["FIREFOX"], "--headless", "--no-remote", "--profile", "{profile}"]
if os.environ.get("CHROME") == "none":
    del browsers["chromium"]
for name, argv in browsers.items():
    said = run(sys.argv[1], argv)
    for key, want in WANTED.items():
        got = said.get(key, "nothing said")
        failed += got not in want
        print(f"{' ok ' if got in want else 'FAIL'}  {name}, {key}: {got}")
print(f"xdc-seal: {failed} failed")
sys.exit(1 if failed else 0)
