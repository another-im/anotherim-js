import type { Args, JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { ACCOUNT, nowUs } from './fixtures.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';

/*
 * The wallet engine and the payment module, as far as `make dev` and the
 * view tests need them (WALLET.md §5: "the mocks answer make dev"). A
 * wallet that starts with no seed and goes `ready` on `create`/`restore`,
 * a fixed address list, a history of three, balances that move when
 * something is sent or received, a Lightning backend that connects to any
 * URL, a fake invoice; and the XEP's own example invoice -- a Lightning and
 * a SEPA option -- refused at a message to Pavel once the account connects.
 *
 * Amounts are litoshi and msat, as the real engine's are. Nothing here is
 * a simulator: a send subtracts, a receive adds, and that is all.
 */

interface MockWallet {
    state: 'none' | 'locked' | 'ready';
    mnemonic: string;
    height: number;
    synced: boolean;
    onchain: number;
    mweb: number;
    lnBackend: '' | 'lndhub' | 'lnd';
    lnConnected: boolean;
    lnMsat: number;
    mwebOn: boolean;
    nextAddress: number;
    history: Record<string, JsonValue>[];
    /** Invoices we issued (`lnInvoice`), by payment hash. */
    invoices: Map<string, { bolt11: string; amount_msat: number; memo: string }>;
}

const MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

const ADDRESSES = [
    'ltc1qd8kqz2ghzn9k2cf2rz7t3t3w8snhkv3q3l2xqd',
    'ltc1q7w2m8d4xj7v6y0k3h2c9n5p4a8r2s6t7u9v0wq',
    'ltc1qh3n6s8k2m5p7r9t4v6x8z0b2d4f6h8j0l2n4pq',
    'ltc1qa9s8d7f6g5h4j3k2l1z0x9c8v7b6n5m4q3w2er',
];
const MWEB_ADDRESS = 'ltcmweb1qq0sfz8k3m2d9h7p4x6c5v3b2n8j5l0w9r7t4y6u2i0o8p6a4s2d0f8g6h4j2k0l8z6x4c2v0b8n6m4q2w0e8r6t4y2u0i8o6';

const FAKE_BOLT11 =
    'lnbc1200n1pjexamplepp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaqsp5examplexamplexamplexamplexamplexamplexamplexamplexample9qyyssqexample';
const FAKE_PAYMENT_HASH = '0001020304050607080910111213141516171819202122232425262728293031';
const FAKE_PREIMAGE = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';
const FAKE_TXID = '9b6f5d2e8c1a4f7b3e0d9c8a7b6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a87';

function fresh(): MockWallet {
    return {
        state: 'none',
        mnemonic: '',
        height: 2_912_331,
        synced: true,
        onchain: 0,
        mweb: 0,
        lnBackend: '',
        lnConnected: false,
        lnMsat: 0,
        mwebOn: false,
        nextAddress: 0,
        history: [],
        invoices: new Map(),
    };
}

function w(ctx: MockContext): MockWallet {
    let s = ctx.state.get('wallet') as MockWallet | undefined;
    if (!s) {
        s = fresh();
        ctx.state.set('wallet', s);
    }
    return s;
}

function ready(s: MockWallet): void {
    if (s.state !== 'ready') throw new Error(s.state === 'none' ? 'no wallet' : 'wallet is locked');
}

function confirmed(args: Args): void {
    if (!(args.confirmed === 1 || args.confirmed === true || args.confirmed === '1')) throw new Error('confirmation required');
}

function balance(s: MockWallet): Record<string, JsonValue> {
    const b: Record<string, JsonValue> = {
        onchain: { confirmed: s.onchain, unconfirmed: 0 },
        mweb: { confirmed: s.mweb, unconfirmed: 0 },
    };
    if (s.lnBackend) b.lightning = { msat: s.lnMsat, available: s.lnMsat };
    return b;
}

function status(s: MockWallet): Record<string, JsonValue> {
    return {
        state: s.state,
        available: true,
        network: 'mainnet',
        has_seed: s.state !== 'none',
        height: s.height,
        synced: s.synced,
        server: 'electrum-ltc.bysh.me:50002:s',
        ln_backend: s.lnBackend,
        mweb: s.mwebOn,
    };
}

function seed(ctx: MockContext, s: MockWallet): void {
    const now = Math.floor(Date.now() / 1000);
    s.state = 'ready';
    s.onchain = 125_000_000;
    s.history = [
        tx({ txid: 'a1'.repeat(32), direction: 'in', amount: 100_000_000, timestamp: now - 86_400 * 3, height: s.height - 400, confirmations: 400, addresses: [ADDRESSES[0]!], memo: '' }),
        tx({ txid: 'b2'.repeat(32), direction: 'out', amount: 25_000_000, fee: 2_260, timestamp: now - 86_400, height: s.height - 120, confirmations: 120, addresses: ['ltc1qrecipientxxxxxxxxxxxxxxxxxxxxxxxxxxxx'], memo: 'rent' }),
        tx({ txid: 'c3'.repeat(32), direction: 'in', amount: 50_000_000, timestamp: now - 600, height: 0, confirmations: 0, addresses: [ADDRESSES[1]!], memo: '' }),
    ];
    s.nextAddress = 2;
    ctx.emit('wallet', 'State', { state: 'ready', server: 'electrum-ltc.bysh.me:50002:s' });
    ctx.emit('wallet', 'Sync', { height: s.height, synced: true });
    ctx.emit('wallet', 'Balance', balance(s));
}

function tx(over: Partial<Record<string, JsonValue>> & { txid: string }): Record<string, JsonValue> {
    return { kind: 'onchain', direction: 'in', amount: 0, fee: 0, height: 0, timestamp: 0, confirmations: 0, addresses: [], memo: '', ...over };
}

/** What a person could paste, classified without the network (§2.4). */
export function validateText(text: string): Record<string, JsonValue> {
    let t = text.trim();
    const lower = t.toLowerCase();
    if (lower.startsWith('lightning:')) t = t.slice('lightning:'.length);
    const l = t.toLowerCase();
    if (l.startsWith('lnbc')) {
        return {
            kind: 'bolt11',
            bolt11: t,
            payment_hash: FAKE_PAYMENT_HASH,
            amount_msat: l === FAKE_BOLT11.toLowerCase() ? 120_000 : 0,
            description: 'A cup of coffee',
            payee: '03abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
            expires: Math.floor(Date.now() / 1000) + 3600,
            expired: false,
        };
    }
    if (l.startsWith('lntb') || l.startsWith('lnbcrt') || l.startsWith('lnltc')) return { kind: 'unknown' };
    if (l.startsWith('lnurl1')) return { kind: 'lnurl', url: 'https://lnurl.example/pay' };
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t)) {
        const [identifier, domain] = t.split('@');
        return { kind: 'lightning_address', address: t, domain: domain!, identifier: identifier! };
    }
    let uri = '';
    let address = t;
    let amount: number | undefined;
    let label: string | undefined;
    if (lower.startsWith('litecoin:')) {
        uri = t;
        const rest = t.slice('litecoin:'.length);
        const q = rest.indexOf('?');
        address = q < 0 ? rest : rest.slice(0, q);
        if (q >= 0) {
            const params = new URLSearchParams(rest.slice(q + 1));
            const a = params.get('amount');
            if (a) {
                const [whole, frac = ''] = a.split('.');
                amount = Number(`${whole || '0'}${frac.padEnd(8, '0').slice(0, 8)}`);
            }
            label = params.get('label') ?? undefined;
        }
    }
    const al = address.toLowerCase();
    if (al.startsWith('ltcmweb1')) {
        const out: Record<string, JsonValue> = { kind: 'mweb', address: al, uri: uri || `litecoin:${al}` };
        if (amount !== undefined) out.amount = amount;
        return out;
    }
    if (al.startsWith('ltc1') || /^[LM3][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(address)) {
        const out: Record<string, JsonValue> = { kind: 'onchain', address: al.startsWith('ltc1') ? al : address, uri: uri || `litecoin:${address}` };
        if (amount !== undefined) out.amount = amount;
        if (label) out.label = label;
        return out;
    }
    return { kind: 'unknown' };
}

