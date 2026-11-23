# Our Flatpak repository

The app is also served from a Flatpak repository of our own, at
https://flatpak.another.im/, so a Linux user installs it once and
`flatpak update` brings each new version, and a tester can follow the
betas the same way. The single-file bundle on the release page stays: it
is exported from the same commit and updates from the repository too.

## For users

```sh
flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref   # betas
```

It adds the remote `another-im` (and Flathub for the GNOME runtime, if it
is missing). The stable branch starts with the first final release made
this way (0.9.0); until then the page and the README offer the beta alone,
and `another-im.flatpakref` (stable) is written but not linked. Then:

```sh
flatpak install --from https://flatpak.another.im/another-im.flatpakref        # stable
```

The remote alone, with Flathub for the runtime (a `.flatpakrepo` cannot
name one):

```sh
flatpak remote-add --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak remote-add --if-not-exists another-im https://flatpak.another.im/another-im.flatpakrepo
flatpak install another-im im.another.messenger//beta
```

To change branch, install the other one, make it current and remove the
first:

```sh
flatpak install another-im im.another.messenger//stable
flatpak make-current im.another.messenger stable
flatpak uninstall im.another.messenger//beta
```

The branches share the app's data (`~/.var/app/im.another.messenger`).

A bundle from a release page before this repository (0.9.0-beta6 and
older) installed the branch `master`, which never updates; with a
repository install beside it, remove it, or `flatpak run` may keep
starting the old one:

```sh
flatpak uninstall im.another.messenger//master
```

Installed from a release page bundle (0.9.0-beta7 and later), the app
already updates from this repository: the bundle adds a remote of its own,
`messenger-origin`, with the same URL, so no `.flatpakref` is needed.
Installing one afterwards adds a second remote, `another-im`, and fails
with "already installed"; remove that one again
(`flatpak remote-delete --user another-im`), or keep the bundle's. Until
the first update, the bundle's remote is titled with the bundle's file
name.

## Branches

| branch | what goes there |
|---|---|
| `beta` | every version: the betas and release candidates (0.9.0-beta6, 0.9.0-rc1) and the releases, so a tester is never left on the last rc |
| `stable` | the releases: a version without a pre-release part (0.9.0) |

The ref is `app/im.another.messenger/x86_64/<branch>`. A branch only moves
forward: a commit is refused unless its version is newer than the one the
branch's head carries (read from the head's metainfo) and the head is not
dated after now. `ALLOW_OLDER=1` lets the commit in, but cannot help
with a head dated in the future: the new commit is dated now, older than
that head, and clients refuse the update ("Update is older than current
version") all the same. Then wait until that date has passed, or make a
fresh commit then; a commit dated later is accepted. Each commit is dated when it is made, and its subject
(`im.another.messenger <version>`) and body name the version and the
build. Without that, a patch of an older line (an 0.8.x after 0.9.0)
would either downgrade every user or make every update fail with "Update
is older than current version". Each branch keeps its last three commits;
updates download static deltas. The Debug extension
(`im.another.messenger.Debug`) is not published unless asked for.

## The key

Every commit and the summary are signed with an ed25519 OpenPGP key:

    24D53306DC72CFD376F4C36399EA9B50E812E9D5   (id 99EA9B50E812E9D5)
    another.im Flatpak repository <flatpak@another.im>

It lives in the release machine's keychain directory (`KEYCHAIN`, by
default `/data/another-im/keychain`), never in git: `flatpak-repo.gpg`
the secret key (no passphrase, mode 0600) and `flatpak-repo.pub.asc` the
public key. The public key is in each `.flatpakrepo` and `.flatpakref`
and in the release bundle, so users trust it when they add the remote.

Its revocation certificate, `flatpak-repo.rev.asc`, is kept apart from
the secret key (on the release machine in
`/data/another-im/keychain-offline/` until it is copied to offline media
and removed there): whoever holds the secret key could otherwise also
revoke it, and whoever loses it still needs the certificate to say so.
Losing the secret key means a new key and every user adding the remote
again.

## Publishing

On the release machine, from a checkout of the release tag, after the
release page's assets:

