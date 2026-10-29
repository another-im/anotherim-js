#!/bin/bash
# sign-macos.sh -- sign, notarise and staple a built another.im.app and the
# release dmg around it (docs/macos.md, "Signing and notarising").
#
#   tools/sign-macos.sh [options] path/to/another.im.app
#
# Run it in the session of the macOS user whose login keychain holds the
# Developer ID Application certificate and the notarytool profile. The app
# given is not touched: it is copied into the output directory first, so it
# can be the build user's bundle or a staged copy.
#
# Options:
#   -o DIR            output directory (default: the current directory)
#   -i IDENTITY       signing identity (default: the keychain's only
#                     "Developer ID Application" identity)
#   -p PROFILE        notarytool keychain profile (default: another-im)
#   -e PLIST          entitlements (default: src-tauri/Entitlements.plist of
#                     this checkout, else Entitlements.plist beside the app)
#   -n                sign only, no notarising or stapling (a trial run;
#                     -i - signs ad hoc; a build for testers signed with the
#                     build Mac's own identity, tools/macos-local-identity.sh)
#   -k KEYCHAIN       the keychain the identity is in (default: the user's
#                     search list), unlocked first with KEYCHAIN's
#                     keychain-password beside it when there is one
#
# Output in DIR: another.im.app (signed, notarised, stapled) and
# another-im-tauri-<version>-<arch>.dmg (the same, around it), with its
# sha256 printed at the end.

set -euo pipefail

OUT=.
ID=
PROFILE=another-im
ENTITLEMENTS=
NOTARISE=1
KEYCHAIN=

usage() { sed -n '2,/^$/s/^# \{0,1\}//p' "$0" >&2; exit 2; }

while getopts o:i:p:e:k:nh opt; do
    case $opt in
        o) OUT=$OPTARG ;;
        i) ID=$OPTARG ;;
        p) PROFILE=$OPTARG ;;
        e) ENTITLEMENTS=$OPTARG ;;
        n) NOTARISE=0 ;;
        k) KEYCHAIN=$OPTARG ;;
        *) usage ;;
    esac
done
shift $((OPTIND - 1))
[ $# -eq 1 ] || usage
SRC_APP=${1%/}

step() { printf '\n==> %s\n' "$*"; }
die()  { printf 'sign-macos: %s\n' "$*" >&2; exit 1; }

[ -d "$SRC_APP/Contents/MacOS" ] || die "$SRC_APP is not an app bundle"
APP_NAME=$(basename "$SRC_APP")

if [ -z "$ENTITLEMENTS" ]; then
    here=$(cd "$(dirname "$0")" && pwd)
    for e in "$here/../src-tauri/Entitlements.plist" "$(dirname "$SRC_APP")/Entitlements.plist"; do
        [ -f "$e" ] && { ENTITLEMENTS=$e; break; }
    done
fi
[ -f "${ENTITLEMENTS:-}" ] || die "no Entitlements.plist (give one with -e)"

KC_ARGS=()
if [ -n "$KEYCHAIN" ]; then
    [ -f "$KEYCHAIN" ] || die "no keychain $KEYCHAIN"
    pw=$(dirname "$KEYCHAIN")/keychain-password
    [ -f "$pw" ] && security unlock-keychain -p "$(cat "$pw")" "$KEYCHAIN"
    KC_ARGS=(--keychain "$KEYCHAIN")
fi

if [ -z "$ID" ]; then
    ids=$(security find-identity -v -p codesigning ${KEYCHAIN:+"$KEYCHAIN"} | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p')
    case $(printf '%s' "$ids" | grep -c .) in
        1) ID=$ids ;;
        0) die "no Developer ID Application identity in this user's keychain (docs/macos.md, Once per Mac)" ;;
        *) die "several Developer ID Application identities, pick one with -i:
$ids" ;;
    esac
fi

if [ "$NOTARISE" = 1 ]; then
    [ "$ID" != - ] || die "an ad hoc signature (-i -) cannot be notarised; add -n"
    xcrun notarytool history --keychain-profile "$PROFILE" >/dev/null 2>&1 ||
        die "notarytool profile '$PROFILE' does not work for this user (docs/macos.md, Once per Mac)"
fi

PLIST="$SRC_APP/Contents/Info.plist"
VERSION=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$PLIST")
EXE=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$PLIST")
case $(lipo -archs "$SRC_APP/Contents/MacOS/$EXE") in
    arm64)  ARCH=aarch64 ;;
    x86_64) ARCH=x86_64 ;;
    *)      ARCH=universal ;;
