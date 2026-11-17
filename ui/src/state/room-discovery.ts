import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { reason } from './reason.js';

/** A room a service lists (XEP-0030 disco#items on a MUC service). */
export interface ListedRoom {
    jid: string;
    name: string;
    occupants: number;
}

export interface DiscoveryState {
    rooms: ListedRoom[];
    loading: boolean;
    /** A list has come back, so an empty one means the service lists none. */
    loaded: boolean;
    error: string;
    /** The service last asked, whose answer (or refusal) this is. */
    service: string;
    /** The nick tacky would join with; '' until asked, or if it would not say. */
    defaultNick: string;
}

/**
 * Whether an address is a XEP-0045 room: its disco#info names a `conference`
 * identity. Any failure -- no such entity, no answer -- is "not known to be a
 * room", never an error: the join-room sheet only uses it for a hint, and
 * tacky decides the join either way.
 */
export function probeRoom(backend: Backend, acc: string, jid: string): Promise<boolean> {
    return backend.request<JsonValue>('disco', 'info', { acc, jid }).then(
        (v) => {
            const ids = v && typeof v === 'object' && !Array.isArray(v) ? v.identities : undefined;
            return Array.isArray(ids) && ids.some((i) => !!i && typeof i === 'object' && !Array.isArray(i) && i.category === 'conference');
        },
        () => false,
    );
}

/**
 * What the join-room sheet asks: `MucRoomsModel.cpp`. The rooms a service
 * hosts, in the service's own order -- what it lists and in what sequence is
 * its answer, not ours to rearrange -- and the default nick.
 *
 * A second discovery abandons the first rather than cancelling it: its answer
 * arrives for a generation nothing matches any more, and is dropped.
 */
export class RoomDiscovery {
    #backend: Backend;
    #acc: string;
    #gen = 0;
    #state: DiscoveryState = { rooms: [], loading: false, loaded: false, error: '', service: '', defaultNick: '' };
    #listeners = new Set<(s: DiscoveryState) => void>();

    constructor(backend: Backend, acc: string) {
        this.#backend = backend;
        this.#acc = acc;
    }

    get state(): DiscoveryState {
        return this.#state;
    }

    subscribe(fn: (s: DiscoveryState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** No nick is a gap the sheet leaves for typing, not a failure worth showing. */
    requestDefaultNick(): void {
        if (!this.#acc) return;
        this.#backend.request<string>('bookmarks', 'default_nick', { acc: this.#acc }).then(
            (nick) => this.#patch({ defaultNick: String(nick ?? '') }),
            () => undefined,
        );
    }

    discover(service: string): void {
        if (!this.#acc || !service) return;
        const gen = ++this.#gen;
        this.#patch({ rooms: [], loading: true, loaded: false, error: '', service });
        this.#backend.request<JsonValue>('muc', 'discover_rooms', { acc: this.#acc, jid: service }).then(
            (v) => gen === this.#gen && this.#patch({ rooms: roomsOf(v), loading: false, loaded: true }),
            (err: unknown) => gen === this.#gen && this.#patch({ loading: false, error: reason(err) }),
        );
    }

    clear(): void {
        this.#gen++;
        this.#patch({ rooms: [], loading: false, loaded: false, error: '', service: '' });
    }

    #patch(part: Partial<DiscoveryState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

function roomsOf(v: JsonValue): ListedRoom[] {
    if (!Array.isArray(v)) return [];
    return v.map((r) => {
        const m = (r ?? {}) as Record<string, JsonValue>;
        return { jid: String(m.jid ?? ''), name: String(m.name ?? ''), occupants: Number(m.occupants ?? 0) || 0 };
    });
}
