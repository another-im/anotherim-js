import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidShell, type AndroidShell } from './android-shell.js';

/**
 * The first start's offer to encrypt the message store (the user,
 * 2026-10-12): where this device can hold the store's key in hardware, a
 * fresh install is asked once, before the first sign-in, with *Enable*
 * (recommended) and *Not now*. All of the rule is here, apart from the
 * drawing (`views/encryption-offer.ts`), so it is tested on its own.
 *
 * Where the hardware key is:
 *
 * - **Android**: the Keystore, through "unlock with this device"
 *   (feat/device-unlock: DeviceUnlock.kt and the bridge's
 *   `deviceUnlockSaved` and `deviceUnlock(on|off|open)`, answered as
 *   `__anotherDeviceUnlock(error)`). Offered only when the shell has that
 *   bridge, and not when it reports no hardware key (`deviceKeyHardware`,
 *   optional: a shell without it has the Keystore, as every Android since 6
 *   does). libtacky 1.0.0-beta6 encrypts with a passphrase or PIN as the
 *   first slot, so *Enable* asks for a passphrase (the way back if the
 *   phone's key is ever lost), encrypts with it and then adds the device
 *   slot: from then on the phone opens the store by itself.
 *   From libtacky 1.0.0-beta7 `storage encrypt -key` makes a device key the
 *   first and only slot; a bridge action that encrypts with the Keystore's
 *   key alone would let *Enable* skip the passphrase, and is the shell's
 *   to add.
 * - **the desktop**: the OS keyring, only when libtacky exposes one
 *   (`desktopKeyring`). It does not, beta7 included: tacky-keyring is the
 *   `.keys` file vault, and keeping the 32 bytes in Secret Service,
 *   Keychain or Credential Manager is left to the host
 *   (/data/another-im/oauth-ejabberd-findings.md), so the desktop is not
 *   asked.
 * - **a browser tab**: never; its storage is the browser's.
 *
 * Asked once: the answer is kept in this browser's storage (the app's
 * webview has its own), and an install that has accounts, or a store that
 * is not plaintext, is never asked.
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
    /** The desktop shell (Tauri, not Android). */
    desktop: boolean;
    /** Whether libtacky can keep the store's key in the OS keyring (none at beta6). */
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

/**
 * Whether libtacky keeps a store key in the OS keyring. It does not
 * (1.0.0-beta6, nor feat/oauth-ejabberd's beta7: the host would keep it);
 * should it, this is where it is read, and the desktop is offered the same
 * prompt.
 */
export function desktopKeyring(): boolean {
    return false;
}

export function defaultEnv(): OfferEnv {
    const android = androidShell() as (AndroidShell & DeviceUnlockBridge) | null;
    return { android, desktop: !android && '__TAURI_INTERNALS__' in globalThis, desktopKeyring: desktopKeyring() };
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

/** The offer's run: asked, the passphrase, enabling, done. */
export type OfferStage = 'ask' | 'passphrase' | 'enabling' | 'done';

export class EncryptionOffer extends Observable {
    #store: Store;
    /** The device as given (a test's), else read afresh each time it is asked: the shell's bridge may come after the page. */
    #env: OfferEnv | null;
    #answered = readAnswered();
    #stage: OfferStage = 'ask';
    #error = '';

    constructor(store: Store, env: OfferEnv | null = null) {
        super();
        this.#store = store;
        this.#env = env;
    }

    get key(): HardwareKey {
        return hardwareKey(this.#env ?? defaultEnv());
    }

    /** Whether the prompt is up now. */
    get visible(): boolean {
        const s = this.#store.state;
        if (this.#stage === 'enabling') return true;
        return shouldOffer({
            key: this.key,
            storageStatus: s.storageStatus,
            accountsKnown: s.accountsKnown,
            accounts: s.accounts.length,
            answered: this.#answered,
        });
    }

    get stage(): OfferStage {
        return this.#stage;
    }

    get error(): string {
        return this.#error;
    }

    /** "Enable": on to the passphrase. */
    choose(): void {
        this.#error = '';
        this.#stage = 'passphrase';
        this.changed();
    }

    /** Back from the passphrase to the question. */
    back(): void {
        if (this.#stage !== 'passphrase') return;
        this.#stage = 'ask';
        this.#error = '';
        this.changed();
    }

    /** "Not now": not asked again. */
    later(): void {
        this.#answered = true;
        writeAnswered('later');
        this.changed();
    }

    /** Encrypt with the passphrase, then hand the key to the hardware. */
    async enable(passphrase: string): Promise<void> {
        if (this.#stage === 'enabling' || !passphrase) return;
        this.#stage = 'enabling';
        this.#error = '';
        this.changed();
        try {
            await this.#store.api.storageEncrypt(passphrase);
            if (this.key === 'android-keystore') await this.#device('on');
        } catch (err) {
            this.#stage = 'passphrase';
            this.#error = errorText(err);
            this.changed();
            await this.#store.recheckStorage().catch(() => undefined);
            return;
        }
        this.#answered = true;
        writeAnswered('enabled');
        this.#stage = 'done';
        this.changed();
        await this.#store.recheckStorage().catch(() => undefined);
    }

    /** One "unlock with this device" action through the Android bridge. */
    #device(action: 'on'): Promise<void> {
        const shell = (this.#env ?? defaultEnv()).android!;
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
