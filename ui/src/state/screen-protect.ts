import type { Store } from './store.js';
import { androidShell } from './android-shell.js';
import { inDesktopApp } from './desktop-key.js';

/**
 * Screenshot protection: '1' on, '0' off, unset following the app lock (on
 * while the lock is, as it was before the switch of its own). On Android it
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

/** The switch as it stands, given whether the app lock guards the app. */
export function screenProtected(store: Store, lockActive: boolean): boolean {
    const v = store.settings.get(SCREEN_PROTECT);
    return v === '' ? lockActive : v === '1';
}

export function setScreenProtected(store: Store, on: boolean): void {
    store.settings.set(SCREEN_PROTECT, on ? '1' : '0');
}

/** Tell the window: the shell's flag on Android, the windows' protection on macOS. */
export function applyScreenProtect(on: boolean): void {
    const shell = androidShell();
    if (shell?.setSecure) {
        shell.setSecure(on);
        return;
    }
    if (screenProtectKind() === 'macos') {
        void import('@tauri-apps/api/core').then((m) => m.invoke('screen_protect', { on })).catch(() => undefined);
    }
}
