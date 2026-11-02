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
cargo install --locked tauri-cli --version 2.12.4  # the images' pin (docker/web.Dockerfile)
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
VER=0.8.0-beta1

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

## A stable signature without a Developer ID

The app's two keys live in the login keychain (the `keyring` crate's
generic passwords, service `im.another.desktop`): the device key
`message-store-device-key.store.TAG`, and beside it
`message-store-presence-key.store.TAG`, which on an ad-hoc build holds the
presence key itself (below). Each keychain item has an access list of the
apps that may read it without asking. The app that made an item is on it;
any other app gets "another.im wants to access key "im.another.desktop" in
your keychain", where **Allow** lets that one read through and **Always
Allow** puts the app on the list.

The list knows an app by its designated requirement. Tauri leaves the
bundle with the linker's ad-hoc signature, whose requirement is the code's
hash (`codesign -d -r- another.im.app` says `cdhash H"..."`). So every new
build is a new app to the keychain, and the dialogs come back after each
update. Up to 0.7.11 a start also read the two items eight times, so an
update meant eight dialogs. Since then each item is read once per process
(`src-tauri/src/kept_cache.rs`): a start reads the device key, the presence
item, and the presence key again at the unlock. That is at most three
dialogs (one for the device key, two for the presence item), and none once
each item has had **Always Allow**.

A build signed with a certificate is known by its identifier and that
certificate (`identifier "im.another.messenger" and certificate leaf =
H"..."`), the same for every build signed with it, so **Always Allow** holds
across updates. Without a Developer ID, the build Mac gets an identity of its
own, once:

```sh
tools/macos-local-identity.sh            # ~/.another-im-signing: keychain, password, .p12 backup
```

`make bundle-macos` then signs the bundle with it too, into
`src-tauri/target/aarch64-apple-darwin/release/bundle/signed/` (the `.app` and
`another-im-tauri-<version>-aarch64.dmg`). By hand it is:

```sh
tools/sign-macos.sh -n -k ~/.another-im-signing/signing.keychain-db -i "another.im local" -o out path/to/another.im.app
```

Back up `identity.p12` and `identity-password`. A new certificate makes a new
app again, to every Mac that said **Always Allow**. The signature is not a
Developer ID: Gatekeeper still refuses a downloaded copy, as it refuses the
ad-hoc one (right-click → Open, or `xattr -d com.apple.quarantine`). The
hardened runtime is left off for it, since it is only needed for
notarisation, and without a team its library validation would refuse the
webrtc dylib. The first start of a build signed this way asks once more per
item: the old items' lists hold the last ad-hoc build. After **Always
Allow**, only Touch ID or the password at the presence key's unlock is left.

## The lock's log

`~/Library/Application Support/libtacky/another-im-js/lock.log` (beside the
store; `src-tauri/src/lock_log.rs`) has one line for each of the following:
what the Mac said (screen locked or unlocked, sleep, wake), each
`storage close_main` the shell sent and libtacky's answer, each
`storage <Locked>` and its reason, each presence key command and how it
ended, and each keychain read or write that reached the keychain. It never
holds a key. When the messages close at an unexpected moment, this file
says why. A MacBook on battery often idle-sleeps a minute after its display
goes off (`pmset -g custom`: `sleep 1`, `displaysleep 2`). That sleep is
the system's, and it closes the messages as designed. The
lock's log also says how long the sleep waited for libtacky's close (at most
two seconds) and how many requests were answered in time.

The Touch ID that unlocks the Mac after such a sleep opens the messages
too, so the person is not asked twice (`src-tauri/src/touch_reuse.rs`).
Every presence key read first evaluates a LocalAuthentication context with
`touchIDAuthenticationAllowableReuseDuration` set to 30 seconds and no
interaction allowed. When the Mac was unlocked with Touch ID within those
30 seconds, the evaluation succeeds by itself and the context goes into the
keychain query (`kSecUseAuthenticationContext`), so the enclave key, the
ACL'd item or the plain entry opens with no second sheet. Otherwise (the
unlock was older, or by password, or there is no Touch ID) the read asks
as before. The window is fixed at 30 seconds and has no setting. The
messages still close at every sleep: only the second prompt goes. The
lock's log says each time whether the unlock was reused
("reused the Mac's own Touch ID unlock") or not.

## Notifications

The notices go through UNUserNotificationCenter (`src-tauri/src/notify_mac.rs`
over the rules in `notice_mac.rs`). Each chat has one notice. Its
identifier is the chat (`chat ACCOUNT JID`), so a new message replaces it
in place. Reading the chat on any device withdraws it, even one an earlier
run left in Notification Center. The account is the notice's thread, so
Notification Center groups an account's chats. A click opens the chat and
brings the window back if it was hidden. A chat's message offers **Reply**
(the words are sent to the chat, and the chat is read up to that message)
and **Mark as read**. The sound is the notice's own: the one chosen in
Settings, Notifications, bundled as `Contents/Resources/notice-NAME.wav`
(`tauri.macos.conf.json`). So Focus, Do Not Disturb and System Settings'
"Play sound for notifications" decide whether it plays, and the page plays
none of its own. A message sent quietly is a passive notice (macOS 12 and
later): no banner and no sound. The chat's picture is the notice's
attachment.

