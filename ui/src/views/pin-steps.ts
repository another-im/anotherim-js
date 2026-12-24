import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { PIN_OFFERED, storageControl, type StorageControl } from '../state/storage.js';
import { onStoreOpen, type Store } from '../state/store.js';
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
 * question, or "Don't encrypt the database" behind its two questions;
 * `encrypt`, the same from Settings' switch, without that way out;
 * `create`, a PIN for an open store from before the PIN: its old wrap, which
 * the screen lock opens too, goes, so the fingerprint is asked about anew;
 * `change`, the old PIN (or the fingerprint), then the new one twice;
 * `bio-on` and `bio-off`, the PIN, to turn the fingerprint on or off.
 */
export type PinMode = 'first' | 'encrypt' | 'create' | 'change' | 'bio-on' | 'bio-off';

type Step = 'old' | 'new' | 'again' | 'bio' | 'sure' | 'plain';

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

            .unrecoverable {
                text-align: center;
            }

            /* The consent itself: as readable as the warning over it. */
            label.check.consent {
                display: flex;
                align-items: flex-start;
                gap: 8px;
                color: var(--text-primary);
                font-size: inherit;
                cursor: pointer;
            }

            label.check.consent input {
                flex: none;
                width: 18px;
                height: 18px;
                margin: 2px 0 0;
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
    /** "Yes, I want it no matter what" is ticked. */
    @state() private ticked = false;
    @state() private rev = 0;

    #old = '';
    #pin = '';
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
        this.ticked = false;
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
                if (this.mode === 'change') return void this.#run(this.#control.changePin(this.#old, pin));
                if (this.#control.pinState.canBiometrics) return this.#go('bio');
                return void this.#run(this.#control.createPin(pin, false));
        }
    }

    /** One action out: done closes the steps; a refusal is said where it can be answered. */
    async #run(action: Promise<boolean>) {
        if (await action) {
            this.#forget();
            this.done();
            return;
        }
        // A creation refused: the PIN is not made, with the fingerprint or
        // without. Back at the first keypad with the reason over it, where
        // "Don't encrypt the database" is, not left between Yes and Not now.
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
            case 'sure':
                return t('Are you sure?');
            case 'plain':
                return t("Don't encrypt the database");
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
                ${this.step === 'new' ? html`<p class="blurb unrecoverable">${t('A forgotten PIN cannot be recovered.')}</p>` : nothing}
                ${this.step === 'again' ? html`<div class="more"><button type="button" class="back" @click=${() => this.#go('new')}>${t('Back')}</button></div>` : nothing}
                ${this.mode === 'first' && this.step === 'new'
                    ? html`<div class="more"><button type="button" class="no-encrypt" @click=${() => this.#go('sure')}>${t("Don't encrypt the database")}</button></div>`
                    : nothing}
            </div>
            ${(this.mode === 'change' || this.mode === 'bio-off') && old && c.pinState.biometrics
                ? html`<div class="more"><button type="button" class="forgot" @click=${() => this.#forgot()}>${t('Forgot PIN?')}</button></div>`
                : nothing}`;
    }

    #bio() {
        const c = this.#control;
        const make = (on: boolean) => void this.#run(c.createPin(this.#pin, on));
        return html`${c.pinError ? html`<p class="why" role="alert">${c.pinError}</p>` : nothing}
            <div class="buttons">
                <button type="button" class="btn btn--quiet not-now" ?disabled=${c.busy} @click=${() => make(false)}>${t('Not now')}</button>
                <button type="button" class="btn yes" ?disabled=${c.busy} @click=${() => make(true)}>${t('Yes')}</button>
            </div>`;
    }

    #sure() {
        return html`<div class="buttons">
            <button type="button" class="btn btn--quiet cancel" @click=${() => this.#go('new')}>${t('Cancel')}</button>
            <button type="button" class="btn yes" @click=${() => this.#go('plain')}>${t('Yes')}</button>
        </div>`;
    }

    #plain() {
        return html`<p class="warning">${t("Your messages can be read by anyone who gets access to the phone's file system.")}</p>
            <label class="check consent">
                <input type="checkbox" .checked=${this.ticked} @change=${(e: Event) => (this.ticked = (e.target as HTMLInputElement).checked)} />
                ${t('Yes, I want it no matter what')}
            </label>
            <div class="buttons">
                <button type="button" class="btn btn--quiet cancel" @click=${() => this.#go('new')}>${t('Cancel')}</button>
                <button type="button" class="btn btn--danger ok" ?disabled=${!this.ticked} @click=${() => void this.#control.keepPlain()}>${t('OK')}</button>
            </div>`;
    }

    #body(): TemplateResult {
        if (this.step === 'bio') return this.#bio();
        if (this.step === 'sure') return this.#sure();
        if (this.step === 'plain') return this.#plain();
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
        const alert = this.step === 'sure' || this.step === 'plain';
        return html`<div class="card" role=${alert ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label=${title}>
            <div class="title">${icon(alert ? 'triangleAlert' : 'lock', 22)}<h2>${title}</h2></div>
            ${this.#body()}
        </div>`;
    }
}

registerDialog(
    'app-pin',
    { surfaces: ['modal'], width: '380px' },
    (props, { store, close }) => html`<aim-pin-steps sheet .store=${store} .mode=${(props.mode as PinMode) ?? 'create'} .done=${close}></aim-pin-steps>`,
);

/**
 * An install from before the PIN: offered once, after the messages opened
 * (docs/android-pin.md). Later is remembered; Settings has it from then on.
 */
export async function offerPin(store: Store): Promise<void> {
    const c = storageControl(store);
    if (!c.pinShell || c.pinSet || store.state.storageStatus !== 'unlocked') return;
    if ((await store.settings.read(PIN_OFFERED).catch(() => '1')) === '1') return;
    await c.readSlots();
    // A fingerprint's store, split; not over a question already asked, which it would answer: at the next start then.
    if (!c.split || !c.deviceOn || store.ui.state.dialog || store.ui.state.sheets.length) return;
    const create = await store.ui.confirm({
        title: t('Create a PIN?'),
        text: t('It opens your messages when the fingerprint does not work.'),
        confirm: t('Create'),
        cancel: t('Later'),
    });
    store.settings.set(PIN_OFFERED, '1');
    if (create) store.ui.open('app-pin', { mode: 'create' });
}

onStoreOpen((store) => void offerPin(store).catch(() => undefined));

declare global {
    interface HTMLElementTagNameMap {
        'aim-pin-steps': AimPinSteps;
    }
}
