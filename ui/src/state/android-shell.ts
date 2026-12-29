/**
 * The Android app's shell, as the page reaches it: a `JavascriptInterface`
 * MainActivity.kt puts in the window before the page loads (`AndroidShell`).
 * Every method is synchronous on the page's side; what the shell has to say
 * later comes back through the `window.__another*` callbacks named here.
 * The page and the shell ship in the same APK, so every method named here
 * is there (MainActivity's ShellBridge). Nowhere but the
 * Android app has the object, so `androidShell()` is null everywhere else
 * and each caller falls through to what it did before.
 */
export interface AndroidShell {
    /** The bars' colours (state/theme.ts). */
    setSystemBars(top: string, bottom: string): void;
    /**
     * One location fix for the attach menu's Location, the permission asked
     * for where missing: answered through `__anotherLocation({lat, lon,
     * accuracy})` or `{error: denied|off|none}`. Absent on an older shell.
     */
    locate?(): void;
    // -- notices (AndroidNotifier) --
    notificationsAllowed(): boolean;
    /** Answered through `__anotherNotificationPermission(granted)`. */
    requestNotifications(): void;
    /**
     * A chat's message: `text` alone, `sender` the room member ("" in a 1:1),
     * the chat's `unread`, `quiet` without sound, `silent` sent quietly (the
     * "Quiet messages" channel, ShellNotifications.kt), `ids` the message's
     * id and archive id one a line ("" for none), which a push for the same
     * message is matched against (PushNotices.told), `row` the message's
     * id (Message.id, "" not known: no Mark as read), `icon` the chat's picture as a `data:` URL ("" for none),
     * `at` the message's stamp in ms (0 not known): one a push or an
     * earlier notice told of already does not ring again (NoticeMarks.kt).
     */
    notify(key: string, title: string, text: string, acc: string, jid: string, unread: number, sender: string, quiet: boolean, silent: boolean, ids: string, row: string, icon: string, at: number): void;
    /**
     * A message kept sealed while the messages are locked with the phone
     * (`notify <Sealed>`): `body` the words ("2 new messages"), `count` how
     * many came for the chat since the lock. Absent on an older shell.
     */
    notifyLocked?(key: string, title: string, body: string, acc: string, jid: string, count: number, quiet: boolean, silent: boolean, ids: string, at: number): void;
    withdraw(key: string): void;
    /**
     * The recent chats as the system's conversations and direct-share
     * targets (ChatShortcuts.kt, state/shell-shortcuts.ts): `[{acc, jid,
     * name, avatar}]` as JSON, newest first. Absent on an older shell.
     */
    chatShortcuts?(json: string): void;
    /** The notice tapped to open the app, once: `{"acc","jid"}` as JSON, or "". */
    takeActivation(): string;
    /** The `xmpp:` URI the app was opened with, once, or ""; announced by `__anotherDeepLink`. */
    takeDeepLink(): string;
    /**
     * The system's clock, `h23` or `h12` (Settings' "Use 24-hour format"),
     * which every time the page writes follows (views/format.ts
     * `hourCycle`). Absent on an older shell.
     */
    hourCycle?(): string;
    /**
     * Whether the default network is metered now (mobile data, a metered
     * Wi-Fi), for the auto-download's Wi-Fi rule (state/metered.ts). Absent
     * on an older shell.
     */
    metered?(): boolean;
    /**
     * Whether the shell's own network callback is registered and tells the
     * backend `set_online`/`network_changed` itself (NetworkWatch.kt); then
     * the page's engine does not say them too (state/shell.ts
     * pageWatchesNetwork). Absent on an older shell.
     */
    networkWatched?(): boolean;
    /** The OAuth sign-in's redirect the browser came back with (`im.another.messenger:/oauth?…`), once, or ""; announced by `__anotherOAuthRedirect`. */
    takeOAuthRedirect(): string;
    // -- a share from another app (state/share-in.ts, ShareInbox.kt) --
    /**
     * What another app shared: `{id, text, subject, files: [{path, name,
     * mime, size, preview?, thumb?, duration?}], skipped}` as JSON, or "";
     * announced by `__anotherShare`. The same share at every ask until the
     * page settles it (`shareTaken`, `shareDiscard`), so a page reloaded
     * before it asked which chat finds it again. The files' bytes stay with
     * the shell: the backend sends them from where `file_adopt` moves them.
     */
    takeShare(): string;
    /** The share is in a chat's composer: no longer handed out; its files stay till `shareDiscard`. */
    shareTaken(id: string): void;
    /** What is left of the share removed: its files sent or out of the tray, or it was cancelled. */
    shareDiscard(id: string): void;
    // -- a picture edited before it is sent (state/picture-edit.ts, PictureEdits.kt); absent on an older shell --
    /** Whether an app on the phone edits pictures of this type. */
    canEditPicture?(mime: string): boolean;
    /**
     * The tray `{acc, jid, at, files: [{id | path, name, mime}]}` (JSON), its
     * picture `at` opened in the phone's editor: `edit:<id>` or `error:<why>`.
     */
    editPicture?(json: string): string;
    /** What editor `<id>` gave, once `__anotherEdited` said so: `{result, file?}` as JSON, or "". */
    takeEdited?(id: string): string;
    /** This page just started: a tray whose editor an earlier page opened is announced by `__anotherShare`. */
    pictureEditsLeft?(): void;
    // -- push (the UnifiedPush connector, or Google push) --
    /**
     * JSON: `available` (there is a way of push), `off` (the reader turned
     * push off), `via` (`unifiedpush`, `fcm` or ''), `distributor`,
     * `distributors` (`[{id, label}]`, every one installed), `choose` (the
     * reader is to pick one), `google_offered` (Play services there),
     * `google` (Google push is the way), `fallback` (why it was taken without
     * a pick: `gone`, `moved`), `left` (a chat app's distributor still
     * registered from before 0.11, and no way now), `endpoint`, `p256dh`,
     * `auth`, `token` (FCM's), `envelope_key`.
     */
    pushStatus(): string;
    /** The reader picked the way pushes come: `google`, or a distributor's package; answers the new pushStatus. */
    pushThrough(way: string): string;
    /** Answered through `__anotherPushEndpoint(status)`, an error as `{endpoint: '', error}`. */
    pushRegister(vapid: string): void;
    pushMap(tag: string, acc: string): void;
    pushUnregister(): void;
    /** The reader turned push off on this device (Settings' Push switch), kept by the shell; absent on an older shell. */
    pushOff?(): boolean;
    /** Push turned off (`true`) or on again: kept, and while off the shell registers nothing by itself. */
    pushSetOff?(off: boolean): void;
    /**
     * An account's registration as declared (`{acc, service, node, options,
     * muteLists, tag, via}` JSON), kept so the shell declares a new FCM
     * token or UnifiedPush endpoint while no page is up (PushTargets.kt).
     */
    pushRegistered?(json: string): void;
    /** The account's registration was withdrawn before a new one stands (PushTargets.forget). */
    pushWithdrawn?(acc: string): void;
    /**
     * An account's muted chats, `[{jid, until, mentions, quiet}]` as JSON, replacing
     * the list before (state/shell-mutes.ts, PushMutes.kt): what a push for
     * one of them becomes.
     */
    pushMutes(acc: string, json: string): void;
    /** The chat on the page, by its notice's key, '' for none (MentionNotices.kt); absent on an older shell. */
    chatOpened?(key: string): void;
    /** The backend caught up with messages of a room (MentionNotices.kt); absent on an older shell. */
    roomCaughtUp?(acc: string, jid: string): void;
    /**
     * An account's name as the app shows it, '' for none (state/shell-account-names.ts,
     * AccountNames.kt): what a push naming no chat calls the account; absent on an older shell.
     */
    accountName?(acc: string, name: string): void;
    /** An account was removed here: the shell forgets its chats' addresses; absent on an older shell. */
    accountGone?(acc: string): void;
    /** The store was started over: the shell forgets every chat it kept; absent on an older shell. */
    storeGone?(): void;
    // -- the log (views/sheets/log-view.ts) --
    /**
     * Write the log's text to a file in the app's cache (the earlier one
     * removed) and open it with a text viewer, or, where there is none, the
     * share sheet titled `shareTitle`. `view`, `share` or `error:<why>`.
     */
    openLog(text: string, shareTitle: string): string;
    // -- Save and Share (state/android-files.ts, FileHandout.kt) --
    // A file handed out of the app in base64 pieces, then put in Downloads
    // or offered to another app.
    fileBegin(name: string, mime: string): string;
    fileAppend(id: string, base64: string): string;
    fileAbort(id: string): void;
    /** A file the backend left in the transfer folder, handed out by its path (absent on an older shell). */
    fileAdopt?(path: string, name: string, mime: string): string;
    saveFile(id: string, notice: string): string;
    shareFile(id: string, title: string): string;
    openFile(id: string, title: string): string;
    // -- links (state/links.ts) --
    /**
     * An http, https or mailto address to the app the user opens it with
     * (ACTION_VIEW): `view`, or `error:<why>` (no app for it, another
     * scheme).
     */
    openLink(url: string): string;
    /** This app offered for `tg:` links, or no more (state/telegram-handler.ts): `ok`, or `error:<why>`. Newer shells. */
    telegramLinks?(on: boolean): string;
    // -- calls (state/native-calls.ts, docs/android-calls.md) --
    // The call's life reaches the shell from the backend itself, so the page
    // says only what the backend does not.
    /** The page answered `sid` itself: the ringing notification goes, the ongoing one comes. */
    callAccepted(sid: string): void;
    /** As `callAccepted`, with the account: two of ours may share a sid. Newer shells. */
    callAcceptedOn?(acc: string, sid: string): void;
    /** The speaker on or off; the route that resulted. */
    callSpeaker(on: boolean): string;
    callAudioRoute(): string;
    /** Send the sound to a route (`earpiece`, `speaker`, `wired`, `bluetooth`; '' for the system's choice); the route that resulted. */
    callSetRoute?(route: string): string;
    /** The routes there are to pick now, comma-separated. */
    callAudioRoutes?(): string;
    /** The page muted or unmuted our microphone, for the ongoing notification's Mute. */
    callMuted?(muted: boolean): void;
    /** The name of the group call held in `jid`, for its notice. */
    groupCallNamed?(acc: string, jid: string, name: string): void;
    /** The call answered on the native surface before the page was up, once: its sid, or "". */
    takeCallOpen(): string;
    /** As `takeCallOpen`, whole: JSON `{acc, sid, answered}`, or "". Newer shells. */
    takeCallOpenFull?(): string;
    /** Ask for the microphone (and the camera); answered through `__anotherCallPermission(granted)`. */
    requestCallPermissions(video: boolean): void;
    /** Whether a ringing call may be drawn over the lock screen (Android 14 asks). */
    callsFullScreenAllowed(): boolean;
    /** Open the system's setting for it; false where there is none. */
    requestFullScreenCalls(): boolean;
    // -- the background path (state/delivery.ts, ConnectedService.kt) --
    /**
     * JSON: `exempt` (from battery optimisation), `service` (the foreground
     * "connected" service is wanted), `stay` (the reader's answer to
     * staying connected: `yes`, `no`, '' never asked), `autostart` (the
     * vendor whose battery manager closes background apps, '' for none or
     * once its button was pressed).
     */
    backgroundStatus(): string;
    /** The system's ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS dialog; the answer comes as `__anotherBackgroundChanged`. */
    requestBatteryExemption(): void;
    /** Keep the foreground "connected" service running (and start it now), or stop it. */
    setConnectedService(on: boolean): void;
    /** The reader's answer to staying connected, `yes`, `no` or '' (to be asked again), read back as `stay`. */
    setStayConnected(answer: string): void;
    /** The vendor's autostart switch, or the app's page in the system's settings (VendorAutostart.kt). */
    openAutostart(): void;
    // -- unlock with this device (state/storage.ts, DeviceUnlock.kt, PresenceUnlock.kt) --
    /** Whether the shell keeps a sealed store key. */
    deviceUnlockSaved(): boolean;
    /**
     * `on` (a new key as the store's device slot), `off` (the slot and the
     * key gone) or `open` (unlock the store with it); the shell sends the
     * request itself and answers through `__anotherDeviceUnlock(error)`.
     *
     * With the split vault there are two keys: K1, released without
     * anybody, which on a split store opens the
     * call tier only (`open` lands in `call`), and K2, the presence key,
     * which the Keystore releases only through BiometricPrompt. `on` then
     * prompts for K2 too on a split store; `open-main` prompts, then opens
     * the main tier (from `locked` or `call`); `split` prompts, then splits
     * an unlocked, unsplit store with K2 as the main keyring's device slot.
     * A cancelled prompt answers exactly `cancelled`, a failed one
     * `error:<why>` (the page tells the two apart by the exact word).
     */
    deviceUnlock(action: DeviceUnlockAction): void;
    /**
     * `split` with the passphrase as the main keyring's passphrase slot too
     * ('' for none). Absent on a shell from before the split.
     */
    deviceUnlockSplit?(passphrase: string): void;
    /**
     * Encryption on by default: encrypt the plaintext store with this phone's key as its
     * only slot -- whatever the phone kept from before forgotten, a new K1
     * sealed by the Keystore (StrongBox where there is one), `storage
     * encrypt {key}` -- then split it with K2 after the presence prompt
     * (`storage split {mainKey}`), all sent by the shell itself so the raw
     * keys never enter the WebView (DeviceUnlock.encrypt); answered through
     * `__anotherDeviceUnlock(error)` as the other actions are. A cancelled
     * prompt still answers '': the store is encrypted in one tier and the
     * gate splits it at a later start; so does a phone locked under the
     * window, where no prompt is put up. An encrypted store whose device
     * slot the phone keeps the key to answers '' at once. The page calls it
     * from its start (`StorageControl.autoEncrypt`), from Preferences'
     * Database encryption switch and from the gate's Start over; absent on
     * an older shell, where the store is left as it is.
     */
    deviceUnlockEncrypt?(): void;
    /**
     * Database encryption off: `storage decrypt`,
     * then the keys that opened the store forgotten (DeviceUnlock.decrypt),
     * answered as `__anotherDeviceUnlock` ('' done, or why not: the store
     * is then as it was). Absent on a shell from before it, where the page
     * decrypts the store itself and the shell keeps keys that open nothing.
     */
    deviceUnlockDecrypt?(): void;
    /**
     * Whether the store's device key (K1) is sealed by StrongBox: false
     * where it is in the TEE, and on Android 11, which cannot tell the two
     * apart. Absent on an older shell.
     */
    deviceUnlockStrongBox?(): boolean;
    /**
     * "Is it you?": the system's prompt, a fingerprint or the screen lock,
     * with these words (PresenceCheck.kt; no key is released by it).
     * Answered through `__anotherPresence(id, error)` with the id it was
     * asked under: '' yes, `cancelled`, `no-lock` on a phone with no secure
     * lock screen, `busy` while another prompt is up, or `error:<why>`.
     * Absent on an older shell.
     */
    confirmPresence?(id: string, title: string, subtitle: string): void;
    /** The title and subtitle the next prompt shows: the page's words, in its language. Absent on an older shell. */
    deviceUnlockPrompt?(title: string, subtitle: string): void;
    // -- the app's PIN (docs/android-pin.md, PinUnlock.kt); all three absent on an older shell --
    /**
     * The PIN as the phone has it now, as JSON (state/storage.ts
     * `PinState`): whether one is set, whether the fingerprint opens the
     * messages beside it, whether one could, the wait in ms before the next
     * try and the wrong entries so far. Synchronous, asked afresh each time.
     */
    pinState?(): string;
    /**
     * The PIN's actions, answered through `__anotherDeviceUnlock(error)`:
     * `create` (a the PIN, b `1` for the fingerprint too),
     * `create-credential` (the same, an open store's key released by the
     * screen lock alone), `open` (a the PIN), `open-bio`, `check` (a the
     * PIN) and `check-bio` (the wrap opened and let go: "is it you?"),
     * `change` (a the old PIN, or '' for the fingerprint; b the new one),
     * `bio-on` (a the PIN) and `bio-off`. Besides
     * `cancelled` and UnlockFailure's words a refusal is one of `pin:wrong`,
     * `pin:wait`, `pin:gone`, `pin:none`, `pin:length`, `pin:bio-gone`.
     */
    pin?(action: PinAction, a: string, b: string): void;
    /** The words of the prompt's own button that leaves it for the PIN. */
    pinWords?(negative: string): void;
    /** Whether the presence key is bound to the screen lock in hardware; false on a phone with no secure lock screen. Absent on an older shell. */
    deviceUnlockHardware?(): boolean;
    /**
     * Whether the phone is locked right now (KeyguardManager.isKeyguardLocked):
     * the page may be showing over the lock screen for a call, where the
     * presence key cannot be had (it needs an unlocked device), so the gate
     * puts no prompt up then. Synchronous; absent on an older shell.
     */
    deviceLocked?(): boolean;
    /**
     * Whether the screen is off or the keyguard locked (DeviceLock.away):
     * asked where the page thinks the screen locked, in case
     * `__anotherScreenUnlocked` came while it reloaded (state/device-lock.ts).
     */
    deviceAway?(): boolean;
    /**
     * Whether the messages close now because the phone was locked for an
     * hour (DeviceLock.due): asked as the page comes back in sight, which
     * draws nothing of the chats meanwhile. Absent on an older shell.
     */
    deviceLockDue?(): boolean;
    /**
     * "Lock now": the messages' tier closes at once (DeviceLock.lockNow:
     * the chats' notices sealed, `__anotherDeviceLocked` told, `storage
     * close_main`). Absent on an older shell.
     */
    lockNow?(): void;
    /**
     * Whether the messages were closed because the phone locked and will
     * open again by themselves at its unlock, with no prompt (DeviceLock.kt,
     * Relock.kt): the reloaded gate shows "Opening…" meanwhile, until
     * `__anotherRelock(opened)`. Synchronous; absent on an older shell.
     */
    deviceRelockPending?(): boolean;
    /**
     * The page has published the words being typed after
     * `__anotherDeviceLocked`: the close the shell holds for that goes now
     * (DeviceLock.flushed; it goes anyway after a second). `seq` is the
     * one `__anotherDeviceLocked` gave, so a late answer to an earlier
     * close lets no later one go early. Absent on an older shell.
     */
    deviceLockFlushed?(seq: number): void;
    /**
     * Whether a store whose `storage status` is `status` is to be treated as
     * closed: `unlocked` while libtacky holds back a close for a call or a
     * transfer (the task swiped away, Lock now, the phone locked during a
     * call; DeviceLock.closePending). The gate then asks for the
     * fingerprint, and `open-main` calls the held close off. Synchronous;
     * absent on an older shell.
     */
    deviceClosePending?(status: string): boolean;
    /** FLAG_SECURE on the window: no recents card of the chats, no screenshots (state/screen-protect.ts). */
    setSecure?(on: boolean): void;
    /** Copies a secret marked sensitive, so the system's clipboard overlay does not show it (views/openpgp-own.ts). Absent on an older shell. */
    copySensitive?(text: string): void;
    /** Whether the device has a keyboard that is also a touchpad, the BlackBerry KEY2's (state/keyboard-pad.ts). Absent on an older shell. */
    keyboardPad?(): boolean;
    /** "Ignore keyboard touchpad while typing": the shell drops the pad's motion while typing (KeyboardTouchpad.kt). */
    setKeyboardPadGuard?(on: boolean): void;
    /** Text went into a field: the person is typing (state/keyboard-pad.ts). */
    typed?(): void;
    /** FLAG_KEEP_SCREEN_ON on the window while a voice or video note records (state/keep-screen-on.ts). Absent on an older shell. */
    keepScreenOn?(on: boolean): void;
    /**
     * Whether a step back is the page's now (state/shell.ts backMayChange):
     * false at the chat list's root, where the system's own back applies
     * (predictive back-to-home, the app to the background).
     */
    setBackHandled?(handled: boolean): void;
}

