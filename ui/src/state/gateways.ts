import type { JsonValue } from '../protocol/frames.js';
import { roomOf, type DiscoIdentity, type GatewayResolution } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { subscriptionRequests } from './requests.js';
import type { Store } from './store.js';
import { bareJid, plausibleDomain, plausiblePeer } from '../views/jid.js';
import { reason } from './reason.js';
import { commandsOf } from './adhoc.js';
import { openRoom } from './bookmarks.js';
import { probeRoom } from './room-discovery.js';
import { identifyAddress, notAContact, vetContact } from './identify.js';
import { requestNick } from './own-presence.js';
import { Observable, Stateful } from './observable.js';
import { gatewayName } from './gateway-chat.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

export const COMMANDS_NS = 'http://jabber.org/protocol/commands';
/** XEP-0100 jabber:iq:gateway: the gateway translates what its network goes by into a JID. */
export const GATEWAY_NS = 'jabber:iq:gateway';
/** XEP-0077 jabber:iq:register: the account links to the gateway by registering with it (XEP-0100 4.1). */
export const REGISTER_NS = 'jabber:iq:register';

/** One service the account's domain lists (XEP-0030), as `search services` reports it. */
export interface Service {
    jid: string;
    name: string;
    category: string;
    type: string;
    features: string[];
    /** Every disco#info identity, in the server's order (GATEWAYS-CONTRACT.md). */
    identities: DiscoIdentity[];
}

/** A gateway among the services: the service, classified. */
export interface Gateway extends Service {
    /** `telegram`, `matrix`, `sip`, or the identity's own type for one we know nothing about. */
    kind: string;
    /** Has `http://jabber.org/protocol/commands`: reached through its commands. */
    commands: boolean;
    /** Has jabber:iq:register: linked by registering with it (XEP-0077, XEP-0100 4.1). */
    registers: boolean;
    /**
     * What its registration says (`gateway registration`): true once the
     * account is registered (<registered/>), false while it is not;
     * undefined until asked, or for one that does not register.
     */
    registered?: boolean;
    /** The link and unlink commands its command list has, for one that does not register; undefined until read. */
    linkNodes?: string[];
    /** Its presence was read, so an empty `show` is one that is there and free, not one not known yet. */
    present?: boolean;
    /** Its presence: `show` as the server has it, and the status text ("locked", "linked"). */
    show: string;
    status: string;
}

export function serviceOf(v: JsonValue): Service {
    const m = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, JsonValue>;
    const identities = Array.isArray(m.identities)
        ? m.identities.map((i) => {
              const d = (i && typeof i === 'object' && !Array.isArray(i) ? i : {}) as Record<string, JsonValue>;
              return { category: String(d.category ?? ''), type: String(d.type ?? ''), name: String(d.name ?? '') };
          })
        : [];
    return {
        jid: String(m.jid ?? ''),
        name: String(m.name ?? ''),
        category: String(m.category ?? ''),
        type: String(m.type ?? ''),
        features: Array.isArray(m.features) ? m.features.map(String) : [],
        identities,
    };
}

/** The gateway identity of a service, by its `identities`, else by its category and type. */
export function gatewayIdentity(s: Service): DiscoIdentity | null {
    const own = s.identities.find((i) => i.category === 'gateway');
    if (own) return own;
    if (s.category === 'gateway') return { category: 'gateway', type: s.type, name: s.name };
    return null;
}

export function isGateway(s: Service): boolean {
    return gatewayIdentity(s) !== null;
}

/** The words for a network a gateway stands for. */
export function networkName(kind: string): string {
    switch (kind) {
        case 'telegram':
            return 'Telegram';
        case 'matrix':
            return 'Matrix';
        case 'sip':
            return t('Telephone');
        case 'xmpp':
            return 'XMPP';
        default:
            return kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : t('Another network');
    }
}

/**
 * The service translates names into addresses (jabber:iq:gateway):
 * `gateway prompt` says what to type ("Telegram username"), `gateway
 * translate` answers the JID to chat with.
 */
export function translates(s: Pick<Service, 'features'>): boolean {
    return (s.features ?? []).includes(GATEWAY_NS);
}

/**
 * The client translates this gateway's addresses itself: a Matrix gateway
 * that does not say how (no jabber:iq:gateway). ejabberd's mod_matrix_gw
 * advertises no lookup, and its addresses are fixed: `@user:server` is
 * `user%server@<gateway>`, a room `#room:server` the MUC
 * `#room%server@<gateway>` (`matrixResolution`).
 */
