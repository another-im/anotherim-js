#!/usr/bin/env bash
# `make test-secret-service`: the shell's writes to Secret Service
# (src-tauri/src/secret_bytes.rs, its #[ignore]d tests) against real
# daemons: KWallet's ksecretd, which refuses a key under text/plain and
# leaves an empty item behind (issue #198), and gnome-keyring, which keeps
# the keys earlier versions wrote that way. The library's test binary is
# built in the web image (docker/run.sh, the fake backend: no libtacky.a)
# and run in docker/secret-service.Dockerfile's image, a session bus and one
# daemon each run, no password dialog: ksecretd is started as pam_kwallet
# starts it at a login (the wallet's hash down a pipe, the environment
# through a socket), gnome-keyring with --unlock and a password on stdin.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"
engine=${CONTAINER_ENGINE:-$(command -v podman || command -v docker)}

# The test binary, its path as the web image sees it (/src is this checkout).
bin=$(docker/run.sh bash -c 'cd src-tauri && cargo test --lib --features desktop,fake-tacky --no-run --message-format=json 2>/dev/null' \
    | sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -1)
[ -n "$bin" ] || { echo "secret-service-test: no test binary" >&2; exit 1; }
bin=${bin#/src/}

img=anotherim-js-build:secret-service
sum=$(sha256sum docker/secret-service.Dockerfile | cut -d' ' -f1)
have=$("$engine" image inspect -f '{{index .Config.Labels "another_im_web.dockerfile"}}' "$img" 2>/dev/null || true)
[ "$sum" = "$have" ] || "$engine" build -t "$img" --label "another_im_web.dockerfile=$sum" -f docker/secret-service.Dockerfile docker >&2

# One run: a daemon on a fresh session bus, then the tests.
inside=$(cat <<'EOF'
set -euo pipefail
export HOME=/tmp/home XDG_RUNTIME_DIR=/tmp/run QT_QPA_PLATFORM=offscreen
mkdir -p "$HOME/.config" "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
case $DAEMON in
ksecretd)
    printf '[Wallet]\nEnabled=true\nFirst Use=false\nDefault Wallet=kdewallet\nUse One Wallet=true\nPrompt on Open=false\n' > "$HOME/.config/kwalletrc"
    python3 -I - <<'PY'
import os, socket, subprocess, time
r, w = os.pipe()
os.write(w, bytes(56)); os.close(w)
path = os.environ["XDG_RUNTIME_DIR"] + "/kwallet-env.sock"
lst = socket.socket(socket.AF_UNIX); lst.bind(path); lst.listen(1)
subprocess.Popen(["ksecretd", "--pam-login", str(r), str(lst.fileno())], pass_fds=(r, lst.fileno()),
                 env=dict(os.environ, PAM_KWALLET5_LOGIN="1"), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
os.close(r); lst.close()
c = socket.socket(socket.AF_UNIX); c.connect(path)
c.sendall("".join(f"{k}={os.environ[k]}\n" for k in ("DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "HOME", "QT_QPA_PLATFORM")).encode())
c.close()
PY
    export SECRET_SERVICE_REFUSES_TEXT=1 ;;
gnome-keyring)
    printf 'test' | gnome-keyring-daemon --unlock --components=secrets --daemonize >/dev/null
    export SECRET_SERVICE_REFUSES_TEXT=0 ;;
esac
for _ in $(seq 100); do
    dbus-send --session --print-reply --dest=org.freedesktop.DBus / org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets 2>/dev/null \
        | grep -q 'boolean true' && break
    sleep 0.1
done
"/src/$BIN" secret_bytes --ignored --test-threads=1
EOF
)
for daemon in ksecretd gnome-keyring; do
    echo "== $daemon"
    "$engine" run --rm -v "$here:/src:ro" -e DAEMON=$daemon -e BIN="$bin" "$img" \
        timeout 300 dbus-run-session -- bash -c "$inside"
done
