import type { Store } from './store.js';
import { chatActions } from './chat-actions.js';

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
 * the join sheet does, and opened) or declines (`muc decline`, with a reason
 * if one is given).
 *
 * Kept per account and in memory only: an invitation the user has not
 * answered lasts until it is answered or the app restarts. Joining the room
 * some other way (another client, the join sheet) settles it too. A blocked
 * sender's invitation never arrives here; tacky reports it as `<Blocked>`.
 */
export class RoomInvites {
    #store: Store;
    #rows = new Map<string, RoomInvite[]>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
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
        store.backend.on('muc', 'Joined', (args) => {
            this.#remove(String(args.acc ?? ''), String(args.jid ?? ''));
        });
    }

    rows(acc: string): RoomInvite[] {
        return this.#rows.get(acc) ?? [];
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Join with the invitation's password, and open the room. */
    accept(acc: string, room: string): void {
        const invite = this.rows(acc).find((r) => r.room === room);
        if (!invite) return;
        chatActions(this.#store).joinRoom(acc, room, '', invite.password);
        this.#remove(acc, room);
        if (acc === this.#store.state.activeAccount) void this.#store.openChat(room, acc);
    }

    /** `muc decline` to the inviter, with the reason when there is one. */
    decline(acc: string, room: string, reason = ''): void {
        const invite = this.rows(acc).find((r) => r.room === room);
        if (!invite) return;
        const why = reason.trim();
        if (invite.from) {
            this.#store.backend.notify('muc', 'decline', { acc, jid: room, to: invite.from, ...(why ? { reason: why } : {}) });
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
        const rows = this.rows(acc);
        if (rows.some((r) => r.room === room)) this.#set(acc, rows.filter((r) => r.room !== room));
    }

    #set(acc: string, rows: RoomInvite[]): void {
        this.#rows.set(acc, rows);
        for (const fn of [...this.#listeners]) fn();
    }
}

export function roomInvites(store: Store): RoomInvites {
    return store.feature('room-invites', (s) => new RoomInvites(s));
}
