import type { JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { gateways, translatesLocally, type Gateway } from './gateways.js';
import { needsLink } from './people.js';
import { reason } from './reason.js';

/**
 * A gateway's search (XEP-0100 Gateway Interaction), Contacts & Bookmarks'
 * Find on <network> (gateway-find-sheet.ts) since 2026-10-22, the new-chat
 * picker's tab for the gateway before:
 * the user, 2026-10-21, "when we starting new chat - we can utilize the XEP
 * about foreign networks here - i.e. if the tackygram is connected - among
 * the chats, contacts and rooms - can be 'telegram' with its rules etc".
 *
 * A gateway gets a tab when the account is linked to it, the test Add
 * contact uses for Telegram (state/add-contact.ts `linkedTelegram`): it
 * has commands (it links through them), it is not waiting to be linked
 * (`needsLink`) and it is not offline to us. A gateway with no commands
 * (mod_matrix_gw, the telephone) is reached through the server and has no
 * tab; neither has one the account is not linked to.
 */
export function linkedGateway(g: Gateway): boolean {
    return g.commands && !translatesLocally(g) && !needsLink(g) && g.show !== 'offline';
}

/** The gateways with a tab, for one account, as the domain lists them. */
export function gatewayTabs(store: Store, acc: string): Gateway[] {
    return gateways(store).list(acc).filter(linkedGateway);
}

/** The tab's title: the gateway's disco identity name, else its domain's first label capitalised. */
export function gatewayTitle(g: Pick<Gateway, 'name' | 'jid'>): string {
    if (g.name.trim()) return g.name.trim();
    const label = g.jid.split('.')[0] ?? g.jid;
    return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The address is on the gateway: its domain is the gateway's. */
export function onGateway(jid: string, gateway: string): boolean {
    const bare = jid.toLowerCase().replace(/\/.*$/, '');
    const at = bare.indexOf('@');
    return at > 0 && bare.slice(at + 1) === gateway.toLowerCase();
}

/** What a gateway says about naming one of its users (jabber:iq:gateway get). */
export interface GatewayRules {
    /** Its explanation of what to type. */
    desc: string;
    /** The name of the field, for the search field's placeholder. */
    prompt: string;
}

/**
 * Each gateway's rules, asked once per session (`gateway prompt`) and
 * kept: `rules` answers what is known (undefined while asked, or when the
 * gateway would not say), and asks the first time.
 */
export class GatewayRulesCache {
    #store: Store;
    #known = new Map<string, GatewayRules | null>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
    }

    rules(acc: string, jid: string): GatewayRules | undefined {
        const key = `${acc}|${jid.toLowerCase()}`;
        if (!this.#known.has(key)) {
            this.#known.set(key, null);
            this.#store.backend
                .request<JsonValue>('gateway', 'prompt', { acc, jid })
                .then((v) => {
                    const m = (v ?? {}) as Record<string, JsonValue>;
                    this.#known.set(key, { desc: String(m.desc ?? '').trim(), prompt: String(m.prompt ?? '').trim() });
                    for (const fn of [...this.#listeners]) fn();
                })
                .catch(() => {
                    // A gateway that will not say has no line and the usual placeholder.
                });
        }
        return this.#known.get(key) ?? undefined;
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }
}

export function gatewayRules(store: Store): GatewayRulesCache {
    return store.feature('gateway-rules', (s) => new GatewayRulesCache(s));
}

/** What the text typed on a gateway's tab came to: the gateway's JID for it, or its refusal. */
export interface GatewayLookupState {
    /** The text asked about, trimmed; '' for none. */
    text: string;
    busy: boolean;
    jid: string;
    error: string;
}

/** The pause before the gateway is asked: it asks its network, as Add contact's does. */
export const GATEWAY_LOOKUP_MS = 500;

/**
 * The text typed on a gateway's tab, sent to the gateway as it settles
 * (`gateway translate`, jabber:iq:gateway set with the text as <prompt/>),
 * the answer's JID kept for the row it makes. An address already on the
 * gateway is its own answer.
 */
export class GatewayLookup {
    #store: Store;
    #acc: string;
    #gateway: string;
    #ms: number;
    #state: GatewayLookupState = { text: '', busy: false, jid: '', error: '' };
    #listeners = new Set<(s: GatewayLookupState) => void>();
    #timer: ReturnType<typeof setTimeout> | null = null;
    #gen = 0;

    constructor(store: Store, acc: string, gateway: string, ms = GATEWAY_LOOKUP_MS) {
        this.#store = store;
        this.#acc = acc;
        this.#gateway = gateway;
        this.#ms = ms;
    }

    get gateway(): string {
        return this.#gateway;
    }

    get state(): GatewayLookupState {
        return this.#state;
    }

    subscribe(fn: (s: GatewayLookupState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    dispose(): void {
        this.#clear();
        this.#gen++;
        this.#listeners.clear();
    }

    /** The text to ask about; '' asks nothing. */
    set(text: string): void {
        const typed = text.trim();
        if (typed === this.#state.text) return;
        this.#clear();
        const gen = ++this.#gen;
        if (!typed) {
            this.#patch({ text: '', busy: false, jid: '', error: '' });
            return;
        }
        if (onGateway(typed, this.#gateway)) {
            this.#patch({ text: typed, busy: false, jid: typed.toLowerCase().replace(/\/.*$/, ''), error: '' });
            return;
        }
        this.#patch({ text: typed, busy: true, jid: '', error: '' });
        this.#timer = setTimeout(() => {
            this.#timer = null;
            this.#store.backend
                .request<JsonValue>('gateway', 'translate', { acc: this.#acc, jid: this.#gateway, address: typed })
                .then(
                    (v) => {
                        if (gen !== this.#gen) return;
                        const jid = String(v ?? '');
                        this.#patch({ busy: false, jid, error: jid ? '' : 'item-not-found' });
                    },
                    (err: unknown) => gen === this.#gen && this.#patch({ busy: false, jid: '', error: reason(err) }),
                );
        }, this.#ms);
    }

    #clear(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
    }

    #patch(part: Partial<GatewayLookupState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}