/** What `deviceUnlock` is asked to do (see there). */
export type DeviceUnlockAction = 'on' | 'off' | 'open' | 'open-main' | 'open-main-credential' | 'split';

/** What `pin` is asked to do (see there). */
export type PinAction = 'create' | 'create-credential' | 'open' | 'open-bio' | 'check' | 'check-bio' | 'change' | 'bio-on' | 'bio-off';

/** The call half of the shell (state/native-calls.ts). */
export type AndroidCallShell = Pick<
    AndroidShell,
    | 'callAccepted'
    | 'callAcceptedOn'
    | 'callSpeaker'
    | 'callAudioRoute'
    | 'callSetRoute'
    | 'callAudioRoutes'
    | 'callMuted'
    | 'groupCallNamed'
    | 'takeCallOpen'
    | 'takeCallOpenFull'
    | 'requestCallPermissions'
    | 'callsFullScreenAllowed'
    | 'requestFullScreenCalls'
>;

export interface AndroidCallbacks {
    __anotherNotificationPermission?: (granted: boolean) => void;
    __anotherPushEndpoint?: (status: { endpoint: string; via?: string; p256dh?: string; auth?: string; token?: string; envelope_key?: string; error?: string }) => void;
    /** FCM gave a new token: register again. */
    __anotherPushChanged?: () => void;
    __anotherActivate?: (acc: string, jid: string) => void;
    __anotherDeepLink?: () => void;
    /** The browser came back from an OAuth sign-in: take it with `takeOAuthRedirect`. */
    __anotherOAuthRedirect?: () => void;
    /** Another app shared something: take it with `takeShare`. */
    __anotherShare?: () => void;
    /** The picture editor `editPicture` opened is back: read it with `takeEdited`. */
    __anotherEdited?: (id: string) => void;
    /**
     * A call to show: `acc`'s `sid` (no `acc` from an older shell);
     * `answered`, just answered on the native surface, which ended its own
     * other calls (CallCoordinator.endOthers) -- the page ends its own.
     */
    __anotherCallOpen?: (sid: string, acc?: string, answered?: boolean) => void;
    /** A group call's notice was tapped: its screen. */
    __anotherGroupCallOpen?: (acc: string, jid: string) => void;
    /** Where the call's sound goes: `earpiece`, `speaker`, `wired`, `bluetooth`; and the routes there are to pick. */
    __anotherCallAudioRoute?: (route: string, routes?: string[]) => void;
    __anotherCallPermission?: (granted: boolean) => void;
    /** The background status changed (the activity resumed after the exemption dialog). */
    __anotherBackgroundChanged?: (status: { exempt?: boolean; service?: boolean; stay?: string; autostart?: string }) => void;
    /** A `deviceUnlock` action done: "" when it was, else why not. */
    __anotherDeviceUnlock?: (error: string) => void;
    /** `confirmPresence`'s answer, for the question asked under `id`. */
    __anotherPresence?: (id: string, error: string) => void;
    /** A call was just answered over the phone's lock screen: the storage gate prompts for nothing until the phone is unlocked. */
    __anotherOverLockScreen?: () => void;
    /** A video call was answered on the native screen over the locked phone, our camera off: on again once the page is in sight. */
    __anotherCallCameraAway?: (acc: string, sid: string) => void;
    /**
     * The shell has asked libtacky to close the messages' tier (DeviceLock.kt):
     * `relock` when the phone locked and the unlock opens them again by
     * itself (the page keeps the chat on screen for then), `fingerprint`
     * when the phone locked but no copy of the key was held for that (the
     * unlock asks, and the gate says why), nothing for a
     * close the fingerprint opens (Lock now, the task gone, the
     * biometrics changed, a phone with no secure lock leaving the
     * foreground). The gate asks for them again at the next show unless a
     * silent reopen is coming (state/device-lock.ts). `seq` numbers the
     * close, handed back with `deviceLockFlushed`.
     */
    __anotherDeviceLocked?: (kind?: string, seq?: number) => void;
    /**
     * The close just asked (Lock now) is held back by libtacky for a call
     * or a transfer under way (`pending`: `call` or `transfer`): the page
     * puts the chats behind the gate at once and says the close waits
     * (state/device-lock.ts).
     */
    __anotherCloseHeld?: (pending?: string) => void;
    /**
     * The shell shut the whole store and opened the call tier alone, to end
     * transfers that held the close back too long (DeviceLock.kt): the page
     * reloads as at the main tier's close.
     */
    __anotherMessagesShut?: () => void;
    /** The phone unlocked and the shell tried to open the messages again without a prompt: whether they opened. */
    __anotherRelock?: (opened: boolean) => void;
    /**
     * The screen went off (DeviceLock.kt, ACTION_SCREEN_OFF): the storage
     * gate holds its prompt, which cannot be answered there, until
     * `__anotherScreenUnlocked` (state/device-lock.ts `screenLocked`).
     */
    __anotherScreenOff?: () => void;
    /** The phone is unlocked with the app in front (DeviceLock.kt): the gate's prompt comes by itself. */
    __anotherScreenUnlocked?: () => void;
}

