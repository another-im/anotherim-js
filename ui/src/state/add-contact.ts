import type { JsonValue } from '../protocol/frames.js';
import type { GatewayResolution } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { modules } from '../build-config.js';
import type { Store } from './store.js';
import {
    asksNames,
    gateways,
    localResolution,
    matrixId,
    matrixResolution,
    needsLink,
    networkName,
    resolutionOf,
    translates,
    translatesLocally,
    type Gateway,
} from './gateways.js';
import { gatewayName } from './gateway-chat.js';
import { reason } from './reason.js';
import { Stateful } from './observable.js';
import { identifyAddress, isRoom, notAContact, unanswered } from './identify.js';

/**
 * One way the text typed into Add contact can be reached: `ready` with the
 * address to add, `busy` while a gateway is asked, `error` with why not.
 */
export interface Candidate {
    /** `xmpp`, or the gateway's own kind (`matrix`, `sip`, whatever it says). */
    kind: string;
    /** The network's name, for a gateway's row; '' for a plain XMPP address. */
    network: string;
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
     * The text is an `@name` and these networks' gateways, which would look
     * it up, are not linked: linking one under Service discovery may reach it.
     */
    unlinked: string[];
    /** What each gateway asks for in its own words (XEP-0100 6.1's <prompt/>), by its JID. */
    prompts: Record<string, string>;
}

/** A phone number: digits, a leading + allowed, the usual separators; 7 to 15 digits in all. */
export function phoneShaped(text: string): boolean {
    return /^\+?[\d\s().-]+$/.test(text) && /^\d{7,15}$/.test(text.replace(/\D/g, ''));
}

/** The pause before a gateway is asked: it asks its network. */
const ASK_MS = 500;

/**
 * What the server reaches, for the line under Add contact's field: its own
 * addresses, then the networks its gateways reach -- one that translates
 * once linked, with what it asks for in its own words, then a Matrix gateway
 * and a telephone that do not translate.
 */
export function reachWords(domain: string, list: Gateway[], prompts: Record<string, string> = {}): string[] {
    const words = [t('{domain} address', { domain })];
    if (!modules.transports) return words;
    for (const g of list.filter(asksNames)) words.push([gatewayName(g), prompts[g.jid]].filter(Boolean).join(': '));
    if (list.some(translatesLocally)) words.push(t('Matrix ID'));
    const phone = list.find((g) => g.kind === 'sip' && !translates(g));
    if (phone) words.push(t('phone ({network})', { network: phone.name || networkName('sip') }));
    return words;
}

/**
 * The rows to draw. Once an address is there, only addresses are: a gateway
 * still being asked or that knows nobody says nothing, and an address two
 * ways lead to is one row, the first's. A plain address's own row stays.
 */
