import type { JsonValue } from '../frames.js';
import type { Message, OmemoTrust } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';
import { OWN_PHONE } from './sessions.js';

/*
 * OMEMO trust (F1): the device lists, blind trust, and this device's own key.
 *
 * The account's own list includes this device, as `omemo trust_list` does for
 * the account's own JID -- the client is the one that leaves it out, once
 * `device_id` has said which it is.
 */

/**
 * Whether a mock contact announces an OMEMO device: everyone but Reed, whose
 * client has none, so `make dev` shows a chat that is not encrypted by
 * default (and a service JID, which has no device list at all).
 */
export function mockPeerHasOmemo(jid: string): boolean {
    return jid.includes('@') && jid !== 'reed@example.net';
}

/** Seconds ago, as `last_active` counts. */
function ago(secs: number): number {
    return Math.floor(Date.now() / 1000) - secs;
}

/** This device, in every mock account. */
const OWN_DEVICE = 4242;
const OWN_FINGERPRINT = '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd';

/**
 * Kalev, who writes privately from the tacky room (the fixtures' room/nick
 * chat): the real JID libtacky read his private messages as, with a key of
 * his own the user refused, which `find_key` names him by.
 */
export const MOCK_KALEV = 'kalev@another.im';
export const MOCK_KALEV_REFUSED = '05ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca';

/**
 * Lena, the mock's PQ-OMEMO2 contact: a phone that speaks it beside OMEMO 2
 * (its hybrid fingerprint pinned on first sight), and a tablet whose
 * post-quantum identity changed since it was pinned -- refused until a
 * scanned code with the new hybrid fingerprint verifies it.
 */
export const MOCK_PQ_PEER = 'lena@example.org';
export const MOCK_PQ_PHONE_HFP = '9a0b'.repeat(32);
export const MOCK_PQ_TABLET_HFP = '1c2d'.repeat(32);
export const MOCK_PQ_TABLET_NEW_HFP = '3e4f'.repeat(32);
/** This device's own hybrid fingerprint (`omemo own_pq_fingerprint`). */
export const MOCK_OWN_HFP = 'c0de'.repeat(32);

