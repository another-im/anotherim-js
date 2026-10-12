import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { omemoDevices, type OmemoDevice } from '../state/omemo.js';
import { ownDevicesToReview } from '../state/own-review.js';
import { fingerprintGroups } from './fingerprint.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './sheet.js';

/**
 * The account's own devices that no longer receive encrypted messages
 * (`state/own-review.ts`): each with what that means and a one-tap Trust and
 * Verify (the QR code check, `verify-keys` on the account's own JID). In the
 * chat's Encryption information, and as the `own-review` sheet right after a
 * QR link verified this device. Draws nothing when none is left.
 */
@customElement('aim-own-review')
export class AimOwnReview extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            ul {
                display: grid;
                gap: 10px;
                margin: 0;
                padding: 0;
                list-style: none;
            }

            li {
                display: grid;
                gap: 8px;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid color-mix(in srgb, var(--warning) 45%, var(--hairline));
                background: color-mix(in srgb, var(--warning) 10%, var(--surface));
            }

            .why {
                display: flex;
                gap: 8px;
                margin: 0;
                font-size: var(--font-size-small);
                line-height: 1.4;
                color: var(--text-primary);
            }

            .why .icon {
                flex: none;
                color: color-mix(in srgb, var(--warning) 60%, var(--text-primary));
            }

            .fp {
                margin: 0;
                font-family: var(--font-mono);
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .buttons {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                justify-content: flex-end;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';

    #off: (() => void) | undefined;
    #watched = '';

    override willUpdate() {
        if (!this.store || !this.acc || this.#watched === this.acc) return;
        this.#off?.();
        this.#watched = this.acc;
        this.#off = omemoDevices(this.store, this.acc, this.acc).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
        this.#watched = '';
    }

    /** The own devices to show now. */
    get devices(): OmemoDevice[] {
        if (!this.store || !this.acc) return [];
        return ownDevicesToReview(omemoDevices(this.store, this.acc, this.acc));
    }

    override render() {
        const rows = this.devices;
        if (!rows.length) return nothing;
        const own = omemoDevices(this.store, this.acc, this.acc);
        return html`<ul>
            ${rows.map(
                (d) => html`<li class="own-device" data-device=${d.device}>
                    <p class="why">
                        ${icon('triangleAlert', 16)}
                        <span
                            >${t('Your device {name} is not verified, so it no longer receives encrypted messages. Verify it or trust it.', {
                                name: d.label || String(d.device),
                            })}</span
                        >
                    </p>
                    <p class="fp">${fingerprintGroups(d.fingerprint).join(' ')}</p>
                    <div class="buttons">
                        <button
                            type="button"
                            class="btn btn--quiet verify"
                            @click=${() => this.store.ui.open('verify-keys', { acc: this.acc, jid: this.acc })}
                        >
                            ${t('Verify')}
                        </button>
                        <button type="button" class="btn trust" @click=${() => own.setTrust(d.device, 'trusted')}>${t('Trust')}</button>
                    </div>
                </li>`,
            )}
        </ul>`;
    }
}

/** The one-time notice after a QR link verified this device, when other own devices are left out. */
registerSheet('own-review', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-sheet heading=${t('Your other devices')}>
        <p class="caption">
            ${t('Your devices verified each other through the QR code. From now on only verified or trusted devices of yours receive encrypted messages.')}
        </p>
        <aim-own-review .store=${store} .acc=${acc}></aim-own-review>
    </aim-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-own-review': AimOwnReview;
    }
}
