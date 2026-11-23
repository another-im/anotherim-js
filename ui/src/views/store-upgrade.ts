import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { storeUpgrade, type StoreUpgrade, type UpgradeRow } from '../state/store-upgrade.js';
import { sharedStyles } from './shared-styles.js';
import { t } from '../i18n/index.js';

/**
 * "Updating your messages…": the whole window while an account's store does
 * its one-time work at the first open after an update (`state/store-upgrade.ts`,
 * libtacky's `storage <Upgrading>`/`<Upgraded>`). The user (2026-11-23): the
 * five seconds a 400,000-message store takes must not look like a hang, so
 * this says what is happening, with a bar per account (done of total), asks
 * nothing and has no buttons -- there is nothing to decide -- and goes by
 * itself at `<Upgraded>`. Past half a minute it adds "This happens once.",
 * which is all the explanation there is. Drawn over everything, on the
 * theme's background, as the storage gate's waits are; the same on the
 * desktop, the phone and in the browser, since the events are the backend's.
 */
@customElement('aim-store-upgrade')
export class AimStoreUpgrade extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                z-index: 60;
                display: flex;
                flex-direction: column;
                align-items: center;
                overflow-y: auto;
                padding: var(--gutter);
                background: var(--background);
                color: var(--text-primary);
            }

            :host([hidden]) {
                display: none;
            }

            .wait {
                display: grid;
                gap: 18px;
                width: min(320px, 100%);
                margin-block: auto;
                text-align: center;
            }

            .title {
                margin: 0;
                font-size: var(--font-size-large);
                font-weight: 500;
            }

            .rows {
                display: grid;
                gap: 14px;
            }

            .row {
                display: grid;
                gap: 6px;
            }

            .who,
            .count,
            .once {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .who {
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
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

            @media (prefers-reduced-motion: reduce) {
                .bar span {
                    transition: none;
                }

                .bar.indeterminate span {
                    animation-duration: 3s;
                }
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #upgrade: StoreUpgrade | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#upgrade = storeUpgrade(this.store);
        this.#off = this.#upgrade.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate() {
        this.hidden = !this.#upgrade?.active;
    }

    override render() {
        const u = this.#upgrade;
        if (!u?.active) return nothing;
        const rows = u.rows;
        return html`<div class="wait" role="status" aria-live="polite" aria-busy="true">
            <p class="title">${t('Updating your messages…')}</p>
            <div class="rows">${rows.map((r) => this.#row(r, rows.length > 1))}</div>
            ${u.patient ? html`<p class="once">${t('This happens once.')}</p>` : nothing}
        </div>`;
    }

    /** One account's bar; its address above it only when more than one store is at work. */
    #row(r: UpgradeRow, named: boolean) {
        const known = r.total > 0;
        const pct = known ? Math.min(100, Math.round((r.done / r.total) * 100)) : 0;
        return html`<div class="row" data-acc=${r.acc}>
            ${named ? html`<p class="who">${r.acc}</p>` : nothing}
            ${known
                ? html`<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax=${r.total} aria-valuenow=${r.done}>
                      <span style="width:${pct}%"></span>
                  </div>`
                : html`<div class="bar indeterminate" role="progressbar"><span></span></div>`}
            ${known ? html`<p class="count">${t('{done} of {total}', { done: r.done, total: r.total })}</p>` : nothing}
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-store-upgrade': AimStoreUpgrade;
    }
}
