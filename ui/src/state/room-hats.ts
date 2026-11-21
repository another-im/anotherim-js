import type { OccupantHat } from '../protocol/model.js';
import { roomOf } from '../protocol/model.js';
import type { JsonValue } from '../protocol/frames.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';

/** A hat and who wears it, as `muc assigned_hats` answers. */
export interface WornHat extends OccupantHat {
    jid: string;
}

interface RoomHatState {
    /** Whether the room says urn:xmpp:hats:0 in its disco#info; undefined until read. */
    supported?: boolean;
    /** The room's hats (`muc hats`), null until read or when refused. */
    defined: OccupantHat[] | null;
    /** Who wears which (`muc assigned_hats`), null until read or when refused. */
    worn: WornHat[] | null;
    asking: boolean;
    /** A room_info read in flight (`supported`). */
    infoAsking?: boolean;
    /** The room's muc#roominfo hats#hash (XEP-0317 2) as last read; undefined until then. */
    hash?: string;
}

/** A hat URI of our own making for a new hat: unique, and any client takes it. */
export function newHatUri(): string {
    const c = globalThis.crypto as Crypto | undefined;
    const id = c?.randomUUID ? c.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
    return `urn:uuid:${id}`;
}

/**
 * A room's XEP-0317 hats for its owners and admins (Fluux's "Manage hats"):
 * what the room has, who wears which, and the verbs -- make, destroy, put
 * on, take off -- through libtacky's `muc hats`, `assigned_hats`,
 * `create_hat`, `destroy_hat`, `assign_hat` and `unassign_hat` (the room's
 * urn:xmpp:hats:commands:*). Read when first asked, again after a change;
 * an occupant's own hats come with their presence (`muc people`), not
 * from here.
 */
export class RoomHats extends Observable {
    #store: Store;
    #rooms = new Map<string, RoomHatState>();

    constructor(store: Store) {
        super();
        this.#store = store;
        // XEP-0317 2: the room's disco#info says whether it has hats and the
        // hash of its list (ejabberd's: of who wears which); a different
        // hash makes what was read here stale. A change of its hats (one
        // made, changed or destroyed, by any admin) is a 104, which the hash
        // need not show: read again on that as well.
        store.backend.on('muc', 'RoomInfo', (a: Record<string, JsonValue>) => {
            const s = this.#rooms.get(this.#key(String(a.acc ?? ''), String(a.jid ?? '')));
            const info = a.info as { features?: unknown; fetched?: unknown; hats_hash?: unknown } | null;
            if (!s || !info || (info.fetched !== undefined && !Number(info.fetched))) return;
            const yes = Array.isArray(info.features) && info.features.includes('urn:xmpp:hats:0');
            const hash = typeof info.hats_hash === 'string' ? info.hats_hash : '';
            const stale = s.hash !== undefined && s.hash !== hash;
            s.hash = hash;
            if (s.supported !== yes) {
                s.supported = yes;
                this.changed();
            }
            if (stale) this.#reread(String(a.acc), String(a.jid), s);
        });
        store.backend.on('muc', 'ConfigChanged', (a: Record<string, JsonValue>) => {
            const codes = Array.isArray(a.codes) ? a.codes.map(Number) : [];
            if (!codes.includes(104)) return;
            const s = this.#rooms.get(this.#key(String(a.acc ?? ''), String(a.jid ?? '')));
            if (s) this.#reread(String(a.acc), String(a.jid), s);
        });
    }

