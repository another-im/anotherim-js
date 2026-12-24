import type { Store } from './store.js';
import { androidShell } from './android-shell.js';
import { inDesktopApp } from './desktop-key.js';

/**
 * Screenshot protection: '1' on, '0' off, unset off. An install whose app
 * lock (gone now) was on, with this switch never touched,
 * keeps it on (state/device-lock.ts `dropOldLockSettings`). On Android it
 * is FLAG_SECURE (MainActivity.kt `setSecure`): no screenshots, no
 * recordings, and an empty recent-apps card. On macOS it is the windows'
 * content protection (src-tauri/src/screen_protect.rs): screenshots,
 * recordings and screen sharing show the windows empty.
 */
export const SCREEN_PROTECT = 'screen_protect';

export type ScreenProtectKind = 'android' | 'macos' | null;

/** Where the switch does anything; null elsewhere (Linux, Windows, a browser). */
export function screenProtectKind(): ScreenProtectKind {
    if (androidShell()?.setSecure) return 'android';
    const ua = globalThis.navigator?.userAgent ?? '';
    if (inDesktopApp() && /Mac OS X|Macintosh/.test(ua)) return 'macos';
    return null;
}

/** The switch as it stands. */
export function screenProtected(store: Pick<Store, 'settings'>): boolean {
    return store.settings.get(SCREEN_PROTECT) === '1';
}

export function setScreenProtected(store: Store, on: boolean): void {
    store.settings.set(SCREEN_PROTECT, on ? '1' : '0');
}

/** What the switch last asked for; null before the store said. */
let asked: boolean | null = null;
/** The keypads on screen (`holdSecure`). */
let holds = 0;

/** Tell the window: the shell's flag on Android, the windows' protection on macOS. */
export function applyScreenProtect(on: boolean): void {
    asked = on;
    tell(on || holds > 0);
}

function tell(on: boolean): void {
    const shell = androidShell();
    if (shell?.setSecure) {
        shell.setSecure(on);
        return;
    }
    if (screenProtectKind() === 'macos') {
        void import('@tauri-apps/api/core').then((m) => m.invoke('screen_protect', { on })).catch(() => undefined);
    }
}

/**
 * While the PIN's keypad (views/pin-pad.ts) or OpenPGP's backup code
 * (views/openpgp-own.ts) is on screen the window is protected whatever the
 * switch says, or is set to meanwhile. The returned release puts the
 * switch's word back; before the store has told it, the flag stays until
 * the store opens and tells it.
 */
export function holdSecure(): () => void {
    if (++holds === 1) tell(true);
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        if (--holds === 0 && asked !== null) tell(asked);
    };
}
