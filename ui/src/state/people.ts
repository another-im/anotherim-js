import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { formValues, type WireForm } from './forms.js';
import { gateways, isGateway, offersLookup, serviceOf, translates, type Gateway, type Service } from './gateways.js';
import { reason } from './reason.js';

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
    /** The directory being searched. */
    service: string;
    form: WireForm | null;
    busy: boolean;
    error: string;
    results: PersonHit[];
    searched: boolean;
}

export const SEARCH_NS = 'jabber:iq:search';

/**
 * A service that can be searched: it advertises XEP-0055. A gateway that
 * does is how the people behind it are found -- its form asks what that
 * network goes by (a Telegram username, a Matrix id) and answers with their
 * address at the gateway -- so the clients search it like a directory.
 */
export function searchable(s: Pick<Service, 'features'>): boolean {
    return (s.features ?? []).includes(SEARCH_NS);
}

/**
 * How a gateway's people are reached, in the order Find people tries:
 * `search`, its own XEP-0055 form ("Find people on Telegram…"); `lookup`,
 * a name translated into an address (XEP-0100, "Add a contact on
 * Telegram…"), or a Matrix ID the client translates itself
 * (`translatesLocally`: "Add a contact on Matrix…"); `link`, the XEP-0100
 * lookup while the gateway is offline to us -- a Telegram one is until the
 * account is linked, so linking comes first and its Link… command is the
 * way; `commands`, its ad-hoc commands and nothing else; `address`, none of
 * these -- a SIP gateway that does not translate is reached by an address
 * someone already has, and its row offers nothing to press.
 */
export type GatewayWay = 'search' | 'lookup' | 'link' | 'commands' | 'address';

export function gatewayWay(g: Pick<Gateway, 'features' | 'show' | 'commands'> & { kind?: string }): GatewayWay {
    if (searchable(g)) return 'search';
    if (offersLookup(g)) return 'lookup';
    if (translates(g) && g.commands) return 'link';
    if (g.commands) return 'commands';
    return 'address';
}

/** The node of the command that links an account to a gateway: the Telegram gateway's `register`, Transports' Link…. */
export const LINK_NODE = 'register';

/**
 * Finding someone: `PeopleSearch.cpp`, one per find-people sheet.
 *
 * The account's domain lists its services, and whatever answers
 * `jabber:iq:search` is a directory, whatever it calls itself -- ejabberd's
 * vjud, Prosody's mod_vjud, a personal-code component. Its own form is the
 * search. Gateways are the services with a `gateway` identity (`gateways.ts`
 * classifies them and reads their presence): a Telegram one is reached
 * through its commands (`adhoc.ts`), a Matrix one by a Matrix ID the client
 * translates (`gateway-lookup-sheet.ts`), a SIP one by its address.
 * Services are re-read on connect, since tacky discovers them per session; a
 * search is the user's doing, so it is not.
 */
export class PeopleSearch {
    #store: Store;
    #acc: string;
    #state: PeopleState = {
        services: [],
        servicesKnown: false,
        service: '',
        form: null,
        busy: false,
        error: '',
        results: [],
        searched: false,
    };
    #listeners = new Set<(s: PeopleState) => void>();
    #off: Array<() => void>;
    /** Bumped by `selectService` and `clear`, so a stale form or result is dropped. */
    #gen = 0;
    #inflight = 0;
    #searching = false;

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
            // A gateway's presence moving (locked, linked) redraws its row.
            gateways(store).subscribe(() => this.#patch({})),
        ];
    }

    get state(): PeopleState {
        return this.#state;
    }

    get directories(): Service[] {
        return this.#state.services.filter(searchable);
    }

    /** The gateways among the services, classified, with the presence each shows. */
    get gateways(): Gateway[] {
        const known = gateways(this.#store).list(this.#acc);
        return this.#state.services
            .filter(isGateway)
            .map((s) => known.find((g) => g.jid.toLowerCase() === s.jid.toLowerCase()) ?? classified(s));
    }

    subscribe(fn: (s: PeopleState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    dispose(): void {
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

    /** Pick a directory and ask for its form. */
    selectService(jid: string): void {
        if (!jid) return;
        const gen = ++this.#gen;
        this.#patch({ service: jid, form: null, results: [], searched: false, error: '' });
        this.#track(
            this.#store.backend.request<JsonValue>('search', 'form', { acc: this.#acc, service: jid }),
            (form) => gen === this.#gen && this.#patch({ form: form as unknown as WireForm }),
            (err) => gen === this.#gen && this.#patch({ error: reason(err) }),
        );
    }

    /** Search with these answers (as `<aim-data-form>` holds them). One at a time. */
    search(answers: Record<string, string[]>): void {
        const { service, form } = this.#state;
        if (!service || this.#searching) return;
        this.#searching = true;
        const gen = this.#gen;
        this.#patch({ error: '' });
        this.#track(
            this.#store.backend.request<JsonValue>('search', 'submit', {
                acc: this.#acc,
                service,
                form: form as unknown as JsonValue,
                values: formValues(form, answers),
            }),
            (answer) => {
                this.#searching = false;
                if (gen === this.#gen) this.#patch({ results: rowsOf(answer), searched: true });
            },
            (err) => {
                this.#searching = false;
                if (gen === this.#gen) this.#patch({ error: reason(err) });
            },
        );
    }

    clear(): void {
        this.#gen++;
        this.#searching = false;
        this.#patch({ service: '', form: null, results: [], searched: false, error: '' });
    }

    #applyServices(list: JsonValue[]): void {
        const services = list.map(serviceOf);
        gateways(this.#store).apply(this.#acc, services);
        this.#patch({ services, servicesKnown: true });
        // The first directory is the one to search, unless one was picked.
        if (!this.#state.service && this.directories[0]) this.selectService(this.directories[0].jid);
    }

    #track<T>(req: Promise<T>, ok: (v: T) => unknown, fail: (err: unknown) => unknown): void {
        this.#inflight++;
        this.#patch({ busy: true });
        req.then(ok, fail).finally(() => {
            this.#inflight--;
            this.#patch({ busy: this.#inflight > 0 });
        });
    }

    #patch(part: Partial<PeopleState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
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