// -- lifecycle -------------------------------------------------------------

mockHandler('wallet.status', (_args, ctx) => status(w(ctx)));

mockHandler('wallet.create', (args, ctx) => {
    const s = w(ctx);
    if (s.state !== 'none') throw new Error('a seed exists');
    s.mnemonic = Number(args.words) === 24 ? `${MNEMONIC} ${MNEMONIC.split(' ').slice(0, 11).join(' ')} art` : MNEMONIC;
    seed(ctx, s);
    return { mnemonic: s.mnemonic };
});

mockHandler('wallet.restore', (args, ctx) => {
    const s = w(ctx);
    if (s.state !== 'none') throw new Error('a seed exists');
    const words = String(args.mnemonic ?? '').trim().split(/\s+/);
    if (words.length !== 12 && words.length !== 24) throw new Error('the phrase must have 12 or 24 words');
    s.mnemonic = words.join(' ');
    seed(ctx, s);
    return {};
});

mockHandler('wallet.unlock', (_args, ctx) => {
    const s = w(ctx);
    if (s.state === 'none') throw new Error('no seed');
    s.state = 'ready';
    ctx.emit('wallet', 'State', { state: 'ready' });
    return {};
});

mockHandler('wallet.lock', (_args, ctx) => {
    const s = w(ctx);
    if (s.state === 'none') throw new Error('no seed');
    s.state = 'locked';
    ctx.emit('wallet', 'State', { state: 'locked' });
    return {};
});

