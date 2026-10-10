import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { onStoreOpen } from '../state/store.js';
import { appLock, type AppLock } from '../state/app-lock.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { t, tn } from '../i18n/index.js';
import type { AimPinPad } from './pin-pad.js';
import { windowFrame } from '../state/window-frame.js';
import './pin-pad.js';
import './sheet.js';

// The lock's five settings are stored rather than announced, so they are
// read each time the store opens -- after the storage gate, since `setting`
// is not there to answer before it.
onStoreOpen((store) => void appLock(store).refresh());

/**
 * The PIN gate: the locked phase of `WelcomeScreen.qml`, over everything --
 * sheets, menus and dialogs included -- while the lock is down, and a blank
 * cover while the lock's settings have not answered yet, so the chats are
 * never on screen for a moment before a stored PIN comes to light.
 *
 * It also reports the page's visibility to the lock, which is what starts
 * and stops the relock clock: a hidden tab or a minimised window is this
 * page's nearest thing to the app going to the background.
 */
@customElement('aim-app-lock')
export class AimAppLock extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* Above the call's sheet and strip too: answering a call is not
               a way past the PIN. */
            :host {
                position: fixed;
                inset: 0;
                z-index: var(--z-lock);
                display: grid;
                place-items: center;
                padding: var(--gutter);
                background: var(--background);
                color: var(--text-primary);
            }

            :host([hidden]) {
                display: none;
            }

            .column {
                display: grid;
                justify-items: center;
                gap: 14px;
                width: min(360px, 100%);
                text-align: center;
            }

            h2 {
                margin: 0;
                font-size: 17px;
                font-weight: 500;
            }

            .error {
                margin: 0;
                min-height: 1.4em;
                color: var(--negative);
                font-size: 13px;
            }

            .forgot {
                color: var(--text-dim);
                font-size: 13px;
                padding: 6px 10px;
                border-radius: var(--radius-control);
            }

            .forgot:hover {
                background: var(--menu-hover);
            }

            .explain {
                margin: 0;
                color: var(--text-dim);
                font-size: 13px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;
    @state() private explaining = false;

    @query('aim-pin-pad') private pad!: AimPinPad | null;

    #lock: AppLock | null = null;
    #off: (() => void) | undefined;
    #wasLocked = false;

    #onVisibility = () => {
        if (!this.#lock) return;
        if (document.visibilityState === 'hidden') this.#lock.suspended();
        else this.#lock.resumed();
    };

    override connectedCallback() {
        super.connectedCallback();
        this.#lock = appLock(this.store);
        this.#off = this.#lock.subscribe(() => this.rev++);
        document.addEventListener('visibilitychange', this.#onVisibility);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        document.removeEventListener('visibilitychange', this.#onVisibility);
    }

    override willUpdate() {
        const lock = this.#lock;
        this.hidden = !!lock && lock.known && !lock.locked;
    }

    override updated() {
        const locked = !!this.#lock?.locked;
        // Over the header bars: the window buttons float over its corner (window-controls.ts).
        windowFrame()?.setBare('lock', locked);
        if (locked && !this.#wasLocked) {
            // A fresh lock starts on an empty pad with the keyboard on it.
            this.explaining = false;
            this.pad?.reset();
            this.pad?.focus();
        }
        this.#wasLocked = locked;
    }

    override render() {
        const lock = this.#lock;
        if (!lock || !lock.known || !lock.locked) return nothing;
        const wait = lock.retryAfter;
        const error = wait > 0 ? tn('Try again in {n} second.', 'Try again in {n} seconds.', wait) : lock.error;
        return html`<div class="column" role="dialog" aria-modal="true" aria-label=${t('Enter your PIN')}>
            <h2>${t('Enter your PIN')}</h2>
            <p class="error" role="alert">${error}</p>
            <aim-pin-pad ?disabled=${wait > 0 || lock.checking} @completed=${this.#entered}></aim-pin-pad>
            <button type="button" class="forgot" @click=${() => (this.explaining = !this.explaining)}>
                ${t('Forgot your PIN?')}
            </button>
            ${this.explaining
                ? html`<p class="explain">
                      ${t(
                          "The PIN protects this screen and nothing else can stand in for it. To start over, clear this site's data in the browser (or remove the app's data on this device) and sign in again.",
                      )}
                  </p>`
                : nothing}
        </div>`;
    }

    async #entered(e: CustomEvent<{ pin: string }>) {
        const ok = await this.#lock?.verify(e.detail.pin);
        if (!ok) this.pad?.reject();
    }
}