    /** What was read here read again, where anything was. */
    #reread(acc: string, room: string, s: RoomHatState): void {
        if ((s.defined !== null || s.worn !== null) && !s.asking) void this.refresh(acc, room);
    }

    #key(acc: string, room: string): string {
        return `${acc}\u001f${roomOf(room)}`;
    }

    #state(acc: string, room: string): RoomHatState {
        const k = this.#key(acc, room);
        let s = this.#rooms.get(k);
        if (!s) {
            s = { defined: null, worn: null, asking: false };
            this.#rooms.set(k, s);
        }
        return s;
    }

    /**
     * Whether the room has hats; false until its disco#info says so. Asked
     * once, and again while the answer was a cache not yet filled from the
     * room (`fetched` 0) or a failure, rather than taken as no for good
     * (RV18 L6).
     */
    supported(acc: string, room: string): boolean {
        return this.support(acc, room) ?? false;
    }

    /**
     * `supported` as three answers: true or false once the room's disco#info
     * said, undefined while it is still being read (or could not be).
     */
    support(acc: string, room: string): boolean | undefined {
        const s = this.#state(acc, room);
        if (s.supported === undefined && !s.infoAsking) {
            s.infoAsking = true;
            this.#store.backend
                .request<{ features?: string[]; fetched?: boolean | number }>('muc', 'room_info', { acc, jid: roomOf(room) })
                .then((info) => {
                    if (typeof (info as { hats_hash?: unknown })?.hats_hash === 'string') s.hash = (info as { hats_hash: string }).hats_hash;
                    const yes = Array.isArray(info?.features) && info.features.includes('urn:xmpp:hats:0');
                    const known = yes || info?.fetched === undefined || !!Number(info.fetched);
                    if (known) s.supported = yes;
                    if (known) this.changed();
                })
                .catch(() => undefined)
                .finally(() => (s.infoAsking = false));
        }
        return s.supported;
    }

    /** The room's hats, read when first asked; null while unknown. */
    defined(acc: string, room: string): OccupantHat[] | null {
        const s = this.#state(acc, room);
        if (s.defined === null && !s.asking) void this.refresh(acc, room);
        return s.defined;
    }

    /** The hats `jid` wears here, as the room lists them. */
    wornBy(acc: string, room: string, jid: string): WornHat[] {
        const bare = jid.split('/')[0]!.toLowerCase();
        return (this.#state(acc, room).worn ?? []).filter((w) => w.jid.toLowerCase() === bare);
    }

    /** Everyone wearing a hat here, as the room lists them. */
    worn(acc: string, room: string): WornHat[] | null {
        return this.#state(acc, room).worn;
    }

    /** Ask the room for its hats and who wears them. */
    async refresh(acc: string, room: string): Promise<void> {
        const s = this.#state(acc, room);
        s.asking = true;
        const args = { acc, jid: roomOf(room) };
        const [defined, worn] = await Promise.all([
            this.#store.backend.request<OccupantHat[]>('muc', 'hats', args).catch(() => null),
            this.#store.backend.request<WornHat[]>('muc', 'assigned_hats', args).catch(() => null),
        ]);
        s.asking = false;
        s.defined = Array.isArray(defined) ? defined : [];
        s.worn = Array.isArray(worn) ? worn.filter((w) => !!w?.jid) : [];
        this.changed();
    }

    /**
     * Make a hat called `title`, in the XEP-0392 hue angle `hue` (the room's
     * choice when left out), or change the one with `uri` (XEP-0317 3.2:
     * the same command with its URI); '' when done, else the room's words.
     */
    async create(acc: string, room: string, title: string, hue?: number | null, uri?: string): Promise<string> {
        const h = typeof hue === 'number' && Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : undefined;
        return this.#run(acc, room, 'create_hat', { title, uri: uri || newHatUri(), ...(h === undefined ? {} : { hue: h }) });
    }

    async destroy(acc: string, room: string, uri: string): Promise<string> {
        return this.#run(acc, room, 'destroy_hat', { uri });
    }

    /** Put the hat on `jid` (`on`) or take it off. */
    async toggle(acc: string, room: string, jid: string, uri: string, on: boolean): Promise<string> {
        return this.#run(acc, room, on ? 'assign_hat' : 'unassign_hat', { user: jid.split('/')[0]!, uri });
    }

    async #run(acc: string, room: string, method: string, extra: Record<string, string | number>): Promise<string> {
        try {
            await this.#store.backend.request('muc', method, { acc, jid: roomOf(room), ...extra });
            await this.refresh(acc, room);
            return '';
        } catch (err) {
            const why = errorText(err);
            this.#store.ui.toast(why, 5000);
            return why;
        }
    }
}

export function roomHats(store: Store): RoomHats {
    return store.feature('room-hats', (s) => new RoomHats(s));
}
