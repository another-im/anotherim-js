import type { Args, JsonValue } from '../protocol/frames.js';
import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';

/*
 * The Litecoin wallet: WALLET.md §3.2, the `wallet` taco component over the
 * `awd` engine. One per install (no `acc` on any frame): the keys are the
 * device's, not an account's. This is the JS half of the porting pair with
 * the Qt client's `backend/Wallet.{h,cpp}`.
 */

/** `status.state`: `none` (no seed), `locked`, `ready`; `offline` while the child is gone; '' before the first answer. */
export type WalletState = '' | 'none' | 'locked' | 'ready' | 'offline';

export interface WalletBalance {
    confirmed: number;
    unconfirmed: number;
}

export interface WalletBalances {
    /** Litoshi. */
    onchain: WalletBalance;
    /** Litoshi, from the MWEB leg; zero while it is off. */
    mweb: WalletBalance;
    /** Millisatoshi; present only with a Lightning backend. */
    lightning?: { msat: number; available: number };
}

/** A `tx` item (WALLET.md §2.2); `amount` and `fee` are litoshi, or msat when `kind` is `lightning`. */
export interface WalletTx {
    txid: string;
    kind: 'onchain' | 'mweb' | 'lightning';
    direction: 'in' | 'out';
    amount: number;
    fee: number;
    height: number;
    /** Seconds. */
    timestamp: number;
    confirmations: number;
    addresses: string[];
    memo: string;
    payment_hash?: string;
    preimage?: string;
    bolt11?: string;
}

/** What `validate` makes of a pasted text (WALLET.md §2.4). */
export interface Validated {
    kind: 'onchain' | 'mweb' | 'bolt11' | 'lightning_address' | 'lnurl' | 'unknown';
    address?: string;
    amount?: number;
    label?: string;
    message?: string;
    uri?: string;
    bolt11?: string;
    payment_hash?: string;
    amount_msat?: number;
    description?: string;
    payee?: string;
    expires?: number;
    expired?: boolean;
    domain?: string;
    identifier?: string;
    url?: string;
}

export interface WalletStatus {
    state: WalletState;
    available?: boolean | number;
    network?: string;
    has_seed?: boolean;
    height?: number;
    synced?: boolean;
    server?: string;
    ln_backend?: string;
    mweb?: boolean;
}

export interface ReceiveResult {
    address: string;
    kind: string;
    index: number;
    uri: string;
}

export interface EstimateResult {
    fee: number;
    fee_rate: number;
    vsize: number;
    amount: number;
    change: number;
}

export interface Fees {
    fast: number;
    normal: number;
    slow: number;
    relay?: number;
}

export interface SendResult {
    txid: string;
    fee: number;
    amount: number;
    raw?: string;
}

export interface LnStatus {
    backend: string;
    connected: boolean;
    balance_msat: number;
    alias?: string;
    node_id?: string;
    error?: string;
}

export interface LnInvoice {
    bolt11: string;
    payment_hash: string;
    expires: number;
}

export interface LnResolved {
    callback: string;
    min_msat: number;
    max_msat: number;
    metadata: string;
    description: string;
    image?: string;
    comment_allowed: number;
    domain: string;
    identifier?: string;
}

export interface LnPayResult {
    payment_hash: string;
    preimage: string;
    amount_msat: number;
    fee_msat: number;
    bolt11: string;
}

export interface MwebStatus {
    enabled: boolean;
    synced: boolean;
    height: number;
    peers: number;
    utxos: number;
}

export interface VerifyResult {
    state: 'settled' | 'pending' | 'failed' | 'unknown';
    reference: string;
    amount: number;
    settled_at: number;
}

export type WalletEventHandler = (name: string, args: Record<string, JsonValue>) => void;

const ZERO: WalletBalances = { onchain: { confirmed: 0, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } };

/**
 * The wallet's state as the sheets read it, and one method per frame of
 * WALLET.md §3.2 -- the engine's names, camelCased where the engine dots
 * them (`ln.pay` is `lnPay`), each answering the engine's reply unchanged.
 *
 * The four that move money (`send`, `lnPay`, `mwebSend`, `mwebPegin`) always
 * carry `confirmed: 1`: Tacky refuses without it, and the only caller here
 * is a Review screen that showed the amount and the beneficiary (§0 rule 1).
 * Nothing in this class asks for a confirmation; that is the view's.
 *
 * The events keep the fields in step: `State`, `Sync`, `Balance`, `Tx`,
 * `LnState`, `MwebSync`; `LnPaid` and `AddressUsed` are only relayed through
 * `onEvent`, for the receive sheet's "Received". `refresh` re-reads on
 * `connected` (the wallet needs no server, but the re-read rule is the
 * client's, and a reconnect is when a stale answer is most likely).
 */