/** What the setup sheet is doing (`PinSetupSheet.qml`'s `mode`). */
export type PinSetupMode = 'create' | 'change' | 'remove';

/**
 * Setting, changing and removing the PIN, as the Eesti app does it: the
 * current code first where there is one, then the new one twice. Each step is
 * the same pad; only the caption over it changes. The sheet kind is
 * `pin-setup`, props `{mode}`.
 */
@customElement('aim-pin-setup')
export class AimPinSetup extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 360px;
            }

            .body {
                display: grid;
                gap: 10px;
                justify-items: center;
            }

            .caption {
                margin: 0;
                justify-self: stretch;
            }

            .problem {
                margin: 0;
                justify-self: stretch;
                min-height: 1.3em;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            aim-pin-pad {
                margin-top: 6px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) mode: PinSetupMode = 'create';

    @property({ attribute: false }) done: () => void = () => {};

    @state() private step: 'verify' | 'choose' | 'confirm' = 'verify';
    @state() private problem = '';

    @query('aim-pin-pad') private pad!: AimPinPad | null;

    #first = '';
    #started = false;
    #off: (() => void) | undefined;
    @state() private rev = 0;

    override connectedCallback() {
        super.connectedCallback();
        // The pad waits out a check or a backoff, both of which are the lock's.
        this.#off = appLock(this.store).subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate() {
        if (!this.#started) {
            this.#started = true;
            this.step = this.mode === 'create' ? 'choose' : 'verify';
        }
    }

    override firstUpdated() {
        void this.updateComplete.then(() => this.pad?.focus());
    }

    override render() {
        const title = this.mode === 'remove' ? t('Remove PIN') : this.mode === 'change' ? t('Change PIN') : t('Set a PIN');
        const caption =
            this.step === 'verify'
                ? t('Enter your current PIN.')
                : this.step === 'choose'
                  ? t('Choose a new six-digit PIN.')
                  : t('Enter the new PIN once more.');
        const lock = appLock(this.store);
        return html`<aim-sheet heading=${title}>
            <div class="body">
                <p class="caption">${caption}</p>
                <p class="problem" role="alert">${this.problem}</p>
                <aim-pin-pad ?disabled=${lock.checking || lock.retryAfter > 0} @completed=${this.#entered}></aim-pin-pad>
            </div>
            <button slot="actions" type="button" class="btn btn--quiet" @click=${() => this.done()}>${t('Cancel')}</button>
        </aim-sheet>`;
    }

    async #entered(e: CustomEvent<{ pin: string }>) {
        const pin = e.detail.pin;
        const lock = appLock(this.store);
        this.problem = '';
        if (this.step === 'verify') {
            if (!(await lock.verify(pin))) {
                this.problem = lock.error;
                this.pad?.reject();
                return;
            }
            if (this.mode === 'remove') {
                lock.clearPin();
                this.done();
                return;
            }
            this.step = 'choose';
            this.pad?.reset();
            return;
        }
        if (this.step === 'choose') {
            const why = lock.strengthProblem(pin);
            if (why) {
                this.problem = why;
                this.pad?.reject();
                return;
            }
            this.#first = pin;
            this.step = 'confirm';
            this.pad?.reset();
            return;
        }
        if (pin !== this.#first) {
            this.problem = t('The two codes do not match. Start again.');
            this.#first = '';
            this.step = 'choose';
            this.pad?.reject();
            return;
        }
        try {
            await lock.setPin(pin);
        } catch (err) {
            this.problem = err instanceof Error ? err.message : String(err);
            this.pad?.reject();
            return;
        }
        this.done();
    }
}

registerSheet(
    'pin-setup',
    (props, { store, close }) =>
        html`<aim-pin-setup
            .store=${store}
            .mode=${String(props.mode ?? 'create') as PinSetupMode}
            .done=${close}
        ></aim-pin-setup>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-app-lock': AimAppLock;
        'aim-pin-setup': AimPinSetup;
    }
}
