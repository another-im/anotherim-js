import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { EncryptionOffer } from '../state/encryption-offer.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * The first start's "Protect your messages" card (`state/encryption-offer.ts`
 * has the rule): Enable (recommended) or Not now, then a passphrase to keep
 * as the way back, and the store is encrypted with its key held by this
 * device's hardware. Drawn by the welcome screen in place of the sign-in
 * card while it is up.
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

            form {
                display: grid;
                gap: 12px;
            }

            .field {
                margin: 0;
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

            .error {
                margin: 0;
                text-align: center;
            }
        `,
    ];

    @property({ attribute: false }) offer: EncryptionOffer | null = null;

    @state() private passphrase = '';
    @state() private repeat = '';

    #off: (() => void) | undefined;

    override willUpdate() {
        if (this.offer && !this.#off) this.#off = this.offer.subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const o = this.offer;
        if (!o) return nothing;
        const where =
            o.key === 'os-keyring'
                ? t('Your messages are kept encrypted on this computer, with the key held by the system’s keyring.')
                : t('Your messages are kept encrypted on this device, with the key held by its secure hardware. It opens by itself; nobody who copies the files can read them.');
        if (o.stage === 'ask') {
            return html`<div class="badge" aria-hidden="true">${icon('shieldCheck', 26)}</div>
                <h2>${t('Protect your messages on this device')}</h2>
                <span class="tag">${t('Recommended')}</span>
                <p>${where}</p>
                <button type="button" class="btn go enable" @click=${() => o.choose()}>${t('Enable')}</button>
                <button type="button" class="btn btn--quiet later" @click=${() => o.later()}>${t('Not now')}</button>
                <p class="small">${t('You can change this later in Preferences.')}</p>`;
        }
        const busy = o.stage === 'enabling';
        const mismatch = this.repeat !== '' && this.repeat !== this.passphrase;
        const ready = !busy && this.passphrase.length > 0 && this.repeat === this.passphrase;
        return html`<div class="badge" aria-hidden="true">${icon('lock', 24)}</div>
            <h2>${t('Choose a recovery passphrase')}</h2>
            <p>${t('This device opens your messages by itself. Keep this passphrase for the day it cannot, after a reset or on a new device.')}</p>
            <form
                @submit=${(e: Event) => {
                    e.preventDefault();
                    if (ready) void o.enable(this.passphrase);
                }}
            >
                <div class="field">
                    <label class="top" for="offer-pass">${t('Passphrase')}</label>
                    <input
                        id="offer-pass"
                        type="password"
                        autocomplete="new-password"
                        ?disabled=${busy}
                        .value=${this.passphrase}
                        @input=${(e: Event) => (this.passphrase = (e.target as HTMLInputElement).value)}
                    />
                </div>
                <div class="field">
                    <label class="top" for="offer-repeat">${t('Repeat passphrase')}</label>
                    <input
                        id="offer-repeat"
                        type="password"
                        autocomplete="new-password"
                        ?disabled=${busy}
                        .value=${this.repeat}
                        @input=${(e: Event) => (this.repeat = (e.target as HTMLInputElement).value)}
                    />
                </div>
                ${mismatch ? html`<p class="error" role="alert">${t('The passphrases do not match.')}</p>` : nothing}
                ${o.error ? html`<p class="error" role="alert">${o.error}</p>` : nothing}
                <button type="submit" class="btn go encrypt" ?disabled=${!ready}>${busy ? t('Encrypting…') : t('Encrypt')}</button>
            </form>
            <button type="button" class="btn btn--quiet later back" ?disabled=${busy} @click=${() => o.back()}>${t('Back')}</button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-encryption-offer': AimEncryptionOffer;
    }
}
