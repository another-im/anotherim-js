# The app PIN on Android

A PIN of the app's own opens the messages on Android. The fingerprint or
face is a second way in, offered after the PIN is made. Nothing here
changes iOS or the desktop. Code: `PinUnlock.kt`, `PinGate.kt`,
`PresenceUnlock.kt`, the page's `views/pin-*.ts`, `views/settings-lock.ts`,
`state/settings-gate.ts` and `state/storage.ts`.

## In short: what the PIN protects against, and what not

- **Someone copies the app's files** (a backup, a forensic image of the
  flash, a cloud copy): they get nothing. The PIN cannot even be
  guessed there, because half of the key never leaves the phone's
  secure hardware.
- **Someone holds the unlocked phone** and types: four free tries, then
  one try per 30 seconds growing to one per hour. Nothing is ever
  erased, so a child or a pocket costs waiting, not messages.
- **Someone has root on the phone itself** (malware with root, a lab
  with an exploit and the phone in hand): the waits do not hold them,
  only the hardware's speed does, a second or two a guess. A 6-digit PIN
  then lasts days, not years. Use 8 digits or more if that is your
  worry. And root that stays on the phone can simply read the PIN as
  you type it: no PIN design stops that.
- **Someone takes the phone from your hand with the app open**: they can
  read the chats on it, but Settings' private parts ask for the PIN or
  the fingerprint first (below, "The gate in Settings").
- **The fingerprint scanner breaks or the phone's biometric service
  hangs**: the PIN works without them.
- **You forget the PIN**: the fingerprint, if it is on, still opens and
  lets you set a new PIN. Without it the messages on this phone are
  gone (Start over); there is no recovery key.

## Why

