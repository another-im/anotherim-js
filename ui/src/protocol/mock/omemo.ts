import type { JsonValue } from '../frames.js';
import type { OmemoTrust } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * OMEMO trust (F1): the device lists, blind trust, and this device's own key.
 *
 * The account's own list includes this device, as `omemo trust_list` does for
 * the account's own JID -- the client is the one that leaves it out, once
 * `device_id` has said which it is.
 */

/** This device, in every mock account. */
const OWN_DEVICE = 4242;
const OWN_FINGERPRINT = '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd';

function seed(acc: string, jid: string): OmemoTrust[] {
    if (jid === acc) {
        return [
            { device: OWN_DEVICE, active: true, trust: 'trusted', fingerprint: OWN_FINGERPRINT, label: '' },
            {
                device: 771001,
                active: true,
                trust: 'undecided',
                fingerprint: '05aa11bb22cc33dd44ee55ff66007711882299aa33bb44cc55dd66ee77ff8800',
                label: 'another.im (Qt)',
            },
            {
                device: 771002,
                active: false,
                trust: 'trusted',
                fingerprint: '0512345678123456781234567812345678123456781234567812345678123456',
            },
        ];
    }
    return [
        {
            device: 1837462,
            active: true,
            trust: 'trusted',
            fingerprint: '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f',
            label: 'Conversations on the phone',
        },
        {
            device: 993311,
            active: true,
            trust: 'undecided',
            fingerprint: '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211',
        },
        {
            device: 550033,
            active: true,
            trust: 'compromised',
            fingerprint: '0500112233445566778899aabbccddeeff00112233445566778899aabbccddee',
        },
    ];
}

function lists(ctx: MockContext): Map<string, OmemoTrust[]> {
    let m = ctx.state.get('omemo-trust') as Map<string, OmemoTrust[]> | undefined;
    if (!m) ctx.state.set('omemo-trust', (m = new Map()));
    return m;
}

function listFor(ctx: MockContext, jid: string): OmemoTrust[] {
    const key = `${ctx.acc}\n${jid}`;
    let rows = lists(ctx).get(key);
    if (!rows) lists(ctx).set(key, (rows = seed(ctx.acc, jid)));
    return rows;
}

mockHandler('omemo.trust_list', (_args, ctx) => listFor(ctx, ctx.jid) as unknown as JsonValue);

mockHandler('omemo.own_fingerprint', () => OWN_FINGERPRINT);

mockHandler('omemo.device_id', () => OWN_DEVICE);

mockHandler('omemo.blind_trust', (_args, ctx) => (ctx.state.get(`blind:${ctx.acc}`) as boolean | undefined) ?? true);

mockHandler('omemo.set_blind_trust', (args, ctx) => {
    const on = args.value === 1 || args.value === true || args.value === '1';
    ctx.state.set(`blind:${ctx.acc}`, on);
    ctx.emit('omemo', 'BlindTrust', { acc: ctx.acc, value: on });
    return on;
});

// Renaming this device republishes the list with the new label; the account's
// own trust list follows, as it does for real.
mockHandler('omemo.set_device_label', (args, ctx) => {
    const rows = listFor(ctx, ctx.acc);
    for (const r of rows) if (r.device === OWN_DEVICE) r.label = String(args.label ?? '');
    ctx.emit('omemo', 'TrustList', {
        acc: ctx.acc,
        jid: ctx.acc,
        trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue,
    });
    return null;
});

/** One device's verdict; the list comes back whole, as `<TrustList>`. */
mockHandler('omemo.trust', (args, ctx) => {
    const state = String(args.state ?? '');
    if (!['trusted', 'untrusted', 'undecided'].includes(state)) throw new Error(`bad trust state "${state}"`);
    const rows = listFor(ctx, ctx.jid);
    const row = rows.find((r) => r.device === Number(args.device));
    if (!row || row.trust === 'compromised') return;
    row.trust = state;
    ctx.emit('omemo', 'TrustList', {
        acc: ctx.acc,
        jid: ctx.jid,
        trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue,
    });
});
