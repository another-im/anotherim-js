#!/bin/sh
# `make test-web-redirects`: the conference links' redirects (ui/src/state/
# guest-link.ts) as the web image's nginx answers them, probed with curl,
# and tools/serve.py's rule beside it. nginx matches the decoded path, so a
# room or token with %0d%0a in it could become a header of the answer (a
# Set-Cookie on the site): the probes below must stay
# out of every header.
#
#   tools/test-web-redirects.sh        (the engine docker/run.sh picks: podman, else docker)
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker)}
image=$(sed -n 's/^FROM \(docker.io\/library\/nginx[^ ]*\).*/\1/p' "$here/docker/web-image.Dockerfile")
port=${PORT:-18$(( $$ % 900 + 100 ))}
root=$(mktemp -d)
name=anotherim-web-redirects-$$
failures=0
trap '"$engine" rm -f "$name" >/dev/null 2>&1; rm -rf "$root"' EXIT
echo ok > "$root/index.html"
echo loader > "$root/xdc-frame.html"
echo relay > "$root/xdc-relay.html"
mkdir "$root/xdc-app"
for f in boot.html boot.js sw.js; do echo app > "$root/xdc-app/$f"; done
chmod -R u=rwX,go=rX "$root"
"$engine" run -d --name "$name" -p "127.0.0.1:$port:8080" \
    -v "$here/docker/web-image.nginx.conf:/etc/nginx/nginx.conf:ro" \
    -v "$here/docker/web-image.headers.conf:/etc/nginx/web-headers.conf:ro" \
    -v "$here/docker/web-image.apps.conf:/etc/nginx/apps.d/apps.conf:ro" \
    -v "$root:/usr/share/nginx/web:ro" "$image" >/dev/null || exit 1
i=0; until curl -s -o /dev/null "http://127.0.0.1:$port/healthz"; do i=$((i + 1)); [ $i -gt 50 ] && { echo "nginx did not come up"; exit 1; }; sleep 0.2; done

# PATH  the Location wanted ("" for none)
probe() {
    head=$(curl -s -D - -o /dev/null "http://127.0.0.1:$port$1")
    got=$(printf '%s\n' "$head" | sed -n 's/^[Ll]ocation: //p' | tr -d '\r')
    if printf '%s\n' "$head" | grep -qi '^\(set-cookie\|x-injected\):'; then
        echo "FAIL  $1 -- a header from the path"; failures=$((failures + 1))
    elif [ "$got" != "$2" ]; then
        echo "FAIL  $1 -- Location '$got', wanted '$2'"; failures=$((failures + 1))
    else
        echo " ok   $1 -> ${2:-(no redirect)}"
    fi
}
probe '/m/standup@mux.another.im/Mt7pQ2xV9kL4wR8nB3cHfA' '/#xmpp:standup@mux.another.im?join;password=Mt7pQ2xV9kL4wR8nB3cHfA'
probe '/m/standup%40mux.another.im/Mt7p' '/#xmpp:standup@mux.another.im?join;password=Mt7p'
probe '/m/Mt7pQ2xV9kL4wR8nB3cHfA' '/#m/Mt7pQ2xV9kL4wR8nB3cHfA'
probe '/i/' '/'
probe '/m/' '/'
probe '/m/a%0d%0aSet-Cookie:%20pwn=1;%20Domain=another.im/tok' '/'
probe '/m/a@b.c/tok%0d%0aX-Injected:%201' '/'
probe '/m/a%0aSet-Cookie:%20pwn=1' '/'
probe '/x' ''

