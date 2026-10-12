import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidShell, type AndroidShell } from './android-shell.js';
import { desktopKey, inDesktopApp } from './desktop-key.js';
import { generatePhrase } from './recovery-phrase.js';
import { t } from '../i18n/index.js';

/**
 * Encrypting the message store with a key this device's hardware holds (the
 * user, 2026-10-12): offered once at first start where there is such a key,
 * with *Enable* (recommended) and *Not now*, and the same run behind
 * Preferences' "Encrypt local storage…" there. All of the rule is here,
 * apart from the drawing (`views/encryption-offer.ts`), so it is tested on
 * its own.
 *
 * *Enable* draws a recovery phrase (`state/recovery-phrase.ts`, 150 bits)
 * rather than asking the person to invent a passphrase, encrypts the store
 * with it as the passphrase slot (`storage encrypt -passphrase`, which every
 * libtacky takes), adds this device's key as the `device` slot, and shows
 * the phrase once ("Write down your recovery phrase", Copy, "I have written
 * it down"): it opens the store if this device's key is lost. From then on
 * the device opens the store by itself. The full recovery process comes
 * later.
 *
 * Where the hardware key is:
 *
 * - **Android**: the Keystore, through "unlock with this device"
 *   (feat/device-unlock: DeviceUnlock.kt and the bridge's
 *   `deviceUnlockSaved` and `deviceUnlock(on|off|open)`, answered as
 *   `__anotherDeviceUnlock(error)`), read when asked, so nothing is offered
 *   before that bridge is there, nor when the optional `deviceKeyHardware`
 *   says there is no hardware key. `deviceUnlock('on')` adds the slot.
 * - **the desktop**: the platform's credential store, kept by the shell
 *   (`state/desktop-key.ts` over src-tauri/src/device_keyring.rs: Secret
 *   Service, the Keychain, the Credential Manager), offered when the shell's
 *   probe finds one; `storage set_device_key` adds the slot, and the
 *   storage gate opens the store with it at start.
 * - **a browser tab**: never; its storage is the browser's.
 *
 * Asked once at first start: the answer is kept in this browser's storage
 * (the app's webview has its own), and an install that has accounts, or a
 * store that is not plaintext, is not asked there. A sign-up that got past
 * the first screen without the question (a registration link opening the
 * add-account sheet) is asked right after (`dueAfterSignUp`).
 */

/** Where this device would keep the store's key. */
export type HardwareKey = 'android-keystore' | 'os-keyring' | null;

/** The bridge methods of "unlock with this device" (feat/device-unlock), and the optional hardware probe. */
export interface DeviceUnlockBridge {
    deviceUnlockSaved?(): boolean;
    deviceUnlock?(action: 'on' | 'off' | 'open'): void;
    /** False when the phone has no hardware-backed Keystore. Optional: absent means it has one. */
    deviceKeyHardware?(): boolean;
}

export interface OfferEnv {
    /** The Android shell, or null elsewhere. */
    android: (AndroidShell & DeviceUnlockBridge) | null;
    /** The desktop app (Tauri, not Android). */
    desktop: boolean;
    /** Whether the desktop app's shell found a credential store to keep the key in (`device_key_probe`). */
    desktopKeyring: boolean;
}

/** Where the key would live on this device, or null when there is no hardware key to offer. */
export function hardwareKey(env: OfferEnv): HardwareKey {
    const a = env.android;
    if (a) {
        if (typeof a.deviceUnlock !== 'function' || typeof a.deviceUnlockSaved !== 'function') return null;
        if (typeof a.deviceKeyHardware === 'function' && !a.deviceKeyHardware()) return null;
        return 'android-keystore';
    }
    if (env.desktop && env.desktopKeyring) return 'os-keyring';
    return null;
}

export interface OfferInput {
    key: HardwareKey;
    /** `storage status`: only a plaintext store is offered encryption. */
    storageStatus: string;
    accountsKnown: boolean;
    accounts: number;
    /** Answered before (Enable or Not now). */
    answered: boolean;
}

/** Whether the first start asks: a hardware key, a fresh plaintext store with no accounts, never answered. */
export function shouldOffer(i: OfferInput): boolean {
    return i.key !== null && i.storageStatus === 'plaintext' && i.accountsKnown && i.accounts === 0 && !i.answered;
}

/** Whether a sign-up that never met the question asks it now: a hardware key, still plaintext, never answered. */
export function dueAfterSignUp(i: Omit<OfferInput, 'accounts' | 'accountsKnown'>): boolean {
    return i.key !== null && i.storageStatus === 'plaintext' && !i.answered;
}

const KEY = 'anotherim.encryption-offer';

function readAnswered(): boolean {
    try {
        return !!localStorage.getItem(KEY);
    } catch {
        return false;
    }
}