export function translatesLocally(g: Pick<Service, 'features'> & { kind?: string }): boolean {
    return g.kind === 'matrix' && !translates(g);
}

/**
 * What is typed may be asked of this gateway, whatever its network: it
 * translates, and the account is linked to it where it wants that
 * (`needsLink`). One that registers is offline to us until then; another may
 * never have a presence to show.
 */
export function asksNames(g: Gateway): boolean {
    return translates(g) && !needsLink(g) && (!g.registers || g.show !== 'offline');
}

/** XEP-0055 jabber:iq:search: a gateway that answers a search. */
export const SEARCH_NS = 'jabber:iq:search';

/** The service answers XEP-0055 searches. */
export function searchable(s: Pick<Service, 'features'>): boolean {
    return (s.features ?? []).includes(SEARCH_NS);
}

/**
 * The node of the ad-hoc command that links an account to a gateway, for
 * one that does not register (jabber:iq:register, the standard way): the
 * fallback only.
 */
export const LINK_NODE = 'register';
/** The node of the command that unlinks it, likewise. */
export const UNLINK_NODE = 'unregister';

/**
 * The account has to link itself to this gateway before it reaches anyone
 * there. One that registers (XEP-0077) says so itself: not registered
 * (XEP-0100 4.2's <registered/> missing), and until it has said, its
 * presence does: offline to us. One that does not register needs linking
 * only where its command list has the link command, while it is offline.
 */
export function needsLink(g: Pick<Gateway, 'features' | 'show'> & Partial<Pick<Gateway, 'registers' | 'registered' | 'linkNodes'>>): boolean {
    if (g.registers && g.registered !== undefined) return !g.registered;
    if (g.show !== 'offline') return false;
    return g.registers ? translates(g) || searchable(g) : !!g.linkNodes?.includes(LINK_NODE);
}

/** The gateway's icon: the network's, or a plain arrow out for one we do not know. */
export function gatewayIcon(kind: string): 'telegram' | 'matrix' | 'sip' | 'openInNew' {
    return kind === 'telegram' || kind === 'matrix' || kind === 'sip' ? kind : 'openInNew';
}

/**
 * The gateways the account's domain lists, and what each one's presence
 * says, for everything that needs to recognise one: Add contact's rows,
 * the contact requests card (a gateway's knock is not a stranger's), the
 * contact details of a peer behind one.
 *
 * Fed by `search <Services>` (tacky discovers per session) and by whoever
 * asks `search services` (Add contact hands its answer over); `ensure` asks
 * once for an account nothing has told it about. Each gateway's presence is
 * read with `presence get` and re-read on `presence <Changed>`.
 */
