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
 * default, those behind the Telegram gateway (and a service JID, which has
 * no device list at all).
 */
export function mockPeerHasOmemo(jid: string): boolean {
    return jid.includes('@') && jid !== 'reed@example.net' && !/@telegram\./.test(jid);
}

/** Seconds ago, as `last_active` counts. */
function ago(secs: number): number {
    return Math.floor(Date.now() / 1000) - secs;
}

/** This device, in every mock account. */
export const OWN_DEVICE = 4242;
export const OWN_FINGERPRINT = '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd';

/**
 * Kalev, who writes privately from the tacky room (the fixtures' room/nick
 * chat): the real JID libtacky read his private messages as, with a key of
 * his own the user refused, which `find_key` names him by.
 */
export const MOCK_KALEV = 'kalev@another.im';
export const MOCK_KALEV_REFUSED = '05ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca1e0ca';

function seed(acc: string, jid: string): OmemoTrust[] {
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

/** A JID's devices as the mock's trust list holds them (the rows themselves). */
export function listFor(ctx: MockContext, jid: string): OmemoTrust[] {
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

/** The list as libtacky sends it: of our own devices `compared` too, true where verified unless `mock.ownMarked` said otherwise. */
export function sentList(ctx: MockContext, jid: string): JsonValue {
    const rows = listFor(ctx, jid);
    return (jid !== ctx.acc ? rows : rows.map((r) => ({ ...r, compared: r.compared ?? !!r.verified }))) as unknown as JsonValue;
}

mockHandler('omemo.trust_list', (_args, ctx) => sentList(ctx, ctx.jid));

/**
 * One of our own devices trusted by a tap of before (libtacky 1.5: verified, not compared).
 *
 *     anotherim.backend.notify('mock', 'ownMarked', { device: 771001 })
 */
mockHandler('mock.ownMarked', (args, ctx) => {
    const row = listFor(ctx, ctx.acc).find((r) => r.device === Number(args.device));
    if (!row) return null;
    Object.assign(row, { trust: 'trusted', verified: true, compared: false });
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: ctx.acc, trustList: sentList(ctx, ctx.acc) });
    return null;
});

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

mockHandler('omemo.device_id', () => OWN_DEVICE);

mockHandler('omemo.blind_trust', (_args, ctx) => (ctx.state.get(`blind:${ctx.acc}`) as boolean | undefined) ?? true);

mockHandler('omemo.set_blind_trust', (args, ctx) => {
    const on = args.value === 1 || args.value === true || args.value === '1';
    ctx.state.set(`blind:${ctx.acc}`, on);
    ctx.emit('omemo', 'BlindTrust', { acc: ctx.acc, value: on });
    return on;
});

// XEP-0450 automatic trust, on by default as libtacky's since 1.4.0-rc2.
mockHandler('omemo.auto_trust', (_args, ctx) => (ctx.state.get(`autotrust:${ctx.acc}`) as boolean | undefined) ?? true);

mockHandler('omemo.set_auto_trust', (args, ctx) => {
    ctx.state.set(`autotrust:${ctx.acc}`, args.enabled === 1 || args.enabled === true || args.enabled === '1');
    return '';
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

/** libtacky's refusal of a trust (or a new key) for a device of the account's own: the verify window decides those (1.3.11). */
function ownVerifyRefusal(ctx: MockContext): Error {
    return new Error(`{OMEMO OWN_VERIFY} OWN_VERIFY: a device of ${ctx.acc} is trusted through verify start, not omemo trust`);
}

/**
 * One device's verdict; the list comes back whole, as `<TrustList>`. A
 * trust (blind or not) for a device of our own is refused as libtacky
 * refuses it, so a test catches a stray call.
 */
mockHandler('omemo.trust', (args, ctx) => {
    const state = String(args.state ?? '');
    if (!['trusted', 'untrusted', 'undecided'].includes(state)) throw new Error(`bad trust state "${state}"`);
    const blind = args.blind === 1 || args.blind === true || args.blind === '1';
    if (blind && state !== 'trusted') throw new Error('-blind 1 goes with -state trusted alone');
    if (state === 'trusted' && ctx.jid === ctx.acc) throw ownVerifyRefusal(ctx);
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
    // As omemo.tcl's EmitTrustList: each room the member is in reads the
    // decision too -- its list (the same key there, by the member's JID or
    // the room's own seed) and its <RoomStatus>, whose counts moved.
    for (const room of ctx.jid === ctx.acc ? [] : (ctx.memberRooms?.(ctx.jid) ?? [])) {
        const theirs = listFor(ctx, room);
        for (const r of theirs) {
            if ((!r.jid || r.jid === ctx.jid) && r.device === row.device && r.fingerprint === row.fingerprint && r.trust !== 'compromised') {
                r.trust = row.trust;
                r.verified = row.verified;
            }
        }
        ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: room, trustList: theirs.map((r) => ({ ...r })) as unknown as JsonValue });
        ctx.roomStatusTold?.(room);
    }
});