esac
DMG=another-im-tauri-$VERSION-$ARCH.dmg

# A timestamp needs Apple's identity; ad hoc (-i -) and the build Mac's own
# go without.
TS=--timestamp
case $ID in "Developer ID Application:"*) ;; *) TS=--timestamp=none ;; esac
# The hardened runtime is for notarisation, which only a Developer ID gets.
# Without a team, its library validation would refuse the webrtc dylib.
RUNTIME=(--options runtime)
case $ID in "Developer ID Application:"*) ;; *) RUNTIME=() ;; esac

echo "app:          $SRC_APP ($VERSION, $ARCH)"
echo "identity:     $ID"
echo "entitlements: $ENTITLEMENTS"
echo "notarise:     $([ "$NOTARISE" = 1 ] && echo "yes, profile $PROFILE" || echo no)"
echo "output:       $OUT/$APP_NAME, $OUT/$DMG"

mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
APP="$OUT/$APP_NAME"
[ "$(cd "$SRC_APP" && pwd -P)" != "$(cd "$OUT" && pwd -P)/$APP_NAME" ] ||
    die "the output directory holds the app given; pick another with -o"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/sign-macos.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# notarise FILE: submit, wait, and stop with Apple's log unless Accepted.
notarise() {
    local res id status
    res=$(xcrun notarytool submit "$1" --keychain-profile "$PROFILE" --wait --output-format json) || true
    id=$(printf '%s' "$res" | plutil -extract id raw - 2>/dev/null) || true
    status=$(printf '%s' "$res" | plutil -extract status raw - 2>/dev/null) || true
    echo "submission ${id:-?}: ${status:-no status}"
    if [ "$status" != Accepted ]; then
        printf '%s\n' "$res" >&2
        [ -n "$id" ] && xcrun notarytool log "$id" --keychain-profile "$PROFILE" >&2
        die "notarisation of $(basename "$1") was not accepted"
    fi
}

step "Copy $APP_NAME to $OUT"
rm -rf "$APP"
ditto "$SRC_APP" "$APP"
xattr -cr "$APP"

step "Sign the code inside the bundle"
# Tauri and codesign on the bundle sign the executable only; notarisation
# refuses unsigned code anywhere (the webrtc dylib under Resources).
find "$APP/Contents" -path "$APP/Contents/MacOS/$EXE" -prune -o \
     -type f \( -name '*.dylib' -o -name '*.so' \) -print | while read -r lib; do
    codesign --force ${RUNTIME[@]+"${RUNTIME[@]}"} $TS ${KC_ARGS[@]+"${KC_ARGS[@]}"} --sign "$ID" "$lib"
done

step "Sign the app (entitlements; the hardened runtime for a Developer ID)"
codesign --force ${RUNTIME[@]+"${RUNTIME[@]}"} $TS ${KC_ARGS[@]+"${KC_ARGS[@]}"} --entitlements "$ENTITLEMENTS" --sign "$ID" "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
# What the keychain's "Always Allow" remembers: with a certificate, the
# identifier and that certificate, the same for every build signed so.
codesign -d -r- "$APP" 2>&1 | sed -n 's/^designated => /designated: /p'

if [ "$NOTARISE" = 1 ]; then
    step "Notarise and staple the app"
    ditto -c -k --keepParent "$APP" "$WORK/app.zip"
    notarise "$WORK/app.zip"
    xcrun stapler staple "$APP"
    spctl -a -vvv -t exec "$APP"
fi

step "Make $DMG"
mkdir "$WORK/dmg-src"
ditto "$APP" "$WORK/dmg-src/$APP_NAME"
ln -s /Applications "$WORK/dmg-src/Applications"
rm -f "$OUT/$DMG"
hdiutil create -quiet -volname another.im -srcfolder "$WORK/dmg-src" -format UDZO "$OUT/$DMG"
codesign --force $TS ${KC_ARGS[@]+"${KC_ARGS[@]}"} --sign "$ID" "$OUT/$DMG"

if [ "$NOTARISE" = 1 ]; then
    step "Notarise and staple the dmg"
    notarise "$OUT/$DMG"
    xcrun stapler staple "$OUT/$DMG"
    spctl -a -vvv -t open --context context:primary-signature "$OUT/$DMG"
fi

chmod a+r "$OUT/$DMG"
step "Done"
shasum -a 256 "$OUT/$DMG"
