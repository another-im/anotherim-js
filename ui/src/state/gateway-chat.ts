import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';
import { gateways } from './gateways.js';
import { mailChats } from './chatmail.js';
import { networkName } from './network-badge.js';
import { Observable } from './observable.js';
import { onAccountRemoved } from './per-account.js';
import { refusedAs } from './reason.js';

/**
 * A 1:1 chat with someone behind a gateway (XEP-0100): a Telegram user at
 * a Telegram gateway, a Matrix user at mod_matrix_gw. Such a chat cannot be end to
 * end encrypted -- the far side is Telegram or Matrix, and the gateway is
 * the only endpoint there is -- so the app says so, naming the bridge,
 * where it would otherwise offer OMEMO, rather than fake OMEMO through
 * the gateway.
 *
 * The bridge is told by its XEP-0030 identity: a Telegram gateway is `gateway/
 * telegram` (named "Telegram"), mod_matrix_gw `gateway/matrix` (no name).
 * A chat is a gateway chat when its bare JID's domain is a gateway's JID:
 * one the account's server lists (state/gateways.ts), or one on another
 * server the person linked the account to from this app (REGISTERED). That
 * a domain calls itself a gateway (its `disco info`) makes it none: any
 * server can say so, and so can one a stranger got into the roster, whose
 * item is no other than a registration's (XEP-0100 4.1: `to` or `both`).
 * Its people are ordinary contacts in everything, their encryption first.
 * The one rule for the contact card, the chat header's padlock and
 * its menu, the Encryption information window, and OmemoChats, which reads
 * such a chat as not encrypted and never turns it on.
 *
 * The chat with the gateway itself (its bare domain JID: its own lines,
 * its commands' answers) is no end-to-end chat either, the gateway being
 * the other end: `gatewayItself` names it, by the same rule, and
 * `encryptionGateway` is either, for what is said of encryption alone. One
 * our server lists stays that once the account unlinked: its lines would be
 * drawn red as "Not encrypted" otherwise.
 *
 * The exception is a Matrix gateway that carries Matrix's own end-to-end
 * encryption to the device (https://ns.another.im/matrix-e2e/0, matrix-e2ee-design.md):
 * the chat list marks its chats (`ChatEntry.matrix`, state/matrix.ts), and
 * those say "Via Matrix, end-to-end encrypted" once their room is, or offer
 * to encrypt it -- still never OMEMO (`matrixLine`, `matrixExplanation`).
 */
export interface GatewayChat {
    /** The gateway's JID: the peer's domain. */
    jid: string;
    /** The identity's type: `telegram`, `matrix`, or whatever else it says. */
    kind: string;
    /** The identity's name, '' when it gives none. */
    name: string;
}

/**
 * The installation setting that holds the gateways the person linked an
 * account to here (XEP-0077, or a gateway's ad-hoc `register`), as a JSON
 * list of `acc domain`, for those on other servers.
 */
export const REGISTERED = 'gateways_registered';

/** The peer's domain, for a person's bare JID; '' for anything else (a server, a room's occupant, ourselves). */
function peerDomain(acc: string, jid: string): string {
    if (!jid || /[/?]/.test(jid)) return '';
    const bare = bareJid(jid);
    const at = bare.indexOf('@');
    if (at <= 0) return '';
    const domain = bare.slice(at + 1);
    const own = bareJid(acc);
    // Our own server is no gateway, nor are we.
    if (!domain || bare === own || domain === own.slice(own.indexOf('@') + 1)) return '';
    return domain;
}

/** The gateway's own JID, for a bare domain JID that is not our server; '' for anything else. */
function selfDomain(acc: string, jid: string): string {
    if (!jid || /[@/?]/.test(jid)) return '';
    const own = bareJid(acc);
    if (jid.toLowerCase() === own.slice(own.indexOf('@') + 1).toLowerCase()) return '';
    return jid;
}

