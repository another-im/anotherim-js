// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

// The wallet is a module (MODULES=, edition.ts): a build without it registers none of this, so nothing here can run.
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { validateText } from '../src/protocol/mock/wallet.js';
import { Store } from '../src/state/store.js';
import { payments } from '../src/state/payments.js';
import { THIN, wallet } from '../src/state/wallet.js';
import { menuItems } from '../src/views/menus.js';
import { registeredSheets } from '../src/views/sheets/registry.js';
import { noticeText, optionAmount, optionBeneficiary } from '../src/views/payment-sheet.js';
import { optionFor } from '../src/views/send-money.js';
import { REMOVE_WORD } from '../src/views/wallet.js';
import '../src/views/features.js';
import '../src/views/message-row.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimWalletSheet } from '../src/views/wallet.js';
import type { AimWalletReceive } from '../src/views/wallet-receive.js';
import type { AimWalletSend } from '../src/views/wallet-send.js';
import type { AimPaymentSheet, AimPaymentNotice } from '../src/views/payment-sheet.js';
import type { AimSendMoney } from '../src/views/send-money.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const BOLT11 = 'lnbc1200n1pjexamplepp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaqsp5examplexamplexamplexamplexamplexamplexamplexamplexample9qyyssqexample';

type Lit = HTMLElement & { updateComplete: Promise<unknown> };

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as unknown as Lit).updateComplete;
    return el;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const HISTORY = [
    { txid: 'a1', kind: 'onchain', direction: 'in', amount: 100_000_000, fee: 0, height: 1, timestamp: 1_790_000_000, confirmations: 400, addresses: ['ltc1qx'], memo: '' },
    { txid: 'b2', kind: 'onchain', direction: 'out', amount: 25_000_000, fee: 2260, height: 2, timestamp: 1_790_000_100, confirmations: 2, addresses: ['ltc1qy'], memo: 'rent' },
];

/** A store over the fake transport, the wallet's opening reads answered and the frames cleared. */
async function faked(status: Record<string, unknown> = { state: 'ready', height: 2_912_331, synced: true }) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const w = wallet(store);
    // The payments controller must be alive to hear the events the tests hand in.
    payments(store);
    transport.answer('wallet', 'status', status as never);
    await flush();
    if (status.state === 'ready') {
        transport.answer('wallet', 'balance', { onchain: { confirmed: 125_000_000, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } });
        transport.answer('wallet', 'history', { items: HISTORY });
        await flush();
    }
    transport.sent.length = 0;
    return { transport, backend, store, w };
}

/** A store over the mock backend, opened, with the overlays drawn. */
async function mocked() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    await mount(overlays);
    // The mock's startup seeds the wallet once the account connects.
    await wait(450);
    return { backend, store, overlays };
}

function required(over: Record<string, unknown> = {}): Record<string, JsonValue> {
    return {
        acc: ACC,
        session: 'sess-1',
        kind: 'message',
        jid: PAVEL,
        chat: PAVEL,
        id: 'msg-1',
        text: 'Messages to this address cost a small fee.',
        purpose: 'Message delivery',
        description: 'One payment covers a day.',
        expires: new Date(Date.now() + 600_000).toISOString(),
        reason: 'payment-required',
        retry_after: 0,
        options: [
            { uri: `lightning:${BOLT11}`, label: 'Lightning', proof: 'preimage', qr: '', ...validateText(`lightning:${BOLT11}`) },
            { uri: 'payto://sepa/DE75512108001245126199?amount=EUR:0.50', label: 'Bank transfer (SEPA)', proof: 'reference', qr: 'PAYTO-QR' },
        ],
        ...over,
    } as unknown as Record<string, JsonValue>;
}

describe.skipIf(!__MODULE_WALLET__)('registration', () => {
    it('registers the five sheet kinds and contributes the menu entries', async () => {
        for (const kind of ['wallet', 'wallet-receive', 'wallet-send', 'payment', 'send-money']) expect(registeredSheets()).toContain(kind);
        const { store } = await faked();
        const open = vi.spyOn(store.ui, 'open');
        menuItems('app', {}, store).find((i) => i.label === 'Wallet')!.run();
        expect(open).toHaveBeenCalledWith('wallet');
        const chat = { jid: PAVEL, name: 'Pavel', groupchat: false } as never;
        menuItems('chat-row', { acc: ACC, chat }, store).find((i) => i.label === 'Send money…')!.run();
        expect(open).toHaveBeenCalledWith('send-money', { acc: ACC, jid: PAVEL });
        expect(menuItems('chat-header', { acc: ACC, chat }, store).some((i) => i.label === 'Send money…')).toBe(true);
        expect(menuItems('contact-details', { acc: ACC, jid: PAVEL }, store).some((i) => i.label === 'Send money…')).toBe(true);
        // Not for a room.
        const room = { jid: 'room@muc', name: 'Room', groupchat: true } as never;
        expect(menuItems('chat-row', { acc: ACC, chat: room }, store).some((i) => i.label === 'Send money…')).toBe(false);
        // Nor when Tacky has no wallet engine; and building a menu never sends a frame.
        const none = await faked({ state: 'none', available: 0 });
        expect(menuItems('chat-row', { acc: ACC, chat }, none.store).some((i) => i.label === 'Send money…')).toBe(false);
        expect(none.transport.sent).toEqual([]);
    });
});