```sh
make flatpak-repo        # build, commit into the branches, sign, update the summary
make flatpak-publish     # rsync FLATPAK_REPO to FLATPAK_DEST, check FLATPAK_URL serves it
```

`make flatpak-repo` builds as `make bundle-flatpak` does (the flatpak
image, docker/flatpak.sh, flatpak/build.sh), into the scratch
`flatpak/repo`. flatpak/build.sh then, with `--repo --gpg-sign`:

- picks the branches by the version (a `-beta` or `-rc` version: beta; a
  final: stable and beta) and checks them before the build: a pre-release
  on stable is refused unless `FORCE_BRANCH=1`, a version not newer than a
  branch's head unless `ALLOW_OLDER=1`;
- copies the app's commit into the repository at `FLATPAK_REPO` (default
  `/data/another-releases/flatpak`, an archive-mode OSTree repository that
  outlives every run, mounted into the container with the secret key) with
  `flatpak build-commit-from`, signed and dated now, one commit a branch;
- runs `flatpak build-update-repo --generate-static-deltas --prune
  --prune-depth=2`: the signed summary, appstream, deltas, and the head
  plus two parents a branch;
- exports `dist/another-im-tauri-<version>-x86_64.flatpak` from the
  repository's first branch with `--repo-url=FLATPAK_URL` and the public
  key, so installing that bundle adds a remote for the repository
  (flatpak names it `messenger-origin`) and updates from it, signed.

It ends with `make flatpak-repo-files`, which writes
`another-im.flatpakrepo`, `another-im.flatpakref` (stable),
`another-im-beta.flatpakref` and `index.html` into the repository's root
(flatpak/repo-files.sh).

`make flatpak-publish` (flatpak/publish.sh) uploads in two passes: objects
and deltas first; then the summary and refs, landing together at the end
(`--delay-updates`), so a client pulling during the upload never reads a
summary naming objects that are not there yet. What the prune dropped is
deleted after that, and only below the repository's own directories:
anything else at the top of `/srv/flatpak` (certbot's `.well-known/`) is
left alone. It then fetches `config`, `summary.sig` and
`another-im.flatpakrepo` over `FLATPAK_URL`, compares the served
`summary.idx` with the local one, and fails if one of those is wrong.

| variable | default |
|---|---|
| `FLATPAK_REPO` | `/data/another-releases/flatpak` |
| `KEYCHAIN` | `/data/another-im/keychain` |
| `FLATPAK_DEST` | `flatpak-host:/srv/flatpak` (an ssh alias: another.im, port 2222, user flatpak) |
| `FLATPAK_URL` | `https://flatpak.another.im/` |
| `BRANCH` | the version's: `beta`, or `stable beta` |
| `FORCE_BRANCH=1` | a pre-release on stable |
| `ALLOW_OLDER=1` | a version not newer than a branch's head, or a head dated in the future |
| `WITH_DEBUG=1` | the Debug extension too |

## The host

`flatpak.another.im` is a CNAME of another.im. nginx serves `/srv/flatpak`
as static files over https; nothing runs there but the web server:

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name flatpak.another.im;

    # The host's wildcard *.another.im certificate, the one ejabberd serves;
    # no certificate of its own for this name.
    ssl_certificate     /etc/letsencrypt/live/another.im/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/another.im/privkey.pem;

    root /srv/flatpak;
    index index.html;
    autoindex off;

    types {
        text/html                          html;
        application/vnd.flatpak.repo       flatpakrepo;
        application/vnd.flatpak.ref        flatpakref;
    }
    default_type application/octet-stream;

    # The summary and refs change on every publish; objects and deltas never do.
    location ~ ^/(summary|summary\.sig|summary\.idx|summary\.idx\.sig|config|refs/|summaries/) {
        add_header Cache-Control "no-cache";
    }
    location ~ ^/(objects|deltas)/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
}
```

plus the usual port-80 redirect and a certificate for the name (certbot
`-d flatpak.another.im`; with the webroot method its `.well-known/` sits in
`/srv/flatpak`, which a publish leaves alone). `http2 on;` needs nginx
1.25.1 or later; an older one writes `listen 443 ssl http2;` instead.
