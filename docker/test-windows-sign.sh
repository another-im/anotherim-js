#!/usr/bin/env bash
# docker/windows-sign.sh's own test, inside docker/windows.Dockerfile
# (`make windows-smoke` runs it first; it needs no backend and no build):
# which service the variables name, the signature check on a PE file, the
# Azure path's jsign call (a stand-in jsign on PATH that records its
# arguments and stamps a certificate table), and the SignPath path against a
# local stand-in of its API: upload, waiting, download over the original,
# and a request that ends Failed. No real service is reached.
set -euo pipefail

app=$(cd "$(dirname "$0")/.." && pwd)
sign=$app/docker/windows-sign.sh
T=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$T"' EXIT
fails=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fails=$((fails + 1)); }
check() { local what=$1; shift; if "$@"; then ok "$what"; else bad "$what"; fi; }

for v in $(compgen -e); do
    case $v in AZURE_*|SIGNPATH_*) unset "$v" ;; esac
done

# A PE file to sign: the smallest exe MinGW makes.
printf 'int main(void){return 0;}\n' > "$T/t.c"
x86_64-w64-mingw32-gcc -o "$T/t.exe" "$T/t.c"

# Gives a PE file a certificate table (what a signer adds; the bytes need
# not be a real signature for windows-sign.sh --signed).
cat > "$T/stamp.py" <<'PY'
import struct, sys
p = sys.argv[1]
d = bytearray(open(p, 'rb').read())
pe = struct.unpack_from('<I', d, 0x3c)[0]
opt = pe + 24
dirs = opt + (96 if struct.unpack_from('<H', d, opt)[0] == 0x10b else 112)
off = len(d)
d += b'\0' * 16
struct.pack_into('<II', d, dirs + 32, off, 16)
open(p, 'wb').write(d)
PY

echo "== the service the variables name"
check "nothing set: none" test "$("$sign" --provider)" = none
check "Azure with a token: azure" test "$(AZURE_TRUSTED_SIGNING_ENDPOINT=https://weu.codesigning.azure.net AZURE_TRUSTED_SIGNING_ACCOUNT=a AZURE_TRUSTED_SIGNING_PROFILE=p AZURE_ACCESS_TOKEN=t "$sign" --provider)" = azure
check "Azure with an app registration: azure" test "$(AZURE_TRUSTED_SIGNING_ENDPOINT=e AZURE_TRUSTED_SIGNING_ACCOUNT=a AZURE_TRUSTED_SIGNING_PROFILE=p AZURE_TENANT_ID=t AZURE_CLIENT_ID=c AZURE_CLIENT_SECRET=s "$sign" --provider)" = azure
check "Azure without credentials fails" bash -c '! AZURE_TRUSTED_SIGNING_ENDPOINT=e AZURE_TRUSTED_SIGNING_ACCOUNT=a AZURE_TRUSTED_SIGNING_PROFILE=p "$0" --provider 2>/dev/null' "$sign"
check "Azure half set fails and names what is missing" bash -c 'AZURE_TRUSTED_SIGNING_ENDPOINT=e AZURE_ACCESS_TOKEN=t "$0" --provider 2>&1 | grep -q AZURE_TRUSTED_SIGNING_ACCOUNT' "$sign"
check "SignPath: signpath" test "$(SIGNPATH_API_TOKEN=t SIGNPATH_ORGANIZATION_ID=o SIGNPATH_PROJECT_SLUG=p SIGNPATH_SIGNING_POLICY_SLUG=s "$sign" --provider)" = signpath
check "SignPath half set fails" bash -c '! SIGNPATH_API_TOKEN=t "$0" --provider 2>/dev/null' "$sign"
check "both set fails" bash -c '! SIGNPATH_API_TOKEN=t AZURE_ACCESS_TOKEN=t AZURE_TRUSTED_SIGNING_ENDPOINT=e "$0" --provider 2>/dev/null' "$sign"
check "signing with nothing configured fails" bash -c '! "$0" "$1" 2>/dev/null' "$sign" "$T/t.exe"

echo "== the signature check"
check "a fresh exe is not signed" bash -c '! "$0" --signed "$1"' "$sign" "$T/t.exe"
cp "$T/t.exe" "$T/stamped.exe"; python3 "$T/stamp.py" "$T/stamped.exe"
check "an exe with a certificate table is" "$sign" --signed "$T/stamped.exe"
echo "not a PE" > "$T/text.exe"
check "a file that is no PE is not" bash -c '! "$0" --signed "$1"' "$sign" "$T/text.exe"