function writeAnswered(v: 'enabled' | 'later'): void {
    try {
        localStorage.setItem(KEY, v);
    } catch {
        // Storage blocked: asked again next start, which is harmless.
    }
}

/** The run: asked, enabling (encrypting and keeping the key), the phrase shown, done. */
export type OfferStage = 'ask' | 'enabling' | 'phrase' | 'done';

export class EncryptionOffer extends Observable {
    #store: Store;
    /** The device as given (a test's), else read afresh each time: the shell's bridge may come after the page. */
    #env: OfferEnv | null;
    /** Answered here, this run (the storage may be blocked); the stored answer is read each time. */
    #answered = false;
    #stage: OfferStage = 'ask';
    #error = '';
    #phrase = '';

    constructor(store: Store, env: OfferEnv | null = null) {
        super();
        this.#store = store;
        this.#env = env;
        if (!env && inDesktopApp()) {
            // The credential store is asked once; the offer shows when it answers.
            const key = desktopKey(store);
            key.subscribe(() => this.changed());
            void key.probe();
        }
    }

    #envNow(): OfferEnv {
        if (this.#env) return this.#env;
        const android = androidShell() as (AndroidShell & DeviceUnlockBridge) | null;
        const desktop = !android && inDesktopApp();
        return { android, desktop, desktopKeyring: desktop && desktopKey(this.#store).available === true };
    }

    get key(): HardwareKey {
        return hardwareKey(this.#envNow());
    }

    /** Whether the first start's question is up now (or its run, once started). */
    get visible(): boolean {
        if (this.#stage === 'enabling' || this.#stage === 'phrase') return true;
        const s = this.#store.state;
        return shouldOffer({
            key: this.key,
            storageStatus: s.storageStatus,
            accountsKnown: s.accountsKnown,
            accounts: s.accounts.length,
            answered: this.#answered || readAnswered(),
        });
    }

    /** Whether a new account's sign-up should be followed by the question. */
    get dueAfterSignUp(): boolean {
        return dueAfterSignUp({ key: this.key, storageStatus: this.#store.state.storageStatus, answered: this.#answered || readAnswered() });
    }

    get stage(): OfferStage {
        return this.#stage;
    }

    /** Why the last step did not go as asked, '' when it did. */
    get error(): string {
        return this.#error;
    }

    /** The recovery phrase while it is shown, '' otherwise. */
    get phrase(): string {
        return this.#phrase;
    }

    /** "Not now": not asked again. */
    later(): void {
        this.#answered = true;
        writeAnswered('later');
        this.changed();
    }

    /**
     * "Enable": draw the recovery phrase, encrypt the store with it, add
     * this device's key, then show the phrase. A store that would not
     * encrypt goes back to the question with the reason; once it is
     * encrypted the phrase is shown whatever the device key did, since it
     * may be the only way in.
     */
    async enable(): Promise<void> {
        if (this.#stage === 'enabling' || this.#stage === 'phrase') return;
        const key = this.key;
        this.#stage = 'enabling';
        this.#error = '';
        this.changed();
        const phrase = generatePhrase();
        try {
            await this.#store.api.storageEncrypt(phrase);
        } catch (err) {
            this.#stage = 'ask';
            this.#error = errorText(err);
            this.changed();
            await this.#store.recheckStorage().catch(() => undefined);
            return;
        }
        this.#answered = true;
        writeAnswered('enabled');
        try {
            if (key === 'android-keystore') await this.#device('on');
            else if (key === 'os-keyring') await this.#store.api.storageSetDeviceKey(await desktopKey(this.#store).create());
        } catch (err) {
            console.warn('anotherim: the store is encrypted but the device key was not kept', errorText(err));
            this.#error = t('The store is encrypted, but this device could not keep its key: it will ask for the recovery phrase when it starts.');
        }
        this.#phrase = phrase;
        this.#stage = 'phrase';
        this.changed();
    }

    /** "I have written it down", then Continue: the phrase is forgotten here. */
    confirmPhrase(): void {
        if (this.#stage !== 'phrase') return;
        this.#phrase = '';
        this.#stage = 'done';
        this.changed();
        void this.#store.recheckStorage().catch(() => undefined);
    }

    /** One "unlock with this device" action through the Android bridge. */
    #device(action: 'on'): Promise<void> {
        const shell = this.#envNow().android!;
        const callbacks = globalThis as unknown as { __anotherDeviceUnlock?: (error: string) => void };
        return new Promise<void>((resolve, reject) => {
            callbacks.__anotherDeviceUnlock = (error) => {
                delete callbacks.__anotherDeviceUnlock;
                if (error) reject(new Error(error));
                else resolve();
            };
            shell.deviceUnlock!(action);
        });
    }
}

export function encryptionOffer(store: Store, env?: OfferEnv): EncryptionOffer {
    return store.feature('encryption-offer', (s) => new EncryptionOffer(s, env ?? null));
}
