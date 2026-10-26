import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { RosterItem } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { registerSheet } from './registry.js';
import '../sheet.js';
import '../avatar.js';

/** The roster's people a search names, by name: the chat's own peer left out (sharing them with themselves says nothing). */
export function shareable(roster: readonly RosterItem[], query: string, chat: string): RosterItem[] {
    const q = query.trim().toLowerCase();
    return roster
        .filter((r) => r.jid !== chat && r.jid.includes('@'))
        .filter((r) => !q || (r.name ?? '').toLowerCase().includes(q) || r.jid.toLowerCase().includes(q))
        .sort((a, b) => (a.name || a.jid).localeCompare(b.name || b.jid));
}

/**
 * "Contact", from the composer's attach menu: a contact of the roster to
 * share into the chat as a card (urn:tacky:contact:0, `message
 * send_contact`), its JID and the name the roster gives it. A tap sends.
 */
@customElement('aim-share-contact')
export class AimShareContact extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            input[type='search'] {
                margin-bottom: 8px;
            }

            aim-avatar {
                flex: none;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The chat the card goes to. */
    @property({ type: String }) jid = '';

    @state() private query = '';
    @state() private error = '';

    override render() {
        const people = shareable(this.store.state.roster, this.query, this.jid);
        return html`<aim-sheet heading=${t('Share a contact')}>
            <input
                type="search"
                placeholder=${t('Search')}
                aria-label=${t('Search')}
                .value=${this.query}
                @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
            />
            ${people.length
                ? html`<ul class="rows people">
                      ${people.map(
                          (r) => html`<li>
                              <button class="pick" data-jid=${r.jid} @click=${() => this.#send(r)}>
                                  <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${r.name || r.jid}></aim-avatar>
                                  <span class="two"><span class="l1">${r.name || r.jid}</span>${r.name ? html`<span class="l2">${r.jid}</span>` : nothing}</span>
                              </button>
                          </li>`,
                      )}
                  </ul>`
                : html`<p class="caption">${this.query.trim() ? t('Nothing matches.') : t('No contacts yet.')}</p>`}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        </aim-sheet>`;
    }

    async #send(r: RosterItem) {
        this.error = '';
        try {
            await this.store.api.wire.message.send_contact({ acc: this.acc, jid: this.jid, contact_jid: r.jid, ...(r.name ? { name: r.name } : {}) });
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        } catch (err) {
            this.error = err instanceof Error ? err.message : String(err);
        }
    }
}

registerSheet('share-contact', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-share-contact .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-share-contact>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-share-contact': AimShareContact;
    }
}
