# Building libtacky and anotherim-js natively on macOS

Reproduction log. First done 2026-10-05 on an Apple Silicon Mac (arm64), macOS 27.0.1
(Darwin 27.0.0), Command Line Tools only (no full Xcode, no Docker).

**The current recipe is [docs/macos.md](macos.md):** two `make` commands, with no flags and no workarounds.
This file is the history in order. §0–5 are the first build and its workarounds, which the
commits in §6–8 made unnecessary.

The upstream build is meant to run in a Docker image. `HOST=1` bypasses that and
builds on the Mac itself.

## 0. Prerequisites (Homebrew)

```sh
brew install rustup cmake ninja make
export PATH=/opt/homebrew/opt/make/libexec/gnubin:/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH
rustup default stable          # got rustc 1.99.0 / cargo 1.99.0
```

- **GNU make ≥ 4.3 is required.** Apple's `/usr/bin/make` is 3.81 and does not understand
  the grouped targets (`&:`) in `deps.mk`. It fails with `warning: overriding commands for target '&'`
  followed by `cd .../tcl9.0.3/unix: No such file`. The `gnubin` PATH entry above makes `make` mean GNU make 4.4.1.
- Already present: `clang`/`libtool` (CLT), `tclsh` 8.5 (system), `node`/`npm` (Homebrew), `curl`, `shasum`.

## 1. Clone

```sh
mkdir -p ~/another-im && cd ~/another-im
for r in anotherim-js anotherim-swift libtacky; do
  git clone https://dev.another.im/another-im/$r.git
done
git -C libtacky submodule update --init native/tacky-omemo/third_party/libomemo-c
```

Commits used: libtacky `8124981` (v1.0.0-alpha3 README).
The `another-rtc` submodule is not needed for the default `MEDIA_BACKEND=webrtc`.

## 2. libtacky → `dist/libtacky.a`

```sh
cd ~/another-im/libtacky
# Workaround: tacky-omemo's C test programs are Linux-only (test_faults.c needs <elf.h>
# and GNU ld --wrap). CMake builds them on any non-cross build, so turn them off in the cache
# before make configures that tree. make's own cmake call keeps the cached value.
cmake -S native/tacky-omemo -B native/tacky-omemo/build -DTACKY_OMEMO_TESTS=OFF
make HOST=1 -j$(sysctl -n hw.ncpu) dist
```

Only `test_faults` is Linux-only (it includes `<elf.h>`, and its link uses GNU ld's `--wrap=malloc` etc., which Apple's ld
lacks). The other five C tests build and pass on macOS. Checked 2026-10-05 in a separate build dir, so the real tree was not touched:

```sh
cd ~/another-im/libtacky/native/tacky-omemo
B=/tmp/omemo-tests
cmake -S . -B $B -DTACKY_OMEMO_TESTS=ON \
  -DOPENSSL_ROOT_DIR=$HOME/another-im/libtacky/_build/libressl/prefix -DOPENSSL_USE_STATIC_LIBS=TRUE \
  -DLIBOMEMO_C_ARCHIVE=$PWD/third_party/libomemo-c/build/src/libomemo-c.a
cmake --build $B --target test_wire test_crypto test_session test_store test_account
(cd $B && ctest -E faults)      # 100% tests passed out of 5 (wire, crypto, session, store, account)
```

(The first time, the cmake line ran after the failure. Running it beforehand on a fresh tree
should work the same way, because the option is only read from the cache. Confirm this on the next Mac.)

Result: `dist/libtacky.a`, 177 MB, arm64, exports `_tacky_create`, `_tacky_send`, `_tacky_destroy`.
Time: a few minutes. It downloads Tcl 9.0.3, tcllib 2.0, LibreSSL and SQLCipher into `_build/deps`.

Harmless noise in the log: `error: cannot find a critcl to run.` comes from tcllib's
installer (it skips the optional C accelerators). The build still exits 0.

The working tree stays clean: no tracked file is modified.

## 3. anotherim-js → macOS Tauri app (`bundle-macos`)

`src-tauri/build.rs` finds the sibling `../libtacky` (embed/tacky.h + dist/libtacky.a) by itself.
No submodule checkout and no `build/backend` is needed.

