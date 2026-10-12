import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { encryptionOffer, type EncryptionOffer } from '../state/encryption-offer.js';
import { copyText } from '../state/clipboard.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import './sheet.js';

/**
 * "Protect your messages on this device" (`state/encryption-offer.ts` has
 * the rule): Enable (recommended) or Not now; then the store is encrypted
 * with a recovery phrase the app draws and this device's key beside it, and
 * the phrase is shown once -- "Write down your recovery phrase", Copy, and
 * "I have written it down" before Continue.
 *
 * Drawn by the welcome screen in place of the sign-in card on a first start,
 * and as the `encrypt-storage` sheet: from Preferences ("Encrypt local
 * storage…", `now`: the run starts at once, the question having been asked
 * there) and after a sign-up that never met the question. Fires `done` when
 * the phrase has been written down, or Not now was chosen.
 */
@customElement('aim-encryption-offer')
export class AimEncryptionOffer extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: grid;
                gap: 12px;
            }

            .badge {
                justify-self: center;
                display: grid;
                place-items: center;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                background: color-mix(in srgb, var(--accent) 16%, transparent);
                color: var(--accent);
            }

            h2 {
                margin: 0;
                text-align: center;
                font-size: var(--font-size-large);
            }

            .tag {
                justify-self: center;
                padding: 2px 8px;
                border-radius: 999px;
                background: color-mix(in srgb, var(--positive) 16%, transparent);
                color: var(--positive);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                text-transform: uppercase;
                letter-spacing: 0.4px;
            }

            p {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                line-height: 1.45;
                text-align: center;
            }

            /* Three groups a line, two lines: easy to copy out by hand. */
            .phrase {
                display: grid;
                grid-template-columns: repeat(3, auto);
                justify-content: center;
                gap: 6px 14px;
                margin: 0;
                padding: 14px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                color: var(--text-primary);
                font-family: var(--font-mono);
                font-size: 17px;
                letter-spacing: 1px;
                user-select: all;
            }

            .copy {
                justify-self: center;
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }

            .check {
                display: flex;
                align-items: center;
                gap: 8px;
                color: var(--text-primary);
                font-size: var(--font-size);
                cursor: pointer;
            }

            .check input {
                width: 18px;
                height: 18px;
                margin: 0;
                accent-color: var(--accent);
            }

            .go {
                width: 100%;
                min-height: 44px;
                border-radius: var(--radius-card);
                font-size: 15px;
                font-weight: 700;
            }

            .later {
                width: 100%;
                min-height: 40px;
                border-radius: var(--radius-card);
            }

            .error,
            .warn {
                margin: 0;
                text-align: center;
            }

            .warn {
                color: var(--warning);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) offer: EncryptionOffer | null = null;
    /** Start the run at once (Preferences asked already). */
    @property({ type: Boolean }) now = false;

    @state() private written = false;
    @state() private copied = false;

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
            return html`<div class="badge" aria-hidden="true">${icon('lock', 24)}</div>
                <h2>${t('Encrypting…')}</h2>
                <p role="status">${t('Everything stored on this device is being rewritten, encrypted. It can take a while.')}</p>`;
        }
        const where =
            o.key === 'os-keyring'
                ? t('Your messages are kept encrypted on this computer, with the key held by the system’s keyring.')
                : t('Your messages are kept encrypted on this device, with the key held by its secure hardware. It opens by itself; nobody who copies the files can read them.');
        return html`<div class="badge" aria-hidden="true">${icon('shieldCheck', 26)}</div>
            <h2>${t('Protect your messages on this device')}</h2>
            <span class="tag">${t('Recommended')}</span>
            <p>${where}</p>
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
                      </button>
                      <p class="small">${t('You can change this later in Preferences.')}</p>`}`;
    }

    #phrase(o: EncryptionOffer) {
        const groups = o.phrase.split('-');
        return html`<div class="badge" aria-hidden="true">${icon('lock', 24)}</div>
            <h2>${t('Write down your recovery phrase')}</h2>
            <p>
                ${t('It opens your messages if this device’s key is lost: after a reset, on a new device, or when the system forgets the key. It is shown only now.')}
            </p>
            <p class="phrase" aria-label=${t('Recovery phrase')}>${groups.map((g) => html`<span>${g}</span>`)}</p>
            <button
                type="button"
                class="btn btn--quiet copy"
                @click=${async () => {
                    this.copied = await copyText(o.phrase);
                }}
            >
                ${icon('contentCopy', 16)} ${this.copied ? t('Copied') : t('Copy')}
            </button>
            ${o.error ? html`<p class="warn" role="alert">${o.error}</p>` : nothing}
            <label class="check">
                <input
                    type="checkbox"
                    class="written"
                    .checked=${this.written}
                    @change=${(e: Event) => (this.written = (e.target as HTMLInputElement).checked)}
                />
                ${t('I have written it down')}
            </label>
            <button
                type="button"
                class="btn go phrase-done"
                ?disabled=${!this.written}
                @click=${() => {
                    o.confirmPhrase();
                    this.#done();
                }}
            >
                ${t('Continue')}
            </button>`;
    }

    #done() {
        this.dispatchEvent(new CustomEvent('done', { bubbles: true, composed: true }));
    }
}

/**
 * The run as a sheet: from Preferences (`now`) or after a sign-up. It closes
 * itself when done; a run under way is not cut short by the scrim, as the
 * phrase must be seen.
 */
registerSheet('encrypt-storage', (props, { store }) => {
    const close = (e: Event) => e.target?.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    return html`<aim-sheet heading=${t('Encrypt local storage')}>
        <aim-encryption-offer .offer=${encryptionOffer(store)} ?now=${!!props.now} @done=${close}></aim-encryption-offer>
    </aim-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-encryption-offer': AimEncryptionOffer;
    }
}
