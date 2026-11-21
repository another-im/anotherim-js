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