mockHandler('wallet.remove', (_args, ctx) => {
    ctx.state.set('wallet', fresh());
    ctx.emit('wallet', 'State', { state: 'none' });
    return {};
});

mockHandler('wallet.mnemonic', (_args, ctx) => {
    const s = w(ctx);
    ready(s);
    return { mnemonic: s.mnemonic };
});

mockHandler('wallet.xpub', (_args, ctx) => {
    ready(w(ctx));
    return {
        xpub: 'xpub6CUGRUonZSQ4TWtTMmzXdrXDtypWKiKrhko4egpiMZbpiaQL2jkwSB1icqYh2cfDfVxdx4df189oLKnC5fSwqPfgyP3hooxujYzAu3fDVmz',
        zpub: 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs',
        descriptor: 'wpkh([73c5da0a/84h/2h/0h]xpub6CUGRUonZSQ4TWtTMmzXdrXDtypWKiKrhko4egpiMZbpiaQL2jkwSB1icqYh2cfDfVxdx4df189oLKnC5fSwqPfgyP3hooxujYzAu3fDVmz/0/*)',
        fingerprint: '73c5da0a',
    };
});

// -- chain -----------------------------------------------------------------

mockHandler('wallet.balance', (_args, ctx) => {
    const s = w(ctx);
    ready(s);
    return balance(s);
});

mockHandler('wallet.receive', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    if (args.kind === 'mweb') {
        if (!s.mwebOn) throw new Error('MWEB is off');
        return mwebReceive(args);
    }
    if (args.fresh) s.nextAddress = (s.nextAddress + 1) % ADDRESSES.length;
    const address = ADDRESSES[s.nextAddress]!;
    const q = new URLSearchParams();
    if (args.amount) q.set('amount', ltc(Number(args.amount)));
    if (args.label) q.set('label', String(args.label));
    const query = q.toString();
    return { address, kind: 'onchain', index: s.nextAddress, uri: `litecoin:${address}${query ? `?${query}` : ''}` };
});

function ltc(litoshi: number): string {
    const whole = Math.floor(litoshi / 1e8);
    const frac = String(litoshi % 1e8).padStart(8, '0').replace(/0+$/, '');
    return frac ? `${whole}.${frac}` : String(whole);
}

mockHandler('wallet.validate', (args) => validateText(String(args.text ?? '')));

mockHandler('wallet.fees', () => ({ fast: 12, normal: 5, slow: 2, relay: 1 }));

mockHandler('wallet.estimate', (args, ctx) => {
    ready(w(ctx));
    const rate = Number(args.fee_rate ?? 5);
    const vsize = 141;
    const amount = Number(args.amount ?? 0);
    return { fee: rate * vsize, fee_rate: rate, vsize, amount, change: Math.max(0, w(ctx).onchain - amount - rate * vsize) };
});

