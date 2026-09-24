import { describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { PaymentsController, countdown, kindOfUri, payable, payments, secondsUntil } from '../src/state/payments.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { fakeBackend } from './fake-transport.js';

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

const BOLT11 = 'lnbc1200n1pjexample';

/** The XEP's example invoice as Tacky's `<Required>` carries it, with the validate fields on each option. */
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
        expires: '2026-09-24T12:00:00Z',
        reason: 'payment-required',
        retry_after: 0,
        options: [
            { uri: `lightning:${BOLT11}`, label: 'Lightning', proof: 'preimage', qr: '', kind: 'bolt11', bolt11: BOLT11, amount_msat: 120_000, payee: '03ab', description: 'coffee', expired: false },
            { uri: 'payto://sepa/DE75512108001245126199?amount=EUR:0.50', label: 'SEPA', proof: 'reference', qr: 'PAYTO-QR' },
        ],
        ...over,
    } as unknown as Record<string, JsonValue>;
}

async function controller() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const p = payments(store);
    expect(p).toBeInstanceOf(PaymentsController);
    expect(store.feature('payments', () => null)).toBe(p);
    return { transport, backend, store, p };
}

describe('helpers', () => {
    it('guesses an option\'s kind from its scheme and says what the wallet can pay', () => {
        expect(kindOfUri('litecoin:ltc1qabc')).toBe('onchain');
        expect(kindOfUri('litecoin:ltcmweb1qabc')).toBe('mweb');
        expect(kindOfUri('LIGHTNING:LNBC1…')).toBe('bolt11');
        expect(kindOfUri('lightning:lnurl1…')).toBe('lnurl');
        expect(kindOfUri('lightning:ann@getalby.com')).toBe('lightning_address');
        expect(kindOfUri('payto://sepa/DE…')).toBe('unknown');
        expect(payable({ kind: 'onchain' })).toBe(true);
        expect(payable({ kind: 'unknown' })).toBe(false);
    });

    it('counts down to an XEP-0082 expiry', () => {
        const now = Date.parse('2026-09-24T11:58:30Z');
        expect(secondsUntil('2026-09-24T12:00:00Z', now)).toBe(90);
        expect(secondsUntil('2026-09-24T11:00:00Z', now)).toBe(0);
        expect(secondsUntil('', now)).toBe(-1);
        expect(secondsUntil('nonsense', now)).toBe(-1);
        expect(countdown(90)).toBe('1:30');
        expect(countdown(3661)).toBe('1:01:01');
        expect(countdown(0)).toBe('0:00');
    });
});

