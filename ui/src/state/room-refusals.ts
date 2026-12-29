import type { JsonValue } from '../protocol/frames.js';
import { stanzaNode, walk } from '../protocol/node-text.js';
import { roomOf } from '../protocol/model.js';
import { Observable } from './observable.js';
import { roomRemovals } from './room-removals.js';
import type { Store } from './store.js';
import { strangersWords } from './strangers-words.js';

/**
 * What a room said as it refused our join (issue #336): the words in its
 * error's `<text/>`, and whether it said that we are banned (our affiliation
 * `outcast`, or status 301). `forbidden` alone is no ban: a gateway answers
 * it for a group we are not in yet. libtacky's row has the condition and its
 * own words for it (`room_reason`); the room's are in `muc <Error>` alone.
 *
 * Kept for the session, as how a room put us out is (room-removals.ts).
 */
export interface RoomRefusal {
    banned: boolean;
    /** The room's words, '' for none. */
    text: string;
}

const key = (acc: string, jid: string) => `${acc}\n${roomOf(jid).toLowerCase()}`;
const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');

/** What the refusal `stanza` says besides its condition. */
export function refusalOf(stanza: string): RoomRefusal {
    const root = stanzaNode(stanza);
    const error = root?.children.find((c) => c.tag === 'error');
    let banned = false;
    if (root) {
        for (const n of walk(root)) {
            if ((n.tag === 'item' && n.attrs.affiliation === 'outcast') || (n.tag === 'status' && n.attrs.code === '301')) banned = true;
        }
    }
    return { banned, text: strangersWords(error?.children.find((c) => c.tag === 'text')?.body ?? '') };
}

export class RoomRefusals extends Observable {
    #store: Store;
    #rows = new Map<string, RoomRefusal>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = store.backend.on.bind(store.backend);
        on('muc', 'Error', (a) => {
            this.#rows.set(key(str(a.acc), str(a.jid)), refusalOf(str(a.stanza)));
            this.changed();
        });
        for (const name of ['Joined', 'Left']) {
            on('muc', name, (a) => {
                if (this.#rows.delete(key(str(a.acc), str(a.jid)))) this.changed();
            });
        }
    }

    /** What the room last said, a ban it put us out with included. */
    get(acc: string, jid: string): RoomRefusal | undefined {
        if (!acc || !jid) return undefined;
        const said = this.#rows.get(key(acc, jid));
        return roomRemovals(this.#store).get(acc, jid)?.how === 'banned' ? { banned: true, text: said?.text ?? '' } : said;
    }
}

export function roomRefusals(store: Store): RoomRefusals {
    return store.feature('room-refusals', (s) => new RoomRefusals(s));
}
