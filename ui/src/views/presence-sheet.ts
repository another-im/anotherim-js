import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { presenceTone } from '../state/chat-actions.js';
import { ownPresence } from '../state/own-presence.js';
import { showText, type Show } from '../state/peer-presence.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';

/** The five a person can choose, in PresencePopover.qml's order. */
export const SHOWS: readonly Show[] = ['available', 'chat', 'away', 'xa', 'dnd'];

/**
 * Our own presence: `PresencePopover.qml`, what a tap on the Qt chat list
 * header's own line opens. One of five shows, each with its dot, and the
 * status text under it; Set sends both through tacky's `presence set`, which
 * keeps them for the next bind as well.
 */
@customElement('aim-presence-sheet')
export class AimPresenceSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 340px;
            }

            .shows {
                display: flex;
                flex-direction: column;
                gap: 2px;
                margin: 0 0 12px;
            }

            .show {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 10px;
                border: 0;
                border-radius: var(--radius-control);
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                text-align: left;
                cursor: pointer;
            }

            .show:hover {
                background: var(--menu-hover);
            }

            .show[aria-checked='true'] {
                background: var(--selection);
            }

            .dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                background: var(--text-dim);
                flex: none;
            }

            .dot--good {
                background: var(--positive);
            }

            .dot--busy {
                background: var(--warning);
            }

            .dot--bad {
                background: var(--negative);
            }

            .show .check {
                margin-left: auto;
                color: var(--accent);
                visibility: hidden;
            }

            .show[aria-checked='true'] .check {
                visibility: visible;
            }

            .buttons {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                margin: 12px 0 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private show: Show = 'available';

    @state() private status = '';

    @state() private busy = false;

    @state() private error = '';

    /** Set once the person has changed something: tacky's answer no longer reseeds the form. */
    #touched = false;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // `presence own` may still be on its way when the sheet opens; the
        // form follows what comes back until the person starts editing.
        this.#seed();
        this.#off = ownPresence(this.store).subscribe(() => {
            if (!this.#touched) this.#seed();
        });
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    #seed() {
        const me = ownPresence(this.store).of(this.acc);
        this.show = me.show === 'offline' ? 'available' : me.show;
        this.status = me.status;
    }

    override render() {
        return html`<aim-sheet heading=${t('Your status')}>
            <form @submit=${this.#set}>
                <div class="shows" role="radiogroup" aria-label=${t('Presence')}>
                    ${SHOWS.map(
                        (s) => html`<button
                            type="button"
                            class="show"
                            role="radio"
                            data-show=${s}
                            aria-checked=${this.show === s ? 'true' : 'false'}
                            @click=${() => {
                                this.#touched = true;
                                this.show = s;
                            }}
                        >
                            <span class="dot dot--${presenceTone(s) || 'off'}"></span>
                            <span>${showText(s)}</span>
                            <span class="check" aria-hidden="true">✓</span>
                        </button>`,
                    )}
                </div>
                <div class="field">
                    <label class="top" for="presence-status">${t('Status')}</label>
                    <input
                        id="presence-status"
                        type="text"
                        maxlength="200"
                        autocomplete="off"
                        placeholder=${t('What you are up to (optional)')}
                        .value=${this.status}
                        @input=${(e: Event) => {
                            this.#touched = true;
                            this.status = (e.target as HTMLInputElement).value;
                        }}
                    />
                </div>
                ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
                <div class="buttons">
                    <button class="btn btn--quiet cancel" type="button" @click=${this.#close}>${t('Cancel')}</button>
                    <button class="btn set" type="submit" ?disabled=${this.busy}>${t('Set')}</button>
                </div>
            </form>
        </aim-sheet>`;
    }

    #set = async (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            await ownPresence(this.store).set(this.acc, this.show, this.status);
            this.#close();
        } catch (err) {
            this.error = err instanceof Error ? err.message : String(err);
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('presence', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-presence-sheet .store=${store} .acc=${acc}></aim-presence-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-presence-sheet': AimPresenceSheet;
    }
}