mockHandler('wallet.send', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    confirmed(args);
    const v = validateText(String(args.address ?? ''));
    if (v.kind !== 'onchain' && v.kind !== 'mweb') throw new Error('not a Litecoin destination');
    const amount = Number(args.amount ?? v.amount ?? 0);
    if (!amount) throw new Error('amount required');
    const fee = Number(args.fee_rate ?? 5) * 141;
    if (amount + fee > s.onchain) throw new Error('insufficient funds');
    s.onchain -= amount + fee;
    const item = tx({
        txid: FAKE_TXID,
        kind: v.kind,
        direction: 'out',
        amount,
        fee,
        timestamp: Math.floor(Date.now() / 1000),
        addresses: [String(v.address)],
        memo: String(args.memo ?? ''),
    });
    s.history.unshift(item);
    ctx.emit('wallet', 'Tx', { tx: item });
    ctx.emit('wallet', 'Balance', balance(s));
    return { txid: FAKE_TXID, fee, amount, raw: '0200000001…' };
});

mockHandler('wallet.history', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    const kind = args.kind ? String(args.kind) : '';
    const before = args.before !== undefined ? Number(args.before) : undefined;
    let items = s.history.filter((t) => !kind || t.kind === kind);
    if (before !== undefined) items = items.filter((t) => Number(t.timestamp) < before);
    return { items: items.slice(0, Number(args.limit ?? 50)) };
});

mockHandler('wallet.tx', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    const item = s.history.find((t) => t.txid === args.txid);
    if (!item) throw new Error('unknown transaction');
    return item;
});

mockHandler('wallet.verify', (args) => ({
    state: args.proof ? 'settled' : 'unknown',
    reference: String(args.proof ?? '').slice(0, 16),
    amount: Number(args.amount ?? 0),
    settled_at: Math.floor(Date.now() / 1000),
}));

// -- Lightning -------------------------------------------------------------

mockHandler('wallet.lnConfigure', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    const backend = String(args.backend ?? 'none');
    if (backend === 'none') {
        s.lnBackend = '';
        s.lnConnected = false;
        s.lnMsat = 0;
    } else {
        if (!args.url) throw new Error('url required');
        s.lnBackend = backend as 'lndhub' | 'lnd';
        s.lnConnected = true;
        s.lnMsat = 250_000_000;
    }
    ctx.emit('wallet', 'LnState', { backend: s.lnBackend, connected: s.lnConnected, balance_msat: s.lnMsat });
    ctx.emit('wallet', 'Balance', balance(s));
    return {};
});

mockHandler('wallet.lnStatus', (_args, ctx) => {
    const s = w(ctx);
    return { backend: s.lnBackend, connected: s.lnConnected, balance_msat: s.lnMsat, alias: s.lnConnected ? 'mock-node' : undefined } as JsonValue;
});

mockHandler('wallet.lnInvoice', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    if (!s.lnBackend) throw new Error('no Lightning backend');
    const amount = Number(args.amount_msat ?? 0);
    if (!amount) throw new Error('amount_msat required');
    const hash = crypto.getRandomValues(new Uint8Array(32)).reduce((h, b) => h + b.toString(16).padStart(2, '0'), '');
    const bolt11 = `lnbc${Math.floor(amount / 1000)}n1p${hash.slice(0, 40)}mockinvoice`;
    s.invoices.set(hash, { bolt11, amount_msat: amount, memo: String(args.memo ?? '') });
    // The mock world pays every invoice after a while, so the receive sheet shows "Received".
    ctx.later(() => {
        const inv = s.invoices.get(hash);
        if (!inv) return;
        s.lnMsat += inv.amount_msat;
        const item = tx({ txid: hash, kind: 'lightning', direction: 'in', amount: inv.amount_msat, timestamp: Math.floor(Date.now() / 1000), confirmations: 1, memo: inv.memo, payment_hash: hash, bolt11: inv.bolt11 });
        s.history.unshift(item);
        ctx.emit('wallet', 'LnPaid', { payment_hash: hash, preimage: FAKE_PREIMAGE, amount_msat: inv.amount_msat, memo: inv.memo, settled_at: Math.floor(Date.now() / 1000) });
        ctx.emit('wallet', 'Tx', { tx: item });
        ctx.emit('wallet', 'Balance', balance(s));
    }, 8000);
    return { bolt11, payment_hash: hash, expires: Math.floor(Date.now() / 1000) + Number(args.expiry ?? 3600) };
});

