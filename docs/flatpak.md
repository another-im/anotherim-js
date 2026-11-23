# Our Flatpak repository

The app is also served from a Flatpak repository of our own, at
https://flatpak.another.im/, so a Linux user installs it once and
`flatpak update` brings each new version, and a tester can follow the
betas the same way. The single-file bundle on the release page stays: it
is exported from the same build.

## For users

```sh
flatpak install --from https://flatpak.another.im/another-im.flatpakref        # stable
flatpak install --from https://flatpak.another.im/another-im-beta.flatpakref   # betas
```

Either adds the remote `another-im` (and Flathub for the GNOME runtime, if
it is missing). The remote alone, with Flathub for the runtime (a
`.flatpakrepo` cannot name one):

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

The two branches share the app's data (`~/.var/app/im.another.messenger`).

## Branches

| branch | what goes there |
|---|---|
| `stable` | the releases: a version without a pre-release part (0.9.0) |
| `beta` | the betas and release candidates (0.9.0-beta6, 0.9.0-rc1) |

The ref is `app/im.another.messenger/x86_64/<branch>`. Each branch keeps
its last three commits (`--prune-depth=3`); updates download static deltas.

## The key

Every commit and the summary are signed with an ed25519 OpenPGP key:

    24D53306DC72CFD376F4C36399EA9B50E812E9D5   (id 99EA9B50E812E9D5)
    another.im Flatpak repository <flatpak@another.im>

It lives in the release machine's keychain directory (`KEYCHAIN`, by
default `/data/another-im/keychain`), never in git:
`flatpak-repo.gpg` the secret key (no passphrase, mode 0600),
`flatpak-repo.pub.asc` the public key, `flatpak-repo.rev.asc` its
revocation certificate. The public key is in each `.flatpakrepo` and
`.flatpakref`, so users trust it when they add the remote. Losing the
secret key means a new key and every user adding the remote again.

## Publishing

On the release machine, from a checkout of the release tag, after the
release page's assets:

```sh
make flatpak-repo        # build, commit into FLATPAK_REPO's branch, sign, update the summary
make flatpak-publish     # rsync FLATPAK_REPO to FLATPAK_DEST, check FLATPAK_URL serves it
```

`make flatpak-repo` builds as `make bundle-flatpak` does (the flatpak image,
docker/flatpak.sh, flatpak/build.sh) with `--repo --branch --gpg-sign`: the
build is committed into the repository at `FLATPAK_REPO` (default
`/data/another-releases/flatpak`, an archive-mode OSTree repository that
outlives every run, mounted into the container with the secret key), then
`flatpak build-update-repo --generate-static-deltas --prune` writes the
signed summary and appstream. It also leaves
`dist/another-im-tauri-<version>-x86_64.flatpak`. The branch follows the
version: a `-beta` or `-rc` version goes to `beta`, another one to
`stable`; `BRANCH=` names one, and a branch that does not match the version
is refused unless `FORCE_BRANCH=1`. It ends with `make flatpak-repo-files`,
which writes `another-im.flatpakrepo`, `another-im.flatpakref` (stable),
`another-im-beta.flatpakref` and `index.html` into the repository's root
(flatpak/repo-files.sh).

`make flatpak-publish` (flatpak/publish.sh) uploads in two passes, objects
and deltas first and the summary and refs last, so a client pulling during
the upload never reads a summary naming objects that are not there yet;
what the prune dropped is deleted after that. It then fetches `config`,
`summary.sig` and `another-im.flatpakrepo` over `FLATPAK_URL` and fails if
one is not served.

| variable | default |
|---|---|
| `FLATPAK_REPO` | `/data/another-releases/flatpak` |
| `KEYCHAIN` | `/data/another-im/keychain` |
| `FLATPAK_DEST` | `flatpak-host:/srv/flatpak` (an ssh alias: another.im, port 2222, user flatpak) |
| `FLATPAK_URL` | `https://flatpak.another.im/` |
| `BRANCH` | the version's: `beta` or `stable` |

## The host

`flatpak.another.im` is a CNAME of another.im. nginx serves `/srv/flatpak`
as static files over https; nothing runs there but the web server:

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name flatpak.another.im;

    ssl_certificate     /etc/letsencrypt/live/flatpak.another.im/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/flatpak.another.im/privkey.pem;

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
`-d flatpak.another.im`).