/*
 * A device link's OMEMO check (omemolink.tcl), on either side: the device
 * that signed in with the QR code proved its key with the code's secret,
 * so each is verified for the other without comparing fingerprints --
 * `<LinkVerified>`, then the trust list, the device in it verified -- or the
 * key our server serves for it is not the one the link vouched for,
 * `<LinkVerifyFailed>` with `key_mismatch`, nothing verified. The scanning
 * side's comes when its account first connects (mock-transport's
 * add_from_uri); the showing side's on demand, once the other device has
 * signed in:
 *
 *     anotherim.backend.notify('mock', 'linkScanned', {})            // verified
 *     anotherim.backend.notify('mock', 'linkScanned', { fail: 1 })   // key_mismatch
 */
export function mockLinkVerified(ctx: MockContext, role: 'shown' | 'scanned', fail = false): void {
    const device = role === 'shown' ? 731_002 : 731_001;
    if (fail) {
        ctx.emit('omemo', 'LinkVerifyFailed', { acc: ctx.acc, device, reason: 'key_mismatch', role });
        return;
    }
    const fingerprint = `05${device.toString(16).padStart(8, '0')}`.padEnd(66, 'a7');
    const rows = listFor(ctx, ctx.acc);
    const row = rows.find((r) => r.device === device);
    if (row) Object.assign(row, { trust: 'trusted', verified: true });
    else rows.push({ device, active: true, trust: 'trusted', verified: true, fingerprint, last_active: ago(0), profiles: ['v2'] } as OmemoTrust);
    ctx.emit('omemo', 'LinkVerified', { acc: ctx.acc, device, fingerprint, role });
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: ctx.acc, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
}

mockHandler('mock.linkScanned', (args, ctx) => {
    mockLinkVerified(ctx, 'shown', args.fail === true || args.fail === 1 || args.fail === '1');
    return null;
});

/**
 * A device's new key taken (`omemo accept_identity`): pinned, the device
 * undecided again (untrusted stays so). Refused for a device of our own,
 * as libtacky refuses it: `verify start` re-pins that one.
 */
