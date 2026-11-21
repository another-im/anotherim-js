import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { formValues, type WireForm } from './forms.js';
import { gateways, isGateway, localResolution, matrixId, serviceOf, translates, type Gateway, type Service } from './gateways.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';

export type { Service } from './gateways.js';

/** One person a directory answered with. */
export interface PersonHit {
    jid: string;
    /** The best of the name-ish columns; '' when the directory gave none. */
    name: string;
    fields: Record<string, string>;
}

export interface PeopleState {
    services: Service[];
    /** The services have been heard at least once, so "none" means none. */
    servicesKnown: boolean;
    /** The text last searched, trimmed; '' before a search. */
    query: string;
    /** A search is out. */
    busy: boolean;
    /** Whom the directory answered with, each JID once. */
    hits: PersonHit[];
    /** Why nothing was found, as the directory worded it. */
    error: string;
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

/**
 * The server's people directory: a service that says it is one (disco
 * identity category `directory`, type `user`: the another.im directory at
 * people.<domain>, ejabberd's vjud) and answers XEP-0055, or any other
 * searchable service that is no gateway.
 */
export function isDirectory(s: Service): boolean {
    if (isGateway(s) || !searchable(s)) return false;
    return true;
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
 * (XEP-0100 4.2's <registered/> missing). Until it has said, or for one
 * reached through its commands only, by its presence: offline to us with
 * commands -- tackygram sends unavailable until a Telegram account is
 * linked, and a plain available presence once it is.
 */
export function needsLink(g: Pick<Gateway, 'features' | 'show' | 'commands' | 'kind'> & Partial<Pick<Gateway, 'registers' | 'registered'>>): boolean {
    if (g.registers && g.registered !== undefined) return !g.registered;
    return (g.commands || !!g.registers) && g.show === 'offline' && (translates(g) || searchable(g) || g.kind === 'telegram');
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

// -- what was typed into Find people ----------------------------------------

/** Which of the directory's fields one line of text goes into. */
export type QueryShape = 'name' | 'phone' | 'code';

/** The separators a number is written with, dropped before it is read. */
const NUMBER_SEPARATORS = /[\s().-]/g;

/**
 * What the text is, by its shape: exactly 11 digits is a personal code
 * (the Estonian isikukood), checked before a phone; 7 to 15 digits, a
 * leading + allowed, is a phone number; anything else is a name.
 */
export function queryShape(text: string): QueryShape {
    const t = text.trim();
    const bare = t.replace(NUMBER_SEPARATORS, '');
    if (/^\d{11}$/.test(t)) return 'code';
    if (/^\+?\d{7,15}$/.test(bare) && /^\+?[\d\s().-]+$/.test(t)) return 'phone';
    return 'name';
}

/** A phone number as the directory takes it: digits only, a leading + kept. */
export function phoneNumber(text: string): string {
    const t = text.trim();
    return (t.startsWith('+') ? '+' : '') + t.replace(/\D/g, '');
}

/** The another.im directory's fields (https://ns.another.im/directory/0's search form). */
const DIRECTORY_FIELDS: readonly QueryShape[] = ['name', 'phone', 'code'];

/** The form is the another.im directory's: it has a `name`, `phone` or `code` field. */
export function peopleForm(form: WireForm | null): boolean {
    return (form?.fields ?? []).some((f) => DIRECTORY_FIELDS.includes(f.var as QueryShape));
}

/**
 * The answers one line of text gives a directory's form. The another.im
 * directory's: the text in the one field its shape names (`queryShape`), a
 * phone number normalised (`phoneNumber`), a name as typed; a shape its form
 * has no field for goes in as a name. Any other directory's (ejabberd's
 * vjud: user, fn, first, last, nick...): the text in its name field
 * (`nameField`) with a `*` after it, so the start of a name matches.
 */
export function directoryAnswers(form: WireForm | null, text: string): Record<string, string[]> {
    const query = text.trim();
    if (peopleForm(form)) {
        const vars = new Set((form?.fields ?? []).map((f) => f.var));
        const shape = queryShape(query);
        const field = vars.has(shape) ? shape : 'name';
        return { [field]: [shape === 'phone' && field === 'phone' ? phoneNumber(query) : query] };
    }
    const field = nameField(form);
    return field ? { [field]: [prefixOf(query)] } : {};
}

/**
 * Find people's controller: the server's people directory, searched with
 * one line of text.
 *
 * The account's domain lists its services; the directory is the one that
 * says so (`isDirectory`). Its search form is asked once and filled by the
 * text's shape (`directoryAnswers`); with several directories listed each is
 * asked and the people they answer are one list, each JID once. Services are
 * re-read on connect, since tacky discovers them per session. Gateways have
 * no part here: Add contact reaches through them (state/add-contact.ts).
 */
export class PeopleFinder {
    #store: Store;
    #acc: string;
    #state: PeopleState = { services: [], servicesKnown: false, query: '', busy: false, hits: [], error: '' };
    #listeners = new Set<(s: PeopleState) => void>();
    #off: Array<() => void>;
    /** Bumped by every search, so an answer for older text is dropped. */
    #gen = 0;
    /** Each service's search form, asked once. */
    #forms = new Map<string, Promise<WireForm>>();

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
        ];
    }

    get state(): PeopleState {
        return this.#state;
    }

    /** The server's people directories. */
    get directories(): Service[] {
        return this.#state.services.filter(isDirectory);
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
     * domain once more (`refresh: 1`), for a service that came up after the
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

    /** Ask every directory for the text. */
    search(text: string): void {
        const query = text.trim();
        const gen = ++this.#gen;
        const dirs = this.directories;
        this.#patch({ query, hits: [], error: '', busy: !!query && dirs.length > 0 });
        if (!query || !dirs.length) return;
        void Promise.allSettled(dirs.map((d) => this.#searchService(d.jid, query))).then((done) => {
            if (gen !== this.#gen) return;
            const hits: PersonHit[] = [];
            for (const d of done) if (d.status === 'fulfilled') for (const h of d.value) if (h.jid && !hits.some((x) => x.jid === h.jid)) hits.push(h);
            const failed = done.find((d): d is PromiseRejectedResult => d.status === 'rejected');
            this.#patch({ busy: false, hits, error: !hits.length && failed ? reason(failed.reason) : '' });
        });
    }

    /** XEP-0055: the service's own form, filled by the text's shape. */
    async #searchService(service: string, query: string): Promise<PersonHit[]> {
        let form = this.#forms.get(service);
        if (!form) {
            form = this.#store.backend.request<WireForm>('search', 'form', { acc: this.#acc, service });
            this.#forms.set(service, form);
            form.catch(() => this.#forms.delete(service));
        }
        const wire = await form;
        const answer = await this.#store.backend.request<JsonValue>('search', 'submit', {
            acc: this.#acc,
            service,
            form: wire as unknown as JsonValue,
            values: formValues(wire, directoryAnswers(wire, query)),
        });
        return rowsOf(answer);
    }

    #applyServices(list: JsonValue[]): void {
        const services = list.map(serviceOf);
        gateways(this.#store).apply(this.#acc, services);
        directories(this.#store).apply(this.#acc, services);
        this.#patch({ services, servicesKnown: true });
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

/**
 * Whether each account's server has a people directory, for the ways into
 * Find people (the Contacts window, the pencil's menu): greyed out where it
 * has none (the user, 2026-10-22: '"Find people" should be greyed out/disabled
 * if server not support it'). Fed by `search <Services>`, by Find people's
 * own answer and by `ensure`, which asks once for an account nothing has
 * told it about; `has` is undefined until then, and stays what it was while
 * a later answer is out, so the entry does not flicker. While it is
 * undefined the entries are greyed too, "Checking for a people directory…"
 * (#45, the user: "we should not allow to execute it"), so a question that
 * fails is asked again: after a pause that grows (10 s, doubling, at most
 * five minutes) and whenever the account connects.
 */
export class Directories {
    #store: Store;
    #has = new Map<string, boolean>();
    #asked = new Set<string>();
    #listeners = new Set<() => void>();
    /** A failed question's next try, and how long the pause before it was. */
    #retry = new Map<string, { timer: ReturnType<typeof setTimeout>; ms: number }>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('search', 'Services', (args) => {
            const acc = String(args.acc ?? '');
            if (acc) this.apply(acc, (Array.isArray(args.services) ? args.services : []).map(serviceOf));
        });
        store.onConnected((acc) => {
            if (!this.#has.has(acc)) this.ensure(acc);
        });
    }

    /** true: the server has one; false: it lists none; undefined: not known yet. */
    has(acc: string): boolean | undefined {
        return this.#has.get(acc);
    }

    /** Ask the domain once, for an account nothing has listed yet; a failure asks again later. */
    ensure(acc: string): void {
        if (!acc || this.#has.has(acc) || this.#asked.has(acc)) return;
        this.#asked.add(acc);
        const pending = this.#retry.get(acc);
        if (pending) clearTimeout(pending.timer);
        this.#store.backend
            .request<JsonValue>('search', 'services', { acc })
            .then((v) => this.apply(acc, (Array.isArray(v) ? v : []).map(serviceOf)))
            .catch(() => {
                this.#asked.delete(acc);
                if (this.#has.has(acc)) return;
                const ms = Math.min((pending?.ms ?? 5_000) * 2, 300_000);
                const timer = setTimeout(() => this.ensure(acc), ms);
                this.#retry.set(acc, { timer, ms });
            });
    }

    apply(acc: string, services: Service[]): void {
        const has = services.some(isDirectory);
        const pending = this.#retry.get(acc);
        if (pending) clearTimeout(pending.timer);
        this.#retry.delete(acc);
        if (this.#has.get(acc) === has) return;
        this.#has.set(acc, has);
        for (const fn of [...this.#listeners]) fn();
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }
}

/** What stands under a greyed Find people: none on the server, or not known yet; nothing when there is one. */
export function directoryNote(has: boolean | undefined): string | undefined {
    if (has === true) return undefined;
    return has === false ? t('This server has no people directory.') : t('Checking for a people directory…');
}

export function directories(store: Store): Directories {
    return store.feature('people-directories', (s) => new Directories(s));
}
