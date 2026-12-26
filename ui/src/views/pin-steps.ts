import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { storageControl, type StorageControl } from '../state/storage.js';
import type { Store } from '../state/store.js';
import { gateCardStyles } from './gate-card-styles.js';
import { icon } from './icon.js';
import { PinWait } from './pin-wait.js';
import { sharedStyles } from './shared-styles.js';
import { registerDialog } from './sheets/registry.js';
import './pin-pad.js';
import './sheet.js';

/**
 * What the steps are for (docs/android-pin.md):
 * `first`, the gate over a plaintext store: a PIN, again, the fingerprint
 * question, or "Don't use database encryption" behind its question;
 * `encrypt`, the same from Settings' switch, without that way out;
 * `create`, a PIN for an open store from before the PIN: its old wrap, which
 * the screen lock opens too, goes, so the fingerprint is asked about anew;
 * `required`, the same in the gate, before such a store opens: no Later;
 * `change`, the old PIN (or the fingerprint), then the new one twice;
 * `forgot`, a new PIN by the fingerprint, the old one not known;
 * `bio-on` and `bio-off`, the PIN, to turn the fingerprint on or off.
 */
export type PinMode = 'first' | 'encrypt' | 'create' | 'required' | 'change' | 'forgot' | 'bio-on' | 'bio-off';

/** `release`: the system's prompt did not release an open store's key for the new PIN (`StorageControl.pinUnreleased`). */
type Step = 'old' | 'new' | 'again' | 'bio' | 'release';

/**
 * The steps of making or changing the app's PIN, one card at a time: in the
 * storage gate's card, or a sheet's (`sheet`). The PINs entered are held
 * only between the steps and dropped with the answer.
 */
