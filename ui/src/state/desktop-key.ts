import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidShell } from './android-shell.js';
import { cancelled, storageControl } from './storage.js';
import { t } from '../i18n/index.js';

/**
 * The message store's device key in the desktop app: 32 bytes the shell keeps
 * in the platform's credential store (src-tauri/src/device_keyring.rs),
 * handed to `storage set_device_key` when the store is encrypted and to
 * `storage unlock -key` at start, before the passphrase is asked for.
 * libtacky keeps no OS keyring, so the key passes through the page, which
 * keeps no copy. The Android app's key is DeviceUnlock.kt's; a browser has
 * none.
 *
 * Since the split-vault design (2026-10-20) that key is K1 and opens the
 * call tier only (`storage status` answers `call`): accounts.db, so an app
 * started hidden in the tray can still take a call before anybody is at it.
 * The messages open with K2, the presence key the shell keeps behind the
 * platform's own prompt (src-tauri/src/presence_keyring.rs: the Secure
 * Enclave and Touch ID, Windows Hello, or on Linux the keyring with no
 * hardware behind it, which the gate and Preferences say). `unlockOnce` is
 * K1 at start; `unlockMainOnce` is the gate's prompt for K2; `migrate`
 * splits a store from before the split, on the first unlock by the person.
 */

/** Where the presence key lives here (`presence_key_probe`). */
export type PresenceKind = 'secure-enclave' | 'keychain-acl' | 'windows-hello' | 'secret-service' | 'none';

export interface PresenceProbe {
    /** A presence key can be made and kept here. */
    available: boolean;
    /** Hardware holds it to the person (the enclave, Hello's TPM key). */
    hardware: boolean;
    kind: PresenceKind;
}

const NO_PRESENCE: PresenceProbe = { available: false, hardware: false, kind: 'none' };

