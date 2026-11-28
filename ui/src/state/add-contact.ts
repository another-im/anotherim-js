import type { JsonValue } from '../protocol/frames.js';
import type { GatewayResolution } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { modules } from '../build-config.js';
import type { Store } from './store.js';
import {
    gateways,
    localResolution,
    matrixId,
    matrixResolution,
    networkName,
    resolutionOf,
    translates,
    translatesLocally,
    type Gateway,
} from './gateways.js';
import { needsLink } from './people.js';
import { MAIL_NS, mailShaped } from './deltachat.js';
import { reason } from './reason.js';
import { Stateful } from './observable.js';
import { identifyAddress, isRoom, notAContact, unanswered } from './identify.js';

/**
 * One way the text typed into Add contact can be reached: `ready` with the
 * address to add, `busy` while a gateway is asked, `error` with why not.
 */
export interface Candidate {
    /** `xmpp`, `matrix`, `telegram`, `sip`, or a gateway's own kind. */
    kind: string;
    state: 'ready' | 'busy' | 'error';
    /** The address to add, once `ready`. */
    resolution: GatewayResolution | null;
    /** What the row says: the text as typed, or the gateway's refusal. */
    label: string;
    error: string;
    /** A ready row's doubt: its server does not answer, so Add asks first. */
    warning?: string;
}

export interface AddContactState {
    /** The text as typed, trimmed. */
    text: string;
    candidates: Candidate[];
    /** The text is nothing this server reaches (no candidate at all). */
    unreachable: boolean;
    /**
     * The text is a Telegram @username and the domain's Telegram gateway is
     * not linked: linking it under Service discovery would make it reachable.
     */
    telegramUnlinked: boolean;
}

/** A Telegram @username, as tackygram's jabber:iq:gateway takes it (without the @). */
const TELEGRAM_NAME = /^@[A-Za-z][A-Za-z0-9_]{2,31}$/;
/** A Telegram user id: digits only, a channel's with a minus. */
const TELEGRAM_ID = /^-?\d{5,20}$/;

/** A phone number: digits, a leading + allowed, the usual separators; 7 to 15 digits in all. */
export function phoneShaped(text: string): boolean {
    return /^\+?[\d\s().-]+$/.test(text) && /^\d{7,15}$/.test(text.replace(/\D/g, ''));
}

/** The pause before a gateway is asked: it asks its network. */
const ASK_MS = 500;

/**
 * The Telegram gateway Add contact may name: one the account is linked to.
 * Add contact never mentions Telegram unless the bridge is linked --
 * while it is not, an @username resolves nothing.
 */
export function linkedTelegram(list: Gateway[]): Gateway | undefined {
    return list.find((g) => g.kind === 'telegram' && !needsLink(g) && g.show !== 'offline');
}

/**
 * The domain's Delta Chat gateway (deltagram, https://ns.another.im/mail/0), as Add
 * contact asks it: one that translates (jabber:iq:gateway) a mail address
 * into its contact's JID. Its kind here is `deltachat`, whatever its disco
 * type (`smtp`).
 */
export function deltaGateway(list: Gateway[]): Gateway | undefined {
    const g = list.find((x) => (x.features ?? []).includes(MAIL_NS) && translates(x));
    return g ? { ...g, kind: 'deltachat' } : undefined;
}

/**
 * What the server reaches, for the line under Add contact's field: its own
 * addresses, then the networks its gateways reach -- Telegram only once
 * linked, Matrix, the telephone.
 */
export function reachWords(domain: string, list: Gateway[]): string[] {
    const words = [t('{domain} address', { domain })];
    if (!modules.transports) return words;
    if (linkedTelegram(list)) words.push(t('Telegram @username'));
    if (list.some((g) => g.kind === 'matrix')) words.push(t('Matrix ID'));
    const phone = list.find((g) => g.kind === 'sip');
    if (phone) words.push(t('phone ({network})', { network: phone.name || networkName('sip') }));
    if (deltaGateway(list)) words.push(t('Delta Chat address'));
    return words;
}

