import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidShell } from './android-shell.js';
import { t } from '../i18n/index.js';

/**
 * The message store's device key on the desktop (the user, 2026-10-12): 32
 * bytes the shell keeps in the platform's credential store (Secret Service,
 * the Keychain, the Credential Manager: src-tauri/src/device_keyring.rs)
 * and libtacky takes as the store's `device` slot. libtacky keeps no OS
 * keyring of its own, so the key passes through the page: the shell answers
 * it, the page hands it to `storage set_device_key` or `storage unlock -key`
 * and keeps no copy.
 *
 * - `available` (`device_key_probe`): whether there is a credential store,
 *   which decides whether the first start offers to encrypt the store;
 * - `create` (`device_key_create`): a new key, kept and answered;
 * - `unlockOnce`: at start, a locked store with a kept key is opened with
 *   it before the passphrase is asked for; a key the store refuses leaves
 *   the gate to ask, saying why;
 * - `forget` (`device_key_delete`).
 *
 * Only in the desktop app: the Android app keeps its key behind the
 * Keystore (DeviceUnlock.kt), and a browser has no credential store.
 */

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

async function tauriInvoke(): Promise<Invoke> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke as Invoke;
}

/** Whether this page runs in the desktop app (Tauri, not the Android shell). */
export function inDesktopApp(): boolean {
    return '__TAURI_INTERNALS__' in globalThis && !androidShell();
}

export class DesktopKey extends Observable {
    #store: Store;
    #load: (() => Promise<Invoke>) | null;
    #invoke: Promise<Invoke> | null = null;
    #available: boolean | null = null;
    #tried = false;
    #trying = false;
    #error = '';

    /** `load` null: not the desktop app, nothing is ever kept. */
    constructor(store: Store, load: (() => Promise<Invoke>) | null = inDesktopApp() ? tauriInvoke : null) {
        super();
        this.#store = store;
        this.#load = load;
    }

    #call<T>(cmd: string): Promise<T> {
        if (!this.#load) return Promise.reject(new Error('no desktop app'));
        this.#invoke ??= this.#load();
        return this.#invoke.then((i) => i<T>(cmd));
    }

    /** Whether there is a credential store; null until asked. */
    get available(): boolean | null {
        return this.#load ? this.#available : false;
    }

    /** The start's attempt with the kept key is out. */
    get trying(): boolean {
        return this.#trying;
    }

    /** Why the kept key did not open the store, '' when it did or was not tried. */
    get error(): string {
        return this.#error;
    }

    /** Ask the shell whether a credential store answers (once; the answer is kept). */
    async probe(): Promise<boolean> {
        if (!this.#load) return false;
        if (this.#available !== null) return this.#available;
        let on = false;
        try {
            on = !!(await this.#call<boolean>('device_key_probe'));
        } catch {
            on = false;
        }
        this.#available = on;
        this.changed();
        return on;
    }

    /** A new key, kept in the credential store and answered (base64). */
    create(): Promise<string> {
        return this.#call<string>('device_key_create');
    }

    /** Forget the kept key; nothing kept is fine. */
    async forget(): Promise<void> {
        if (this.#load) await this.#call('device_key_delete').catch(() => undefined);
    }

    /**
     * Open the locked store with the kept key, once per start. Marked
     * trying before its first wait, so the gate never draws the passphrase
     * field for a store about to open. Resolves whether it opened.
     */
    async unlockOnce(): Promise<boolean> {
        if (!this.#load || this.#tried) return false;
        this.#tried = true;
        this.#trying = true;
        this.changed();
        let key: string | null = null;
        try {
            key = await this.#call<string | null>('device_key_read');
        } catch {
            key = null;
        }
        if (!key) {
            this.#trying = false;
            this.changed();
            return false;
        }
        try {
            await this.#store.api.storageUnlockWithKey(key);
        } catch (err) {
            this.#trying = false;
            this.#error = t('This device could not open the store. Enter your passphrase.');
            console.warn('anotherim: the kept device key did not open the store', errorText(err));
            this.changed();
            return false;
        }
        await this.#store.recheckStorage().catch(() => undefined);
        this.#trying = false;
        this.changed();
        return true;
    }
}

export function desktopKey(store: Store, load?: (() => Promise<Invoke>) | null): DesktopKey {
    return store.feature('desktop-key', (s) => new DesktopKey(s, load));
}