@customElement('aim-pin-steps')
export class AimPinSteps extends LitElement {
    static override styles = [
        sharedStyles,
        gateCardStyles,
        css`
            :host {
                display: flex;
                justify-content: center;
                width: 100%;
            }

            :host([sheet]) {
                display: contents;
            }

            :host([hidden]) {
                display: none;
            }

            .body {
                display: grid;
                gap: 12px;
            }

            .under {
                display: grid;
                gap: 2px;
            }

            .under:empty {
                display: none;
            }

            /* Two long names: under each other where they do not fit in a row, never broken. */
            .buttons.release {
                flex-wrap: wrap;
            }

            .buttons.release .btn {
                padding-inline: 12px;
                white-space: nowrap;
            }

            .unrecoverable,
            .reason {
                text-align: center;
            }

            .spinner {
                justify-self: center;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                border: 3px solid var(--hairline);
                border-top-color: var(--accent);
                animation: spin 0.9s linear infinite;
            }

            @keyframes spin {
                to {
                    transform: rotate(360deg);
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) mode: PinMode = 'create';
    @property({ type: Boolean, reflect: true }) sheet = false;
    /** The sheet's: called when the steps are done, or put away. */
    @property({ attribute: false }) done: () => void = () => undefined;

    @state() private step: Step = 'new';
    @state() private mismatch = false;
    @state() private rev = 0;

    #old = '';
    #pin = '';
    /** The fingerprint was said yes to, for a creation tried again. */
    #bioWanted = false;
    #control!: StorageControl;
    #off: (() => void) | undefined;
    #wait = new PinWait(this);

    override connectedCallback() {
        super.connectedCallback();
        this.#control = storageControl(this.store);
        this.#control.clearPinError();
        this.#off = this.#control.subscribe(() => this.rev++);
        this.#start();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#forget();
    }

    #forget() {
        this.#old = '';
        this.#pin = '';
    }

    #start() {
        this.#forget();
        this.mismatch = false;
        this.step = this.mode === 'change' || this.mode === 'bio-on' || this.mode === 'bio-off' ? 'old' : 'new';
    }

    #go(step: Step) {
        this.#control.clearPinError();
        this.mismatch = false;
        this.step = step;
    }

    /**
     * "Forgot PIN?" where the fingerprint opens: a new PIN, which the
     * fingerprint releases the key for (`change` with no old PIN). From the
     * switch's sheet too; the switch itself is not touched by it, and the
     * person turns it off afterwards with the new PIN.
     */
    #forgot() {
        this.#old = '';
        this.mode = 'change';
        this.#go('new');
    }

    #entered(pin: string) {
        switch (this.step) {
            case 'old':
                if (this.mode === 'bio-on' || this.mode === 'bio-off') return void this.#run(this.#control.setPinBiometrics(this.mode === 'bio-on', pin));
                this.#old = pin;
                return this.#go('new');
            case 'new':
                this.#pin = pin;
                return this.#go('again');
            case 'again':
                if (pin !== this.#pin) {
                    this.#pin = '';
                    this.#go('new');
                    this.mismatch = true;
                    return;
                }
                if (this.mode === 'change' || this.mode === 'forgot') return void this.#run(this.#control.changePin(this.#old, pin));
                if (this.#control.pinState.canBiometrics) return this.#go('bio');
                return this.#create(false);
        }
    }

    /** Make the PIN held; `credential`: an open store's key by the phone's screen lock alone. */
    #create(biometrics: boolean, credential = false) {
        if (this.#control.busy) return;
        this.#bioWanted = biometrics;
        void this.#run(this.#control.createPin(this.#pin, biometrics, credential));
    }

    /** One action out: done closes the steps; a refusal is said where it can be answered. */
    async #run(action: Promise<boolean>) {
        if (await action) {
            this.#forget();
            this.done();
            return;
        }
        // The key was not released: the PIN is held, and the prompt asked again.
        if (this.#pin && this.#control.pinUnreleased) {
            this.step = 'release';
            return;
        }
        // A creation refused: the PIN is not made, with the fingerprint or
        // without. Back at the first keypad with the reason over it, where
        // "Don't use database encryption" is, not left between Yes and Not now.
        this.#start();
    }

    #title(): string {
        switch (this.step) {
            case 'old':
                return t('Enter your PIN');
            case 'new':
                return t('Create a PIN');
            case 'again':
                return t('Repeat the PIN');
            case 'bio':
                return t('Unlock with fingerprint or face?');
            case 'release':
                return t("Confirm it's you");
        }
    }

    #pad() {
        const c = this.#control;
        const old = this.step === 'old';
        const wait = old ? this.#wait.line(c) : '';
        const { min, max } = c.pinState;
        return html`<aim-pin-pad
                .min=${min}
                .max=${max}
                ?disabled=${c.busy || !!wait}
                .error=${this.mismatch ? t("The PINs don't match") : c.pinError}
                .hint=${wait || (this.step === 'new' && !this.mismatch && !c.pinError ? t('6 to 12 digits') : '')}
                @pin-typing=${() => {
                    this.mismatch = false;
                    c.clearPinError();
                }}
                @pin-entered=${(e: CustomEvent<{ pin: string }>) => this.#entered(e.detail.pin)}
            ></aim-pin-pad>
            <div class="under">
                ${this.mode === 'required' && this.step === 'new' ? html`<p class="blurb reason">${t('It opens your messages when the fingerprint does not work.')}</p>` : nothing}
                ${this.step === 'new' ? html`<p class="blurb unrecoverable">${t('A forgotten PIN cannot be recovered.')}</p>` : nothing}
                ${this.step === 'again' ? html`<div class="more"><button type="button" class="back" @click=${() => this.#go('new')}>${t('Back')}</button></div>` : nothing}
                ${this.mode === 'first' && this.step === 'new'
                    ? html`<div class="more"><button type="button" class="no-encrypt" @click=${() => void this.#plain()}>${t("Don't use database encryption")}</button></div>`
                    : nothing}
            </div>
            ${(this.mode === 'change' || this.mode === 'bio-off') && old && c.pinState.biometrics
                ? html`<div class="more"><button type="button" class="forgot" @click=${() => this.#forgot()}>${t('Forgot PIN?')}</button></div>`
                : nothing}`;
    }

    #bio() {
        const c = this.#control;
        const make = (on: boolean) => this.#create(on);
        return html`${c.pinError ? html`<p class="why" role="alert">${c.pinError}</p>` : nothing}
            <div class="buttons">
                <button type="button" class="btn btn--quiet not-now" ?disabled=${c.busy} @click=${() => make(false)}>${t('No')}</button>
                <button type="button" class="btn yes" ?disabled=${c.busy} @click=${() => make(true)}>${t('Yes')}</button>
            </div>`;
    }

    /** The prompt did not release the messages' key: why, and it again or the screen lock alone. No way on without either. */
    #release() {
        const c = this.#control;
        return html`<p class=${c.pinError ? 'why' : 'blurb'} role=${c.pinError ? 'alert' : nothing}>
                ${c.pinError || t('Your fingerprint, face or screen lock is needed once to set the PIN.')}
            </p>
            <div class="buttons release">
                <button type="button" class="btn btn--quiet credential" ?disabled=${c.busy} @click=${() => this.#create(this.#bioWanted, true)}>${t('Use screen lock')}</button>
                <button type="button" class="btn again" ?disabled=${c.busy} @click=${() => this.#create(this.#bioWanted)}>${t('Try again')}</button>
            </div>`;
    }

    /** "Don't use database encryption" (the first start's): the owner's question, No the safe answer, and Back or a tap beside it the same. */
    async #plain() {
        const yes = await this.store.ui.confirm({
            title: t('Are you sure?'),
            text: t("This lowers security and lets anyone who gets access to the device's file system read your messages and files."),
            confirm: t('Yes'),
            cancel: t('No'),
            danger: true,
            safeFocus: true,
        });
        if (yes && this.isConnected) await this.#control.keepPlain();
    }

    #body(): TemplateResult {
        if (this.step === 'bio') return this.#bio();
        if (this.step === 'release') return this.#release();
        return this.#pad();
    }

    override render() {
        void this.rev;
        const title = this.#title();
        if (this.sheet) {
            const c = this.#control;
            return html`<aim-sheet data-sheet="app-pin" heading=${title}>
                <div class="body">
                    ${this.#body()}
                    ${c.busy
                        ? html`<span class="spinner" aria-hidden="true"></span>
                              <p class="blurb" role="status">
                                  ${c.progressTotal ? t('{done} of {total} files', { done: c.progressDone, total: c.progressTotal }) : t('Working…')}
                              </p>`
                        : nothing}
                </div>
            </aim-sheet>`;
        }
        return html`<div class="card" role="dialog" aria-modal="true" aria-label=${title}>
            <div class="title">${icon('lock', 22)}<h2>${title}</h2></div>
            ${this.#body()}
        </div>`;
    }
}

registerDialog(
    'app-pin',
    { surfaces: ['modal'], width: '380px' },
    (props, { store, close }) => html`<aim-pin-steps sheet .store=${store} .mode=${(props.mode as PinMode) ?? 'create'} .done=${close}></aim-pin-steps>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-pin-steps': AimPinSteps;
    }
}