/**
 * Android's POST_NOTIFICATIONS through the bridge: asked with
 * `requestNotifications`, answered through `__anotherNotificationPermission`.
 * Shared by the push environment (`push.ts`) and the delivery step
 * (`delivery.ts`), which asks for it even where there is no distributor to
 * push through -- the live notices and the background service's need it too.
 */
export function androidNotificationPermission(shell: AndroidShell): {
    permission(): NotificationPermission;
    request(): Promise<NotificationPermission>;
} {
    const permission = (): NotificationPermission => (shell.notificationsAllowed() ? 'granted' : 'default');
    return {
        permission,
        request: () =>
            new Promise<NotificationPermission>((resolve) => {
                if (permission() === 'granted') {
                    resolve('granted');
                    return;
                }
                androidCallbacks().__anotherNotificationPermission = (granted) => {
                    delete androidCallbacks().__anotherNotificationPermission;
                    resolve(granted ? 'granted' : 'denied');
                };
                shell.requestNotifications();
            }),
    };
}

/** `yes`; `no`: they backed out; `error`: the prompt could not ask (another one is up, or the system refused). */
export type PresenceAnswer = 'yes' | 'no' | 'error';

/**
 * Whether the person at the phone is its owner, asked through the
 * system's prompt (`confirmPresence`): `yes` also where there is nothing
 * to ask -- no Android shell (a desktop, a browser), a shell from before
 * the prompt, a phone with no secure lock screen.
 *
 * Each question has an id the answer must carry, so an answer to a
 * question this page did not ask (one from before a reload, whose prompt
 * was still up) answers nothing. One prompt at a time: a second question
 * while the first is up gets the first one's answer.
 */