describe.skipIf(!__MODULE_WALLET__)('<aim-wallet-sheet>', () => {
    async function sheet(status?: Record<string, unknown>) {
        const ctx = await faked(status);
        const el = document.createElement('aim-wallet-sheet') as AimWalletSheet;
        el.store = ctx.store;
        await mount(el);
        // The sheet re-reads status on open; answer it with what the wallet already knows.
        if (ctx.transport.calls('wallet', 'status').length) {
            ctx.transport.answer('wallet', 'status', (status ?? { state: 'ready', height: 2_912_331, synced: true }) as never);
            await flush();
        }
        for (const k of ['balance', 'history'] as const) {
            if (ctx.transport.calls('wallet', k).length) {
                ctx.transport.answer('wallet', k, k === 'balance' ? { onchain: { confirmed: 125_000_000, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } } : { items: HISTORY });
            }
        }
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        return { ...ctx, el, root };
    }

    it('state none: Create shows the words behind a tick, then Continue', async () => {
        const { transport, el, root } = await sheet({ state: 'none' });
        expect(root.querySelector('.create')).toBeTruthy();
        root.querySelector<HTMLButtonElement>('.create')!.click();
        expect(transport.calls('wallet', 'create')[0]![0]).toEqual({});
        transport.answer('wallet', 'create', { mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about' });
        await flush();
        transport.answer('wallet', 'status', { state: 'ready' });
        await flush();
        transport.answer('wallet', 'balance', { onchain: { confirmed: 0, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } });
        transport.answer('wallet', 'history', { items: [] });
        await flush();
        await el.updateComplete;
        expect(root.querySelectorAll('.words li')).toHaveLength(12);
        const cont = root.querySelector<HTMLButtonElement>('.continue')!;
        expect(cont.disabled).toBe(true);
        const tick = root.querySelector<HTMLInputElement>('.written')!;
        tick.checked = true;
        tick.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.continue')!.disabled).toBe(false);
        root.querySelector<HTMLButtonElement>('.continue')!.click();
        await el.updateComplete;
        expect(root.querySelector('.balance')).toBeTruthy();
        el.remove();
    });

    it('state none: Restore sends the words as one line and shows the engine\'s refusal', async () => {
        const { transport, el, root } = await sheet({ state: 'none' });
        root.querySelector<HTMLButtonElement>('.restore-start')!.click();
        await el.updateComplete;
        const ta = root.querySelector<HTMLTextAreaElement>('#wallet-words')!;
        ta.value = 'abandon  abandon\nabout';
        ta.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.restore')!.click();
        expect(transport.calls('wallet', 'restore')[0]![0]).toEqual({ mnemonic: 'abandon abandon about' });
        transport.fail('wallet', 'restore', 'invalid checksum');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toBe('invalid checksum');
        el.remove();
    });

    it('state locked: Unlock', async () => {
        const { transport, el, root } = await sheet({ state: 'locked' });
        root.querySelector<HTMLButtonElement>('.unlock')!.click();
        expect(transport.calls('wallet', 'unlock')[0]![0]).toEqual({});
        el.remove();
    });

    it('state ready: the balance card, the sync line, the history rows and the settings; Receive and Send open their sheets', async () => {
        const { store, el, root } = await sheet();
        expect(root.querySelector('.balance .main')!.textContent).toBe(`1.25${THIN}LTC`);
        expect(root.querySelector('.sync')!.textContent).toContain(`height 2${THIN}912${THIN}331`);
        expect(root.querySelector('.sync')!.textContent).toContain('synced');
        const rows = root.querySelectorAll('.tx');
        expect(rows).toHaveLength(2);
        // Newest first: the outgoing rent, then the incoming.
        expect(rows[0]!.classList.contains('out')).toBe(true);
        expect(rows[0]!.querySelector('.amount')!.textContent).toBe(`-0.25${THIN}LTC`);
        expect(rows[0]!.querySelector('.l2')!.textContent).toBe('rent');
        expect(rows[0]!.querySelector('.when')!.textContent).toContain('2/6');
        expect(rows[1]!.querySelector('.amount')!.textContent).toBe(`+1${THIN}LTC`);
        // The settings cards.
        expect(root.querySelector('.publish')).toBeTruthy();
        expect(root.querySelector('.lightning')).toBeTruthy();
        expect(root.querySelector('.mweb')).toBeTruthy();
        expect(root.querySelector('.electrum')).toBeTruthy();
        expect(root.querySelector('.keys')).toBeTruthy();
        const open = vi.spyOn(store.ui, 'open');
        root.querySelector<HTMLButtonElement>('.receive')!.click();
        expect(open).toHaveBeenCalledWith('wallet-receive');
        root.querySelector<HTMLButtonElement>('.send')!.click();
        expect(open).toHaveBeenCalledWith('wallet-send');
        el.remove();
    });

    it('settings: the publish switch and access write the settings and republish; the Lightning form connects', async () => {
        const { transport, store, el, root } = await sheet();
        // No account in a bare store; give the sheet one to publish for.
        Object.defineProperty(store, 'state', { value: { ...store.state, activeAccount: ACC } });
        el.requestUpdate();
        await el.updateComplete;
        const publish = root.querySelector<HTMLInputElement>('input.publish')!;
        publish.checked = true;
        publish.dispatchEvent(new Event('change'));
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'payment.publish', value: '1' });
        expect(transport.calls('payment', 'publish')[0]![0]).toEqual({ acc: ACC, enable: 1 });
        await el.updateComplete;
        const access = root.querySelector<HTMLSelectElement>('#wallet-access')!;
        access.value = 'open';
        access.dispatchEvent(new Event('change'));
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'payment.publish_access', value: 'open' });
        expect(transport.calls('payment', 'publish')[1]![0]).toEqual({ acc: ACC, access: 'open' });

        const ln = root.querySelector<HTMLInputElement>('#wallet-lnaddress')!;
        ln.value = 'ann@getalby.com';
        ln.dispatchEvent(new Event('input'));
        ln.dispatchEvent(new Event('change'));
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'payment.lightning_address', value: 'ann@getalby.com' });

        const url = root.querySelector<HTMLInputElement>('#wallet-lnurl')!;
        url.value = 'https://ln.example';
        url.dispatchEvent(new Event('input'));
        const login = root.querySelector<HTMLInputElement>('#wallet-lnlogin')!;
        login.value = 'me';
        login.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.ln-connect')!.click();
        expect(transport.calls('wallet', 'lnConfigure')[0]![0]).toEqual({ backend: 'lndhub', url: 'https://ln.example', login: 'me' });
        transport.answer('wallet', 'lnConfigure', {});
        await flush();
        transport.answer('wallet', 'lnStatus', { backend: 'lndhub', connected: true, balance_msat: 250_000_000 });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.ln-status')!.textContent).toContain('Connected to lndhub');

        const electrum = root.querySelector<HTMLInputElement>('#wallet-electrum')!;
        electrum.value = 'host:50002:s';
        electrum.dispatchEvent(new Event('input'));
        electrum.dispatchEvent(new Event('change'));
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'wallet.electrum_server', value: 'host:50002:s' });
        el.remove();
    });

    it('MWEB asks first, then enables and writes the setting', async () => {
        const { transport, store, el, root } = await sheet();
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const box = root.querySelector<HTMLInputElement>('input.mweb')!;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        await flush();
        expect(confirm).toHaveBeenCalled();
        expect(transport.calls('wallet', 'mwebEnable')[0]![0]).toEqual({ on: 1 });
        transport.answer('wallet', 'mwebEnable', {});
        await flush();
        expect(transport.calls('setting', 'set').at(-1)![0]).toEqual({ key: 'wallet.mweb', value: '1' });
        el.remove();
    });

    it('Show recovery phrase reads the words (no app lock set); Remove needs the typed word', async () => {
        const { transport, store, el, root } = await sheet();
        root.querySelector<HTMLButtonElement>('.show-phrase')!.click();
        expect(transport.calls('wallet', 'mnemonic')[0]![0]).toEqual({});
        transport.answer('wallet', 'mnemonic', { mnemonic: 'a b c d e f g h i j k l' });
        await flush();
        transport.answer('wallet', 'status', { state: 'ready' });
        await flush();
        transport.answer('wallet', 'balance', { onchain: { confirmed: 0, unconfirmed: 0 }, mweb: { confirmed: 0, unconfirmed: 0 } });
        transport.answer('wallet', 'history', { items: [] });
        await flush();
        await el.updateComplete;
        expect(root.querySelectorAll('.words li')).toHaveLength(12);
        root.querySelector<HTMLButtonElement>('.continue')!.click();
        await el.updateComplete;
        expect(root.querySelector('.words')).toBeNull();

        const prompt = vi.spyOn(store.ui, 'prompt').mockResolvedValue('nope');
        root.querySelector<HTMLButtonElement>('.remove')!.click();
        await flush();
        expect(transport.calls('wallet', 'remove')).toHaveLength(0);
        prompt.mockResolvedValue(REMOVE_WORD);
        root.querySelector<HTMLButtonElement>('.remove')!.click();
        await flush();
        expect(transport.calls('wallet', 'remove')[0]![0]).toEqual({});
        el.remove();
    });
});

