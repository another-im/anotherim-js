import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import {
    THIN,
    WalletController,
    formatAmount,
    formatLtc,
    formatSats,
    groupThousands,
    ltcDecimal,
    parseLtc,
    parseSats,
    wallet,
    wireAmount,
} from '../src/state/wallet.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

/** A controller over the fake transport, its opening `status` answered as asked. */
async function controller(status: Record<string, unknown> = { state: 'ready', height: 2_912_331, synced: true, ln_backend: '', mweb: false }) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const w = wallet(store);
    expect(w).toBeInstanceOf(WalletController);
    expect(store.feature('wallet', () => null)).toBe(w);
    // The opening read: `status`, no acc on the frame.
    expect(transport.sent[0]).toEqual(['wallet', 'status', {}, expect.any(Number)]);
    transport.answer('wallet', 'status', status as never);
    await flush();
    // A ready wallet reads its balance and history too.
    if (status.state === 'ready') {
        transport.answer('wallet', 'balance', { onchain: { confirmed: 125_000_000, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } });
        transport.answer('wallet', 'history', { items: [] });
        await flush();
    }
    transport.sent.length = 0;
    return { transport, backend, store, w };
}

describe('amount formatting (WALLET.md §5)', () => {
    it('formats litoshi as LTC with the zeros trimmed', () => {
        expect(formatLtc(50_000_000)).toBe(`0.5${THIN}LTC`);
        expect(formatLtc(12_000)).toBe(`0.00012${THIN}LTC`);
        expect(formatLtc(0)).toBe(`0${THIN}LTC`);
        expect(formatLtc(1)).toBe(`0.00000001${THIN}LTC`);
        expect(formatLtc(100_000_000n)).toBe(`1${THIN}LTC`);
        expect(formatLtc(123_456_789_012n)).toBe(`1${THIN}234.56789012${THIN}LTC`);
        expect(formatLtc(-25_000_000)).toBe(`-0.25${THIN}LTC`);
        expect(ltcDecimal('50000000')).toBe('0.5');
    });

    it('formats millisatoshi as whole sats, thousands grouped, the msat dropped', () => {
        expect(formatSats(1_200_000)).toBe(`1${THIN}200${THIN}sats`);
        expect(formatSats(1_200_999)).toBe(`1${THIN}200${THIN}sats`);
        expect(formatSats(1000)).toBe(`1${THIN}sat`);
        expect(formatSats(0)).toBe(`0${THIN}sats`);
        expect(formatSats(21_000_000_000_000_000n)).toBe(`21${THIN}000${THIN}000${THIN}000${THIN}000${THIN}sats`);
        expect(groupThousands(999)).toBe('999');
        expect(groupThousands(1_000_000)).toBe(`1${THIN}000${THIN}000`);
    });

    it('picks the unit from the kind', () => {
        expect(formatAmount('lightning', 1_200_000)).toBe(`1${THIN}200${THIN}sats`);
        expect(formatAmount('onchain', 50_000_000)).toBe(`0.5${THIN}LTC`);
        expect(formatAmount('mweb', 50_000_000)).toBe(`0.5${THIN}LTC`);
    });

    it('parses LTC text to litoshi exactly, by decimal string arithmetic', () => {
        expect(parseLtc('0.5')).toBe(50_000_000n);
        expect(parseLtc('0.00012')).toBe(12_000n);
        expect(parseLtc('0.1')).toBe(10_000_000n);
        expect(parseLtc('1')).toBe(100_000_000n);
        expect(parseLtc('.5')).toBe(50_000_000n);
        expect(parseLtc('1.')).toBe(100_000_000n);
        expect(parseLtc('0,25')).toBe(25_000_000n);
        expect(parseLtc(' 1 200.5 LTC ')).toBe(120_050_000_000n);
        expect(parseLtc('0.00000001')).toBe(1n);
        expect(parseLtc('84000000')).toBe(8_400_000_000_000_000n);
        // Nine decimals, a sign, letters: not an amount.
        expect(parseLtc('0.000000001')).toBeNull();
        expect(parseLtc('-1')).toBeNull();
        expect(parseLtc('abc')).toBeNull();
        expect(parseLtc('')).toBeNull();
        expect(parseLtc('1.2.3')).toBeNull();
    });

    it('parses sats text to millisatoshi', () => {
        expect(parseSats('1 200 sats')).toBe(1_200_000n);
        expect(parseSats('1200')).toBe(1_200_000n);
        expect(parseSats('1')).toBe(1000n);
        expect(parseSats('1.5')).toBeNull();
        expect(parseSats('')).toBeNull();
    });

    it('puts a BigInt on the wire as a number while it is exact', () => {
        expect(wireAmount(50_000_000n)).toBe(50_000_000);
        expect(() => wireAmount(2n ** 60n)).toThrow();
        expect(() => wireAmount(-1n)).toThrow();
    });
});

