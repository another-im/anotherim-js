#!/usr/bin/env bash
# Authenticode signing for the Windows build (windows-9), inside
# docker/windows.Dockerfile. docker/tauri-windows.sh hands it to tauri as
# bundle > windows > signCommand when a signing service is configured, so
# tauri calls it once per file it signs: anotherim.exe, the DLLs beside it,
# the NSIS plugins, the uninstaller (from makensis) and the setup.exe.
# docs/windows.md says what each service needs bought or registered.
#
#   windows-sign.sh FILE          sign FILE in place
#   windows-sign.sh --provider    print azure, signpath or none (exit 1 and
#                                 say why when the variables are half set)
#   windows-sign.sh --signed FILE exit 0 when FILE carries a signature
#
# Azure Trusted Signing (Microsoft's managed signing):
#   AZURE_TRUSTED_SIGNING_ENDPOINT  e.g. https://weu.codesigning.azure.net
#   AZURE_TRUSTED_SIGNING_ACCOUNT   the Trusted Signing account's name
#   AZURE_TRUSTED_SIGNING_PROFILE   its certificate profile's name
#   and either AZURE_ACCESS_TOKEN (a token for https://codesigning.azure.net,
#   e.g. `az account get-access-token --resource https://codesigning.azure.net`)
#   or an app registration with the "Trusted Signing Certificate Profile
#   Signer" role: AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET (the
#   names Microsoft's own signtool dlib reads).
#   Microsoft's tool is signtool.exe with the Trusted Signing dlib, which is
#   Windows-only; on this Linux host jsign (in the image) speaks the same
#   service (its TRUSTEDSIGNING key store) and timestamps at Microsoft's TSA.
#
# SignPath (signing as a service; free for open source through the SignPath
# Foundation):
#   SIGNPATH_API_TOKEN              a CI user's API token
#   SIGNPATH_ORGANIZATION_ID        the organisation's id
#   SIGNPATH_PROJECT_SLUG           the project
#   SIGNPATH_SIGNING_POLICY_SLUG    e.g. release-signing or test-signing
#   SIGNPATH_ARTIFACT_CONFIGURATION_SLUG  optional; one that takes a single
#                                   PE file (the project's default otherwise)
#   SIGNPATH_API_URL                optional, https://app.signpath.io/API/v1
#   SIGNPATH_WAIT                   optional, seconds to wait per file (600)
#   Each file is one signing request: uploaded, waited for (a policy that
#   needs a manual approval waits for that person), and the signed file
#   downloaded over the original.
#
# Both configured is a mistake and fails; neither is an unsigned build,
# which docker/tauri-windows.sh announces.
set -euo pipefail

die() { echo "windows-sign.sh: $*" >&2; exit 1; }

azure_vars=(AZURE_TRUSTED_SIGNING_ENDPOINT AZURE_TRUSTED_SIGNING_ACCOUNT AZURE_TRUSTED_SIGNING_PROFILE)
signpath_vars=(SIGNPATH_API_TOKEN SIGNPATH_ORGANIZATION_ID SIGNPATH_PROJECT_SLUG SIGNPATH_SIGNING_POLICY_SLUG)

