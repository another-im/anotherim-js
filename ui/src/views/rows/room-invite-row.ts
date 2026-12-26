import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { keyOf } from '../../protocol/message-key.js';
import { roomInviteOf, type Message, type RoomInviteRow } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { roomInvites } from '../../state/room-invites.js';
import type { Store } from '../../state/store.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';

/**
 * An invitation to a group chat in a chat (libtacky's `invite` row): a
 * XEP-0249 direct one in the inviter's chat, a relayed XEP-0045 one in the
 * room's `room?join`. One centred card, as the group call's
 * (rows/call-invite-row.ts): the room, who invites and their line, and
 * Decline and Join while it waits. The row is what stays of an invitation
 * across a restart or a catch-up, when no `muc <Invite>` came to this
 * session and the list's "Room invitations" card is empty, so this is
 * where a direct invitation is answered then. Join is `muc accept_invite`
 * (the room bookmarked with autojoin and the password the invitation
 * carried), Decline `muc decline_invite` with an optional reason; the row
 * comes again as `message <Edited>` reading joined or declined, and a
 * declined one can still be joined. Our own invitation (another device's,
 * filed from the archive) shows no buttons.
 */
@customElement('aim-room-invite-row')
export class AimRoomInviteRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                justify-content: center;
                padding: 4px var(--gutter);
            }

            .card {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                justify-content: center;
                gap: 8px 12px;
                min-width: 0;
                max-width: min(100%, 420px);
                padding: 8px 12px;
                border: var(--hairline-width, 1px) solid var(--hairline);
                border-radius: var(--radius-bubble, 12px);
                background: var(--surface);
                box-shadow: 0 1px 0 rgb(0 0 0 / 10%);
            }

            .glyph {
                flex: none;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
                background: color-mix(in srgb, var(--accent) 14%, transparent);
                color: var(--accent);
            }

            .glyph--over {
                background: color-mix(in srgb, var(--text-dim) 14%, transparent);
                color: var(--text-dim);
            }

            .words {
                display: flex;
                flex-direction: column;
                min-width: 0;
                flex: 1 1 140px;
            }

            .title {
                color: var(--text-primary);
                font-weight: 600;
                overflow-wrap: anywhere;
            }

            .status,
            .reason {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }

            .reason {
                font-style: italic;
            }

            .actions {
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
                flex: none;
            }

            .actions .btn {
                min-height: 36px;
            }

            @media (pointer: coarse) {
                .actions .btn {
                    min-height: 44px;
                }
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    /** The chat the row sits in: the inviter's, or the room's `room?join`. */
    @property() chat = '';
    /** Who invites, as the chat names them; '' falls back to the row's word. */
    @property() inviter = '';
    /** The room's name, when the list knows one; '' for its address. */
    @property() roomName = '';

    /** A request on its way: the buttons wait for it. */
    @state() private busy = false;

    override render() {
        const m = this.message;
        const inv = m ? roomInviteOf(m) : null;
        if (!m || !inv) return nothing;
        const own = m.is_outgoing;
        const room = this.roomName || inv.room;
        const title = t('Invitation to {room}', { room });
        const can = !own && inv.state !== 'joined';
        return html`<div class="card" role="group" aria-label=${title}>
            <span class="glyph ${can ? '' : 'glyph--over'}">${icon('group', 18)}</span>
            <span class="words">
                <span class="title">${title}</span>
                <span class="status">${this.#status(inv, own)}</span>
                ${inv.reason ? html`<span class="reason">${inv.reason}</span>` : nothing}
            </span>
            ${can
                ? html`<span class="actions">
                      ${inv.state === 'pending'
                          ? html`<button class="btn btn--quiet" data-action="decline" ?disabled=${this.busy} @click=${this.#decline}>${t('Decline')}</button>`
                          : nothing}
                      <button class="btn" data-action="join" ?disabled=${this.busy} @click=${this.#join}>${t('Join')}</button>
                  </span>`
                : nothing}
        </div>`;
    }

    /** How the invitation stands, in a few words. */
    #status(inv: RoomInviteRow, own: boolean): string {
        if (inv.state === 'joined') return t('You joined');
        if (inv.state === 'declined') return t('Declined');
        if (own) return t('You sent this invitation');
        const who = this.inviter || inv.inviter.split('/')[0] || '';
        return who ? t('{name} invites you', { name: who }) : t('You are invited');
    }

    async #act(fn: (store: Store, m: Message, inv: RoomInviteRow) => Promise<void>) {
        const store = this.store;
        const m = this.message;
        const inv = m ? roomInviteOf(m) : null;
        if (!store || !m || !inv || this.busy) return;
        this.busy = true;
        try {
            await fn(store, m, inv);
        } finally {
            this.busy = false;
        }
    }

    #join = () => {
        void this.#act((s, m, inv) => roomInvites(s).acceptRow(this.acc, this.chat, keyOf(m), inv.room));
    };

    #decline = () => {
        void this.#act(async (s, m, inv) => {
            const title = t('Decline the invitation to {room}?', { room: this.roomName || inv.room });
            // Nobody to tell why: a room somebody subscribed us to (libtacky 1.5).
            if (!inv.inviter) {
                if (await s.ui.confirm({ title, confirm: t('Decline') })) await roomInvites(s).declineRow(this.acc, this.chat, keyOf(m), inv.room);
                return;
            }
            const reason = await s.ui.prompt({
                title,
                label: t('Reason (optional)'),
                confirm: t('Decline'),
            });
            if (reason === null) return;
            await roomInvites(s).declineRow(this.acc, this.chat, keyOf(m), inv.room, reason);
        });
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-invite-row': AimRoomInviteRow;
    }
}