describe('WalletController: the frames of WALLET.md §3.2', () => {
    it('reads status on creation, then balance and history for a ready wallet; refresh asks again', async () => {
        const { transport, w } = await controller();
        expect(w.state).toBe('ready');
        expect(w.height).toBe(2_912_331);
        expect(w.synced).toBe(true);
        expect(w.balances.onchain.confirmed).toBe(125_000_000);
        expect(transport.calls('wallet', 'status').length).toBe(0);
        // The re-read on `connected` is this same call, hooked through `store.onConnected`.
        const again = w.refresh();
        expect(transport.calls('wallet', 'status').length).toBe(1);
        transport.answer('wallet', 'status', { state: 'ready', height: 2_912_332, synced: true, ln_backend: 'lndhub', mweb: true });
        await flush();
        expect(w.lnBackend).toBe('lndhub');
        expect(w.mwebOn).toBe(true);
        // A ready wallet with both legs reads all four.
        expect(transport.calls('wallet', 'balance').length).toBe(1);
        expect(transport.calls('wallet', 'history')[0]![0]).toEqual({ limit: 50 });
        expect(transport.calls('wallet', 'lnStatus').length).toBe(1);
        expect(transport.calls('wallet', 'mwebStatus').length).toBe(1);
        transport.answer('wallet', 'balance', { onchain: { confirmed: 1, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } });
        transport.answer('wallet', 'history', { items: [] });
        transport.answer('wallet', 'lnStatus', { backend: 'lndhub', connected: true, balance_msat: 1 });
        transport.answer('wallet', 'mwebStatus', { enabled: true, synced: true, height: 1, peers: 1, utxos: 0 });
        await again;
        expect(w.height).toBe(2_912_332);
        void ACC;
    });

    it('hides the feature when Tacky has no engine', async () => {
        const { w } = await controller({ state: 'none', available: 0 });
        expect(w.available).toBe(false);
        expect(w.state).toBe('none');
    });

    it('create: the words land in mnemonic, then status is re-read; forgetMnemonic drops them', async () => {
        const { transport, w } = await controller({ state: 'none' });
        const done = w.create();
        expect(transport.calls('wallet', 'create')[0]![0]).toEqual({});
        expect(w.busy).toBe(true);
        transport.answer('wallet', 'create', { mnemonic: 'abandon abandon about' });
        await flush();
        expect(w.mnemonic).toBe('abandon abandon about');
        transport.answer('wallet', 'status', { state: 'ready', height: 1, synced: false });
        await flush();
        transport.answer('wallet', 'balance', { onchain: { confirmed: 0, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } });
        transport.answer('wallet', 'history', { items: [] });
        expect(await done).toBe(true);
        expect(w.state).toBe('ready');
        w.forgetMnemonic();
        expect(w.mnemonic).toBe('');
        // 24 words are asked for by number.
        void w.create(24);
        expect(transport.calls('wallet', 'create')[1]![0]).toEqual({ words: 24 });
    });

    it('restore, unlock, lock, remove, mnemonic, xpub: the frames and the error path', async () => {
        const { transport, w } = await controller({ state: 'none' });
        const r = w.restore('  abandon   abandon about ', 'pass');
        expect(transport.calls('wallet', 'restore')[0]![0]).toEqual({ mnemonic: 'abandon abandon about', passphrase: 'pass' });
        transport.fail('wallet', 'restore', 'invalid checksum');
        await flush();
        expect(await r).toBe(false);
        expect(w.error).toBe('invalid checksum');
        expect(w.busy).toBe(false);

        void w.unlock();
        expect(transport.calls('wallet', 'unlock')[0]![0]).toEqual({});
        transport.answer('wallet', 'unlock', {});
        await flush();
        transport.answer('wallet', 'status', { state: 'ready' });
        await flush();
        void w.lock();
        expect(transport.calls('wallet', 'lock')[0]![0]).toEqual({});
        transport.answer('wallet', 'lock', {});
        await flush();
        transport.answer('wallet', 'status', { state: 'locked' });
        await flush();
        expect(w.state).toBe('locked');

        void w.showMnemonic();
        expect(transport.calls('wallet', 'mnemonic')[0]![0]).toEqual({});
        transport.answer('wallet', 'mnemonic', { mnemonic: 'a b c' });
        await flush();
        expect(w.mnemonic).toBe('a b c');
        transport.answer('wallet', 'status', { state: 'ready' });
        await flush();

        const x = w.xpub();
        transport.answer('wallet', 'xpub', { xpub: 'xpub…', zpub: 'zpub…', descriptor: 'wpkh(…)', fingerprint: '73c5da0a' });
        expect((await x).fingerprint).toBe('73c5da0a');

        void w.remove();
        expect(transport.calls('wallet', 'remove')[0]![0]).toEqual({});
        transport.answer('wallet', 'remove', {});
        await flush();
        transport.answer('wallet', 'status', { state: 'none' });
        await flush();
        expect(w.state).toBe('none');
        expect(w.rows).toEqual([]);
    });

    it('receive, validate, estimate, fees, history, tx, verify carry the contract\'s argument names', async () => {
        const { transport, w } = await controller();
        void w.receive({ kind: 'onchain', amount: 50_000_000, label: 'lunch', fresh: true });
        expect(transport.calls('wallet', 'receive')[0]![0]).toEqual({ kind: 'onchain', amount: 50_000_000, label: 'lunch', fresh: 1 });
        void w.receive();
        expect(transport.calls('wallet', 'receive')[1]![0]).toEqual({});

        void w.validate('  LTC1Q…  ');
        expect(transport.calls('wallet', 'validate')[0]![0]).toEqual({ text: 'LTC1Q…' });

        void w.estimate({ address: 'ltc1q', amount: 10, fee_rate: 5, subtract_fee: true });
        expect(transport.calls('wallet', 'estimate')[0]![0]).toEqual({ address: 'ltc1q', amount: 10, fee_rate: 5, subtract_fee: 1 });

        void w.fees();
        expect(transport.calls('wallet', 'fees')[0]![0]).toEqual({});

        void w.history({ limit: 20, before: 1_700_000_000, kind: 'onchain' });
        expect(transport.calls('wallet', 'history')[0]![0]).toEqual({ limit: 20, before: 1_700_000_000, kind: 'onchain' });

        void w.tx('abc');
        expect(transport.calls('wallet', 'tx')[0]![0]).toEqual({ txid: 'abc' });

        void w.verify({ proof_type: 'txid', proof: 'abc', uri: 'litecoin:ltc1q?amount=0.5', amount: 50_000_000 });
        expect(transport.calls('wallet', 'verify')[0]![0]).toEqual({ proof_type: 'txid', proof: 'abc', uri: 'litecoin:ltc1q?amount=0.5', amount: 50_000_000 });
    });

    it('send, lnPay, mwebSend and mwebPegin always carry confirmed: 1', async () => {
        const { transport, w } = await controller();
        void w.send({ address: 'litecoin:ltc1q?amount=0.5', fee_rate: 5, memo: 'rent' });
        expect(transport.calls('wallet', 'send')[0]![0]).toEqual({ address: 'litecoin:ltc1q?amount=0.5', fee_rate: 5, memo: 'rent', confirmed: 1 });
        void w.send({ address: 'ltc1q', amount: 10, subtract_fee: true });
        expect(transport.calls('wallet', 'send')[1]![0]).toEqual({ address: 'ltc1q', amount: 10, subtract_fee: 1, confirmed: 1 });

        void w.lnPay({ invoice: 'lnbc…' });
        expect(transport.calls('wallet', 'lnPay')[0]![0]).toEqual({ invoice: 'lnbc…', confirmed: 1 });
        void w.lnPay({ address: 'ann@getalby.com', amount_msat: 1_200_000, comment: 'hi', max_fee_msat: 5000 });
        expect(transport.calls('wallet', 'lnPay')[1]![0]).toEqual({ address: 'ann@getalby.com', amount_msat: 1_200_000, comment: 'hi', max_fee_msat: 5000, confirmed: 1 });

        void w.mwebSend({ address: 'ltcmweb1q…', amount: 10, fee_rate: 2 });
        expect(transport.calls('wallet', 'mwebSend')[0]![0]).toEqual({ address: 'ltcmweb1q…', amount: 10, fee_rate: 2, confirmed: 1 });

        void w.mwebPegin({ amount: 10 });
        expect(transport.calls('wallet', 'mwebPegin')[0]![0]).toEqual({ amount: 10, confirmed: 1 });

        for (const f of transport.sent) expect((f[2] as Record<string, unknown>).confirmed).toBe(1);
    });

    it('the Lightning frames: lnConfigure, lnStatus, lnInvoice, lnDecode, lnResolve, lnLookup', async () => {
        const { transport, w } = await controller();
        const c = w.lnConfigure({ backend: 'lndhub', url: 'https://ln.example', login: 'me', password: 'pw' });
        expect(transport.calls('wallet', 'lnConfigure')[0]![0]).toEqual({ backend: 'lndhub', url: 'https://ln.example', login: 'me', password: 'pw' });
        transport.answer('wallet', 'lnConfigure', {});
        await c;
        expect(w.lnBackend).toBe('lndhub');

        const s = w.lnStatus();
        expect(transport.calls('wallet', 'lnStatus')[0]![0]).toEqual({});
        transport.answer('wallet', 'lnStatus', { backend: 'lndhub', connected: true, balance_msat: 250_000_000, alias: 'node' });
        await s;
        expect(w.lnConnected).toBe(true);
        expect(w.lnBalanceMsat).toBe(250_000_000);

        void w.lnInvoice({ amount_msat: 1_200_000, memo: 'coffee', expiry: 600 });
        expect(transport.calls('wallet', 'lnInvoice')[0]![0]).toEqual({ amount_msat: 1_200_000, memo: 'coffee', expiry: 600 });
        void w.lnDecode(' lnbc1… ');
        expect(transport.calls('wallet', 'lnDecode')[0]![0]).toEqual({ bolt11: 'lnbc1…' });
        void w.lnResolve('ann@getalby.com');
        expect(transport.calls('wallet', 'lnResolve')[0]![0]).toEqual({ address: 'ann@getalby.com' });
        void w.lnLookup('00ff');
        expect(transport.calls('wallet', 'lnLookup')[0]![0]).toEqual({ payment_hash: '00ff' });

        const off = w.lnConfigure({ backend: 'none' });
        expect(transport.calls('wallet', 'lnConfigure')[1]![0]).toEqual({ backend: 'none' });
        transport.answer('wallet', 'lnConfigure', {});
        await off;
        expect(w.lnBackend).toBe('');
    });

    it('the MWEB frames: mwebStatus, mwebEnable, mwebReceive, mwebCoins', async () => {
        const { transport, w } = await controller();
        const s = w.mwebStatus();
        expect(transport.calls('wallet', 'mwebStatus')[0]![0]).toEqual({});
        transport.answer('wallet', 'mwebStatus', { enabled: true, synced: false, height: 100, peers: 3, utxos: 0 });
        await s;
        expect(w.mwebOn).toBe(true);
        expect(w.mwebPeers).toBe(3);

        const on = w.mwebEnable(false);
        expect(transport.calls('wallet', 'mwebEnable')[0]![0]).toEqual({ on: 0 });
        transport.answer('wallet', 'mwebEnable', {});
        await on;
        expect(w.mwebOn).toBe(false);
        void w.mwebEnable(true);
        expect(transport.calls('wallet', 'mwebEnable')[1]![0]).toEqual({ on: 1 });

        void w.mwebReceive(50_000_000);
        expect(transport.calls('wallet', 'mwebReceive')[0]![0]).toEqual({ amount: 50_000_000 });
        void w.mwebReceive();
        expect(transport.calls('wallet', 'mwebReceive')[1]![0]).toEqual({});
        void w.mwebCoins();
        expect(transport.calls('wallet', 'mwebCoins')[0]![0]).toEqual({});
    });
});

