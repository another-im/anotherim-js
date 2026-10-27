import type { Store } from './store.js';
import { onStoreOpen } from './store.js';
import { Observable } from './observable.js';
import { drafts } from './drafts.js';
import { attachDraftSync } from './draft-sync.js';
import { androidCallbacks } from './android-shell.js';
import { inDesktopApp } from './desktop-key.js';
import { keepNoticeContext } from './notice-context.js';
import { SCREEN_PROTECT, applyScreenProtect, screenProtectKind, screenProtected } from './screen-protect.js';

/**
 * The messages lock with the device (the user, 2026-10-25: "cold start -
 * fingerprint", then "When the app starts - its required. When the phone
 * locks - I guess it's required too"). There is no app lock of the page's
 * own any more, on any platform: what keeps the messages from someone at
 * an unlocked app is the store's main tier (the split vault of 2026-10-20),
 * whose key K2 the platform releases only to the person -- BiometricPrompt
 * on Android (PresenceUnlock.kt), Touch ID on a Mac and Windows Hello on
 * Windows (src-tauri/src/presence_keyring.rs) -- and which the storage gate
 * asks for at every start (views/storage-gate.ts).
 *
 * Where the platform says the device locked -- the phone's screen going
 * off over a secure keyguard (DeviceLock.kt; a minute later, so an unlock
 * within it asks nothing more, the user, 2026-10-27), the Mac's screen lock and
 * Windows' session lock (src-tauri/src/device_lock.rs) -- the shell itself
 * asks libtacky to close the main tier (`storage close_main`): the stores
 * of the messages are shut and K2 dropped, the accounts stay connected in
 * the call tier, so calls still ring, and what arrives meanwhile is kept
 * sealed for the main tier (libtacky's call-tier inbox) and filed when it
 * opens again. The shell does it, not the page: Android's WebView runs no
 * script in the background. Linux has no presence key to drop (its K2 is a
 * keyring entry that needs nobody), so there the messages open once at
 * start and stay open.
 *
 * Here, the page's half:
 *
 * - `storage <Locked> -reason main`: the page reloads, so nothing the
 *   messages put in its memory outlives the tier (the store's state, the
 *   rendered chats). The reloaded page finds the store in `call` and the
 *   gate up; the gate asks for K2 as soon as the window is in sight. Before
 *   it goes, what the notices of the locked time need from the chats --
 *   each chat's name and whether it is muted, never a message -- is kept
 *   for the reloaded page in sessionStorage (`noticeContext`), since the
 *   call tier knows addresses only.
 * - The device locked (Android's `__anotherDeviceLocked`, the desktop's
 *   `device-locked` event): `locks` counts it, so the gate puts its prompt
 *   up again at the next show even when the tier was closed already.
 * - The old app lock's settings are dropped, quietly, at the first open
 *   (`dropOldLockSettings`); screenshot protection, which followed it, is
 *   kept on where it did.
 */
export class DeviceLock extends Observable {
    #locks = 0;
    #reload: () => void;
    #store: Store;

    constructor(store: Store, reload: () => void = () => location.reload()) {
        super();
        this.#store = store;
        this.#reload = reload;
        for (const name of ['Locked', '<Locked>']) {
            store.backend.on('storage', name, (args) => {
                if (String(args.reason ?? '') !== 'main') return;
                this.#mainClosed(store);
            });
        }
        androidCallbacks().__anotherDeviceLocked = () => this.locked();
        if (inDesktopApp()) {
            void import('@tauri-apps/api/event')
                .then((m) => m.listen('device-locked', () => this.locked()))
                .catch(() => undefined);
        }
    }

    /** How many times the device locked since the page loaded: the gate's prompt is armed again at each. */
    get locks(): number {
        return this.#locks;
    }

    /**
     * The shell said the device locked. The words being typed are
     * published as each chat's draft first: the reload that follows the
     * tier's close keeps nothing of the page (the audit of 2026-10-27,
     * U12). Files in a composer's tray cannot outlive the reload.
     */
    locked(): void {
        try {
            attachDraftSync(this.#store, drafts(this.#store)).flushAll();
        } catch {
            // A store already stopped has nowhere to publish them.
        }
        this.#locks++;
        this.changed();
    }

    #mainClosed(store: Store): void {
        keepNoticeContext(store);
        // The desktop's XML console windows are windows of their own, and
        // show the stanzas of the messages: they go with the tier.
        if (inDesktopApp()) {
            void import('@tauri-apps/api/core')
                .then((m) => m.invoke('xml_console_close_all'))
                .catch(() => undefined)
                .finally(() => this.#reload());
            return;
        }
        this.#reload();
    }
}

export function deviceLock(store: Store): DeviceLock {
    return store.feature('device-lock', (s) => new DeviceLock(s));
}

/**
 * The app lock's settings (the page's own gate over the screen, 2026-10-12
 * to 2026-10-25) and the PIN that came before it: wiped where found.
 */
export const OLD_LOCK_KEYS = ['app_lock_system', 'app_lock_timeout', 'app_lock_pin', 'app_lock_biometrics', 'app_lock_failures', 'app_lock_retry_at'] as const;

/**
 * Drop the old lock's settings at an open, without a word. Screenshot
 * protection followed the lock until it was first switched: where the
 * lock was on and the switch never touched, it stays on, as it was.
 */
export async function dropOldLockSettings(store: Store): Promise<void> {
    const read = (k: string) => store.settings.read(k).catch(() => '');
    const old = await Promise.all(OLD_LOCK_KEYS.map(read));
    const screen = await read(SCREEN_PROTECT);
    if (old[0] === '1' && screen === '') store.settings.set(SCREEN_PROTECT, '1');
    OLD_LOCK_KEYS.forEach((k, i) => {
        if (old[i]) store.settings.set(k, '');
    });
}

/** Screenshot protection told to the window as the store opens and whenever it is switched. */
function watchScreenProtect(store: Store): void {
    if (!screenProtectKind()) return;
    let told: boolean | null = null;
    const apply = () => {
        const on = screenProtected(store);
        if (on === told) return;
        told = on;
        applyScreenProtect(on);
    };
    store.settings.subscribe((key) => key === SCREEN_PROTECT && apply());
    void store.settings
        .read(SCREEN_PROTECT)
        .catch(() => '')
        .then(apply);
}

onStoreOpen((store) => {
    void dropOldLockSettings(store).finally(() => watchScreenProtect(store));
});
