import type { JsonValue } from '../protocol/frames.js';
import type { DiscoIdentity, DiscoItem } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { type AdhocItem } from './adhoc.js';
import { COMMANDS_NS, gateways, isGateway, isLocked, serviceOf, type Gateway, type Service } from './gateways.js';
import { searchable } from './people.js';
import { reason } from './reason.js';

/** One gateway as the Transports sheet draws it: the directory's row plus what this sheet has asked it. */
export interface TransportCard extends Gateway {
    /** Its commands, once listed (`adhoc list`); null until asked, [] when it has none. */
    actions: AdhocItem[] | null;
    actionsBusy: boolean;
    /** What it lists (`disco items`): null until browsed. */
    items: DiscoItem[] | null;
    itemsBusy: boolean;
    itemsError: string;
    /** Why an empty list is empty, when the service said (`disco <Empty>`'s condition). */
    itemsCondition: string;
    /** The browse section is open. */
    browsing: boolean;
}

/** The account's own server, the first card. Its commands live in Service discovery, not here. */
export interface ServerCard {
    jid: string;
    identities: DiscoIdentity[];
    features: string[];
    busy: boolean;
    error: string;
}

export interface TransportsState {
    server: ServerCard;
    cards: TransportCard[];
    /** The domain's people directories: services that answer jabber:iq:search and are not gateways (vjud). */
    directories: Service[];
    /** The services have been heard at least once. */
    known: boolean;
    error: string;
}

/**
 * The words for what the account has with a gateway, where its presence
 * can tell: a Telegram gateway is in the roster only once registered, and
 * says `locked` until the passphrase is given; Matrix and SIP link nothing.
 */
export function linkState(g: Pick<Gateway, 'kind' | 'show' | 'status'>): string {
    switch (linkKind(g)) {
        case 'nothing':
            return t('Reached by address');
        case 'locked':
            return t('Linked, locked');
        case 'linked':
            return t('Linked');
        case 'unlinked':
            return t('Not linked');
        default:
            return '';
    }
}

/** What `linkState` puts into words, for code that acts on it: '' where the presence cannot tell. */
export function linkKind(g: Pick<Gateway, 'kind' | 'show' | 'status'>): '' | 'nothing' | 'locked' | 'linked' | 'unlinked' {
    if (g.kind === 'matrix' || g.kind === 'sip') return 'nothing';
    if (g.kind !== 'telegram') return '';
    if (isLocked(g.status)) return 'locked';
    if (g.status || (g.show && g.show !== 'offline')) return 'linked';
    if (g.show === 'offline') return 'unlinked';
    return '';
}

/**
 * The transports browser: `TransportsSheet`. The server's own card (its
 * identities and features from `disco info`; its commands are Service
 * discovery's), the domain's people directories (non-gateway services that
 * answer jabber:iq:search), then one card per gateway the domain lists, with the gateway's commands
 * as its actions and, on request, what it lists as disco#items -- the
 * Telegram gateway lists the user's chats as `<id>@telegram.<domain>` --
 * each a chat to open or a contact to add.
 *
 * The gateway rows themselves come from `gateways.ts`, so a presence change
 * (unlocked, linked) moves the card here as it does everywhere.
 */
export class Transports {
    #store: Store;
    #acc: string;
    #state: TransportsState;
    #listeners = new Set<(s: TransportsState) => void>();
    #off: Array<() => void> = [];
    /** What this sheet has asked each gateway, kept across the directory's updates. */
    #asked = new Map<string, Pick<TransportCard, 'actions' | 'actionsBusy' | 'items' | 'itemsBusy' | 'itemsError' | 'itemsCondition' | 'browsing'>>();
    #gen = 0;