Until now the messages' key (K2, docs/push.md) had one wrap: a Keystore
key that answers only to BiometricPrompt. When the phone's biometric
service is stuck (issue #303, GrapheneOS) the fallback, the screen lock,
goes through the same system prompt and can be stuck with it. 0.10.3
does not crash there: the tap does nothing and the page says the store
could not be opened. develop names the failure and offers the screen
lock (PR 304), which still needs the system's prompt. The app PIN needs
no system prompt at all.

## Keys

K2 stays what it is: 32 random bytes, the `device` slot of the main
tier. libtacky is not changed and never sees the PIN. K2 now has up to
two independent wraps on the phone, each of which opens it alone:

1. **The PIN wrap**, `pin-key.sealed` (noBackupFilesDir).
   `s = PBKDF2-HMAC-SHA256(PIN, salt, 200 000)`; then `h = s` and, n
   times, `h = HMAC(Kp, h)`, where Kp is an HMAC-SHA256 key that is made
   in the Keystore (StrongBox where the phone has one, else the TEE),
   cannot be read out and asks for no fingerprint;
   `KEK = HMAC(s, label | h)`; K2 is sealed with AES-256-GCM under KEK.
   A wrong PIN is a tag that does not match; no hash of the PIN is kept.
   So a guess needs BOTH the PIN and the phone's hardware: the files
   alone hold a salt and a ciphertext under a key that depends on a
   256-bit secret which is not in them.
2. **The biometric wrap**, `presence-key.sealed`, as before: K2 under an
   AES key of the Keystore that needs a strong fingerprint or face for
   every use. Made only if the person says yes. With a PIN set, a new
   one is made biometric-only and invalidated by a new enrolment; the
   PIN then makes it again.

K1 (accounts, the call tier) is untouched: calls ring and pushes work
on a locked phone exactly as now.

## Guessing on the phone

What Android gives an app (looked up, sources at the end):

- No hardware-throttled check of an app's own secret exists. Gatekeeper
  and Weaver serve only the screen lock (system permission). The only
  throttled thing an app can reach is a key bound to the *screen lock*
  through BiometricPrompt, which is the path that gets stuck.
- Limited-use keys (`setMaxUsageCount`, API 31): for a count above 1 the
  counter is kept by the Keystore daemon in a SQLite file, not by the
  hardware, on practically every phone; root rolls it back. A count of 1
  can be in hardware on some phones. And an exhausted key is deleted:
  wrong entries would destroy the way in.
- `setUnlockedDeviceRequired`: on Android 12 to 14 such a key is deleted
  when the screen lock is removed and cannot be made without one. Not
  used for Kp.
- Hardware speed is the one thing root cannot change. So n is chosen
  when the PIN is made: the key is loaded once and the fastest of six
  runs of eight HMACs is taken (what an attacker running as the app must pay
  too, not what a busy phone took), and n is one second's worth of them
  (PBKDF2 and the store's own open come on top: an entry takes about two
  seconds as a whole, 2.3 s on the emulator),
  4 to 65 535. Every guess, ours or an attacker's, pays n operations.
- Guesses are not promised to run one after another. KeyMint must keep
  32 operations open at once (`IKeyMintDevice.aidl`) and says nothing
  about running them side by side; StrongBox "supports fewer concurrent
  operations". So read "one second a guess" as: one second on one core
  of the secure hardware. A TEE that serves k requests at once gives an
  attacker with root k guesses a second. Which phones do that is not
  documented and was not measured here.

What our code does (holds against anyone without root):

- Wrong entries 1 to 4: nothing. The 5th: wait 30 s; 6th: 1 min; 7th:
  5 min; 8th: 15 min; 9th and each later: 1 hour. It never destroys
  anything.
- The count and the wait are in `pin-tries`, written and synced *before*
  the PIN is tried, so a kill mid-check is a counted try. The wait runs
  on the time since boot, not the clock: changing the date does nothing,
  and after a reboot the whole wait starts again.
- A right PIN or a fingerprint resets the count.

What a 6-digit PIN is worth, honestly:

| Attacker | Result |
|---|---|
| Has the files only (backup, dump, a copied flash) | Nothing to guess against. As strong as the Keystore. |
| Holds the unlocked phone, no root | 4 free tries, then at most 24 a day: about 57 years for half of the million. |
| Has root on the phone (or runs as the app) | Deletes `pin-tries`; pays about 1 s a guess if the hardware takes guesses one at a time: all 6-digit PINs in under 12 days, half in 6; eight digits about 1.6 years for half. Divide by k where the hardware runs k at once (on 8 cores: 6 digits in a day and a half). Root can also just wait and read the PIN as it is typed. |
| Has pulled keys out of the TEE or StrongBox | The PIN falls at once (PBKDF2 only). |

The same on every Android we support (11 and later); API 31 adds nothing
we use. PIN: digits only, 6 to 12, typed on the page's own keypad.
Letters are not offered (a second input path, the system keyboard, for
little gain; the length is the gain).

## What Unstoppable Wallet really does

Read from its source (develop 905563ac, `walletkit/.../modules/pin`,
`security/KeyStoreManager.kt`): the PIN is exactly 6 digits and is only
*compared* (`passcode?.value == passcode`); it derives no key. The seed
and the PIN are encrypted in a plain Room database under one Keystore
key bound to the *phone's screen lock* with a 24-hour validity. Without
a screen lock, or when the key is invalidated, the app wipes itself. Five
wrong PINs: 5, 10, 15, then 30 minutes, counted in SharedPreferences on
the time since boot; nothing is wiped. Biometrics: a switch in Settings,
no CryptoObject; the keypad is always drawn under the prompt, so any
scanner error leaves the keypad. We copy the keypad-under-the-prompt and
the delays, and go further on the keys: there the PIN is a UI gate, here
it is half of the key.

## The pages

**First start** (a plaintext store, Android): the gate holds the app.

1. "Create a PIN": 6 to 12 digits, then "Repeat the PIN".
2. If a strong fingerprint or face is enrolled: "Unlock with fingerprint
   or face?" Yes puts the system prompt up once (which also proves the
   scanner works); No skips it. Settings can change it later.
3. The store is encrypted and split; the app opens.

Under the keypad, small: "Don't use database encryption" (ru: «Не
использовать шифрование БД»). It asks "Are you sure?" and says under it
"This lowers security and lets anyone who gets access to the device's file
system read your messages and files.", with Yes and No (the owner's words,
2026-12-26). No is in focus, and Back or a tap beside the question is No:
the PIN is asked for as before. On Yes the store stays plaintext (the
`STORE_PLAIN` choice; Settings can encrypt later, through step 1), and so do
the received files: `keep_attachments_decrypted` is written at that open,
before there is an account, and libtacky then keeps every download as it
is read, with no key for it. What goes over the network and lies on the
server is encrypted as ever.