export class Gateways extends Observable {
    #store: Store;
    #byAcc = new Map<string, Gateway[]>();
    #asked = new Set<string>();
    /** Accounts whose server's list is in: an empty answer before it is no list (`known`). */
    #listed = new Set<string>();
    /** `acc gateway` -> the Link sheets open on it, and whether a registration read waits for them to close. */
    #linking = new Map<string, { sheets: number; missed: boolean }>();

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#byAcc, this.#asked, this.#listed, this.#linking)) this.changed();
        });
        store.backend.on('search', 'Services', (args) => {
            const acc = String(args.acc ?? '');
            if (!acc) return;
            this.#listed.add(acc);
            this.apply(acc, Array.isArray(args.services) ? args.services : []);
        });
        store.backend.on('presence', 'Changed', (args) => {
            const acc = String(args.acc ?? '');
            if (String(args.action ?? '') === 'clear') {
                const rows = this.#byAcc.get(acc);
                if (rows?.length) this.#set(acc, rows.map((g) => ({ ...g, present: false, show: 'offline', status: '' })));
                return;
            }
            const jid = String(args.jid ?? '').toLowerCase();
            const g = jid ? this.find(acc, jid) : undefined;
            if (!g) return;
            this.#readPresence(acc, jid);
            // Its presence moved (linked or unlinked elsewhere, the gateway
            // restarted): what its registration says may have too.
            this.#readStanding(acc, g);
        });
    }

    /** Whether the account's server has said which services it has, so a gateway not among them is none of its. */
    known(acc: string): boolean {
        return this.#listed.has(acc);
    }

    /** Whether a gateway to this network may be there for some account: listed, or a server has not said yet. */
    may(kind: string): boolean {
        const { accounts } = this.#store.state;
        return !accounts.length || accounts.some((acc) => !this.known(acc) || this.list(acc).some((g) => g.kind === kind));
    }

    list(acc: string): Gateway[] {
        return this.#byAcc.get(acc) ?? [];
    }

    /** The gateway at this JID (a bare one; case does not matter), if it is one. */
    find(acc: string, jid: string): Gateway | undefined {
        const bare = bareJid(jid);
        return this.list(acc).find((g) => g.jid.toLowerCase() === bare);
    }

    /** The gateways what is typed is asked of (`asksNames`). */
    lookups(acc: string): Gateway[] {
        return this.list(acc).filter(asksNames);
    }

    /** One gateway's address for what was typed, sent as it was typed (XEP-0100 6.3); rejects with the gateway's words. */
    async translate(acc: string, g: Pick<Gateway, 'jid'>, address: string): Promise<string> {
        return String((await this.#store.backend.request<JsonValue>('gateway', 'translate', { acc, jid: g.jid, address })) ?? '');
    }

    /** The Matrix gateway a typed Matrix ID is translated for, locally (`translatesLocally`). */
    matrixLookup(acc: string): Gateway | undefined {
        return this.list(acc).find((g) => translatesLocally(g));
    }

    /** The gateway that serves this peer: `alice%matrix.org@matrix.example` is one of matrix.example's. */
    ofPeer(acc: string, jid: string): Gateway | undefined {
        const bare = bareJid(jid);
        const at = bare.indexOf('@');
        if (at < 0) return undefined;
        return this.find(acc, bare.slice(at + 1));
    }

    /** Ask the domain once, for an account nothing has listed yet. */
    ensure(acc: string): void {
        if (!acc || this.#byAcc.has(acc) || this.#asked.has(acc)) return;
        this.#asked.add(acc);
        this.#store.backend
            .request<JsonValue>('search', 'services', { acc })
            .then((v) => this.apply(acc, Array.isArray(v) ? v : []))
            .catch(() => this.#asked.delete(acc));
    }

    /** The services as listed; the gateways among them are kept, with the presence already known. */
    apply(acc: string, list: JsonValue[] | Service[]): void {
        const services = list.map((v) => (isService(v) ? v : serviceOf(v as JsonValue)));
        // `search services` answers an empty list while the server is still being asked.
        if (services.length) this.#listed.add(acc);
        const before = this.list(acc);
        const rows: Gateway[] = [];
        for (const s of services) {
            const id = gatewayIdentity(s);
            if (!id) continue;
            const old = before.find((g) => g.jid.toLowerCase() === s.jid.toLowerCase());
            rows.push({
                ...s,
                name: id.name || s.name,
                kind: id.type || s.type,
                commands: s.features.includes(COMMANDS_NS),
                registers: s.features.includes(REGISTER_NS),
                registered: old?.registered,
                linkNodes: old?.linkNodes,
                present: old?.present,
                show: old?.show ?? '',
                status: old?.status ?? '',
            });
        }
        this.#set(acc, rows);
        for (const g of rows) {
            if (before.some((o) => o.jid.toLowerCase() === g.jid.toLowerCase())) continue;
            this.#readPresence(acc, g.jid);
            this.#readStanding(acc, g);
        }
    }

    /** How the account stands with it: its registration, else which link commands it lists (XEP-0050). */
    #readStanding(acc: string, g: Gateway): void {
        if (g.registers) this.readRegistration(acc, g.jid);
        else if (g.commands) {
            this.#store.backend.request<JsonValue>('adhoc', 'list', { acc, jid: g.jid }).then(
                (v) => {
                    const linkNodes = commandsOf(v, g.jid).map((c) => c.node).filter((n) => n === LINK_NODE || n === UNLINK_NODE);
                    this.#set(acc, this.list(acc).map((o) => (o.jid === g.jid ? { ...o, linkNodes } : o)));
                },
                () => {
                    // It will not list them: what was known stands.
                },
            );
        }
    }

    /**
     * Ask the gateway whether the account is registered with it (XEP-0077's
     * get, its <registered/>: XEP-0100 4.2), the standard word for linked.
     * A gateway that will not say keeps what was known.
     */
    readRegistration(acc: string, jid: string): void {
        // Not while a Link sheet is open on it: the get is how a
        // registration starts over, and the gateway cancels the login under
        // way with it (the gateway's presence moves as the login starts).
        // The sheet learns
        // the outcome itself; what moved meanwhile is read once it closes.
        const held = this.#linking.get(linkKey(acc, jid));
        if (held) {
            held.missed = true;
            return;
        }
        this.#store.backend
            .request<Record<string, JsonValue>>('gateway', 'registration', { acc, jid })
            .then((r) => this.setRegistered(acc, jid, r?.registered === true))
            .catch(() => {
                // No answer: the presence still says how it stands.
            });
    }

    /**
     * A Link sheet opens on the gateway: no registration read goes to it
     * until the returned function is called (the sheet closed), then one if
     * any was wanted meanwhile.
     */
    linking(acc: string, jid: string): () => void {
        const key = linkKey(acc, jid);
        const held = this.#linking.get(key) ?? { sheets: 0, missed: false };
        held.sheets++;
        this.#linking.set(key, held);
        let done = false;
        return () => {
            if (done) return;
            done = true;
            if (--held.sheets > 0) return;
            this.#linking.delete(key);
            if (held.missed && this.find(acc, jid)?.registers) this.readRegistration(acc, jid);
        };
    }

    /** What a registration said, from here or from a sheet that registered or unregistered. */
    setRegistered(acc: string, jid: string, registered: boolean): void {
        const rows = this.list(acc);
        const at = rows.findIndex((g) => g.jid.toLowerCase() === jid.toLowerCase());
        if (at < 0 || rows[at]!.registered === registered) return;
        this.#set(acc, rows.with(at, { ...rows[at]!, registered }));
    }

    #readPresence(acc: string, jid: string): void {
        this.#store.backend
            .request<Record<string, JsonValue>>('presence', 'get', { acc, jid })
            .then((p) => {
                const rows = this.list(acc);
                const at = rows.findIndex((g) => g.jid.toLowerCase() === jid.toLowerCase());
                if (at < 0) return;
                const show = String(p?.show ?? '');
                const status = String(p?.status ?? '');
                const g = rows[at]!;
                if (g.present && g.show === show && g.status === status) return;
                this.#set(acc, rows.with(at, { ...g, present: true, show, status }));
            })
            .catch(() => {
                // A gateway with no presence to tell of keeps its blank line.
            });
    }

    #set(acc: string, rows: Gateway[]): void {
        this.#byAcc.set(acc, rows);
        this.changed();
    }
}

