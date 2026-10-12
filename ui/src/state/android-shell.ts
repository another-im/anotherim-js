/**
 * The Android app's shell, as the page reaches it: a `JavascriptInterface`
 * MainActivity.kt puts in the window before the page loads (`AndroidShell`).
 * Every method is synchronous on the page's side; what the shell has to say
 * later comes back through the `window.__another*` callbacks named here.
 * Nowhere but the Android app has the object, so `androidShell()` is null
 * everywhere else and each caller falls through to what it did before.
 */
export interface AndroidShell {
    /** The bars' colours (state/theme.ts). */
    setSystemBars(top: string, bottom: string): void;
    // -- notices (AndroidNotifier) --
    notificationsAllowed(): boolean;
    /** Answered through `__anotherNotificationPermission(granted)`. */
    requestNotifications(): void;
    notify(key: string, title: string, body: string, acc: string, jid: string): void;
    withdraw(key: string): void;
    withdrawAll(): void;
    /** The notice tapped to open the app, once: `{"acc","jid"}` as JSON, or "". */
    takeActivation(): string;
    /** The `xmpp:` URI the app was opened with, once, or ""; announced by `__anotherDeepLink`. Older shells have none. */
    takeDeepLink?(): string;
    /** Which build: `free` (UnifiedPush only) or `gms` (FCM too), for About. Older shells have none. */
    buildKind?(): string;
    /** The OAuth sign-in's redirect the browser came back with (`im.another.messenger:/oauth?…`), once, or ""; announced by `__anotherOAuthRedirect`. Older shells have none. */
    takeOAuthRedirect?(): string;
    // -- push (the UnifiedPush connector, or FCM in the gms build) --
    /**
     * JSON: `available` (a distributor is installed, or FCM can be used),
     * `via` (`unifiedpush`, `fcm` or ''), `distributor`, `endpoint`,
     * `p256dh`, `auth`, `token` (FCM's), `envelope_key`. An older shell has
     * no `via`: UnifiedPush.
     */
    pushStatus(): string;
    /** Answered through `__anotherPushEndpoint(status)`, an error as `{endpoint: '', error}`. */
    pushRegister(vapid: string): void;
    pushMap(tag: string, acc: string): void;
    pushUnregister(): void;
    /**
     * An account's muted chats, `[{jid, until, mentions}]` as JSON, replacing
     * the list before (state/shell-mutes.ts, PushMutes.kt): what a push for
     * one of them becomes. Optional: a shell older than the page has none.
     */
    pushMutes?(acc: string, json: string): void;
    // -- the log (views/sheets/log-view.ts) --
    /**
     * Write the log's text to a file in the app's cache (the earlier one
     * removed) and open it with a text viewer, or, where there is none, the
     * share sheet titled `shareTitle`. `view`, `share` or `error:<why>`.
     * Optional: a shell older than the page has none.
     */
    openLog?(text: string, shareTitle: string): string;
    // -- Save and Share (state/android-files.ts, FileHandout.kt) --
    // A file handed out of the app in base64 pieces, then put in Downloads
    // or offered to another app. Optional, as openLog; `androidFiles()` is
    // null unless all six are there.
    fileBegin?(name: string, mime: string): string;
    fileAppend?(id: string, base64: string): string;
    fileAbort?(id: string): void;
    saveFile?(id: string, notice: string): string;
    shareFile?(id: string, title: string): string;
    openFile?(id: string, title: string): string;
    // -- links (state/links.ts) --
    /**
     * An http, https or mailto address to the app the user opens it with
     * (ACTION_VIEW): `view`, or `error:<why>` (no app for it, another
     * scheme). Optional, as openLog.
     */
    openLink?(url: string): string;
    // -- calls (state/native-calls.ts, docs/android-calls.md) --
    // The call's life reaches the shell from the backend itself, so the page
    // says only what the backend does not. Optional: a shell older than the
    // page has none of these, and `callShell()` then answers null.
    /** The page answered `sid` itself: the ringing notification goes, the ongoing one comes. */
    callAccepted?(sid: string): void;
    /** The speaker on or off; the route that resulted. */
    callSpeaker?(on: boolean): string;
    callAudioRoute?(): string;
    /** The call answered on the native surface before the page was up, once: its sid, or "". */
    takeCallOpen?(): string;
    /** Ask for the microphone (and the camera); answered through `__anotherCallPermission(granted)`. */
    requestCallPermissions?(video: boolean): void;
    /** Whether a ringing call may be drawn over the lock screen (Android 14 asks). */
    callsFullScreenAllowed?(): boolean;
    /** Open the system's setting for it; false where there is none. */
    requestFullScreenCalls?(): boolean;
    // -- the background path (state/delivery.ts, ConnectedService.kt) --
    /**
     * JSON: `exempt` (from battery optimisation), `service` (the foreground
     * "connected" service is wanted). Optional, as openLog: a shell without
     * it has no background path to offer.
     */
    backgroundStatus?(): string;
    /** The system's ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS dialog; the answer comes as `__anotherBackgroundChanged`. */
    requestBatteryExemption?(): void;
    /** Keep the foreground "connected" service running (and start it now), or stop it. */
    setConnectedService?(on: boolean): void;
    // -- unlock with this device (state/storage.ts, DeviceUnlock.kt) --
    /** Whether the shell keeps a sealed store key. Optional, as openLog. */
    deviceUnlockSaved?(): boolean;
    /**
     * `on` (a new key as the store's device slot), `off` (the slot and the
     * key gone) or `open` (unlock the store with it); the shell sends the
     * request itself and answers through `__anotherDeviceUnlock(error)`.
     */
    deviceUnlock?(action: 'on' | 'off' | 'open'): void;
}

