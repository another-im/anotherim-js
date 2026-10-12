import { androidCallbacks, androidShell } from './android-shell.js';
import { inDesktopApp } from './desktop-key.js';

/**
 * The system's own "confirm it's you", which the app lock asks for instead
 * of a PIN of its own (the user, 2026-10-12: "we want to avoid entrying PIN
 * ourself because this way attakcers can steal the db and brute the pin"):
 * the phone's screen lock on Android (ScreenLock.kt), Windows Hello, and on
 * macOS Touch ID or the login password (src-tauri/src/system_lock.rs). The
 * system counts the tries and makes the waits; the app keeps no secret to
 * check, so nothing in the store can be guessed against.
 *
 * Linux and a browser have none: polkit needs an action file the Flatpak
 * and the AppImage cannot install, and a page has no such prompt. There the
 * app has no lock; the session's screen lock covers it.
 */

/** Which system's lock this is, for the words; null where there is none. */
export type SystemLockKind = 'android' | 'windows' | 'macos' | null;

/** `ask`'s answer: '' when it was the owner, `cancelled` when they backed out, else why not. */
export type SystemLockAnswer = string;

export interface SystemLock {
    readonly kind: SystemLockKind;
    /** Whether the system has a lock to ask for now (a phone with no screen lock has none). */
    available(): Promise<boolean>;
    ask(reason: string): Promise<SystemLockAnswer>;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function desktopKind(): SystemLockKind {
    const ua = globalThis.navigator?.userAgent ?? '';
    if (/Windows/.test(ua)) return 'windows';
    if (/Mac OS X|Macintosh/.test(ua)) return 'macos';
    return null;
}

function androidLock(): SystemLock | null {
    const shell = androidShell();
    if (!shell?.screenLockAvailable || !shell.screenLockAsk) return null;
    return {
        kind: 'android',
        available: async () => {
            try {
                return !!shell.screenLockAvailable!();
            } catch {
                return false;
            }
        },
        ask: (reason) =>
            new Promise<string>((resolve) => {
                androidCallbacks().__anotherScreenLock = (answer) => {
                    delete androidCallbacks().__anotherScreenLock;
                    resolve(answer);
                };
                shell.screenLockAsk!('another.im', reason);
            }),
    };
}

function desktopLock(): SystemLock | null {
    const kind = desktopKind();
    if (!kind || !inDesktopApp()) return null;
    let invoke: Promise<Invoke> | null = null;
    const call = <T>(cmd: string, args?: Record<string, unknown>) => {
        invoke ??= import('@tauri-apps/api/core').then((m) => m.invoke as Invoke);
        return invoke.then((i) => i<T>(cmd, args));
    };
    return {
        kind,
        available: () => call<boolean>('system_lock_available').then((v) => !!v, () => false),
        ask: (reason) => call<string>('system_lock_ask', { reason }).catch((err) => `error:${String(err)}`),
    };
}

/** This device's system lock, or null where there is none to call. */
export function systemLock(): SystemLock | null {
    return androidLock() ?? desktopLock();
}