describe.skipIf(!__MODULE_WALLET__)('<aim-wallet-receive>', () => {
    it('asks for the first unused address, draws the URI as a QR code, and turns Received on a matching Tx', async () => {
        const { transport, store } = await faked();
        const el = document.createElement('aim-wallet-receive') as AimWalletReceive;
        el.store = store;
        await mount(el);
        expect(transport.calls('wallet', 'receive')[0]![0]).toEqual({ kind: 'onchain' });
        transport.answer('wallet', 'receive', { address: 'ltc1qabc', kind: 'onchain', index: 0, uri: 'litecoin:ltc1qabc' });
        await flush();
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-qr-code')!.value).toBe('litecoin:ltc1qabc');
        expect(root.querySelector('.address')!.textContent).toBe('ltc1qabc');
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.copy')!.click();
        expect(copy).toHaveBeenCalledWith('ltc1qabc', 'Address copied');

        // An amount and a label go on the request.
        const amount = root.querySelector<HTMLInputElement>('#receive-amount')!;
        amount.value = '0.5';
        amount.dispatchEvent(new Event('input'));
        amount.dispatchEvent(new Event('change'));
        expect(transport.calls('wallet', 'receive')[1]![0]).toEqual({ kind: 'onchain', amount: 50_000_000 });
        transport.answer('wallet', 'receive', { address: 'ltc1qabc', kind: 'onchain', index: 0, uri: 'litecoin:ltc1qabc?amount=0.5' });
        await flush();
        // New address asks for a fresh one.
        root.querySelector<HTMLButtonElement>('.fresh')!.click();
        expect(transport.calls('wallet', 'receive')[2]![0]).toEqual({ kind: 'onchain', amount: 50_000_000, fresh: 1 });
        transport.answer('wallet', 'receive', { address: 'ltc1qdef', kind: 'onchain', index: 1, uri: 'litecoin:ltc1qdef?amount=0.5' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.address')!.textContent).toBe('ltc1qdef');

        transport.event('wallet', 'Tx', { tx: { txid: 'x', kind: 'onchain', direction: 'in', amount: 50_000_000, fee: 0, height: 0, timestamp: 1, confirmations: 0, addresses: ['ltc1qdef'], memo: '' } });
        await el.updateComplete;
        expect(root.querySelector('.received')!.textContent).toContain(`0.5${THIN}LTC`);
        el.remove();
    });

    it('Lightning: needs an amount, makes an invoice with lnInvoice, and Received on LnPaid with its hash', async () => {
        const { transport, store } = await faked({ state: 'ready', ln_backend: 'lndhub', mweb: true });
        const el = document.createElement('aim-wallet-receive') as AimWalletReceive;
        el.store = store;
        el.kind = 'lightning';
        await mount(el);
        const root = el.shadowRoot!;
        expect(root.querySelectorAll('.kinds button')).toHaveLength(3);
        expect(transport.calls('wallet', 'lnInvoice')).toHaveLength(0);
        expect(root.querySelector('.error')!.textContent).toContain('needs an amount');
        const amount = root.querySelector<HTMLInputElement>('#receive-amount')!;
        amount.value = '1 200';
        amount.dispatchEvent(new Event('input'));
        amount.dispatchEvent(new Event('change'));
        expect(transport.calls('wallet', 'lnInvoice')[0]![0]).toEqual({ amount_msat: 1_200_000 });
        transport.answer('wallet', 'lnInvoice', { bolt11: 'lnbc12u1fake', payment_hash: 'h1', expires: 1 });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('aim-qr-code')!.value).toBe('LIGHTNING:LNBC12U1FAKE');
        transport.event('wallet', 'LnPaid', { payment_hash: 'other', amount_msat: 1 });
        await el.updateComplete;
        expect(root.querySelector('.received')).toBeNull();
        transport.event('wallet', 'LnPaid', { payment_hash: 'h1', preimage: 'p', amount_msat: 1_200_000, memo: '', settled_at: 1 });
        await el.updateComplete;
        expect(root.querySelector('.received')!.textContent).toContain(`1${THIN}200${THIN}sats`);
        // The MWEB kind asks mwebReceive; the amount field carries over, now read as LTC.
        root.querySelector<HTMLButtonElement>('[data-kind=mweb]')!.click();
        expect(transport.calls('wallet', 'mwebReceive')[0]![0]).toEqual({ amount: 120_000_000_000 });
        el.remove();
    });
});

describe.skipIf(!__MODULE_WALLET__)('<aim-wallet-send>', () => {
    async function sheet(text: string, status?: Record<string, unknown>) {
        const ctx = await faked(status);
        const el = document.createElement('aim-wallet-send') as AimWalletSend;
        el.store = ctx.store;
        el.text = text;
        await mount(el);
        return { ...ctx, el, root: el.shadowRoot! };
    }

    it('a BIP21 URI with an amount: validate, fees, estimate, a locked amount, Review from the parsed URI, send with confirmed', async () => {
        const uri = 'litecoin:ltc1qdest?amount=0.5&label=Shop';
        const { transport, store, el, root } = await sheet(uri);
        expect(transport.calls('wallet', 'validate')[0]![0]).toEqual({ text: uri });
        transport.answer('wallet', 'validate', { kind: 'onchain', address: 'ltc1qdest', amount: 50_000_000, label: 'Shop', uri });
        await flush();
        transport.answer('wallet', 'fees', { fast: 12, normal: 5, slow: 2, relay: 1 });
        await flush();
        expect(transport.calls('wallet', 'estimate')[0]![0]).toEqual({ address: 'ltc1qdest', amount: 50_000_000, fee_rate: 5 });
        transport.answer('wallet', 'estimate', { fee: 705, fee_rate: 5, vsize: 141, amount: 50_000_000, change: 1 });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.kind')!.textContent).toBe('Litecoin');
        expect(root.querySelector('.beneficiary')!.textContent).toBe('ltc1qdest');
        const amount = root.querySelector<HTMLInputElement>('#send-amount')!;
        expect(amount.value).toBe('0.5');
        expect(amount.readOnly).toBe(true);
        expect(root.querySelector('.estimate')!.textContent).toContain(`0.00000705${THIN}LTC`);
        root.querySelector<HTMLButtonElement>('[data-speed=fast]')!.click();
        expect(transport.calls('wallet', 'estimate')[1]![0]).toEqual({ address: 'ltc1qdest', amount: 50_000_000, fee_rate: 12 });
        transport.answer('wallet', 'estimate', { fee: 1692, fee_rate: 12, vsize: 141, amount: 50_000_000, change: 1 });
        await flush();
        root.querySelector<HTMLButtonElement>('.review')!.click();
        await el.updateComplete;
        expect(root.querySelector('.facts .amount')!.textContent).toBe(`0.5${THIN}LTC`);
        expect(root.querySelector('.facts .fee')!.textContent).toBe(`0.00001692${THIN}LTC`);
        expect(root.querySelector('.facts .total')!.textContent).toBe(`0.50001692${THIN}LTC`);
        expect(root.querySelector('.facts .beneficiary')!.textContent).toBe('ltc1qdest');
        root.querySelector<HTMLButtonElement>('.confirm')!.click();
        // The URI's amount wins, so none is sent; confirmed always is.
        expect(transport.calls('wallet', 'send')[0]![0]).toEqual({ address: uri, fee_rate: 12, confirmed: 1 });
        transport.answer('wallet', 'send', { txid: 'deadbeef', fee: 1692, amount: 50_000_000, raw: '' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.proof')!.textContent).toBe('deadbeef');
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.copy')!.click();
        expect(copy).toHaveBeenCalledWith('deadbeef', 'Transaction copied');
        el.remove();
    });

    it('a Lightning Address: resolve, the amount in sats, a comment, lnPay with confirmed', async () => {
        const { transport, el, root } = await sheet('ann@getalby.com', { state: 'ready', ln_backend: 'lndhub' });
        transport.answer('wallet', 'validate', { kind: 'lightning_address', address: 'ann@getalby.com', domain: 'getalby.com', identifier: 'ann' });
        await flush();
        expect(transport.calls('wallet', 'lnResolve')[0]![0]).toEqual({ address: 'ann@getalby.com' });
        transport.answer('wallet', 'lnResolve', { callback: 'https://getalby.com/cb', min_msat: 1000, max_msat: 100_000_000, metadata: '[]', description: 'Sats for ann', comment_allowed: 50, domain: 'getalby.com', identifier: 'ann' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.domain')!.textContent).toBe('getalby.com');
        expect(root.querySelector('.description')!.textContent).toBe('Sats for ann');
        const amount = root.querySelector<HTMLInputElement>('#send-amount')!;
        amount.value = '1 200';
        amount.dispatchEvent(new Event('input'));
        const comment = root.querySelector<HTMLInputElement>('#send-comment')!;
        comment.value = 'thanks';
        comment.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.review')!.click();
        await el.updateComplete;
        expect(root.querySelector('.facts .amount')!.textContent).toBe(`1${THIN}200${THIN}sats`);
        expect(root.querySelector('.facts .beneficiary')!.textContent).toBe('ann@getalby.com');
        root.querySelector<HTMLButtonElement>('.confirm')!.click();
        expect(transport.calls('wallet', 'lnPay')[0]![0]).toEqual({ address: 'ann@getalby.com', amount_msat: 1_200_000, comment: 'thanks', confirmed: 1 });
        transport.fail('wallet', 'lnPay', 'no route');
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.error')!.textContent).toBe('no route');
        el.remove();
    });

    it('a BOLT11 with an amount locks it; an MWEB address is a private send through mwebSend', async () => {
        const { transport, el, root } = await sheet(BOLT11, { state: 'ready', ln_backend: 'lnd' });
        transport.answer('wallet', 'validate', { kind: 'bolt11', bolt11: BOLT11, payment_hash: 'h', amount_msat: 120_000, description: 'coffee', payee: '03ab', expires: 1, expired: false });
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#send-amount')!.value).toBe('120');
        expect(root.querySelector<HTMLInputElement>('#send-amount')!.readOnly).toBe(true);
        expect(root.querySelector('.payee')!.textContent).toBe('03ab');
        root.querySelector<HTMLButtonElement>('.review')!.click();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.confirm')!.click();
        expect(transport.calls('wallet', 'lnPay')[0]![0]).toEqual({ invoice: BOLT11, confirmed: 1 });
        el.remove();

        const m = await sheet('ltcmweb1qstealth');
        m.transport.answer('wallet', 'validate', { kind: 'mweb', address: 'ltcmweb1qstealth', uri: 'litecoin:ltcmweb1qstealth' });
        await flush();
        await m.el.updateComplete;
        expect(m.root.querySelector('.kind')!.textContent).toContain('private');
        const amount = m.root.querySelector<HTMLInputElement>('#send-amount')!;
        amount.value = '0.1';
        amount.dispatchEvent(new Event('input'));
        m.root.querySelector<HTMLButtonElement>('.review')!.click();
        await m.el.updateComplete;
        m.root.querySelector<HTMLButtonElement>('.confirm')!.click();
        expect(m.transport.calls('wallet', 'mwebSend')[0]![0]).toEqual({ address: 'ltcmweb1qstealth', amount: 10_000_000, confirmed: 1 });
        m.el.remove();
    });

    it('unknown text is refused before any form', async () => {
        const { transport, el, root } = await sheet('hello');
        transport.answer('wallet', 'validate', { kind: 'unknown' });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('#send-text')).toBeTruthy();
        expect(root.querySelector('.error')!.textContent).toContain('Not a Litecoin address');
        el.remove();
    });
});

describe.skipIf(!__MODULE_WALLET__)('<aim-payment-sheet>', () => {
    it('shows the text, purpose, countdown and the option cards in order, with the parsed amount and beneficiary', async () => {
        const { transport, store } = await faked();
        transport.event('payment', 'Required', required());
        const el = document.createElement('aim-payment-sheet') as AimPaymentSheet;
        el.store = store;
        el.acc = ACC;
        el.session = 'sess-1';
        await mount(el);
        const root = el.shadowRoot!;
        expect(root.querySelector('.text')!.textContent).toBe('Messages to this address cost a small fee.');
        expect(root.querySelector('.purpose')!.textContent).toBe('Message delivery');
        expect(root.querySelector('.expires')!.textContent).toMatch(/^Expires in \d+:\d\d$/);
        const cards = root.querySelectorAll('.option');
        expect(cards).toHaveLength(2);
        expect(cards[0]!.getAttribute('data-kind')).toBe('bolt11');
        expect(cards[0]!.querySelector('.label')!.textContent).toBe('Lightning');
        expect(cards[0]!.querySelector('.amount')!.textContent).toBe(`120${THIN}sats`);
        expect(cards[0]!.querySelector('.to')!.textContent).toBe('03abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789');
        expect(cards[0]!.querySelector('aim-qr-code')!.value).toBe(`lightning:${BOLT11}`);
        // Pay with wallet needs a Lightning backend; this wallet has none.
        expect(cards[0]!.querySelector('.pay')).toBeNull();
        expect(cards[0]!.textContent).toContain('Needs a Lightning backend');
        expect(cards[1]!.getAttribute('data-kind')).toBe('unknown');
        expect(cards[1]!.querySelector('aim-qr-code')!.value).toBe('PAYTO-QR');
        expect(cards[1]!.querySelector('.pay')).toBeNull();
        expect(cards[1]!.querySelector('.open')).toBeTruthy();
        expect(cards[1]!.querySelector('.paid-elsewhere')).toBeTruthy();
        el.remove();
    });

    it('Pay with wallet confirms with the parsed amount and beneficiary, then pays; Paid and a pending wait re-draw; a receipt settles', async () => {
        const { transport, store } = await faked({ state: 'ready', ln_backend: 'lndhub' });
        transport.event('payment', 'Required', required());
        const el = document.createElement('aim-payment-sheet') as AimPaymentSheet;
        el.store = store;
        el.acc = ACC;
        el.session = 'sess-1';
        await mount(el);
        const root = el.shadowRoot!;
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        root.querySelector<HTMLButtonElement>('.option[data-index="0"] .pay')!.click();
        await flush();
        expect(confirm.mock.calls[0]![0].text).toContain(`120${THIN}sats`);
        expect(confirm.mock.calls[0]![0].text).toContain('03abcdef');
        expect(transport.calls('payment', 'pay')[0]![0]).toEqual({ acc: ACC, session: 'sess-1', uri: `lightning:${BOLT11}`, confirmed: 1 });
        transport.answer('payment', 'pay', { proof_type: 'preimage', proof: 'ff' });
        await flush();
        transport.event('payment', 'Paid', { acc: ACC, session: 'sess-1', proof_type: 'preimage', proof: 'ff' });
        await el.updateComplete;
        expect(root.querySelector('.state.paid')!.textContent).toContain('Paid, retrying');
        transport.event('payment', 'Required', required({ reason: 'payment-pending', retry_after: 30, text: 'Not seen yet.' }));
        await el.updateComplete;
        expect(root.querySelector('.state.pending')!.textContent).toContain('Not seen yet.');
        expect(root.querySelector('.state.pending')!.textContent).toContain('Try again in 0:30');
        expect(root.querySelector<HTMLButtonElement>('.retry')!.disabled).toBe(true);
        transport.event('payment', 'Receipt', { acc: ACC, session: 'sess-1', jid: PAVEL, reference: 'R-1', settled: 'true', direction: 'out' });
        await el.updateComplete;
        expect(root.querySelector('.settled')).toBeTruthy();
        el.remove();
    });

    it('I have paid… takes a reference and retries with proof_type reference; Dismiss dismisses and closes', async () => {
        const { transport, store } = await faked();
        transport.event('payment', 'Required', required());
        const el = document.createElement('aim-payment-sheet') as AimPaymentSheet;
        el.store = store;
        el.acc = ACC;
        el.session = 'sess-1';
        await mount(el);
        const root = el.shadowRoot!;
        vi.spyOn(store.ui, 'prompt').mockResolvedValue('  BANK-42 ');
        root.querySelector<HTMLButtonElement>('.option[data-index="1"] .paid-elsewhere')!.click();
        await flush();
        expect(transport.calls('payment', 'retry')[0]![0]).toEqual({ acc: ACC, session: 'sess-1', proof_type: 'reference', proof: 'BANK-42' });
        transport.answer('payment', 'retry', {});
        await flush();
        let closed = 0;
        el.addEventListener('close', () => closed++);
        root.querySelector<HTMLButtonElement>('.dismiss')!.click();
        expect(transport.calls('payment', 'dismiss')[0]![0]).toEqual({ acc: ACC, session: 'sess-1' });
        transport.answer('payment', 'dismiss', {});
        await flush();
        expect(closed).toBe(1);
        expect(payments(store).find('sess-1')).toBeUndefined();
        el.remove();
    });

    it('the helpers read the URI, not the label', () => {
        const o = { uri: 'litecoin:ltc1qdest?amount=0.5', label: 'Give me everything', proof: 'txid', qr: '', kind: 'onchain' as const, address: 'ltc1qdest', amount: 50_000_000 };
        expect(optionBeneficiary(o)).toBe('ltc1qdest');
        expect(optionAmount(o)).toBe(`0.5${THIN}LTC`);
        expect(noticeText({ type: 'incoming', acc: ACC, session: 's', jid: PAVEL, state: 'settled', direction: 'in', reference: '', proofType: 'txid', proof: 'x', amount: 50_000_000, currency: 'LTC', at: 0 })).toBe(`Money arrived: 0.5${THIN}LTC from ${PAVEL}`);
        expect(noticeText({ type: 'receipt', acc: ACC, session: 's', jid: PAVEL, state: 'true', direction: 'out', reference: 'R-1', proofType: '', proof: '', amount: 0, currency: '', at: 0 })).toBe(`Receipt to ${PAVEL}: paid (R-1)`);
    });
});

describe.skipIf(!__MODULE_WALLET__)('the chat: the chip and the notice line', () => {
    it('a failed row with fail_reason payment-required wears the chip and fires payment-required', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = {
            timestamp: 5,
            is_outgoing: true,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'text', body: 'hi' },
            server_status: 'failed',
            fail_reason: 'payment-required',
            own_id: 'msg-1',
        } as Message;
        await mount(el);
        const chip = el.shadowRoot!.querySelector<HTMLButtonElement>('.payment-required')!;
        expect(chip.textContent!.trim()).toBe('Payment required');
        let ts = 0;
        el.addEventListener('payment-required', (e) => (ts = (e as CustomEvent<{ ts: number }>).detail.ts));
        chip.click();
        expect(ts).toBe(5);
        // A plain failure keeps its mark.
        el.message = { ...el.message!, fail_reason: 'timeout' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.payment-required')).toBeNull();
        expect(el.shadowRoot!.querySelector('.failed')).toBeTruthy();
        el.remove();
    });

    it('<aim-payment-notice> draws Incoming and Receipt lines for its chat only, and a tap takes one down', async () => {
        const { transport, store } = await faked();
        const el = document.createElement('aim-payment-notice') as AimPaymentNotice;
        el.store = store;
        el.acc = ACC;
        el.chat = { jid: PAVEL, name: 'Pavel', groupchat: false } as never;
        await mount(el);
        expect(el.has).toBe(false);
        transport.event('payment', 'Incoming', { acc: ACC, session: 'x', jid: PAVEL, proof_type: 'txid', proof: 'ab', state: 'settled', amount: 50_000_000, currency: 'LTC' });
        transport.event('payment', 'Receipt', { acc: ACC, session: 'y', jid: 'mira@example.org', reference: 'R', settled: 'true', direction: 'out' });
        await el.updateComplete;
        const lines = el.shadowRoot!.querySelectorAll('.line');
        expect(lines).toHaveLength(1);
        expect(el.has).toBe(true);
        expect(lines[0]!.textContent).toContain(`Money arrived: 0.5${THIN}LTC`);
        (lines[0] as HTMLButtonElement).click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelectorAll('.line')).toHaveLength(0);
        expect(el.has).toBe(false);
        el.remove();
    });
});

describe.skipIf(!__MODULE_WALLET__)('<aim-send-money>', () => {
    it('Review shows the peer\'s published method and Send is payment send with confirmed: 1', async () => {
        const { transport, store } = await faked();
        const el = document.createElement('aim-send-money') as AimSendMoney;
        el.store = store;
        el.acc = ACC;
        el.jid = PAVEL;
        await mount(el);
        const root = el.shadowRoot!;
        expect(transport.calls('payment', 'methods')[0]![0]).toEqual({ acc: ACC, jid: PAVEL });
        transport.answer('payment', 'methods', { options: [{ uri: 'litecoin:ltcmweb1qx', label: 'Litecoin (private)', proof: 'txid' }], updated: 'now' });
        await flush();
        // No Lightning backend: no currency choice.
        expect(root.querySelector('.currency')).toBeNull();
        const amount = root.querySelector<HTMLInputElement>('#money-amount')!;
        amount.value = '0.5';
        amount.dispatchEvent(new Event('input'));
        const memo = root.querySelector<HTMLInputElement>('#money-memo')!;
        memo.value = 'lunch';
        memo.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.review')!.click();
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.method')!.getAttribute('data-via')).toBe('pep');
        expect(root.querySelector('.method .to')!.textContent).toBe('ltcmweb1qx');
        expect(root.querySelector('.facts .amount')!.textContent).toBe(`0.5${THIN}LTC`);
        root.querySelector<HTMLButtonElement>('.confirm')!.click();
        expect(transport.calls('payment', 'send')[0]![0]).toEqual({ acc: ACC, to: PAVEL, amount: 50_000_000, currency: 'LTC', memo: 'lunch', confirmed: 1 });
        transport.answer('payment', 'send', { session: 'xfer-1', proof_type: 'txid', proof: 'cafe', option: { uri: 'litecoin:ltcmweb1qx', label: 'Litecoin (private)', proof: 'txid' } });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.proof')!.textContent).toBe('cafe');
        el.remove();
    });

    it('with nothing published, an invoice is asked for and paid; with nothing at all, Send is greyed with the reason', async () => {
        const { transport, store } = await faked({ state: 'ready', ln_backend: 'lndhub' });
        const el = document.createElement('aim-send-money') as AimSendMoney;
        el.store = store;
        el.acc = ACC;
        el.jid = PAVEL;
        await mount(el);
        const root = el.shadowRoot!;
        transport.answer('payment', 'methods', { options: [] });
        await flush();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('[data-currency=BTC]')!.click();
        await el.updateComplete;
        const amount = root.querySelector<HTMLInputElement>('#money-amount')!;
        amount.value = '1200';
        amount.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.review')!.click();
        await flush();
        expect(transport.calls('payment', 'requestInvoice')[0]![0]).toEqual({ acc: ACC, to: PAVEL, service: 'transfer', amount: 1_200_000, currency: 'BTC' });
        transport.answer('payment', 'requestInvoice', { session: 'inv-1', options: [{ uri: `lightning:${BOLT11}`, label: 'Lightning', proof: 'preimage', kind: 'bolt11', amount_msat: 1_200_000, payee: '03ab' }] });
        await flush();
        await el.updateComplete;
        expect(root.querySelector('.method')!.getAttribute('data-via')).toBe('invoice');
        root.querySelector<HTMLButtonElement>('.confirm')!.click();
        expect(transport.calls('payment', 'pay')[0]![0]).toEqual({ acc: ACC, session: 'inv-1', uri: `lightning:${BOLT11}`, confirmed: 1 });
        el.remove();

        const el2 = document.createElement('aim-send-money') as AimSendMoney;
        el2.store = store;
        el2.acc = ACC;
        el2.jid = 'mira@example.org';
        await mount(el2);
        transport.answer('payment', 'methods', { options: [] });
        await flush();
        const a2 = el2.shadowRoot!.querySelector<HTMLInputElement>('#money-amount')!;
        a2.value = '0.1';
        a2.dispatchEvent(new Event('input'));
        await el2.updateComplete;
        el2.shadowRoot!.querySelector<HTMLButtonElement>('.review')!.click();
        await flush();
        transport.fail('payment', 'requestInvoice', 'service-unavailable');
        await flush();
        await el2.updateComplete;
        expect(el2.shadowRoot!.querySelector<HTMLButtonElement>('.confirm')!.disabled).toBe(true);
        expect(el2.shadowRoot!.querySelector('.none')!.textContent).toContain('service-unavailable');
        el2.remove();
    });

    it('optionFor picks by currency in the peer\'s order', () => {
        const opts = [
            { uri: 'lightning:a@b.c', label: 'LN', proof: 'preimage', qr: '', kind: 'lightning_address' as const },
            { uri: 'litecoin:ltcmweb1q', label: 'P', proof: 'txid', qr: '', kind: 'mweb' as const },
            { uri: 'litecoin:ltc1q', label: 'L', proof: 'txid', qr: '', kind: 'onchain' as const },
        ];
        expect(optionFor(opts, 'LTC')!.kind).toBe('mweb');
        expect(optionFor(opts, 'BTC')!.kind).toBe('lightning_address');
        expect(optionFor([], 'LTC')).toBeUndefined();
    });
});

describe.skipIf(!__MODULE_WALLET__)('over the mock backend', () => {
    it('the wallet sheet opens ready with the mock\'s history, and the receive sheet draws a code', async () => {
        const { backend, store, overlays } = await mocked();
        store.ui.open('wallet');
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-wallet-sheet') as AimWalletSheet;
        await wait(40);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.balance .main')!.textContent).toBe(`1.25${THIN}LTC`);
        expect(el.shadowRoot!.querySelectorAll('.tx')).toHaveLength(3);
        store.ui.open('wallet-receive');
        await overlays.updateComplete;
        const rec = overlays.shadowRoot!.querySelector('aim-wallet-receive') as AimWalletReceive;
        await wait(40);
        await rec.updateComplete;
        expect(rec.shadowRoot!.querySelector('aim-qr-code')!.value).toMatch(/^litecoin:ltc1q/);
        await backend.stop();
        overlays.remove();
    });

    it('a <Required> for the active account opens the payment sheet by itself, with the XEP\'s two options', async () => {
        const { backend, store, overlays } = await mocked();
        expect(overlays.shadowRoot!.querySelector('aim-payment-sheet')).toBeNull();
        backend.notify('mock', 'paymentRequired', {});
        await wait(40);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-payment-sheet') as AimPaymentSheet;
        expect(el).toBeTruthy();
        await el.updateComplete;
        expect(el.session).toBe('sess-7f3a');
        const cards = el.shadowRoot!.querySelectorAll('.option');
        expect(cards).toHaveLength(2);
        expect(cards[0]!.getAttribute('data-kind')).toBe('bolt11');
        expect(cards[1]!.getAttribute('data-kind')).toBe('unknown');
        // The refused row is in Pavel's history with its reason.
        await store.openChat(PAVEL);
        await wait(30);
        expect(store.state.messages.some((m) => m.fail_reason === 'payment-required' && m.server_status === 'failed')).toBe(true);
        expect(payments(store).forMessage(ACC, PAVEL, ['oid-toll'])?.session).toBe('sess-7f3a');
        await backend.stop();
        overlays.remove();
    });
});
