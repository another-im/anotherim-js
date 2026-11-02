#!/usr/bin/env python3
"""Write the Flatpak's generated sources from this checkout.

    tools/flatpak-sources.py [--check] [ROOT]

flatpak-builder builds with no network, from what its manifest lists. The
manifest (flatpak/im.another.messenger.yml) names three generated files beside
it, written here from this clone alone -- the nested backend libtacky/ and the
pins in its makefiles -- so a clone of this repository builds its Flatpak
without the superproject this script's namesake lived in:

  another-im-sources.json        the backend's module: the nested libtacky/ as a
                                 directory, every tarball its `make lib`
                                 would download (tcl.mk's and deps.mk's
                                 URLs and checksums, read from the makefiles
                                 so no copy here can drift), and the libwebrtc
                                 media backend `make webrtc` left in
                                 build/backend/root/dist
  another-im-cargo-sources.json  the backend's crates, from the Cargo.lock of
                                 each crate its `make lib` builds
                                 (libtacky/tacky-core, tacky-crypto and
                                 tacky-omemo: no workspace since v1.0.0-alpha7)
  node-modules.tar.gz            ui/node_modules, for vite (the UI's lockfile
                                 installed: `npm ci` in ui/ first)

and checks a fourth, flatpak/cargo-sources.json (the shell's crates, from
src-tauri/Cargo.lock), which is committed and rewritten when it is stale.

--check writes nothing: it compares the two JSON files that exist with what
would be written, and fails on a difference (a set that does not exist yet
passes; flatpak/build.sh writes a fresh one). flatpak/check-pin.sh runs this.
"""
import gzip
import json
import glob
import os
import re
import subprocess
import sys
import tarfile

CRATES = "https://static.crates.io/crates/{0}/{0}-{1}.crate"
CARGO_CONFIG = ('[source.crates-io]\nreplace-with = "vendored-sources"\n\n'
                '[source.vendored-sources]\ndirectory = "cargo/vendor"\n')


def cargo_sources(*lock_paths):
    """flatpak-cargo-generator's shape: a .crate archive and its checksum per
    registry package, then cargo's config pointing at them. Several lockfiles
    go into one vendor directory, each package once."""
    out = []
    seen = set()
    for lock_path in lock_paths:
        text = open(lock_path, encoding="utf-8").read()
        for block in text.split("[[package]]")[1:]:
            fields = dict(re.findall(r'^(\w+) = "([^"]*)"', block, re.M))
            source = fields.get("source", "")
            if not source:
                continue  # a workspace member, or a crate beside it by path
            if not source.startswith("registry+"):
                sys.exit(f"flatpak-sources: {lock_path}: {fields['name']} comes from {source}, "
                         "which this script does not stage")
            if (fields["name"], fields["version"]) in seen:
                continue
            seen.add((fields["name"], fields["version"]))
            out.extend(crate_source(fields))
    out.append({"type": "inline", "contents": CARGO_CONFIG,
                "dest": "cargo", "dest-filename": "config.toml"})
    return out


def crate_source(fields):
    """One registry package: its archive, and the checksum file cargo wants."""
    name, version, sha = fields["name"], fields["version"], fields["checksum"]
    dest = f"cargo/vendor/{name}-{version}"
    return [{"type": "archive", "archive-type": "tar-gzip",
             "url": CRATES.format(name, version), "sha256": sha, "dest": dest},
            {"type": "inline",
             "contents": json.dumps({"package": sha, "files": {}}),
             "dest": dest, "dest-filename": ".cargo-checksum.json"}]


def make_vars(tacky, names):
    """The pins as the backend's own make expands them."""
    probe = "".join(f"\t@echo '{n}=$({n})'\n" for n in names)
    r = subprocess.run(
        ["make", "-s", "--no-print-directory", "-C", tacky, "-f", "Makefile",
         "-f", "/dev/stdin", "flatpak-sources-print"],
        input=f"flatpak-sources-print:\n{probe}", capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"flatpak-sources: reading the pins from {tacky}:\n{r.stderr}")
    vals = dict(l.split("=", 1) for l in r.stdout.splitlines() if "=" in l)
    missing = [n for n in names if not vals.get(n)]
    if missing:
        sys.exit(f"flatpak-sources: {tacky}'s makefiles define no {', '.join(missing)}")
    return vals