export function shownCandidates(all: Candidate[]): Candidate[] {
    const ready = all.filter((c) => c.state === 'ready');
    if (!ready.length) return all;
    return all.filter((c) => (c.state === 'ready' ? ready.find((o) => o.resolution?.jid === c.resolution?.jid) === c : c.kind === 'xmpp'));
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
 *   here as mod_matrix_gw writes them (`matrixResolution`);
 *   anything at all, a plain address too (a mail address looks like one):
 *   jabber:iq:gateway on every linked gateway that translates (`asksNames`),
 *   the text sent as typed, each answering for itself. While one is not
 *   linked, an `@name` nothing else reached says so (`unlinked`), for the
 *   sheet's way to Service discovery's gateways;
 *   a phone number, where the telephone gateway does not translate: tacky's
 *   `gateway resolve`.
 *
 * The gateways are re-read as the sheet opens, and a gateway whose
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
    /** The gateways asked for their prompt. */
    #prompted = new Set<string>();

    #askMs: number;

    constructor(store: Store, acc: string, askMs = ASK_MS) {
        super({ text: '', candidates: [], unreachable: false, unlinked: [], prompts: {} });
        this.#store = store;
        this.#acc = acc;
        this.#askMs = askMs;
        this.#off = gateways(store).subscribe(() => this.#gatewaysMoved());
        this.#seen = this.#fingerprint();
        this.#readPrompts();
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
        const ask = (g: Gateway, run: () => Promise<GatewayResolution>) => {
            const at = candidates.length;
            candidates.push({ kind: g.kind, network: gatewayName(g), state: 'busy', resolution: null, label: text, error: '' });
            asks.push(() => {
                run().then(
                    (r) => this.#settle(gen, at, r.ok && r.jid ? { state: 'ready', resolution: r } : { state: 'error', error: r.label || t('That address leads nowhere.') }),
                    (err: unknown) => this.#settle(gen, at, { state: 'error', error: reason(err) }),
                );
            });
        };
        if (text) {
            const matrix = matrixId(text) ? list.find(translatesLocally) : undefined;
            const local = matrixId(text) ? null : localResolution(text);
            if (local) {
                // Ready at once, then asked what it is (state/identify.ts) once
                // the typing pauses: a room's row offers Join room, an address
                // that cannot be a contact says why instead of Add.
                const at = candidates.length;
                candidates.push({ kind: 'xmpp', network: '', state: 'ready', resolution: local, label: text, error: '' });
                asks.push(() => {
                    void identifyAddress(this.#store, this.#acc, local.jid).then((id) => {
                        if (isRoom(id)) this.#settle(gen, at, { state: 'ready', resolution: { ...local, jid: id.jid || local.jid, room: true } });
                        // A server that does not answer may only be slow: Add stays, and asks.
                        else if (unanswered(id)) this.#settle(gen, at, { warning: notAContact(id) });
                        else if (notAContact(id)) this.#settle(gen, at, { state: 'error', resolution: null, error: notAContact(id) });
                        else if (id.jid && id.jid !== local.jid) this.#settle(gen, at, { resolution: { ...local, jid: id.jid, label: id.jid } });
                    });
                });
            } else if (matrix) {
                const r = matrixResolution(matrix.jid, text);
                if (r) candidates.push({ kind: 'matrix', network: gatewayName(matrix), state: 'ready', resolution: { ...r, label: text }, label: text, error: '' });
            }
            for (const g of list.filter(asksNames)) ask(g, () => this.#translate(g, text));
            const phone = list.find((g) => g.kind === 'sip' && !translates(g));
            if (phone && phoneShaped(text)) ask(phone, () => this.#gatewayResolve(text));
        }
        const unlinked = /^@./.test(text) ? list.filter((g) => translates(g) && g.registers && needsLink(g)).map(gatewayName) : [];
        this.patch({ text, candidates, unreachable: !!text && !candidates.length, unlinked });
        if (!asks.length) return;
        this.#timer = setTimeout(() => {
            this.#timer = null;
            for (const run of asks) run();
        }, this.#askMs);
    }

    /** XEP-0100 on one gateway: the address it answers for what was typed. */
    async #translate(g: Gateway, text: string): Promise<GatewayResolution> {
        const jid = await gateways(this.#store).translate(this.#acc, g, text);
        return { kind: g.kind, jid, gateway: g.jid, label: jid ? text : '', ok: !!jid, error: jid ? '' : 'lookup-failed' };
    }

    /** Each linked gateway's own words for what to type, asked once. */
    #readPrompts(): void {
        for (const g of this.gateways.filter(asksNames)) {
            if (this.#prompted.has(g.jid)) continue;
            this.#prompted.add(g.jid);
            this.#store.api.wire.gateway.prompt({ acc: this.#acc, jid: g.jid }).then(
                (p) => {
                    const words = String(p?.prompt ?? '').trim();
                    if (words) this.patch({ prompts: { ...this.state.prompts, [g.jid]: words } });
                },
                () => {
                    // It does not say: its network's name stands alone.
                },
            );
        }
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
        return this.gateways.map((g) => `${g.jid}|${g.show}|${g.status}|${asksNames(g)}`).join(';');
    }

    #gatewaysMoved(): void {
        const now = this.#fingerprint();
        if (now === this.#seen) return;
        this.#seen = now;
        this.#readPrompts();
        this.#resolve(this.state.text);
    }

    #clearTimer(): void {
        if (this.#timer) clearTimeout(this.#timer);
        this.#timer = null;
    }

}