mockHandler('wallet.lnDecode', (args) => {
    const v = validateText(String(args.bolt11 ?? ''));
    if (v.kind !== 'bolt11') throw new Error('not a BOLT11 invoice');
    const { kind: _k, bolt11: _b, ...rest } = v;
    return { ...rest, description_hash: '', timestamp: Math.floor(Date.now() / 1000) - 60 };
});

mockHandler('wallet.lnResolve', (args) => {
    const v = validateText(String(args.address ?? ''));
    if (v.kind !== 'lightning_address' && v.kind !== 'lnurl') throw new Error('not a Lightning Address or LNURL');
    const domain = v.kind === 'lnurl' ? 'lnurl.example' : String(v.domain);
    return {
        callback: `https://${domain}/lnurlp/callback`,
        min_msat: 1000,
        max_msat: 100_000_000_000,
        metadata: `[["text/plain","Pay ${String(v.address ?? domain)}"]]`,
        description: `Pay ${String(v.address ?? domain)}`,
        comment_allowed: 120,
        domain,
        identifier: v.kind === 'lnurl' ? undefined : String(v.identifier),
    } as JsonValue;
});

mockHandler('wallet.lnPay', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    confirmed(args);
    if (!s.lnBackend) throw new Error('no Lightning backend');
    if (!args.invoice && !args.address) throw new Error('one of invoice or address is required');
    let amount = Number(args.amount_msat ?? 0);
    let bolt11 = String(args.invoice ?? '');
    if (bolt11) {
        const v = validateText(bolt11);
        if (v.kind !== 'bolt11') throw new Error('not a BOLT11 invoice');
        if (Number(v.amount_msat)) amount = Number(v.amount_msat);
        bolt11 = String(v.bolt11);
    } else {
        bolt11 = `lnbc${Math.floor(amount / 1000)}n1resolvedmock`;
    }
    if (!amount) throw new Error('amount_msat required');
    const fee = Math.max(1000, Math.floor(amount / 1000));
    if (amount + fee > s.lnMsat) throw new Error('insufficient balance');
    s.lnMsat -= amount + fee;
    const item = tx({ txid: FAKE_PAYMENT_HASH, kind: 'lightning', direction: 'out', amount, fee, timestamp: Math.floor(Date.now() / 1000), confirmations: 1, memo: String(args.comment ?? ''), payment_hash: FAKE_PAYMENT_HASH, preimage: FAKE_PREIMAGE, bolt11 });
    s.history.unshift(item);
    ctx.emit('wallet', 'Tx', { tx: item });
    ctx.emit('wallet', 'Balance', balance(s));
    return { payment_hash: FAKE_PAYMENT_HASH, preimage: FAKE_PREIMAGE, amount_msat: amount, fee_msat: fee, bolt11 };
});

mockHandler('wallet.lnLookup', (args, ctx) => {
    const s = w(ctx);
    const hash = String(args.payment_hash ?? '');
    const item = s.history.find((t) => t.payment_hash === hash);
    if (!item) return { state: 'unknown', amount_msat: 0, direction: '' } as JsonValue;
    return { state: 'settled', preimage: FAKE_PREIMAGE, amount_msat: item.amount, settled_at: item.timestamp, direction: item.direction } as JsonValue;
});

// -- MWEB ------------------------------------------------------------------

function mwebReceive(args: Args): Record<string, JsonValue> {
    const q = args.amount ? `?amount=${ltc(Number(args.amount))}` : '';
    return { address: MWEB_ADDRESS, index: 0, uri: `litecoin:${MWEB_ADDRESS}${q}` };
}

mockHandler('wallet.mwebStatus', (_args, ctx) => {
    const s = w(ctx);
    return { enabled: s.mwebOn, synced: s.mwebOn, height: s.mwebOn ? s.height : 0, peers: s.mwebOn ? 4 : 0, utxos: s.mweb ? 1 : 0 };
});

mockHandler('wallet.mwebEnable', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    s.mwebOn = args.on === 1 || args.on === true || args.on === '1';
    ctx.emit('wallet', 'MwebSync', { height: s.mwebOn ? s.height : 0, synced: s.mwebOn, peers: s.mwebOn ? 4 : 0 });
    return {};
});

