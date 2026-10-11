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

## 20. Mac Catalyst (experimental), lint, chat list, OMEMO runs (2026-10-10)

The user's screenshot (in ann's temp dir) could not be read by the build user. ann's staged copy showed Xcode had turned on Mac Catalyst
(SUPPORTS_MACCATALYST, App Sandbox, device family 1,2 in `/Users/Shared/another-im-swift/AnotherIM.xcodeproj`).
- **Catalyst** on branches `experimental/catalyst` (libtacky `d68972dc`, anotherim-swift `588a272`, not pushed):
  `rustup target add aarch64-apple-ios-macabi`; libtacky's `platforms/ios.mk`, `Makefile` and `tcl.mk` know a pseudo-SDK `maccatalyst`
  (xcrun `macosx` SDK, `-target arm64-apple-ios18.1-macabi`, Rust `aarch64-apple-ios-macabi`; LibreSSL via cmake `Darwin` + the target in
  `CMAKE_C_FLAGS`). The first build failed with `While building for Mac Catalyst, no library for this platform was found in AnotherTacky.xcframework`.
  ```sh
  cd anotherim-swift && git switch experimental/catalyst && git submodule update tacky
  gmake backend -j$(sysctl -n hw.ncpu)   # 3 slices incl. ios-arm64-maccatalyst, 1:45
  gmake app-catalyst                     # ** BUILD SUCCEEDED **, Debug-maccatalyst/AnotherIM.app, platform MACCATALYST, minos 18.1
  ```
  Unsigned, not run (no GUI session for the build user).
- **master** (anotherim-swift, not pushed): `0e98439` SwiftLint 433 warnings → 61 (0 errors); `2c4f4fb` chat list shows conversations only
  (web's isListed); `631c8cd` OMEMO unreadable run rows. `gmake test` (iPhone 17): 344 tests, 0 failures.
- Lesson: `swiftlint --fix` with every rule joined an `else if` ladder into a 334-char line (statement_position); use `--only-rule`.
- `8a81469` (master): the store opens on Answer, not on ring; the device key (same bytes) sealed under a Secure Enclave P-256 key,
  moved from the plain Keychain item on first read; PIN strength and the miss waits of anotherim-js. `gmake test` now signs the
  test host ad hoc (`TEST_SIGNING`): unsigned, the Keychain answers -34018. 349 tests, 0 failures. Enclave path not run on a phone.
- Found, not fixed: both clients still speak fpush's push format (`fpushEncryptionPublicKey`, `fpushEncrypted`, XML summary,
  label `anotherim-fpush-encrypted-v1`); apushd sends `apushEncrypted`, and libtacky's push module expects `apushEncryptionPublicKey`,
  label `apush-v2` and a JSON summary (since 2026-10-07). apushd itself needs no change.
- Push moved to mod_apush/apushd (the server runs apush; apushd and anotherim-server cloned read-only, unchanged):
  anotherim-swift `f74f670` (registration `apushEncryptionPublicKey` + `apushCalls: only` on PushKit, `apushEncrypted`,
  label `apush-v2`, JSON summary; 355 tests) and anotherim-js `e735a28` (`apushCalls: also`, service worker and shell Rust;
  tsc clean, Rust push tests pass, UI suite: same 48 environment failures before and after). Test vectors sealed with node:crypto
  following mod_apush.erl seal/2. Not run against the live server. Nothing pushed.
- Pushed 2026-10-10: anotherim-swift master bd56044..f74f670, anotherim-js develop cad9d9b..e735a28. The experimental/catalyst branches (swift, libtacky) stay local.
- anotherim-js develop `e735a28` built for the Mac (`make -C libtacky dist` + `make -C anotherim-js bundle-macos`, 44 s), 0.3.9-pre,
  ad hoc signed, dylib in Resources; staged for ann in `/Users/Shared/another-im-js/0.3.9-pre-e735a28/` (app + dmg). Not launched here.

## 21. Catalyst rebuilt on current master (2026-10-10)

The user: "build catalyst".
- anotherim-swift `experimental/catalyst` was one behind master (no `f74f670`, the apush change): `git switch experimental/catalyst &&
  git rebase master && git submodule update tacky` → `00db5d9` on `f74f670`, `tacky` at libtacky `d68972dc` (contains `ab3ef635`). Local, not pushed.
  The rebase needed no conflict resolution.
- `gmake backend -j` (2 s, nothing to do; xcframework already has ios-arm64, ios-arm64-simulator, ios-arm64-maccatalyst), then
  `gmake app-catalyst` (35 s) → `** BUILD SUCCEEDED **`.
