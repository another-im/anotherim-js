import type { Store } from './store.js';
import type { MessageReader } from '../protocol/generated/api.js';
import { Observable } from './observable.js';

/**
 * A room's reader with when they read (`read_at`, microseconds), which
 * libtacky 1.2.22 adds to `MessageReader`; absent or 0 from an older one,
 * and then no time is shown. Typed here until the generated API has it.
 */
export type ReaderRow = MessageReader & {
    read_at?: number;
    /** The app's own: a 1:1 peer's name, for the readers' list (views/room-views.ts). */
    name?: string;
};

/** libtacky's setting: "0" sends no XEP-0333 marker, 1:1 or room. */
export const SEND_CHAT_MARKERS = 'send_chat_markers';

/**
 * libtacky's setting (since 1.2.22, the user's ruling of 2026-11-18): our
 * room markers go to private rooms alone (members-only, non-anonymous)
 * unless this is "1"; unset is "0". Others' markers are counted in every room.
 */
export const ROOM_MARKERS_PUBLIC = 'room_markers_public';

/**
 * Who read a room (the user, 2026-10-29: "(eye) 1 which means "1 person
 * read it". in public chats we can have "10 persons read it". just (eye)
 * 10. and when it is not 1, you can hover the (eye) 10 and watch
 * particpiants (who read it) list"). libtacky keeps each occupant's newest
 * XEP-0333 displayed marker as their read point (`message readers`, since
 * 1.1.14) and tells each move as `message <Readers>`; a reader of a later
 * message read every one before it. A room's list is read on first use and
 * kept current by the event; a 1:1 chat has none (its one reader is the
 * row's `remote_status`).
 */
export class Readers extends Observable {
    #store: Store;
    #lists = new Map<string, ReaderRow[]>();
    #reading = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('message', 'Readers', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            const k = key(acc, jid);
            const list = this.#lists.get(k);
            // A room not read yet is read whole when it is first asked for.
            if (!acc || !jid || !list) return;
            const row: ReaderRow = {
                reader: String(args.reader ?? ''),
                nick: String(args.nick ?? ''),
                real_jid: String(args.real_jid ?? ''),
                timestamp: Number(args.timestamp) || 0,
                read_at: Number(args.read_at) || 0,
            };
            if (!row.reader) return;
            this.#lists.set(k, [row, ...list.filter((r) => r.reader !== row.reader)]);
            this.changed();
        });
        // A cleared history forgets its readers too (jid "" for every chat).
        store.backend.on('message', 'Cleared', (args) => {
            const acc = String(args.acc ?? '');
            const jid = String(args.jid ?? '');
            for (const k of [...this.#lists.keys()]) if (k === key(acc, jid) || (!jid && k.startsWith(`${acc}\n`))) this.#lists.delete(k);
            this.changed();
        });
        // Read markers off (libtacky's send_chat_markers "0", no control
        // of the app's yet): no marker of ours goes to a contact (rooms get none from us at all), and no count is shown.
        store.settings.read(SEND_CHAT_MARKERS).catch(() => '');
        store.settings.subscribe((k) => {
            if (k === SEND_CHAT_MARKERS) this.changed();
        });
        // What came while we were away is read again.
        store.onConnected((acc) => {
            for (const k of [...this.#lists.keys()]) if (k.startsWith(`${acc}\n`)) this.#lists.delete(k);
            this.changed();
        });
    }

    /** Whether read markers are on: off, the eye carries no count and no list. */
    get counting(): boolean {
        return this.#store.settings.get(SEND_CHAT_MARKERS, '1') !== '0';
    }

    /** The chat's readers, newest read first; [] until read (a 1:1 chat's: its peer, libtacky 1.2.22 on). */
    list(acc: string, jid: string): readonly ReaderRow[] {
        const k = key(acc, jid);
        const got = this.#lists.get(k);
        if (got) return got;
        if (acc && jid && !this.#reading.has(k)) {
            this.#reading.add(k);
            this.#store.api.messageReaders(acc, jid).then(
                (rows) => {
                    this.#reading.delete(k);
                    if (this.#lists.has(k)) return;
                    this.#lists.set(k, (Array.isArray(rows) ? rows : []).map((r: ReaderRow) => ({ ...r, timestamp: Number(r.timestamp) || 0, read_at: Number(r.read_at) || 0 })));
                    this.changed();
                },
                () => {
                    // Refused (a 1:1 chat before libtacky 1.2.22, a room
                    // gone): none, kept until the next connect rather than
                    // asked again on every redraw.
                    this.#reading.delete(k);
                    if (!this.#lists.has(k)) this.#lists.set(k, []);
                },
            );
        }
        return [];
    }

    /** Who read the message at `ts`: every reader whose read point is at or past it. */
    of(acc: string, jid: string, ts: number): readonly ReaderRow[] {
        return readersOf(this.list(acc, jid), ts);
    }
}

/** The readers of the message at `ts` among a room's, newest read first. */
export function readersOf(list: readonly ReaderRow[], ts: number): ReaderRow[] {
    return ts ? list.filter((r) => r.timestamp >= ts) : [];
}

function key(acc: string, jid: string): string {
    return `${acc}\n${jid}`;
}

export function readers(store: Store): Readers {
    return store.feature('readers', (s) => new Readers(s));
}