describe('WalletController: the events of WALLET.md §3.2', () => {
    it('State, Sync, Balance, LnState, MwebSync move the fields; bracketed names are accepted too', async () => {
        const { transport, w } = await controller();
        let changes = 0;
        w.subscribe(() => changes++);
        transport.event('wallet', 'Sync', { height: 2_912_400, synced: false });
        expect(w.height).toBe(2_912_400);
        expect(w.synced).toBe(false);
        transport.event('wallet', '<Sync>', { height: 2_912_401, synced: true });
        expect(w.height).toBe(2_912_401);
        expect(w.synced).toBe(true);

        transport.event('wallet', 'Balance', { onchain: { confirmed: 1, unconfirmed: 2 }, mweb: { confirmed: 3, unconfirmed: 4 }, lightning: { msat: 5, available: 6 } });
        expect(w.balances).toEqual({ onchain: { confirmed: 1, unconfirmed: 2 }, mweb: { confirmed: 3, unconfirmed: 4 }, lightning: { msat: 5, available: 6 } });

        transport.event('wallet', 'LnState', { backend: 'lnd', connected: false, balance_msat: 0, error: 'connection refused' });
        expect(w.lnBackend).toBe('lnd');
        expect(w.lnConnected).toBe(false);
        expect(w.lnError).toBe('connection refused');

        transport.event('wallet', 'MwebSync', { height: 77, synced: true, peers: 2 });
        expect(w.mwebHeight).toBe(77);
        expect(w.mwebSynced).toBe(true);
        expect(w.mwebPeers).toBe(2);

        transport.event('wallet', 'State', { state: 'ready', server: 'x:50002:s', server_error: 'certificate changed' });
        expect(w.server).toBe('x:50002:s');
        expect(w.serverError).toBe('certificate changed');
        transport.event('wallet', 'State', { state: 'offline' });
        expect(w.state).toBe('offline');
        expect(changes).toBeGreaterThanOrEqual(7);
    });

    it('Tx inserts newest first and replaces a row by txid as confirmations move', async () => {
        const { transport, w } = await controller();
        const tx = (txid: string, timestamp: number, confirmations: number) => ({
            txid,
            kind: 'onchain',
            direction: 'in',
            amount: 100,
            fee: 0,
            height: 0,
            timestamp,
            confirmations,
            addresses: ['ltc1q'],
            memo: '',
        });
        transport.event('wallet', 'Tx', { tx: tx('a', 100, 0) });
        transport.event('wallet', 'Tx', { tx: tx('b', 300, 0) });
        transport.event('wallet', 'Tx', { tx: tx('c', 200, 0) });
        expect(w.rows.map((t) => t.txid)).toEqual(['b', 'c', 'a']);
        transport.event('wallet', 'Tx', { tx: tx('a', 100, 3) });
        expect(w.rows.map((t) => t.txid)).toEqual(['b', 'c', 'a']);
        expect(w.rows[2]!.confirmations).toBe(3);
        // A history page read later merges without duplicates.
        void w.history({ before: 100 });
        transport.answer('wallet', 'history', { items: [tx('z', 50, 9), tx('a', 100, 3)] });
        await flush();
        expect(w.rows.map((t) => t.txid)).toEqual(['b', 'c', 'a', 'z']);
    });

    it('relays every event to onEvent listeners, LnPaid and AddressUsed included', async () => {
        const { transport, w } = await controller();
        const seen: string[] = [];
        const off = w.onEvent((name, args) => seen.push(`${name}:${String(args.payment_hash ?? args.address ?? '')}`));
        transport.event('wallet', 'LnPaid', { payment_hash: 'h1', preimage: 'p', amount_msat: 1000, memo: '', settled_at: 1 });
        transport.event('wallet', 'AddressUsed', { address: 'ltc1qused', index: 3 });
        expect(seen).toEqual(['LnPaid:h1', 'AddressUsed:ltc1qused']);
        off();
        transport.event('wallet', 'LnPaid', { payment_hash: 'h2' });
        expect(seen).toHaveLength(2);
    });
});