describe('PaymentsController: events', () => {
    it('a <Required> becomes a row, in either spelling, with its options parsed and the kind guessed when absent', async () => {
        const { transport, p } = await controller();
        const seen: string[] = [];
        p.onRequired((r) => seen.push(r.session));
        transport.event('payment', 'Required', required());
        expect(seen).toEqual(['sess-1']);
        const row = p.find('sess-1')!;
        expect(row).toMatchObject({ acc: ACC, kind: 'message', jid: PAVEL, chat: PAVEL, id: 'msg-1', reason: 'payment-required', retryAfter: 0 });
        expect(row.options).toHaveLength(2);
        expect(row.options[0]).toMatchObject({ kind: 'bolt11', amount_msat: 120_000, proof: 'preimage', label: 'Lightning' });
        expect(row.options[1]).toMatchObject({ kind: 'unknown', proof: 'reference', qr: 'PAYTO-QR' });
        expect(p.rowsFor(ACC, PAVEL)).toHaveLength(1);
        expect(p.rowsFor(ACC, 'mira@example.org')).toHaveLength(0);
        expect(p.forMessage(ACC, PAVEL, ['msg-1'])?.session).toBe('sess-1');
        expect(p.forMessage(ACC, PAVEL, ['other'])?.session).toBe('sess-1');
        transport.event('payment', '<Required>', required({ session: 'sess-2', id: 'msg-2' }));
        expect(p.rows.map((r) => r.session)).toEqual(['sess-2', 'sess-1']);
        expect(p.forMessage(ACC, PAVEL, ['msg-1'])?.session).toBe('sess-1');
    });

    it('a second <Required> for the session replaces the row and keeps the proof: the payment-pending wait', async () => {
        const { transport, p } = await controller();
        transport.event('payment', 'Required', required());
        transport.event('payment', 'Paid', { acc: ACC, session: 'sess-1', proof_type: 'preimage', proof: 'ff00' });
        expect(p.find('sess-1')!.paid).toEqual({ proof_type: 'preimage', proof: 'ff00' });
        expect(p.feed[0]).toMatchObject({ type: 'paid', session: 'sess-1', proofType: 'preimage' });
        transport.event('payment', 'Required', required({ reason: 'payment-pending', retry_after: 30, text: 'Not seen yet.' }));
        const row = p.find('sess-1')!;
        expect(row.reason).toBe('payment-pending');
        expect(row.retryAfter).toBe(30);
        expect(row.paid).toEqual({ proof_type: 'preimage', proof: 'ff00' });
        expect(p.rows).toHaveLength(1);
    });

    it('a <Receipt> drops the row and lands in the feed; <Incoming> updates one line per session; <Methods> is kept per JID', async () => {
        const { transport, p } = await controller();
        const notices: string[] = [];
        p.onNotice((n) => notices.push(`${n.type}:${n.state}`));
        transport.event('payment', 'Required', required());
        transport.event('payment', 'Receipt', { acc: ACC, session: 'sess-1', jid: PAVEL, reference: 'R-1', settled: 'true', direction: 'out' });
        expect(p.find('sess-1')).toBeUndefined();
        expect(p.noticesFor(ACC, PAVEL)[0]).toMatchObject({ type: 'receipt', reference: 'R-1', direction: 'out', state: 'true' });

        transport.event('payment', 'Incoming', { acc: ACC, session: 'x-9', jid: PAVEL, proof_type: 'txid', proof: 'ab', state: 'pending', amount: 50_000_000, currency: 'LTC' });
        transport.event('payment', 'Incoming', { acc: ACC, session: 'x-9', jid: PAVEL, proof_type: 'txid', proof: 'ab', state: 'settled', amount: 50_000_000, currency: 'LTC' });
        const incoming = p.noticesFor(ACC, PAVEL).filter((n) => n.type === 'incoming');
        expect(incoming).toHaveLength(1);
        expect(incoming[0]).toMatchObject({ state: 'settled', amount: 50_000_000, currency: 'LTC', direction: 'in' });
        expect(notices).toEqual(['receipt:true', 'incoming:pending', 'incoming:settled']);
        p.dismissNotice(incoming[0]!);
        expect(p.noticesFor(ACC, PAVEL)).toHaveLength(1);

        transport.event('payment', 'Methods', { acc: ACC, jid: PAVEL, options: [{ uri: 'litecoin:ltcmweb1qx', label: 'Litecoin (private)', proof: 'txid' }], updated: '2026-09-24T05:00:00Z' });
        expect(p.methodsOf(PAVEL)).toEqual({ options: [expect.objectContaining({ kind: 'mweb', uri: 'litecoin:ltcmweb1qx' })], updated: '2026-09-24T05:00:00Z' });
    });
});