/**
 * Add contact's controller: one field, "Address, @username or phone
 * number", resolved as it is typed into the addresses it can be added as.
 *
 *   an XMPP address: itself, at once, then what libtacky's `roster
 *   identify` says it is once the typing pauses: a room offered to join,
 *   an unreachable or invalid address refused with its reason, one whose
 *   server does not answer kept with that said (Add asks first);
 *   a Matrix ID: the domain's Matrix gateway's address for it, translated
 *   here as mod_matrix_gw writes them (`matrixResolution`), or asked of a
 *   Matrix gateway that translates (jabber:iq:gateway);
 *   a Telegram @username, or an id: jabber:iq:gateway on the Telegram
 *   gateway, only while the account is linked to it (`linkedTelegram`);
 *   while it is not, an @username says so (`telegramUnlinked`), for the
 *   sheet's way to Service discovery's gateways;
 *   a phone number: the telephone gateway's address for it, its own
 *   translation (jabber:iq:gateway) where it has one, else tacky's
 *   `gateway resolve`;
 *   a mail address of another domain: also the Delta Chat gateway's
 *   contact for it (jabber:iq:gateway on `deltaGateway`).
 *
 * A bare number can be both a phone number and a Telegram id: both are
 * offered. The gateways are re-read as the sheet opens, and a gateway whose
 * presence moves has the text asked of it again.
 */
export class ContactAdder extends Stateful<AddContactState> {
    #store: Store;
    #acc: string;
    #timer: ReturnType<typeof setTimeout> | null = null;
    #gen = 0;
    #off: () => void;
    /** The gateways' presence last seen, to tell a move from a redraw. */
    #seen = '';

    #askMs: number;

    constructor(store: Store, acc: string, askMs = ASK_MS) {
        super({ text: '', candidates: [], unreachable: false, telegramUnlinked: false });
        this.#store = store;
        this.#acc = acc;
        this.#askMs = askMs;
        this.#off = gateways(store).subscribe(() => this.#gatewaysMoved());
        this.#seen = this.#fingerprint();
    }