export class WalletController extends Observable {
    #store: Store;
    #state: WalletState = '';
    #available = true;
    #network = '';
    #hasSeed = false;
    #height = 0;
    #synced = false;
    #server = '';
    #serverError = '';
    #balances: WalletBalances = ZERO;
    #history: WalletTx[] = [];
    #lnBackend = '';
    #lnConnected = false;
    #lnBalanceMsat = 0;
    #lnError = '';
    #mwebOn = false;
    #mwebSynced = false;
    #mwebHeight = 0;
    #mwebPeers = 0;
    #mnemonic = '';
    #busy = false;
    #error = '';
    #handlers = new Set<WalletEventHandler>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('wallet', null, (args, _module, name) => this.#onEvent(name.replace(/^<|>$/g, ''), args));
        store.onConnected(() => void this.refresh());
        void this.refresh();
    }

    // -- what a view reads -----------------------------------------------

    get state(): WalletState {
        return this.#state;
    }

    /** False when Tacky runs without a wallet engine (`-wallet-daemon` empty): the feature hides. */
    get available(): boolean {
        return this.#available;
    }

    get network(): string {
        return this.#network;
    }

    get hasSeed(): boolean {
        return this.#hasSeed;
    }

    get height(): number {
        return this.#height;
    }

    get synced(): boolean {
        return this.#synced;
    }

    get server(): string {
        return this.#server;
    }

    /** A changed certificate, an unreachable server: the engine's words, '' while fine. */
    get serverError(): string {
        return this.#serverError;
    }

    get balances(): WalletBalances {
        return this.#balances;
    }

    /** The history rows, newest first; `history()` fills them, `<Tx>` inserts or replaces by txid. */
    get rows(): WalletTx[] {
        return this.#history;
    }

    /** `""`, `lndhub` or `lnd`. */
    get lnBackend(): string {
        return this.#lnBackend;
    }

    get lnConnected(): boolean {
        return this.#lnConnected;
    }

    get lnBalanceMsat(): number {
        return this.#lnBalanceMsat;
    }

    get lnError(): string {
        return this.#lnError;
    }

    get mwebOn(): boolean {
        return this.#mwebOn;
    }

    get mwebSynced(): boolean {
        return this.#mwebSynced;
    }

    get mwebHeight(): number {
        return this.#mwebHeight;
    }

    get mwebPeers(): number {
        return this.#mwebPeers;
    }

    /** The words, held only until `forgetMnemonic`; '' otherwise. */
    get mnemonic(): string {
        return this.#mnemonic;
    }

    get busy(): boolean {
        return this.#busy;
    }

    /** The last failed lifecycle call's error, in the backend's words. */
    get error(): string {
        return this.#error;
    }

    /** Every `wallet` event, by bare name, for a view that watches one address or invoice. */
    onEvent(fn: WalletEventHandler): () => void {
        this.#handlers.add(fn);
        return () => this.#handlers.delete(fn);
    }

    // -- lifecycle (§2.1) ------------------------------------------------

    /** `status`, then what the state allows: balance, history, the Lightning and MWEB legs. */
    async refresh(): Promise<void> {
        let s: WalletStatus;
        try {
            s = await this.status();
        } catch (err) {
            this.#error = errorText(err);
            this.changed();
            return;
        }
        this.#applyStatus(s);
        if (this.#state !== 'ready') return;
        const reads: Array<Promise<unknown>> = [this.balance().catch(() => null), this.history({ limit: 50 }).catch(() => null)];
        if (this.#lnBackend) reads.push(this.lnStatus().catch(() => null));
        if (this.#mwebOn) reads.push(this.mwebStatus().catch(() => null));
        await Promise.all(reads);
    }

    status(): Promise<WalletStatus> {
        return this.#call<WalletStatus>('status');
    }

    /** A new seed; the words land in `mnemonic` for the sheet to show once. */
    create(words: 12 | 24 = 12): Promise<boolean> {
        return this.#lifecycle(async () => {
            const r = await this.#call<{ mnemonic: string }>('create', words === 24 ? { words: 24 } : {});
            this.#mnemonic = String(r.mnemonic ?? '');
        });
    }

    restore(mnemonic: string, passphrase = ''): Promise<boolean> {
        const args: Args = { mnemonic: mnemonic.trim().replace(/\s+/g, ' ') };
        if (passphrase) args.passphrase = passphrase;
        return this.#lifecycle(() => this.#call('restore', args));
    }

    unlock(): Promise<boolean> {
        return this.#lifecycle(() => this.#call('unlock'));
    }

    lock(): Promise<boolean> {
        return this.#lifecycle(() => this.#call('lock'));
    }

    /** The vault and the database gone; `state` goes `none`. The view confirms first. */
    remove(): Promise<boolean> {
        return this.#lifecycle(async () => {
            await this.#call('remove');
            this.#history = [];
            this.#balances = ZERO;
            this.#mnemonic = '';
        });
    }

    /** The words again, into `mnemonic`. The view stands behind the app lock. */
    showMnemonic(): Promise<boolean> {
        return this.#lifecycle(async () => {
            const r = await this.#call<{ mnemonic: string }>('mnemonic');
            this.#mnemonic = String(r.mnemonic ?? '');
        });
    }

    /** The bare frame, for a caller that wants the reply rather than the field. */
    mnemonicWords(): Promise<{ mnemonic: string }> {
        return this.#call<{ mnemonic: string }>('mnemonic');
    }

    forgetMnemonic(): void {
        if (!this.#mnemonic) return;
        this.#mnemonic = '';
        this.changed();
    }

    xpub(): Promise<{ xpub: string; zpub: string; descriptor: string; fingerprint: string }> {
        return this.#call('xpub');
    }

    // -- chain (§2.2) ----------------------------------------------------

    async balance(): Promise<WalletBalances> {
        const b = await this.#call<WalletBalances>('balance');
        this.#applyBalance(b);
        return b;
    }

    receive(opts: { kind?: 'onchain' | 'mweb'; amount?: number; label?: string; fresh?: boolean } = {}): Promise<ReceiveResult> {
        const args: Args = {};
        if (opts.kind) args.kind = opts.kind;
        if (opts.amount !== undefined && opts.amount > 0) args.amount = opts.amount;
        if (opts.label) args.label = opts.label;
        if (opts.fresh) args.fresh = 1;
        return this.#call<ReceiveResult>('receive', args);
    }

    validate(text: string): Promise<Validated> {
        return this.#call<Validated>('validate', { text: text.trim() });
    }

    estimate(opts: { address: string; amount: number; fee_rate?: number; subtract_fee?: boolean }): Promise<EstimateResult> {
        const args: Args = { address: opts.address, amount: opts.amount };
        if (opts.fee_rate !== undefined) args.fee_rate = opts.fee_rate;
        if (opts.subtract_fee) args.subtract_fee = 1;
        return this.#call<EstimateResult>('estimate', args);
    }

    fees(): Promise<Fees> {
        return this.#call<Fees>('fees');
    }

    /** An on-chain (or MWEB-destination) send. Always `confirmed: 1`: the caller has shown the Review screen. */
    send(opts: { address: string; amount?: number; fee_rate?: number; subtract_fee?: boolean; memo?: string }): Promise<SendResult> {
        const args: Args = { address: opts.address, confirmed: 1 };
        if (opts.amount !== undefined) args.amount = opts.amount;
        if (opts.fee_rate !== undefined) args.fee_rate = opts.fee_rate;
        if (opts.subtract_fee) args.subtract_fee = 1;
        if (opts.memo) args.memo = opts.memo;
        return this.#call<SendResult>('send', args);
    }

    async history(opts: { limit?: number; before?: number; kind?: string } = {}): Promise<WalletTx[]> {
        const args: Args = {};
        if (opts.limit !== undefined) args.limit = opts.limit;
        if (opts.before !== undefined) args.before = opts.before;
        if (opts.kind) args.kind = opts.kind;
        const r = await this.#call<{ items: WalletTx[] }>('history', args);
        const items = Array.isArray(r?.items) ? r.items : [];
        if (opts.before === undefined) {
            this.#history = sortNewestFirst(items);
        } else {
            const known = new Set(this.#history.map((t) => t.txid));
            this.#history = sortNewestFirst([...this.#history, ...items.filter((t) => !known.has(t.txid))]);
        }
        this.changed();
        return items;
    }

    tx(txid: string): Promise<WalletTx> {
        return this.#call<WalletTx>('tx', { txid });
    }

    verify(opts: { proof_type: string; proof: string; uri: string; amount?: number }): Promise<VerifyResult> {
        const args: Args = { proof_type: opts.proof_type, proof: opts.proof, uri: opts.uri };
        if (opts.amount !== undefined) args.amount = opts.amount;
        return this.#call<VerifyResult>('verify', args);
    }

    // -- Lightning (§2.3) ------------------------------------------------

    async lnConfigure(opts: {
        backend: 'lndhub' | 'lnd' | 'none';
        url?: string;
        login?: string;
        password?: string;
        macaroon?: string;
        cert?: string;
    }): Promise<void> {
        const args: Args = { backend: opts.backend };
        for (const k of ['url', 'login', 'password', 'macaroon', 'cert'] as const) {
            if (opts[k]) args[k] = opts[k];
        }
        await this.#call('lnConfigure', args);
        this.#lnBackend = opts.backend === 'none' ? '' : opts.backend;
        this.#lnConnected = false;
        this.#lnError = '';
        this.changed();
    }

    async lnStatus(): Promise<LnStatus> {
        const s = await this.#call<LnStatus>('lnStatus');
        this.#applyLnState(s as unknown as Record<string, JsonValue>);
        return s;
    }

    lnInvoice(opts: { amount_msat: number; memo?: string; expiry?: number }): Promise<LnInvoice> {
        const args: Args = { amount_msat: opts.amount_msat };
        if (opts.memo) args.memo = opts.memo;
        if (opts.expiry !== undefined) args.expiry = opts.expiry;
        return this.#call<LnInvoice>('lnInvoice', args);
    }

    lnDecode(bolt11: string): Promise<Validated & { payment_hash: string; amount_msat: number; expires: number; expired: boolean }> {
        return this.#call('lnDecode', { bolt11: bolt11.trim() });
    }

    lnResolve(address: string): Promise<LnResolved> {
        return this.#call<LnResolved>('lnResolve', { address: address.trim() });
    }

    /** A Lightning payment, by invoice or by address. Always `confirmed: 1`; see `send`. */
    lnPay(opts: { invoice?: string; address?: string; amount_msat?: number; comment?: string; max_fee_msat?: number }): Promise<LnPayResult> {
        const args: Args = { confirmed: 1 };
        if (opts.invoice) args.invoice = opts.invoice;
        if (opts.address) args.address = opts.address;
        if (opts.amount_msat !== undefined) args.amount_msat = opts.amount_msat;
        if (opts.comment) args.comment = opts.comment;
        if (opts.max_fee_msat !== undefined) args.max_fee_msat = opts.max_fee_msat;
        return this.#call<LnPayResult>('lnPay', args);
    }

    lnLookup(payment_hash: string): Promise<{ state: string; preimage?: string; amount_msat: number; settled_at?: number; direction: string }> {
        return this.#call('lnLookup', { payment_hash });
    }

    // -- MWEB (§2.5) -----------------------------------------------------

    async mwebStatus(): Promise<MwebStatus> {
        const s = await this.#call<MwebStatus>('mwebStatus');
        this.#mwebOn = !!s.enabled;
        this.#mwebSynced = !!s.synced;
        this.#mwebHeight = Number(s.height ?? 0);
        this.#mwebPeers = Number(s.peers ?? 0);
        this.changed();
        return s;
    }

    async mwebEnable(on: boolean): Promise<void> {
        await this.#call('mwebEnable', { on: on ? 1 : 0 });
        this.#mwebOn = on;
        this.changed();
    }

    mwebReceive(amount?: number): Promise<ReceiveResult> {
        const args: Args = {};
        if (amount !== undefined && amount > 0) args.amount = amount;
        return this.#call<ReceiveResult>('mwebReceive', args);
    }

    /** To an `ltcmweb1` address, or a peg-out to a plain one. Always `confirmed: 1`; see `send`. */
    mwebSend(opts: { address: string; amount: number; fee_rate?: number }): Promise<{ txid: string; fee: number; kind: string }> {
        const args: Args = { address: opts.address, amount: opts.amount, confirmed: 1 };
        if (opts.fee_rate !== undefined) args.fee_rate = opts.fee_rate;
        return this.#call('mwebSend', args);
    }

    /** On-chain coins into MWEB. Always `confirmed: 1`; see `send`. */
    mwebPegin(opts: { amount: number; fee_rate?: number }): Promise<{ txid: string; fee: number }> {
        const args: Args = { amount: opts.amount, confirmed: 1 };
        if (opts.fee_rate !== undefined) args.fee_rate = opts.fee_rate;
        return this.#call('mwebPegin', args);
    }

    mwebCoins(): Promise<{ coins: Array<{ output_id: string; amount: number; height: number; spent: boolean }> }> {
        return this.#call('mwebCoins');
    }

    // -- internals -------------------------------------------------------

    #call<T = JsonValue>(method: string, args: Args = {}): Promise<T> {
        return this.#store.backend.request<T>('wallet', method, args);
    }

    /** A create/restore/unlock/lock/remove: one at a time, `busy` while it runs, the error kept, `status` re-read after. */
    async #lifecycle(run: () => Promise<unknown>): Promise<boolean> {
        if (this.#busy) return false;
        this.#busy = true;
        this.#error = '';
        this.changed();
        let ok = true;
        try {
            await run();
        } catch (err) {
            ok = false;
            this.#error = errorText(err);
        }
        this.#busy = false;
        this.changed();
        if (ok) await this.refresh();
        return ok;
    }

    #applyStatus(s: WalletStatus): void {
        this.#state = (String(s.state ?? '') as WalletState) || 'none';
        this.#available = !(s.available === false || s.available === 0);
        this.#network = String(s.network ?? '');
        this.#hasSeed = !!s.has_seed;
        this.#height = Number(s.height ?? 0);
        this.#synced = !!s.synced;
        this.#server = String(s.server ?? '');
        this.#lnBackend = String(s.ln_backend ?? '');
        this.#mwebOn = !!s.mweb;
        this.changed();
    }

    #applyBalance(b: Partial<WalletBalances> | null | undefined): void {
        const bal = (x: Partial<WalletBalance> | undefined): WalletBalance => ({
            confirmed: Number(x?.confirmed ?? 0),
            unconfirmed: Number(x?.unconfirmed ?? 0),
        });
        const next: WalletBalances = { onchain: bal(b?.onchain), mweb: bal(b?.mweb) };
        if (b?.lightning) next.lightning = { msat: Number(b.lightning.msat ?? 0), available: Number(b.lightning.available ?? 0) };
        this.#balances = next;
        this.changed();
    }

    #applyLnState(a: Record<string, JsonValue>): void {
        this.#lnBackend = String(a.backend ?? this.#lnBackend);
        this.#lnConnected = a.connected === true || a.connected === 1 || a.connected === '1';
        this.#lnBalanceMsat = Number(a.balance_msat ?? 0);
        this.#lnError = String(a.error ?? '');
        this.changed();
    }

    #onEvent(name: string, args: Record<string, JsonValue>): void {
        switch (name) {
            case 'State': {
                const state = String(args.state ?? '') as WalletState;
                if (state) this.#state = state;
                if (args.server !== undefined) this.#server = String(args.server ?? '');
                this.#serverError = String(args.server_error ?? '');
                this.changed();
                // The child came back, or a seed appeared: what was read before is stale.
                if (state === 'ready') void this.refresh();
                break;
            }
            case 'Sync':
                this.#height = Number(args.height ?? this.#height);
                this.#synced = args.synced === true || args.synced === 1 || args.synced === '1';
                this.changed();
                break;
            case 'Balance':
                this.#applyBalance(args as unknown as Partial<WalletBalances>);
                break;
            case 'Tx': {
                const tx = args.tx as unknown as WalletTx | undefined;
                if (tx?.txid) {
                    this.#history = sortNewestFirst([tx, ...this.#history.filter((t) => t.txid !== tx.txid)]);
                    this.changed();
                }
                break;
            }
            case 'LnState':
                this.#applyLnState(args);
                break;
            case 'MwebSync':
                this.#mwebHeight = Number(args.height ?? this.#mwebHeight);
                this.#mwebSynced = args.synced === true || args.synced === 1 || args.synced === '1';
                this.#mwebPeers = Number(args.peers ?? this.#mwebPeers);
                this.changed();
                break;
            default:
                break;
        }
        for (const fn of [...this.#handlers]) {
            try {
                fn(name, args);
            } catch (err) {
                console.error('anotherim: a wallet event handler threw', err);
            }
        }
    }
}