# A webxdc app's frame (docs/webxdc.md): nothing of the site loads into a
# frame but the loader page, which comes with a sandboxing policy of its own.
# PATH DEST  the status wanted, and a header line wanted ('' for none)
frame() {
    head=$(curl -s -D - -o /dev/null ${2:+-H "Sec-Fetch-Dest: $2"} "http://127.0.0.1:$port$1")
    status=$(printf '%s\n' "$head" | sed -n '1s/^HTTP\/[0-9.]* \([0-9]*\).*/\1/p')
    if [ "$status" != "$3" ]; then
        echo "FAIL  $1 as ${2:-a page} -- $status, wanted $3"; failures=$((failures + 1))
    elif [ -n "$4" ] && ! printf '%s\n' "$head" | grep -qi "$4"; then
        echo "FAIL  $1 as ${2:-a page} -- no '$4'"; failures=$((failures + 1))
    else
        echo " ok   $1 as ${2:-a page} -> $status"
    fi
}
frame '/' '' 200 ''
frame '/' iframe 403 ''
frame '/index.html?leak=1' iframe 403 ''
frame '/x' iframe 403 ''
frame '/xdc-frame.html' iframe 200 "^content-security-policy:.*sandbox allow-scripts allow-forms allow-modals"
frame '/xdc-frame.html' iframe 200 "^content-security-policy:.*frame-ancestors 'self'"
frame '/' '' 200 "^content-security-policy:.*frame-src 'self'"
# An app with an origin of its own: the page of ours that frames it, and that
# origin, where nothing but the loader is.
frame '/xdc-relay.html' iframe 200 "^content-security-policy:.*frame-src https:;.*frame-ancestors 'self'"
frame '/xdc-app/boot.html' iframe 403 ''
app() {
    got=$(curl -s -D - -o /dev/null -H "Host: $1" "http://127.0.0.1:$port$2")
    if printf '%s\n' "$got" | sed -n 1p | grep -q " $3 " && printf '%s\n' "$got" | grep -qi "$4"; then
        echo " ok   $1$2 -> $3"
    else
        echo "FAIL  $1$2 -- wanted $3 and '$4'"; failures=$((failures + 1))
    fi
}
id=0123456789abcdef0123456789abcdef
app $id.apps.example /xdc-app/boot.html 200 "^content-security-policy: default-src 'none';.*frame-ancestors https://chat.example.org"
app $id.apps.example /xdc-app/sw.js 200 '^service-worker-allowed: /'
app $id.apps.example /xdc-app/sw.js 200 '^content-type: application/javascript'
for p in / /index.html /xdc-frame.html /xdc-app/ /xdc-app/other.js /site.json; do app $id.apps.example $p 404 "^content-security-policy: default-src 'none'"; done
# Another name under the apps' host is not the site.
for p in / /index.html /site.json; do app www.apps.example $p 404 "^content-security-policy: default-src 'none'"; done
app chat.example.org / 200 "^content-security-policy:.*frame-src 'self'"
# The deployment's own servers: a 404 without the file, never the app; the file as JSON, revalidated.
frame '/site.json' '' 404 ''
echo '[{"domain":"chat.example.org","websocket":"wss://chat.example.org:5443/ws"}]' > "$root/site.json"; chmod 644 "$root/site.json"
frame '/site.json' '' 200 '^content-type: application/json'
frame '/site.json' '' 200 '^cache-control: no-cache'
frame '/site.json' iframe 403 ''
frame '/' '' 200 '^content-security-policy:.*connect-src [^;]* wss:'

# tools/serve.py's rule, the same probes as it sees them (undecoded).
python3 - "$here/tools/serve.py" <<'PY' || failures=$((failures + 1))
import importlib.util, sys
spec = importlib.util.spec_from_file_location('serve', sys.argv[1]); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
want = {
    '/m/standup@mux.another.im/Mt7p': '/#xmpp:standup@mux.another.im?join;password=Mt7p',
    '/m/standup%40mux.another.im/Mt7p': '/#xmpp:standup@mux.another.im?join;password=Mt7p',
    '/m/Mt7p': '/#m/Mt7p', '/i/': '/', '/m/a%0d%0aSet-Cookie:x=1/tok': '/', '/m/a@b.c/t%0d%0aX:1': '/', '/x': None,
}
bad = [(p, m.guest_redirect(p), w) for p, w in want.items() if m.guest_redirect(p) != w]
for p, got, w in bad: print(f'FAIL  serve.py {p} -- {got!r}, wanted {w!r}')
print(' ok   serve.py' if not bad else '', end='\n' if not bad else '')
sys.exit(1 if bad else 0)
PY
[ "$failures" -eq 0 ] && echo "test-web-redirects: all passed" || echo "test-web-redirects: $failures failed"
exit "$failures"