    /** The gateways the domain lists, as far as Add contact may use them. */
    get gateways(): Gateway[] {
        return modules.transports ? gateways(this.#store).list(this.#acc) : [];
    }

    dispose(): void {
        this.#clearTimer();
        this.#gen++;
        this.dropListeners();
        this.#off();
    }

    /** The domain's services, walked again (`refresh: 1`), for a gateway that came up since login. */
    refreshServices(): void {
        if (!this.#acc) return;
        this.#store.backend
            .request<JsonValue>('search', 'services', { acc: this.#acc, refresh: 1 })
            .then((v) => gateways(this.#store).apply(this.#acc, Array.isArray(v) ? v : []))
            .catch(() => {
                // Nothing listed: the home addresses still stand.
            });
    }

    /** The field changed. */
    set(text: string): void {
        const trimmed = text.trim();
        if (trimmed === this.state.text) return;
        this.#resolve(trimmed);
    }

    #resolve(text: string): void {
        this.#clearTimer();
        const gen = ++this.#gen;
        const list = this.gateways;
        const candidates: Candidate[] = [];
        const asks: Array<() => void> = [];
        const ask = (kind: string, run: () => Promise<GatewayResolution>) => {
            const at = candidates.length;
            candidates.push({ kind, state: 'busy', resolution: null, label: text, error: '' });
            asks.push(() => {
                run().then(
                    (r) => this.#settle(gen, at, r.ok && r.jid ? { state: 'ready', resolution: r } : { state: 'error', error: r.label || t('That address leads nowhere.') }),
                    (err: unknown) => this.#settle(gen, at, { state: 'error', error: reason(err) }),
                );
            });
        };
        if (text) {
            const matrix = matrixId(text) ? list.find((g) => g.kind === 'matrix') : undefined;
            const local = matrixId(text) ? null : localResolution(text);
            if (local) {
                // Ready at once, then asked what it is (state/identify.ts) once
                // the typing pauses: a room's row offers Join room, an address
                // that cannot be a contact says why instead of Add.
                const at = candidates.length;
                candidates.push({ kind: 'xmpp', state: 'ready', resolution: local, label: text, error: '' });
                asks.push(() => {
                    void identifyAddress(this.#store, this.#acc, local.jid).then((id) => {
                        if (isRoom(id)) this.#settle(gen, at, { state: 'ready', resolution: { ...local, jid: id.jid || local.jid, room: true } });
                        // A server that does not answer may only be slow: Add stays, and asks.
                        else if (unanswered(id)) this.#settle(gen, at, { warning: notAContact(id) });
                        else if (notAContact(id)) this.#settle(gen, at, { state: 'error', resolution: null, error: notAContact(id) });
                        else if (id.jid && id.jid !== local.jid) this.#settle(gen, at, { resolution: { ...local, jid: id.jid, label: id.jid } });
                    });
                });
            } else if (matrix && translatesLocally(matrix)) {
                const r = matrixResolution(matrix.jid, text);
                if (r) candidates.push({ kind: 'matrix', state: 'ready', resolution: { ...r, label: text }, label: text, error: '' });
            } else if (matrix && translates(matrix)) {
                ask('matrix', () => this.#translate(matrix, text, text));
            }
            const telegram = linkedTelegram(list);
            if (telegram && (TELEGRAM_NAME.test(text) || TELEGRAM_ID.test(text))) {
                ask('telegram', () => this.#translate(telegram, text.replace(/^@/, ''), text));
            }
            // A mail address of another domain: its Delta Chat contact, beside the XMPP address it also is.
            const delta = deltaGateway(list);
            const own = this.#acc.slice(this.#acc.indexOf('@') + 1).toLowerCase();
            if (delta && mailShaped(text) && text.slice(text.lastIndexOf('@') + 1).toLowerCase() !== own) {
                ask('deltachat', () => this.#translate(delta, text, text));
            }
            const phone = list.find((g) => g.kind === 'sip');
            if (phone && phoneShaped(text)) {
                ask('sip', () => (translates(phone) ? this.#translate(phone, text, text) : this.#gatewayResolve(text)));
            }
        }
        const telegramUnlinked = TELEGRAM_NAME.test(text) && list.some((g) => g.kind === 'telegram') && !linkedTelegram(list);
        this.patch({ text, candidates, unreachable: !!text && !candidates.length, telegramUnlinked });
        if (!asks.length) return;
        this.#timer = setTimeout(() => {
            this.#timer = null;
            for (const run of asks) run();
        }, this.#askMs);
    }

    /** XEP-0100 on one gateway: the address it answers for what was typed. */
    async #translate(g: Gateway, address: string, typed: string): Promise<GatewayResolution> {
        const v = await this.#store.backend.request<JsonValue>('gateway', 'translate', { acc: this.#acc, jid: g.jid, address });
        const jid = String(v ?? '');
        return { kind: g.kind, jid, gateway: g.jid, label: typed, ok: !!jid, error: jid ? '' : 'lookup-failed' };
    }

    /** tacky's own reading of a phone number: the telephone gateway's address for it. */
    async #gatewayResolve(text: string): Promise<GatewayResolution> {
        const r = resolutionOf(await this.#store.backend.request<Record<string, JsonValue>>('gateway', 'resolve', { acc: this.#acc, address: text }));
        return r.ok ? { ...r, label: text } : r;
    }

    #settle(gen: number, at: number, part: Partial<Candidate>): void {
        if (gen !== this.#gen) return;
        const candidates = this.state.candidates.map((c, i) => (i === at ? { ...c, ...part } : c));
        this.patch({ candidates });
    }

    /** What the gateways' presence says, in one string. */
    #fingerprint(): string {
        return this.gateways.map((g) => `${g.jid}|${g.show}|${g.status}`).join(';');
    }

    #gatewaysMoved(): void {
        const now = this.#fingerprint();
        if (now === this.#seen) return;
        this.#seen = now;
        this.#resolve(this.state.text);
    }

    #clearTimer(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
    }

}