- Product: **`build/DerivedData/Build/Products/Debug-maccatalyst/AnotherIM.app`** (85 MB, platform MACCATALYST, minos 18.1, arm64,
  im.narayana.anotherim.ios 1.0.2 (85), notification service appex inside, linker-signed ad hoc). Its debug dylib has the apush strings, not fpush.
- `build/DD-catalyst/` is a stale tree from an earlier try (14:29, still fpush). Ignore it; it can be deleted.
- Not launched (the build user has no GUI session). To run as ann: Xcode → scheme AnotherIM → destination **My Mac (Mac Catalyst)** → Run,
  or `gmake app-catalyst BUILD_SIGNING= XCODEBUILD_FLAGS=-allowProvisioningUpdates` signed for team K78H7BT98L, then `open` the app.
- Staged for ann (who cannot read /Users/claude) in **`/Users/Shared/another-im-swift-catalyst/`** (515 MB, world-writable): `git archive` of
  `00db5d9` without `tacky/`, the generated `AnotherIM.xcodeproj`, `build/backend/AnotherTacky` (3 slices; the project's path to it is relative),
  and the unsigned build in `prebuilt/AnotherIM.app`. The older `/Users/Shared/another-im-swift/` (§19, ann's Xcode edits in it) left untouched.
- Fix: ann's Xcode said `AnotherIM/AnotherIM.entitlements could not be opened`. `git archive` leaves out ignored files, and xcodegen writes
  four ignored ones (`.gitignore` `*.entitlements`, Info.plist): `AnotherIM/AnotherIM.entitlements`,
  `AnotherIMNotificationService/AnotherIMNotificationService.entitlements`, `AnotherIMNotificationService/Info.plist`, `Info.plist`. Copied in.
  Checked by building the staged copy unsigned as the build user (`xcodebuild ... -destination 'platform=macOS,variant=Mac Catalyst'
  CODE_SIGNING_ALLOWED=NO`, DerivedData outside the copy) → BUILD SUCCEEDED. Lesson: stage with the generated files, not only `git archive`.

## 22. Header padlock, no OMEMO version label, traffic lights centred (2026-10-10, uncommitted)

The user: "We don't need OMEMO version in text in the interface ... Move the encryption lock icon to the top, before the call
button. And header and window buttons. They're asymmetrical."
- anotherim-js UI: the padlock left the composer (`composer.ts`: `ComposerLock`, `.lock`, the version label gone) and is a `.tool`
  in the chat header before Call (`chat-view.ts` `#lockButton`; tap = Encryption information, right-click/long press = its menu).
  The version is said only in the Encryption information window ("Version: …") and on a message (the small 2, View XML).
  `npm run i18n:extract` (en.json: the two "Encrypted with {version}…" keys dropped). `tsc` clean; vitest: the same environment
  failures as before the change (localStorage etc.), nothing new.
- anotherim-js shell: the traffic lights sat at the system's place on macOS 27 (centre ~15 pt down, the headers' middle is 26):
  Tauri's `trafficLightPosition` is applied by tao/wry from `drawRect:`, which never ran. Now `window_frame.rs`
  `place_traffic_lights` (objc2-app-kit, new macOS-only deps `objc2-app-kit`/`objc2-foundation` 0.3, already in the lock) sets the
  title bar container to 52 pt and centres the buttons (`frame_logic::traffic_light_origin`), after the window is made and on
  Resized/Focused/ScaleFactorChanged/ThemeChanged; skipped in full screen. `cargo test --lib frame_logic`: 7 passed.
- `make -C anotherim-js bundle-macos` (57 s) → staged in `/Users/Shared/another-im-js/0.3.9-pre-header-lock/` (app + dmg, ad hoc).
  Not launched here (no GUI session): the traffic-light placement is unverified on screen.
- Second try (the user: buttons crowded the avatar, and "while resizing/moving it goes up and down right and left"): the
  re-placement after each resize/focus is gone. Instead `window_frame.rs` `unified_title_bar` gives the window an empty
  `NSToolbar` with `NSWindowToolbarStyle::Unified` and no title-bar separator (new dep `objc2` 0.6; `NSToolbar`/`NSString`
  features), so macOS itself lays the buttons out centred in a ~52 pt bar. It measures the zoom button's right edge and reports
  `traffic_lights_inset` (edge + 14, `frame_logic::traffic_lights_inset`) in `window_frame` status; the page sets
  `--traffic-lights` from it (78px fallback). Rebuilt (`make -C anotherim-js bundle-macos`) and restaged in the same folder.
  Unverified on screen: clicks on the header's buttons under the toolbar band need checking.

## 22. Swift desktop layout on the Mac (2026-10-10)

The user, with a screenshot of anotherim-js on the Mac: "I'll show you how the anotherim-swift should look on the Mac ... anotherim-js works on
both desktop and Android. Same should be for Swift version"; chose "Full desktop layout" and "Centre via AppKit" for the window buttons.
- anotherim-swift `experimental/catalyst` (on `00db5d9`), uncommitted:
  - `App/MacWindowChrome.swift` (new): Catalyst only. `UITitlebar` hidden (titleVisibility .hidden, toolbar nil); the traffic lights moved through
    the ObjC runtime (`NSApplication.sharedApplication.windows`, `standardWindowButton:`, KVC `frame`): title bar container 52pt (the header's
    height), buttons centred in it, close at x=16; redone on window resize/key/full-screen notifications. Publishes `leadingInset` (end of zoom + 14).
  - `SharedTopBar`: a bar whose global frame starts under the buttons (window top left) pads its leading side by the inset; others unchanged.
    A bar with no title lets leading/trailing keep to their content.
  - `Screens/MainTabs/MainScreen.swift` (new): owns the list models; regular width ≥ 720pt (anotherim-js's breakpoint) → `DesktopScreen`,
    else the phone tabs (MainTabScreen now takes the shared models).
  - `Screens/Desktop/` (new): `DesktopScreen` (list 320pt | chat pane, a RouterView each), `ChatPane` (`AnyRouter.showChat(in:)`: the 7 places
    that opened a ChatScreen now fill the pane on a desk, push on the phone; open row highlighted), `DesktopListHeader` (avatar + connection dot,
    nick over connection state; search ⌘F, burger: Saved messages, Contacts, Calls, Settings; pencil).
  - Contacts/Calls get an optional back button, Settings a `.pane` presentation; the pane-root chat has no back button.
- `gmake app-catalyst`, `gmake app-ios` BUILD SUCCEEDED; `gmake test` (iPhone 17) 355 tests, 0 failures. Staged copy updated (rsync, prebuilt app
  replaced) and builds unsigned. **Not seen on screen yet**: the AppKit button move and whether the 52pt title bar container lets clicks through
  to the header under it are untested (no GUI for the build user).
- Third build (the user: dragging the divider left "instantly goes over-minimized", and "impossible to restore it from 1st
  try"): `pane-divider.ts` minimum is now `minListWidth` = 220 + (measured traffic-light room − 78), so the header fits beside
  macOS 27's larger buttons; and a drag past a limit re-anchors at the pointer, so turning back moves the line at once.
- The UI suite's "environment failures" were Node 26's own `localStorage` global shadowing the test DOM's:
  `NODE_OPTIONS=--no-experimental-webstorage npx vitest run` → 139 files, 1760 tests, all pass.
- Rebuilt and restaged in `/Users/Shared/another-im-js/0.3.9-pre-header-lock/`.
- Fourth build (the user: "there should be two icons, search and write.. saved messages, join room, etc goes to write message
  (this will be popup menu like now burger) - and preferneces and notifications go from burger to account menu - and icons
  should be smaller (like in chat)"): the list header's burger is gone; the pencil opens a menu (New chat…, then the new
  `compose` menu: Saved messages, Join room…, Find people…, Invite a contact…); the account menu ends with the new `settings`
  menu (Notifications…, Preferences…, Install app where offered) under Add an account…; the glass and pencil are 18px as in the
  chat header. `menus.ts` `app` menu split into `compose` + `settings`. i18n:extract; tsc clean; vitest (no webstorage)
  139 files, 1761 tests pass. Rebuilt and restaged in the same folder.

## 23. Swift desktop polish: top gap, header menus, image bubbles (2026-10-10, uncommitted)

The user, with a screenshot of the Catalyst app: fix "chat bubbles, header placement (too much space from top), the account name and
action buttons ... two icons, search and write .. saved messages, join room, etc goes to write message ... preferences and notifications
go from burger to account menu - and icons should be smaller (like in chat)".
- Top gap: the traffic lights were already centred in the 52pt row, but every header sat ~28pt lower: Catalyst keeps the hidden title bar's
  height as the window's top safe area. `MacWindowChrome.dropTitlebarInset()` sets the root controller's `additionalSafeAreaInsets.top` to
  minus the window's, on each placement pass.
- Desktop list header: burger removed. The avatar/name is now a `Menu` (Account details…, Contacts, Calls | Notifications… (system
  notification settings via `openNotificationSettingsURLString`), Preferences… (Settings pane)). Tools are search + pencil, 17pt glyph in a
  32pt box (was 20pt/44pt). Pencil menu gains Saved messages on the desk. Name font 18 → 16 semibold.
- Image bubble: media box had a loose frame/aspectRatio chain, so a wide screenshot sat in a tall empty bubble. Now an explicit size
  (`mediaSize`: ≤260 wide, ≤320 tall, keeping the ratio). Bubble max width `min(70% of screen, 560)`, not 70% of the Mac's display.
- `gmake app-catalyst`, `gmake app-ios` BUILD SUCCEEDED; `gmake test TEST_DESTINATION='platform=iOS Simulator,name=iPhone 18 Pro'`
  355 tests, 0 failures (the Makefile's default iPhone 17 simulator is gone from this Mac).
- Restaged: the six changed .swift files and `prebuilt/AnotherIM.app` in `/Users/Shared/another-im-swift-catalyst/`. Its
  `Localizable.xcstrings` (ann's Xcode string extraction) was left as is. Not seen on screen by the build user.
- Committed and pushed (the user: "push to experimental"): anotherim-swift `8aeed0e` on `experimental/catalyst` (the §22 desktop layout
  and this polish, one commit), and libtacky `experimental/catalyst` `d68972dc`, which the swift branch's `tacky` submodule points at.
  Both are new branches on dev.another.im; master/develop untouched.

## 24. Tauri Mac: Dock icon and the "use_default" app chooser (2026-10-10, uncommitted)

The user: the Dock icon of the JS build sat shrunk on a grey tile next to the Catalyst app's ("it's shame"), and clicking the Dock
icon after a message showed "strange window ... with system apps".
- Chooser: notify-rust, told no app, asks AppleScript for `id of application "use_default"`, so macOS asked "Where is use_default?".
  `src-tauri/src/notify.rs` `listen()` now calls `notify_rust::set_application(<bundle identifier>)` once at startup (macOS only).
- Icon: macOS 26+ tiles any app without an asset-catalog icon; `icons/icon.png` is round. New Icon Composer icon
  `src-tauri/icons/AppIcon.icon` (slate fill + white figure layer cut from anotherim-swift's `aim_logo_2.png` by
  `tools/macos-icon-glyph.py`, pure Python: brightness → alpha). `make icon-macos` (Xcode's `actool`, needs full Xcode 26+, absolute
  paths because actool's daemon resolves relative ones against its own cwd) compiles it into committed `src-tauri/icons/macos/Assets.car`
  + `AppIcon.icns` (light/dark/tinted). `tauri.macos.conf.json`: icon `icons/macos/AppIcon.icns`, `files` copies `Resources/Assets.car`;
  `Info.plist`: `CFBundleIconName = AppIcon`.
- `make -C anotherim-js bundle-macos`: Finished 2 bundles. Bundle has `AppIcon.icns`, `Assets.car`, both plist keys; the icns renders
  as a full-size masked squircle. `codesign -v` still fails ("code has no resources but signature indicates they must be present"):
  the app is linker-signed only, as in all local builds (see §11 for real signing). Not caused by the icon.
- Restaged in `/Users/Shared/another-im-js/0.3.9-pre-header-lock/` (app + dmg, 16:17). Not yet seen in the Dock or with a real
  notification by the build user.

## 24. Swift: web fonts and metrics, Enter sends, Dock badge, desktop/mobile split (2026-10-10, uncommitted)

The user: "achieve look similar to anotherim-js - fonts, margins, header (but keep 'review encryption keys'), monospace fonts in roster are
UGLY we need system beautiful apple fonts", with a screenshot of both apps (`/tmp/lol.png`), then "Enter does not send message in desktop",
"anotherim-js shows unread badges. we want too!" (`/tmp/badge.png`, the Dock), "Please physically separate desktop's UI code and mobile UI
code" and "even on iPad (in horizontal mode) to use this desktop layout (but in vertical mode - mobile, phone layout)".
anotherim-swift `experimental/catalyst` on `8aeed0e`:
- **Catalyst scale**: TARGETED_DEVICE_FAMILY "1,2" makes the Catalyst build "Scaled to match iPad", drawn at 77%. The screenshot's avatars
  confirm it (44 pt drawn as ~34). So a web px is px/0.77 pt (`SharedStyle.Platform.web`). `MacWindowChrome` mixed units: it gave the AppKit
  title bar container 52 real pt while the SwiftUI header was 52 × 0.77 ≈ 40. It now converts both ways (`Platform.scale`), and the
  header (`TopBar.height`) is the web's 52px.
- **Fonts**: `SharedStyle.Fonts` uses SF Pro (`.default`) on the Mac at the web sizes (16/14/12/11 px), SF Rounded at the old sizes on iOS.
  The two literal `.rounded` fonts (profile header, PIN pad) follow it.
- **Enter**: `ChatScreenInputBox` `.onKeyPress(.return)` sends, Shift-Return breaks the line (the web's composer `#onKeydown`).
  Hardware keyboards only. Composition (IME) not checked.
- **Dock badge**: `ChatsListViewModel.updateDockBadge` (Catalyst only) calls `UNUserNotificationCenter.setBadgeCount` with the web's rule
  (state/unread.ts: rows' unread, muted chats left out). Needs the notification permission with `.badge`, which the app already asks for.
- **Layouts**: `AppLayout` (`Screens/Main/AppLayout.swift`) picks at run time: iPhone mobile; iPad desktop when landscape and ≥ 720 pt;
  Mac desktop when ≥ 720 pt. It goes down the environment (`\.appLayout`). Desktop-only views in `AnotherIM/Desktop/` (DesktopScreen,
  DesktopChatsListHeader, DesktopChatHeader with padlock/call/⋯ and the keys line kept under it, DesktopHeaderTool, DesktopChatListRowStyle
  with the web's 6/12/2 px row and no hairlines), phone-only in `AnotherIM/Mobile/` (MobileTabsScreen, MobileChatsListHeader,
  MobileChatHeader, MobileChatListRowStyle). Shared screens hand over through `ChatHeader`, `ChatsListTopBar`, `ChatListRowStyle`.
  `isChatPaneRoot` is gone. `project.yml` adds `UISupportedInterfaceOrientations~ipad` (all four). README "Layouts" section.
  `AppLayoutTests` (4).
- `gmake app-catalyst`, `gmake app-ios` BUILD SUCCEEDED; `gmake test TEST_DESTINATION='platform=iOS Simulator,name=iPhone 18 Pro'`
  359 tests, 0 failures. SwiftLint clean on the new files (ChatScreen.swift's file_length warning was there before; the file is shorter now).
- Restaged `/Users/Shared/another-im-swift-catalyst/`: `AnotherIM/` (ann's `Localizable.xcstrings` kept), tests, the regenerated
  `AnotherIM.xcodeproj` (ann's `xcuserdata` kept: not deletable by the build user, and harmless), `project.yml`, `Info.plist`, README,
  `prebuilt/AnotherIM.app`. The staged copy builds unsigned (`-clonedSourcePackagesDirPath` pointed at this checkout's SourcePackages;
  without it, package resolution fails offline). Not seen on screen by the build user. iPad not run (no iPad simulator run done).
- Follow-up (the user: "yes, they should" — the badge on iPhone/iPad too): `updateDockBadge` → `updateAppBadge`, no longer Catalyst-only,
  so `setBadgeCount` sets the Home Screen icon on iOS as well. Only while the app runs: a push that arrives while it is closed does not change it.
  `gmake app-catalyst` and `app-ios` BUILD SUCCEEDED; restaged (ChatsListViewModel, README, prebuilt app); the staged copy builds unsigned.

## 25. Chat state sync: pinned messages (Swift), pinned chats (libtacky), pin order (2026-10-10, uncommitted)

The user: "we need to implement chat state sync, such as drafts, mute state, pinned etc - just like in anotherim-js, using libtacky."
What libtacky syncs and what the Swift app already used: drafts (`DraftSync.swift`, `chats draft`), mute (`chatMute`/`chatUnmute`,
`notifySettings` event), tags (`tags *`), read markers (`message markOwnRead`/`markDisplayed`) were already wired. Missing were:
- **Pinned messages (Swift)**: `chatPinMessage`/`chatUnpinMessage`/`chatPinnedMessages`, the `chats <PinnedMessages>` event, Pin/Unpin in
  the message menu, a pin mark by the time, `ChatPinnedBar` under the header (the web's state/pins.ts, pinned-bar.ts). `PinnedMessagesTests`.
- **Pinned chats (libtacky, develop working tree)**: they were device-local. New `tacky/xmpp/modules/chatpinsync.tcl`, a sealed private
  PEP node `urn:tacky:chatpins:0` shaped like tagsync; `chatlist.tcl` stamps the order (`chatlist_pinned_ts`, µs) and publishes on a real
  change, a newer remote list replaces it whole. Closed chats stay local. `tests/client/test_chatpins.tcl` 23/23; full client run 4687
  passed, 3 failed (test_bgerror, test_https, test_jlog, failing before too), 33 skipped. Tests ran with the four extensions built as
  dylibs into a scratch dir: `TACKY_EXT_DIR=<scratch>/ext _build/local/bin/tclsh9.0 tests/run.tcl -j 8 client`. Container gate not run.
- **Pin order (Swift)**: `ChatsListViewModel.sorted` put the highest place on top; the web's `byPin` puts place 1 on top. Flipped, so a
  synced order reads the same on both; `sorted` moved to the internal extension. `ChatListOrderTests` (2).
Backend for the Mac app: libtacky develop has no Catalyst slice (that is libtacky `experimental/catalyst`, `d68972dc`), so a scratch
worktree of that branch with the pin-sync diff applied:
```sh
cd libtacky && git diff > <scratch>/chatpins.patch
git worktree add --detach <scratch>/libtacky-catalyst-pins experimental/catalyst
cd <scratch>/libtacky-catalyst-pins && git apply --3way <scratch>/chatpins.patch
cp ~/another-im/libtacky/tacky/xmpp/modules/chatpinsync.tcl tacky/xmpp/modules/
export PATH=/opt/homebrew/opt/make/libexec/gnubin:/opt/homebrew/opt/rustup/bin:$HOME/.cargo/bin:$PATH   # without rustup: "ios.mk: no cargo"
gmake -C anotherim-swift backend TACKY=<scratch>/libtacky-catalyst-pins IOS_SDKS='iphoneos iphonesimulator maccatalyst' -j   # 33 s
python3 tools/api/api.py gen --swift ~/another-im/anotherim-swift/AnotherIM/Tacky/Generated/TackyWire.swift   # 3 doc comments
```
All three slices hold `lib/xmpp/modules/chatpinsync.tcl` (the Tcl is zipped in the archive: `strings -a lib.a | grep chatpinsync.tcl`).
`gmake app-catalyst`, `app-ios` BUILD SUCCEEDED; `gmake test` 365 tests, 0 failures; SwiftLint clean on the touched files.
Restaged `/Users/Shared/another-im-swift-catalyst/` (sources, tests, xcodeproj, `build/backend/AnotherTacky` xcframework + Package.swift,
`prebuilt/AnotherIM.app`); it builds unsigned. Not seen on screen, and the sync not tried between two real devices.

## 26. Mac hang fixed, warnings to zero, committed and pushed (2026-10-10)

The user: "there is too many warnings", "the app hangs Observation tracking feedback loop detected! ... <UIFieldEditor ... 242.5 21.5; text = ''>",
then "it still hangs, with 100% cpu usage, now without errors", with `sample AnotherIM 5 -file /Users/Shared/anotherim-hang.txt` run as ann.
- The build user cannot sample ann's process (no sudo) or open a window; the iPad simulator (`xcrun simctl boot/install/launch`, own
  DerivedData under the scratchpad) stays idle on the first screen, so the hang needed ann's sample.
- Hang 1, the field editor: the sidebar's hidden pull-down SharedSearchBar (320 pt column less paddings and glass = 242.5). Fixed in
  `3073364`: SharedRevealScrollView is a plain list under a fixed field on the desktop; the chat list uses the header's search.
- Hang 2, the sample: `_UIHostingView.layoutSubviews` spinning on SharedTopBarView.body with its `frameInWindow` setter (onGeometryChange)
  each round: the bar's window-button room is padding on itself, and the content-sized desktop list bar, wider than 320 pt, was centred,
  so room and position chased each other. Fixed in `472d2f1` (`.frame(maxWidth: .infinity)`, frame in whole points).
- Warnings, 85 -> 0 (clean build into a fresh DerivedData, test target, `swiftlint lint`): `903528d`; generator fixes in libtacky.
- Pushed: libtacky develop `fd091f00` (pin sync), `006504d0` (generator); libtacky experimental/catalyst `e993f8c8`, `fc0bf407` (develop
  merged in, not rebased: d68972dc was already on the remote); anotherim-swift experimental/catalyst `0a219ad`, `3073364`, `472d2f1`,
  `903528d` (tacky at fc0bf407). Restaged `/Users/Shared/another-im-swift-catalyst` with the regenerated xcodeproj; it builds unsigned.

## 25. Copy a picture from the media viewer; shell warnings fixed (2026-10-10, uncommitted)

The user: "its impossible in mac copy image in a viewer", then "in clipboard maybe not only png?", then "fix the warnings".
- The viewer had no Copy: it left the webview's own "Copy Image" (fine on WebKitGTK), which on WKWebView does not reach the clipboard.
  Now: a Copy button in the viewer's header (pictures only), ⌘C / Ctrl+C (unless text is selected), and a menu of its own on
  the picture (Copy image, Save).
- New shell command `clipboard_put_image` (`src-tauri/src/clipboard.rs`; raw body + `x-mime`). macOS: `NSBitmapImageRep` decodes
  the bytes and the general pasteboard gets, best first, the original (public.jpeg / com.compuserve.gif / org.webmproject.webp /
  public.heic / com.microsoft.bmp), PNG and TIFF. objc2-app-kit features + NSPasteboard, NSImageRep, NSBitmapImageRep;
  objc2-foundation + NSData, NSDictionary. Elsewhere it refuses, and the page puts a canvas-drawn PNG on the async clipboard
  (`ui/src/state/clipboard.ts` `copyImage`, `Store.copyImage`).
- Warnings: all 18 on macOS were the push receive path (Linux D-Bus connector, Android), unused on macOS/Windows. The D-Bus
  receivers, `notify::show_for` / `push_rings` / `escape`, `background::autostart_entry` and their imports are now
  `cfg`-gated to Linux (+ test); push_crypto.rs and push_notice.rs say `allow(dead_code)` once off Linux (was Android only).
  `cargo check --features desktop --all-targets`: 0 warnings on macOS. Linux and Android builds not rerun from this Mac.
- `cargo test --features desktop`: 105 pass. UI: tsc clean; vitest (no webstorage) 140 files, 1765 tests pass (new
  `test/copy-image.test.ts`, 2 Copy tests in media-viewer.test.ts).
- `make bundle-macos`, restaged in `/Users/Shared/another-im-js/0.3.9-pre-header-lock/` (17:58). Not tried on screen yet.

## 27. Swift: presence line, Signal look, Enter/paste composer, resizable list, sign-in + SF Pro, push and Mac calls (2026-10-10)

The user: "Replace the 'Inactive' in status bar with statuses with same logic as anotherim-js. Resizable roster. Enter should send a
message. For UI margins etc ... we are looking at Signal" (appgefahren.de signal-1.jpg), "Enter for send still does not work. Ctrl+V for
image paste still does not work", "please create elegant way to log in ... iPad build looks like horror because of fonts", "Please
implement push notifications working with apushd and mod_apush ... for iOS (and macOS too)", then "The Mac can't get calls -> Let's fix
that", "Wake-ups and re-registration -> Let's fix that too".
- Work split over parallel agents, each with its own DerivedData (`xcodebuild -derivedDataPath <scratchpad>/<name>-dd
  -clonedSourcePackagesDirPath $PWD/build/DerivedData/SourcePackages CODE_SIGNING_ALLOWED=NO`), so builds never shared a folder.
  Forked agents (which carry the whole conversation, the reference image in it) dropped with ECONNRESET again and again; fresh agents with
  short briefs and screenshots shrunk with `sips -Z 800` before reading did not.
- Unsigned test runs fail DeviceKeyTests and PushEnvelopeTests (Keychain -34018); `gmake test` signs and passes them.
- Sign-in screenshots: a simulator app with signing off stops at PIN setup (AppDeviceKey.KeyError), so the agent ad-hoc signed a copy and
  drove the PIN pad with a throwaway UI-test project; simctl cannot tap.
- Catalyst push: Xcode's DVTPortalCachedPortalCapabilities.json lists only `com.apple.developer.aps-environment` for MAC_OS; the Catalyst
  entitlements files (project.yml `CODE_SIGN_ENTITLEMENTS[sdk=macosx*]`) carry it beside `aps-environment`. Not yet signed by ann.

## 26. Release 0.4.0, macOS Apple silicon (2026-10-10)

The user: "Let's sign and release 0.4.0 anotherim-js for macos apple silicon"; chose the full path (bump, tag, release); token `/tmp/token` (user ann).
- Pulled first: libtacky `d39d744a` (v1.0.0-alpha11-21), anotherim-js `8c0496f`; the submodule pin is the same `d39d744a`.
- Checks on macOS: tsc + i18n check OK; vitest (no webstorage) 140 files, 1,783 passed; `cargo test --features desktop` 103 + 6 passed.
- anotherim-js `e50d683` (pushed to develop): version files → 0.4.0 (ui/package.json + lock, tauri.conf.json, Cargo.toml + lock,
  README, docs/macos.md VER), metainfo 0.4.0 entry (`xmllint` OK; no appstreamcli on the Mac), README UI/check rows.
- Tag `v0.4.0` (annotated, **not** SSH-signed: v0.3.8's signer key SHA256:W5M34S… is not on this Mac) → e50d683, pushed.
- `make -C libtacky dist && make -C anotherim-js bundle-macos`: `another.im_0.4.0_aarch64.dmg` 23,863,803 bytes, CFBundleShortVersionString
  0.4.0, CFBundleIconName AppIcon. Smoke: `--transient 1` still up after 12 s (only the usual ClientCallsAuxiliary line).
- Staged for signing in `/Users/Shared/another-im-sign/0.4.0/`: another.im.app, sign-macos.sh, Entitlements.plist.
- Forge release id 35 created as a **draft** (prerelease), body = the metainfo notes + a Downloads line.
- The user (ann) ran `./sign-macos.sh -o signed another.im.app` in `/Users/Shared/another-im-sign/0.4.0` (output dir made 1777).
  Checked from the build user: dmg and app stapled, `spctl` accepted, source Notarized Developer ID, Narayana OU (K78H7BT98L);
  `codesign --verify --deep --strict` OK; the dylib signed by the same team.
- `another-im-tauri-0.4.0-aarch64.dmg`, 26,358,264 bytes, sha256 `866e7dc5b44653344f2e8f08141a0b9ea4baf4cc6c1e5dbf0c0c645a238d7d16`.
- Release 35: uploaded the dmg (asset 70) and `SHA256SUMS` with its one line (asset 71), then published (draft false, prerelease
  true), 2026-10-10T16:58:35Z. Downloaded both again from the public URLs: `shasum -c` OK, and with a quarantine flag `spctl` accepts it.
- Other platforms (AppImage, Flatpak, Windows, APK) not built here: they go into release 35, their lines appended to its `SHA256SUMS`.

## 28. 0.4.0 rebuilt for macOS from the moved tag (2026-10-10)

The user: "please rebuild the 0.4.0 and re-publish 0.4.0 with changes like no -^2 etc", then "re-release 0.4.0 with new changes pulled from upstream".
- Upstream (other machine) had moved `v0.4.0` to anotherim-js `a399b7a` (merge of `972ecb9` "Back to 0.4.0 for every platform"):
  libtacky pin `bcb14f1c` (v1.0.0-beta1), locks only + "Review encryption keys" bar (no OMEMO 2 "^2", no shields).
- `git merge --ff-only origin/develop` in libtacky (→ bcb14f1c) and anotherim-js (→ a399b7a); `git fetch --tags --force` to get the moved tag.
- `make -C libtacky dist`, `make -C anotherim-js bundle-macos`: About reads Commit v0.4.0, libtacky v1.0.0-beta1; 12 s launch test OK.
- `/Users/Shared/another-im-sign/0.4.0`: first build's app and signed/ moved to `first-build/`; new app staged, empty `signed/` (1777).
- Next: ann runs `./sign-macos.sh -o signed another.im.app` there; then the dmg and SHA256SUMS on release 35 are replaced.
- ann signed it (`./sign-macos.sh -o signed another.im.app`); checked: dmg and app stapled, `spctl` accepted (Notarized Developer ID,
  K78H7BT98L), `codesign --verify --deep --strict` OK, the dmg's binary identical to the staged build.
- Release 35 (v0.4.0): old assets 70 (dmg 866e7dc5…) and 71 deleted; new `another-im-tauri-0.4.0-aarch64.dmg` (sha256 b7971b0d…b6ef)
  and `SHA256SUMS` uploaded; notes replaced with the v0.4.0 tag message (= CHANGELOG 0.4.0) plus the downloads line; still a prerelease.
- Downloaded again from the public links: checksum OK, quarantined dmg accepted by Gatekeeper.

## 29. 0.4.0 rebuilt again for the moved tag (2026-10-11)

The user: "we need to fetch with --tags --force and rebuild 0.4.0 with some fixes (but they are related to different platforms so we just catch up)".
- `git fetch --tags --force` in both: `v0.4.0` now → anotherim-js `fb5b337` (libtacky pin `92c8d7c4`, v1.0.0-beta1 plus the
  Windows boot fix in jlog.tcl / client.tcl); both develop branches fast-forwarded.
- `make -C libtacky dist`, `make -C anotherim-js bundle-macos`: About reads v0.4.0 / v1.0.0-beta1-1-g92c8d7c4; 12 s launch test OK.
- Staging: the previous signed build moved to `/Users/Shared/another-im-sign/0.4.0/second-build/`, new app staged, empty `signed/`.
- ann signed it; checked: dmg + app stapled, `spctl` accepted (K78H7BT98L), `codesign --verify --deep --strict` OK. The dmg's binary
  equals the signed app's; against the unsigned build, after `codesign --remove-signature` on both copies, only 2 bytes differ: the
  `__LINKEDIT` vmsize left by the signatures' different sizes (same file size, same text and data).
- Release 35 by then also held the other machine's AppImage, Flatpak, exe, apk + idsig and a 6-line SHA256SUMS. Replaced only the dmg
  (asset 72 → 82, sha256 5e1591a0…ebd6a) and SHA256SUMS (81 → 83), changing just the dmg line in the downloaded file. Notes untouched
  (already list all platforms). Re-downloaded: checksum OK, quarantined dmg accepted.