function presenceProbe(v: unknown): PresenceProbe {
    if (!v || typeof v !== 'object') return NO_PRESENCE;
    const o = v as Record<string, unknown>;
    const kinds: PresenceKind[] = ['secure-enclave', 'keychain-acl', 'windows-hello', 'secret-service', 'none'];
    const kind = kinds.includes(o.kind as PresenceKind) ? (o.kind as PresenceKind) : 'none';
    return { available: o.available === true, hardware: o.hardware === true, kind };
}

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
    #presence: PresenceProbe | null = null;
    #mainTrying = false;
    #mainError = '';
    #migrating = false;

    /** `load` null: not the desktop app, nothing is ever kept. */
    constructor(store: Store, load: (() => Promise<Invoke>) | null = inDesktopApp() ? tauriInvoke : null) {
        super();
        this.#store = store;
        this.#load = load;
    }

    #call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
        if (!this.#load) return Promise.reject(new Error('no desktop app'));
        this.#invoke ??= this.#load();
        return this.#invoke.then((i) => (args ? i<T>(cmd, args) : i<T>(cmd)));
    }

    /** This page runs in the desktop app, where the keys are kept. */
    get present(): boolean {
        return !!this.#load;
    }

    /** The presence key's probe as last answered; null until asked. */
    get presence(): PresenceProbe | null {
        return this.#load ? this.#presence : NO_PRESENCE;
    }

    /** The gate's prompt for the presence key is out. */
    get mainTrying(): boolean {
        return this.#mainTrying;
    }

    /** Why the presence key did not open the messages, '' when it did or was cancelled. */
    get mainError(): string {
        return this.#mainError;
    }

    /** The split of a store from before it is running (a staged re-encryption of every account's store). */
    get migrating(): boolean {
        return this.#migrating;
    }

    /** Ask the shell where the presence key lives (once; the answer is kept). Never prompts. */
    async probePresence(): Promise<PresenceProbe> {
        if (!this.#load) return NO_PRESENCE;
        if (this.#presence) return this.#presence;
        let p = NO_PRESENCE;
        try {
            p = presenceProbe(await this.#call<unknown>('presence_key_probe'));
        } catch {
            p = NO_PRESENCE;
        }
        this.#presence = p;
        this.changed();
        return p;
    }

    /** A new presence key after the person's proof, kept by the shell and answered (base64). Rejects with `cancelled` on a cancel. */
    createPresence(reason: string): Promise<string> {
        return this.#call<string>('presence_key_create', { reason });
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

    /** Forget the kept keys, the device key and the presence key; nothing kept is fine. */
    async forget(): Promise<void> {
        if (!this.#load) return;
        await this.#call('device_key_delete').catch(() => undefined);
        await this.#call('presence_key_delete').catch(() => undefined);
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
        // A store from before the split, with this key's slot, on a computer
        // that can keep a presence key: held behind the gate from before it
        // opens, so the gate splits it (`migrate`, the person's prompt)
        // before any chat is drawn.
        const control = storageControl(this.#store);
        await control.readSlots();
        if (!control.split && control.slots.includes('device') && (await this.probePresence()).available) control.hold();
        try {
            await this.#store.api.storageUnlockWithKey(key);
        } catch (err) {
            control.release();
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

    /**
     * The gate's prompt for the messages: the presence key from the shell
     * (Touch ID, Windows Hello; none on Linux), then `storage unlock
     * {mainKey}` from `call`, or `{key, mainKey}` from a store still locked.
     * Resolves whether the messages opened. A cancel leaves the store in
     * `call` and the gate up without a word, its Unlock button asking again;
     * a key that is gone (a Hello reset, a new Mac) or refused says so, and
     * the gate asks for the recovery key instead.
     */
    async unlockMainOnce(reason: string): Promise<boolean> {
        if (!this.#load || this.#mainTrying) return false;
        this.#mainTrying = true;
        this.#mainError = '';
        this.changed();
        const fail = (text: string, why: unknown) => {
            console.warn('anotherim: the presence key did not open the messages', errorText(why));
            this.#mainError = text;
            this.#mainTrying = false;
            this.changed();
            return false;
        };
        let mainKey: string | null;
        try {
            mainKey = await this.#call<string | null>('presence_key_read', { reason });
        } catch (err) {
            if (cancelled(errorText(err))) {
                this.#mainTrying = false;
                this.changed();
                return false;
            }
            return fail(t('This device could not open your messages. Enter your recovery key.'), err);
        }
        if (!mainKey) return fail(t('This device no longer has the key that opens your messages. Enter your recovery key.'), 'none kept');
        try {
            if (this.#store.state.storageStatus === 'locked') {
                const key = await this.#call<string | null>('device_key_read').catch(() => null);
                if (!key) return fail(t('This device could not open your messages. Enter your recovery key.'), 'no device key');
                await this.#store.api.storageUnlockWithKey(key, mainKey);
            } else {
                await this.#store.api.storageUnlockMain({ mainKey });
            }
        } catch (err) {
            return fail(t('This device could not open your messages. Enter your recovery key.'), err);
        }
        await this.#store.recheckStorage().catch(() => undefined);
        this.#mainTrying = false;
        this.changed();
        return true;
    }

    /**
     * Split an open store from before the split (held behind the gate by
     * `unlockOnce`, or by the gate around a passphrase unlock): a new
     * presence key after the person's prompt, then `storage split {mainKey}`
     * (and the passphrase, when the person just typed it, as the main
     * keyring's passphrase slot too), then the gate lets go or asks for the
     * recovery key once. A cancel keeps the gate held for Unlock to ask
     * again; a failure lets the person in on the unsplit store, which is
     * tried again at the next start.
     */
    async migrate(reason: string, passphrase = ''): Promise<boolean> {
        if (!this.#load || this.#mainTrying) return false;
        const control = storageControl(this.#store);
        this.#mainTrying = true;
        this.#mainError = '';
        this.changed();
        let mainKey: string;
        try {
            mainKey = await this.createPresence(reason);
        } catch (err) {
            this.#mainTrying = false;
            if (!cancelled(errorText(err))) {
                console.warn('anotherim: no presence key; the store opens unsplit', errorText(err));
                control.release();
            }
            this.changed();
            return false;
        }
        this.#migrating = true;
        this.changed();
        try {
            await this.#store.api.storageSplit(passphrase ? { passphrase, mainKey } : { mainKey });
        } catch (err) {
            console.warn('anotherim: the store was not split; it opens as it was', errorText(err));
            this.#migrating = false;
            this.#mainTrying = false;
            this.changed();
            control.release();
            return false;
        }
        this.#migrating = false;
        this.#mainTrying = false;
        this.changed();
        await control.afterSplit();
        return true;
    }
}

export function desktopKey(store: Store, load?: (() => Promise<Invoke>) | null): DesktopKey {
    return store.feature('desktop-key', (s) => new DesktopKey(s, load));
}
