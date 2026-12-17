import type { Store } from './store.js';
import { rawReason } from './reason.js';
import { Observable, errorText } from './observable.js';
import { androidShell, type PresenceAnswer } from './android-shell.js';
import { cancelled, storageControl, type MainFailure } from './storage.js';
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
 * With the split vault that key is K1 and opens the
 * call tier only (`storage status` answers `call`): accounts.db, so an app
 * started hidden in the tray can still take a call before anybody is at it.
 * The messages open with K2, the presence key the shell keeps behind the
 * platform's own prompt (src-tauri/src/presence_keyring.rs: the Secure
 * Enclave and Touch ID, Windows Hello, or on Linux the keyring with no
 * hardware behind it, which the gate and Preferences say). `unlockOnce` is
 * K1 at start; `unlockMainOnce` is the gate's prompt for K2; `migrate`
 * splits a store from before the split, on the first unlock by the person.
 *
 * Encryption is on by default: a
 * plaintext store is encrypted with K1 as its only slot wherever the
 * credential store answers (`encryptStore`, run by state/storage.ts at
 * start): no passphrase and no recovery key, the sealed backup being the
 * way back to the data on another device.
 */

/** Which desktop this is, for the words Preferences says about where the key is kept. */
export type DesktopOs = 'linux' | 'macos' | 'windows';

/** The desktop as its webview names it: WebKitGTK says Linux, WKWebView Macintosh, WebView2 Windows. */
export function desktopOs(ua: string = globalThis.navigator?.userAgent ?? ''): DesktopOs {
    if (/Windows/.test(ua)) return 'windows';
    if (/Mac OS X|Macintosh/.test(ua)) return 'macos';
    return 'linux';
}

/** Where the presence key lives here (`presence_key_probe`). */
export type PresenceKind = 'secure-enclave' | 'keychain-acl' | 'windows-hello' | 'secret-service' | 'none';

export interface PresenceProbe {
    /** A presence key can be made and kept here. */
    available: boolean;
    /** Hardware holds it to the person (the enclave, Hello's TPM key). */
    hardware: boolean;
    kind: PresenceKind;
    /**
     * Windows: the presence key is the plain entry, kept when Hello was not
     * set up, and Hello is set up now (`moveUnderHello`).
     */
    movable?: boolean;
}

const NO_PRESENCE: PresenceProbe = { available: false, hardware: false, kind: 'none' };

/**
 * K2 as `presence_key_read` / `presence_key_create` answer it: the key in
 * base64 and whether a prompt stood in front of it. Only a prompted key is the person's yes; the
 * plain entry of Linux and of a Windows without Hello hands the key out to
 * anybody at the session.
 */
export interface PresenceKey {
    key: string;
    prompted: boolean;
}

function presenceKey(v: unknown): PresenceKey | null {
    if (typeof v === 'string') return v ? { key: v, prompted: false } : null;
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    return typeof o.key === 'string' && o.key ? { key: o.key, prompted: o.prompted === true } : null;
}

