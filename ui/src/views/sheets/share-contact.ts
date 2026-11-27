import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { ChatEntry, RosterItem } from '../../protocol/model.js';
import { chatAcc } from '../../protocol/model.js';
import { isMtproto } from '../../state/mtproto.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { registerDialog } from './registry.js';
import '../sheet.js';
import { pickRow } from '../list-row.js';
import { errorText } from '../../state/observable.js';
import { isSecret } from '../../state/secret-chat.js';
import { shownJid } from '../../protocol/jid.js';

/** What a search names, by its name or address, sorted by name. */
function named<T extends { jid: string; name?: string | null }>(items: T[], query: string): T[] {
    const q = query.trim().toLowerCase();
    return items
        .filter((r) => !q || (r.name ?? '').toLowerCase().includes(q) || r.jid.toLowerCase().includes(q))
        .sort((a, b) => (a.name || a.jid).localeCompare(b.name || b.jid));
}

/** The roster's people a search names, by name: the chat's own peer left out (sharing them with themselves says nothing). */
export function shareable(roster: readonly RosterItem[], query: string, chat: string): RosterItem[] {
    return named(
        roster.filter((r) => r.jid !== chat && r.jid.includes('@')),
        query,
    );
}

/**
 * The chats a contact's card may go to (Share contact… on their page): the
 * account's chats, rooms included, by name; not the contact's own chat and
 * no Telegram secret chat, which carries files alone.
 */
export function shareTargets(chats: readonly ChatEntry[], acc: string, query: string, contact: string): ChatEntry[] {
    return named(
        chats.filter((c) => chatAcc(c, acc) === acc && c.jid !== contact && !isMtproto(c) && !isSecret(c)),
        query,
    );
}

/**
 * "Contact", from the composer's attach menu: a contact of the roster to
 * share into the chat as a card (https://ns.another.im/contact/0, `message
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
    /** The chat the card goes to (the attach menu's). */
    @property({ type: String }) jid = '';
    /**
     * The other way round (Share contact… on a contact's page): this
     * contact's card, and the chat it goes to picked here; the chat opens
     * once it went.
     */
    @property({ type: String }) contact = '';
    @property({ type: String }) contactName = '';

    @state() private query = '';
    @state() private error = '';

    override render() {
        if (this.contact) {
            const chats = shareTargets(this.store.state.chats, this.acc, this.query, this.contact);
            return this.#list(t('Share contact to…'), 'chats', chats, (c) => this.#sendTo(c), t('No conversations yet.'));
        }
        const people = shareable(this.store.state.roster, this.query, this.jid);
        return this.#list(t('Share a contact'), 'people', people, (r) => this.#send(r), t('No contacts yet.'));
    }

    #list<T extends { jid: string; name?: string | null; groupchat?: boolean }>(heading: string, cls: string, items: T[], pick: (x: T) => void, none: string) {
        return html`<aim-sheet data-sheet="share-contact" heading=${heading}>
            <input
                type="search"
                placeholder=${t('Search')}
                aria-label=${t('Search')}
                .value=${this.query}
                @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
            />
            ${items.length
                ? html`<ul class="rows ${cls}">
                      ${items.map((x) =>
                          pickRow({
                              rowData: { jid: x.jid },
                              avatar: { acc: this.acc, jid: x.jid, name: x.name || shownJid(x.jid), room: !!x.groupchat },
                              title: x.name || shownJid(x.jid),
                              sub: x.name ? shownJid(x.jid) : undefined,
                              onOpen: () => pick(x),
                          }),
                      )}
                  </ul>`
                : html`<p class="caption">${this.query.trim() ? t('Nothing matches.') : none}</p>`}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
        </aim-sheet>`;
    }

    async #sendTo(c: ChatEntry) {
        this.error = '';
        try {
            await this.store.api.wire.message.send_contact({
                acc: this.acc,
                jid: c.jid,
                contact_jid: this.contact,
                ...(this.contactName ? { name: this.contactName } : {}),
            });
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
            this.store.ui.closeKind('contact-info');
            await this.store.openChat(c.jid, this.acc);
        } catch (err) {
            this.error = errorText(err);
        }
    }

    async #send(r: RosterItem) {
        this.error = '';
        try {
            await this.store.api.wire.message.send_contact({ acc: this.acc, jid: this.jid, contact_jid: r.jid, ...(r.name ? { name: r.name } : {}) });
            this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
        } catch (err) {
            this.error = errorText(err);
        }
    }
}

registerDialog('share-contact', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-share-contact
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .contact=${String(props.contact ?? '')}
        .contactName=${String(props.name ?? '')}
    ></aim-share-contact>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-share-contact': AimShareContact;
    }
}