function seed(acc: string, jid: string): OmemoTrust[] {
    if (jid === MOCK_PQ_PEER) {
        return [
            {
                device: 2210001,
                active: true,
                trust: 'undecided',
                fingerprint: '0511aa22bb33cc44dd55ee66ff7788990011aa22bb33cc44dd55ee66ff778899',
                label: 'monocles chat',
                last_active: ago(600),
                profiles: ['pq', 'v2'],
                pq_fingerprint: MOCK_PQ_PHONE_HFP,
                pq_pin: 'pinned',
            },
            {
                device: 2210002,
                active: true,
                trust: 'trusted',
                verified: true,
                fingerprint: '05ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab',
                label: 'Tablet',
                last_active: ago(5 * 86_400),
                profiles: ['pq'],
                pq_fingerprint: MOCK_PQ_TABLET_HFP,
                pq_pin: 'changed',
                pq_new_fingerprint: MOCK_PQ_TABLET_NEW_HFP,
            },
        ];
    }
    if (jid === MOCK_KALEV) {
        return [
            {
                device: 662001,
                active: true,
                trust: 'untrusted',
                fingerprint: MOCK_KALEV_REFUSED,
                label: 'Gajim',
                last_active: ago(30 * 3600),
                profiles: ['v2'],
            },
        ];
    }
    if (jid === acc) {
        return [
            { device: OWN_DEVICE, active: true, trust: 'trusted', fingerprint: OWN_FINGERPRINT, label: '', last_active: 0, profiles: ['v2', 'legacy'] },
            {
                device: 771001,
                active: true,
                trust: 'undecided',
                fingerprint: '05aa11bb22cc33dd44ee55ff66007711882299aa33bb44cc55dd66ee77ff8800',
                label: 'another.im (Qt)',
                last_active: ago(3 * 3600),
                profiles: ['v2', 'legacy'],
            },
            // The phone My profile's sessions list (mock/sessions.ts): labelled as every
            // another.im install is until renamed, and known by the resource it last sent from.
            {
                device: 771003,
                active: true,
                trust: 'trusted',
                fingerprint: '05b7e41c9d20a6f3385c71e0d94a2b6f1e8c03d75a9f4b2c6e1d8a0f37b5c9e2',
                label: 'another.im (Js)',
                last_active: ago(1800),
                resource: OWN_PHONE,
                resource_seen: ago(1800),
                profiles: ['v2', 'legacy'],
            },
            {
                device: 771002,
                active: false,
                trust: 'trusted',
                fingerprint: '0512345678123456781234567812345678123456781234567812345678123456',
                last_active: ago(40 * 86_400),
            },
        ];
    }
    if (!mockPeerHasOmemo(jid)) return [];
    return [
        {
            device: 1837462,
            active: true,
            trust: 'trusted',
            fingerprint: '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f',
            label: 'Conversations on the phone',
            last_active: ago(1200),
            verified: true,
            profiles: ['legacy'],
        },
        {
            device: 993311,
            active: true,
            trust: 'undecided',
            fingerprint: '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211',
            last_active: ago(2 * 86_400),
            profiles: ['v2'],
        },
        {
            device: 550033,
            active: true,
            trust: 'compromised',
            fingerprint: '0500112233445566778899aabbccddeeff00112233445566778899aabbccddee',
            last_active: 0,
        },
        {
            device: 440021,
            active: false,
            trust: 'trusted',
            fingerprint: '05deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbe',
            label: 'An old laptop',
            last_active: ago(90 * 86_400),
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

/**
 * One room member's keys as `omemo room_status` counts them
 * (OmemoMemberKeys): the active devices of their list by trust, and
 * attention for none usable or a compromised key.
 */
export function mockMemberKeys(state: Map<string, unknown>, acc: string, jid: string): Record<string, JsonValue> {
    const ctx = { acc, state } as MockContext;
    const rows = listFor(ctx, jid).filter((r) => r.active);
    const count = (trust: string) => rows.filter((r) => r.trust === trust).length;
    const blind = (state.get(`blind:${acc}`) as boolean | undefined) ?? true;
    const trusted = count('trusted');
    const undecided = count('undecided');
    const compromised = count('compromised');
    const attention = compromised > 0 || trusted + (blind ? undecided : 0) === 0;
    return { jid, keys: rows.length, trusted, undecided, untrusted: count('untrusted'), compromised, attention, reason: '' };
}

mockHandler('omemo.trust_list', (_args, ctx) => listFor(ctx, ctx.jid) as unknown as JsonValue);

/**
 * Whose a key is (`omemo find_key`): every row of the lists read so far, and
 * Kalev's, that holds it, each naming its JID. The other contacts share the
 * one seed, so a key of theirs is held by every one of them read so far.
 */
mockHandler('omemo.find_key', (args, ctx) => {
    const fp = String(args.fingerprint ?? '')
        .toLowerCase()
        .replace(/[^0-9a-f]/g, '');
    if (!fp) return [];
    listFor(ctx, MOCK_KALEV);
    const out: OmemoTrust[] = [];
    for (const [key, rows] of lists(ctx)) {
        const [acc, jid] = key.split('\n') as [string, string];
        if (acc !== ctx.acc || jid === acc || jid.includes('conference')) continue;
        for (const r of rows) if (r.fingerprint === fp) out.push({ ...r, jid });
    }
    return out as unknown as JsonValue;
});

mockHandler('omemo.own_fingerprint', () => OWN_FINGERPRINT);

mockHandler('omemo.own_pq_fingerprint', () => MOCK_OWN_HFP);

/**
 * A scanned hybrid fingerprint (`omemo verify_hybrid`, §10.1): the pinned
 * key's verifies the device; the changed key's -- a fresh bundle's, as
 * libtacky fetches it -- is pinned and verified; anything else changes
 * nothing. The list comes back whole on a change.
 */
mockHandler('omemo.verify_hybrid', (args, ctx) => {
    const jid = String(args.jid ?? ctx.jid);
    const rows = listFor(ctx, jid);
    const row = rows.find((r) => r.device === Number(args.device));
    const hybrid = String(args.hybrid ?? '').toLowerCase();
    if (!row) throw new Error(`{OMEMO NO_DEVICE} no device ${String(args.device)} of ${jid}`);
    const key = String(args.fingerprint ?? '').toLowerCase();
    const fp = (row.fingerprint ?? '').replace(/^05(?=[0-9a-f]{64}$)/, '');
    if (key !== fp) return 'mismatch';
    let verdict: string;
    if (row.pq_fingerprint === hybrid && row.pq_pin !== 'changed') verdict = 'verified';
    else if (row.pq_new_fingerprint === hybrid) verdict = 'repinned';
    else return 'mismatch';
    row.pq_fingerprint = hybrid;
    row.pq_pin = 'pinned';
    row.pq_new_fingerprint = '';
    row.pq_verified = true;
    row.trust = 'trusted';
    row.verified = true;
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    return verdict;
});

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
    const blind = args.blind === 1 || args.blind === true || args.blind === '1';
    if (blind && state !== 'trusted') throw new Error('-blind 1 goes with -state trusted alone');
    const rows = listFor(ctx, ctx.jid);
    const row = rows.find((r) => r.device === Number(args.device));
    if (!row || row.trust === 'compromised') return;
    row.trust = state;
    // The user's own word: a key they trusted is verified, any other choice
    // undoes it; trusted blind (the new-device prompt's) is not verified.
    row.verified = state === 'trusted' && !blind;
    ctx.emit('omemo', 'TrustList', {
        acc: ctx.acc,
        jid: ctx.jid,
        trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue,
    });
});

/**
 * A XEP-0434 Trust Message URI applied (`omemo apply_trust_uri`): each
 * `trust=` key a device of the JID holds becomes verified, each `distrust=`
 * one untrusted; the lists come back whole, the changed device ids answered.
 */
mockHandler('omemo.apply_trust_uri', (args, ctx) => {
    const m = /^xmpp:([^?]+)\?trust-message;(.*)$/i.exec(String(args.uri ?? '').trim());
    if (!m) throw new Error('{OMEMO BAD_URI} not a Trust Message URI');
    const jid = decodeURIComponent(m[1]!).split('/')[0]!.toLowerCase();
    const pairs = m[2]!.split(';').map((p) => p.split('=') as [string, string?]);
    const rows = listFor(ctx, jid);
    const changed: number[] = [];
    for (const [k, v] of pairs) {
        if ((k !== 'trust' && k !== 'distrust') || !v) continue;
        const row = rows.find((r) => r.fingerprint === v.toLowerCase());
        if (!row || row.trust === 'compromised') continue;
        const want = k === 'trust' ? 'trusted' : 'untrusted';
        if (row.trust === want && row.verified === (k === 'trust')) continue;
        row.trust = want;
        row.verified = k === 'trust';
        changed.push(row.device);
    }
    if (changed.length) ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    return changed;
});

/**
 * Wiping one of our other devices takes it off the account's list; the list
 * comes back whole, as `<TrustList>`. This device is refused, as tacky's
 * own call would take it only to renew it.
 */
mockHandler('omemo.wipe_own_device', (args, ctx) => {
    const device = Number(args.device);
    if (device === OWN_DEVICE) throw new Error('this device is renewed, not wiped, from here');
    const rows = listFor(ctx, ctx.acc);
    const at = rows.findIndex((r) => r.device === device);
    if (at < 0) throw new Error(`no device ${device} on our lists`);
    rows.splice(at, 1);
    ctx.emit('omemo', 'TrustList', {
        acc: ctx.acc,
        jid: ctx.acc,
        trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue,
    });
    return {
        ok: true,
        renewed: false,
        device: OWN_DEVICE,
        results: [{ device, profile: 'legacy', list: 'removed', bundle: 'deleted' }],
    } as unknown as JsonValue;
});

/** "Clear inactive devices": every device no list names goes; answers how many. */
mockHandler('omemo.forget_inactive', (_args, ctx) => {
    const rows = listFor(ctx, ctx.jid);
    const keep = rows.filter((r) => r.active || (ctx.jid === ctx.acc && r.device === OWN_DEVICE));
    const n = rows.length - keep.length;
    rows.splice(0, rows.length, ...keep);
    ctx.emit('omemo', 'TrustList', {
        acc: ctx.acc,
        jid: ctx.jid,
        trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue,
    });
    return n;
});

/**
 * The new-device prompt's pull (`omemo pull -event NewDevice`): every active
 * undecided device that blind trust does not take -- blind trust off, or a
 * device of that JID verified -- told as `<NewDevice>`, of the account's own
 * list and of every list read so far (tacky's own rule, PromptWaiting).
 * Other pulls are answered and tell nothing here.
 */
mockHandler('omemo.pull', (args, ctx) => {
    if (String(args.event ?? '') !== 'NewDevice') return '';
    const blind = (ctx.state.get(`blind:${ctx.acc}`) as boolean | undefined) ?? true;
    listFor(ctx, ctx.acc);
    const only = typeof args.jid === 'string' && args.jid ? args.jid : '';
    for (const [key, rows] of lists(ctx)) {
        const [acc, jid] = key.split('\n') as [string, string];
        if (acc !== ctx.acc || (only && jid !== only)) continue;
        if (blind && !rows.some((r) => r.trust === 'trusted' && r.verified)) continue;
        for (const r of rows) {
            if (!r.active || r.trust !== 'undecided' || (jid === acc && r.device === OWN_DEVICE)) continue;
            ctx.emit('omemo', 'NewDevice', {
                acc,
                jid,
                device: r.device,
                fingerprint: r.fingerprint ?? '',
                profiles: (r.profiles ?? ['legacy']) as unknown as JsonValue,
                own: jid === acc,
            });
        }
    }
    return '';
});

/*
 * The chat's OMEMO mode (`omemo mode` / `set_mode`), kept per chat as
 * tacky keeps it, a room under its bare JID; `auto` until chosen.
 */
/** A chat's mode as the mock keeps it, for the chat state (mock-transport.ts) to follow. */
export function mockOmemoMode(state: Map<string, unknown>, jid: string): string {
    return (state.get('omemo-modes') as Map<string, string> | undefined)?.get(jid.replace(/\?join$/, '')) ?? 'auto';
}

function modes(ctx: MockContext): Map<string, string> {
    let m = ctx.state.get('omemo-modes') as Map<string, string> | undefined;
    if (!m) ctx.state.set('omemo-modes', (m = new Map()));
    return m;
}

mockHandler('omemo.mode', (_args, ctx) => modes(ctx).get(ctx.jid.replace(/\?join$/, '')) ?? 'auto');

mockHandler('omemo.set_mode', (args, ctx) => {
    const mode = String(args.mode ?? '');
    if (mode !== 'auto' && mode !== 'legacy' && mode !== 'modern' && mode !== 'pq') throw new Error(`-mode must be legacy, modern, pq or auto, not "${mode}"`);
    modes(ctx).set(ctx.jid.replace(/\?join$/, ''), mode);
    return '';
});

/*
 * Not a backend method: a list grown with every reinstall, for the WebKit
 * smoke's screens of our own row's shield menu and the own devices page
 * (a menu of 23 "Trust Device …" lines).
 *
 *     anotherim.backend.notify('mock', 'omemoDevices', { n: 14 })
 *
 * Adds `n` undecided devices to the list of `jid` (our own account's by
 * default), every third not seen yet and the rest silent for 1, 4, 7, …
 * days, all first listed 60 days ago but the first not seen yet, yesterday; with `blind`, the list's verified keys become trusted without
 * checking, so blind trust sends to its undecided ones too.
 */
mockHandler('mock.omemoDevices', (args, ctx) => {
    const jid = typeof args.jid === 'string' && args.jid ? args.jid : ctx.acc;
    const n = Math.max(0, Number(args.n) || 0);
    const rows = listFor(ctx, jid);
    if (args.blind === true || args.blind === 1) for (const r of rows) r.verified = false;
    const base = jid === ctx.acc ? 880000 : 990000;
    for (let i = 0; i < n; i++) {
        const device = base + rows.length + i;
        rows.push({
            device,
            active: true,
            trust: 'undecided',
            fingerprint: `05${device.toString(16).padStart(8, '0')}`.padEnd(66, 'a'),
            label: i % 2 ? 'another.im (Js)' : '',
            last_active: i % 3 === 2 ? 0 : ago((1 + 3 * i) * 86_400),
            // Listed two months ago, but the first not seen yet only yesterday: not unused yet.
            first_seen: i === 2 ? ago(86_400) : ago(60 * 86_400),
            profiles: ['v2'],
        });
    }
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    return rows.length;
});

/**
 * Not a backend method: a send to a room that some members' keys could not
 * be reached for, for the WebKit smoke's screens of the room's
 * banner, our row's "Not delivered to ..." line and its Encryption
 * information card.
 *
 *     anotherim.backend.notify('mock', 'roomLeftOut', { jid: 'tacky@conference.another.im', sent: true })
 *
 * With `sent`, our message went to the others and its row names Mira (a
 * contact) and zed@example.net (no one the roster knows) as left out;
 * without, they stopped it and the row failed. `<MembersUnreachable>` says
 * so, and the room's `room_status` keeps saying so (`unreachable`,
 * `unreachable_sent`).
 */
mockHandler('mock.roomLeftOut', (args, ctx) => {
    const room = ctx.jid.replace(/\?join$/, '');
    const sent = args.sent === true || args.sent === 1;
    const members = [
        { jid: 'mira@example.org', reason: 'no_devices' },
        { jid: 'zed@example.net', reason: 'no_usable_device' },
    ];
    ctx.state.set(`omemo-left-out:${room}`, { members, sent });
    const message: Message = {
        timestamp: Date.now() * 1000,
        is_outgoing: true,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        nick: ctx.acc.split('@')[0] ?? '',
        from_jid: `${room}/${ctx.acc.split('@')[0] ?? ''}`,
        encryption: 'omemo',
        server_status: sent ? '' : 'failed',
        ...(sent ? { omemo_left_out: members.map((m) => m.jid) } : { fail_reason: 'encrypt' }),
        content: { type: 'text', body: sent ? 'Went to the others' : 'Stopped by two members' },
    };
    (ctx.history[room] ??= []).push(message);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: room, message: message as unknown as JsonValue });
    ctx.emit('omemo', 'MembersUnreachable', { acc: ctx.acc, jid: room, sent, members: members as unknown as JsonValue });
    return null;
});
