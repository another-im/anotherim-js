import type { Store } from './store.js';
import { androidShell, confirmPresence, type PresenceAnswer } from './android-shell.js';
import { desktopKey } from './desktop-key.js';
import { settingsGate } from './settings-gate.js';

/** How the person at the device is asked whether it is them: a test's stand-in, else `confirmOwner`. */
export type OwnerCheck = (title: string, subtitle: string) => Promise<PresenceAnswer>;

/**
 * "Is it you?", asked before something the person holding the unlocked
 * device should not be able to do alone: showing a code that signs the
 * account in on another device (`account link_device`), and letting another
 * device fetch the encrypted history (`history allow`).
 *
 * The device's own unlock, no password of ours: on Android the system's
 * prompt, a fingerprint or the screen lock (PresenceCheck.kt,
 * `confirmPresence`); on a Mac and on Windows the presence key's prompt,
 * Touch ID or Windows Hello (`DesktopKey.confirmPresence`). `yes` where
 * there is nothing to ask: a browser, Linux, a phone with no secure lock
 * screen, a Windows without Hello. With the app's PIN set (Android) it is
 * Settings' gate instead (state/settings-gate.ts): the PIN, or the
 * fingerprint beside it; passed already, nothing is asked twice.
 */
export async function confirmOwner(store: Store, title: string, subtitle: string): Promise<PresenceAnswer> {
    const gate = settingsGate(store);
    if (gate.needed) return (await gate.ask()) ? 'yes' : 'no';
    if (androidShell()) return confirmPresence(title, subtitle);
    return desktopKey(store).confirmPresence(title);
}