export function confirmPresence(title: string, subtitle: string, shell: AndroidShell | null = androidShell()): Promise<PresenceAnswer> {
    if (!shell || typeof shell.confirmPresence !== 'function') return Promise.resolve('yes');
    if (presenceAsked) return presenceAsked.answer;
    const id = `p${++presenceSerial}-${Math.random().toString(36).slice(2, 10)}`;
    let settle: (answer: PresenceAnswer) => void = () => undefined;
    const asked = { id, answer: new Promise<PresenceAnswer>((resolve) => (settle = resolve)) };
    const done = (answer: PresenceAnswer) => {
        if (presenceAsked === asked) presenceAsked = null;
        settle(answer);
    };
    presenceAsked = asked;
    androidCallbacks().__anotherPresence = (answered, error) => {
        if (answered !== id || presenceAsked !== asked) return;
        done(error === '' || error === 'no-lock' ? 'yes' : error === 'cancelled' ? 'no' : 'error');
    };
    try {
        shell.confirmPresence(id, title, subtitle);
    } catch {
        done('error');
    }
    return asked.answer;
}

let presenceAsked: { id: string; answer: Promise<PresenceAnswer> } | null = null;
let presenceSerial = 0;

/**
 * `storage status` as the page is to take it: `call` for an `unlocked`
 * store whose close the Android shell has asked for and libtacky holds
 * back for a call or a transfer (`deviceClosePending`), so a fresh window gets the gate and its
 * fingerprint, not the messages. Anything else as given.
 */
export function shellStatus<S extends string>(status: S, shell: AndroidShell | null = androidShell()): S | 'call' {
    if (!shell || typeof shell.deviceClosePending !== 'function') return status;
    try {
        return shell.deviceClosePending(status) && status === 'unlocked' ? 'call' : status;
    } catch {
        return status;
    }
}

export function androidShell(): AndroidShell | null {
    const shell = (globalThis as { AndroidShell?: Partial<AndroidShell> }).AndroidShell;
    return shell && typeof shell.pushStatus === 'function' ? (shell as AndroidShell) : null;
}

/** The shell's call surface, or null: a browser, the desktop. */
export function callShell(shell: AndroidShell | null = androidShell()): AndroidCallShell | null {
    return shell;
}

export function androidCallbacks(): AndroidCallbacks {
    return globalThis as AndroidCallbacks;
}
