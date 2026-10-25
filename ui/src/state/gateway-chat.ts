import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import type { Store } from './store.js';
import { bareJid } from '../views/jid.js';
import { gateways } from './gateways.js';

/**
 * A 1:1 chat with someone behind a gateway (XEP-0100): a Telegram user at
 * tackygram, a Matrix user at mod_matrix_gw. Such a chat cannot be end to
 * end encrypted -- the far side is Telegram or Matrix, and the gateway is
 * the only endpoint there is -- so the app says so, naming the bridge,
 * where it would otherwise offer OMEMO (the user, 2026-10-25, deciding
 * against faking OMEMO through gateways: "yes, let's say about it. but how
 * do we tell about it? i mean, how do you differ telegram gateway from
 * matrix gateway?").
 *
 * The bridge is told by its XEP-0030 identity: tackygram is `gateway/
 * telegram` (named "Telegram"), mod_matrix_gw `gateway/matrix` (no name).
 * A chat is a gateway chat when its bare JID's domain is a gateway's JID:
 * one the account's server lists (state/gateways.ts), else -- a gateway on
 * another server -- one whose `disco info` has a `gateway` identity, asked
 * once per domain per session. Until that is known the chat is a plain
 * one. The one rule for the contact card, the chat header's padlock and
 * its menu, the Encryption information window, and OmemoChats, which reads
 * such a chat as not encrypted and never turns it on.
 *
 * The exception is a Matrix gateway that carries Matrix's own end-to-end
 * encryption to the device (urn:tacky:matrix-e2e:0, matrix-e2ee-design.md):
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

export class GatewayChats {
    #store: Store;
    /** What `disco info` said of each domain, by `acc|domain`: the gateway, or null for none. */
    #known = new Map<string, GatewayChat | null>();
    #asking = new Map<string, Promise<GatewayChat | null>>();
    /** Domains whose `disco info` failed, asked again on the account's next connect. */
    #failed = new Set<string>();
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#store = store;
        gateways(store).subscribe(() => this.#changed());
        store.onConnected((acc) => {
            for (const k of [...this.#failed]) if (k.startsWith(`${acc}|`)) this.#failed.delete(k);
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The gateway the chat goes through, as far as is known now; null for a plain chat or while unknown. */
    gatewayFor(acc: string, jid: string): GatewayChat | null {
        const domain = peerDomain(acc, jid);
        if (!domain) return null;
        const listed = gateways(this.#store).find(acc, domain);
        if (listed) return { jid: listed.jid.toLowerCase(), kind: listed.kind, name: listed.name };
        return this.#known.get(`${acc}|${domain}`) ?? null;
    }

    /** The gateway the chat goes through, its domain asked (`disco info`) once when the server does not list it. */
    gatewayOf(acc: string, jid: string): Promise<GatewayChat | null> {
        const domain = peerDomain(acc, jid);
        if (!domain) return Promise.resolve(null);
        const now = this.gatewayFor(acc, jid);
        const k = `${acc}|${domain}`;
        if (now || this.#known.has(k) || this.#failed.has(k)) return Promise.resolve(now);
        const asking = this.#asking.get(k);
        if (asking) return asking;
        const p = this.#store.backend
            .request<JsonValue>('disco', 'info', { acc, jid: domain })
            .then(
                (info) => {
                    const g = fromInfo(domain, info);
                    this.#known.set(k, g);
                    if (g) this.#changed();
                    return g;
                },
                () => {
                    this.#failed.add(k);
                    return null;
                },
            )
            .finally(() => this.#asking.delete(k));
        this.#asking.set(k, p);
        return p;
    }

    /** `gatewayFor`, with the domain asked about behind it when that is still to do. */
    want(acc: string, jid: string): GatewayChat | null {
        const g = this.gatewayFor(acc, jid);
        if (!g) {
            try {
                void this.gatewayOf(acc, jid);
            } catch {
                // No backend to ask: a plain chat, as while unknown.
            }
        }
        return g;
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

export function gatewayChats(store: Store): GatewayChats {
    return store.feature('gateway-chat', (s) => new GatewayChats(s));
}

/** The gateway a chat goes through, as far as is known now (`GatewayChats.gatewayFor`). */
export function gatewayFor(store: Store, acc: string, jid: string): GatewayChat | null {
    return gatewayChats(store).gatewayFor(acc, jid);
}

/** The gateway a chat goes through, asked of its domain when the server does not list it (`GatewayChats.gatewayOf`). */
export function gatewayOf(store: Store, acc: string, jid: string): Promise<GatewayChat | null> {
    return gatewayChats(store).gatewayOf(acc, jid);
}

/** The network the gateway stands for, by name: Telegram, Matrix, else '' (one we know nothing of). */
function knownNetwork(g: GatewayChat): string {
    switch (g.kind.toLowerCase()) {
        case 'telegram':
            return 'Telegram';
        case 'matrix':
            return 'Matrix';
        default:
            return '';
    }
}

/** What the chat goes through, in a word: the network, else the identity's name, else the domain. */
export function gatewayName(g: GatewayChat): string {
    return knownNetwork(g) || g.name.trim() || g.jid;
}

/** The contact card's tile: "Via Telegram". */
export function gatewayTitle(g: GatewayChat): string {
    return t('Via {network}', { network: gatewayName(g) });
}

/** The padlock's one line: "Via Telegram, not end-to-end encrypted". */
export function gatewayLine(g: GatewayChat): string {
    return t('Via {network}, not end-to-end encrypted', { network: gatewayName(g) });
}

/** The chat's closable card: "Messages go through the Telegram gateway and are not end-to-end encrypted". */
export function gatewayCardText(g: GatewayChat): string {
    const network = knownNetwork(g);
    return network
        ? t('Messages go through the {network} gateway and are not end-to-end encrypted', { network })
        : t('Messages go through the gateway at {gateway} and are not end-to-end encrypted', { gateway: g.jid });
}

/** Why there is no end-to-end encryption here, naming the bridge. */
export function gatewayExplanation(g: GatewayChat): string {
    const network = knownNetwork(g);
    return network
        ? t(
              'This chat goes through the {network} gateway at {gateway}. Messages are protected between your device and your server, and between the gateway and {network}, but not end to end: the gateway reads them to pass them on. End-to-end encryption is not possible here.',
              { network, gateway: g.jid },
          )
        : t(
              'This chat goes through the gateway at {gateway}. Messages are protected between your device and your server, and between the gateway and the other network, but not end to end: the gateway reads them to pass them on. End-to-end encryption is not possible here.',
              { gateway: g.jid },
          );
}

/** A Matrix chat's padlock line (`ChatEntry.matrix`): "Via Matrix, end-to-end encrypted", else the gateway's own line. */
export function matrixLine(g: GatewayChat | null, encrypted: boolean): string {
    const network = g ? gatewayName(g) : 'Matrix';
    return encrypted ? t('Via {network}, end-to-end encrypted', { network }) : t('Via {network}, not end-to-end encrypted', { network });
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
                  "Messages in this room are end-to-end encrypted with Matrix's own encryption. The keys are on your devices and the members' devices; the gateway passes on what it cannot read.",
              )
            : gateway
              ? t(
                    "This chat goes through the Matrix gateway at {gateway}. Its messages are end-to-end encrypted with Matrix's own encryption: the keys are on your devices and theirs, and the gateway passes on what it cannot read.",
                    { gateway },
                )
              : t("Its messages are end-to-end encrypted with Matrix's own encryption: the keys are on your devices and theirs, and the gateway passes on what it cannot read.");
    }
    return room
        ? t("This room's messages are not end-to-end encrypted: the servers it goes through can read them. Encrypt it to protect them with Matrix's own encryption; once on, it cannot be turned off.")
        : t(
              "This chat's messages are not end-to-end encrypted: the gateway and the Matrix servers can read them. Encrypt it to protect them with Matrix's own encryption; once on, it cannot be turned off.",
          );
}
