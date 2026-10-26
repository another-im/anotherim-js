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
git clone https://dev.another.im/another-im/anotherim-js.git

make -C libtacky -j$(sysctl -n hw.ncpu) dist   # dist/libtacky.a
make -C anotherim-js bundle-macos
```

On macOS both Makefiles build everything on the Mac itself (`HOST=1` is the
default there): there is no macOS build image, and no container engine is
needed or started. `bundle-macos` depends on `build` (the UI), `libtacky.a` and
`libtackymedia_webrtc.dylib`, the webrtc media backend. Make builds the dylib in
`../libtacky/dist` when it is missing (the backend's `make webrtc-macos`,
tacky-media's, which fetches the prebuilt libwebrtc and Chromium's clang). Then it runs `cargo tauri build` with the dylib in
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

## Signing and notarising

`make bundle-macos` gives an ad-hoc signed bundle. It runs on the Mac that built
it, but Gatekeeper blocks a downloaded copy. A release is signed with a
Developer ID and notarised by Apple. 0.3.5 was the first, on 2026-10-06. That
is done after the build, on the finished `.app`, in the session of the user
whose login keychain holds the certificate and the notary credentials.
`Entitlements.plist` (microphone, camera) and the usage strings in
`Info.plist` are already in place for the hardened runtime.

### Once per Mac

1. **Certificate**: Xcode → Settings → Accounts → the team → Manage
   Certificates → **+** → **Developer ID Application**. Only the team's
   Account Holder can create it. Check it with
   `security find-identity -v -p codesigning`.
2. **Notary credentials**, one of:
   - an app-specific password (account.apple.com → Sign-In and Security →
     App-Specific Passwords) with the Team ID (developer.apple.com/account →
     Membership details);
   - an App Store Connect API key (appstoreconnect.apple.com → Users and
     Access → Integrations → App Store Connect API, Developer role): the Key
     ID, the Issuer ID and the `.p8`, which can be downloaded only once.

   Stored in the keychain, so no secret is typed again:

   ```sh
   xcrun notarytool store-credentials another-im --apple-id <apple id> --team-id <TEAMID>
   # or: --key AuthKey_<KeyID>.p8 --key-id <KeyID> --issuer <IssuerID>
   ```

### Each release

`tools/sign-macos.sh` does it all, as the user with the keychain:

```sh
tools/sign-macos.sh -o ~/sign path/to/another.im.app
```

It copies the app to the output directory (`-o`, default the current one)
and signs it there: the dylib, then the app with the hardened runtime and
`src-tauri/Entitlements.plist`. Then it notarises and staples the app, builds
`another-im-tauri-<version>-<arch>.dmg` around it, and signs, notarises and
staples that too. Finally it prints the dmg's sha256. The version comes from
the app's `Info.plist`. The identity is the keychain's only Developer ID
Application one (`-i` to name another) and the notary profile is
`another-im` (`-p`). It stops at the first failure. When Apple does not
accept a submission, it prints Apple's log. If this checkout is not readable
by that user, copy the script and `Entitlements.plist` beside the app (or
pass `-e`). `-n -i -` is a trial run that anyone can do: ad hoc signatures,
no notarising.

By hand, the steps are as follows. Run them from a directory holding a copy
of the built `another.im.app` and `src-tauri/Entitlements.plist`:

```sh
ID="Developer ID Application: <name> (<TEAMID>)"
VER=0.7.5-beta1

# 1. Sign: the inner code first, then the bundle (the executable gets the
#    hardened runtime and the entitlements). xattr -cr clears attributes
#    codesign refuses.
xattr -cr another.im.app
codesign --force --options runtime --timestamp --sign "$ID"     another.im.app/Contents/Resources/libtackymedia_webrtc.dylib
codesign --force --options runtime --timestamp --entitlements Entitlements.plist     --sign "$ID" another.im.app
codesign --verify --deep --strict --verbose=2 another.im.app

# 2. Notarise the app and staple the ticket to it
ditto -c -k --keepParent another.im.app another.im.zip
xcrun notarytool submit another.im.zip --keychain-profile another-im --wait   # status: Accepted
xcrun stapler staple another.im.app
spctl -a -vvv -t exec another.im.app        # accepted, source=Notarized Developer ID

# 3. The dmg around the stapled app: signed, notarised, stapled
rm -rf dmg-src && mkdir dmg-src
ditto another.im.app dmg-src/another.im.app
ln -s /Applications dmg-src/Applications
hdiutil create -volname another.im -srcfolder dmg-src -ov -format UDZO another-im-tauri-$VER-aarch64.dmg
codesign --force --timestamp --sign "$ID" another-im-tauri-$VER-aarch64.dmg
xcrun notarytool submit another-im-tauri-$VER-aarch64.dmg --keychain-profile another-im --wait
xcrun stapler staple another-im-tauri-$VER-aarch64.dmg
spctl -a -vvv -t open --context context:primary-signature another-im-tauri-$VER-aarch64.dmg
```

Each `notarytool submit` took a few minutes. If one comes back **Invalid**,
`xcrun notarytool log <id> --keychain-profile another-im` says why.

Notes:

- The dylib is signed on its own, before the bundle. Tauri and `codesign` on
  the bundle sign the executable, not files under `Resources`, and
  notarisation refuses unsigned code anywhere in the bundle.
- The app is notarised and stapled before it goes into the dmg, so the copy
  dragged to Applications carries its own ticket and opens offline too.
- `hdiutil create` warns that it is deprecated in favour of
  `diskutil image create` on macOS 27. It still works.
- The backend loads `libtackymedia_webrtc.dylib` lazily (for a call), not at
  launch. Under the hardened runtime that is allowed because both are signed by
  the same team. A call has not been tried with a signed build yet.

## The presence key: Developer ID versus an ad-hoc build

Since the split-vault design (2026-10-20) the messages on disk open with a
second key, the presence key (`src-tauri/src/presence_keyring.rs`): 32
random bytes sealed to a Secure Enclave key that needs Touch ID or the login
password for every use. The account credentials stay under the first key,
which needs nobody, so a call still reaches an app started hidden in the
menu bar; the chats open only after the person's Touch ID at start.

Making an enclave key in the data-protection keychain needs an
application identifier, which the Developer ID signature gives the app (team
K78H7BT98L, hardened runtime). `Entitlements.plist` needs nothing more for
it: no keychain-access-groups entry, since the app's own default group is
used. The ad-hoc bundle `make bundle-macos` makes has no application
identifier, and the keychain refuses it with errSecMissingEntitlement
(-34018). The app then falls back, by itself and in this order, to a
data-protection keychain item with the same "user presence" access control,
and to the plain keychain entry handed out after the system's
LocalAuthentication prompt. Both are reported as not hardware-protected:
Preferences, Lock and encryption, names where the key is kept and says so.

Since 2026-10-25 the store is encrypted by default: the first start (or
the first start after the update, for a plain install) makes both keys
itself, the first key as the store's only slot and the presence key after
Touch ID, with no passphrase and no recovery key. Preferences, Lock and
encryption then reads "Encrypted. The key is held by this Mac's Secure
Enclave and released with Touch ID or your password." for the enclave, and
names the keychain for the fallbacks.

Not tried yet: no signed build has run this code. The first notarised
build after 0.6.4 must be checked by hand on a Mac with Touch ID:
Preferences should name the Secure Enclave, a restart should ask for Touch
ID once before the chats show, and cancelling it should leave the app on
"Your messages are locked" with calls still ringing.