mockHandler('wallet.mwebReceive', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    if (!s.mwebOn) throw new Error('MWEB is off');
    return mwebReceive(args);
});

mockHandler('wallet.mwebSend', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    confirmed(args);
    const amount = Number(args.amount ?? 0);
    const fee = 5000;
    if (!amount) throw new Error('amount required');
    if (amount + fee > s.mweb + s.onchain) throw new Error('insufficient funds');
    const pegout = !String(args.address ?? '').toLowerCase().startsWith('ltcmweb1');
    if (s.mweb >= amount + fee) s.mweb -= amount + fee;
    else s.onchain -= amount + fee;
    const item = tx({ txid: FAKE_TXID, kind: 'mweb', direction: 'out', amount, fee, timestamp: Math.floor(Date.now() / 1000), addresses: [String(args.address)], memo: '' });
    s.history.unshift(item);
    ctx.emit('wallet', 'Tx', { tx: item });
    ctx.emit('wallet', 'Balance', balance(s));
    return { txid: FAKE_TXID, fee, kind: pegout ? 'pegout' : 'mweb' };
});

mockHandler('wallet.mwebPegin', (args, ctx) => {
    const s = w(ctx);
    ready(s);
    confirmed(args);
    const amount = Number(args.amount ?? 0);
    const fee = 5000;
    if (amount + fee > s.onchain) throw new Error('insufficient funds');
    s.onchain -= amount + fee;
    s.mweb += amount;
    ctx.emit('wallet', 'Balance', balance(s));
    return { txid: FAKE_TXID, fee };
});

mockHandler('wallet.mwebCoins', (_args, ctx) => {
    const s = w(ctx);
    return { coins: s.mweb ? [{ output_id: 'o1'.repeat(32), amount: s.mweb, height: s.height - 10, spent: false }] : [] };
});

// -- payment ---------------------------------------------------------------

interface MockInvoice extends Record<string, JsonValue> {
    session: string;
    kind: string;
    jid: string;
    chat: string;
    id: string;
    text: string;
    purpose: string;
    description: string;
    expires: string;
    reason: string;
    retry_after: number;
    options: Record<string, JsonValue>[];
    received: number;
}

function invoices(ctx: MockContext): Map<string, MockInvoice> {
    let m = ctx.state.get('payment-invoices') as Map<string, MockInvoice> | undefined;
    if (!m) {
        m = new Map();
        ctx.state.set('payment-invoices', m);
    }
    return m;
}

function option(uri: string, label: string, proof: string, qr = ''): Record<string, JsonValue> {
    return { uri, label, proof, qr, ...validateText(uri) };
}

/** The XEP's own example: a Lightning invoice and a SEPA transfer, for a message to Pavel. */
export function exampleRequired(id: string): MockInvoice {
    return {
        session: 'sess-7f3a',
        kind: 'message',
        jid: 'pavel@another.im',
        chat: 'pavel@another.im',
        id,
        text: 'Messages to this address cost a small fee.',
        purpose: 'Message delivery',
        description: 'One payment covers the conversation for a day.',
        expires: new Date(Date.now() + 30 * 60_000).toISOString(),
        reason: 'payment-required',
        retry_after: 0,
        options: [
            option(`lightning:${FAKE_BOLT11}`, 'Lightning', 'preimage'),
            option('payto://sepa/DE75512108001245126199?amount=EUR:0.50&message=sess-7f3a', 'Bank transfer (SEPA)', 'reference'),
        ],
        received: Math.floor(Date.now() / 1000),
    };
}

mockHandler('payment.list', (_args, ctx) => [...invoices(ctx).values()] as unknown as JsonValue);

