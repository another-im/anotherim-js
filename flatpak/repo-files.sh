#!/usr/bin/env bash
# The files a user's flatpak reads from our repository, written into its root
# (`make flatpak-repo-files`; docs/flatpak.md):
#
#   flatpak/repo-files.sh REPO PUBLIC-KEY [URL]
#
#   another-im.flatpakrepo       the remote, for `flatpak remote-add`
#   another-im.flatpakref        the app on the stable branch, one click
#   another-im-beta.flatpakref   the app on the beta branch, one click
#   index.html                   the page https://flatpak.another.im/ shows
#
# Until the repository has a stable branch (the first final release after
# it was set up), the remote's default branch is beta and the page offers
# the beta alone; another-im.flatpakref is written all the same, unlinked.
#
# PUBLIC-KEY is the repository's signing key, armoured or not; every file
# carries it (base64, as flatpak wants), so a user trusts the key the moment
# they add the remote and every pull after that is checked against it. The
# private half never comes near this script.
set -euo pipefail

[ "$#" -ge 2 ] || { echo "usage: flatpak/repo-files.sh REPO PUBLIC-KEY [URL]" >&2; exit 2; }
repo=$1 pub=$2 url=${3:-https://flatpak.another.im/}
case $url in */) ;; *) url=$url/ ;; esac
die() { printf 'flatpak/repo-files.sh: %s\n' "$*" >&2; exit 1; }
[ -d "$repo/objects" ] || die "$repo is not an ostree repository"
[ -r "$pub" ] || die "no public key at $pub"
command -v gpg >/dev/null || die "gpg is not on PATH"

app_id=im.another.messenger
flathub=https://dl.flathub.org/repo/flathub.flatpakrepo
# The key without armour, one base64 line; and its fingerprint for the page.
# --show-keys reads the file alone, no keyring is touched.
gpgkey=$(if grep -q -- '-----BEGIN PGP' "$pub"; then gpg --dearmor < "$pub"; else cat "$pub"; fi | base64 -w0)
fpr=$(gpg --show-keys --with-colons "$pub" 2>/dev/null | awk -F: '$1 == "fpr" { print $10; exit }')
[ -n "$gpgkey" ] && [ -n "$fpr" ] || die "$pub holds no OpenPGP public key"
keyid=${fpr: -16}
command -v ostree >/dev/null || die "ostree is not on PATH"
if ostree rev-parse --repo="$repo" "app/$app_id/x86_64/stable" >/dev/null 2>&1; then
    stable=1 default=stable
else
    stable=0 default=beta
fi

cat > "$repo/another-im.flatpakrepo" <<END
[Flatpak Repo]
Title=another.im
Url=$url
Homepage=https://another.im/
Comment=another.im, an XMPP messenger
Description=The another.im app: the releases on the stable branch, the betas and releases on the beta branch.
DefaultBranch=$default
GPGKey=$gpgkey
END

ref() { # ref <file> <branch> <title>
    cat > "$repo/$1" <<END
[Flatpak Ref]
Title=$3
Name=$app_id
Branch=$2
Url=$url
SuggestRemoteName=another-im
Homepage=https://another.im/
RuntimeRepo=$flathub
IsRuntime=false
GPGKey=$gpgkey
END
}
ref another-im.flatpakref stable "another.im"
ref another-im-beta.flatpakref beta "another.im (beta)"

cat > "$repo/index.html" <<END
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>another.im Flatpak repository</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 44em; margin: 2em auto; padding: 0 16px; color: #222; background: #fff; }
pre { background: #f2f2f2; padding: .6em .8em; overflow-x: auto; }
code { font-size: .95em; }
@media (prefers-color-scheme: dark) { body { color: #ddd; background: #161616; } pre { background: #262626; } }
</style>
<h1>another.im for Linux, as a Flatpak</h1>
END
if [ "$stable" -eq 1 ]; then
    cat >> "$repo/index.html" <<END
<p>Stable releases:</p>
<pre><code>flatpak install --from ${url}another-im.flatpakref</code></pre>
<p>Betas, to test what comes next (each release comes here too):</p>
<pre><code>flatpak install --from ${url}another-im-beta.flatpakref</code></pre>
<p>Either adds the remote <code>another-im</code>, and <code>flatpak update</code> keeps the app current on its branch.
To change branch, install the other one, make it current and remove the first:</p>
<pre><code>flatpak install another-im im.another.messenger//stable
flatpak make-current im.another.messenger stable
flatpak uninstall im.another.messenger//beta</code></pre>
END
else
    cat >> "$repo/index.html" <<END
<p>The betas, to test what comes next (each release comes here too):</p>
<pre><code>flatpak install --from ${url}another-im-beta.flatpakref</code></pre>
<p>It adds the remote <code>another-im</code>, and <code>flatpak update</code> keeps the app current.
A stable branch follows with the first release.</p>
END
fi
cat >> "$repo/index.html" <<END
<p>The remote alone (the runtime comes from Flathub, which must be added too):</p>
<pre><code>flatpak remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak remote-add --if-not-exists another-im ${url}another-im.flatpakrepo</code></pre>
<p>Installed from a release page's .flatpak? From 0.9.0-beta7 on it already updates from here (its remote is
<code>messenger-origin</code>), so no .flatpakref is needed; if one added the remote <code>another-im</code> as well,
remove it: <code>flatpak remote-delete --user another-im</code>.</p>
<p>Installed from a release page's .flatpak before this repository existed? Remove that copy:
<code>flatpak uninstall im.another.messenger//master</code>.</p>
<p>Signed with the OpenPGP key <code>$fpr</code> (id <code>$keyid</code>).</p>
<p><a href="https://another.im/">another.im</a> ·
<a href="https://dev.another.im/another-im/anotherim-js/releases">releases</a></p>
</html>
END

printf '==> %s: another-im.flatpakrepo, another-im.flatpakref, another-im-beta.flatpakref, index.html (key %s)\n' "$repo" "$keyid" >&2