describe('PaymentsController: the frames of WALLET.md §3.3', () => {
    it('list replaces the account\'s rows and reads `received` in seconds', async () => {
        const { transport, p } = await controller();
        transport.event('payment', 'Required', required({ session: 'stale' }));
        const done = p.list(ACC);
        expect(transport.calls('payment', 'list')[0]![0]).toEqual({ acc: ACC });
        transport.answer('payment', 'list', [required({ session: 'fresh', received: 1_790_000_000 })] as never);
        await done;
        expect(p.rows.map((r) => r.session)).toEqual(['fresh']);
        expect(p.find('fresh')!.received).toBe(1_790_000_000_000);
    });

    it('pay carries confirmed: 1 and keeps the proof; retry, dismiss are plain', async () => {
        const { transport, p } = await controller();
        transport.event('payment', 'Required', required());
        const paid = p.pay(ACC, 'sess-1', `lightning:${BOLT11}`);
        expect(transport.calls('payment', 'pay')[0]![0]).toEqual({ acc: ACC, session: 'sess-1', uri: `lightning:${BOLT11}`, confirmed: 1 });
        transport.answer('payment', 'pay', { proof_type: 'preimage', proof: 'ff00', payment_hash: 'h', preimage: 'ff00' });
        expect(await paid).toMatchObject({ proof_type: 'preimage', proof: 'ff00' });
        expect(p.find('sess-1')!.paid).toEqual({ proof_type: 'preimage', proof: 'ff00' });

        void p.pay(ACC, 'sess-1', 'lightning:ann@getalby.com', { amount_msat: 1000, comment: 'hi' });
        expect(transport.calls('payment', 'pay')[1]![0]).toEqual({ acc: ACC, session: 'sess-1', uri: 'lightning:ann@getalby.com', amount_msat: 1000, comment: 'hi', confirmed: 1 });

        const retried = p.retry(ACC, 'sess-1', 'reference', 'BANK-42');
        expect(transport.calls('payment', 'retry')[0]![0]).toEqual({ acc: ACC, session: 'sess-1', proof_type: 'reference', proof: 'BANK-42' });
        transport.answer('payment', 'retry', {});
        await retried;
        expect(p.find('sess-1')!.paid).toEqual({ proof_type: 'reference', proof: 'BANK-42' });

        const dismissed = p.dismiss(ACC, 'sess-1');
        expect(transport.calls('payment', 'dismiss')[0]![0]).toEqual({ acc: ACC, session: 'sess-1' });
        transport.answer('payment', 'dismiss', {});
        await dismissed;
        expect(p.find('sess-1')).toBeUndefined();
    });

    it('a refused pay surfaces the backend\'s words and marks nothing paid', async () => {
        const { transport, p } = await controller();
        transport.event('payment', 'Required', required());
        const paid = p.pay(ACC, 'sess-1', `lightning:${BOLT11}`);
        transport.fail('payment', 'pay', 'insufficient balance');
        await expect(paid).rejects.toThrow('insufficient balance');
        expect(p.find('sess-1')!.paid).toBeUndefined();
    });

    it('requestInvoice adds the answer as an iq-request row; methods, publish, receipts carry their args', async () => {
        const { transport, p } = await controller();
        const req = p.requestInvoice(ACC, `${PAVEL}/phone`, 'transfer', { amount: 50_000_000, currency: 'LTC', memo: 'lunch' });
        expect(transport.calls('payment', 'requestInvoice')[0]![0]).toEqual({ acc: ACC, to: `${PAVEL}/phone`, service: 'transfer', amount: 50_000_000, currency: 'LTC', memo: 'lunch' });
        transport.answer('payment', 'requestInvoice', {
            session: 'inv-1',
            expires: '2026-09-24T12:30:00Z',
            purpose: 'lunch',
            options: [{ uri: 'litecoin:ltc1qfresh?amount=0.5', label: 'Litecoin', proof: 'txid', qr: '', kind: 'onchain', address: 'ltc1qfresh', amount: 50_000_000 }],
        });
        const row = await req;
        expect(row).toMatchObject({ session: 'inv-1', kind: 'iq-request', jid: `${PAVEL}/phone`, purpose: 'lunch' });
        expect(p.find('inv-1')).toBe(row);
        void p.requestInvoice(ACC, 'shop.example', 'premium', { target: 'room@muc' });
        expect(transport.calls('payment', 'requestInvoice')[1]![0]).toEqual({ acc: ACC, to: 'shop.example', service: 'premium', target: 'room@muc' });

        const m = p.methods(ACC, PAVEL);
        expect(transport.calls('payment', 'methods')[0]![0]).toEqual({ acc: ACC, jid: PAVEL });
        transport.answer('payment', 'methods', { options: [] });
        expect(await m).toEqual({ options: [], updated: '' });
        expect(p.methodsOf(PAVEL)!.options).toEqual([]);

        void p.publish(ACC, { enable: true, access: 'open' });
        expect(transport.calls('payment', 'publish')[0]![0]).toEqual({ acc: ACC, enable: 1, access: 'open' });
        void p.publish(ACC, { enable: false });
        expect(transport.calls('payment', 'publish')[1]![0]).toEqual({ acc: ACC, enable: 0 });
        void p.publish(ACC);
        expect(transport.calls('payment', 'publish')[2]![0]).toEqual({ acc: ACC });

        const r = p.receipts(ACC, 20);
        expect(transport.calls('payment', 'receipts')[0]![0]).toEqual({ acc: ACC, limit: 20 });
        transport.answer('payment', 'receipts', [{ session: 's', jid: PAVEL, reference: 'R', settled: 'true', direction: 'out' }]);
        expect(await r).toHaveLength(1);
        void p.receipts(ACC);
        expect(transport.calls('payment', 'receipts')[1]![0]).toEqual({ acc: ACC });
    });

    it('send carries amount, currency, memo and confirmed: 1, and answers the session, proof and option', async () => {
        const { transport, p } = await controller();
        const sent = p.send(ACC, PAVEL, 50_000_000, 'LTC', 'lunch');
        expect(transport.calls('payment', 'send')[0]![0]).toEqual({ acc: ACC, to: PAVEL, amount: 50_000_000, currency: 'LTC', memo: 'lunch', confirmed: 1 });
        transport.answer('payment', 'send', {
            session: 'xfer-1',
            proof_type: 'txid',
            proof: 'aa'.repeat(32),
            option: { uri: 'litecoin:ltcmweb1qx', label: 'Litecoin (private)', proof: 'txid' },
        });
        const r = await sent;
        expect(r).toMatchObject({ session: 'xfer-1', proof_type: 'txid', proof: 'aa'.repeat(32) });
        expect(r.option.kind).toBe('mweb');
        void p.send(ACC, PAVEL, 1_200_000, 'BTC');
        expect(transport.calls('payment', 'send')[1]![0]).toEqual({ acc: ACC, to: PAVEL, amount: 1_200_000, currency: 'BTC', confirmed: 1 });
    });
});
