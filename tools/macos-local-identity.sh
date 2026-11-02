#!/bin/bash
# macos-local-identity.sh -- make the build Mac's own code-signing identity
# for builds that are not signed with the Developer ID (docs/macos.md,
# "A stable signature without a Developer ID").
#
#   tools/macos-local-identity.sh [DIR]
#
# An ad hoc (or only linker-signed) app is known to the keychain by the hash
# of its code, so every new build is a new app: the login keychain asks
# "another.im wants to access key ... in your keychain" again after each
# update, "Always Allow" included. An app signed with one certificate is
# known by its identifier and that certificate, and "Always Allow" holds
# across updates. This makes a self-signed code-signing certificate,
# "another.im local" (NAME= to change), in a keychain of its own, DIR
# (default ~/.another-im-signing), so it needs no login keychain and no GUI:
#
#   DIR/signing.keychain-db    the identity (key + certificate)
#   DIR/keychain-password      that keychain's password (mode 600)
#   DIR/identity.p12, DIR/identity-password   a copy to back up: a new
#                              certificate is a new app to every keychain
#
# Then sign with tools/sign-macos.sh -n -k DIR/signing.keychain-db -i "another.im local".
# It refuses to run when DIR holds an identity already: replacing it would
# undo every "Always Allow" given to the builds signed with it.

set -euo pipefail

NAME=${NAME:-another.im local}
DIR=${1:-$HOME/.another-im-signing}
KC=$DIR/signing.keychain-db
OPENSSL=${OPENSSL:-$(for o in /opt/homebrew/opt/openssl@3/bin/openssl /usr/local/opt/openssl@3/bin/openssl openssl; do command -v "$o" && break; done)}

die() { printf 'macos-local-identity: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die "this is for the Mac"
[ -e "$KC" ] && die "$KC exists: keep it (a new certificate is a new app to every keychain), or move it away first"
"$OPENSSL" version | grep -q '^OpenSSL 3' || die "OpenSSL 3 is needed (brew install openssl@3, or OPENSSL=)"

mkdir -p "$DIR"
chmod 700 "$DIR"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/local-identity.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

umask 077
"$OPENSSL" rand -hex 24 > "$DIR/keychain-password"
"$OPENSSL" rand -hex 24 > "$DIR/identity-password"
KCPW=$(cat "$DIR/keychain-password")
P12PW=$(cat "$DIR/identity-password")

# Ten years: the certificate's expiry does not stop a signed app from
# running, only new signatures after it.
"$OPENSSL" req -x509 -newkey rsa:3072 -sha256 -days 3650 -nodes \
    -keyout "$WORK/key.pem" -out "$WORK/cert.pem" -subj "/CN=$NAME" \
    -addext "basicConstraints=critical,CA:false" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=critical,codeSigning" 2>/dev/null
# The keychain's import reads the old PKCS#12 ciphers only.
"$OPENSSL" pkcs12 -export -legacy -name "$NAME" -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
    -out "$DIR/identity.p12" -passout "pass:$P12PW"

security create-keychain -p "$KCPW" "$KC"
security set-keychain-settings "$KC"   # no lock on a timer or at sleep
security unlock-keychain -p "$KCPW" "$KC"
security import "$DIR/identity.p12" -k "$KC" -P "$P12PW" -T /usr/bin/codesign >/dev/null
# codesign may use the key without a dialog.
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KCPW" "$KC" >/dev/null

security find-identity -p codesigning "$KC"
echo
echo "Made \"$NAME\" in $KC."
echo "Back up $DIR/identity.p12 and $DIR/identity-password: builds signed with"
echo "another certificate are another app to every Mac's keychain."
