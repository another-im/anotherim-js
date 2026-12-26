import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { roomInvites, type RoomInvite } from '../state/room-invites.js';
import { sharedStyles } from './shared-styles.js';
import { bareJid } from './jid.js';
import { requestRow, requestRowStyles } from './list-row.js';
import { shortJid } from './format.js';
import { roomRow } from '../state/bookmarks.js';
import { personName } from '../state/person-name.js';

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
        requestRowStyles,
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

    /** The room's name as its row in the list has it, else its short name: never the whole address. */
    #roomName(room: string): string {
        return personName(this.store, this.acc, roomRow(this.store, this.acc, room)) || shortJid(room);
    }

    #row(r: RoomInvite) {
        const who = this.#inviter(r.from);
        const name = this.#roomName(r.room);
        // With no inviter named: a room somebody subscribed us to (MUC/Sub, libtacky 1.5).
        const line = !r.from
            ? t('You are invited')
            : r.request
            ? t('The room says {name} invites you', { name: who })
            : t('{name} invites you', { name: who });
        return requestRow({
            cls: r.request ? 'request' : '',
            jid: r.room,
            avatar: { acc: this.acc, jid: r.room, name },
            title: name,
            lines: [
                { cls: 'inviter', text: line },
                r.reason ? { cls: 'reason', text: r.reason } : null,
                r.password ? { cls: 'password', text: t('Password: {password}', { password: r.password }) } : null,
            ],
            buttons: html`<button class="btn btn--quiet decline" @click=${() => void this.#decline(r)}>${t('Decline')}</button>
                <button class="btn accept" @click=${() => roomInvites(this.store).accept(this.acc, r.room)}>${t('Accept')}</button>`,
        });
    }

    async #decline(r: RoomInvite) {
        // Nobody to tell why.
        if (!r.from) {
            const ok = await this.store.ui.confirm({ title: t('Decline the invitation to {room}?', { room: r.room }), confirm: t('Decline') });
            if (ok) roomInvites(this.store).decline(this.acc, r.room);
            return;
        }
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
