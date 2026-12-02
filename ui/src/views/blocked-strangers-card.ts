import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { blockedStrangers, type BlockedSender } from '../state/blocked-strangers.js';
import { sharedStyles } from './shared-styles.js';
import { requestRow, requestRowStyles } from './list-row.js';
import './add-contact-sheet.js';
import { shownJid } from '../protocol/jid.js';

const styles = css`
    .more {
        display: block;
        padding: 4px var(--list-gutter) 8px;
        background: var(--surface);
    }
`;

/**
 * The senders drawn while the card is folded: it sits over the chat list,
 * and a spam wave's fifty notices must not push the conversations off the
 * screen. The rest are a "Show more" away.
 */
export const SHOWN_STRANGERS = 3;

/**
 * A stranger's dropped messages, over the conversation list beside the room
 * invitations (state/blocked-strangers.ts): one quiet row per sender, "<name>
 * wrote to you" and why nothing arrived, with Add contact (the add-contact
 * sheet, prefilled) and Dismiss; a room's dropped invitation is "Invitation
 * to <room>" with Join room (the user, 2026-12-03: a MUX room's notice said
 * Add contact, which did nothing). Draws nothing at all while there is none,
 * and the first SHOWN_STRANGERS of them until "Show more" unfolds the rest.
 */
@customElement('aim-blocked-strangers-card')
export class AimBlockedStrangersCard extends LitElement {
    static override styles = [sharedStyles, requestRowStyles, styles];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** Whether every sender is drawn, not only the first SHOWN_STRANGERS. */
    @state() private unfolded = false;

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const offBlocked = blockedStrangers(this.store).subscribe(() => this.requestUpdate());
        const offStore = this.store.subscribe(() => this.requestUpdate());
        this.#unsubscribe = () => {
            offBlocked();
            offStore();
        };
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override render() {
        const rows = blockedStrangers(this.store).rows(this.acc);
        if (!rows.length) return nothing;
        const folded = !this.unfolded && rows.length > SHOWN_STRANGERS;
        const shown = folded ? rows.slice(0, SHOWN_STRANGERS) : rows;
        return html`${shown.map((r) => this.#row(r))}${
            rows.length > SHOWN_STRANGERS
                ? html`<div class="more">
                      <button class="btn btn--quiet toggle" @click=${() => (this.unfolded = !this.unfolded)}>
                          ${folded ? t('Show more') : t('Show fewer')}
                      </button>
                  </div>`
                : nothing
        }`;
    }

    /** The sender as a chat of ours names them, else their bare address. */
    #name(jid: string): string {
        return this.store.state.chats.find((c) => sameChat(c, this.acc, jid))?.name || shownJid(jid);
    }

    #row(r: BlockedSender) {
        const blocked = blockedStrangers(this.store);
        const kind = blocked.kind(this.acc, r.jid);
        if (kind?.room) {
            // A room's invitation the stranger rule dropped: joined, not added.
            const room = this.#name(r.jid) === shownJid(r.jid) && kind.name ? kind.name : this.#name(r.jid);
            return requestRow({
                jid: r.jid,
                avatar: { acc: this.acc, jid: r.jid, name: room },
                title: t('Invitation to {room}', { room }),
                lines: [{ cls: 'why', text: t('Invitations from people not in your contacts are off') }],
                buttons: html`<button class="btn btn--quiet dismiss" @click=${() => blocked.dismiss(this.acc, r.jid)}>${t('Dismiss')}</button>
                    <button class="btn join" @click=${() => void blocked.addContact(this.acc, r.jid)}>${t('Join room')}</button>`,
            });
        }
        const name = this.#name(r.jid);
        return requestRow({
            jid: r.jid,
            avatar: { acc: this.acc, jid: r.jid, name },
            title: t('{name} wrote to you', { name }),
            lines: [{ cls: 'why', text: t('Messages from people not in your contacts are off') }],
            buttons: html`<button class="btn btn--quiet dismiss" @click=${() => blocked.dismiss(this.acc, r.jid)}>${t('Dismiss')}</button>
                <button class="btn add" @click=${() => void blocked.addContact(this.acc, r.jid)}>${t('Add contact')}</button>`,
        });
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-blocked-strangers-card': AimBlockedStrangersCard;
    }
}