```sh
# tauri-cli, the same pin as the project's Docker images (docker/web.Dockerfile)
cargo install --locked tauri-cli --version 2.9.1

cd ~/another-im/anotherim-js
# NPM=npm: the Makefile defaults to Debian's /usr/share/nodejs/npm/bin/npm-cli.js
make HOST=1 NPM=npm build            # vite → ui/dist (npm ci runs the first time)
```

Node used: Homebrew node v26.10.0. The images pin 22.23.3, and the newer node worked for `build`.

### 3a. The webrtc media library (required, the app does not start calls/backend without it)

The shell always runs the backend with `-media-backend webrtc -webrtc-lib <path>` and looks for
`libtacky_webrtc.dylib` beside the executable or in `Contents/Resources`. **Plain `make bundle-macos`
does not build it or put it in the bundle**, so that `.app` is missing the library. Build it in libtacky:

```sh
cd ~/another-im/libtacky
make -f platforms/webrtc.mk TACKY_DIR=$PWD macos-dylib
#   downloads the prebuilt libwebrtc (shiguredo webrtc.macos_arm64.tar.gz) and Chromium's clang,
#   builds against the Tcl in _build/local (from step 2) → dist/libtacky_webrtc.dylib (18 MB)
make -f platforms/webrtc.mk TACKY_DIR=$PWD verify-macos-dylib   # optional: exports, linked frameworks
```

It links only system frameworks (AVFoundation, CoreAudio, …) and reaches Tcl through stubs.
Load check (must print `webrtc loaded OK`):

```sh
cat > /tmp/loadwebrtc.tcl <<'EOF'
set auto_path [linsert $auto_path 0 [file normalize lib] [file normalize _build/local/lib]]
source lib/tackymedia/media.tcl
load dist/libtacky_webrtc.dylib Tackymediawebrtc
puts "webrtc loaded OK: [namespace children ::tacky::media]"
EOF
_build/local/bin/tclsh9.0 /tmp/loadwebrtc.tcl
```

### 3b. The app bundle and dmg

**Don't run plain `make bundle-macos` (no `HOST=1`).** `bundle-macos` is a host goal, but its recipe runs a
sub-make, `$(MAKE) build`, that doesn't pass `HOST=1` on, so the sub-make sends `build` to the container
(docker/run.sh → podman). On Apple Silicon the podman VM and the Debian image are arm64, while
`docker/web.Dockerfile` downloads the **x86_64** `rustup-init`. The VM hands that binary to qemu-user,
which then fails with `qemu-x86_64-static: Could not open '/lib64/ld-linux-x86-64.so.2'`
(seen 2026-10-05, `make[1]: *** [in-container] Error 255`).

Run tauri directly instead of `make bundle-macos`. This is the same command the Makefile runs, plus two additions:
- `--config` adds the dylib to `Contents/Resources` without editing the repo.
- `CI=true` makes tauri's create-dmg skip the Finder/AppleScript window styling. Without it the dmg step fails with
  `osascript … execution error: An error of type -10810` when it isn't run from a logged-in GUI Terminal.
  From a normal Terminal.app session it may work without `CI=true`, but then you get the styled dmg window.

```sh
cd ~/another-im/anotherim-js/src-tauri
DY=$HOME/another-im/libtacky/dist/libtacky_webrtc.dylib
CI=true cargo tauri build --features desktop --target aarch64-apple-darwin --bundles app,dmg \
  --config "{\"bundle\":{\"resources\":{\"$DY\":\"libtacky_webrtc.dylib\"}}}"
```

Output:
- `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/another.im.app`
  (`Contents/MacOS/anotherim`, `Contents/Resources/libtacky_webrtc.dylib`, `icon.icns`)
- `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/another.im_0.3.4_aarch64.dmg` (22 MB)

Signing: ad-hoc/linker-signed only (no Developer ID, not notarised). Fine for local use. Another Mac will
Gatekeeper-block a downloaded copy until it is signed (`xattr -dr com.apple.quarantine another.im.app` to test).

Smoke test done: the app launches and stays up (`--transient 1` = throwaway session). No sign-in or call was tried.