# Which service the environment names: none, or one whose every variable is set.
provider() {
    local any_a="" any_s="" v missing=()
    for v in "${azure_vars[@]}"; do [ -n "${!v-}" ] && any_a=1; done
    for v in "${signpath_vars[@]}"; do [ -n "${!v-}" ] && any_s=1; done
    [ -n "$any_a" ] && [ -n "$any_s" ] && die "both Azure Trusted Signing and SignPath are configured; unset one"
    if [ -n "$any_a" ]; then
        for v in "${azure_vars[@]}"; do [ -n "${!v-}" ] || missing+=("$v"); done
        if [ -z "${AZURE_ACCESS_TOKEN-}" ]; then
            for v in AZURE_TENANT_ID AZURE_CLIENT_ID AZURE_CLIENT_SECRET; do [ -n "${!v-}" ] || missing+=("$v"); done
        fi
        [ ${#missing[@]} = 0 ] || die "Azure Trusted Signing is half configured, missing: ${missing[*]} (or AZURE_ACCESS_TOKEN instead of the three AZURE_TENANT_ID/CLIENT_ID/CLIENT_SECRET)"
        echo azure
    elif [ -n "$any_s" ]; then
        for v in "${signpath_vars[@]}"; do [ -n "${!v-}" ] || missing+=("$v"); done
        [ ${#missing[@]} = 0 ] || die "SignPath is half configured, missing: ${missing[*]}"
        echo signpath
    else
        echo none
    fi
}

# Whether a PE file has an Authenticode signature: its certificate table
# (data directory 4) is not empty.
signed() {
    python3 - "$1" <<'PY'
import struct, sys
with open(sys.argv[1], 'rb') as f:
    d = f.read()
if d[:2] != b'MZ':
    sys.exit(2)
pe = struct.unpack_from('<I', d, 0x3c)[0]
if d[pe:pe + 4] != b'PE\0\0':
    sys.exit(2)
opt = pe + 24
magic = struct.unpack_from('<H', d, opt)[0]
dirs = opt + (96 if magic == 0x10b else 112)
off, size = struct.unpack_from('<II', d, dirs + 4 * 8)
sys.exit(0 if off and size else 1)
PY
}

# A file of headers carrying a secret, so it never shows in a process list.
secret_headers() {
    local f
    f=$(mktemp)
    chmod 600 "$f"
    printf '%s\n' "$@" > "$f"
    echo "$f"
}

# An access token for Trusted Signing, fetched once per build and kept for
# its life (an hour) beside the build, mode 600.
azure_token() {
    if [ -n "${AZURE_ACCESS_TOKEN-}" ]; then
        printf '%s' "$AZURE_ACCESS_TOKEN"
        return
    fi
    local cache=${ANOTHERIM_SIGN_CACHE:-${TMPDIR:-/tmp}}/anotherim-azure-token
    local now
    now=$(date +%s)
    if [ -s "$cache" ] && [ "$(head -1 "$cache")" -gt $((now + 300)) ] 2>/dev/null; then
        sed -n 2p "$cache"
        return
    fi
    local body
    body=$(curl -fsS --retry 3 -X POST \
        "https://login.microsoftonline.com/$AZURE_TENANT_ID/oauth2/v2.0/token" \
        --data-urlencode grant_type=client_credentials \
        --data-urlencode "client_id=$AZURE_CLIENT_ID" \
        --data-urlencode "client_secret@-" \
        --data-urlencode scope=https://codesigning.azure.net/.default <<<"$AZURE_CLIENT_SECRET") \
        || die "Azure did not issue a token for the app registration $AZURE_CLIENT_ID"
    local token expires
    token=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])' <<<"$body")
    expires=$(python3 -c 'import json,sys; print(int(json.load(sys.stdin).get("expires_in", 3599)))' <<<"$body")
    (umask 077; printf '%s\n%s\n' "$((now + expires))" "$token" > "$cache")
    printf '%s' "$token"
}

sign_azure() {
    local file=$1 host
    host=${AZURE_TRUSTED_SIGNING_ENDPOINT#https://}
    host=${host%%/*}
    ANOTHERIM_AZURE_TOKEN=$(azure_token)
    export ANOTHERIM_AZURE_TOKEN
    jsign --storetype TRUSTEDSIGNING \
        --keystore "$host" \
        --storepass env:ANOTHERIM_AZURE_TOKEN \
        --alias "$AZURE_TRUSTED_SIGNING_ACCOUNT/$AZURE_TRUSTED_SIGNING_PROFILE" \
        --alg SHA-256 \
        --tsaurl http://timestamp.acs.microsoft.com --tsmode RFC3161 \
        --name another.im --url https://another.im \
        --replace \
        "$file"
}

# The value of one field of a JSON object on stdin, "" when absent.
json_field() {
    python3 -c 'import json,sys; v=json.load(sys.stdin).get(sys.argv[1], ""); print(str(v).lower() if isinstance(v, bool) else v)' "$1"
}

sign_signpath() {
    local file=$1
    local api=${SIGNPATH_API_URL:-https://app.signpath.io/API/v1}
    local base=$api/$SIGNPATH_ORGANIZATION_ID
    local auth
    auth=$(secret_headers "Authorization: Bearer $SIGNPATH_API_TOKEN")
    # shellcheck disable=SC2064
    trap "rm -f '$auth'" RETURN
    local form=(-F "ProjectSlug=$SIGNPATH_PROJECT_SLUG" -F "SigningPolicySlug=$SIGNPATH_SIGNING_POLICY_SLUG"
        -F "Description=another.im $(basename "$file")" -F "Artifact=@$file")
    [ -n "${SIGNPATH_ARTIFACT_CONFIGURATION_SLUG-}" ] && form+=(-F "ArtifactConfigurationSlug=$SIGNPATH_ARTIFACT_CONFIGURATION_SLUG")
    local loc
    loc=$(curl -fsS --retry 3 -H "@$auth" "${form[@]}" -D - -o /dev/null "$base/SigningRequests" \
        | tr -d '\r' | awk 'tolower($1) == "location:" { print $2 }') \
        || die "SignPath refused the signing request for $file"
    [ -n "$loc" ] || die "SignPath named no signing request for $file"
    echo "windows-sign.sh: SignPath request $loc for $(basename "$file")" >&2
    local deadline=$(( $(date +%s) + ${SIGNPATH_WAIT:-600} )) status="" final=""
    while :; do
        local body
        body=$(curl -fsS --retry 3 -H "@$auth" "$loc") || die "SignPath did not answer for $loc"
        status=$(json_field status <<<"$body")
        final=$(json_field isFinalStatus <<<"$body")
        [ "$final" = true ] && break
        [ "$(date +%s)" -lt "$deadline" ] || die "SignPath has not finished $loc after ${SIGNPATH_WAIT:-600} s (status $status)"
        sleep "${SIGNPATH_POLL:-5}"
    done
    [ "$status" = Completed ] || die "SignPath ended $loc as $status"
    local out
    out=$(mktemp "$file.signed.XXXXXX")
    curl -fsS --retry 3 -H "@$auth" -o "$out" "$loc/SignedArtifact" || { rm -f "$out"; die "the signed $file could not be fetched from $loc"; }
    signed "$out" || { rm -f "$out"; die "SignPath's answer for $file carries no signature"; }
    chmod --reference="$file" "$out" 2>/dev/null || true
    mv -f "$out" "$file"
}

case ${1-} in
    --provider) provider; exit 0 ;;
    --signed) [ -n "${2-}" ] || die "--signed needs a file"; signed "$2"; exit $? ;;
    ""|-*) die "usage: windows-sign.sh FILE | --provider | --signed FILE" ;;
esac

file=$1
[ -f "$file" ] || die "no such file: $file"
p=$(provider)
case $p in
    azure) sign_azure "$file" ;;
    signpath) sign_signpath "$file" ;;
    none) die "no signing service is configured (docs/windows.md); tauri-windows.sh only calls this when one is" ;;
esac
signed "$file" || die "$file carries no signature after signing"
echo "windows-sign.sh: signed $(basename "$file") ($p)" >&2