echo "== Azure Trusted Signing through jsign"
mkdir -p "$T/bin"
cat > "$T/bin/jsign" <<EOF
#!/bin/sh
printf '%s\n' "\$@" > "$T/jsign.args"
env | grep '^ANOTHERIM_AZURE_TOKEN=' > "$T/jsign.env" || true
for last; do :; done
python3 "$T/stamp.py" "\$last"
EOF
chmod +x "$T/bin/jsign"
cp "$T/t.exe" "$T/azure.exe"
if PATH=$T/bin:$PATH AZURE_TRUSTED_SIGNING_ENDPOINT=https://weu.codesigning.azure.net/ AZURE_TRUSTED_SIGNING_ACCOUNT=acct \
    AZURE_TRUSTED_SIGNING_PROFILE=prof AZURE_ACCESS_TOKEN=secret-token "$sign" "$T/azure.exe" 2>"$T/azure.err"; then
    ok "signed through jsign"
else
    bad "signed through jsign: $(cat "$T/azure.err")"
fi
check "jsign got the Trusted Signing store, host, alias and Microsoft's TSA" bash -c '
    a=$(tr "\n" " " < "$0")
    case $a in *"--storetype TRUSTEDSIGNING --keystore weu.codesigning.azure.net --storepass env:ANOTHERIM_AZURE_TOKEN --alias acct/prof"*"--tsaurl http://timestamp.acs.microsoft.com --tsmode RFC3161"*) exit 0 ;; esac
    exit 1' "$T/jsign.args"
check "the token went by environment, not on the command line" bash -c '! grep -q secret-token "$0" && grep -q "=secret-token$" "$1"' "$T/jsign.args" "$T/jsign.env"
check "the Azure-signed exe is signed" "$sign" --signed "$T/azure.exe"

echo "== SignPath against a stand-in of its API"
cat > "$T/signpath.py" <<'PY'
import http.server, json, os, sys, threading
T, port_file = sys.argv[1], sys.argv[2]
state = {'polls': 0}
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def auth(self):
        if self.headers.get('Authorization') != 'Bearer api-secret':
            self.send_response(401); self.end_headers(); return False
        return True
    def do_POST(self):
        if not self.auth(): return
        n = int(self.headers['Content-Length'])
        body = self.rfile.read(n)
        open(os.path.join(T, 'upload.bin'), 'wb').write(body)
        fail = b'name="SigningPolicySlug"\r\n\r\nfail-me' in body
        rid = 'r-fail' if fail else 'r-1'
        self.send_response(201)
        self.send_header('Location', f'http://127.0.0.1:{self.server.server_port}/API/v1/org/SigningRequests/{rid}')
        self.end_headers()
    def do_GET(self):
        if not self.auth(): return
        if self.path.endswith('/SignedArtifact'):
            data = open(os.path.join(T, 'signed.exe'), 'rb').read()
            self.send_response(200); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data); return
        if self.path.endswith('/r-fail'):
            doc = {'status': 'Failed', 'isFinalStatus': True}
        else:
            state['polls'] += 1
            doc = {'status': 'Completed', 'isFinalStatus': True} if state['polls'] >= 2 else {'status': 'InProgress', 'isFinalStatus': False}
        b = json.dumps(doc).encode()
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
s = http.server.HTTPServer(('127.0.0.1', 0), H)
open(port_file, 'w').write(str(s.server_port))
s.serve_forever()
PY
cp "$T/stamped.exe" "$T/signed.exe"
python3 "$T/signpath.py" "$T" "$T/port" &
for _ in $(seq 50); do [ -s "$T/port" ] && break; sleep 0.1; done
port=$(cat "$T/port")
sp=(SIGNPATH_API_URL=http://127.0.0.1:$port/API/v1 SIGNPATH_API_TOKEN=api-secret SIGNPATH_ORGANIZATION_ID=org
    SIGNPATH_PROJECT_SLUG=another-im SIGNPATH_POLL=0.2)
cp "$T/t.exe" "$T/sp.exe"
if env "${sp[@]}" SIGNPATH_SIGNING_POLICY_SLUG=release-signing "$sign" "$T/sp.exe" 2>"$T/sp.err"; then
    ok "signed through SignPath after waiting"
else
    bad "signed through SignPath: $(cat "$T/sp.err")"
fi
check "the signed file replaced the original" cmp -s "$T/sp.exe" "$T/signed.exe"
check "the upload carried the project, the policy and the file" bash -c 'grep -q "another-im" "$0" && grep -q "release-signing" "$0" && grep -q "filename=\"sp.exe\"" "$0"' "$T/upload.bin"
cp "$T/t.exe" "$T/sp-fail.exe"
check "a request that ends Failed fails and leaves the file" bash -c 'f=$1; shift; ! env "$@" SIGNPATH_SIGNING_POLICY_SLUG=fail-me "$0" "$f" 2>/dev/null' "$sign" "$T/sp-fail.exe" "${sp[@]}"
check "the failed file is untouched" cmp -s "$T/sp-fail.exe" "$T/t.exe"

if [ "$fails" = 0 ]; then
    echo "test-windows-sign.sh: all passed"
else
    echo "test-windows-sign.sh: $fails failed" >&2
    exit 1
fi
