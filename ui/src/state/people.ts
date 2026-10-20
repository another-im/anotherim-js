import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { formValues, type WireForm } from './forms.js';
import {
    gateways,
    isGateway,
    localResolution,
    matrixId,
    offersLookup,
    serviceOf,
    translates,
    translatesLocally,
    type Gateway,
    type Service,
} from './gateways.js';
import { reason } from './reason.js';

export type { Service } from './gateways.js';

/** One person a directory answered with. */
export interface PersonHit {
    jid: string;
    /** The best of the name-ish columns; '' when the directory gave none. */
    name: string;
    fields: Record<string, string>;
}

/** What one section of Find people found for the text searched. */
export interface SectionState {
    busy: boolean;
    hits: PersonHit[];
    /** Why nothing was found, as the service worded it. */
    error: string;
}

export interface PeopleState {
    services: Service[];
    /** The services have been heard at least once, so "none" means none. */
    servicesKnown: boolean;
    /** The text last searched, trimmed; '' before a search. */
    query: string;
    /** Per service (its JID, lower-cased): what it found. A service the text does not fit is not asked and has none. */
    sections: Record<string, SectionState>;
}

export const SEARCH_NS = 'jabber:iq:search';

/**
 * A service that can be searched: it advertises XEP-0055. A gateway that
 * does is how the people behind it are found -- its form asks what that
 * network goes by (a Telegram username, a Matrix id) and answers with their
 * address at the gateway.
 */
export function searchable(s: Pick<Service, 'features'>): boolean {
    return (s.features ?? []).includes(SEARCH_NS);
}

/** The node of the command that links an account to a gateway: the Telegram gateway's `register` ("Link Telegram account"). */
export const LINK_NODE = 'register';

/**
 * The account has to link itself to this gateway before it finds anyone
 * there: it has commands (the `register` that links) and it is offline to
 * us -- tackygram sends unavailable until a Telegram account is linked, and
 * a plain available presence once it is.
 */
export function needsLink(g: Pick<Gateway, 'features' | 'show' | 'commands' | 'kind'>): boolean {
    return g.commands && g.show === 'offline' && (translates(g) || searchable(g) || g.kind === 'telegram');
}

/** A Telegram username, with or without its @, or a Telegram user id: what tackygram's jabber:iq:gateway takes. */
const TELEGRAM_NAME = /^@?[A-Za-z][A-Za-z0-9_]{2,31}$|^-?\d{1,20}$/;
/** A telephone number, loosely: the gateway cleans it up. */
const PHONE = /^\+?[\d\s().-]{6,}$/;

/**
 * The text is something this gateway can be asked about: an @username (or
 * an id) on Telegram, a phone number on the telephone, a Matrix ID on a
 * Matrix gateway that translates, anything but an XMPP address or a Matrix
 * ID elsewhere. An XMPP address needs no gateway.
 */
export function fits(g: Pick<Gateway, 'kind'>, text: string): boolean {
    if (localResolution(text)) return false;
    switch (g.kind) {
        case 'telegram':
            return TELEGRAM_NAME.test(text);
        case 'sip':
            return PHONE.test(text);
        case 'matrix':
            return matrixId(text);
        default:
            return !matrixId(text);
    }
}

/** The order the networks' sections come in: Telegram, Matrix, the telephone, then the rest as listed. */
const KIND_ORDER = ['telegram', 'matrix', 'sip'];
function kindRank(kind: string): number {
    const i = KIND_ORDER.indexOf(kind);
    return i < 0 ? KIND_ORDER.length : i;
}

/**
 * Finding someone, from one field: the Find people sheet's controller.
 *
 * The account's domain lists its services. Whatever answers
 * `jabber:iq:search` and is not a gateway is a directory of the home server
 * (ejabberd's vjud, Prosody's mod_vjud), searched with the text in its
 * name field (`nameField`). Gateways are the services with a `gateway`
 * identity (`gateways.ts` classifies them and reads their presence); each is
 * asked what it can answer for the text (`fits`): its jabber:iq:gateway
 * translation (XEP-0100, an @username into a JID) once the account is
 * linked to it, and its own XEP-0055 search where it has one. A Matrix
 * gateway that says neither (mod_matrix_gw) is not asked anything: the sheet
 * translates a Matrix ID itself (`matrixResolution`).
 *
 * A gateway whose presence moves (linked at last, unlocked) is asked again
 * for the text searched, so the Link button's flow ends in the answer.
 * Services are re-read on connect, since tacky discovers them per session.
 */
