# Packaging libtacky and the app apart

The app is written against one libtacky release, named in
[`LIBTACKY_VERSION`](../LIBTACKY_VERSION) (the release, its C ABI and its
wire API). A distribution can package the two separately: libtacky once,
on its own, and each front-end against the installed one.

## libtacky

From a libtacky tag (its docs/building.md, "Packaging"):

```sh
make HOST=1 release-build                                   # the release archive, the webrtc media library
make HOST=1 PREFIX=/usr LIBDIR=/usr/lib DESTDIR="$pkgdir" install
```

`install` lays out `include/tacky/` (tacky.h), `lib/libtacky.a`,
`lib/libtacky/libtackymedia_webrtc.so`, `lib/pkgconfig/libtacky.pc`,
`lib/cmake/libtacky/`, `share/libtacky/` (manifest.json, the schema, the
script tree, SHA256SUMS) and `share/doc/libtacky/`. For a build with no
network, the release page carries `libtacky-<version>-vendor.tar.zst`
(libtacky's `make vendor`): unpacked over the source tree, `make HOST=1
OFFLINE=1 CARGO_HOME=$PWD/_build/cargo release-build` fetches nothing. The
release page also carries the same tree prebuilt,
`libtacky-<version>-linux-x86_64.tar.zst`.

## The app

```sh
export LIBTACKY_PREBUILT=pkg-config                         # or the unpacked package's directory
make HOST=1 build                                           # ui/dist; checks the installed libtacky first
cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features desktop
```

A libtacky whose version, abi or wire differs from `LIBTACKY_VERSION` is
refused, by the Makefile and by `src-tauri/build.rs` alike. Install
`src-tauri/target/release/anotherim`; the media library stays where
libtacky's package put it (build.rs bakes that path in, and the shell
looks there after its own directory). Still on the network here: `npm ci`
for the UI and cargo for the shell's crates (`cargo fetch --locked --manifest-path
src-tauri/Cargo.toml` and `cd ui && npm ci` in a prepare step that may use
the network, then the build offline).

The settings' version line names the package in brackets, `anotherim-js
0.9.0 (deb)`. The shell finds it at run time (the Flatpak, an AppImage,
the Nix store, pacman's, dpkg's or rpm's database, the Windows installer's
`uninstall.exe`); a package says it outright with `ANOTHERIM_PACKAGE=<word>`
in the cargo build's environment (`deb`, `rpm`, `aur`, `nix`, ...).

## Nix

The repository is a flake (`flake.nix`, `nix/`) that builds the desktop
shell the way this page describes, for NixOS on x86_64, with libtacky
built from the `libtacky/` submodule at the commit this tree pins
(`inputs.self.submodules`: Nix 2.27 or later, and the repository fetched
as git, not as a tarball):

- `nix/libtacky.nix`: libtacky's own `make lib` and `make install`,
  offline. The Tcl, tcllib, LibreSSL and SQLCipher tarballs are fetched by
  the URLs and checksums in libtacky's `tcl.mk` and `deps.mk`, and its
  crates from each `tacky-*/Cargo.lock`.
- `nix/webrtc.nix`: `libtackymedia_webrtc.so`, as `tacky-media/webrtc.mk`
  builds it: the prebuilt libwebrtc and Chromium's clang by the release and
  checksums in that file, the libc++ trees at the commits the prebuilt's
  `VERSIONS` names.
- `nix/package.nix`: the UI and the shell, their dependencies from
  `ui/package-lock.json` and `src-tauri/Cargo.lock`.

No hash, version or URL is kept in the flake: a new libtacky pin, or a new
version, checksum or URL inside libtacky, is followed on the next build.
What does need the flake changed: a download libtacky's `make lib` adds
(the offline build names it); a crate from git in one of libtacky's
`Cargo.lock`s; a directory of `tacky-media/` that `webrtc/CMakeLists.txt`
starts reading (the flake gives it `webrtc.mk`, `include`, `src` and
`webrtc`); a library libwebrtc starts opening at run time (the media
library's run path); or a new layout of the libwebrtc prebuilt.

Two things a Nix user may meet. The libc++ commits are read from the
prebuilt's `VERSIONS` while the flake is evaluated, so evaluating it
downloads that prebuilt the first time (import from derivation: refused
where `allow-import-from-derivation = false`, as on Hydra; the file is kept
as its own small store path, which the installed media library refers to,
so a garbage collection does not make the next evaluation fetch it again;
`nix flake check --no-build` cannot make it, and fails until one build has),
and the three libc++
trees come by `builtins.fetchGit` at their commits. And the submodules are
fetched recursively: libtacky's own `tacky-media/third_party/libdatachannel`
and its dependencies come too, though nothing here builds them; a local
clone needs `git submodule update --init --recursive` before `nix build .`.

```sh
nix run git+https://dev.another.im/another-im/anotherim-js
```

In a NixOS configuration:

```nix
inputs.anotherim = {
  url = "git+https://dev.another.im/another-im/anotherim-js";
  # The system's own GTK and WebKit, and their updates.
  inputs.nixpkgs.follows = "nixpkgs";
};
# then, in a module:
environment.systemPackages = [ inputs.anotherim.packages.x86_64-linux.default ];
```

`overlays.default` adds it as `pkgs.anotherim`, built with the system's own
nixpkgs. `nix flake update anotherim` moves to the newest commit.

## Building against a prebuilt libtacky

The app pins libtacky by version: [`LIBTACKY_VERSION`](../LIBTACKY_VERSION)
names the release (and its C ABI and wire API), and `make check-pins` holds
the `libtacky/` submodule to it. A libtacky built apart -- its release
package `libtacky-<version>-<platform>.tar.zst` from the forge, unpacked, or
an installed prefix (libtacky's `make install PREFIX=/usr`) -- is used
instead of the submodule with `LIBTACKY_PREBUILT`:

```sh
make app LIBTACKY_PREBUILT=$HOME/libtacky-<version>-linux-x86_64   # an unpacked package
make HOST=1 build LIBTACKY_PREBUILT=pkg-config                       # the installed one (libtacky.pc)
LIBTACKY_PREBUILT=pkg-config cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features desktop
make web LIBTACKY_PREBUILT=<dir>                                     # the browser client, on its share/libtacky/wasm
```

Nothing of libtacky is fetched or built then: no submodule, no `make
libtacky`, `make webrtc` or wasm backend. A package whose version, abi or
wire is not `LIBTACKY_VERSION`'s is refused; the About page names the
package's version and commit. A shell built against an installed libtacky
finds the media library where that package put it
(`<libdir>/libtacky/libtackymedia_webrtc.so`), so a distribution package
does not copy it. Which targets take it: `app`, `app-release`, `bundle`,
`test-embed`, `web`, `web-tar`, `worker-host`, `test-worker`, `appimage`
(whose glibc floor is then the package's). The release bundles --
`bundle-appimage` (Rocky 9's glibc 2.34 floor), `bundle-flatpak` (built
offline inside the GNOME SDK), `bundle-android` and `bundle-windows` --
keep building libtacky from the submodule. A distribution packages the two
apart: libtacky on its own (`make release-build`, then `make install
PREFIX=/usr DESTDIR=...`, offline over its `make vendor` tarball), and this
app against it.

On NixOS (x86_64) the repository is a flake: `nix run
git+https://dev.another.im/another-im/anotherim-js` builds libtacky from the
submodule and the app, offline ("Nix", above).