function presenceProbe(v: unknown): PresenceProbe {
    if (!v || typeof v !== 'object') return NO_PRESENCE;
    const o = v as Record<string, unknown>;
    const kinds: PresenceKind[] = ['secure-enclave', 'keychain-acl', 'windows-hello', 'secret-service', 'none'];
    const kind = kinds.includes(o.kind as PresenceKind) ? (o.kind as PresenceKind) : 'none';
    const p: PresenceProbe = { available: o.available === true, hardware: o.hardware === true, kind };
    if (o.movable === true) p.movable = true;
    return p;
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

/** The shell's answer to the gate's own prompt while the screen is locked (presence_keyring.rs SCREEN_LOCKED). */
export const SCREEN_LOCKED_ANSWER = 'screen-locked';

/**
 * A keyring call the page stopped waiting for (`DesktopKey.stopWaiting`, or
 * `KEYRING_WAIT_MS` gone by): a Linux keyring that is locked asks for its
 * password in a window of its own, which may never show or be found (an
 * endless "Loading…" on Plasma). The call
 * goes on in the shell; its answer, when it comes, is not used.
 */
export const KEYRING_NO_ANSWER = 'keyring-no-answer';

/** How long a keyring call runs before the gate says it waits for the keyring. */
export const KEYRING_SLOW_MS = 1500;

/** How long the gate waits for the keyring before it goes on without it (as `KEY_STORE_WAIT_MS`). */
export const KEYRING_WAIT_MS = 30_000;

/** The page stopped waiting for the keyring (`KEYRING_NO_ANSWER`). */
export function keyringNoAnswer(err: unknown): boolean {
    return rawReason(err) === KEYRING_NO_ANSWER;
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
    #creating = false;
    #mainFailure: MainFailure = '';
    #mainHeld = false;
    #migrating = false;
    #os: DesktopOs;
    /** Keyring calls out now, the wait said once one runs long, and how to stop waiting for each. */
    #out = 0;
    #slow: ReturnType<typeof setTimeout> | undefined;
    #waiting = false;
    #giveUps = new Set<() => void>();

    /** `load` null: not the desktop app, nothing is ever kept. `os`: a test's or the mock's; else the webview's. */
    constructor(store: Store, load: (() => Promise<Invoke>) | null = inDesktopApp() ? tauriInvoke : null, os: DesktopOs = desktopOs()) {
        super();
        this.#store = store;
        this.#load = load;
        this.#os = os;
    }

    /** Which desktop this is. */
    get os(): DesktopOs {
        return this.#os;
    }

    #call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
        if (!this.#load) return Promise.reject(new Error('no desktop app'));
        this.#invoke ??= this.#load();
        return this.#watch(this.#invoke.then((i) => (args ? i<T>(cmd, args) : i<T>(cmd))));
    }

    /**
     * A keyring call on Linux, watched: past `KEYRING_SLOW_MS` the gate says
     * it waits for the keyring (`waitingKeyring`) and offers to stop; past
     * `KEYRING_WAIT_MS`, or on `stopWaiting`, the call rejects with
     * `KEYRING_NO_ANSWER` and each caller goes on as after a cancel. The
     * Secret Service's unlock prompt has no time limit of its own, and the
     * shell cannot take it down. Elsewhere the platform's own dialog is
     * always in front (Touch ID, Hello, the Keychain's), so nothing is cut.
     */
    #watch<T>(call: Promise<T>): Promise<T> {
        if (this.#os !== 'linux') return call;
        if (this.#out++ === 0) {
            this.#slow = setTimeout(() => {
                this.#waiting = true;
                this.changed();
            }, KEYRING_SLOW_MS);
        }
        return new Promise<T>((resolve, reject) => {
            let done = false;
            const finish = (): boolean => {
                if (done) return false;
                done = true;
                clearTimeout(limit);
                this.#giveUps.delete(giveUp);
                if (--this.#out === 0) {
                    clearTimeout(this.#slow);
                    if (this.#waiting) {
                        this.#waiting = false;
                        this.changed();
                    }
                }
                return true;
            };
            const giveUp = () => {
                if (finish()) reject(new Error(KEYRING_NO_ANSWER));
            };
            const limit = setTimeout(giveUp, KEYRING_WAIT_MS);
            this.#giveUps.add(giveUp);
            call.then(
                (v) => {
                    if (finish()) resolve(v);
                },
                (e: unknown) => {
                    if (finish()) reject(e);
                },
            );
        });
    }

    /** A keyring call has run past `KEYRING_SLOW_MS` and is still out: the gate says it waits for the keyring. */
    get waitingKeyring(): boolean {
        return this.#waiting;
    }

    /** Stop waiting for the keyring calls out now (the gate's button): each goes on as after a cancel. */
    stopWaiting(): void {
        for (const giveUp of [...this.#giveUps]) giveUp();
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
        return storageControl(this.#store).mainFailureText(this.#mainFailure);
    }

    /** The same as a word: `failed`, `gone`, `unavailable`, or '' (storage.ts words it). */
    get mainFailure(): MainFailure {
        return this.#mainFailure;
    }

    /** The gate's own prompt was refused by the shell because the screen is locked: it waits for the unlock. */
    get mainHeld(): boolean {
        return this.#mainHeld;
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
        } catch (err) {
            // A keyring that did not answer is not one with no presence key: asked again later.
            if (keyringNoAnswer(err)) return NO_PRESENCE;
            p = NO_PRESENCE;
        }
        this.#presence = p;
        this.changed();
        return p;
    }

    /**
     * "Is it you?" before something the person at an unlocked app should
     * not do alone (state/owner-check.ts): the presence key's own prompt --
     * Touch ID or the Mac's password, Windows Hello -- and the key it hands
     * back dropped. `yes` where there is nothing to ask: not the desktop
     * app, Linux (its K2 is a keyring entry that needs nobody), a Windows
     * without Hello, or no presence key kept (a store that is not split).
     */
    async confirmPresence(reason: string): Promise<PresenceAnswer> {
        if (!this.#load || this.#os === 'linux') return 'yes';
        const p = await this.probePresence();
        if (!p.available || (this.#os === 'windows' && p.kind !== 'windows-hello')) return 'yes';
        try {
            await this.#call<unknown>('presence_key_read', { reason });
            return 'yes';
        } catch (err) {
            return cancelled(rawReason(err)) ? 'no' : 'error';
        }
    }

    /**
     * A new presence key after the person's proof, kept by the shell and
     * answered with whether it prompted. Rejects with `cancelled` on a
     * cancel. The probe is asked afresh afterwards, whatever the answer:
     * on a Mac the throwaway key of
     * the first probe may have said the enclave while `create` fell back to
     * the keychain, and the gate and Preferences must name the kind kept.
     *
     * The shell hands back the presence key this store keeps already rather
     * than making a new one over it;
     * `replace` makes a new one in its place, for the repair after the old
     * one was gone or refused (`healPresence`).
     */
    async createPresence(reason: string, replace = false): Promise<PresenceKey> {
        this.#creating = true;
        this.changed();
        try {
            const made = presenceKey(await this.#call<unknown>('presence_key_create', replace ? { reason, replace } : { reason }));
            if (!made) throw new Error('the presence key failed: no key answered');
            return made;
        } finally {
            this.#creating = false;
            this.#presence = null;
            this.changed();
            void this.probePresence();
        }
    }

    /**
     * A presence key is being made now (`createPresence`): on Windows,
     * Hello's prompt to make its key and the one to use it come one after
     * the other, which the gate says.
     */
    get creatingPresence(): boolean {
        return this.#creating;
    }

    /** Whether there is a credential store; null until asked. */
    get available(): boolean | null {
        return this.#load ? this.#available : false;
    }

    /**
     * The desktop app asked and no credential store answered (Linux with no
     * Secret Service, a Keychain that failed): the store stays plaintext
     * and Preferences offers a passphrase instead.
     */
    get missing(): boolean {
        return !!this.#load && this.#available === false;
    }

    /** The start's attempt with the kept key is out. */
    get trying(): boolean {
        return this.#trying;
    }

    /** Why the kept key did not open the store, '' when it did or was not tried. */
    get error(): string {
        return this.#error;
    }

    /**
     * Ask the shell whether a credential store answers (once; the answer is
     * kept). `again` asks afresh: a keyring that was not there at the last
     * start may be now.
     */
    async probe(again = false): Promise<boolean> {
        if (!this.#load) return false;
        if (this.#available !== null && !again) return this.#available;
        let on = false;
        try {
            on = !!(await this.#call<boolean>('device_key_probe'));
        } catch (err) {
            // Not answered is not missing: no "no keyring" warning for a locked one.
            if (keyringNoAnswer(err)) return false;
            on = false;
        }
        this.#available = on;
        this.changed();
        return on;
    }

    /**
     * This store's key from the credential store (base64): the one kept, else
     * a new one, kept. The shell never writes a new key over a kept one;
     * replacing it is `forget` first. `plain`: the store is plaintext, so an
     * entry that is no key (the empty item a keyring left when it refused an
     * earlier write) may be written over.
     */
    create(plain = false): Promise<string> {
        return plain ? this.#call<string>('device_key_create', { plain }) : this.#call<string>('device_key_create');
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
     * field for a store about to open. Resolves whether it opened. `again`:
     * the gate's Try again, after a keyring that did not answer.
     */
    async unlockOnce(again = false): Promise<boolean> {
        if (!this.#load || (this.#tried && !again) || this.#trying) return false;
        this.#tried = true;
        this.#trying = true;
        this.#error = '';
        this.changed();
        let key: string | null = null;
        try {
            key = await this.#call<string | null>('device_key_read');
        } catch (err) {
            if (keyringNoAnswer(err)) this.#error = t('The system keyring did not answer.');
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
        // Only where `storage info` says `split` at all: an older libtacky has no such field, and
        // reading its silence as "unsplit" would prompt, make a presence
        // key and fail `split` as an unknown method at every start.
        if (control.splitKnown && !control.split && control.slots.includes('device') && (await this.probePresence()).available) control.hold();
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
     * the gate asks for the passphrase where the messages have one, or
     * offers to start over where they do not.
     */
    async unlockMainOnce(reason: string, auto = false): Promise<boolean> {
        if (!this.#load || this.#mainTrying) return false;
        this.#mainTrying = true;
        this.#mainFailure = '';
        this.#mainHeld = false;
        this.changed();
        const fail = (failure: MainFailure, why: unknown) => {
            console.warn('anotherim: the presence key did not open the messages', errorText(why));
            this.#mainFailure = failure;
            this.#mainTrying = false;
            this.changed();
            return false;
        };
        let main: PresenceKey | null;
        try {
            main = presenceKey(await this.#call<unknown>('presence_key_read', auto ? { reason, auto } : { reason }));
        } catch (err) {
            const why = rawReason(err);
            if (cancelled(why) || why === SCREEN_LOCKED_ANSWER) {
                // Refused behind the lock screen: held to the unlock (`mainHeld`).
                this.#mainHeld = why === SCREEN_LOCKED_ANSWER;
                this.#mainTrying = false;
                this.changed();
                return false;
            }
            // The platform could not ask (Hello down for now, a lockout):
            // try again, never start over; a key that is gone reads as null.
            return fail('unavailable', err);
        }
        if (!main) return fail('gone', 'none kept');
        try {
            if (this.#store.state.storageStatus === 'locked') {
                const key = await this.#call<string | null>('device_key_read').catch(() => null);
                if (!key) return fail('failed', 'no device key');
                await this.#store.api.storageUnlockWithKey(key, main.key);
            } else if (this.#store.closeHeld) {
                // Lock now held back for a call: the key in hand calls it off,
                // or opens the tier again where it closed meanwhile.
                const k2 = main.key;
                await this.#store.openHeld(() => this.#store.api.storageUnlockMain({ mainKey: k2 }));
            } else {
                await this.#store.api.storageUnlockMain({ mainKey: main.key });
            }
        } catch (err) {
            return fail('failed', err);
        }
        // Opened with a plain key on Windows: under Hello where it is set up now.
        if (this.#os === 'windows' && !main.prompted) void this.moveUnderHello();
        await this.#store.recheckStorage().catch(() => undefined);
        this.#mainTrying = false;
        this.changed();
        return true;
    }

    /** `moveUnderHello` ran in this run already (asked once, whatever the answer). */
    #moveTried = false;

    /**
     * Windows: the messages just opened with the plain presence key, kept
     * because Hello was not set up when the store was split, and Hello is
     * set up now (`probe.movable`): a new presence key under Hello, after
     * its prompt, as the store's main device slot beside this device's K1,
     * and the plain one dropped (`presence_key_moved`) once the store took
     * the new one. Until then the plain one stays the one read, so nothing
     * on the way loses the messages. Once a run; a cancel or a failure is
     * a log line, asked again at the next start.
     */
    async moveUnderHello(): Promise<boolean> {
        if (!this.#load || this.#os !== 'windows' || this.#moveTried) return false;
        this.#moveTried = true;
        this.#presence = null;
        if (!(await this.probePresence()).movable) return false;
        try {
            const key = await this.#call<string | null>('device_key_read').catch(() => null);
            if (!key) return false;
            const made = presenceKey(await this.#call<unknown>('presence_key_create', { reason: t('Protect your messages'), replace: true, moving: true }));
            if (!made) return false;
            await this.#store.api.storageSetDeviceKey(key, made.key);
            await this.#call('presence_key_moved', { key: made.key });
            return true;
        } catch (err) {
            if (!cancelled(rawReason(err))) console.warn('anotherim: the presence key stays where it is; Windows Hello did not take it', errorText(err));
            return false;
        } finally {
            this.#presence = null;
            this.changed();
            void this.probePresence();
        }
    }

    /**
     * A presence key made again after the passphrase opened a split store:
     * the old one is gone or refused
     * (a Hello reset, a new Mac, a removed keychain item), so the store's
     * main device slot is written anew with a new K2 beside this device's
     * K1, and the next start asks for Touch ID or Hello again instead of the
     * passphrase. Quiet: a prompt where the platform has one, a log line
     * when anything fails, never in the person's way.
     */
    async healPresence(): Promise<boolean> {
        if (!this.#load) return false;
        try {
            if (!(await this.probePresence()).available) return false;
            const key = await this.#call<string | null>('device_key_read').catch(() => null);
            if (!key) return false;
            const main = await this.createPresence(t('Protect your messages'), true);
            await this.#store.api.storageSetDeviceKey(key, main.key);
            return true;
        } catch (err) {
            console.warn('anotherim: the presence key was not made again; the passphrase still opens the messages', errorText(err));
            return false;
        }
    }

    /**
     * Encrypt the plaintext store with this device's keys: a new K1, kept in
     * the credential store, as the store's first and only slot (`storage
     * encrypt {key}`), then -- where a presence key can be kept -- the
     * split, with a new K2 after the platform's prompt (Touch ID, Windows
     * Hello; none on Linux, where K2 is a plain keyring entry) as the main
     * keyring's only slot. No passphrase and no recovery key. Rejects when
     * the store was not encrypted; a presence key cancelled or refused
     * leaves it encrypted in one tier, which the gate splits at a later
     * start (`unlockOnce` holds it, `migrate`).
     */
    async encryptStore(): Promise<void> {
        if (!this.#load) throw new Error('no desktop app');
        let key: string;
        try {
            key = await this.create(this.#store.state.storageStatus === 'plaintext');
        } catch (err) {
            if (keyringNoAnswer(err)) throw err;
            // The keyring's own words (a D-Bus error) are for the log.
            console.warn('anotherim: the system keyring did not keep the key', errorText(err));
            throw new Error(t('The system keyring did not keep the key.'));
        }
        await this.#store.api.storageEncryptWithKey(key);
        if (!(await this.probePresence()).available) return;
        let made: PresenceKey;
        try {
            made = await this.createPresence(t('Protect your messages'));
        } catch (err) {
            if (!cancelled(rawReason(err))) console.warn('anotherim: no presence key; the store is encrypted in one tier for now', errorText(err));
            return;
        }
        this.#migrating = true;
        this.changed();
        try {
            await this.#store.api.storageSplit({ mainKey: made.key });
        } catch (err) {
            console.warn('anotherim: the store is encrypted in one tier for now', errorText(err));
            return;
        } finally {
            this.#migrating = false;
            this.changed();
        }
    }

    /** A new K1 as the device slot of the open, unsplit store beside its passphrase (a restored backup). */
    async addDeviceSlot(): Promise<void> {
        if (!this.#load || !(await this.probe())) return;
        await this.#store.api.storageSetDeviceKey(await this.create());
    }

    /**
     * Split an open store from before the split (held behind the gate by
     * `unlockOnce`, or by the gate around a passphrase unlock): a new
     * presence key after the person's prompt, then `storage split {mainKey}`
     * (and the passphrase, when the person just typed it, as the main
     * keyring's passphrase slot too), then the gate lets go. A cancel keeps
     * the gate held for Unlock to ask
     * again; a failure lets the person in on the unsplit store, which is
     * tried again at the next start.
     */
    async migrate(reason: string, passphrase = ''): Promise<boolean> {
        if (!this.#load || this.#mainTrying) return false;
        const control = storageControl(this.#store);
        this.#mainTrying = true;
        this.#mainFailure = '';
        this.changed();
        let mainKey: string;
        try {
            mainKey = (await this.createPresence(reason)).key;
        } catch (err) {
            this.#mainTrying = false;
            if (!cancelled(rawReason(err))) {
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

export function desktopKey(store: Store, load?: (() => Promise<Invoke>) | null, os?: DesktopOs): DesktopKey {
    return store.feature('desktop-key', (s) => new DesktopKey(s, load, os));
}

/**
 * After the passphrase opened a split store: where the call keyring has this device's slot and a presence
 * key can be kept here, make the presence key again, quietly -- on the
 * desktop through the shell's commands (`healPresence`), on Android
 * through the bridge's `on` (`healDevice`). The person typed the passphrase
 * because the old key was gone or refused; without this every start
 * after would ask for it again.
 */
export async function healAfterRecovery(store: Store): Promise<boolean> {
    const control = storageControl(store);
    await control.readSlots();
    if (!control.split || !control.slots.includes('device')) return false;
    const dk = desktopKey(store);
    if (dk.present && !control.deviceAvailable) return dk.healPresence();
    return control.healDevice();
}

/**
 * A stand-in for the desktop shell's key commands, for the mock build
 * (`?keyring=linux`, `macos`, `macos-keychain`, `windows`, `windows-plain`
 * or `none`, boot.ts): the keys kept in memory, the platform's presence key
 * as its probe would answer, so the gate and Preferences can be worked on,
 * and smoke-checked, outside the desktop app. `noanswer` is a Linux keyring
 * that never answers (the shell's `keyring-no-answer`, a Secret Service
 * that is not running); `slow` one that answers each key command after
 * 2.5 s, as one waiting behind its own unlock window does.
 */
export function mockDesktopKeyShell(kind: string): { load: () => Promise<Invoke>; os: DesktopOs } {
    const os: DesktopOs = kind.startsWith('macos') ? 'macos' : kind.startsWith('windows') ? 'windows' : 'linux';
    const probes: Record<string, PresenceProbe> = {
        linux: { available: true, hardware: false, kind: 'secret-service' },
        macos: { available: true, hardware: true, kind: 'secure-enclave' },
        'macos-keychain': { available: true, hardware: false, kind: 'keychain-acl' },
        windows: { available: true, hardware: true, kind: 'windows-hello' },
        'windows-plain': { available: true, hardware: false, kind: 'secret-service' },
    };
    const presence = probes[kind] ?? NO_PRESENCE;
    const keyring = kind !== 'none';
    const noAnswer = kind === 'noanswer';
    const slow = kind === 'slow';
    const prompted = presence.hardware || presence.kind === 'keychain-acl';
    const kept: Record<string, string | null> = { k1: null, k2: null };
    const fresh = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const invoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
        if (noAnswer && /^device_key_(create|read)$/.test(cmd)) throw new Error('keyring-no-answer');
        if (slow && cmd.startsWith('device_key_') && cmd !== 'device_key_probe') await new Promise((r) => setTimeout(r, 2500));
        switch (cmd) {
            case 'device_key_probe':
                return keyring;
            case 'device_key_create':
                if (!keyring) throw new Error('no credential store: no Secret Service');
                // As the shell: a kept key is handed back, never written over.
                return (kept.k1 ??= fresh());
            case 'device_key_read':
                if (!keyring) throw new Error('no credential store: no Secret Service');
                return kept.k1;
            case 'device_key_delete':
                kept.k1 = null;
                return null;
            case 'presence_key_probe':
                return presence;
            case 'presence_key_create':
                if (!presence.available) throw new Error('no presence key here');
                return { key: (kept.k2 = args?.replace === true ? fresh() : (kept.k2 ?? fresh())), prompted };
            case 'presence_key_read':
                return kept.k2 ? { key: kept.k2, prompted } : null;
            case 'presence_key_delete':
                kept.k2 = null;
                return null;
            case 'presence_key_moved':
                return null;
            default:
                throw new Error(`no such command: ${cmd}`);
        }
    };
    return { load: async () => invoke as Invoke, os };
}
