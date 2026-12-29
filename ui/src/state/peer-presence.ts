import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';
import { COMMANDS_NS } from './gateways.js';
import { joinStatus } from './one-status.js';

/**
 * A peer's presence for the chat header, as the Qt client's `PeerPresence`
 * has it: the show and the status text of their best resource from tacky's
 * `presence get`, every resource from `presence resources` (for the
 * popover that lists their devices), kept fresh from `presence <Changed>`
 * and reset to offline when a session's presence is cleared.
 *
 * The status text the header shows is their one status (libtacky's
 * `status get` and `status <Changed>`): their mood's text first
 * (XEP-0107 over PEP), one per account, what every device of theirs says,
 * which is where our own sheet puts it (own-presence.ts); only without
 * one the presence <status/> of the device they used last that has one,
 * which is all Gajim, Conversations, Monal, Movim and converse.js set
 * (per-device statuses would override each other). With none the header says Online or Last seen
 * (state/idle.ts). The devices' popover still lists each device's own
 * <status/>.
 *
 * One tracked peer at a time -- the header's -- which is what keeps this
 * cheap: three questions on open, one on each change for that JID.
 */

/** available, chat, away, xa, dnd, or offline (also while unasked). */
export type Show = 'available' | 'chat' | 'away' | 'xa' | 'dnd' | 'offline';

const SHOW_RANK: Record<Show, number> = { chat: 0, available: 1, away: 2, xa: 3, dnd: 4, offline: 5 };

/**
 * A peer's devices by their last user interaction (XEP-0319), the one in
 * use first: an online device not idle, then the
 * idle ones from the most recently used, then the offline; between equals
 * the most present show, then the name. XMPP priority says which device
 * takes messages, not which one the person holds, so it does not decide.
 */
export function byLastInteraction(
    a: Pick<PeerResource, 'show' | 'idleSince' | 'resource'>,
    b: Pick<PeerResource, 'show' | 'idleSince' | 'resource'>,
): number {
    const offline = Number(a.show === 'offline') - Number(b.show === 'offline');
    if (offline) return offline;
    const idle = Number(a.idleSince > 0) - Number(b.idleSince > 0);
    if (idle) return idle;
    if (a.idleSince !== b.idleSince) return b.idleSince - a.idleSince;
    return SHOW_RANK[a.show] - SHOW_RANK[b.show] || a.resource.localeCompare(b.resource);
}

export interface PeerResource {
    /** The resource string, as the peer's client named it. */
    resource: string;
    show: Show;
    status: string;
    /** XEP-0319: idle since, microseconds; 0 for not idle. */
    idleSince: number;
    /** The client identity's type from its caps: pc, phone, tablet, web, ''. */
    form: string;
    /** The client's name from its caps, '' until resolved. */
    client: string;
    /** Whether its caps advertise XEP-0050 commands. */
    commands: boolean;
}

export interface PeerPresenceState {
    acc: string;
    jid: string;
    show: Show;
    /** What the header shows: `oneStatus`, else `deviceStatus`. */
    status: string;
    /** The <status/> of the device used last, '' for none. */
    deviceStatus: string;
    /** Their one status as a line, emoji and text (libtacky's `status get`); '' for none. */
    oneStatus: string;
    idleSince: number;
    resources: PeerResource[];
}

const OFFLINE: PeerPresenceState = { acc: '', jid: '', show: 'offline', status: '', deviceStatus: '', oneStatus: '', idleSince: 0, resources: [] };

type Listener = (s: PeerPresenceState) => void;

/** The words for a show: "" and offline are Offline, anything unknown too. */
export function showText(show: string | undefined): string {
    switch (show) {
        case 'available':
            return t('Online');
        case 'chat':
            return t('Free to chat');
        case 'away':
            return t('Away');
        case 'xa':
            return t('Extended away');
        case 'dnd':
            return t('Do not disturb');
        default:
            return t('Offline');
    }
}

/**
 * What tells a device apart from another of the same client: the resource
 * past the client's name. A server binding with XEP-0386 makes the resource
 * the client's tag, a dot and its own few characters for that device
 * (ejabberd: ten, from a hash of the account and the device's SASL2 id), so
 * five of one client are "another.im (Js)" by their caps name and differ
 * only there. Prosody writes a tilde for the dot. On any other bind libtacky asks for the name, a space and a
 * number of the device's own ("another.im (Js) 482137").
 * The whole resource where it does not start with the name, "" where there
 * is no name or it is the resource itself.
 */
export function deviceTag(client: string, resource: string): string {
    if (!client || client === resource) return '';
    const rest = resource.startsWith(client) ? resource.slice(client.length) : '';
    return /^([.~]| \d+([.~]|$))/.test(rest) ? rest.slice(1) : resource;
}

/** The device glyph for a client form (icons.ts: desktop, smartphone, globe). */
export function formIcon(form: string): 'desktop' | 'smartphone' | 'globe' {
    switch (form) {
        case 'phone':
        case 'tablet':
        case 'handheld':
            return 'smartphone';
        case 'web':
            return 'globe';
        default:
            return 'desktop';
    }
}

function asShow(v: unknown): Show {
    const s = String(v ?? '');
    return s === 'available' || s === 'chat' || s === 'away' || s === 'xa' || s === 'dnd' ? s : 'offline';
}

