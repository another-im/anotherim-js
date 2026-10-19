import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { androidCallbacks, androidShell, type AndroidShell } from './android-shell.js';
import { desktopKey, inDesktopApp } from './desktop-key.js';
import { generatePhrase } from './recovery-phrase.js';
import { appLock } from './app-lock.js';
import { t } from '../i18n/index.js';

/**
 * Encrypting the message store with a key this device holds in hardware (the
 * user, 2026-10-12): offered once at first start ("Encrypt your data": Enable
 * or Not now), after a sign-up that never met the question, and behind
 * Preferences' "Encrypt local storage…". Enable draws a recovery phrase
 * (`state/recovery-phrase.ts`), encrypts with it as the passphrase slot, adds
 * this device's key as the device slot -- Android's Keystore through
 * feat/device-unlock's `deviceUnlock('on')`, the desktop's credential store
 * (`state/desktop-key.ts`) -- and, since the split-vault design of
 * 2026-10-20, splits the store so the messages open only with the presence
 * key (Touch ID, Windows Hello, the phone's BiometricPrompt) or the phrase,
 * while the device key opens the accounts for calls -- turns the app lock on where the system has one
 * (`state/app-lock.ts`: its prompt, which is the owner's yes), and shows the
 * phrase once. Never in a browser.
 */

/** Where this device would keep the store's key. */
export type HardwareKey = 'android-keystore' | 'os-keyring' | null;

export interface OfferEnv {
    /** The Android shell, or null elsewhere. */
    android: AndroidShell | null;
    /** The desktop app (Tauri, not Android). */
    desktop: boolean;
    /** Whether the desktop app's shell found a credential store to keep the key in (`device_key_probe`). */
    desktopKeyring: boolean;
}

/** Where the key would live on this device, or null when there is no hardware key to offer. */
export function hardwareKey(env: OfferEnv): HardwareKey {
    if (env.android) return 'android-keystore';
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
        const android = androidShell();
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
     * this device's key, turn the app lock on where the system has one,
     * then show the phrase. A store that would not encrypt goes back to the
     * question with the reason; once it is encrypted the phrase is shown
     * whatever the device key or the lock did, since it may be the only way
     * in.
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
            if (key === 'android-keystore') await this.#android(phrase);
            else if (key === 'os-keyring') await this.#desktop(phrase);
        } catch (err) {
            console.warn('anotherim: the store is encrypted but the device key was not kept', errorText(err));
            this.#error = t('The store is encrypted, but this device could not keep its key: it will ask for the recovery key when it starts.');
        }
        // Asked afresh: whether the device has a lock now, not at start.
        const lock = appLock(this.#store);
        await lock.refresh().catch(() => undefined);
        if (lock.available && !lock.on && !(await lock.setOn(true))) {
            this.#error ||= t('The store is encrypted. The app lock is off: turn it on in Preferences.');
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

    /**
     * The desktop's two keys (the split-vault design, 2026-10-20): the store
     * just encrypted is split at once -- the recovery phrase as the main
     * keyring's passphrase slot, a new presence key (K2, the person's Touch
     * ID or Windows Hello here) as its device slot -- and then K1, the
     * device key that opens accounts.db for calls, is added with K2 beside
     * it. Where no presence key can be kept, or the person cancels its
     * prompt, the store keeps one tier as before; the storage gate splits it
     * at a later start.
     */
    async #desktop(phrase: string): Promise<void> {
        const dk = desktopKey(this.#store);
        let mainKey = '';
        if ((await dk.probePresence()).available) {
            try {
                mainKey = (await dk.createPresence(t('Protect your messages'))).key;
                await this.#store.api.storageSplit({ passphrase: phrase, mainKey });
            } catch (err) {
                console.warn('anotherim: the store is encrypted in one tier for now', errorText(err));
                mainKey = '';
            }
        }
        const key = await dk.create();
        await (mainKey ? this.#store.api.storageSetDeviceKey(key, mainKey) : this.#store.api.storageSetDeviceKey(key));
    }

    /**
     * The same on Android through the shell, in the order that asks once
     * (the review of 2026-10-20, finding 8): `on` first, while the store is
     * still one tier, which is K1 alone and no prompt; then
     * `deviceUnlockSplit` (one BiometricPrompt for the presence key, then
     * `storage split {passphrase, mainKey}`, whose mainKey is the main
     * keyring's device slot by itself). The other way round, `on` over the
     * split store prompted a second time for the same key. A shell from
     * before the split only has `on`; a split cancelled or failed leaves
     * the store in one tier, which the gate splits at a later start.
     */
    async #android(phrase: string): Promise<void> {
        const shell = this.#envNow().android!;
        await this.#bridge(() => shell.deviceUnlock('on'));
        if (typeof shell.deviceUnlockSplit !== 'function') return;
        shell.deviceUnlockPrompt?.(t('Unlock another.im'), t('Your messages open only with your fingerprint, face or screen lock.'));
        try {
            await this.#bridge(() => shell.deviceUnlockSplit!(phrase));
        } catch (err) {
            console.warn('anotherim: the store is encrypted in one tier for now', errorText(err));
        }
    }

    /** One "unlock with this device" action through the Android bridge, answered by `__anotherDeviceUnlock`. */
    #bridge(ask: () => void): Promise<void> {
        return new Promise<void>((resolve, reject) => {
            androidCallbacks().__anotherDeviceUnlock = (error) => {
                delete androidCallbacks().__anotherDeviceUnlock;
                if (error) reject(new Error(error));
                else resolve();
            };
            ask();
        });
    }
}

export function encryptionOffer(store: Store, env?: OfferEnv): EncryptionOffer {
    return store.feature('encryption-offer', (s) => new EncryptionOffer(s, env ?? null));
}