    constructor(store: Store, acc: string) {
        this.#store = store;
        this.#acc = acc;
        this.#state = {
            server: { jid: domainOf(acc), identities: [], features: [], busy: false, error: '' },
            cards: [],
            directories: [],
            known: false,
            error: '',
        };
        this.#off = [
            gateways(store).subscribe(() => this.#rebuild()),
            // The walk's own list: the directories among it (gateways.ts keeps the gateways).
            store.backend.on('search', 'Services', (args) => {
                if (String(args.acc ?? '') === this.#acc) this.#patch({ directories: directoriesOf(Array.isArray(args.services) ? args.services : []) });
            }),
            // tacky walks the domain itself at <Ready>; the cached list is enough here.
            store.onConnected((a) => a === this.#acc && this.refresh(false)),
            // An empty list with a reason (item-not-found, feature-not-implemented).
            store.backend.on('disco', 'Empty', (args) => {
                if (String(args.acc ?? '') !== this.#acc || String(args.node ?? '') !== '') return;
                const jid = String(args.jid ?? '');
                if (this.#card(jid)) this.#ask(jid, { itemsCondition: String(args.condition ?? '') });
            }),
        ];
    }

    get state(): TransportsState {
        return this.#state;
    }

    subscribe(fn: (s: TransportsState) => void): () => void {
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
     * The domain's services and the server's own card. `again` (the sheet
     * opening: the user wants what the server reaches now) has tacky walk
     * the domain once more (`refresh: 1`), so a gateway that came up after
     * the session's own walk is found (#5). The request answers the list
     * tacky has, drawn at once; the walk's own list arrives as `search
     * <Services>`, which `gateways.ts` hears, and the cards follow it.
     */
    refresh(again = true): void {
        if (!this.#acc) return;
        const gen = this.#gen;
        this.#store.backend
            .request<JsonValue>('search', 'services', again ? { acc: this.#acc, refresh: 1 } : { acc: this.#acc })
            .then((v) => {
                if (gen !== this.#gen) return;
                const list = Array.isArray(v) ? v : [];
                gateways(this.#store).apply(this.#acc, list);
                this.#patch({ known: true, error: '', directories: directoriesOf(list) });
                this.#rebuild();
            })
            .catch((err: unknown) => gen === this.#gen && this.#patch({ known: true, error: reason(err) }));
        this.#readServer();
    }

    /** List a gateway's commands, its actions on the card. */
    listActions(jid: string): void {
        const card = this.#card(jid);
        if (!card || card.actionsBusy || card.actions !== null) return;
        this.#ask(jid, { actionsBusy: true });
        const gen = this.#gen;
        this.#store.backend
            .request<JsonValue>('adhoc', 'list', { acc: this.#acc, jid })
            .then(
                (v) => gen === this.#gen && this.#ask(jid, { actions: commandsOf(v, jid), actionsBusy: false }),
                () => gen === this.#gen && this.#ask(jid, { actions: [], actionsBusy: false }),
            );
    }

    /** Open (or close) the browse section, reading the gateway's items the first time. */
    browse(jid: string, open?: boolean): void {
        const card = this.#card(jid);
        if (!card) return;
        const browsing = open ?? !card.browsing;
        this.#ask(jid, { browsing });
        if (browsing && card.items === null && !card.itemsBusy) this.reloadItems(jid);
    }

    reloadItems(jid: string): void {
        const card = this.#card(jid);
        if (!card || card.itemsBusy) return;
        this.#ask(jid, { itemsBusy: true, itemsError: '', itemsCondition: '' });
        const gen = this.#gen;
        this.#store.backend
            .request<JsonValue>('disco', 'items', { acc: this.#acc, jid })
            .then(
                (v) => gen === this.#gen && this.#ask(jid, { items: itemsOf(v), itemsBusy: false }),
                (err: unknown) => gen === this.#gen && this.#ask(jid, { items: [], itemsBusy: false, itemsError: reason(err) }),
            );
    }

    /** One listed item as a chat: a contact to add (`roster add`), and the chat opened. */
    addItem(item: DiscoItem): void {
        if (!item.jid) return;
        this.#store.backend.notify('roster', 'add', item.name ? { acc: this.#acc, jid: item.jid, name: item.name } : { acc: this.#acc, jid: item.jid });
    }

    openItem(item: DiscoItem): Promise<void> {
        if (!item.jid) return Promise.resolve();
        return this.#store.openChat(item.jid, this.#acc);
    }

    #readServer(): void {
        const jid = this.#state.server.jid;
        if (!jid) return;
        const gen = this.#gen;
        this.#patch({ server: { ...this.#state.server, busy: true, error: '' } });
        this.#store.backend
            .request<Record<string, JsonValue>>('disco', 'info', { acc: this.#acc, jid })
            .then(
                (v) => {
                    if (gen !== this.#gen) return;
                    const identities = Array.isArray(v?.identities)
                        ? v.identities.map((i) => {
                              const d = (i ?? {}) as Record<string, JsonValue>;
                              return { category: String(d.category ?? ''), type: String(d.type ?? ''), name: String(d.name ?? '') };
                          })
                        : [];
                    const features = Array.isArray(v?.features) ? v.features.map(String) : [];
                    this.#patch({ server: { ...this.#state.server, identities, features, busy: false } });
                },
                (err: unknown) => gen === this.#gen && this.#patch({ server: { ...this.#state.server, busy: false, error: reason(err) } }),
            );
    }

    #card(jid: string): TransportCard | undefined {
        return this.#state.cards.find((c) => c.jid.toLowerCase() === jid.toLowerCase());
    }

    #ask(jid: string, part: Partial<Pick<TransportCard, 'actions' | 'actionsBusy' | 'items' | 'itemsBusy' | 'itemsError' | 'itemsCondition' | 'browsing'>>): void {
        const key = jid.toLowerCase();
        this.#asked.set(key, { ...blankAsked(), ...this.#asked.get(key), ...part });
        this.#rebuild();
    }

    /** The cards from the directory's gateways and what this sheet asked them. */
    #rebuild(): void {
        const rows = gateways(this.#store).list(this.#acc);
        const cards = rows.map((g) => ({ ...g, ...blankAsked(), ...this.#asked.get(g.jid.toLowerCase()) }));
        this.#patch({ cards, known: this.#state.known || rows.length > 0 });
        // A gateway with commands shows them as its actions; asked once.
        for (const c of cards) if (c.commands && c.actions === null && !c.actionsBusy) this.listActions(c.jid);
    }

    #patch(part: Partial<TransportsState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

function blankAsked(): Pick<TransportCard, 'actions' | 'actionsBusy' | 'items' | 'itemsBusy' | 'itemsError' | 'itemsCondition' | 'browsing'> {
    return { actions: null, actionsBusy: false, items: null, itemsBusy: false, itemsError: '', itemsCondition: '', browsing: false };
}

/** The people directories among the domain's services: searchable, and not a gateway (whose card has its own search). */
function directoriesOf(list: JsonValue[]): Service[] {
    return list.map(serviceOf).filter((s) => s.jid && searchable(s) && !isGateway(s));
}

export function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

function commandsOf(v: JsonValue, service: string): AdhocItem[] {
    if (!Array.isArray(v)) return [];
    return v.map((c) => {
        const m = (c ?? {}) as Record<string, JsonValue>;
        const node = String(m.node ?? '');
        return { node, name: String(m.name ?? '') || node, jid: String(m.jid ?? '') || service };
    });
}

function itemsOf(v: JsonValue): DiscoItem[] {
    if (!Array.isArray(v)) return [];
    return v
        .map((i) => {
            const m = (i ?? {}) as Record<string, JsonValue>;
            return { jid: String(m.jid ?? ''), name: String(m.name ?? ''), node: String(m.node ?? '') };
        })
        .filter((i) => i.jid);
}

/** The server's features worth a line: the protocols a person would recognise. */
export function notableFeatures(features: string[]): string[] {
    const names: Array<[RegExp, string]> = [
        [/^urn:xmpp:mam:/, t('Message archive')],
        [/^http:\/\/jabber\.org\/protocol\/commands$/, t('Commands')],
        [/^jabber:iq:register$/, t('Registration')],
        [/^urn:xmpp:push:/, t('Push notifications')],
        [/^urn:xmpp:http:upload:/, t('File upload')],
        [/^urn:xmpp:carbons:/, t('Carbons')],
        [/^urn:xmpp:blocking$/, t('Blocking')],
        [/^vcard-temp$|^urn:xmpp:vcard4$/, t('Profiles')],
        [/^urn:xmpp:sm:/, t('Stream management')],
        [/^http:\/\/jabber\.org\/protocol\/pubsub/, t('Publish-subscribe')],
    ];
    const out: string[] = [];
    for (const [re, name] of names) if (features.some((f) => re.test(f)) && !out.includes(name)) out.push(name);
    return out;
}

export { COMMANDS_NS };