The first start asks for leave to notify. The center needs the app bundle:
started as a bare binary, or if the center refuses the build outright, the
app falls back to the old NSUserNotification path through notify-rust,
where a notice is shown and nothing more, and the page plays its own
sound. If the person turned notices off, nothing falls back: the system
keeps them back as asked.

### Notices while the window is hidden (macos-8)

With the window hidden, macOS puts the app under App Nap, and WebKit
throttles the hidden page's timers. libtacky's own thread keeps running,
but the page's script runs late, so a notice the page posts can come
seconds or more after the message. The shell therefore posts a message's
notice itself, from libtacky's `notify <Notify>` frame on its way to the
page (`notify.rs`, `mac::on_frame`), the way Android's shell tells sealed
messages from the backend's frame. It does so only when all of the
following hold:

- the main window is hidden or minimised (in sight, the page posts its own);
- the page has told the shell how it words and mutes notices
  (`notify_context`, `ui/src/state/notice-shell.ts`: every chat's name,
  whether it is a room and how quiet, the throttle, the sound, the actions'
  words), and the page's throttle is off, since a throttle holds notices
  back on purpose;
- the chat is not muted (the shell's mute list, `push_mutes`), not set to
  nothing, and, for a room on mentions only, the message is a mention;
- the page has not told this message already (same message id).

The words are the page's: the chat's name over the message, a room's with
the sender's nick first. The page stays the fallback and the richer
source. When its notice for the same message comes, it only replaces the
shell's quietly, adding the chat's picture, and the page plays no sound for
it. A message read meanwhile is withdrawn from the frame as well (`message
<OwnRead>`, `notify <SealedRead>`), so a read on another device does not
wait for the page to wake either.

## The update check (macos-18)

The Mac app has no updater, so a dmg user did not learn that a new version
existed. Now, a minute after start and then once a day, the shell asks the
forge for the app's releases (`src-tauri/src/update.rs`, through
libtacky's `http request`; the shell has no HTTP client of its own). It
takes the newest final release of the 0.x line, ignoring drafts and
prereleases, and keeps the answer in `update-check.txt` beside the app's
other settings. When that release is newer than the running one, Settings,
About shows "another.im X is available" with a button that opens the
release page. Nothing is downloaded or installed, and the request carries
nothing of the person's. Windows and Linux check the same way (windows-9;
docs/windows.md).

## Screenshot protection on macOS 15 and later (macos-10)

Settings' screenshot protection sets `NSWindow.sharingType = .none` on every
window of the app (`src-tauri/src/screen_protect.rs`, through Tauri's
`set_content_protected`). That property belongs to the window server's
older capture path: `CGWindowListCreateImage` and the capture built on it
get the window empty. Since macOS 14 the Screenshot app and `screencapture`
capture through ScreenCaptureKit, and on macOS 15 QuickTime's recording and
most screen sharers do too. Developers report, and Apple's replies on its
developer forums agree, that ScreenCaptureKit on macOS 15 no longer leaves
out a window whose `sharingType` is `.none`: the window is captured like
any other. No public API lets an app keep its own window out of another
app's ScreenCaptureKit capture. `SCContentFilter` and
`SCContentSharingPicker` exclusions are the capturing app's choice, not
the captured app's. So there is nothing better to implement here, and the
switch stays as it is.

What still holds is unchecked here and needs a Mac on macOS 15 or later:
turn the protection on, then try Cmd+Shift+3, Cmd+Shift+4 with Space on the
window, Cmd+Shift+5's recording, a QuickTime screen recording and a
screen share. Where these show the chats, the setting on a Mac promises
more than the OS gives. The choice is the user's: word it as "hides the
windows from some screen capture" on macOS 15 and later, or hide it there.
Android's `FLAG_SECURE` is unaffected.

## The shell's log

An app started from the Finder or the Dock has nowhere to write its stderr,
so the shell's own messages (no Secure Enclave key, frames it could not
deliver, a panic) go to `~/Library/Logs/another.im/shell.log`
(`shell-NAME.log` under `--profile NAME`), which Console.app lists under Log
Reports. Each start adds a line with its version and process id. The file is
cut to its newer half at a start once it is past 1 MiB. Started from
Terminal, stderr stays on the terminal.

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
used. That is not checked yet: Apple documents the data-protection keychain
on macOS as needing a keychain-access-groups or application-identifier
entitlement, and a Developer ID app gets one only through an embedded
provisioning profile. If a signed build still lands on the fallbacks,
Preferences says so, and a Developer ID provisioning profile for
`im.another.messenger` is what to add. A self-signed identity (above) can
never have one. The ad-hoc bundle `make bundle-macos` makes has no application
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
