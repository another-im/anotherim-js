import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { encryptionOffer, type EncryptionOffer } from '../state/encryption-offer.js';
import { copyText } from '../state/clipboard.js';
import { androidFiles } from '../state/android-files.js';
import { saveCancelled } from '../protocol/transport.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import logo from './anotherim-logo.svg';
import './sheet.js';

/**
 * The question's words, the first start's and Preferences' alike (the user
 * chose them on 2026-10-13, once the app lock became the device's own and the
 * PIN the earlier words named was gone).
 */
export function encryptionPitch(): string {
    return t(
        'another.im can encrypt your data with a key kept by this device; your recovery key opens it anywhere else. Keep the recovery key safe: without it and this device, your data cannot be recovered.',
    );
}

/**
 * "Encrypt your data" (`state/encryption-offer.ts`; the user, 2026-10-12:
 * "Enable database encryption and set PIN code? … After we create PIN code
 * -- ask user to save recovery key. it won't be shown"): the question, the
 * store encrypted with the app lock turned on -- the system's own prompt
 * standing for the PIN, which the app no longer keeps -- then "Save your
 * recovery key" with Copy, Save as file and "I have saved the recovery
 * key". The welcome screen's first screen on a first start, and the
 * `encrypt-storage` sheet (`now`: from Preferences, which asked already).
 * Fires `done`.
 */
