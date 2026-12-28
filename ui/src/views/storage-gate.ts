import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { credentialHelps, keyLossText, mayBeLost, storageControl, type MainFailure, type StorageControl } from '../state/storage.js';
import { desktopKey, healAfterRecovery, type DesktopKey } from '../state/desktop-key.js';
import { deviceLock, takeLockedNow, takeNoRelock } from '../state/device-lock.js';
import { trayOf } from '../state/tray.js';
import { androidCallbacks } from '../state/android-shell.js';
import { sharedStyles } from './shared-styles.js';
import { gateCardStyles, pinScreenStyles } from './gate-card-styles.js';
import { PinWait } from './pin-wait.js';
import './pin-pad.js';
import type { PinMode } from './pin-steps.js';
import './pin-steps.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * The startup gate for local storage encryption, and the only usable thing on
 * screen while it stands: `StorageGate.qml`. With the store locked or a
 * migration pending, tacky has installed no other module, so anything else the
 * UI asked for would go unanswered.
 *
 * - a plaintext store this device can encrypt is held here at start while
 *   it is encrypted with this device's key (encryption on by default),
 *   with the migration's progress;
 * - `locked` opens with this device's key without a word; it asks for the
 *   passphrase only when that key failed and the store has one, and where
 *   it has none, says the data cannot be opened and offers Try again and
 *   Start over (behind its own confirm: `storage destroy`, then a fresh
 *   store encrypted as a first start's is);
 * - `pending-encrypt` sets one, with the no-recovery warning -- tacky keeps no
 *   escrow, so that sentence is the whole of the informed part of choosing;
 * - `pending-decrypt` only confirms: the passphrase is already in memory
 *   from the unlock that revealed the request.
 *
 * On Android a store with this device's key (`state/storage.ts`, "unlock
 * with this device") is opened with it first, once, and the passphrase is
 * asked for only when that fails; a store the phone's key alone opens (the
 * default) gets the same "cannot be opened" card as the
 * desktop's, in a phone's words.
 *
 * The split vault: a split store opened by this
 * device's key is in `call` -- the accounts open, so calls ring and connect,
 * the messages not. The gate stays up then ("Your messages are locked"),
 * puts the presence key's prompt up by itself once while the window is in
 * sight (Touch ID, Windows Hello, the phone's fingerprint, face or screen
 * lock; on Linux the keyring hands it over with no prompt) and keeps an
 * Unlock button for after a cancel. Only when the presence key failed or is
 * gone does it ask for the passphrase, where the messages have one, or offer
 * to start over, where they do not. A store from before the split, opened
 * by this device's key or the passphrase, is held here while it is split
 * (the person's first unlock after the update, never a background one).
 * Where no hardware holds the key, it says so. There is no other lock in
 * front of the app: this prompt is the one the
 * person meets, at every start and again whenever the main tier was closed
 * (state/device-lock.ts: on Android once the app was swiped from Recents or
 * the biometrics changed, on macOS and Windows as the device locks; each
 * arms the prompt once more) -- except after "Lock now", where it waits
 * for Unlock.
 *
 * Where the phone locked with the messages open (Android, behind a secure
 * lock screen), the shell closed them and opens them again by itself at
 * the unlock, with no prompt (DeviceLock.kt, Relock.kt): the reloaded gate
 * then shows only the loading wait until `storage <Unlocked>` takes it
 * down, and puts its prompt up only if the shell says the reopen failed.
 *
 * While the screen is locked (the Mac's or Windows' lock screen, the
 * phone's screen off) nothing prompts either, though the page may be
 * drawn: the prompt comes by itself at the unlock (state/device-lock.ts
 * `screenLocked`). Lock now still waits for Unlock, an unlock after it
 * too: the person asked for the lock. Coming back to the window asks
 * nothing new after a cancel; only a lock and its unlock do.
 *
 * Over the phone's lock screen (a call answered there) nothing prompts,
 * holds or splits: the presence key needs an unlocked phone. The one-time prompt is armed again when the phone
 * is unlocked, and whenever the page comes back into sight after it was.
 * After the passphrase opened a split store, the presence key is made
 * again quietly (`healAfterRecovery`).
 *
 * With the app's PIN on Android (docs/android-pin.md; a shell without it
 * changes nothing here): a first start asks for a new PIN
 * (views/pin-steps.ts), so does the first open of an install from before it
 * (`StorageControl.requirePin`), and the closed messages show the keypad, the
 * fingerprint's prompt over it by the same rules as above where that is
 * on. Whatever the prompt answers, or if it never does, the keypad stays.
 *
 * A migration can be abandoned (Cancel, `cancel_pending`) and retried in place
 * after a failure; a locked store cannot be walked past. The status itself is
 * the store's; this element only draws it and runs the actions.
 */
/**
 * How long the store's open may take before the wait says it is still
 * working, with Quit where the app has one (`Backend.OPEN_TIMEOUT_MS` is
 * half an hour).
 */
export const STILL_WORKING_MS = 120_000;

@customElement('aim-storage-gate')
export class AimStorageGate extends LitElement {
    static override styles = [
        sharedStyles,
        gateCardStyles,
        pinScreenStyles,
        css`
            /* The shell's whole column (it is a flex column), the card or
               the wait in its middle: auto margins, so a card taller than
               the window scrolls from its top instead of being cut off. */
            :host {
                display: flex;
                flex-direction: column;
                align-items: center;
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                width: 100%;
                padding: var(--gutter);
                background: var(--background);
            }

            .card,
            .loading {
                margin-block: auto;
            }

            @media (max-height: 640px) {
                :host {
                    padding-block: 8px;
                }
            }

            .warning {
                font-size: 13px;
            }

            input[type='password'],
            input[type='text'] {
                width: 100%;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            /* Drawn, not <progress>: WebKitGTK paints that with the GTK
               theme, which knows nothing of the palette. */
            .bar {
                height: 6px;
                border-radius: 3px;
                background: var(--field);
                overflow: hidden;
            }

            .bar span {
                display: block;
                height: 100%;
                background: var(--accent);
                transition: width 200ms;
            }

            .bar.indeterminate span {
                width: 30%;
                animation: slide 1.2s ease-in-out infinite;
            }

            @keyframes slide {
                from {
                    transform: translateX(-100%);
                }
                to {
                    transform: translateX(340%);
                }
            }

            /* The card's one button takes the row on a phone. */
            .buttons .presence,
            .buttons .retry {
                flex: 0 1 auto;
            }

            /* The waits that ask nothing: the theme's background, a spinner
               and "Loading…" in the middle. */
            .loading {
                display: grid;
                justify-items: center;
                gap: 14px;
                width: min(240px, 100%);
                color: var(--text-dim);
                text-align: center;
            }

            .loading .spinner {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                border: 3px solid var(--hairline);
                border-top-color: var(--accent);
                animation: spin 0.9s linear infinite;
            }

            .loading .bar {
                width: 100%;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }

            @media (prefers-reduced-motion: reduce) {
                .loading .spinner {
                    animation-duration: 2.7s;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** The store's own word for why: `locked`, `pending-encrypt`, `pending-decrypt`, or "" before it answered. */
    @property({ type: String }) status = '';
    /** An account's store is doing its one-time work after an update (`storageUpgrading`): the wait, with a word on it. */
    @property({ type: Boolean }) upgrading = false;

    @state() private entry = '';
    /** Encrypting: the passphrase typed a second time, since no copy of it is kept anywhere. */
    @state() private again = '';
    @state() private reveal = false;
    @state() private rev = 0;
    /** Start over's own confirm is up. */
    @state() private confirmStartOver = false;
    /** "Forgot PIN?" was asked: its card is up. */
    @state() private forgotPin = false;
    /** The passphrase instead of the PIN, where the messages have one. */
    @state() private usePassphrase = false;
    #pinWait = new PinWait(this);
    /** The store's open has taken `STILL_WORKING_MS`: said, with Quit where the app can. */
    @state() private stillWorking = false;
    #stillTimer: ReturnType<typeof setTimeout> | undefined;

    /** The passphrase typed at the prompt of an unsplit store, for its split. */
    #migratePassphrase = '';
    /** The prompt was put up by itself for this `call` / this split; Unlock asks again. */
    #autoCall = false;
    #autoMigrate = false;
    /** The phone was seen locked under the page since the one-time prompts were last armed. */
    #lockSeen = false;
    /** Asks the shell again while the phone is locked under the page, to see it unlocked. */
    #lockPoll: ReturnType<typeof setInterval> | undefined;
    /** The device locks the page has seen counted (state/device-lock.ts): each arms the prompt again. */
    #locksSeen = 0;
    /** The screen unlocks the page has seen counted: each arms the prompt again. */
    #unlocksSeen = 0;
    /**
     * The page reloaded after "Lock now" (state/device-lock.ts): no prompt
     * by itself, the person taps Unlock when they want in. Gone once the
     * messages are open again.
     */
    #lockedNow = false;
    /**
     * The phone locked and the messages closed with no copy of their key
     * kept for the silent reopen (state/device-lock.ts `NO_RELOCK`): the
     * card says why it asks. Gone once they are open again.
     */
    #noRelock = false;
    #offLocks: (() => void) | undefined;
    #onVisible = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') this.#control?.pageHidden();
        else this.#rearm();
        this.rev++;
    };
    /** The window got the focus: a prompt waiting for it (Windows) may go. */
    #onFocus = () => {
        this.rev++;
    };
    /** `__anotherOverLockScreen` as it was before the gate took it, if anyone listened. */
    #prevOverLock: (() => void) | undefined;
    #onOverLock = () => {
        this.#control?.noteOverLockScreen();
        this.#prevOverLock?.();
    };
    #control: StorageControl | null = null;
    #off: (() => void) | undefined;
    /** The desktop app's kept device key, tried before the passphrase is asked for. */
    #key: DesktopKey | null = null;
    #offKey: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#control = storageControl(this.store);
        this.#off = this.#control.subscribe(() => this.rev++);
        this.#key = desktopKey(this.store);
        this.#offKey = this.#key.subscribe(() => this.rev++);
        this.#lockedNow = takeLockedNow();
        this.#noRelock = takeNoRelock();
        // The device locked: the prompt by itself once more at the next show,
        // even for a cancel answered before (the main tier is closed again).
        // The screen unlocked: the prompt held while it was locked comes by
        // itself now, and once more after a cancel
        // or a prompt that failed behind the lock screen.
        const locks = deviceLock(this.store);
        this.#locksSeen = locks.locks;
        this.#unlocksSeen = locks.unlocks;
        this.#offLocks = locks.subscribe(() => {
            if (locks.locks !== this.#locksSeen || locks.unlocks !== this.#unlocksSeen) {
                this.#locksSeen = locks.locks;
                this.#unlocksSeen = locks.unlocks;
                this.#autoCall = false;
                this.#autoMigrate = false;
            }
            this.rev++;
        });
        if (this.#key.present) void this.#key.probePresence();
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.#onVisible);
        if (typeof window !== 'undefined') window.addEventListener('focus', this.#onFocus);
        // A call answered over the lock screen while the gate is up: told
        // to the gate, and on to whoever listened before.
        const cbs = androidCallbacks();
        this.#prevOverLock = cbs.__anotherOverLockScreen;
        cbs.__anotherOverLockScreen = this.#onOverLock;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#stillTimer);
        this.#stillTimer = undefined;
        this.#off?.();
        this.#offKey?.();
        this.#offLocks?.();
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.#onVisible);
        if (typeof window !== 'undefined') window.removeEventListener('focus', this.#onFocus);
        const cbs = androidCallbacks();
        if (cbs.__anotherOverLockScreen === this.#onOverLock) {
            if (this.#prevOverLock) cbs.__anotherOverLockScreen = this.#prevOverLock;
            else delete cbs.__anotherOverLockScreen;
        }
        this.#prevOverLock = undefined;
        this.#stopLockPoll();
    }

    /** The one-time prompts again, once the phone that was locked under the page is not. */
    #rearm() {
        if (!this.#lockSeen || this.#control?.overLockScreen) return;
        this.#lockSeen = false;
        this.#autoCall = false;
        this.#autoMigrate = false;
    }

    #stopLockPoll() {
        clearInterval(this.#lockPoll);
        this.#lockPoll = undefined;
    }

    override willUpdate(changed: Map<string, unknown>) {
        // A new question starts on an empty field.
        if (changed.has('status')) {
            this.entry = '';
            this.again = '';
        }
        // Before the first draw of a locked store, so the passphrase field
        // never flashes up for one this device opens.
        if (changed.has('status') && this.status === 'locked') void this.#control?.unlockWithDevice();
        // Which slots the store has: a store this device's key alone opens
        // has no passphrase to ask for when the key fails.
        if (changed.has('status') && (this.status === 'locked' || this.status === 'call') && !this.#control?.slotsKnown) void this.#control?.readSlots();
        // A locked store in the desktop app: the kept key first, once.
        if (this.status === 'locked') void this.#key?.unlockOnce();
        if (changed.has('status') && this.status !== 'call') this.#autoCall = false;
        // The person's prompts, once by themselves and only in sight: a start
        // hidden in the tray waits in `call`, reachable for calls, until the
        // window is shown. Never over the phone's lock screen, where the
        // presence key cannot be had: the prompt waits until the
        // phone is unlocked, which the shell is asked about every second.
        const overLock = !!this.#control?.overLockScreen;
        if (overLock) {
            this.#lockSeen = true;
            if (!this.#lockPoll && this.#control?.overLockScreenLive) {
                this.#lockPoll = setInterval(() => {
                    if (!this.#control?.overLockScreen) this.rev++;
                }, 1000);
            }
        } else {
            this.#stopLockPoll();
            this.#rearm();
        }
        const inSight = typeof document === 'undefined' || document.visibilityState !== 'hidden';
        const step = this.#control?.tierStep ?? '';
        if (this.status === 'unlocked') this.#lockedNow = this.#noRelock = this.forgotPin = this.usePassphrase = false;
        // The phone locked and the shell opens the messages again by itself
        // at the unlock (DeviceLock.kt): no prompt meanwhile; it asks the
        // gate to look again (`__anotherRelock`) once it tried.
        // The screen is locked (state/device-lock.ts `screenLocked`): a
        // page reloaded under the Mac's lock screen is still "in sight" to
        // WebKit, and a prompt there fails and uses up the one. It comes at the unlock.
        const screenLocked = deviceLock(this.store).screenLocked;
        // The wait for the silent reopen starts at the unlock, not at the lock.
        this.#control?.holdRelockWait(screenLocked || overLock);
        const relock = !!this.#control?.relockPending;
        // Windows Hello's dialog opens behind a window that does not have
        // the focus, where nobody sees it: the gate's own prompt waits for
        // the focus there.
        const focused = !this.#desktop() || this.#key!.os !== 'windows' || typeof document === 'undefined' || document.hasFocus();
        if (inSight && focused && !overLock && !screenLocked && this.status === 'call' && !this.#autoCall && !this.#lockedNow && !relock && this.#presenceReady()) {
            this.#autoCall = true;
            void this.#unlockMain(true);
        }
        if (step !== 'migrate') this.#autoMigrate = false;
        if (inSight && !overLock && !screenLocked && step === 'migrate' && this.status === 'unlocked' && !this.#autoMigrate && !this.#control?.pinSet && !this.#splitsByPin()) {
            this.#autoMigrate = true;
            void this.#migrate();
        }
    }

    /** A store from before the split, on a phone with the app's PIN: split under a new PIN, not under the fingerprint alone. With the passphrase in hand it is split the old way first, which keeps the passphrase a way in; the PIN is asked for after. */
    #splitsByPin(): boolean {
        return !!this.#control?.pinShell && !this.#migratePassphrase;
    }

    /** The desktop app (its keys in the shell), not the Android one. */
    #desktop(): boolean {
        return !!this.#key?.present && !this.#control?.deviceAvailable;
    }

    /** The presence key can be asked for here; on the desktop once the shell answered the probe. */
    #presenceReady(): boolean {
        if (this.#desktop()) return !!this.#key!.presence?.available;
        const pin = this.#control?.pinState;
        if (pin?.set) return pin.biometrics;
        return !!this.#control?.deviceTiers;
    }

    /** The presence key's prompt is out. */
    #presenceTrying(): boolean {
        return !!(this.#key?.mainTrying || this.#control?.mainTrying);
    }

    /** The presence key's failure as a word (storage.ts MainFailure). */
    #presenceFailure(): MainFailure {
        return (this.#desktop() ? this.#key?.mainFailure : this.#control?.mainFailure) ?? '';
    }

    /** Why the presence key did not open the messages: the gate asks for the passphrase then, or offers a start over. */
    #presenceError(): string {
        return (this.#desktop() ? this.#key?.mainError : this.#control?.mainError) ?? '';
    }

    /** Which key-loss warning this device's encryption gets (`keyLossText`). */
    #keyLossWhere(c: StorageControl): 'desktop' | 'phone-lock' | 'phone' {
        if (this.#desktop()) return 'desktop';
        return c.deviceTiers && c.deviceHardware === true ? 'phone-lock' : 'phone';
    }

    /** Where no hardware holds the key to the person: the gate and Preferences say so. */
    #notHardware(): string {
        if (this.#desktop()) {
            const p = this.#key!.presence;
            return p?.available && !p.hardware
                ? t('The key is in the system keyring, not in hardware; the lock is a screen lock only.')
                : '';
        }
        return this.#control?.deviceTiers && this.#control.deviceHardware === false
            ? t('No secure screen lock, so the key is not protected by hardware.')
            : '';
    }

    /**
     * While Windows Hello makes this store's key: its prompt to make the key
     * and the one to use it come one after the other, which KeyCredentialManager
     * cannot fold into one, so the second is said to be expected.
     */
    #helloTwice(): string {
        return this.#desktop() && this.#key!.os === 'windows' && this.#key!.creatingPresence
            ? t('Windows Hello may ask twice the first time: once to make the key, once to use it.')
            : '';
    }

    /** The Unlock button's words: what the prompt will be. `beside` the passphrase's own Unlock, never the same word twice (issue #313). */
    #unlockLabel(beside: boolean): string {
        const plain = beside ? t('Use this device') : t('Unlock');
        if (!this.#desktop()) return plain;
        const kind = this.#key!.presence?.kind;
        if (kind === 'secure-enclave' || kind === 'keychain-acl') return t('Unlock with Touch ID');
        if (kind === 'windows-hello') return t('Unlock with Windows Hello');
        // The plain entry: behind LocalAuthentication on a Mac, nothing on Linux.
        if (kind === 'secret-service' && this.#key!.os === 'macos') return t('Unlock with Touch ID');
        return plain;
    }

    /** The presence key's prompt; `auto` the gate's own, which the shell refuses behind the lock screen; `credentialOnly` the phone's screen lock alone. */
    async #unlockMain(auto = false, credentialOnly = false): Promise<void> {
        if (this.#desktop()) {
            await this.#key!.unlockMainOnce(t('Unlock another.im'), auto);
            // The screen locked as the gate drew (Win+L): held to the unlock.
            if (this.#key!.mainHeld) deviceLock(this.store).screenOff();
        } else if (this.#control!.pinSet) await this.#control!.openWithBiometrics();
        else await this.#control!.unlockMainWithDevice(credentialOnly);
    }

    /** Split the store from before the split, behind the presence key's prompt. */
    async #migrate(): Promise<void> {
        const passphrase = this.#migratePassphrase;
        const ok = this.#desktop()
            ? await this.#key!.migrate(t('Protect your messages'), passphrase)
            : await this.#control!.splitWithDevice(passphrase);
        if (ok) this.#migratePassphrase = '';
    }

    /**
     * The passphrase at a locked store. One from before the split, with this
     * device's key slot, on a device that can keep a presence key, is held
     * behind the gate through the unlock and split with the passphrase as
     * the main keyring's slot too.
     */
    async #unlockWithPassphrase(c: StorageControl, passphrase: string): Promise<void> {
        await c.readSlots();
        const presence = this.#desktop() ? !!(await this.#key!.probePresence()).available : c.deviceTiers;
        const migrate = presence && c.splitKnown && !c.split && c.slots.includes('device') && !c.overLockScreen;
        if (migrate) {
            this.#migratePassphrase = passphrase;
            c.hold();
        }
        await c.unlock(passphrase);
        if (migrate && c.error) {
            this.#migratePassphrase = '';
            c.release();
        }
        // A split store opened by the passphrase: its presence key again.
        if (!migrate && !c.error && c.split) void healAfterRecovery(this.store);
    }

    override updated(changed: Map<string, unknown>) {
        if (changed.has('status')) this.renderRoot.querySelector<HTMLInputElement>('#pass')?.focus();
        // The store's open under way: its first status, an update's index
        // builds, this device's key opening it. libtacky answers none of
        // them before every account's store is open.
        const c = this.#control;
        const opening = this.status === '' || this.upgrading || (this.status === 'locked' && !!(c?.deviceTrying || this.#key?.trying));
        if (!opening) {
            clearTimeout(this.#stillTimer);
            this.#stillTimer = undefined;
            this.stillWorking = false;
        } else if (!this.stillWorking && this.#stillTimer === undefined) {
            this.#stillTimer = setTimeout(() => {
                this.#stillTimer = undefined;
                this.stillWorking = true;
            }, STILL_WORKING_MS);
        }
    }

    override render() {
        const c = this.#control;
        const s = this.status;
        if (c?.pinSettling && c.tierStep) return this.#loading();
        if (c?.tierStep === 'encrypt') return c.pinWanted ? this.#newPin(c, 'first') : this.#encryptingCard(c);
        if (c && this.confirmStartOver) return this.#startOverCard(c);
        // The one-time index build at the first open after an update (a few
        // seconds on a large store must not look like a hang): the plain
        // wait, with the one line that says so.
        if (this.upgrading) return this.#loading(null, t('Updating your messages…'));
        // Unlocked, the messages about to open again without a prompt: the plain wait.
        if (c && s === 'call' && c.relockPending && !c.overLockScreen) return this.#loading();
        if (c && s === 'call' && c.pinSet && !this.usePassphrase) return this.forgotPin ? this.#forgotCard(c) : this.#pinCard(c);
        // A PIN kept from another store (a restored backup), or one whose making was cut short: made anew, which splits.
        if (c && c.tierStep === 'migrate' && s === 'unlocked' && (c.pinSet || c.busy || this.#splitsByPin()) && c.pinShell && !c.overLockScreen) return this.#newPin(c, 'encrypt');
        // Open, and no PIN yet (an install from before it): one is made before the chats show.
        if (c?.tierStep === 'pin' && s === 'unlocked') return c.overLockScreen ? this.#lockedCard(c, false) : c.pinWanted ? this.#newPin(c, 'required') : this.#loading();
        if (c && (s === 'call' || (c.tierStep === 'migrate' && s === 'unlocked'))) return this.#lockedCard(c, s === 'call');
        const unlocking = s === 'locked';
        const encrypting = s === 'pending-encrypt';
        const decrypting = s === 'pending-decrypt';
        if (!c || (!unlocking && !encrypting && !decrypting) || (unlocking && (c.deviceTrying || this.#key?.trying || !c.slotsKnown))) {
            return this.#loading();
        }
        // This device's key is the store's only one and it did not open it.
        if (unlocking && c.slots.includes('device') && !c.hasPassphrase) return this.#lostCard(c);
        const why = c.error || (unlocking ? (this.#key?.error ?? '') : '');
        const wantsPassphrase = unlocking || encrypting;
        // Said once the second entry is as long as the first, not at every key.
        const mismatch = encrypting && this.again.length >= this.entry.length && this.again !== this.entry && this.again !== '';
        const title = unlocking ? t('Unlock another.im') : encrypting ? t('Enable encryption') : t('Remove encryption');
        const blurb = unlocking
            ? t('Enter your passphrase to open your messages.')
            : encrypting
              ? t('Everything on this device will be encrypted. It can take a while.')
              : t('Everything on this device will be kept unencrypted.');
        // A failed migration is worth another try in place: nothing live was
        // touched, so retrying starts from scratch.
        const go = c.error && !unlocking ? t('Retry') : unlocking ? t('Unlock') : encrypting ? t('Encrypt') : t('Remove encryption');
        return html`<form class="card" role="dialog" aria-modal="true" aria-label=${title} @submit=${this.#submit}>
            <div class="title">${icon(decrypting ? 'lockOpen' : 'lock', 22)}<h2>${title}</h2></div>
            ${encrypting
                ? html`<p class="warning">
                      ${t('There is no way to recover your data if you forget this passphrase.')}
                  </p>`
                : nothing}
            <p class="blurb">${blurb}</p>
            ${wantsPassphrase
                ? html`<label class="sr-only" for="pass">${t('Passphrase')}</label>
                      <input
                          id="pass"
                          type=${this.reveal ? 'text' : 'password'}
                          autocomplete=${encrypting ? 'new-password' : 'current-password'}
                          placeholder=${t('passphrase')}
                          ?disabled=${c.busy}
                          .value=${this.entry}
                          @input=${(e: Event) => (this.entry = (e.target as HTMLInputElement).value)}
                      />
                      ${encrypting
                          ? html`<label class="sr-only" for="again">${t('Repeat the passphrase')}</label>
                                <input
                                    id="again"
                                    type=${this.reveal ? 'text' : 'password'}
                                    autocomplete="new-password"
                                    placeholder=${t('Repeat the passphrase')}
                                    ?disabled=${c.busy}
                                    .value=${this.again}
                                    @input=${(e: Event) => (this.again = (e.target as HTMLInputElement).value)}
                                />
                                ${mismatch ? html`<p class="why" role="alert">${t('The two do not match yet.')}</p>` : nothing}`
                          : nothing}
                      <label class="check">
                          <input
                              type="checkbox"
                              class="reveal"
                              .checked=${this.reveal}
                              @change=${(e: Event) => (this.reveal = (e.target as HTMLInputElement).checked)}
                          />
                          ${t('Show passphrase')}
                      </label>`
                : nothing}
            ${why ? html`<p class="why" role="alert">${why}</p>` : nothing}
            ${c.busy && !unlocking ? this.#bar(c) : nothing}
            <div class="buttons">
                ${unlocking
                    ? nothing
                    : html`<button
                          type="button"
                          class="btn btn--quiet cancel"
                          ?disabled=${c.busy}
                          @click=${() => void c.cancelPending()}
                      >
                          ${t('Cancel')}
                      </button>`}
                <button type="submit" class="btn go ${unlocking || encrypting ? '' : 'btn--danger'}" ?disabled=${c.busy || (wantsPassphrase && !this.entry) || (encrypting && this.again !== this.entry)}>
                    ${go}
                </button>
            </div>
        </form>`;
    }

    /** The steps of a new PIN; under them, out of sight, while the store is encrypted with it: the wait. */
    #newPin(c: StorageControl, mode: PinMode) {
        return html`<aim-pin-steps .store=${this.store} .mode=${mode} ?hidden=${c.busy}></aim-pin-steps>
            ${c.busy ? this.#loading(c, keyLossText('phone')) : nothing}`;
    }

    /**
     * The messages closed behind the app's PIN: the keypad with the
     * fingerprint again in its corner (where it is on), one line, and under
     * it "Forgot PIN?".
     * Start over only once the phone lost the PIN's key and nothing else
     * opens them.
     */
    #pinCard(c: StorageControl) {
        const pin = c.pinState;
        const overLock = c.overLockScreen;
        const wait = this.#pinWait.line(c);
        const gone = c.pinWhy === 'pin:gone' && !pin.biometrics;
        const hint = overLock
            ? t('Unlock your phone to open your messages.')
            : wait || (c.pinTrying ? t('Checking…') : '');
        return html`<div class="screen pin" role="dialog" aria-modal="true" aria-label=${t('Enter your PIN')}>
            <aim-pin-pad
                .min=${pin.min}
                .max=${pin.max}
                ?disabled=${overLock || !!wait || c.pinTrying}
                .error=${overLock ? '' : c.pinError}
                .hint=${hint}
                @pin-typing=${() => c.clearPinError()}
                @pin-entered=${(e: CustomEvent<{ pin: string }>) => void c.openWithPin(e.detail.pin)}
            >
                <div slot="title" class="about">${icon('lock', 36)}<h2>${t('Enter your PIN')}</h2></div>
                ${pin.biometrics
                    ? html`<button slot="corner" type="button" class="bio" aria-label=${t('Use fingerprint')} ?disabled=${overLock || c.bioTrying || c.pinTrying} @click=${() => void this.#unlockMain()}>
                          ${icon('fingerprint', 28)}
                      </button>`
                    : nothing}
                <div slot="under">
                    <div class="more"><button type="button" class="forgot" @click=${() => (this.forgotPin = true)}>${t('Forgot PIN?')}</button></div>
                    ${gone ? this.#startOverLink(c) : nothing}
                </div>
            </aim-pin-pad>
        </div>`;
    }

    /** "Forgot PIN?": the one other way in there is, else Start over, behind its confirm. */
    #forgotCard(c: StorageControl) {
        const passphrase = c.mainHasPassphrase;
        const biometrics = c.pinState.biometrics;
        const line = biometrics
            ? t('Unlock with your fingerprint, then set a new PIN in Settings.')
            : passphrase
              ? t('Enter your passphrase to open your messages.')
              : t('Without the PIN the messages cannot be opened. Start over?');
        return html`<div class="screen forgot-pin" role="dialog" aria-modal="true" aria-label=${t('Forgot PIN?')}>
            <div class="ask">
                <div class="words">
                    <div class="about">${icon('lock', 36)}<h2>${t('Forgot PIN?')}</h2></div>
                    <p class="blurb">${line}</p>
                </div>
                <div class="answers">
                    ${passphrase
                        ? html`<button type="button" class="btn use-passphrase" @click=${() => (this.usePassphrase = true)}>${t('Passphrase')}</button>`
                        : nothing}
                    <button type="button" class="btn btn--quiet back" @click=${() => (this.forgotPin = false)}>${t('Back')}</button>
                    ${this.#startOverLink(c)}
                </div>
            </div>
        </div>`;
    }

    /**
     * The messages locked, the accounts open (`call`), or a store from
     * before the split held while it is split: a title, one line and one
     * button (forge #303). The line is the one that matters most now: over
     * the lock screen, why the last try failed, why it asks this time, the
     * honest note where no hardware holds the key, else that calls still
     * ring. The button is the presence key's Unlock, or the screen lock
     * alone where the fingerprint failed (stuck, locked out, none set up,
     * a prompt that never showed); the passphrase only where it opens the
     * messages and the key failed. Start over is a small link under it,
     * only where the key may be lost, behind its confirm.
     */
    #lockedCard(c: StorageControl, call: boolean) {
        const migrating = !!this.#key?.migrating || (c.busy && !call);
        if (migrating || this.#presenceTrying()) return this.#loading(migrating ? c : null, migrating ? '' : this.#helloTwice());
        // A passphrase just refused is said first: the presence key's
        // reason stands while it is the passphrase that was tried.
        const why = (call ? c.error : '') || this.#presenceError();
        const failure = this.#presenceFailure();
        // The desktop's probe has not answered yet: neither the button nor
        // the field, so the field does not flash up for a computer whose
        // presence key is about to prompt.
        const probing = this.#desktop() && this.#key!.presence === null;
        // The passphrase: only when the presence key failed or there is none
        // here, and only where it opens the messages at all.
        const stuck = call && !probing && c.slotsKnown && (this.usePassphrase || !!this.#presenceError() || !this.#presenceReady());
        const wantsPassphrase = stuck && c.mainHasPassphrase;
        // Nothing else opens them: Start over, behind its confirm. Only
        // where the key may be lost (gone, refused by the store, or a
        // refusal not told apart), never for a phone or platform that
        // cannot ask just now (a stuck fingerprint service, a lockout,
        // Hello over a remote session): that passes, and starting over
        // loses every message.
        const startOver = stuck && !c.mainHasPassphrase && (!this.#presenceReady() || mayBeLost(failure));
        // The phone's fingerprint failed in a way the screen lock alone may get past.
        const credential = !this.#desktop() && credentialHelps(failure);
        // Over the phone's lock screen the prompt cannot be had: said, and the button waits.
        const overLock = c.overLockScreen;
        const line = overLock
            ? html`<p class="blurb over-lock">${t('Unlock your phone to open your messages.')}</p>`
            : why
              ? html`<p class="why" role="alert">${why}</p>`
              : call && this.#noRelock
                ? html`<p class="blurb no-relock">${t('This time your messages need your screen lock to open again.')}</p>`
                : this.#notHardware()
                  ? html`<p class="blurb not-hardware">${this.#notHardware()}</p>`
                  : call
                    ? html`<p class="blurb calls">${t('Calls still reach you while your messages are locked.')}</p>`
                    : nothing;
        return html`<form class="card" role="dialog" aria-modal="true" aria-label=${t('Your messages are locked')} @submit=${this.#submitMain}>
            <div class="title">${icon('lock', 22)}<h2>${t('Your messages are locked')}</h2></div>
            ${line}
            ${wantsPassphrase
                ? html`<label class="sr-only" for="pass">${t('Passphrase')}</label>
                      <input
                          id="pass"
                          type=${this.reveal ? 'text' : 'password'}
                          autocomplete="current-password"
                          placeholder=${t('passphrase')}
                          ?disabled=${c.busy}
                          .value=${this.entry}
                          @input=${(e: Event) => (this.entry = (e.target as HTMLInputElement).value)}
                      />`
                : nothing}
            <div class="buttons">
                ${this.usePassphrase
                    ? html`<button type="button" class="btn btn--quiet back" @click=${() => (this.usePassphrase = this.forgotPin = false)}>${t('Back')}</button>`
                    : nothing}
                ${this.#presenceReady() && !this.usePassphrase
                    ? html`<button
                          type="button"
                          class="btn ${wantsPassphrase ? 'btn--quiet' : ''} presence ${credential ? 'credential' : ''}"
                          ?disabled=${c.busy || overLock}
                          @click=${() => void (call ? this.#unlockMain(false, credential) : this.#migrate())}
                      >
                          ${credential ? t('Use screen lock') : this.#unlockLabel(wantsPassphrase)}
                      </button>`
                    : nothing}
                ${wantsPassphrase
                    ? html`<button type="submit" class="btn go" ?disabled=${c.busy || !this.entry}>${t('Unlock')}</button>`
                    : nothing}
            </div>
            ${startOver ? this.#startOverLink(c) : nothing}
        </form>`;
    }

    /**
     * The store is being encrypted with this device's key, or started over:
     * the wait, with the migration's progress and, while it encrypts, the
     * one line that says what loses the key, said where the encryption is made.
     */
    #encryptingCard(c: StorageControl) {
        if (!c.busy) return this.#loading();
        return this.#loading(c, c.startingOver ? '' : keyLossText(this.#keyLossWhere(c)));
    }

    /**
     * Every wait that asks nothing: a spinner and
     * "Loading…" in the middle of the theme's background, and under them
     * the migration's bar when `c` is given (an encryption or a split),
     * and a `note` in small print.
     */
    #loading(c: StorageControl | null = null, note = '') {
        // A keyring call out for a while (desktop-key.ts `waitingKeyring`): a
        // locked Linux keyring asks for its password in a window of its own,
        // which may be behind this one or never come. Said, with the way on: the encryption at start goes on
        // without it (tried again at the next start), an unlock goes to what
        // the gate offers after a cancel.
        const keyring = !!this.#key?.waitingKeyring;
        // The desktop's: a browser's tab and a phone's app are closed by their own means.
        const quit = this.stillWorking ? trayOf(this.store) : null;
        return html`<div class="loading" role="status" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <p>${keyring ? t('Waiting for the system keyring…') : t('Loading…')}</p>
            ${keyring ? html`<p class="blurb keyring-wait">${t('Its unlock window may be behind this one.')}</p>` : nothing}
            ${c ? this.#bar(c) : nothing}
            ${note ? html`<p class="blurb key-loss">${note}</p>` : nothing}
            ${this.stillWorking
                ? html`<p class="blurb still-working">${t('Still working. This can take several minutes.')}</p>
                      ${quit ? html`<button type="button" class="btn btn--quiet quit" @click=${() => void quit.quit()}>${t('Quit')}</button>` : nothing}`
                : nothing}
            ${keyring
                ? html`<button type="button" class="btn btn--quiet keyring-skip" @click=${() => this.#key!.stopWaiting()}>
                      ${this.#control?.tierStep === 'encrypt' ? t('Not now') : t('Cancel')}
                  </button>`
                : nothing}
        </div>`;
    }

    /**
     * A store whose only key is this device's, which did not open it: a
     * title, one line and Try again, Start over a small link under it,
     * behind its confirm. The keyring may be locked or still starting (Try
     * again), or the key gone for good (Start over). On a phone the key is
     * the Keystore's, which a restore onto a new phone or a reset of its
     * security settings loses for good (there is no recovery key); a
     * Keystore that does not answer (stuck until a restart, forge #303) is
     * said as that, with no Start over.
     */
    #lostCard(c: StorageControl) {
        // A phone's failure that does not say the key is lost: '' where it is, or none was kept.
        const failure = c.deviceAvailable && c.deviceFailure !== 'gone' && c.deviceFailure !== 'damaged' ? c.deviceFailure : '';
        const title = failure ? t('Your messages are locked') : t('Your data cannot be opened');
        // The desktop's own reason is in the page's words (the keyring did not answer, ...): it is the line.
        const detail = !c.deviceAvailable ? this.#key?.error || '' : '';
        const line = failure
            ? c.mainFailureText(failure)
            : c.deviceAvailable
              ? t("This phone's key no longer opens your data.")
              : detail || t('If your keyring is locked, unlock it and try again.');
        return html`<div class="card lost" role="dialog" aria-modal="true" aria-label=${title}>
            <div class="title">${icon('lock', 22)}<h2>${title}</h2></div>
            <p class=${failure ? 'why' : detail ? 'blurb detail' : 'blurb'} role=${failure ? 'alert' : 'status'}>${line}</p>
            <div class="buttons">
                <button type="button" class="btn go retry" ?disabled=${c.busy} @click=${() => void this.#retryDevice()}>${t('Try again')}</button>
            </div>
            ${failure && !mayBeLost(failure) ? nothing : this.#startOverLink(c)}
        </div>`;
    }

    /** Start over, a small link under the card's button; it asks first (`#startOverCard`). */
    #startOverLink(c: StorageControl) {
        return html`<div class="more">
            <button type="button" class="start-over" ?disabled=${c.busy} @click=${() => (this.confirmStartOver = true)}>${t('Start over…')}</button>
        </div>`;
    }

    /** Start over's confirm, in the gate itself: nothing else is drawn while the store is shut. */
    #startOverCard(c: StorageControl) {
        return html`<div class="card confirm-start-over" role="alertdialog" aria-modal="true" aria-label=${t('Start over?')}>
            <div class="title">${icon('triangleAlert', 22)}<h2>${t('Start over?')}</h2></div>
            <p class="blurb">
                ${t('Accounts, chats and keys on this device are deleted. Your accounts stay on their servers.')}
            </p>
            ${c.error ? html`<p class="why" role="alert">${c.error}</p>` : nothing}
            <div class="buttons">
                <button type="button" class="btn btn--quiet cancel" ?disabled=${c.busy} @click=${() => (this.confirmStartOver = false)}>${t('Cancel')}</button>
                <button
                    type="button"
                    class="btn btn--danger confirm"
                    ?disabled=${c.busy}
                    @click=${() => {
                        this.confirmStartOver = false;
                        void c.startOver();
                    }}
                >
                    ${t('Delete and start over')}
                </button>
            </div>
        </div>`;
    }

    /** Try again: this device's key once more (a keyring that was locked or still starting). */
    async #retryDevice(): Promise<void> {
        if (this.#desktop()) await this.#key!.unlockOnce(true);
        else await this.#control?.unlockWithDevice(true);
        await this.#control?.readSlots();
    }

    #submitMain(e: Event) {
        e.preventDefault();
        const c = this.#control;
        if (!c || c.busy || !this.entry) return;
        void c.unlockMain(this.entry).then(() => {
            // The passphrase opened the messages: the presence key again.
            if (!c.error) void healAfterRecovery(this.store);
        });
    }

    /** Indeterminate until the first `<MigrateProgress>` names a total, since the file scan comes first. */
    #bar(c: StorageControl) {
        const total = c.progressTotal;
        if (total <= 0) return html`<div class="bar indeterminate" role="progressbar"><span></span></div>`;
        const pct = Math.min(100, Math.round((c.progressDone / total) * 100));
        return html`<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax=${total} aria-valuenow=${c.progressDone}>
            <span style="width:${pct}%"></span>
        </div>`;
    }

    #submit(e: Event) {
        e.preventDefault();
        const c = this.#control;
        if (!c || c.busy) return;
        const s = this.status;
        if ((s === 'locked' || s === 'pending-encrypt') && !this.entry) return;
        if (s === 'pending-encrypt' && this.again !== this.entry) return;
        if (s === 'locked') void this.#unlockWithPassphrase(c, this.entry);
        else if (s === 'pending-encrypt') void c.encrypt(this.entry);
        else if (s === 'pending-decrypt') void c.decrypt();
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-storage-gate': AimStorageGate;
    }
}
