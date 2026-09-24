import type { Args, JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';
import type { Validated } from './wallet.js';

/*
 * The ProtoXEP *Payment Required* (`urn:xmpp:payment:0`) and the PubSub
 * methods around it: WALLET.md §3.3, Tacky's per-account `payment` module.
 * The porting pair of the Qt client's `backend/Payments.{h,cpp}`
 * (`PaymentRequests` + `PaymentRequest`).
 */

/** One `<option/>` of an invoice, with the `wallet validate` fields Tacky adds to it. */
export interface PaymentOption extends Validated {
    uri: string;
    label: string;
    /** The proof type the service wants back: `preimage`, `txid`, `reference`, `token`. */
    proof: string;
    /** The QR text the service gave, else '' (the URI is drawn then). */
    qr: string;
}

export type PaymentKind = 'message' | 'presence' | 'iq' | 'offer' | 'iq-request';

/** A pending invoice: one `<Required>` event, or one row of `payment list`. */
export interface PaymentRequired {
    acc: string;
    session: string;
    kind: PaymentKind;
    /** The service that refused, or the contact who is asking. */
    jid: string;
    /** The chat the refused stanza belonged to, for the chip on its row. */
    chat: string;
    /** The refused stanza's id. */
    id: string;
    text: string;
    purpose: string;
    description: string;
    /** The XEP's `expires`, an XEP-0082 timestamp; '' when none. */
    expires: string;
    /** `payment-required`, `payment-pending`, `payment-expired`, ... */
    reason: string;
    /** Seconds the service asked us to wait, from `retry-after`. */
    retryAfter: number;
    options: PaymentOption[];
    /** When this side learnt of it (ms), for ordering and the countdown. */
    received: number;
    /** Set once `pay` went through: what `retry` will carry again. */
    paid?: { proof_type: string; proof: string };
}

export type PaymentNoticeType = 'incoming' | 'receipt' | 'paid' | 'methods';

/** A `<Paid>`, `<Receipt>`, `<Incoming>` or `<Methods>` event, for the notice line and the toast. */
export interface PaymentNotice {
    type: PaymentNoticeType;
    acc: string;
    session: string;
    jid: string;
    /** `settled`, `pending`, `failed`, `unknown` (`<Incoming>`), or `settled` as `<Receipt>` says it. */
    state: string;
    direction: 'in' | 'out' | '';
    reference: string;
    proofType: string;
    proof: string;
    amount: number;
    currency: string;
    at: number;
}

export interface PublishedMethods {
    options: PaymentOption[];
    updated: string;
}

export interface Receipt {
    session: string;
    jid: string;
    reference: string;
    settled: string;
    direction: 'in' | 'out';
    amount?: number;
    currency?: string;
    memo?: string;
}

/** `payment send`'s reply: the session paid and the proof sent. */
export interface SendMoneyResult {
    session: string;
    proof_type: string;
    proof: string;
    option: PaymentOption;
}

const FEED_MAX = 50;

/**
 * Pending invoices per account, the payments made against them and the
 * events around money between contacts, in one place the payment sheet, the
 * chat notice line and the "Send money…" sheet read.
 *
 * Rows come from `payment <Required>` as they happen and from `payment list`
 * on every `connected` (the re-read rule; expired ones are swept there). A
 * second `<Required>` for a session already listed replaces it -- that is
 * how a `payment-pending` refusal re-opens the sheet with its wait. `<Paid>`
 * marks the row paid and keeps the proof for a retry; `<Receipt>` closes the
 * matter and drops the row.
 *
 * Nothing here pays by itself: `pay` and `send` are called by a sheet after
 * its Review, and carry `confirmed: 1` because of that (§0 rule 1).
 */
export class PaymentsController extends Observable {
    #store: Store;
    #rows = new Map<string, PaymentRequired>();
    #feed: PaymentNotice[] = [];
    #methods = new Map<string, PublishedMethods>();
    #required = new Set<(row: PaymentRequired) => void>();
    #notices = new Set<(n: PaymentNotice) => void>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('payment', null, (args, _module, name) => this.#onEvent(name.replace(/^<|>$/g, ''), args));
        store.onConnected((acc) => void this.list(acc).catch(() => undefined));
    }

    /** Every pending invoice, newest first. */
    get rows(): PaymentRequired[] {
        return [...this.#rows.values()].sort((a, b) => b.received - a.received);
    }

    rowsFor(acc: string, chat?: string): PaymentRequired[] {
        return this.rows.filter((r) => r.acc === acc && (chat === undefined || r.chat === chat || r.jid === chat));
    }

    find(session: string): PaymentRequired | undefined {
        return this.#rows.get(session);
    }

    /**
     * The invoice a failed message row belongs to: the one whose `id` is the
     * row's, else the newest one for its chat. What the "Payment required"
     * chip opens.
     */
    forMessage(acc: string, chat: string, ids: string[]): PaymentRequired | undefined {
        const wanted = ids.filter(Boolean);
        const inChat = this.rowsFor(acc, chat);
        return inChat.find((r) => r.id && wanted.includes(r.id)) ?? inChat[0];
    }

    /** `<Paid>`, `<Receipt>`, `<Incoming>`, newest first; capped. */
    get feed(): PaymentNotice[] {
        return this.#feed;
    }

    /** The notices a chat's page draws: money that arrived from, or a receipt about, this JID. */
    noticesFor(acc: string, jid: string): PaymentNotice[] {
        return this.#feed.filter((n) => n.acc === acc && n.jid === jid && n.type !== 'methods');
    }

    dismissNotice(n: PaymentNotice): void {
        const next = this.#feed.filter((x) => x !== n);
        if (next.length === this.#feed.length) return;
        this.#feed = next;
        this.changed();
    }

    /** A contact's published methods, as last read or announced. */
    methodsOf(jid: string): PublishedMethods | undefined {
        return this.#methods.get(jid);
    }

    /** A freshly arrived `<Required>` (not a replay from `list`), for whoever opens the sheet. */
    onRequired(fn: (row: PaymentRequired) => void): () => void {
        this.#required.add(fn);
        return () => this.#required.delete(fn);
    }

    /** Every notice as it lands, for a toast. */
    onNotice(fn: (n: PaymentNotice) => void): () => void {
        this.#notices.add(fn);
        return () => this.#notices.delete(fn);
    }

    // -- the frames (§3.3) -----------------------------------------------

    /** The pending invoices of `acc`; replaces what is held for that account. */
    async list(acc: string): Promise<PaymentRequired[]> {
        const r = await this.#call<Array<Record<string, JsonValue>>>('list', { acc });
        const rows = (Array.isArray(r) ? r : []).map((x) => this.#row(acc, x));
        for (const [session, row] of [...this.#rows]) if (row.acc === acc) this.#rows.delete(session);
        for (const row of rows) this.#rows.set(row.session, row);
        this.changed();
        return rows;
    }

    /** Pay `uri` (one option of the invoice) through the wallet, then retry the stanza. Always `confirmed: 1`. */
    async pay(acc: string, session: string, uri: string, opts: { comment?: string; amount_msat?: number } = {}): Promise<{ proof_type: string; proof: string }> {
        const args: Args = { acc, session, uri, confirmed: 1 };
        if (opts.comment) args.comment = opts.comment;
        if (opts.amount_msat !== undefined) args.amount_msat = opts.amount_msat;
        const r = await this.#call<{ proof_type: string; proof: string }>('pay', args);
        const row = this.#rows.get(session);
        if (row) {
            row.paid = { proof_type: String(r?.proof_type ?? ''), proof: String(r?.proof ?? '') };
            this.changed();
        }
        return r;
    }

    /** Re-send the refused stanza with a proof: what "I have paid…" types in, or what `pay` got. */
    async retry(acc: string, session: string, proof_type: string, proof: string): Promise<void> {
        await this.#call('retry', { acc, session, proof_type, proof });
        const row = this.#rows.get(session);
        if (row) {
            row.paid = { proof_type, proof };
            this.changed();
        }
    }

    async dismiss(acc: string, session: string): Promise<void> {
        await this.#call('dismiss', { acc, session });
        if (this.#rows.delete(session)) this.changed();
    }

    /** `<get-invoice/>` ahead of time; the invoice joins `rows` with `kind iq-request`. */
    async requestInvoice(
        acc: string,
        to: string,
        service: string,
        opts: { target?: string; amount?: number; currency?: 'LTC' | 'BTC'; memo?: string } = {},
    ): Promise<PaymentRequired> {
        const args: Args = { acc, to, service };
        if (opts.target) args.target = opts.target;
        if (opts.amount !== undefined) args.amount = opts.amount;
        if (opts.currency) args.currency = opts.currency;
        if (opts.memo) args.memo = opts.memo;
        const r = await this.#call<Record<string, JsonValue>>('requestInvoice', args);
        const row = this.#row(acc, { kind: 'iq-request', jid: to, ...r });
        this.#rows.set(row.session, row);
        this.changed();
        return row;
    }

    /** A contact's PEP item; `{options: []}` when they publish none. */
    async methods(acc: string, jid: string): Promise<PublishedMethods> {
        const r = await this.#call<{ options?: unknown[]; updated?: string }>('methods', { acc, jid });
        const m: PublishedMethods = {
            options: (Array.isArray(r?.options) ? r.options : []).map((o) => this.#option(o as Record<string, JsonValue>)),
            updated: String(r?.updated ?? ''),
        };
        this.#methods.set(jid, m);
        this.changed();
        return m;
    }

    /** (Re)publish or retract our own item; no args republishes if enabled. */
    publish(acc: string, opts: { enable?: boolean; access?: 'presence' | 'open' } = {}): Promise<void> {
        const args: Args = { acc };
        if (opts.enable !== undefined) args.enable = opts.enable ? 1 : 0;
        if (opts.access) args.access = opts.access;
        return this.#call('publish', args).then(() => undefined);
    }

    async receipts(acc: string, limit?: number): Promise<Receipt[]> {
        const args: Args = { acc };
        if (limit !== undefined) args.limit = limit;
        const r = await this.#call<Receipt[]>('receipts', args);
        return Array.isArray(r) ? r : [];
    }

    /** The whole "send money to a contact" flow in one call. Always `confirmed: 1`: the Review screen was shown. */
    async send(acc: string, to: string, amount: number, currency: 'LTC' | 'BTC', memo = ''): Promise<SendMoneyResult> {
        const args: Args = { acc, to, amount, currency, confirmed: 1 };
        if (memo) args.memo = memo;
        const r = await this.#call<Record<string, JsonValue>>('send', args);
        return {
            session: String(r?.session ?? ''),
            proof_type: String(r?.proof_type ?? ''),
            proof: String(r?.proof ?? ''),
            option: this.#option((r?.option as Record<string, JsonValue>) ?? {}),
        };
    }

    // -- internals -------------------------------------------------------

    #call<T = JsonValue>(method: string, args: Args): Promise<T> {
        return this.#store.backend.request<T>('payment', method, args);
    }

    #onEvent(name: string, args: Record<string, JsonValue>): void {
        switch (name) {
            case 'Required': {
                const acc = String(args.acc ?? this.#store.state.activeAccount);
                const row = this.#row(acc, args);
                if (!row.session) return;
                const before = this.#rows.get(row.session);
                if (before?.paid) row.paid = before.paid;
                this.#rows.set(row.session, row);
                this.changed();
                for (const fn of [...this.#required]) fn(row);
                return;
            }
            case 'Paid': {
                const session = String(args.session ?? '');
                const row = this.#rows.get(session);
                const proofType = String(args.proof_type ?? '');
                const proof = String(args.proof ?? '');
                if (row) row.paid = { proof_type: proofType, proof };
                this.#notice({
                    type: 'paid',
                    acc: row?.acc ?? String(args.acc ?? ''),
                    session,
                    jid: row?.jid ?? '',
                    state: 'paid',
                    direction: 'out',
                    reference: '',
                    proofType,
                    proof,
                    amount: 0,
                    currency: '',
                });
                return;
            }
            case 'Receipt': {
                const session = String(args.session ?? '');
                const row = this.#rows.get(session);
                this.#rows.delete(session);
                this.#notice({
                    type: 'receipt',
                    acc: row?.acc ?? String(args.acc ?? this.#store.state.activeAccount),
                    session,
                    jid: String(args.jid ?? row?.jid ?? ''),
                    state: String(args.settled ?? 'settled'),
                    direction: (String(args.direction ?? 'out') as 'in' | 'out'),
                    reference: String(args.reference ?? ''),
                    proofType: '',
                    proof: '',
                    amount: Number(args.amount ?? 0),
                    currency: String(args.currency ?? ''),
                });
                return;
            }
            case 'Incoming':
                this.#notice({
                    type: 'incoming',
                    acc: String(args.acc ?? this.#store.state.activeAccount),
                    session: String(args.session ?? ''),
                    jid: String(args.jid ?? ''),
                    state: String(args.state ?? 'unknown'),
                    direction: 'in',
                    reference: '',
                    proofType: String(args.proof_type ?? ''),
                    proof: String(args.proof ?? ''),
                    amount: Number(args.amount ?? 0),
                    currency: String(args.currency ?? ''),
                });
                return;
            case 'Methods': {
                const jid = String(args.jid ?? '');
                if (!jid) return;
                const options = Array.isArray(args.options) ? args.options : [];
                this.#methods.set(jid, {
                    options: options.map((o) => this.#option(o as Record<string, JsonValue>)),
                    updated: String(args.updated ?? ''),
                });
                this.changed();
                return;
            }
            default:
                return;
        }
    }

    /**
     * A notice replaces an earlier one about the same session and type -- an
     * `<Incoming>` moves from `pending` to `settled` as one line, not two.
     */
    #notice(part: Omit<PaymentNotice, 'at'>): void {
        const n: PaymentNotice = { ...part, at: Date.now() };
        this.#feed = [n, ...this.#feed.filter((x) => !(x.session === n.session && x.type === n.type && n.session))].slice(0, FEED_MAX);
        this.changed();
        for (const fn of [...this.#notices]) fn(n);
    }

    #row(acc: string, x: Record<string, JsonValue>): PaymentRequired {
        const options = Array.isArray(x.options) ? x.options : [];
        const received = Number(x.received ?? 0);
        return {
            acc,
            session: String(x.session ?? ''),
            kind: (String(x.kind ?? 'message') as PaymentKind),
            jid: String(x.jid ?? ''),
            chat: String(x.chat ?? x.jid ?? ''),
            id: String(x.id ?? ''),
            text: String(x.text ?? ''),
            purpose: String(x.purpose ?? ''),
            description: String(x.description ?? ''),
            expires: String(x.expires ?? ''),
            reason: String(x.reason ?? ''),
            retryAfter: Number(x.retry_after ?? x.retryAfter ?? 0) || 0,
            options: options.map((o) => this.#option(o as Record<string, JsonValue>)),
            // `list` rows carry `received` (seconds); an event is now.
            received: received ? (received < 1e12 ? received * 1000 : received) : Date.now(),
        };
    }

    #option(o: Record<string, JsonValue>): PaymentOption {
        const { uri, label, proof, qr, ...rest } = o;
        const text = String(uri ?? '');
        const kind = String(rest.kind ?? kindOfUri(text)) as PaymentOption['kind'];
        const out: PaymentOption = {
            ...(rest as unknown as Validated),
            uri: text,
            label: String(label ?? ''),
            proof: String(proof ?? ''),
            qr: String(qr ?? ''),
            kind,
        };
        // An option Tacky did not run through `validate` (a PEP item, say)
        // still has an address in its URI; a sheet shows that, never the label.
        if (!out.address && (kind === 'onchain' || kind === 'mweb' || kind === 'lightning_address')) out.address = bareUri(text);
        if (!out.bolt11 && kind === 'bolt11') out.bolt11 = bareUri(text);
        return out;
    }
}

/** The URI without its scheme and query: `litecoin:ltc1q…?amount=1` -> `ltc1q…`. */
export function bareUri(uri: string): string {
    const noScheme = uri.replace(/^[a-z][a-z0-9+.-]*:/i, '');
    return noScheme.split('?')[0] ?? noScheme;
}

/** A guess at an option's kind from its scheme, for an option Tacky did not classify. */
export function kindOfUri(uri: string): PaymentOption['kind'] {
    const u = uri.trim().toLowerCase();
    if (u.startsWith('litecoin:ltcmweb1')) return 'mweb';
    if (u.startsWith('litecoin:')) return 'onchain';
    if (u.startsWith('lightning:lnbc') || u.startsWith('lnbc')) return 'bolt11';
    if (u.startsWith('lightning:lnurl') || u.startsWith('lnurl')) return 'lnurl';
    if (u.startsWith('lightning:') && u.includes('@')) return 'lightning_address';
    return 'unknown';
}

/** Whether the wallet can pay this option itself (else it is the reader's, through "Open" and "I have paid…"). */
export function payable(o: { kind: string }): boolean {
    return o.kind === 'onchain' || o.kind === 'mweb' || o.kind === 'bolt11' || o.kind === 'lightning_address' || o.kind === 'lnurl';
}

/** Seconds until an XEP-0082 timestamp, 0 at or past it, -1 when there is none or it does not parse. */
export function secondsUntil(expires: string, now = Date.now()): number {
    if (!expires) return -1;
    const t = Date.parse(expires);
    if (Number.isNaN(t)) return -1;
    return Math.max(0, Math.ceil((t - now) / 1000));
}

/** `1:05`, `12:00:07` -- a countdown. */
export function countdown(seconds: number): string {
    const s = Math.max(0, seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function payments(store: Store): PaymentsController {
    return store.feature('payments', (s) => new PaymentsController(s));
}