@customElement('aim-encryption-offer')
export class AimEncryptionOffer extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                gap: 12px;
                min-height: 100%;
            }

            .grow {
                flex: 1;
                min-height: 12px;
            }

            .hero {
                position: relative;
                align-self: center;
                display: grid;
                place-items: center;
                width: 116px;
                aspect-ratio: 1;
                margin: 4vh 0 2vh;
                border-radius: 26%;
                background: linear-gradient(160deg, var(--accent2), var(--accent-deep));
                box-shadow: 0 10px 40px color-mix(in srgb, var(--accent) 40%, transparent);
            }

            .hero img {
                width: 72%;
            }

            .hero .badge {
                position: absolute;
                right: -10px;
                bottom: -10px;
                display: grid;
                place-items: center;
                width: 42px;
                height: 42px;
                border-radius: 50%;
                background: var(--background);
                color: var(--accent);
                box-shadow: 0 2px 10px rgb(0 0 0 / 0.2);
            }

            h1 {
                margin: 0;
                font-size: 24px;
                font-weight: 700;
                line-height: 1.25;
            }

            .center {
                text-align: center;
            }

            p {
                margin: 0;
                color: var(--text-dim);
                font-size: 15px;
                line-height: 1.45;
            }

            /* Three groups a line, two lines: easy to copy out by hand. */
            .phrase {
                display: grid;
                grid-template-columns: repeat(3, auto);
                justify-content: center;
                gap: 10px 18px;
                margin: 6px 0 0;
                padding: 18px 12px;
                border-radius: var(--radius-card);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                color: var(--text-primary);
                font-family: var(--font-mono);
                font-size: 18px;
                letter-spacing: 1px;
                user-select: all;
            }

            .pair {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 10px;
            }

            .pair .btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                min-height: 44px;
                border: 0;
                border-radius: var(--radius-control);
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
                font-weight: 700;
            }

            .warn {
                display: flex;
                gap: 10px;
                align-items: flex-start;
                font-size: var(--font-size-small);
            }

            .warn .icon {
                flex: none;
                color: var(--warning);
            }

            .check {
                display: flex;
                align-items: center;
                gap: 10px;
                color: var(--text-primary);
                font-size: 15px;
                cursor: pointer;
            }

            .check input {
                width: 20px;
                height: 20px;
                margin: 0;
                accent-color: var(--accent);
            }

            .go {
                width: 100%;
                min-height: 50px;
                border-radius: var(--radius-control);
                font-size: 16px;
                font-weight: 700;
            }

            .later {
                width: 100%;
                min-height: 44px;
                border-radius: var(--radius-control);
                font-weight: 700;
                color: var(--accent);
            }

            .error {
                margin: 0;
                text-align: center;
            }

            .note {
                color: var(--warning);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) offer: EncryptionOffer | null = null;
    /** For "Save as file"; without one the button is not drawn. */
    @property({ attribute: false }) store: Store | null = null;
    /** Start the run at once (Preferences asked already). */
    @property({ type: Boolean }) now = false;
    @state() private saved = false;
    @state() private copied = false;
    @state() private filed = false;

    #off: (() => void) | undefined;
    #started = false;

    override willUpdate() {
        if (this.offer && !this.#off) this.#off = this.offer.subscribe(() => this.requestUpdate());
        if (this.offer && this.now && !this.#started) {
            this.#started = true;
            void this.offer.enable();
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const o = this.offer;
        if (!o) return nothing;
        if (o.stage === 'phrase') return this.#phrase(o);
        if (o.stage === 'enabling') {
            return html`<div class="grow"></div>
                <div class="hero" aria-hidden="true"><img src=${logo} alt="" /><span class="badge">${icon('lock', 22)}</span></div>
                <h1 class="center">${t('Encrypting…')}</h1>
                <p class="center" role="status">${t('Everything stored on this device is being rewritten, encrypted. It can take a while.')}</p>
                <div class="grow"></div>`;
        }
        return html`<div class="grow"></div>
            <div class="hero" aria-hidden="true"><img src=${logo} alt="" /><span class="badge">${icon('lock', 22)}</span></div>
            <div class="grow"></div>
            <h1 class="center">${t('Encrypt your data?')}</h1>
            <p class="center">${encryptionPitch()}</p>
            ${o.error ? html`<p class="error" role="alert">${o.error}</p>` : nothing}
            <button type="button" class="btn go enable" @click=${() => void o.enable()}>${t('Enable')}</button>
            ${this.now
                ? nothing
                : html`<button
                      type="button"
                      class="btn btn--quiet later"
                      @click=${() => {
                          o.later();
                          this.#done();
                      }}
                  >
                      ${t('Not now')}
                  </button>`}`;
    }

    #phrase(o: EncryptionOffer) {
        const groups = o.phrase.split('-');
        return html`<h1>${t('Save your recovery key')}</h1>
            <p>${t('It opens your data if this device loses its key: after a reset, or on a new device. It is not shown again.')}</p>
            <p class="phrase" aria-label=${t('Recovery key')}>${groups.map((g) => html`<span>${g}</span>`)}</p>
            <div class="pair">
                <button
                    type="button"
                    class="btn btn--quiet copy"
                    @click=${async () => {
                        this.copied = await copyText(o.phrase);
                    }}
                >
                    ${icon(this.copied ? 'check' : 'contentCopy', 18)} ${this.copied ? t('Copied') : t('Copy')}
                </button>
                ${this.store
                    ? html`<button type="button" class="btn btn--quiet save-file" @click=${() => void this.#saveFile(o)}>
                          ${icon(this.filed ? 'check' : 'download', 18)} ${this.filed ? t('Saved') : t('Save as file')}
                      </button>`
                    : nothing}
            </div>
            <p class="warn">${icon('triangleAlert', 18)}<span>${t('Keep it somewhere other than this device: a password manager, or on paper.')}</span></p>
            ${o.error ? html`<p class="note" role="alert">${o.error}</p>` : nothing}
            <label class="check">
                <input
                    type="checkbox"
                    class="written"
                    .checked=${this.saved}
                    @change=${(e: Event) => (this.saved = (e.target as HTMLInputElement).checked)}
                />
                ${t('I have saved the recovery key')}
            </label>
            <div class="grow"></div>
            <button
                type="button"
                class="btn go phrase-done"
                ?disabled=${!this.saved}
                @click=${() => {
                    o.confirmPhrase();
                    this.#done();
                }}
            >
                ${t('Continue')}
            </button>`;
    }

    async #saveFile(o: EncryptionOffer) {
        const store = this.store;
        if (!store) return;
        const text = `${t('another.im recovery key')}\n\n${o.phrase}\n`;
        try {
            const where = await store.saveBytes('another-im-recovery-key.txt', new TextEncoder().encode(text), 'text/plain');
            this.filed = true;
            if (androidFiles()) store.ui.toast(t('Saved to Downloads'));
            else if (where) store.ui.toast(t('Saved to {path}.', { path: where }), 5000);
        } catch (err) {
            if (saveCancelled(err)) return;
            store.ui.toast(t('Could not save the file.'), 5000);
        }
    }

    #done() {
        this.dispatchEvent(new CustomEvent('done', { bubbles: true, composed: true }));
    }
}

/**
 * The run as a sheet: from Preferences (`now`) or after a sign-up. It closes
 * itself when done; a run under way is not cut short by the scrim, as the
 * key must be seen.
 */
registerSheet('encrypt-storage', (props, { store }) => {
    const close = (e: Event) => e.target?.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    return html`<aim-sheet heading=${t('Encrypt local storage')}>
        <aim-encryption-offer
            .offer=${encryptionOffer(store)}
            .store=${store}
            ?now=${!!props.now}
            @done=${close}
        ></aim-encryption-offer>
    </aim-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-encryption-offer': AimEncryptionOffer;
    }
}
