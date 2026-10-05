import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { sameChat } from '../protocol/model.js';
import { roomInvites, type RoomInvite } from '../state/room-invites.js';
import { sharedStyles } from './shared-styles.js';
import { requestRowStyles } from './requests-card.js';
import { bareJid } from './jid.js';
import './avatar.js';

/**
 * "Room invitations", over the conversation list beside the contact
 * requests and drawn the same way: the room, who invites, their words and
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
