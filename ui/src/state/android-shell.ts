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
    // -- push (the UnifiedPush connector) --
    /** JSON: `available` (a distributor is installed), `distributor`, `endpoint`, `p256dh`, `auth`, `envelope_key`. */
    pushStatus(): string;
    /** Answered through `__anotherPushEndpoint(status)`, an error as `{endpoint: '', error}`. */
    pushRegister(vapid: string): void;
    pushMap(tag: string, acc: string): void;
    pushUnregister(): void;
    // -- the log (views/sheets/log-view.ts) --
    /**
     * Write the log's text to a file in the app's cache (the earlier one
     * removed) and open it with a text viewer, or, where there is none, the
     * share sheet titled `shareTitle`. `view`, `share` or `error:<why>`.
     * Optional: a shell older than the page has none.
     */
    openLog?(text: string, shareTitle: string): string;
}

export interface AndroidCallbacks {
    __anotherNotificationPermission?: (granted: boolean) => void;
    __anotherPushEndpoint?: (status: { endpoint: string; p256dh?: string; auth?: string; envelope_key?: string; error?: string }) => void;
    __anotherActivate?: (acc: string, jid: string) => void;
}

export function androidShell(): AndroidShell | null {
    const shell = (globalThis as { AndroidShell?: Partial<AndroidShell> }).AndroidShell;
    return shell && typeof shell.pushStatus === 'function' ? (shell as AndroidShell) : null;
}

export function androidCallbacks(): AndroidCallbacks {
    return globalThis as AndroidCallbacks;
}