**First start after an update** (an encrypted store opened by the phone's
key, no PIN): the fingerprint or the screen lock opens the messages as it
did, and before the chats show the gate asks for a new PIN, the same steps
with no Later and no plain store. A "Later" pressed in 1.5.0-beta1 counts
for nothing. The key is released once more, by the fingerprint or the
screen lock; if that prompt fails or is left, the PIN typed is kept and the
card offers "Try again" and "Use screen lock". A prompt closed, or left with
Home or the screen off, is no failure: the card stays, however often. Nobody
is shut out by a fault, though: when the screen lock fails too (its service
does not answer or never shows, it is locked out, there is none), or the PIN
cannot be made at all (a full disk, the Keystore), the messages open for
this run, one line says why, and the next start asks again. The system's own
cancel of a prompt that was never seen over the app counts as such a fault;
of one that was seen it does not, and a phone that shows its prompt and then
takes it down by itself each time cannot be told from a person leaving it. A call rings and is answered over the step, and a
share, a link or a notice's tap that started the app waits behind it as it
does behind an unlock.

The fingerprint is never turned on without a PIN: Settings has the switch
only once there is one, a store from before the split is split under the
new PIN, and "Unlock with this device" of a passphrase store makes the PIN
too. (A passphrase typed at the gate of an unsplit store splits it the old
way first, so that it stays a way in; the PIN is asked for right after.)

**Unlock**: the keypad, and with biometrics on the system prompt over it
at once. Any failure of the prompt (stuck service, lockout, cancelled,
key invalidated) leaves the keypad with one line saying why. During a
wait the keypad is off and the line counts down.

## The gate in Settings

With a PIN set, these ask for the PIN, the fingerprint's prompt over the
keypad where it is on, and draw nothing of themselves before:

- Privacy and security, however it is reached (its row, "See also", a
  search result, a link from another page, Back), and the raw settings
  editor, which holds the same settings;
- on an account's page: the password, the server and route, the sign-in
  protocol, the certificates, and all of its privacy;
- in My profile: the sessions with their keys, and "Who sees my profile";
- one's own keys and devices, wherever they are opened from, also under a
  contact's keys;
- making a backup, and a code that links a new device (the owner,
  2026-12-26). Not signing in on this phone, nor restoring a backup;
- logging out of an account (its messages and keys here go) and deleting it
  on its server: the gate, then the question there always was (the owner,
  2026-12-26). An account whose sign-in is refused or was given up goes the
  same way. Turning one off or on, Disconnect and Reconnect are free, and so
  is Start over at the locked gate, the only way on with a forgotten PIN;
- the XML console, and a server's commands (Service discovery, ad-hoc),
  which could change the password round the gate. A bot's or a gateway's
  commands are free.

Passed once, it holds until Settings (or the window that asked) is closed,
the app leaves the screen, the page is reloaded or the messages close. A
page left open is drawn as the gate again, and a question left standing on
it is taken as No. The check opens a wrap for real (`check`, `check-bio` in
PinGate) and zeroes the key at once: nothing is sent to the store and no
copy is kept. Wrong entries are the same count and the same waits as at the
unlock. "Forgot PIN?" is there where the fingerprint is on, as in Change
PIN.

**It is a gate of the interface, not of keys.** The messages are open while
it asks, and so are the accounts, the passwords and the keys, in the app's
memory. It stops a person who has the phone in hand and taps; it does not
stop code that runs as the app, a debugger, or root. The chats themselves
are not behind it: Lock now, or the phone's own lock, closes those.

A store kept plain has no PIN and no gate, nor has the desktop or a
browser. To put something more behind it: `behindGate` around a dialog's
renderer, or `settingsGate(store).ask()` before an act.

## The keypad

The pages are FLAG_SECURE while the keypad shows (no screenshots, no
Recents picture). The keypad is the page's own buttons: no text field,
so no system keyboard, no autofill, no clipboard, no keyboard learning.
Each key is a labelled button; the dots say "3 digits entered" to a
screen reader and never the digits.

One keypad (`views/pin-pad.ts`) for every use: the unlock, a new PIN and
its repeat, its change, the gate in Settings, the step after an update,
the first start. It is the whole screen, not a card: the lock, the title,
the dots and one line in the calm upper part, the round keys and OK in the
thumb's reach, the quiet links last. The fingerprint is the key in the
lower left corner, backspace the one in the lower right. The idea is
Unstoppable Wallet's keypad (MIT; nothing of its code, pictures or texts is
here); theirs sends itself at the sixth digit, ours has OK because a PIN is
6 to 12 long, and ours never shuffles its keys.