function linkKey(acc: string, jid: string): string {
    return `${acc} ${bareJid(jid).toLowerCase()}`;
}

function isService(v: unknown): v is Service {
    return !!v && typeof v === 'object' && Array.isArray((v as Service).identities);
}

export function gateways(store: Store): Gateways {
    return store.feature('gateways', (s) => new Gateways(s));
}

// -- addresses ------------------------------------------------------------

export interface ResolveState {
    /** The address as typed, trimmed. */
    address: string;
    resolution: GatewayResolution | null;
    /** Every address the linked gateways gave for the text; the first is `resolution` too where the text is no address of its own. */
    answers: GatewayResolution[];
    /** A resolve is out, or waiting its debounce. */
    busy: boolean;
    error: string;
}

/** The words under the address field for a resolution, in the sheet's voice. */
export function resolutionText(r: GatewayResolution | null): string {
    if (!r) return '';
    if (!r.ok) {
        switch (r.error) {
            case 'no-gateway':
                return t('No {network} gateway on this server.', { network: networkName(r.kind) });
            case 'lookup-unsupported':
                return t('This gateway cannot find people by number.');
            case 'not-an-address':
                return t('Type an address like name@server.');
            default:
                return r.label || r.error || t('No such address on this server.');
        }
    }
    const label = r.label || r.jid;
    return r.gateway && r.kind !== 'xmpp' ? t('{label} via {gateway}', { label, gateway: r.gateway }) : label;
}

const DEBOUNCE_MS = 250;
/** A gateway asks its network: the pause before one is asked is longer. */
const LOOKUP_DEBOUNCE_MS = 700;