mockHandler('payment.pay', (args, ctx) => {
    confirmed(args);
    const inv = invoices(ctx).get(String(args.session ?? ''));
    if (!inv) throw new Error('unknown session');
    const uri = String(args.uri ?? '');
    const v = validateText(uri);
    const s = w(ctx);
    ready(s);
    let reply: Record<string, JsonValue>;
    if (v.kind === 'bolt11' || v.kind === 'lightning_address' || v.kind === 'lnurl') {
        if (!s.lnBackend) throw new Error('no Lightning backend');
        reply = { proof_type: 'preimage', proof: FAKE_PREIMAGE, payment_hash: FAKE_PAYMENT_HASH, preimage: FAKE_PREIMAGE };
        s.lnMsat -= Number(v.amount_msat ?? args.amount_msat ?? 0);
    } else if (v.kind === 'onchain' || v.kind === 'mweb') {
        reply = { proof_type: 'txid', proof: FAKE_TXID, txid: FAKE_TXID };
        s.onchain -= Number(v.amount ?? 0) + 705;
    } else {
        throw new Error('the wallet cannot pay this option');
    }
    ctx.emit('wallet', 'Balance', balance(s));
    ctx.emit('payment', 'Paid', { acc: ctx.acc, session: inv.session, proof_type: reply.proof_type, proof: reply.proof });
    settle(ctx, inv);
    return reply;
});

/** The service accepts the proof: the row is confirmed and the receipt comes. */
function settle(ctx: MockContext, inv: MockInvoice): void {
    ctx.later(() => {
        invoices(ctx).delete(inv.session);
        const rows = ctx.history[inv.chat] ?? [];
        const row = rows.find((m) => m.own_id === inv.id);
        if (row) {
            row.server_status = '';
            row.fail_reason = '';
            ctx.emit('message', 'Status', { acc: ctx.acc, jid: inv.chat, timestamp: row.timestamp, server_status: '', fail_reason: '' });
        }
        ctx.emit('payment', 'Receipt', { acc: ctx.acc, session: inv.session, jid: inv.jid, reference: `R-${inv.session.slice(-4)}`, settled: 'true', direction: 'out' });
    }, 1500);
}

mockHandler('payment.retry', (args, ctx) => {
    const inv = invoices(ctx).get(String(args.session ?? ''));
    if (!inv) throw new Error('unknown session');
    if (!args.proof_type || !args.proof) throw new Error('proof_type and proof are required');
    // A typed reference is checked "later" by the service: the XEP's pending wait, then the receipt.
    if (args.proof_type === 'reference') {
        ctx.later(() => {
            const pending: MockInvoice = { ...inv, reason: 'payment-pending', retry_after: 5, text: 'The transfer has not arrived yet.', received: Math.floor(Date.now() / 1000) };
            invoices(ctx).set(inv.session, pending);
            ctx.emit('payment', 'Required', { acc: ctx.acc, ...pending } as Record<string, JsonValue>);
            ctx.later(() => settle(ctx, pending), 6000);
        }, 800);
    } else {
        settle(ctx, inv);
    }
    return {};
});

mockHandler('payment.dismiss', (args, ctx) => {
    invoices(ctx).delete(String(args.session ?? ''));
    return {};
});

mockHandler('payment.requestInvoice', (args, ctx) => {
    const to = String(args.to ?? '');
    const service = String(args.service ?? '');
    if (service !== 'transfer') throw new Error('item-not-found');
    if (!to.includes('@')) throw new Error('service-unavailable');
    const amount = args.amount !== undefined ? Number(args.amount) : undefined;
    const currency = String(args.currency ?? 'LTC');
    const session = `inv-${Math.random().toString(16).slice(2, 8)}`;
    const opts: Record<string, JsonValue>[] = [];
    if (currency === 'LTC' || args.currency === undefined) {
        opts.push(option(`litecoin:${ADDRESSES[3]}${amount ? `?amount=${ltc(amount)}` : ''}`, 'Litecoin', 'txid'));
    }
    if (currency === 'BTC' || args.currency === undefined) {
        opts.push(amount && currency === 'BTC' ? option(`lightning:${FAKE_BOLT11}`, 'Lightning', 'preimage') : option('lightning:pavel@getalby.com', 'Lightning', 'preimage'));
    }
    const inv: MockInvoice = {
        session,
        kind: 'iq-request',
        jid: to,
        chat: to.split('/')[0]!,
        id: '',
        text: '',
        purpose: String(args.memo ?? ''),
        description: '',
        expires: new Date(Date.now() + 30 * 60_000).toISOString(),
        reason: '',
        retry_after: 0,
        options: opts,
        received: Math.floor(Date.now() / 1000),
    };
    invoices(ctx).set(session, inv);
    return inv;
});