- A key is lit while the finger is on it and no longer: the page does that
  itself, since Chromium keeps `:active` on after a short tap. A tap leaves
  no focus ring either.
- A touch counts as the finger leaves the key, so two thumbs typing over
  each other lose no digit (an engine gives no click then). OK waits for its
  click, so that nothing under it is pressed on the next page.
- A keyboard's digits, Backspace and Enter work. Enter after typed digits is
  OK even if the WebView has put its focus on the first key.
- A line that comes under the dots moves nothing above it while there is
  room, and the keys stand where they stood on the step before.
- It takes no measure from the window (state/scale.ts). Where the height is
  short (640 px and less) the lock goes and everything stands closer; a
  phone on its side has the keys beside the words, a sheet the whole window
  then. A tablet has it in the middle, a phone's height. With a system font
  of 200 % the longest pages scroll.
- The dots shake at a wrong PIN, not with reduced motion. No vibration: the
  app has none for keys anywhere.

## Every state

| State | What happens |
|---|---|
| Scanner broken, removed, stuck, locked out | Keypad. Nothing depends on the scanner. |
| New finger enrolled | The messages close (as now). A new-style biometric wrap is invalidated by the Keystore: the PIN opens, the page says fingerprint unlock is off; Settings turns it on again. |
| Keystore lost Kp (wipe, vendor bug) | The PIN cannot open. Biometrics, if on, still do, and a new PIN can be set from inside. Neither: Start over. |
| Screen lock removed | Kp is not bound to it: the PIN still opens. The biometric wrap dies (Android's rule) and is dropped. |
| Update from an install with no PIN | The unlock is as it was; then a PIN is asked for before the chats show ("First start after an update" above), with no Later. Creating it asks the fingerprint or screen lock once, to release K2. Today's wrap also opens to the phone's screen lock (or, with no screen lock, to nobody at all), so it goes once the PIN is proven: the screen lock's PIN is no way in any more. Who wants the fingerprint says yes to the same question as at a first start and touches the sensor once more; that wrap is the new, biometric-only kind. |
| Killed during that step | Before the PIN's wrap is in place: the old wrap opens as before, and the step is asked again. After it: the PIN opens. If the old wrap was still there, a note beside it (`presence-before-pin`) has it dropped at the next unlock, so the screen lock is no way in; the fingerprint is then off, and Settings turns it on. |
| The kept key is lost while the messages are open (the screen lock removed) | Making the PIN gives the store new device keys (`set_device_key`), K2 under the PIN: the messages open again at the next start. |
| Backup and restore | The sealed files are not backed up and Keystore keys do not travel. A restored backup is opened with the backup's passphrase, as now. Where a PIN was set before the restore, the next start asks for a new one, and so it does where the store had none. |
| Change the PIN | Old PIN (or the fingerprint), new PIN twice. The new wrap is written beside the old one under a second Keystore key, opened once as proof, then put in place; the old key goes last. A kill leaves a wrap that opens: tested just before and just after the rename, read in the code for the other points. A wrap that cannot be put in place is an error, not a changed PIN. |
| Remove the PIN | Only by turning database encryption off (Settings, as now). There is no encrypted store without a PIN for new installs. |
| Forgot the PIN | With biometrics on: unlock, then set a new PIN. Without: Start over (the store is destroyed; accounts sign in again, history comes back as far as the server keeps it). There is no recovery key, by the 2026-10-25 decision. |
| Only the fingerprint is remembered | It opens, and sets a new PIN ("Forgot PIN?" in Change PIN and in the fingerprint switch's PIN sheet). Do that soon: adding a finger or removing the screen lock invalidates the fingerprint's key (Android's rule, and wanted), and then only the PIN is left. The fingerprint cannot be switched off without the PIN, so the last way in is not switched away by a tap. |
| The phone is full | A try is not made when its count cannot be written (else a full phone would mean free guesses). The page says to free some space. |
| The count's file is damaged | Taken as the longest wait, one hour, once; then the PIN is tried as usual. |
| A first split stops part-way | libtacky finishes it at the next start. Until then a second "Create" in the same run is refused ("restart the app"), so the wrap made for the first is not thrown away. |
| Kill during creation | The PIN wrap is on disk before the store takes K2 and is put in place after; the leftover is adopted or dropped at the next start, as K1's and K2's files are today. |
| Several accounts | One store, one K2, one PIN. |
| Direct Boot | The app does not run before the first unlock; nothing changes. |
| Push or call on a locked phone | The call tier (K1) as now. Messages arriving while closed are sealed for the main tier as now. |
| Phone without a screen lock | The PIN works (Kp needs none). The messages close whenever the app leaves the foreground, as now. |

## Sources

Android: `KeyGenParameterSpec.Builder` (setMaxUsageCount,
setUnlockedDeviceRequired), `PackageManager.FEATURE_KEYSTORE_LIMITED_USE_KEY`,
KeyMint `Tag.aidl` (USAGE_COUNT_LIMIT), keystore2 `database.rs`,
source.android.com Keystore features, Gatekeeper, Weaver,
developer.android.com keystore and autobackup pages.

## Limits known and left

- An older store that still has a passphrase (from before 2026-10-25):
  after "Forgot PIN?" the passphrase opens it, but nothing then sets a
  new PIN (Change PIN wants the old PIN or the fingerprint). The
  passphrase is asked at every start until database encryption is
  turned off and on again.
- `pin()`'s answer carries no id; the page relies on the shell
  answering in the order asked.
- The keypad's keys are buttons named by their digit: an accessibility
  service the person installed can follow the PIN, as with most apps'
  keypads.

## Measured, and not

On the emulator (Android 15, `tools/android-device/pin.sh`) everything
above runs against a real Android Keystore: create, kill and unlock,
the waits across a kill, a moved date and a reboot, the fingerprint
wrap and its invalidation by a new enrolment, the change of PIN, and
the app's files tried offline. But the emulator's Keystore is
**software**. What is NOT measured anywhere yet:

- how long one HMAC takes inside a phone's TEE or StrongBox, so how
  many rounds a real phone picks and whether an unlock takes about a
  second there;
- whether StrongBox on a given phone takes the key at all (the TEE is
  the fallback) and how slow it is;
- whether a phone's secure hardware runs several guesses at once.

### The owner's hand test (a real phone, a debug or test build)

1. Install on a phone that never had the app (or after Start over).
   You should see "Create a PIN", not a fingerprint prompt.
2. Enter a PIN twice, say Yes to the fingerprint, touch the sensor.
   The app opens. `adb logcat -s anotherim-pinunlock` shows whether
   StrongBox or the TEE keeps the key.
3. Swipe the app from Recents, open it: the fingerprint prompt over the
   keypad. Touch: opens at once.
4. Again, but press "Use PIN" and type the PIN. Time it from OK to the
   chats: about two seconds is right; four or more, tell us the phone.
5. Type a wrong PIN five times: "Try again in 0:30", keypad off. Kill
   the app, change the date in the phone's settings, open: the
   countdown goes on. Reboot: it starts again at 0:30.
6. Add a second fingerprint in the phone's settings, open the app: one
   line says fingerprint unlock is off; the PIN opens; Settings ›
   Privacy turns the fingerprint on again.
7. Settings › Privacy › Change PIN: old, new twice. Close, open: only
   the new one works.
8. On a second, unimportant install: tap "Don't use database encryption",
   Yes: the app opens with no PIN, and Settings › Privacy shows Database
   encryption off.
9. Settings › Privacy and security: the keypad, the fingerprint over it.
   Pass it, press Home, come back: it asks again.

## Decided (the owner, 2026-12-24, and later where dated)

- Delays only; nothing is ever erased after wrong PINs.
- About one second of Keystore work a PIN entry is accepted (about two
  seconds as a whole; the rounds stay as they are until the owner's
  phone has been measured).
- 6 to 12 digits on the app's own keypad, no letters.
- People updating make a PIN before the chats show, with no Later
  (2026-12-26; until then it was offered once).
- Settings' private parts, a backup, a new device's code, logging out and
  deleting an account ask for the PIN or the fingerprint (2026-12-26).
- A plain store is chosen at the first start only, by one question with Yes
  and No, no tick box (2026-12-26); Settings can still turn encryption off.
- A PIN is removed only by turning database encryption off; a forgotten
  PIN is replaced through the fingerprint.
