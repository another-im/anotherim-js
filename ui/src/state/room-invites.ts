import type { Store } from './store.js';
import { chatActions } from './chat-actions.js';
import { roomRow } from './bookmarks.js';
import { keyArgs, type MsgKey } from '../protocol/message-key.js';
import { errorText, Observable } from './observable.js';
import { t } from '../i18n/index.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/** How long an accepted MUX channel invitation's room join is watched for a refusal. */
const REFUSAL_WAIT_MS = 20_000;

/** One invitation to a room, waiting for the user's answer. */
export interface RoomInvite {
    /** The room's bare JID. */
    room: string;
    /** Who invites: a contact for a direct invitation, the room's word for a mediated one. */
    from: string;
    reason: string;
    /** The room's password, when the invitation carried one. */
    password: string;
    /**
     * A contact's mediated invitation to a room tacky neither knows nor
     * admits: `from` is only what the room says, so the card says so.
     */
    request: boolean;
}

/**
 * The invitations to rooms: `muc <Invite>`, direct (XEP-0249) or mediated
 * (XEP-0045). Neither is ever joined unasked -- each waits here, shown over
 * the conversation list beside the contact requests, until the user accepts
 * (the room is bookmarked with autojoin and the password it came with, as
 * the join sheet does, and opened on the room's own chat-list row, never a
 * one-to-one chat with the room's address) or declines, with a reason if
 * one is given.
 *
 * libtacky also stores each invitation as a message (content type `invite`,
 * in the inviter's chat for a direct one, in `room?join` for a relayed one),
 * which `message <New>` brings right after the `<Invite>`. A decline answers
 * that row (`muc decline_invite`): libtacky sends the room's decline for a
 * relayed one only (XEP-0249 has none), marks the row declined and drops a
 * `room?join` chat left holding nothing but declined invites, so no unread
 * room row stays behind. Without a row, `muc decline` through the room.
 *
 * Kept per account and in memory only: an invitation the user has not
 * answered lasts until it is answered or the app restarts; after that, or
 * for one a catch-up brought with no `<Invite>`, the stored row answers it
 * in its chat (rows/room-invite-row.ts: `acceptRow`, `declineRow`, through
 * `muc accept_invite` / `muc decline_invite`). Joining the room
 * some other way (another client, the join sheet) settles it too. A blocked
 * sender's invitation never arrives here; tacky reports it as `<Blocked>`.
 */