function sortNewestFirst(items: WalletTx[]): WalletTx[] {
    return [...items].sort((a, b) => Number(b.timestamp ?? 0) - Number(a.timestamp ?? 0));
}

const made = new WeakSet<Store>();

export function wallet(store: Store): WalletController {
    made.add(store);
    return store.feature('wallet', (s) => new WalletController(s));
}

/**
 * Whether the wallet feature should be offered at all: false only once the
 * controller exists and Tacky said `available 0`. A menu contributor asks
 * this, not `wallet()`, so that building a menu never sends a frame.
 */
export function walletOffered(store: Store): boolean {
    return made.has(store) ? wallet(store).available : true;
}

// -- amounts (WALLET.md §0 rule 3, §5) ------------------------------------

const LITOSHI = 100_000_000n;
/** The thousands separator: a no-break space, so "1 200 sats" never wraps between its halves. */
export const THIN = ' ';

function toBigInt(n: bigint | number | string): bigint {
    if (typeof n === 'bigint') return n;
    if (typeof n === 'number') return BigInt(Math.trunc(n));
    return BigInt(n.trim() || '0');
}

/** `1200` -> `1 200`, `-1200` -> `-1 200`. */
export function groupThousands(n: bigint | number | string): string {
    const v = toBigInt(n);
    const neg = v < 0n;
    const digits = (neg ? -v : v).toString();
    let out = '';
    for (let i = 0; i < digits.length; i++) {
        if (i && (digits.length - i) % 3 === 0) out += THIN;
        out += digits[i];
    }
    return (neg ? '-' : '') + out;
}