## 4. Reference: first successful run (2026-10-05)

| repo | commit |
|---|---|
| libtacky | 8124981 |
| anotherim-js | 29384a4 |
| anotherim-swift | de98667 (not built: needs full Xcode for the iOS/macOS xcframework, `make host-swift`) |

Toolchain: macOS 27.0.1 (Darwin 27.0.0) arm64, Command Line Tools clang, Homebrew rustup → rustc 1.99.0,
cmake, ninja, GNU make 4.4.1, node 26.10.0, tauri-cli 2.9.1.

All three working trees stayed clean (no tracked file modified).

sha256 of the artifacts (expect them to differ on a rebuild, because builds aren't reproducible byte for byte):
```
ed63c928…f8a7d  libtacky/dist/libtacky.a
954b4d85…f23e7  libtacky/dist/libtacky_webrtc.dylib
5b9a53ca…0c805  another.im_0.3.4_aarch64.dmg
```

## 5. Things worth fixing upstream (so the next Mac needs fewer workarounds)

1. `native/tacky-omemo/CMakeLists.txt`: build `test_faults` only on Linux (glibc + GNU ld) and keep the other five tests on macOS, because they pass there. Don't turn off `TACKY_OMEMO_TESTS` as a whole.
2. `anotherim-js`: `bundle-macos` should depend on the webrtc dylib and add it to the bundle
   (e.g. `bundle.resources` in `tauri.macos.conf.json`, or `--config` in the recipe like above).
3. `anotherim-js/Makefile`: `NPM ?=` default is the Debian path. `npm` on PATH would work on a Mac.
4. The Makefiles need GNU make ≥ 4.3. Saying so (or checking for it) would replace the confusing 3.81 failure.
5. `anotherim-js/Makefile` `bundle-macos`: run `$(MAKE) HOST=1 build`, so the recipe of a host-only goal stays on the host.
6. `docker/web.Dockerfile`: the rustup-init URL and `ANOTHER_IM_WASM_CARGO/RUSTC` hardcode `x86_64-unknown-linux-gnu`.
   Choose the triple by `uname -m` (or `TARGETARCH`) so the image builds on arm64 hosts.

## 6. Upstream fixes committed (2026-10-05, on `develop`; pushed in §7)

| repo | commit | what |
|---|---|---|
| libtacky | 833cf6c | `test_faults` Linux-only (fix 1); Makefile errors on make < 4.3 (fix 4) |
| anotherim-js | 3675d5d | `docker/run.sh` pins `--platform linux/amd64` (fix 6, done this way instead: the image is x86_64 throughout, not only rustup). Not tested on an arm64 engine |
| anotherim-js | 204b5ec | `bundle-macos`: `HOST=1 build`, builds and bundles the webrtc dylib, `CI=true`; `NPM` defaults to `npm` off Debian (fixes 2, 3, 5); `docs/macos.md`; README macOS row |

After these, steps 2–3 shrink to:

```sh
make -C libtacky HOST=1 -j$(sysctl -n hw.ncpu) dist     # no cmake pre-step needed
make -C anotherim-js bundle-macos                        # no HOST/NPM, no manual tauri command
```

Verified 23:09 on this Mac (macOS 27.0.1, Darwin 27.0.0).
`make bundle-macos` exit 0; `Contents/Resources/libtacky_webrtc.dylib` present; `hdiutil verify` VALID;
the app runs with `--transient 1`. dmg sha256 `a2e209c7…e4a4`.
omemo tests on a fresh build dir with the new CMakeLists: 5/5 passed.

## 7. Pushed and released (2026-10-05)

- Pushed `develop` over ssh (`ssh://git@dev.another.im:3022/another-im/<repo>.git`):
  libtacky `8124981..833cf6c`, anotherim-js `29384a4..204b5ec`.
- Release v0.3.4 (id 23, prerelease): uploaded `another-im-tauri-0.3.4-aarch64-unsigned.dmg` (unsigned, ad-hoc). Replaced `SHA256SUMS`
  (delete asset 44, upload 46 with the dmg line added). Release notes now list the macOS download and the quarantine workaround.
  Done through the Gitea/Forgejo API with a forge access token. The dmg's `ui/` and `src-tauri/` are identical to tag v0.3.4.
- Checked by downloading from the public URL: `shasum -a 256 -c` OK.

## 8. macOS is host-only (2026-10-05, pushed)

The user wanted the target clean: no podman exists on the Mac and nothing should reach for it.
- libtacky `f2c3f98`: `HOST ?= 1` when `uname -s` is Darwin, so `make dist` needs no `HOST=1`.
- anotherim-js `b61338b` (rebased onto 0.3.5 `af5e9a7`, which landed upstream meanwhile; no conflict): the same Darwin default.
  `bundle-macos` is now a plain rule, `bundle-macos: build $(LIBTACKY) $(MACOS_WEBRTC)`, and the dylib is a real target
  (rebuilt by webrtc.mk when missing or older than libtacky.a). No sub-make `HOST=1` and no shell checks.
- Verified: a full build `make -C libtacky dist && make -C anotherim-js bundle-macos` with fake `podman`/`docker` on PATH
  that log and exit 99 → exit 0, trap log empty, dylib in `Contents/Resources`.

Recipe now, with no flags at all:
```sh
make -C libtacky -j$(sysctl -n hw.ncpu) dist
make -C anotherim-js bundle-macos
```

## 9. 0.3.5 macOS build (2026-10-05 23:35)

- Built at anotherim-js `b61338b` (tag v0.3.5 = `af5e9a7`; `ui/` and `src-tauri/` identical) and libtacky `f2c3f98`
  (v1.0.0-alpha3 + build-file changes only). `make -C libtacky dist && make -C anotherim-js bundle-macos`, podman/docker trapped, not called.
- `another.im_0.3.5_aarch64.dmg` 22,927,255 bytes, `CFBundleShortVersionString` 0.3.5, `hdiutil verify` VALID, app runs (`--transient 1`).
- Uploaded to release v0.3.5 (id 24) as `another-im-tauri-0.3.5-aarch64-unsigned.dmg` (asset 53).
  sha256 `fc5b4560c60046f837cad191e96752c8a3f912653d5ed491acad673bb15adf9b`. Checked by downloading it again.
- Not touched: `SHA256SUMS` and the release notes. Another publisher was still uploading assets at the time.

## 10. 0.3.5 release finished (2026-10-05)

After the other publisher's uploads were done (their `SHA256SUMS` was uploaded 11 s before the dmg and lacked it):
- `SHA256SUMS` replaced: the five lines it had plus the dmg line (new asset 54, old 52 deleted).
- Release notes: the Downloads line now lists the macOS dmg, plus a **macOS** paragraph (unsigned, the quarantine workaround, sign-in/calls/notifications not tried on a Mac).
- Checked from the public URLs: one `SHA256SUMS` with 6 lines, and `shasum -a 256 -c` on the dmg OK.

## 11. Signed and notarised 0.3.5 (2026-10-06)

Full Xcode 27.0 is now installed and selected (§0 said Command Line Tools only).
Signing ran in the session of the macOS user who owns the login keychain with the certificate and the
`another-im` notarytool profile. The build user's shell has no access to that keychain. I staged a copy of the
0.3.5 `.app` (built in §9) and `Entitlements.plist` in `/Users/Shared/another-im-sign`, and the user ran
the steps now in `docs/macos.md` → "Signing and notarising":

- Identity `Developer ID Application: Narayana OU (K78H7BT98L)`. dylib, then app, signed with `--options runtime --timestamp`
  (+ entitlements on the app). `codesign --verify --deep --strict` OK.
- App notarised: submission `75d0e5db-299c-4938-8a64-27f846224b0c` Accepted, stapled, `spctl` → Notarized Developer ID.
- dmg (`hdiutil create` UDZO, app + /Applications link) signed, notarised: submission `3b94b52d-4cdb-43d2-9fbb-160c66b6d7c5`
  Accepted, stapled. `spctl -t open` → Notarized Developer ID.
- Checked independently from the build user: the dmg and the app inside both stapled and accepted, the dylib signed by the same team.
  The app runs, including a copy downloaded from the release and quarantined. `open` (LaunchServices) is not available to the
  build user, so a double-click launch was left to the user.
- Release v0.3.5: uploaded `another-im-tauri-0.3.5-aarch64.dmg` (asset 55, 25,179,202 bytes,
  sha256 `1f5784deacd3f28e30f9aaf50c205f467c042017b0d31be8f649cee8975e99ce`). `SHA256SUMS` replaced (asset 56). The unsigned dmg
  (53) was deleted. The notes now say signed and notarised (no xattr step).
- Not yet tested: a call with the signed build. The webrtc dylib is loaded lazily, not at launch.

## 12. Pull from upstream and rebuild (2026-10-10)

- `git fetch` + `git merge --ff-only` in all three repos. Working trees were clean, no local commits, so fast-forward only:
  libtacky → `c644b183` (v1.0.0-alpha11 + 7, 414 commits), anotherim-js → `aae0508` (tag v0.3.8, 36 commits),
  anotherim-swift → `8502cb6` (7 commits).
- Upstream changed the layout: `native/tacky-omemo` and `platforms/webrtc.mk` are gone (now top-level `tacky-omemo/`,
  `tacky-media/`), the dylib is now `libtackymedia_webrtc.dylib` built by libtacky's `make webrtc-macos`, and the
  libomemo-c submodule step is no longer in the recipe. The only submodule now is `tacky-media/third_party/libdatachannel`, left uninitialised
  (not needed for the webrtc backend, so it was not fetched).
- Leftovers of the old layout remain untracked in libtacky (`native/`, `target/`, `libtacky.a`). They were left alone.
- Toolchain unchanged from §0 (GNU make 4.4.1, rustc 1.99.0, node 26.10.0, tauri-cli 2.9.1, which is still the images' pin).
- Build, the recipe in `docs/macos.md` as is:
  ```sh
  make -C libtacky -j$(sysctl -n hw.ncpu) dist
  make -C anotherim-js bundle-macos
  ```
- Result: both exit 0, nothing extra needed and no workaround. libtacky `dist` took 25 s (deps from §2 were already in `_build`),
  `bundle-macos` took 52 s. `bundle-macos` built the webrtc dylib itself (`make -C libtacky webrtc-macos` → tacky-media,
  prebuilt libwebrtc m154.8037.1.1, sha OK) → `libtacky/dist/libtackymedia_webrtc.dylib` (18.9 MB, 53 `tacky_media_*` exports,
  system frameworks only). The old `dist/libtacky_webrtc.dylib` from §3a is still there but unused.
- Output: `another.im.app` (`Contents/Resources/libtackymedia_webrtc.dylib`, the name `src-tauri/src/app.rs` looks for) and
  `another.im_0.3.8_aarch64.dmg`, 22,527,993 bytes, sha256 `43e2e1c5a847c4c0079cf97914437d8aa5795b08da27c09a538ad82a4265e072`.
  `CFBundleShortVersionString` 0.3.8, `hdiutil verify` VALID, ad-hoc signed (not Developer ID; signing per `docs/macos.md` not done).
- Smoke test: `another.im.app/Contents/MacOS/anotherim --transient 1` still running after 15 s, then killed. The only log line is an
  `NSXPCSharedListener … 'ClientCallsAuxiliary': Connection interrupted` message, which is expected for a process without a GUI login session.
- Noted, not changed: libtacky's `CARGO_PROFILE` defaults to `debug` (deps.mk: "release for a shippable … libtacky.a"), and no recipe
  sets it, so `dist/libtacky.a` links tacky-core from `_build/target/debug` (tacky-crypto is always release). The same goes for every
  desktop build, not only the Mac. `make -C libtacky CARGO_PROFILE=release dist` would give a release core.
- Working trees after the build: anotherim-js and anotherim-swift clean, libtacky only has the §12 untracked leftovers.

## 13. Signing script (2026-10-10)

The user asked "How do we create script for signing?", pasting the 0.3.5 session from §11.
- Added `anotherim-js/tools/sign-macos.sh`: §11's steps as one script, run as the keychain user (`ann`).
  `tools/sign-macos.sh [-o DIR] [-i ID] [-p PROFILE] [-e PLIST] [-n] another.im.app`. It copies the app to DIR, signs every dylib
  in the bundle and then the app (runtime + entitlements), notarises and staples it, builds and signs `another-im-tauri-<ver>-<arch>.dmg`,
  notarises and staples that, and prints the sha256. The identity is auto-picked when the keychain has exactly one Developer ID
  Application identity. It checks that the notary profile works before it starts and stops on any status other than Accepted, printing `notarytool log`.
  It refuses an output dir that holds the input app (otherwise it would `rm -rf` its own source). `docs/macos.md` → "Each release" now points to it.
- Tested as the build user only, ad hoc (`-n -i -`): app and dylib `flags=adhoc,runtime`, both entitlements present, dmg `hdiutil verify`
  VALID. The error paths were checked too: no identity, `-i -` without `-n`, a path that is not a bundle, output = input. **Not yet run with the real
  identity and notarisation.**
- Staged for the user in `/Users/Shared/another-im-sign/0.3.8/`: the 0.3.8 `another.im.app` (§12), `sign-macos.sh`, `Entitlements.plist`.
  The 0.3.5 files one level up are untouched.

## 14. anotherim-swift (iOS app) builds on the Mac (2026-10-10)

The user: "maybe try to build swift version?", then "tclsh - why not 9.0? its stable. libomemo - bye." Xcode is now installed: Xcode 27.0
(27A266a), iOS/simulator/macOS SDK 27.0, simulator runtime iOS 27.0. anotherim-swift at `8502cb6` (master), backend submodule `tacky`
pinned at libtacky `9d05899f`.
- Installs: `brew install xcodegen swiftlint` → xcodegen 2.46.0, swiftlint 0.65.1;
  `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`. PATH as in §0 (without it `cargo` is not found: `env: cargo: No such file`).
  (`brew install tcl-tk` was tried first: Homebrew's tcl-tk is **9.1.0**, `tclsh9.1`, and there is no 9.0 formula. It was uninstalled
  again, with its libtommath dependency. No Homebrew Tcl is needed now.)
- Submodule, only `tacky`, not recursive (libdatachannel is not read by the iOS build), using the local libtacky clone as reference
  (the .gitmodules URL is ssh port 3022):
  ```sh
  cd anotherim-swift
  git -c protocol.file.allow=always submodule update --init --reference ../libtacky tacky
  ```
- Changes in the anotherim-swift working tree (not committed yet):
  - `Makefile`: `tacky-checkout` no longer fetches `native/tacky-omemo/third_party/libomemo-c` (gone from the backend since 2026-10-07,
    OMEMO is the Rust `tacky-omemo/`; it failed with `error: pathspec ... did not match`), and `deps` inits `tacky` without `--recursive`.
    `HOST_TCLSH` is a `tclsh9.0` on PATH or else `build/backend/host/_build/local/bin/tclsh9.0`, which `backend` builds first from the
    backend's pinned Tcl 9.0.3 with its own tcl.mk (`make -C tacky BASEDIR=build/backend/host DEPSDIR=build/backend/host/deps <tclsh>`).
    It is passed to ios.mk as `HOST_TCLSH=`.
  - `.gitmodules` comment, `README.md` (no `tcl-tk` in the brew line) and `TACKY-MIGRATION.md`: libomemo-c gone, where the tclsh9.0 comes from.
  - `AnotherIMTests/PinGateTests.swift:110` (`XCTAssertNil(await ...)`: 'async' call in an autoclosure, a Swift 6 error) and
    `AnotherIMTests/ChatScreenLayoutGroupTests.swift:66` (type-check timeout in a `map` closure): the test target did not compile.
- Commands, the README's as they are now, from a clean `build/backend`:
  ```sh
  gmake backend -j$(sysctl -n hw.ncpu)    # ~4 min: Tcl 9.0.3 for the host, then both slices (LibreSSL 4.3.2, Tcl, tcllib, SQLCipher, Rust)
  gmake app-ios                           # ** BUILD SUCCEEDED **
  gmake app-macos                         # Designed for iPad, ** BUILD SUCCEEDED **
  gmake test 'TEST_DESTINATION=platform=iOS Simulator,name=iPhone 17'   # no "iPhone 16" in Xcode 27 → 339 tests, 0 failures
  ```
- **Race in libtacky's `platforms/ios.mk` with `-j`:** both slices' `ios-lib` make the one shared SQLCipher amalgamation
  (`build/backend/sqlcipher/sqlcipher-4.14.0/sqlite3.c`, deps.mk's `rm -rf` + `tar xzf` + `make sqlite3.c`) at the same time. In the
  clean rebuild the simulator slice deleted the tree while the device slice ran `mksqlite3h.tcl` → `couldn't open .../ext/fts5/fts5.h`.
  Running `gmake backend` again finishes it (the amalgamation is then present; 14 s). The first clean build got through on timing. Not fixed:
  it is libtacky's (the amalgamation would need to be made once, before the slices).
- The app compiles first time (477 warnings, mostly swiftlint style: 292 vertical_whitespace_between_cases). A harmless
  `xcodebuild: error: 'AnotherIM.xcodeproj' does not exist.` is printed during the first `xcodegen generate`; the build goes on.
- Products: `build/DerivedData/Build/Products/Debug-iphonesimulator/AnotherIM.app` (84 MB) and `Debug-iphoneos/AnotherIM.app` (69 MB, the
  Designed-for-iPad build). Unsigned (`CODE_SIGNING_ALLOWED=NO`). No dmg: this is an iOS app.
- Smoke test: installed and launched on the iPhone 17 simulator (`im.narayana.anotherim.ios`); it shows the "Create PIN" screen.
- `gmake archive` (signed device archive) not run: needs a DEVELOPMENT_TEAM.

## 15. anotherim-js develop as 0.3.9-pre (2026-10-10)

The user: "also checkout the develop branch and compile for macos 0.3.9pre".
- anotherim-js: `git fetch`, local develop was 2 ahead (the §12/§13 docs and sign script, not on origin) and 19 behind; `git rebase origin/develop`
  → develop = origin/develop `0993eaf` + those two. Upstream adds Lucide icons, the settings rework, the macOS overlay title bar (c368626,
  "Not run on a Mac" upstream), OMEMO 2 indicators, the typing row and unreadable-run rows. The libtacky pin is still `c644b183` = ../libtacky develop.
- Upstream still says 0.3.8, so the version was set only in the working tree, then restored with `git checkout` after the build:
  ```sh
  sed -i '' 's/"version": "0.3.8"/"version": "0.3.9-pre"/' anotherim-js/ui/package.json anotherim-js/src-tauri/tauri.conf.json
  make -C libtacky -j$(sysctl -n hw.ncpu) dist    # nothing to do
  make -C anotherim-js bundle-macos               # 37 s
  git -C anotherim-js checkout ui/package.json src-tauri/tauri.conf.json
  ```
- Output: `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/another.im_0.3.9-pre_aarch64.dmg`, 22,584,359 bytes,
  sha256 `26184c5b1fae6a8fc41c632dd8b21f0767670c27bdb2ca4ff5b7d664781f05a6`, `hdiutil verify` VALID. CFBundleShortVersionString and
  CFBundleVersion 0.3.9-pre, `libtackymedia_webrtc.dylib` in Resources, ad-hoc signed (not Developer ID).
- Smoke test: `--transient 1` still alive after 15 s, only the expected `ClientCallsAuxiliary` XPC line. The overlay title bar needs a GUI look.

## 16. libtacky: the iOS SQLCipher race fixed (2026-10-10)

The user: "please also change libtacky needed" (the §14 race).
- `libtacky/platforms/ios.mk` (develop `c644b183`, same file as the anotherim-swift pin `9d05899f`): the amalgamation
  (`$(SQLCIPHER_BUILD)/sqlcipher-<ver>/sqlite3.c`) is now a rule of ios.mk itself, `make -C $(TACKY_DIR) sqlcipher-sources
  SQLCIPHER_BUILD=... TCLSH9=$(HOST_TCLSH)`, run once; each slice's `libtacky-<sdk>.a` and `ios-deps` depend on it instead of on the
  tarball, so the slices' `ios-lib` sub-makes find it made and never run deps.mk's `rm -rf` + regenerate. Uncommitted.
- Test, a clean `-j` build of libtacky develop into a separate tree:
  ```sh
  gmake -C anotherim-swift backend TACKY=../libtacky BACKEND=build/backend-dev -j$(sysctl -n hw.ncpu)
  ```
  exit 0 in 245 s (this also built its own host tclsh 9.0.3 under `build/backend-dev/host`); one `rm -rf` of the SQLCipher tree in the log,
  `sqlcipher-sources` before both `ios-lib`; xcframework with `ios-arm64` and `ios-arm64-simulator`.
- Running the Designed-for-iPad app on the Mac: not possible as the build user (no signing identity, no GUI session). It needs an
  Apple Development signature and profile for team K78H7BT98L (the one in project.yml and ann's Developer ID), so as ann:
  `gmake app-macos BUILD_SIGNING= XCODEBUILD_FLAGS=-allowProvisioningUpdates`, then `open build/DerivedData/Build/Products/Debug-iphoneos/AnotherIM.app`,
  or Xcode → My Mac (Designed for iPad) → Run. Not done yet.

## 17. Committed and pushed (2026-10-10)

The user: "yes please make this change" (commit, push, and move anotherim-swift's backend to the fixed libtacky).
- libtacky `ab3ef635` (develop): the §16 ios.mk fix.
- anotherim-swift (master): `9bf60df` the §14 Makefile/README/.gitmodules/TACKY-MIGRATION.md changes and the two Swift 6 test fixes;
  `bd56044` `tacky` 9d05899f → ab3ef635 (v1.0.0-alpha11-8), `AnotherIM/Tacky/Generated/TackyWire.swift` regenerated
  (`cd tacky && python3 tools/api/api.py gen --swift <file>`). The app compiled unchanged; two test helpers needed the new
  OmemoRoomStatus (`members: [OmemoMemberKeys]`, `attention`, `offered`). Then on the Mac: `gmake backend -j`, `app-ios`, `app-macos`
  all exit 0, `gmake test` (iPhone 17) 339 tests, 0 failures, the app opens on its PIN screen in the simulator. README "What has run" rewritten.
- Pushed over ssh (`ssh://git@dev.another.im:3022/another-im/<repo>.git`): libtacky `c644b183..ab3ef635`, anotherim-swift
  `8502cb6..bd56044`, anotherim-js `0993eaf..bd8279f` (the build log and tools/sign-macos.sh).

## 18. Version 0.3.9-pre (2026-10-10)

The user: "bump version to 0.3.9-pre and push".
- anotherim-js: `ui/package.json`, `ui/package-lock.json` (2), `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`
  → 0.3.9-pre; README's "Version …, alpha" and "Alpha (…)" lines and `docs/macos.md`'s example `VER=` too. The README's test table and
  the Flatpak metainfo `<release>` list were left alone (no suites rerun, no release).
- `cargo metadata --locked` and `npm ls` are consistent. `make -C anotherim-js bundle-macos` (50 s) from the committed tree:
  `another.im_0.3.9-pre_aarch64.dmg`, 22,584,429 bytes, sha256 `7497d2b4c4199bea9a6e9ec1433d007a2987f233fa40283ba9fe34e6f1e9f0db`,
  `hdiutil verify` VALID, CFBundleShortVersionString 0.3.9-pre, ad-hoc signed. It replaces the §15 dmg of the same name.

## 19. The Swift app staged for running on the Mac as ann (2026-10-10)

The user: "how do we run swift version on mac?". The build user cannot (no signing identity, no GUI session, §16).
- Staged `/Users/Shared/another-im-swift/` (288 MB, world-writable): anotherim-swift `bd56044` without `.git` and `tacky/`, the generated
  `AnotherIM.xcodeproj`, and the built backend package `build/backend/AnotherTacky` (xcframework + Package.swift). Every path in the
  project is relative, so it opens from there; nothing else is needed (no rustup, make or Tcl for ann).
- As ann: open `AnotherIM.xcodeproj` in Xcode → Settings → Accounts signed in to the K78H7BT98L team → scheme AnotherIM, destination
  **My Mac (Designed for iPad)** → Run. Xcode makes the Apple Development certificate and the profile itself (automatic signing).
- Not run yet.