export class PeopleFinder {
    #store: Store;
    #acc: string;
    #state: PeopleState = { services: [], servicesKnown: false, query: '', sections: {} };
    #listeners = new Set<(s: PeopleState) => void>();
    #off: Array<() => void>;
    /** Bumped by every search, so an answer for older text is dropped. */
    #gen = 0;
    /** Each service's search form, asked once. */
    #forms = new Map<string, Promise<WireForm>>();
    /** Each gateway's presence as last seen, to tell when it moved. */
    #seen = new Map<string, string>();

    constructor(store: Store, acc: string) {
        this.#store = store;
        this.#acc = acc;
        this.#off = [
            store.backend.on('search', 'Services', (args) => {
                if (String(args.acc ?? '') !== this.#acc) return;
                this.#applyServices(Array.isArray(args.services) ? args.services : []);
            }),
            // tacky walks the domain itself at <Ready>; the cached list is enough here.
            store.onConnected((acc) => acc === this.#acc && this.refreshServices(false)),
            gateways(store).subscribe(() => this.#gatewaysMoved()),
        ];
    }

    get state(): PeopleState {
        return this.#state;
    }

    /** The home server's people directories: searchable, and not a gateway. */
    get directories(): Service[] {
        return this.#state.services.filter((s) => searchable(s) && !isGateway(s));
    }

    /** The gateways among the services, classified, with the presence each shows, Telegram first. */
    get gateways(): Gateway[] {
        const known = gateways(this.#store).list(this.#acc);
        return this.#state.services
            .filter(isGateway)
            .map((s) => known.find((g) => g.jid.toLowerCase() === s.jid.toLowerCase()) ?? classified(s))
            .sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
    }

    /** What the service found for the text searched; undefined when it was not asked. */
    section(jid: string): SectionState | undefined {
        return this.#state.sections[jid.toLowerCase()];
    }

    subscribe(fn: (s: PeopleState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    dispose(): void {
        this.#gen++;
        for (const fn of this.#off) fn();
        this.#off = [];
        this.#listeners.clear();
    }

    /**
     * The domain's services. `again` (the sheet opening) has tacky walk the
     * domain once more (`refresh: 1`), for a gateway that came up after the
     * session's own walk (#5): the request answers the list tacky has, and
     * the walk's own arrives as `search <Services>`, heard above.
     */
    refreshServices(again = true): void {
        if (!this.#acc) return;
        this.#store.backend
            .request<JsonValue>('search', 'services', again ? { acc: this.#acc, refresh: 1 } : { acc: this.#acc })
            .then((v) => this.#applyServices(Array.isArray(v) ? v : []))
            .catch(() => {
                // A domain that will not say is one with nothing listed yet.
            });
    }

    /** Ask every directory and every gateway the text fits. */
    search(text: string): void {
        const query = text.trim();
        this.#gen++;
        this.#patch({ query, sections: {} });
        if (!query) return;
        for (const d of this.directories) this.#ask(d.jid, [this.#searchService(d.jid, prefixOf(query))]);
        for (const g of this.gateways) this.#askGateway(g, query);
    }

    /** One gateway, for the text: its translation while linked, its own search. */
    #askGateway(g: Gateway, query: string): void {
        if (translatesLocally(g) || needsLink(g) || !fits(g, query)) return;
        const asks: Array<Promise<PersonHit[]>> = [];
        if (offersLookup(g)) asks.push(this.#translate(g, query));
        if (searchable(g)) asks.push(this.#searchService(g.jid, query));
        if (asks.length) this.#ask(g.jid, asks);
    }

    /** The section's answers together, each JID once; the first refusal when none found anyone. */
    #ask(jid: string, asks: Array<Promise<PersonHit[]>>): void {
        const gen = this.#gen;
        const key = jid.toLowerCase();
        this.#setSection(key, { busy: true, hits: [], error: '' });
        void Promise.allSettled(asks).then((done) => {
            if (gen !== this.#gen) return;
            const hits: PersonHit[] = [];
            for (const d of done) if (d.status === 'fulfilled') for (const h of d.value) if (h.jid && !hits.some((x) => x.jid === h.jid)) hits.push(h);
            const failed = done.find((d): d is PromiseRejectedResult => d.status === 'rejected');
            this.#setSection(key, { busy: false, hits, error: !hits.length && failed ? reason(failed.reason) : '' });
        });
    }

    /** XEP-0100: the gateway turns what was typed into the JID to chat with. */
    async #translate(g: Gateway, query: string): Promise<PersonHit[]> {
        const address = g.kind === 'telegram' ? query.replace(/^@/, '') : query;
        const v = await this.#store.backend.request<JsonValue>('gateway', 'translate', { acc: this.#acc, jid: g.jid, address });
        const jid = String(v ?? '');
        return jid ? [{ jid, name: query, fields: {} }] : [];
    }

    /** XEP-0055: the service's own form, the text in its name field. */
    async #searchService(service: string, query: string): Promise<PersonHit[]> {
        let form = this.#forms.get(service);
        if (!form) {
            form = this.#store.backend.request<WireForm>('search', 'form', { acc: this.#acc, service });
            this.#forms.set(service, form);
            form.catch(() => this.#forms.delete(service));
        }
        const wire = await form;
        const field = nameField(wire);
        const answer = await this.#store.backend.request<JsonValue>('search', 'submit', {
            acc: this.#acc,
            service,
            form: wire as unknown as JsonValue,
            values: formValues(wire, field ? { [field]: [query] } : {}),
        });
        return rowsOf(answer);
    }

    #applyServices(list: JsonValue[]): void {
        const services = list.map(serviceOf);
        gateways(this.#store).apply(this.#acc, services);
        this.#patch({ services, servicesKnown: true });
    }

    /** A gateway's presence moved (linked, unlocked): it is asked again for the text searched. */
    #gatewaysMoved(): void {
        const query = this.#state.query;
        for (const g of this.gateways) {
            const now = `${g.show}|${g.status}`;
            const before = this.#seen.get(g.jid.toLowerCase());
            this.#seen.set(g.jid.toLowerCase(), now);
            if (query && before !== undefined && before !== now) this.#askGateway(g, query);
        }
        this.#patch({});
    }

    #setSection(key: string, s: SectionState): void {
        this.#patch({ sections: { ...this.#state.sections, [key]: s } });
    }

    #patch(part: Partial<PeopleState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/**
 * The text as a home directory is asked it: a name with a trailing `*`, so
 * the start of a name finds it (ejabberd's vjud matches a value exactly
 * unless it ends in one, and takes the star as "begins with"); left as typed
 * when it already has one, or is an address or an @username.
 */
export function prefixOf(text: string): string {
    return text.endsWith('*') || text.startsWith('@') || localResolution(text) ? text : `${text}*`;
}

/**
 * The field one line of text goes into: the first of the name-ish fields
 * the form has, else its first line of text. A directory's form is its
 * own (vjud's user, full name, given and family name; a gateway's
 * username), and Find people has one field.
 */
export function nameField(form: WireForm | null): string {
    const fields = (form?.fields ?? []).filter((f) => f.var && (f.type === 'text-single' || !f.type));
    for (const want of ['search', 'fn', 'FN', 'name', 'nick', 'nickname', 'username', 'user', 'first', 'given', 'email']) {
        if (fields.some((f) => f.var === want)) return want;
    }
    return fields[0]?.var ?? '';
}

/** A gateway the directory has not classified yet (its presence unread). */
function classified(s: Service): Gateway {
    const id = s.identities.find((i) => i.category === 'gateway');
    return {
        ...s,
        name: id?.name || s.name,
        kind: id?.type || s.type,
        commands: s.features.includes('http://jabber.org/protocol/commands'),
        show: '',
        status: '',
    };
}

/** The name is the first of the name-ish columns, else first and last together. */
function rowsOf(answer: JsonValue): PersonHit[] {
    const rows = (answer as { rows?: JsonValue[] } | null)?.rows ?? [];
    return rows.map((r) => {
        const row = (r ?? {}) as { jid?: string; fields?: Record<string, JsonValue> };
        const fields: Record<string, string> = {};
        for (const [k, v] of Object.entries(row.fields ?? {})) fields[k] = String(v ?? '');
        let name = '';
        for (const key of ['fn', 'FN', 'name', 'nick', 'nickname', 'NICKNAME']) {
            name = fields[key] ?? '';
            if (name) break;
        }
        if (!name) name = `${fields.first ?? ''} ${fields.last ?? ''}`.trim();
        return { jid: String(row.jid ?? ''), name, fields };
    });
}