export class RoomInvites extends Observable {
    #store: Store;
    #rows = new Map<string, RoomInvite[]>();
    /** The stored invite row of each pending invitation, by account and room. */
    #stored = new Map<string, { chat: string; id: string }>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#rows, this.#stored)) this.changed();
        });
        store.backend.on('muc', 'Invite', (args) => {
            const acc = String(args.acc ?? '');
            const room = String(args.jid ?? '');
            if (!acc || !room) return;
            this.#add(acc, {
                room,
                from: String(args.from ?? ''),
                reason: String(args.reason ?? ''),
                password: String(args.password ?? ''),
                request: args.request === true || args.request === 1 || args.request === '1',
            });
        });
        store.backend.on('message', 'New', (args) => {
            const acc = String(args.acc ?? '');
            const chat = String(args.chat ?? args.jid ?? '');
            const m = args.message as { id?: string; is_outgoing?: boolean; content?: { type?: string; room?: string; state?: string } } | undefined;
            const c = m?.content;
            if (!acc || !chat || !m?.id || m.is_outgoing || c?.type !== 'invite' || !c.room) return;
            if (c.state && c.state !== 'pending') return;
            this.#stored.set(storeKey(acc, c.room), { chat, id: String(m.id) });
        });
        store.backend.on('muc', 'Joined', (args) => {
            this.#remove(String(args.acc ?? ''), String(args.jid ?? ''));
        });
    }

    rows(acc: string): RoomInvite[] {
        return this.#rows.get(acc) ?? [];
    }

    /**
     * Join with the invitation's password, and open the room: its row in the
     * chat list (`room?join`), as a bookmark opens it -- never the bare room
     * address, which would open a one-to-one chat with the room.
     */
    accept(acc: string, room: string): void {
        const invite = this.rows(acc).find((r) => r.room === room);
        if (!invite) return;
        // The stored row answered as the row's own Accept does (`muc
        // accept_invite`): libtacky's accept knows a MUX room's token and an
        // MLS channel, which has no XEP-0045 face, from a room. A bookmark
        // with the password joined an MLS channel's invitation as a room,
        // refused "No such room" (0.9.0-beta7: MLS channels never joined).
        const stored = this.#stored.get(storeKey(acc, room));
        if (stored) {
            void this.acceptRow(acc, stored.chat, stored.id, room);
            return;
        }
        chatActions(this.#store).joinRoom(acc, room, '', invite.password);
        this.#watchRefusal(acc, room);
        this.#remove(acc, room);
        if (acc === this.#store.state.activeAccount) {
            void this.#store.openChat(roomRow(this.#store, acc, room)?.jid ?? `${room}?join`, acc);
        }
    }

    /**
     * Say no, with the reason when there is one: on the stored row
     * (`muc decline_invite`), which knows a direct invitation from a relayed
     * one; else `muc decline` to the inviter through the room.
     */
    decline(acc: string, room: string, reason = ''): void {
        const invite = this.rows(acc).find((r) => r.room === room);
        if (!invite) return;
        const why = reason.trim();
        const said = why ? { reason: why } : {};
        const row = this.#stored.get(storeKey(acc, room));
        if (row) {
            void this.#store.backend.request('muc', 'decline_invite', { acc, chat: row.chat, id: row.id, ...said }).catch(() => undefined);
        } else if (invite.from) {
            this.#store.backend.notify('muc', 'decline', { acc, jid: room, to: invite.from, ...said });
        }
        this.#remove(acc, room);
    }

    /**
     * Join from the stored invite row `key` in `chat` (rows/room-invite-row.ts):
     * `muc accept_invite`, which bookmarks the room with autojoin and the
     * password the invitation carried (kept in the store, never shown), so
     * a direct invitation can be answered from the inviter's chat after a
     * restart or a catch-up, when no `<Invite>` came to this session. The
     * card's invitation to the room, if any, is settled with it, and the
     * room's own row opens, as the card's Accept opens it.
     */
    async acceptRow(acc: string, chat: string, key: MsgKey, room: string): Promise<void> {
        try {
            await this.#store.backend.request('muc', 'accept_invite', { acc, chat, ...keyArgs(key) });
        } catch (err) {
            try {
                this.#store.api.logWrite('warning', `room invite: ${room} not accepted: ${errorText(err)}`);
            } catch {
                /* no log in this host */
            }
            this.#store.ui.toast(t('Could not join {room}: {why}', { room, why: errorText(err) }), 4000);
            return;
        }
        this.#remove(acc, room);
        if (acc === this.#store.state.activeAccount) {
            void this.#store.openChat(roomRow(this.#store, acc, room)?.jid ?? `${room}?join`, acc);
        }
    }

    /**
     * An invitation to a MUX channel (room.chan@service) is redeemed by its
     * room's native join, which libtacky makes after the accept: a refusal
     * there (no token, or one used up) is said, not left as a channel that
     * silently never comes (lane MJ: "No such room", the bookmark gone).
     */
    #watchRefusal(acc: string, room: string): void {
        const shape = /^([^.@/]+)\.[^.@/]+@([^@/]+)$/.exec(room.toLowerCase());
        if (!shape) return;
        const r = `${shape[1]}@${shape[2]}`;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const off = this.#store.backend.on('mux', 'JoinRefused', (a) => {
            if (String(a.acc ?? '') !== acc || String(a.room ?? '').toLowerCase() !== r) return;
            off();
            if (timer) clearTimeout(timer);
            this.#store.ui.toast(t('Could not join {room}: {why}', { room, why: String(a.text ?? '') || String(a.condition ?? '') }), 5000);
        });
        timer = setTimeout(off, REFUSAL_WAIT_MS);
    }

    /**
     * Turn down the stored invite row `key` in `chat`, with the reason when
     * there is one (`muc decline_invite`: the room's decline for a relayed
     * invitation, none for a direct one, which XEP-0249 has no answer for).
     */
    async declineRow(acc: string, chat: string, key: MsgKey, room: string, reason = ''): Promise<void> {
        const why = reason.trim();
        try {
            await this.#store.backend.request('muc', 'decline_invite', { acc, chat, ...keyArgs(key), ...(why ? { reason: why } : {}) });
        } catch (err) {
            this.#store.ui.toast(t('Could not decline the invitation: {why}', { why: errorText(err) }), 4000);
            return;
        }
        this.#remove(acc, room);
    }

    #add(acc: string, invite: RoomInvite): void {
        const rows = this.rows(acc);
        const at = rows.findIndex((r) => r.room === invite.room);
        // Invited again to the same room: the newer invitation replaces the older.
        this.#set(acc, at >= 0 ? rows.with(at, invite) : [...rows, invite]);
    }

    #remove(acc: string, room: string): void {
        this.#stored.delete(storeKey(acc, room));
        const rows = this.rows(acc);
        if (rows.some((r) => r.room === room)) this.#set(acc, rows.filter((r) => r.room !== room));
    }

    #set(acc: string, rows: RoomInvite[]): void {
        this.#rows.set(acc, rows);
        this.changed();
    }
}

const storeKey = (acc: string, room: string) => `${acc}\n${room.toLowerCase()}`;

export function roomInvites(store: Store): RoomInvites {
    return store.feature('room-invites', (s) => new RoomInvites(s));
}
