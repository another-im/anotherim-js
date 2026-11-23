import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { blockedStrangers, type BlockedSender } from '../state/blocked-strangers.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './add-contact-sheet.js';
import { shownJid } from '../protocol/jid.js';

/** The rows of the card, in the chat list's section strip and row rhythm. */
const rowStyles = css`
    /* Rows of the list's own scroller, and nothing at all while
       there is nothing to show. */
    :host {
        display: contents;
    }

    /* The chat list's own section strip and row rhythm (chat-row-styles.ts). */
    .label {
        padding: 10px var(--list-gutter) 4px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
        line-height: 1.3;
    }

    .row {
        display: flex;
        align-items: center;
        /* The buttons keep their captions whole; a language whose
           Add contact and Dismiss are long (Ukrainian, Lithuanian) wraps
           them under the name rather than crushing it to a sliver. */
        flex-wrap: wrap;
        gap: 8px var(--list-gutter);
        padding: 8px var(--list-gutter);
        background: var(--surface);
    }

    .row aim-avatar {
        --size: 40px;
    }

    .who {
        flex: 1;
        min-width: 5em;
        display: flex;
        flex-direction: column;
    }

    .name {
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .sub {
        color: var(--text-dim);
        font-size: var(--font-size-small);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .buttons {
        display: flex;
        gap: 4px;
        flex: 0 0 auto;
        margin-left: auto;
    }

    .more {
        display: block;
        padding: 4px var(--list-gutter) 8px;
        background: var(--surface);
    }
`;

/**
 * The senders drawn while the card is folded: it sits over the chat list,
 * and a spam wave's fifty notices must not push the conversations off the
 * screen (review 2026-11-08 J3). The rest are a "Show more" away.
 */
export const SHOWN_STRANGERS = 3;

/**
 * A stranger's dropped messages, over the conversation list beside the room
 * invitations (state/blocked-strangers.ts): one quiet row per sender, "<name>
 * wrote to you" and why nothing arrived, with Add contact (the add-contact
 * sheet, prefilled) and Dismiss. Draws nothing at all while there is none,
 * and the first SHOWN_STRANGERS of them until "Show more" unfolds the rest.
 */
@customElement('aim-blocked-strangers-card')
export class AimBlockedStrangersCard extends LitElement {
    static override styles = [sharedStyles, rowStyles];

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
        const name = this.#name(r.jid);
        const blocked = blockedStrangers(this.store);
        return html`<div class="row" data-jid=${r.jid}>
            <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${name}></aim-avatar>
            <span class="who">
                <span class="name">${t('{name} wrote to you', { name })}</span>
                <span class="sub why">${t('Messages from people not in your contacts are off')}</span>
            </span>
            <span class="buttons">
                <button class="btn btn--quiet dismiss" @click=${() => blocked.dismiss(this.acc, r.jid)}>${t('Dismiss')}</button>
                <button class="btn add" @click=${() => blocked.addContact(this.acc, r.jid)}>${t('Add contact')}</button>
            </span>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-blocked-strangers-card': AimBlockedStrangersCard;
    }
}
