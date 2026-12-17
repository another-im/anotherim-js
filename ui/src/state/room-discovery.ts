import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { reason } from './reason.js';
import { ROOM_SERVICES_KEY } from './local-keys.js';
import { Stateful } from './observable.js';
import { localJson, localSetJson } from './local.js';

const MUC = 'http://jabber.org/protocol/muc';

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

type Dict = Record<string, JsonValue>;
const isDict = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);

const identitiesOf = (info: Dict): Dict[] => (Array.isArray(info.identities) ? info.identities.filter(isDict) : []);

/**
 * Whether a disco#info (or a `search services` row) is a room service's: a
 * conference/text identity or the MUC feature. A gateway that serves rooms
 * (gateway/telegram beside conference/text) is one; a server is not, whatever
 * features it lists.
 */
export function isMucService(info: JsonValue | undefined): boolean {
    if (!isDict(info)) return false;
    const ids = identitiesOf(info);
    if (ids.some((i) => i.category === 'server')) return false;
    const features = Array.isArray(info.features) ? info.features.map(String) : [];
    return ids.some((i) => i.category === 'conference' && i.type === 'text') || features.includes(MUC);
}

/**
 * Every room service among a domain's services, deduplicated: the server's
 * own MUC first (`conference.<domain>` when it is one, else the first that is
 * no gateway), then the other plain ones, then the gateways, each in the
 * server's order.
 */
export function mucServices(services: readonly JsonValue[], domain: string): string[] {
    const plain: string[] = [];
    const gateways: string[] = [];
    for (const s of services) {
        if (!isDict(s) || !isMucService(s)) continue;
        const jid = String(s.jid ?? '').toLowerCase();
        if (!jid) continue;
        (identitiesOf(s).some((i) => i.category === 'gateway') ? gateways : plain).push(jid);
    }
    const main = `conference.${domain.toLowerCase()}`;
    const first = plain.includes(main) ? [main] : [];
    return [...new Set([...first, ...plain, ...gateways])];
}

/**
 * The room services of a domain, found by disco rather than guessed: the
 * domain itself when it is one (someone typed the service), else the items
 * of its disco#items that say they are (XEP-0045 §6.1-6.2), as
 * `mucServices` orders them. Empty when none says so or the domain does not
 * answer.
 */
export async function domainRoomServices(backend: Backend, acc: string, domain: string): Promise<string[]> {
    const host = domain.trim().toLowerCase();
    if (!acc || !host || host.includes('@')) return [];
    const own = await backend.request<JsonValue>('disco', 'info', { acc, jid: host }).catch(() => null);
    if (isMucService(own ?? undefined)) return [host];
    const items = await backend.request<JsonValue>('disco', 'items', { acc, jid: host }).catch(() => null);
    if (!Array.isArray(items)) return [];
    // The services, not the domain's own nodes; a server lists a handful.
    const jids = [...new Set(items.filter((i) => isDict(i) && !i.node && i.jid).map((i) => String((i as Dict).jid).toLowerCase()))]
        .filter((j) => j !== host && !j.includes('@'))
        .slice(0, 24);
    const infos = await Promise.all(
        jids.map((jid) =>
            backend.request<JsonValue>('disco', 'info', { acc, jid }).then(
                (v): Dict | null => (isDict(v) ? { ...v, jid } : null),
                () => null,
            ),
        ),
    );
    return mucServices(infos.filter((v): v is Dict => !!v), host);
}

/** A typed domain's room service: the first of `domainRoomServices`, '' for none. */
export async function domainRoomService(backend: Backend, acc: string, domain: string): Promise<string> {
    return (await domainRoomServices(backend, acc, domain))[0] ?? '';
}

/**
 * The account's own room services, its main MUC first and gateways after:
 * what the domain walk (`search services`) found, else what the domain's
 * disco#items say. Empty when neither names one.
 */
export async function ownRoomServices(backend: Backend, acc: string): Promise<string[]> {
    const domain = acc.slice(acc.indexOf('@') + 1).toLowerCase();
    const services = await backend.request<JsonValue>('search', 'services', { acc }).catch(() => null);
    const listed = Array.isArray(services) ? mucServices(services, domain) : [];
    return listed.length ? listed : domainRoomServices(backend, acc, domain);
}

/** At most this many other servers' room services are remembered per account. */
const REMEMBERED = 6;

function readRemembered(): Record<string, string[]> {
    const v = localJson(ROOM_SERVICES_KEY);
    return isDict(v) ? (v as unknown as Record<string, string[]>) : {};
}

/** The room services of other servers the account found rooms on, the latest first (this browser only). */
export function rememberedServices(acc: string): string[] {
    const list = readRemembered()[acc];
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && !!s) : [];
}

/** Keep a service the account used at the head of its remembered ones. */
export function rememberService(acc: string, service: string): void {
    const s = service.trim().toLowerCase();
    if (!acc || !s) return;
    const all = readRemembered();
    all[acc] = [s, ...rememberedServices(acc).filter((x) => x !== s)].slice(0, REMEMBERED);
    localSetJson(ROOM_SERVICES_KEY, all);
}

/**
 * What the join-room sheet asks: `MucRoomsModel.cpp`. The rooms a service
 * hosts, in the service's own order -- what it lists and in what sequence is
 * its answer, not ours to rearrange -- and the default nick.
 *
 * A second discovery abandons the first rather than cancelling it: its answer
 * arrives for a generation nothing matches any more, and is dropped.
 */
export class RoomDiscovery extends Stateful<DiscoveryState> {
    #backend: Backend;
    #acc: string;
    #gen = 0;

    constructor(backend: Backend, acc: string) {
        super({ rooms: [], loading: false, loaded: false, error: '', service: '', defaultNick: '' });
        this.#backend = backend;
        this.#acc = acc;
    }

    /** No nick is a gap the sheet leaves for typing, not a failure worth showing. */
    requestDefaultNick(): void {
        if (!this.#acc) return;
        this.#backend.request<string>('bookmarks', 'default_nick', { acc: this.#acc }).then(
            (nick) => this.patch({ defaultNick: String(nick ?? '') }),
            () => undefined,
        );
    }

    /** A service's rooms: `muc discover_rooms`, or a MUX service's public rooms (`mux rooms`). */
    discover(service: string, isMux = false): void {
        if (!this.#acc || !service) return;
        const gen = ++this.#gen;
        this.patch({ rooms: [], loading: true, loaded: false, error: '', service });
        const ask = isMux ? this.#backend.request<JsonValue>('mux', 'rooms', { acc: this.#acc, service }) : this.#backend.request<JsonValue>('muc', 'discover_rooms', { acc: this.#acc, jid: service });
        ask.then(
            (v) => gen === this.#gen && this.patch({ rooms: roomsOf(v), loading: false, loaded: true }),
            (err: unknown) => gen === this.#gen && this.patch({ loading: false, error: reason(err) }),
        );
    }

    clear(): void {
        this.#gen++;
        this.patch({ rooms: [], loading: false, loaded: false, error: '', service: '' });
    }

}

function roomsOf(v: JsonValue): ListedRoom[] {
    if (!Array.isArray(v)) return [];
    return v.map((r) => {
        const m = (r ?? {}) as Record<string, JsonValue>;
        return { jid: String(m.jid ?? ''), name: String(m.name ?? ''), occupants: Number(m.occupants ?? m.members ?? 0) || 0 };
    });
}
