# Building on macOS

`make bundle-macos` builds the desktop app as `.app` and `.dmg` on a Mac, with
no container: Tauri needs the macOS SDK and codesign, and a container engine on
macOS runs Linux. First done on an Apple silicon Mac (macOS 27, Command Line
Tools only, no full Xcode) on 2026-10-05.

## Prerequisites

```sh
brew install rustup cmake ninja make node
export PATH=$(brew --prefix make)/libexec/gnubin:$(brew --prefix rustup)/bin:$HOME/.cargo/bin:$PATH
rustup default stable
cargo install --locked tauri-cli --version 2.9.1   # the images' pin (docker/web.Dockerfile)
```

GNU make 4.3 or later is required. `/usr/bin/make` is 3.81, which does not
understand the backend's grouped targets (`&:`), and libtacky's Makefile stops
with a message saying so. The `gnubin` entry above makes `make` GNU make.

## Build

libtacky is cloned beside this checkout (`../libtacky`), where
`src-tauri/build.rs` and this Makefile find it:

```sh
git clone https://dev.another.im/another-im/libtacky.git
git -C libtacky submodule update --init native/tacky-omemo/third_party/libomemo-c
git clone https://dev.another.im/another-im/anotherim-js.git

make -C libtacky -j$(sysctl -n hw.ncpu) dist   # dist/libtacky.a
make -C anotherim-js bundle-macos
```

On macOS both Makefiles build everything on the Mac itself (`HOST=1` is the
default there): there is no macOS build image, and no container engine is
needed or started. `bundle-macos` depends on `build` (the UI), `libtacky.a` and
`libtacky_webrtc.dylib`, the webrtc media backend. Make builds the dylib in
`../libtacky/dist` when it is missing or older than `libtacky.a` (the backend's
`platforms/webrtc.mk macos-dylib`, which fetches the prebuilt libwebrtc and
Chromium's clang). Then it runs `cargo tauri build` with the dylib in
`Contents/Resources`, where the shell looks for it. Without the dylib the app
has no calls.

The output is under `src-tauri/target/aarch64-apple-darwin/release/bundle/`:
`macos/another.im.app` and `dmg/another.im_<version>_aarch64.dmg`.
`MACOS_TARGET=x86_64-apple-darwin` names an Intel build, which needs an x86_64
`libtacky.a` and dylib.

Notes:

- The dmg step runs with `CI=true`, so tauri's create-dmg skips the Finder
  window styling. That styling fails with `-10810` outside a logged-in GUI
  session (ssh, a build agent).
- tcllib's installer prints `error: cannot find a critcl to run.` during the
  libtacky build. That is harmless: it skips the optional C accelerators.
- The targets whose recipe is a container launch (`docker-*`,
  `bundle-appimage`, `bundle-flatpak`, `bundle-windows`, `bundle-android`) still
  need podman or docker, on a Mac too. Nothing else does.

## Signing

The bundle is ad-hoc signed. It runs on the Mac that built it. A downloaded
copy is blocked by Gatekeeper until it is signed and notarised
(`xattr -dr com.apple.quarantine another.im.app` to try one anyway).
`Entitlements.plist` (microphone, camera) and the usage strings in
`Info.plist` are already in place for the hardened runtime. With a Developer
ID Application certificate in the keychain:

```sh
export APPLE_SIGNING_IDENTITY="Developer ID Application: <name> (<team>)"
export APPLE_ID=<apple id> APPLE_PASSWORD=<app-specific password> APPLE_TEAM_ID=<team>
codesign --force --options runtime --timestamp -s "$APPLE_SIGNING_IDENTITY" \
    ../libtacky/dist/libtacky_webrtc.dylib
make bundle-macos
```

The dylib is signed first because Tauri signs the executable, not the files
under `Resources`, and notarisation refuses unsigned code anywhere in the bundle.
