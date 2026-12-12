#!/usr/bin/env python3
"""make apphost-seal's https server for the web app pages (src-tauri/tests/apphost-web).

    python3 tools/apphost-web-server.py DIR CERT KEY

Prints its port on the first line, then serves DIR over TLS on 127.0.0.1
until killed. The certificate is the run's own (tools/apphost-seal.sh makes
it); the shell trusts it only in a test build (apphost.rs, cfg(test)).
"""
import functools
import http.server
import ssl
import sys


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


d, cert, key = sys.argv[1:4]
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=d))
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
server.socket = ctx.wrap_socket(server.socket, server_side=True)
print(server.server_address[1], flush=True)
server.serve_forever()