/** Litoshi as an LTC decimal with the zeros trimmed: `50000000` -> `0.5`, `12000` -> `0.00012`, `0` -> `0`. */
export function ltcDecimal(litoshi: bigint | number | string): string {
    const v = toBigInt(litoshi);
    const neg = v < 0n;
    const abs = neg ? -v : v;
    const whole = abs / LITOSHI;
    const frac = (abs % LITOSHI).toString().padStart(8, '0').replace(/0+$/, '');
    return `${neg ? '-' : ''}${groupThousands(whole)}${frac ? `.${frac}` : ''}`;
}

/** `"0.5 LTC"`, `"0.00012 LTC"`. */
export function formatLtc(litoshi: bigint | number | string): string {
    return `${ltcDecimal(litoshi)}${THIN}LTC`;
}

/** Millisatoshi as whole sats: `1200000` -> `"1 200 sats"`; the msat remainder is dropped, `1000` -> `"1 sat"`. */
export function formatSats(msat: bigint | number | string): string {
    const v = toBigInt(msat);
    const sats = v / 1000n;
    const abs = sats < 0n ? -sats : sats;
    return `${groupThousands(sats)}${THIN}${abs === 1n ? 'sat' : 'sats'}`;
}

/** The amount of a `tx` or an option, in its own currency: sats for Lightning, LTC for the rest. */
export function formatAmount(kind: string, amount: bigint | number | string): string {
    return kind === 'lightning' || kind === 'bolt11' || kind === 'lightning_address' || kind === 'lnurl'
        ? formatSats(amount)
        : formatLtc(amount);
}

