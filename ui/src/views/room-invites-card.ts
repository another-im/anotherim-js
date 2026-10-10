import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { roomInvites, type RoomInvite } from '../state/room-invites.js';
import { sharedStyles } from './shared-styles.js';
import { bareJid } from './jid.js';
import './avatar.js';

/** The rows of the card, in the chat list's section strip and row rhythm. */
const inviteRowStyles = css`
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
           Accept and Decline are long (Ukrainian, Lithuanian) wraps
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

    .network {
        display: grid;
        place-items: center;
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: var(--field);
        color: var(--accent);
        flex: none;
    }
`;

/**
 * "Room invitations", over the conversation list: the room, who invites, their words and
 * the password when one came along, with Accept (join and open the room) and
 * Decline (asks for an optional reason, then `muc decline`).
 *
 * A contact's mediated invitation to a room tacky does not know
 * (`request` 1) names the contact only on the room's word, and its line says
 * so. Draws nothing at all while there is no invitation.
 */
@customElement('aim-room-invites-card')
export class AimRoomInvitesCard extends LitElement {
    static override styles = [
        sharedStyles,
        inviteRowStyles,
        css`
            .row {
                align-items: flex-start;
            }

            .reason {
                font-style: italic;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const offInvites = roomInvites(this.store).subscribe(() => this.requestUpdate());
        const offStore = this.store.subscribe(() => this.requestUpdate());
        this.#unsubscribe = () => {
            offInvites();
            offStore();
        };
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
    }

    override render() {
        const rows = roomInvites(this.store).rows(this.acc);
        if (!rows.length) return nothing;
        return html`<div class="label">${t('Room invitations')}</div>
            ${rows.map((r) => this.#row(r))}`;
    }

    /** The inviter as the roster names them, else their bare address. */
    #inviter(from: string): string {
        const bare = bareJid(from);
        if (!bare) return t('Someone');
        return this.store.state.chats.find((c) => sameChat(c, this.acc, bare))?.name || bare;
    }

    #row(r: RoomInvite) {
        const who = this.#inviter(r.from);
        const line = r.request
            ? t('The room says {name} invites you', { name: who })
            : t('{name} invites you', { name: who });
        return html`<div class="row${r.request ? ' request' : ''}" data-jid=${r.room}>
            <aim-avatar .acc=${this.acc} .jid=${r.room} .name=${r.room}></aim-avatar>
            <span class="who">
                <span class="name">${r.room}</span>
                <span class="sub inviter">${line}</span>
                ${r.reason ? html`<span class="sub reason">${r.reason}</span>` : nothing}
                ${r.password ? html`<span class="sub password">${t('Password: {password}', { password: r.password })}</span>` : nothing}
            </span>
            <span class="buttons">
                <button class="btn btn--quiet decline" @click=${() => void this.#decline(r)}>${t('Decline')}</button>
                <button class="btn accept" @click=${() => roomInvites(this.store).accept(this.acc, r.room)}>${t('Accept')}</button>
            </span>
        </div>`;
    }

    async #decline(r: RoomInvite) {
        const reason = await this.store.ui.prompt({
            title: t('Decline the invitation to {room}?', { room: r.room }),
            label: t('Reason (optional)'),
            confirm: t('Decline'),
        });
        if (reason === null) return;
        roomInvites(this.store).decline(this.acc, r.room, reason);
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-invites-card': AimRoomInvitesCard;
    }
}