/** A Matrix user ID, `@user:server`; a room alias, `#room:server`. No port: a colon has no place in a JID's local part. */
const MATRIX_ID = /^([@#])([^\s:@/"&'<>%]+):([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/;

/** Text shaped like a Matrix user ID or room alias. */
export function matrixId(address: string): boolean {
    return MATRIX_ID.test(address.trim());
}

/**
 * A Matrix ID as the address mod_matrix_gw gives it (matrix_id_as_jid
 * false, its default): `@alice:matrix.org` is `alice%matrix.org@<gateway>`,
 * a person to chat with; `#room:matrix.org` is the MUC
 * `#room%matrix.org@<gateway>`, a room to join. Anything else is null.
 */
export function matrixResolution(gateway: string, address: string): GatewayResolution | null {
    const text = address.trim();
    const m = MATRIX_ID.exec(text);
    if (!m || !gateway) return null;
    const [, sigil, local, server] = m;
    const room = sigil === '#';
    const jid = `${room ? '#' : ''}${local}%${server!.toLowerCase()}@${gateway}`;
    const r: GatewayResolution = {
        kind: 'matrix',
        jid,
        gateway,
        label: t('{name} on {network}', { name: text, network: networkName('matrix') }),
        ok: true,
        error: '',
    };
    return room ? { ...r, room: true } : r;
}

/**
 * What a typed address is, asked of tacky's `gateway resolve` as the user
 * types (debounced) and once more on submit when the text moved since. A
 * plausible bare JID resolves at once, locally, as XMPP -- it needs no
 * gateway and no round trip to be chatted with -- and tacky's answer, when it
 * comes, refines the words. Text with an `@`, or a number, also goes to every
 * linked gateway that translates (`lookups`, `gateway translate`), and each
 * address they give stands beside the plain one, or for it where the text is
 * none: the first to come, a slow or refusing gateway holding nothing up. A
 * Matrix ID (`@alice:matrix.org`, `#room:matrix.org`) with a Matrix gateway
 * on the domain that does not translate is translated here, at once and
 * with no request (`matrixResolution`): tacky's `gateway resolve` knows
 * nothing of Matrix.
 */
export class AddressResolver extends Stateful<ResolveState> {
    #store: Store;
    #acc: string;
    #timer: ReturnType<typeof setTimeout> | null = null;
    #gen = 0;
    /** The address the current resolution is for. */
    #resolved = '';
    #inflight: Promise<GatewayResolution | null> | null = null;
    #inflightFor = '';
    #off: () => void;

    constructor(store: Store, acc: string) {
        super({ address: '', resolution: null, answers: [], busy: false, error: '' });
        this.#store = store;
        this.#acc = acc;
        // The gateways may be listed after the ID was typed: it is translated then.
        this.#off = gateways(store).subscribe(() => this.#gatewaysMoved());
    }

    dispose(): void {
        this.#clearTimer();
        this.#gen++;
        this.dropListeners();
        this.#off();
    }

    /** The field changed. */
    set(text: string): void {
        const address = text.trim();
        if (address === this.state.address) return;
        this.#clearTimer();
        this.#gen++;
        const matrix = this.#matrix(address);
        const local = localResolution(address) ?? matrix;
        this.#resolved = local ? address : '';
        this.patch({ address, resolution: local, answers: [], error: '', busy: address !== '' && !matrix });
        const lookups = this.#lookups(address).length > 0;
        // A Matrix ID translated here, with no other gateway to ask, is the whole answer.
        if (!address || (matrix && !lookups)) return;
        this.#timer = setTimeout(
            () => {
                this.#timer = null;
                void this.#ask(address);
            },
            lookups ? LOOKUP_DEBOUNCE_MS : DEBOUNCE_MS,
        );
    }

    /**
     * The resolution for the address as it stands: tacky's answer when it
     * has one for this text, a JID's own (tacky's refinement may still be on
     * its way and changes nothing about how the chat starts), else tacky's
     * answer now.
     */
    resolve(): Promise<GatewayResolution | null> {
        const address = this.state.address;
        if (!address) return Promise.resolve(null);
        const ready = this.ready();
        if (ready) return Promise.resolve(ready);
        if (this.#inflight && this.#inflightFor === address) return this.#inflight;
        this.#clearTimer();
        return this.#ask(address);
    }

    /** The resolution that stands for the address now, without asking; null when one is owed. */
    ready(): GatewayResolution | null {
        const address = this.state.address;
        const r = this.state.resolution;
        if (!address || !r || this.#resolved !== address) return null;
        // An answer still out for older text does not hold this one up.
        return r.ok || (!this.#timer && (!this.#inflight || this.#inflightFor !== address)) ? r : null;
    }

    /** The gateways to ask: only for text shaped like an address, the field being New chat's search too. */
    #lookups(address: string): Gateway[] {
        const number = /^\+?[\d\s().-]+$/.test(address) && address.replace(/\D/g, '').length >= 5;
        return number || address.includes('@') ? gateways(this.#store).lookups(this.#acc) : [];
    }

    #ask(address: string): Promise<GatewayResolution | null> {
        const gen = this.#gen;
        const matrix = this.#matrix(address);
        const lookups = this.#lookups(address);
        if (matrix) this.#resolved = address;
        this.patch(matrix ? { resolution: matrix, busy: false, error: '' } : { busy: true });
        if (matrix && !lookups.length) return Promise.resolve(matrix);
        this.#inflightFor = address;
        const refused: string[] = [];
        const asked = lookups.map(async (g) => {
            let why = t('No such address.');
            try {
                const jid = await gateways(this.#store).translate(this.#acc, g, address);
                if (jid) return this.#answered(gen, address, translated(g, address, jid));
            } catch (err) {
                why = reason(err);
            }
            refused.push(lookups.length > 1 ? `${gatewayName(g)}: ${why}` : why);
        });
        if (!matrix) asked.push(this.#askTacky(gen, address, lookups.length > 0));
        const p = new Promise<GatewayResolution | null>((done) => {
            // The first address to come starts the chat: no other answer is waited for.
            const stands = () => {
                if (gen === this.#gen && this.state.resolution?.ok) done(this.state.resolution);
            };
            for (const one of asked) void one.then(stands);
            void Promise.all(asked).then(() => {
                if (gen !== this.#gen) return done(null);
                if (!this.state.resolution?.ok && lookups.length) {
                    // The gateways' own words are the verdict: nobody by that name, locked, not linked.
                    const g = lookups[0]!;
                    this.#resolved = address;
                    this.patch({ resolution: { kind: g.kind, jid: '', gateway: g.jid, label: refused.join(' · '), ok: false, error: 'lookup-failed' }, error: '' });
                }
                this.patch({ busy: false });
                done(this.state.resolution);
            });
        }).finally(() => {
            if (this.#inflight === p) {
                this.#inflight = null;
                this.#inflightFor = '';
            }
        });
        this.#inflight = p;
        return p;
    }

    /** A gateway's address for the text: beside what stands, or for it while nothing does. */
    #answered(gen: number, address: string, r: GatewayResolution): void {
        const { answers, resolution } = this.state;
        if (gen !== this.#gen || answers.some((a) => a.jid === r.jid)) return;
        if (!resolution?.ok) this.#resolved = address;
        this.patch({ answers: [...answers, r], ...(resolution?.ok ? {} : { resolution: r, busy: false, error: '' }) });
    }

    /** tacky's own reading of the text (`gateway resolve`); that it knows none says nothing while `others` are asked too. */
    async #askTacky(gen: number, address: string, others: boolean): Promise<void> {
        let r: GatewayResolution | null;
        let error = '';
        try {
            r = resolutionOf(await this.#store.backend.request<Record<string, JsonValue>>('gateway', 'resolve', { acc: this.#acc, address }));
        } catch (err) {
            // tacky could not say: a plausible JID still stands on its own.
            r = localResolution(address);
            if (!r) error = reason(err);
        }
        if (gen !== this.#gen || (others && !r?.ok) || (this.state.resolution?.ok && this.state.answers.includes(this.state.resolution))) return;
        this.#resolved = r ? address : '';
        this.patch({ resolution: r, busy: false, error });
        this.#probeRoom(gen, r);
    }

    /**
     * A plain XMPP address is asked whether it is a room (its disco#info
     * names a conference): one is then a room's resolution, joined as a
     * room on Start, never added as a contact and written to one to one,
     * which the room refuses and its CAPTCHA answers.
     */
    #probeRoom(gen: number, r: GatewayResolution | null): void {
        if (!r || !r.ok || r.room || r.kind !== 'xmpp' || !r.jid) return;
        void probeRoom(this.#store.backend, this.#acc, r.jid).then((room) => {
            if (!room || gen !== this.#gen) return;
            this.patch({ resolution: { ...r, room: true } });
        });
    }

    /** A Matrix ID, translated for the domain's Matrix gateway; null when it is not one or there is none. */
    #matrix(address: string): GatewayResolution | null {
        if (!matrixId(address)) return null;
        const gw = gateways(this.#store).matrixLookup(this.#acc);
        return gw ? matrixResolution(gw.jid, address) : null;
    }

    #gatewaysMoved(): void {
        const address = this.state.address;
        if (!address || this.#resolved === address) return;
        const matrix = this.#matrix(address);
        if (!matrix) return;
        this.#clearTimer();
        this.#gen++;
        // tacky's answer still out for this text is superseded: its
        // generation is gone, and `resolve` must not wait on it for nothing.
        this.#inflight = null;
        this.#inflightFor = '';
        this.#resolved = address;
        this.patch({ resolution: matrix, busy: false, error: '' });
    }

    #clearTimer(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
    }

}

/** The address an `xmpp:` URI pasted in a field names (RFC 5122: its path, the query left); other text as it is. */
function xmppPath(text: string): string {
    const m = /^\s*xmpp:(?:\/\/[^/]*\/)?([^?#]*)/i.exec(text);
    if (!m) return text;
    try {
        return decodeURIComponent(m[1]!);
    } catch {
        return m[1]!;
    }
}

/** A bare JID needs nobody's help: resolved here, as tacky would resolve it. */
export function localResolution(address: string): GatewayResolution | null {
    const jid = bareJid(xmppPath(address));
    if (!jid || !plausiblePeer(jid) || /^[@#!+]/.test(jid) || (/^[\d\s().-]+$/.test(address) && !plausibleDomain(jid))) return null;
    return { kind: 'xmpp', jid, gateway: '', label: jid, ok: true, error: '' };
}

/** The gateway's answer as a resolution: "@name on Telegram via tg.example". */
function translated(gw: Gateway, address: string, jid: string): GatewayResolution {
    return { kind: gw.kind, jid, gateway: gw.jid, label: t('{name} on {network}', { name: address, network: gatewayName(gw) }), ok: true, error: '' };
}

export function resolutionOf(v: JsonValue | Record<string, JsonValue> | null | undefined): GatewayResolution {
    const m = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, JsonValue>;
    const ok = m.ok === true || m.ok === 1 || m.ok === '1';
    return {
        kind: String(m.kind ?? 'unknown') || 'unknown',
        jid: String(m.jid ?? ''),
        gateway: String(m.gateway ?? ''),
        label: String(m.label ?? ''),
        ok,
        error: String(m.error ?? ''),
    };
}

/**
 * Start a chat with a resolved address: whatever network it is on, the peer
 * is a roster item (`roster add`, when asked to add; the chat opens either
 * way) -- an XMPP JID, or the JID a gateway (XEP-0100) gives the address.
 * A room (a Matrix room alias, `room` set, or a JID whose disco#info names
 * a conference) is joined instead -- a bookmark with autojoin, as Join room
 * does -- and its chat opened; `add` has no meaning there. Resolves to the
 * JID of the chat opened.
 */
export async function startResolved(
    store: Store,
    acc: string,
    r: GatewayResolution,
    o: { name?: string; add?: boolean; status?: string; vetted?: boolean } = {},
): Promise<string> {
    if (!r.ok || !r.jid) throw new Error(resolutionText(r) || t('No such address.'));
    if (r.room) {
        // The room's own chat (room?join), never its bare JID as a person's.
        await openRoom(store, acc, r.jid);
        return `${roomOf(r.jid)}?join`;
    }
    if (o.add !== false) {
        // Known first to be a contact's address (state/identify.ts): a room
        // is offered to join, an unreachable or invalid one refused with its
        // reason, and nothing opens; `vetted` when the caller asked already.
        if (!o.vetted) {
            const id = await identifyAddress(store, acc, r.jid);
            if (!(await vetContact(store, acc, id))) throw new Error(notAContact(id) || t('No such address.'));
        }
        const name = (o.name ?? '').trim();
        // A line to go with the request (RFC 6121 <status/>), when given.
        const status = (o.status ?? '').trim();
        store.backend.notify('roster', 'add', { acc, jid: r.jid, ...(name ? { name } : {}), ...(status ? { status } : {}), ...requestNick(store, acc) });
        subscriptionRequests(store).added(acc, r.jid);
    }
    await store.openChat(r.jid, acc);
    return r.jid;
}
