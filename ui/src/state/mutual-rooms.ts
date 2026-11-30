import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { isPm } from './muc-pm.js';

/*
 * The rooms we share with someone, Telegram's "Groups in common" on a
 * contact's page (the user, 2026-11-30): the rooms of the account we are in
 * whose occupants list them by their address (`muc occupants`). A room that
 * hides its occupants' addresses (a semi-anonymous one we do not moderate)
 * cannot say, and is not counted: XMPP has no other way to know.
 */

/** How long one answer is kept before the rooms are asked again. */
const KEEP_MS = 60_000;
/** Rooms asked at a time. */
const AT_ONCE = 4;

const bare = (jid: string) => jid.split('/')[0]!.toLowerCase();

export class MutualRooms extends Observable {
    #store: Store;
    #seen = new Map<string, { at: number; rooms: ChatEntry[] | null }>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** The rooms we share with `jid` on account `acc`, by their rows; null while they are asked (the first ask starts then). */
    rooms(acc: string, jid: string): ChatEntry[] | null {
        const key = `${acc}\n${bare(jid)}`;
        const was = this.#seen.get(key);
        if (was && Date.now() - was.at < KEEP_MS) return was.rooms;
        if (!was || was.rooms !== null) {
            this.#seen.set(key, { at: Date.now(), rooms: was?.rooms ?? null });
            void this.#ask(acc, jid, key);
        }
        return was?.rooms ?? null;
    }

    async #ask(acc: string, jid: string, key: string): Promise<void> {
        const s = this.#store.state;
        const who = bare(jid);
        const mine = s.chats.filter((c) => c.groupchat && !isPm(c) && chatAcc(c, s.activeAccount) === acc && (c.room_state === 'joined' || c.room_state === 'joining'));
        const found: ChatEntry[] = [];
        let next = 0;
        const worker = async () => {
            while (next < mine.length) {
                const row = mine[next++]!;
                try {
                    const people = await this.#store.api.mucOccupants(acc, roomOf(row.jid));
                    if (people.some((o) => o.jid && bare(o.jid) === who)) found.push(row);
                } catch {
                    // A room that does not answer is left out.
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, mine.length) }, worker));
        found.sort((a, b) => (a.name || a.jid).localeCompare(b.name || b.jid));
        this.#seen.set(key, { at: Date.now(), rooms: found });
        this.changed();
    }
}

export function mutualRooms(store: Store): MutualRooms {
    return store.feature('mutual-rooms', (s) => new MutualRooms(s));
}
