import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';
import { gateways } from './gateways.js';
import { mailChats } from './chatmail.js';
import { networkName } from './network-badge.js';
import { Observable } from './observable.js';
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
 * one the account's server lists (state/gateways.ts), else -- a gateway on
 * another server -- one whose `disco info` has a `gateway` identity, asked
 * once per domain per session. Until that is known the chat is a plain
 * one. The one rule for the contact card, the chat header's padlock and
 * its menu, the Encryption information window, and OmemoChats, which reads
 * such a chat as not encrypted and never turns it on.
 *
 * The chat with the gateway itself (its bare domain JID: its own lines,
 * its commands' answers) is no end-to-end chat either, the gateway being
 * the other end: `gatewayItself` names it, by the same listing or `disco
 * info` identity, and `encryptionGateway` is either, for what is said of
 * encryption alone. Not by the registration: once the account unlinked,
 * there is none, while libtacky, with no OMEMO list from the gateway on
 * record, would take the chat as encrypted by default and draw the
 * gateway's lines in it red as "Not encrypted".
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
    /** Only the domain's own word says it is one: our server does not list it and the account is not registered there. */
    claimed?: boolean;
}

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
    /**
     * Of `#known`, the ones `#remembered` guessed (no type: no network to
     * draw): asked again once the account connects, so the guess gives way
     * to the identity (network-badge.ts draws no mark until then).
     */
    #guessed = new Set<string>();
    /**
     * Chats with OMEMO of their own (`holdsOmemo`), by `acc|jid`: a
     * gateway's identity is the peer's server's own claim, and one that
     * claims it must not turn an encrypted chat to plaintext.
     */
    #omemo = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        gateways(store).subscribe(() => this.changed());
        store.onConnected((acc) => {
            for (const k of [...this.#failed]) if (k.startsWith(`${acc}|`)) this.#failed.delete(k);
            for (const k of [...this.#dead.keys()]) if (k.startsWith(`${acc}|`)) this.#dead.delete(k);
            // Who looks at a guessed one asks it again now.
            if ([...this.#guessed].some((k) => k.startsWith(`${acc}|`))) this.changed();
        });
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

    /** `encryptionGateway`, with the domain asked about behind it when that is still to do. */
    wantEncryption(acc: string, jid: string): GatewayChat | null {
        const g = this.encryptionGateway(acc, jid);
        if (!g) {
            const domain = peerDomain(acc, jid) || selfDomain(acc, jid);
            try {
                if (domain) void this.#ask(acc, domain);
            } catch {
                // No backend to ask: a plain chat, as while unknown.
            }
        }
        return g;
    }

    /** A gateway by its domain: the server's listing, else what its `disco info` said. */
    #lookup(acc: string, domain: string): GatewayChat | null {
        const listed = gateways(this.#store).find(acc, domain);
        if (listed) return { jid: listed.jid.toLowerCase(), kind: listed.kind, name: listed.name };
        const known = this.#known.get(`${acc}|${domain}`);
        return known ? { ...known, ...(this.#remembered(acc, domain) ? {} : { claimed: true }) } : null;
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

    /**
     * A gateway known without its `disco info`, for when that failed: the
     * account's roster holding the domain's own JID, which an XEP-0100
     * registration puts there (a
     * gateway restarting, or an IQ timing out, must not make its users
     * plain chats whose keys are fetched and fail again). What an earlier answer
     * said stays in `#known` across connects already. Nothing is written
     * to the browser's storage: which networks an account bridges to is
     * the account's business, not a plain file's.
     */
    #remembered(acc: string, domain: string): GatewayChat | null {
        const st = this.#store.state;
        if (st.activeAccount !== acc) return null;
        const item = st.roster.find((r) => r.jid.toLowerCase() === domain.toLowerCase());
        return item ? { jid: domain, kind: '', name: item.name ?? '' } : null;
    }

    /** The domain's gateway, its `disco info` asked once when the server does not list it. */
    #ask(acc: string, domain: string): Promise<GatewayChat | null> {
        const now = this.#lookup(acc, domain);
        const k = `${acc}|${domain}`;
        this.#lapse(k);
        const guessed = this.#guessed.has(k);
        if (now?.kind || (this.#known.has(k) && !guessed) || this.#failed.has(k)) return Promise.resolve(now);
        const asking = this.#asking.get(k);
        if (asking) return asking;
        const p = this.#store.backend
            .request<JsonValue>('disco', 'info', { acc, jid: domain })
            .then(
                (info) => {
                    const g = fromInfo(domain, info);
                    this.#known.set(k, g);
                    if (this.#guessed.delete(k) || g) this.changed();
                    return g;
                },
                (err: unknown) => {
                    this.#failed.add(k);
                    if (refusedAs(err, { conditions: ['remote-server-not-found', 'remote-server-timeout'], text: /remote-server-(not-found|timeout)/ })) {
                        this.#dead.set(k, Date.now() + DEAD_MS);
                        // Told when it lapses, so a chat looked at meanwhile is prepared then.
                        setTimeout(() => this.changed(), DEAD_MS + 1);
                    }
                    const g = this.#remembered(acc, domain);
                    if (g && !guessed) {
                        this.#known.set(k, g);
                        this.#guessed.add(k);
                        this.changed();
                    }
                    return g;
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

    /** Whether the peer's domain is being asked what it is, its answer still out. */
    asking(acc: string, jid: string): boolean {
        const domain = peerDomain(acc, jid) || selfDomain(acc, jid);
        return !!domain && this.#asking.has(`${acc}|${domain}`);
    }

    /**
     * What the peer's domain is, once its `disco info` has answered (or
     * failed): the gateway the chat goes through or is with, or null --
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