/**
 * An LTC amount someone typed, to litoshi, exactly: `"0.5"` -> `50000000n`,
 * `"0.00012"` -> `12000n`. Decimal string arithmetic, never a float -- a
 * float would turn `0.1` into `9999999` litoshi on a bad day. A comma is a
 * decimal point too, spaces and a trailing "LTC" are ignored; more than
 * eight decimals, a sign, or anything else is `null`.
 */
export function parseLtc(text: string): bigint | null {
    const t = text.replace(/\s+/g, '').replace(/ltc$/i, '').replace(',', '.');
    const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
    if (!m || (!m[1] && !m[2])) return null;
    const whole = m[1] || '0';
    const frac = m[2] ?? '';
    if (frac.length > 8) return null;
    return BigInt(whole) * LITOSHI + BigInt(frac.padEnd(8, '0') || '0');
}

/** Sats someone typed, to millisatoshi: `"1 200"` -> `1200000n`; whole numbers only, a trailing "sats" ignored. */
export function parseSats(text: string): bigint | null {
    const t = text.replace(/\s+/g, '').replace(/sats?$/i, '');
    if (!/^\d+$/.test(t)) return null;
    return BigInt(t) * 1000n;
}

/** A BigInt for the wire: a JSON number, refused past what a double carries exactly. */
export function wireAmount(v: bigint): number {
    if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < 0n) throw new Error('amount out of range');
    return Number(v);
}