mockHandler('omemo.accept_identity', (args, ctx) => {
    if (ctx.jid === ctx.acc) throw ownVerifyRefusal(ctx);
    const rows = listFor(ctx, ctx.jid);
    const row = rows.find((r) => r.device === Number(args.device));
    const fp = String(args.fingerprint ?? '').toLowerCase();
    if (!row || !row.new_fingerprint) throw new Error('{OMEMO TRUST_TRANSITION} no new key waits for this device');
    if (row.new_fingerprint !== fp) throw new Error('{OMEMO FINGERPRINT_MISMATCH} the device now claims another key than the one shown');
    row.fingerprint = fp;
    row.new_fingerprint = '';
    row.trust = row.trust === 'untrusted' ? 'untrusted' : 'undecided';
    row.verified = false;
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: ctx.jid, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    return '';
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
mockHandler('omemo.retire', () => ({
    ok: true,
    renewed: false,
    results: ['v2', 'legacy'].map((profile) => ({ device: OWN_DEVICE, profile, list: 'removed', bundle: 'deleted' })),
}));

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
function modes(ctx: MockContext): Map<string, string> {
    let m = ctx.state.get('omemo-modes') as Map<string, string> | undefined;
    if (!m) ctx.state.set('omemo-modes', (m = new Map()));
    return m;
}

mockHandler('omemo.mode', (_args, ctx) => modes(ctx).get(ctx.jid.replace(/\?join$/, '')) ?? 'auto');

mockHandler('omemo.set_mode', (args, ctx) => {
    const mode = String(args.mode ?? '');
    if (mode !== 'auto' && mode !== 'legacy' && mode !== 'modern') throw new Error(`-mode must be legacy, modern or auto, not "${mode}"`);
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
 * Not a backend method: a room we encrypted in is open to anyone now, so it
 * can no longer be encrypted and what is written fails (`room_was_encrypted`)
 * until encryption is switched off.
 *
 *     anotherim.backend.notify('mock', 'roomWasEncrypted', { jid: 'tacky@conference.another.im' })
 */
mockHandler('mock.roomWasEncrypted', (_args, ctx) => {
    ctx.state.set(`omemo-held:${ctx.jid.replace(/\?join$/, '')}`, true);
    ctx.roomStatusTold?.(ctx.jid);
    return null;
});

/**
 * Not a backend method: a room that has not said yet what it is, as on a
 * device that never heard it while its service is silent (`mode_pending`);
 * `value` 0: it answers.
 *
 *     anotherim.backend.notify('mock', 'roomSilent', { jid: 'tacky@conference.another.im' })
 */
mockHandler('mock.roomSilent', (args, ctx) => {
    ctx.state.set(`omemo-silent:${ctx.jid.replace(/\?join$/, '')}`, args.value !== 0);
    ctx.roomStatusTold?.(ctx.jid);
    return null;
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

/*
 * Not a tacky call: a contact signs in on a new device (Pavel by default,
 * `jid`; `device` its id): its key comes undecided into their list, the
 * list is told again, and `<NewDevice>` asks, as tacky asks where a
 * device of that contact is verified (Pavel's phone is). `mock
 * ownNewDevice` is the same for a device of our own.
 *
 *     anotherim.backend.notify('mock', 'contactNewDevice', { jid: 'pavel@another.im' })
 */
mockHandler('mock.contactNewDevice', (args, ctx) => {
    const jid = ctx.jid || 'pavel@another.im';
    const device = Number(args.device) || 4242001;
    const fingerprint = `05${device.toString(16).padStart(8, '0')}`.padEnd(66, 'b3');
    const rows = listFor(ctx, jid);
    if (!rows.some((r) => r.device === device)) rows.push({ device, active: true, trust: 'undecided', fingerprint, label: 'Monocles on the tablet', last_active: ago(0), profiles: ['v2'] } as OmemoTrust);
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    ctx.emit('omemo', 'NewDevice', { acc: ctx.acc, jid, device, fingerprint, profiles: ['v2'], own: false });
    return null;
});

/*
 * Not a tacky call: a contact's device on OMEMO 0.3 alone starts a
 * session with us (Pavel's phone, 1837462, by default; `jid`, `device`):
 * the notice row tacky keeps in the chat for it (messagestore.tcl
 * `omemo_session`, `in`).
 *
 *     anotherim.backend.notify('mock', 'omemoSession', { jid: 'pavel@another.im' })
 */
mockHandler('mock.omemoSession', (args, ctx) => {
    const jid = ctx.jid || 'pavel@another.im';
    const device = Number(args.device) || (listFor(ctx, jid).find((r) => r.active && (r.profiles ?? ['legacy']).includes('legacy'))?.device ?? 1837462);
    const row: Message = {
        timestamp: Date.now() * 1000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: jid,
        content: { type: 'omemo_session', jid, device, direction: 'in', profile: 'legacy' },
    };
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return null;
});

/*
 * The first line for a contact read as having no OMEMO (libtacky 1.5
 * AskBeforeClear): his lists are read once more, `ms` long, on by default and
 * `unknown` meanwhile, then what they say (`device`: he has one by now). The
 * events in libtacky's order.
 *
 *     anotherim.backend.notify('mock', 'omemoAskedAgain', { jid: 'reed@example.net', ms: 2000, device: false })
 */
mockHandler('mock.omemoAskedAgain', (args, ctx) => {
    const jid = String(args.jid ?? '');
    const tell = (enabled: boolean, peer: string, was: boolean) => {
        ctx.emit('omemo', 'ChatState', {
            acc: ctx.acc,
            jid,
            state: { jid, enabled, explicit: false, peer_supports: peer, reason: enabled ? 'default' : 'peer_unsupported', profiles: peer === 'yes' ? ['v2'] : [], legacy_jids: [] },
        });
        if (was !== enabled) ctx.emit('omemo', 'Enabled', { acc: ctx.acc, jid, value: enabled });
    };
    tell(true, 'unknown', false);
    ctx.later(() => tell(!!args.device, args.device ? 'yes' : 'no', true), Number(args.ms ?? 2000));
    return null;
});