/** The gateway identity among a `disco info` answer's, if any. */
function fromInfo(domain: string, info: JsonValue | null | undefined): GatewayChat | null {
    const m = (info && typeof info === 'object' && !Array.isArray(info) ? info : {}) as Record<string, JsonValue>;
    const ids = Array.isArray(m.identities) ? m.identities : [];
    for (const i of ids) {
        const d = (i && typeof i === 'object' && !Array.isArray(i) ? i : {}) as Record<string, JsonValue>;
        if (String(d.category ?? '') === 'gateway') return { jid: domain, kind: String(d.type ?? ''), name: String(d.name ?? '') };
    }
    return null;
}

function listed(raw: string): string[] {
    try {
        const v = JSON.parse(raw || '[]') as unknown;
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

/** How long a domain no server answered for is left alone: libtacky's own DOMAIN_DOWN_MS (omemo.tcl), ten minutes. */
export const DEAD_MS = 10 * 60_000;

export class GatewayChats extends Observable {
    #store: Store;
    /** What `disco info` said of each domain, by `acc|domain`: the gateway, or null for none. */
    #known = new Map<string, GatewayChat | null>();
    #asking = new Map<string, Promise<GatewayChat | null>>();
    /** Domains whose `disco info` failed, asked again on the account's next connect. */
    #failed = new Set<string>();
    /**
     * Of those, the ones no server answered for (remote-server-not-found,
     * remote-server-timeout), with when the mark lapses: nobody there to
     * ask anything else of either, a contact's OMEMO lists included, for
     * `DEAD_MS` or until the next connect, whichever comes first. Then the
     * domain is asked again (a passing server-to-server outage must not
     * keep its people unprobed all session).
     */
    #dead = new Map<string, number>();
    /** Accounts whose server's list was asked for here since their last connect: libtacky tells it by itself after one, a page opened later has to ask. */
    #listAsked = new Set<string>();
    /** `REGISTERED`, and whether it has been read. */
    #registered = new Set<string>();
    #read = false;
    #reading = false;
    /** Chats with OMEMO of their own (`holdsOmemo`), by `acc|jid`: never turned to plaintext, whatever carries them. */
    #omemo = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        gateways(store).subscribe(() => this.changed());
        store.onConnected((acc) => {
            this.#listAsked.delete(acc);
            let again = false;
            for (const k of [...this.#failed]) {
                if (!k.startsWith(`${acc}|`)) continue;
                this.#failed.delete(k);
                again ||= !!this.#lookup(acc, k.slice(acc.length + 1));
            }
            for (const k of [...this.#dead.keys()]) if (k.startsWith(`${acc}|`)) this.#dead.delete(k);
            // Who looks at a gateway whose network is not known asks it again now.
            if (again) this.changed();
            this.#reading = false;
        });
        store.settings.subscribe((key, value) => {
            if (key !== REGISTERED) return;
            this.#registered = new Set(listed(value));
            this.changed();
        });
        // Out of the roster: unlinked, here or from another client (XEP-0100 4.3).
        store.backend.on('roster', 'Changed', (a) => {
            if (a.action === 'remove') void this.linked(String(a.acc ?? ''), String(a.jid ?? ''), false);
        });
        onAccountRemoved(store.backend, (acc) => void this.#note((all) => all.filter((k) => !k.startsWith(`${acc} `))));
        this.#registered = new Set(listed(store.settings.get(REGISTERED)));
    }

    /** Asked for with the first domain our server does not list; again after a connect, should it have failed. */
    #readRegistered(): void {
        if (this.#read || this.#reading) return;
        this.#reading = true;
        this.#store.settings.read(REGISTERED).then(
            () => {
                this.#read = true;
                this.changed();
            },
            () => undefined,
        );
    }

    async #note(change: (all: string[]) => string[]): Promise<void> {
        await this.#store.settings.load([REGISTERED]);
        const was = listed(this.#store.settings.get(REGISTERED));
        const now = change(was);
        if (now.length !== was.length) this.#store.settings.set(REGISTERED, now.length ? JSON.stringify(now) : '');
    }

    /**
     * The person linked the account to the service at `jid` from this app,
     * or unlinked it. A service that is no gateway by its own `disco info`
     * is not kept: a `register` command is offered by others too.
     */
    async linked(acc: string, jid: string, on: boolean): Promise<void> {
        const domain = selfDomain(acc, jid).toLowerCase();
        if (!acc || !domain) return;
        if (on) {
            await this.#ask(acc, domain);
            if (!this.#known.get(`${acc}|${domain}`) && !gateways(this.#store).find(acc, domain)) return;
        }
        const k = `${acc} ${domain}`;
        await this.#note((all) => (on === all.includes(k) ? all : on ? [...all, k] : all.filter((x) => x !== k)));
    }

    /** The gateway the chat goes through, as far as is known now; null for a plain chat or while unknown. */
    gatewayFor(acc: string, jid: string): GatewayChat | null {
        const domain = peerDomain(acc, jid);
        return domain ? this.#lookup(acc, domain) : null;
    }

    /** The gateway this chat is with, for its own bare JID, as far as is known now; null for anything else. */
    gatewayItself(acc: string, jid: string): GatewayChat | null {
        const domain = selfDomain(acc, jid);
        return domain ? this.#lookup(acc, domain) : null;
    }

    /** Why a chat cannot be end-to-end encrypted: the gateway it goes through, or the gateway it is with. */
    encryptionGateway(acc: string, jid: string): GatewayChat | null {
        if (this.#omemo.has(`${acc}|${jid.toLowerCase()}`)) return null;
        return this.gatewayFor(acc, jid) ?? this.gatewayItself(acc, jid);
    }

    /** What libtacky knows of the chat (state/omemo-chat.ts): the peer has OMEMO devices, or the person switched it on. */
    holdsOmemo(acc: string, jid: string, holds: boolean): void {
        const k = `${acc}|${jid.toLowerCase()}`;
        if (holds === this.#omemo.has(k)) return;
        if (holds) this.#omemo.add(k);
        else this.#omemo.delete(k);
        this.changed();
    }

    /** `encryptionGateway`, with the domain (or its type) and our server's list asked about behind it when that is still to do. */
    wantEncryption(acc: string, jid: string): GatewayChat | null {
        const g = this.encryptionGateway(acc, jid);
        if (!g?.kind) {
            const domain = peerDomain(acc, jid) || selfDomain(acc, jid);
            try {
                if (domain) void this.#ask(acc, domain);
            } catch {
                // No backend to ask: a plain chat, as while unknown.
            }
        }
        return g;
    }

    /** A gateway by its domain: the server's listing, else one the account is linked to, as its `disco info` names it once it has answered. */
    #lookup(acc: string, domain: string): GatewayChat | null {
        const ours = gateways(this.#store).find(acc, domain);
        if (ours) return { jid: ours.jid.toLowerCase(), kind: ours.kind, name: ours.name };
        this.#readRegistered();
        if (!this.#registered.has(`${acc} ${domain.toLowerCase()}`)) return null;
        const known = this.#known.get(`${acc}|${domain}`);
        return known === undefined ? { jid: domain, kind: '', name: '' } : known;
    }

    /** The gateway the chat goes through, its domain asked (`disco info`) once when the server does not list it. */
    gatewayOf(acc: string, jid: string): Promise<GatewayChat | null> {
        const domain = peerDomain(acc, jid);
        if (!domain) return Promise.resolve(null);
        return this.#ask(acc, domain);
    }

    /** A down-mark that has lapsed goes, and with it the failure, so the domain is asked again. */
    #lapse(k: string): void {
        const until = this.#dead.get(k);
        if (until === undefined || until > Date.now()) return;
        this.#dead.delete(k);
        this.#failed.delete(k);
    }

    /** The domain's gateway, its `disco info` (and our server's list) asked once when the server does not list it. */
    #ask(acc: string, domain: string): Promise<GatewayChat | null> {
        if (!this.#listAsked.has(acc)) {
            this.#listAsked.add(acc);
            gateways(this.#store).ensure(acc);
        }
        const now = this.#lookup(acc, domain);
        const k = `${acc}|${domain}`;
        this.#lapse(k);
        if (now?.kind || this.#known.has(k) || this.#failed.has(k)) return Promise.resolve(now);
        const asking = this.#asking.get(k);
        if (asking) return asking;
        const p = this.#store.backend
            .request<JsonValue>('disco', 'info', { acc, jid: domain })
            .then(
                (info) => {
                    const g = fromInfo(domain, info);
                    this.#known.set(k, g);
                    if (g || now) this.changed();
                    return this.#lookup(acc, domain);
                },
                (err: unknown) => {
                    this.#failed.add(k);
                    if (refusedAs(err, { conditions: ['remote-server-not-found', 'remote-server-timeout'], text: /remote-server-(not-found|timeout)/ })) {
                        this.#dead.set(k, Date.now() + DEAD_MS);
                        // Told when it lapses, so a chat looked at meanwhile is prepared then.
                        setTimeout(() => this.changed(), DEAD_MS + 1);
                    }
                    return this.#lookup(acc, domain);
                },
            )
            .finally(() => this.#asking.delete(k));
        this.#asking.set(k, p);
        return p;
    }

    /** Whether no server answered for the peer's domain when its `disco info` was last asked, within `DEAD_MS`. */
    unreachable(acc: string, jid: string): boolean {
        const domain = peerDomain(acc, jid);
        if (!domain) return false;
        const k = `${acc}|${domain}`;
        this.#lapse(k);
        return this.#dead.has(k);
    }

    /** Whether the peer may yet turn out to be behind a gateway: our server's list, or which ones the account is linked to, is still to come. */
    pending(acc: string, jid: string): boolean {
        const domain = peerDomain(acc, jid) || selfDomain(acc, jid);
        // Offline our server's list does not come: what is written then is libtacky's to keep, seen as waiting at once.
        if (['disconnected', 'waiting', 'suspended', 'offline'].includes(this.#store.state.connState[acc] ?? '')) return false;
        // A domain that says it is no gateway is none.
        if (!domain || this.#known.get(`${acc}|${domain}`) === null || this.#lookup(acc, domain)) return false;
        return !this.#read || !gateways(this.#store).known(acc);
    }

    /**
     * What the peer's domain is, once its `disco info` has answered (or
     * failed; `unreachable`): the gateway the chat goes through or is with, or null --
     * at once for our own server's people and a domain already asked.
     */
    settled(acc: string, jid: string): Promise<GatewayChat | null> {
        const now = this.encryptionGateway(acc, jid);
        if (now) return Promise.resolve(now);
        const domain = peerDomain(acc, jid) || selfDomain(acc, jid);
        if (!domain) return Promise.resolve(null);
        try {
            return this.#ask(acc, domain).then(() => this.encryptionGateway(acc, jid));
        } catch {
            return Promise.resolve(null);
        }
    }

    /** `gatewayFor`, with the domain asked about behind it when that is still to do (or its type: a guess). */
    want(acc: string, jid: string): GatewayChat | null {
        const g = this.gatewayFor(acc, jid);
        if (!g || !g.kind) {
            try {
                void this.gatewayOf(acc, jid);
            } catch {
                // No backend to ask: a plain chat, as while unknown.
            }
        }
        return g;
    }

}

export function gatewayChats(store: Store): GatewayChats {
    return store.feature('gateway-chat', (s) => new GatewayChats(s));
}

/** The gateway a chat goes through, as far as is known now (`GatewayChats.gatewayFor`). */
export function gatewayFor(store: Store, acc: string, jid: string): GatewayChat | null {
    return gatewayChats(store).gatewayFor(acc, jid);
}

/**
 * The gateway a chat goes through or is with, for what is said of its encryption (`GatewayChats.encryptionGateway`).
 * Not for a Delta Chat chat: this device encrypts it, the mail gateway only carries it (state/chatmail.ts).
 */
export function encryptionGateway(store: Store, acc: string, jid: string): GatewayChat | null {
    if (mailChats(store).carries(acc, jid)) return null;
    return gatewayChats(store).encryptionGateway(acc, jid);
}

/** The gateway a chat goes through, asked of its domain when the server does not list it (`GatewayChats.gatewayOf`). */
export function gatewayOf(store: Store, acc: string, jid: string): Promise<GatewayChat | null> {
    return gatewayChats(store).gatewayOf(acc, jid);
}

/** What the chat goes through, in a word: the network, else the identity's name, else the domain. */
export function gatewayName(g: GatewayChat): string {
    return networkName(g) || g.name.trim() || g.jid;
}

/**
 * The padlock's words wherever its state is named: the chat header, its
 * menu, the Encryption information window, the contact card's tile, a
 * room's details: short, "Not encrypted", never "Via Telegram". The network is named in
 * the why (`gatewayCardText`, `gatewayExplanation`), not here.
 */
export function gatewayLine(): string {
    return t('Not encrypted');
}

/** The chat's closable card: "Not end-to-end encrypted: through the Telegram gateway". */
export function gatewayCardText(g: GatewayChat): string {
    const network = networkName(g);
    return network
        ? t('Not end-to-end encrypted: through the {network} gateway', { network })
        : t('Not end-to-end encrypted: through the gateway at {gateway}', { gateway: g.jid });
}

/** Why there is no end-to-end encryption here, naming the bridge. */
export function gatewayExplanation(g: GatewayChat): string {
    const network = networkName(g);
    return network
        ? t(
              'Not end-to-end encrypted: the {network} gateway at {gateway} reads your messages to pass them on.',
              { network, gateway: g.jid },
          )
        : t(
              'Not end-to-end encrypted: the gateway at {gateway} reads your messages to pass them on.',
              { gateway: g.jid },
          );
}

/**
 * A Matrix chat's padlock line (`ChatEntry.matrix`): "Via Matrix, end-to-end
 * encrypted", else the gateway's own line, "Not encrypted" (`gatewayLine`,
 * every gateway chat that is not).
 */
export function matrixLine(g: GatewayChat | null, encrypted: boolean): string {
    const network = g ? gatewayName(g) : 'Matrix';
    return encrypted ? t('Via {network}, end-to-end encrypted', { network }) : gatewayLine();
}

/** A Matrix room's line: "This room is encrypted on Matrix". */
export function matrixRoomLine(encrypted: boolean): string {
    return encrypted ? t('This room is encrypted on Matrix') : t('This room is not end-to-end encrypted on Matrix');
}

/** Why a Matrix chat is the way it is, naming the gateway; `room` for a room's words. */
export function matrixExplanation(g: GatewayChat | null, encrypted: boolean, room = false): string {
    const gateway = g?.jid ?? '';
    if (encrypted) {
        return room
            ? t(
                  "End-to-end encrypted with Matrix's own encryption; the gateway cannot read them.",
              )
            : gateway
              ? t(
                    "Through the Matrix gateway at {gateway}, end-to-end encrypted with Matrix's own encryption.",
                    { gateway },
                )
              : t("End-to-end encrypted with Matrix's own encryption; the gateway cannot read them.");
    }
    return room
        ? t('Not end-to-end encrypted: the servers can read it. Encryption, once on, cannot be turned off.')
        : t(
              'Not end-to-end encrypted: the gateway can read it. Encryption, once on, cannot be turned off.',
          );
}