def backend_sources(root):
    tacky = os.path.join(root, "libtacky")
    v = make_vars(tacky, [
        "TCL_TAR", "TCL_URL", "TCL_SHA256", "TCLLIB_TAR", "TCLLIB_URL", "TCLLIB_SHA256",
        "LIBRESSL_VER", "LIBRESSL_SHA256", "SQLCIPHER_VER", "SQLCIPHER_URL",
        "SQLCIPHER_SHA256"])
    # The libressl URL is written into its fetch rule, not a variable.
    deps_mk = open(os.path.join(tacky, "deps.mk"), encoding="utf-8").read()
    m = re.search(r"call fetch,(https://\S*libressl-)\$\(LIBRESSL_VER\)(\.tar\.gz)", deps_mk)
    if not m:
        sys.exit("flatpak-sources: no LibreSSL fetch rule in libtacky/deps.mk")
    libressl_url = m.group(1) + v["LIBRESSL_VER"] + m.group(2)

    def tarball(url, sha, dest, name):
        return {"type": "file", "url": url, "sha256": sha, "dest": dest, "dest-filename": name}

    # The directories match the build-commands' BUILDDIR/DEPSDIR/... (the
    # manifest), which are what the Makefile's BACKEND_VARS name under
    # build/backend.
    srcs = [
        {"type": "dir", "path": "../libtacky", "dest": "libtacky",
         "skip": [".git", "_build", "dist", "target"]},
        tarball(v["TCL_URL"], v["TCL_SHA256"], "b/deps", v["TCL_TAR"]),
        tarball(v["TCLLIB_URL"], v["TCLLIB_SHA256"], "b/deps", v["TCLLIB_TAR"]),
        tarball(libressl_url, v["LIBRESSL_SHA256"], "b/libressl",
                f"libressl-{v['LIBRESSL_VER']}.tar.gz"),
        tarball(v["SQLCIPHER_URL"], v["SQLCIPHER_SHA256"], "b/sqlcipher",
                f"sqlcipher-{v['SQLCIPHER_VER']}.tar.gz"),
    ]
    # The libwebrtc media backend: Chromium's clang and libc++ over the
    # prebuilt libwebrtc, which a sandbox with no network cannot fetch, so
    # the one `make webrtc` built (make bundle-flatpak builds it first) goes
    # in as a file. It links nothing but libc, libm and libgcc_s, and has no
    # Tcl in it: libtacky.a's binding opens it by path.
    so = os.path.join(root, "build/backend/root/dist/libtackymedia_webrtc.so")
    if not os.path.isfile(so):
        sys.exit(f"flatpak-sources: no {so}; build it first (make webrtc, in the web image)")
    srcs.append({"type": "file", "path": "../build/backend/root/dist/libtackymedia_webrtc.so"})
    return srcs


def node_modules(root, out):
    nm = os.path.join(root, "ui", "node_modules")
    if not os.path.isfile(os.path.join(nm, ".package-lock.json")):
        sys.exit(f"flatpak-sources: no installed {nm}; run npm ci in ui/ first")

    def reset(ti):
        ti.uid = ti.gid = 0
        ti.uname = ti.gname = ""
        ti.mtime = int(os.environ.get("SOURCE_DATE_EPOCH", "0"))
        return ti
    tmp = out + ".part"
    # gzip's own header carries a time too; 0, so one tree is one tarball.
    with gzip.GzipFile(tmp, "wb", mtime=0) as gz, tarfile.open(fileobj=gz, mode="w") as tf:
        tf.add(nm, arcname="node_modules", filter=reset)
    os.replace(tmp, out)


def dump(obj):
    return json.dumps(obj, indent=4) + "\n"


def main(argv):
    check = "--check" in argv
    args = [a for a in argv if a != "--check"]
    root = os.path.abspath(args[0] if args else os.path.join(os.path.dirname(__file__), ".."))
    fp = os.path.join(root, "flatpak")
    want = {
        "another-im-sources.json": dump(backend_sources(root)),
        # Every crate of the backend's own: libtacky 1.2 added tacky-olm
        # (vodozemac) and tacky-keyring, which a fixed list left out, and
        # the libtacky module failed offline on them.
        "another-im-cargo-sources.json": dump(cargo_sources(
            *sorted(glob.glob(os.path.join(root, "libtacky", "tacky-*", "Cargo.lock"))))),
        "cargo-sources.json": dump(cargo_sources(os.path.join(root, "src-tauri", "Cargo.lock"))),
    }
    stale = []
    for name, text in want.items():
        path = os.path.join(fp, name)
        have = open(path, encoding="utf-8").read() if os.path.exists(path) else None
        if have is not None and json.loads(have) == json.loads(text):
            continue
        if check:
            if have is not None:
                stale.append(name)
            continue
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"flatpak-sources: wrote flatpak/{name}")
    if check:
        if stale:
            print("flatpak-sources: stale: " + ", ".join(stale), file=sys.stderr)
            return 1
        return 0
    node_modules(root, os.path.join(fp, "node-modules.tar.gz"))
    print("flatpak-sources: wrote flatpak/node-modules.tar.gz")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