/** The call half of the shell, present only where every one of its methods is. */
export type AndroidCallShell = AndroidShell &
    Required<Pick<AndroidShell, 'callAccepted' | 'callSpeaker' | 'callAudioRoute' | 'takeCallOpen' | 'requestCallPermissions' | 'callsFullScreenAllowed' | 'requestFullScreenCalls'>>;

export interface AndroidCallbacks {
    __anotherNotificationPermission?: (granted: boolean) => void;
    __anotherPushEndpoint?: (status: { endpoint: string; via?: string; p256dh?: string; auth?: string; token?: string; envelope_key?: string; error?: string }) => void;
    /** FCM gave a new token: register again. */
    __anotherPushChanged?: () => void;
    __anotherActivate?: (acc: string, jid: string) => void;
    __anotherDeepLink?: () => void;
    /** The browser came back from an OAuth sign-in: take it with `takeOAuthRedirect`. */
    __anotherOAuthRedirect?: () => void;
    /** A call answered on the native surface: show it. */
    __anotherCallOpen?: (sid: string) => void;
    /** Where the call's sound goes: `earpiece`, `speaker`, `wired`, `bluetooth`. */
    __anotherCallAudioRoute?: (route: string) => void;
    __anotherCallPermission?: (granted: boolean) => void;
    /** The background status changed (the activity resumed after the exemption dialog). */
    __anotherBackgroundChanged?: (status: { exempt?: boolean; service?: boolean }) => void;
    /** A `deviceUnlock` action done: "" when it was, else why not. */
    __anotherDeviceUnlock?: (error: string) => void;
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

export function androidShell(): AndroidShell | null {
    const shell = (globalThis as { AndroidShell?: Partial<AndroidShell> }).AndroidShell;
    return shell && typeof shell.pushStatus === 'function' ? (shell as AndroidShell) : null;
}

/** The shell with its call surface, or null: a browser, the desktop, an older Android shell. */
export function callShell(shell: AndroidShell | null = androidShell()): AndroidCallShell | null {
    if (!shell) return null;
    const has = ['callAccepted', 'callSpeaker', 'callAudioRoute', 'takeCallOpen', 'requestCallPermissions', 'callsFullScreenAllowed', 'requestFullScreenCalls'] as const;
    return has.every((m) => typeof shell[m] === 'function') ? (shell as AndroidCallShell) : null;
}

export function androidCallbacks(): AndroidCallbacks {
    return globalThis as AndroidCallbacks;
}