export class PeerPresence {
    #store: Store;
    #state: PeerPresenceState = OFFLINE;
    #listeners = new Set<Listener>();
    /** Bumped on every track(), so a late answer for the last peer is dropped. */
    #gen = 0;

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('presence', 'Changed', (args) => {
            const { acc, jid } = this.#state;
            if (!acc || String(args.acc ?? '') !== acc) return;
            if (String(args.action ?? '') === 'clear') {
                // The session's presence is gone, not their mood: that is
                // kept in tacky's store and stands until they change it
                // (a status read from presence goes by status <Changed>).
                this.#set({ ...this.#state, show: 'offline', deviceStatus: '', idleSince: 0, resources: [] });
                return;
            }
            if (String(args.jid ?? '').toLowerCase() !== jid) return;
            // <Changed> carries the best resource's show and status; the
            // resources are asked again, since which one is best moved.
            this.#set({ ...this.#state, show: asShow(args.show), deviceStatus: String(args.status ?? '') });
            void this.#readResources(acc, jid, this.#gen);
        });
        store.backend.on('status', 'Changed', (args) => {
            const { acc, jid } = this.#state;
            if (!acc || String(args.acc ?? '') !== acc || String(args.jid ?? '').toLowerCase() !== jid) return;
            this.#set({ ...this.#state, oneStatus: joinStatus(String(args.emoji ?? ''), String(args.text ?? '')) });
        });
    }

    get state(): PeerPresenceState {
        return this.#state;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Follow this peer; '' for none. A room has no presence of its own here. */
    track(acc: string, jid: string): void {
        jid = jid.toLowerCase();
        if (this.#state.acc === acc && this.#state.jid === jid) return;
        const gen = ++this.#gen;
        this.#set({ ...OFFLINE, acc, jid });
        if (!acc || !jid) return;
        void this.#readBest(acc, jid, gen);
        void this.#readResources(acc, jid, gen);
        void this.#readStatus(acc, jid, gen);
    }

    async #readStatus(acc: string, jid: string, gen: number): Promise<void> {
        const { backend } = this.#store;
        // As the answer comes: a status <Changed> right behind it is newer.
        await backend
            .taken(backend.request<Record<string, JsonValue> | null>('status', 'get', { acc, jid }), (one) => {
                if (gen !== this.#gen || !one) return;
                this.#set({ ...this.#state, oneStatus: joinStatus(String(one.emoji ?? ''), String(one.text ?? '')) });
            })
            .catch(() => undefined); // a backend without the module: the device's status stands
    }

    async #readBest(acc: string, jid: string, gen: number): Promise<void> {
        let best: Record<string, JsonValue> | null = null;
        try {
            best = await this.#store.backend.request<Record<string, JsonValue>>('presence', 'get', { acc, jid });
        } catch {
            return; // a backend without the module, or gone: offline stands
        }
        if (gen !== this.#gen || !best) return;
        // The device list, once it is here, has said which device leads.
        if (this.#state.resources.length) return;
        this.#set({
            ...this.#state,
            show: asShow(best.show),
            deviceStatus: String(best.status ?? ''),
            idleSince: Number(best.idle_since ?? 0) || 0,
        });
    }

    async #readResources(acc: string, jid: string, gen: number): Promise<void> {
        let all: Record<string, Record<string, JsonValue>> | null = null;
        try {
            all = await this.#store.backend.request<Record<string, Record<string, JsonValue>>>('presence', 'resources', {
                acc,
                jid,
            });
        } catch {
            return;
        }
        if (gen !== this.#gen) return;
        const rows: PeerResource[] = [];
        for (const [resource, r] of Object.entries(all ?? {})) {
            const client = (r.client ?? {}) as Record<string, JsonValue>;
            rows.push({
                resource,
                show: asShow(r.show),
                status: String(r.status ?? ''),
                idleSince: Number(r.idle_since ?? 0) || 0,
                form: String(r.client_form ?? ''),
                client: String(client.name ?? ''),
                commands: Array.isArray(client.features) && client.features.some((f) => String(f) === COMMANDS_NS),
            });
        }
        // The device last used first, and the header reads its status
        // (byLastInteraction): what the person is doing is what the device
        // in their hand says, not what the highest priority says.
        rows.sort(byLastInteraction);
        const best = rows[0];
        this.#set(
            best && best.show !== 'offline'
                ? { ...this.#state, resources: rows, show: best.show, deviceStatus: best.status, idleSince: best.idleSince }
                : { ...this.#state, resources: rows },
        );
    }

    #set(next: PeerPresenceState): void {
        next = { ...next, status: next.oneStatus || next.deviceStatus };
        this.#state = next;
        for (const fn of this.#listeners) fn(next);
    }
}

/**
 * Whether "Commands…" is offered for this JID (XEP-0050): a person's online
 * resources are asked by the header's tracking already, so it is offered
 * when one of the tracked peer's resources advertises commands; a service
 * (a JID with no local part) is not tracked, and its disco#info is not
 * asked just to draw a menu, so it is always offered -- the command sheet's
 * list says when there is nothing.
 */
export function offersCommands(store: Store, acc: string, jid: string): boolean {
    if (!jid.includes('@')) return true;
    const p = peerPresence(store).state;
    return p.acc === acc && p.jid === jid.toLowerCase() && p.resources.some((r) => r.commands);
}

/** The store's one instance. */
export function peerPresence(store: Store): PeerPresence {
    return store.feature('peer-presence', (s) => new PeerPresence(s));
}