/** Pavel publishes a stealth address and a Lightning Address; Mira nothing. */
mockHandler('payment.methods', (args) => {
    const jid = String(args.jid ?? '');
    if (jid === 'pavel@another.im') {
        return {
            options: [option(`litecoin:${MWEB_ADDRESS}`, 'Litecoin (private)', 'txid'), option('lightning:pavel@getalby.com', 'Lightning', 'preimage')],
            updated: '2026-09-24T05:00:00Z',
        };
    }
    return { options: [], updated: '' };
});

mockHandler('payment.publish', (args, ctx) => {
    if (args.enable !== undefined) ctx.settings.set('payment.publish', String(args.enable));
    if (args.access !== undefined) ctx.settings.set('payment.publish_access', String(args.access));
    return {};
});

mockHandler('payment.receipts', () => [
    { session: 'sess-old', jid: 'mira@example.org', reference: 'R-old1', settled: 'true', direction: 'out', amount: 25_000_000, currency: 'LTC', memo: 'rent' },
]);

mockHandler('payment.send', (args, ctx) => {
    confirmed(args);
    const s = w(ctx);
    ready(s);
    const to = String(args.to ?? '');
    const amount = Number(args.amount ?? 0);
    const currency = String(args.currency ?? 'LTC');
    if (!amount) throw new Error('amount required');
    if (to !== 'pavel@another.im') throw new Error(`${to} has not published a way to be paid`);
    const session = `xfer-${Math.random().toString(16).slice(2, 8)}`;
    let reply: Record<string, JsonValue>;
    if (currency === 'BTC') {
        if (!s.lnBackend) throw new Error('no Lightning backend');
        s.lnMsat -= amount;
        reply = { session, proof_type: 'preimage', proof: FAKE_PREIMAGE, option: option('lightning:pavel@getalby.com', 'Lightning', 'preimage') };
    } else {
        s.onchain -= amount + 705;
        reply = { session, proof_type: 'txid', proof: FAKE_TXID, option: option(`litecoin:${MWEB_ADDRESS}`, 'Litecoin (private)', 'txid') };
    }
    ctx.emit('wallet', 'Balance', balance(s));
    ctx.later(() => {
        ctx.emit('payment', 'Receipt', { acc: ctx.acc, session, jid: to, reference: `R-${session.slice(-4)}`, settled: 'true', direction: 'out', amount, currency });
    }, 2500);
    return reply;
});

/**
 * A message to Pavel comes back `payment-required` with the XEP's example
 * invoice: a failed row in the chat with its chip, and the `<Required>` that
 * opens the sheet. `mock paymentRequired` (a notify) does it on demand, for
 * the WebKit smoke and the view tests; the startup below does it by itself
 * a while after the account connects when the mock's timed script is on
 * (`ctx.scripted`), so `make dev` has the sheet without asking. With the
 * script off (`?quiet`, `autoScript: false`) nothing happens by itself: a
 * sheet that opens on its own closes whatever menu a screen had open, which
 * is what made the smoke's "message menu" flake.
 */
function refuseMessage(ctx: MockContext): void {
    const id = 'oid-toll';
    const rows = ctx.history['pavel@another.im'] ?? (ctx.history['pavel@another.im'] = []);
    if (!rows.some((m) => m.own_id === id)) {
        const row: Message = {
            timestamp: nowUs(),
            is_outgoing: true,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'Are you around for lunch?' },
            server_status: 'failed',
            fail_reason: 'payment-required',
            from_jid: ctx.acc,
            own_id: id,
        };
        rows.push(row);
        ctx.emit('message', 'New', { acc: ctx.acc, jid: 'pavel@another.im', message: row as unknown as JsonValue });
    }
    const inv = exampleRequired(id);
    invoices(ctx).set(inv.session, inv);
    ctx.emit('payment', 'Required', { acc: ctx.acc, ...inv } as Record<string, JsonValue>);
}

mockHandler('mock.paymentRequired', (_args, ctx) => refuseMessage(ctx));

/* Once the account connects: the wallet is created and ready, so every screen has something to show. */
mockStartup((ctx) => {
    if (ctx.acc !== ACCOUNT) return;
    const s = w(ctx);
    if (s.state === 'none') {
        s.mnemonic = MNEMONIC;
        seed(ctx, s);
    }
    if (ctx.scripted) ctx.later(() => refuseMessage(ctx), 2500);
});
