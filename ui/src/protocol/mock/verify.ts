import type { JsonValue } from '../frames.js';
import { mockHandler, type MockContext } from './handlers.js';
import { OWN_DEVICE, OWN_FINGERPRINT, listFor } from './omemo.js';

/*
 * libtacky's `verify` (1.3.11, the own devices' verification) with a
 * scripted peer: the mock account's undecided own device, "another.im
 * (Qt)" (771001, omemo.ts), is online and speaks verify/0.
 *
 * - `verify start` with it waits a moment for the other device, then is
 *   `ready` with its eight emoji; `confirm` is answered by the other
 *   device's confirm a moment later, and both end `done`, mutual, the
 *   device trusted (a <TrustList> of the own JID, as for real);
 * - `scan` takes the device's own code (`omemo-sid-771001=<its key>`):
 *   done at once; another verification's code is BAD_URI, a code with
 *   another key KEY_MISMATCH;
 * - a device whose key changed (`compromised`, or a `new_fingerprint`
 *   waiting) is named by `undecided` too, and `start` pins its new key
 *   first (undecided, as libtacky's AcceptKey leaves it) and runs over it;
 * - `mock ownNewDevice` has the Qt device ask as a new device of ours
 *   (`omemo <NewDevice>`, the new-device prompt), `mock ownKeyChanged`
 *   gives it a new key (compromised while undecided, the change waiting
 *   beside a trust otherwise);
 * - `mock verifyUndecided` says the device came online undecided
 *   (<Undecided>), `mock verifyRequest` has it start a verification of
 *   this one (a responder's window), `mock verifyPeerCancel` has it cancel
 *   the session under way.
 */

const PEER = 771001;
const EMOJI = ['🐶', '🦄', '🍕', '🚀', '🎸', '🔑', '🌵', '⚓'];
const NAMES = ['Dog', 'Unicorn', 'Pizza', 'Rocket', 'Guitar', 'Key', 'Cactus', 'Anchor'];

type Session = Record<string, JsonValue> & { sid: string; state: string; device: number; acc: string };

function sessions(ctx: MockContext): Map<string, Session> {
    let m = ctx.state.get('verify') as Map<string, Session> | undefined;
    if (!m) ctx.state.set('verify', (m = new Map()));
    return m;
}

let serial = 0;
function newSid(): string {
    serial++;
    return (serial.toString(16) + 'c0ffee'.repeat(6)).slice(0, 32).padEnd(32, '0');
}

function ownRow(ctx: MockContext, device: number) {
    return listFor(ctx, ctx.acc).find((r) => r.device === device && r.device !== OWN_DEVICE);
}

function make(ctx: MockContext, device: number, role: 'initiator' | 'responder'): Session {
    const row = ownRow(ctx, device)!;
    const sid = newSid();
    const s: Session = {
        acc: ctx.acc,
        sid,
        device,
        label: row.label ?? '',
        resource: device === PEER ? 'qt' : '',
        role,
        state: 'waiting',
        emoji: [],
        names: [],
        fingerprint: row.fingerprint ?? '',
        own_fingerprint: OWN_FINGERPRINT,
        own_device: OWN_DEVICE,
        uri: `xmpp:${ctx.acc}?omemo-sid-${OWN_DEVICE}=${OWN_FINGERPRINT};verify=${sid};vsec=bW9jay1zZWNyZXQ`,
        confirmed: false,
        peer_confirmed: false,
        mutual: false,
        reason: '',
        by: '',
    };
    sessions(ctx).set(sid, s);
    return s;
}

function tell(ctx: MockContext, s: Session): Session {
    ctx.emit('verify', 'Session', { ...s });
    return { ...s };
}

function live(s: Session): boolean {
    return s.state === 'waiting' || s.state === 'ready' || s.state === 'manual';
}

/** The other device answers: ready with the emoji. */
function ready(ctx: MockContext, s: Session): void {
    ctx.later(() => {
        if (s.state !== 'waiting') return;
        Object.assign(s, { state: 'ready', emoji: EMOJI, names: NAMES });
        tell(ctx, s);
    }, 400);
}

/** Verified: the row trusted, not blind, as `omemo trust` does it. */
function trust(ctx: MockContext, device: number): void {
    const rows = listFor(ctx, ctx.acc);
    const row = rows.find((r) => r.device === device);
    if (!row) return;
    row.trust = 'trusted';
    row.verified = true;
    ctx.emit('omemo', 'TrustChanged', { acc: ctx.acc, jid: ctx.acc, device, state: 'trusted' });
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: ctx.acc, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
}

function find(ctx: MockContext, sid: unknown): Session {
    const s = sessions(ctx).get(String(sid ?? ''));
    if (!s) throw new Error('{VERIFY NO_SESSION} no such verification');
    return s;
}

/** Whether `verify undecided` names a row: undecided, or its key changed (since 1.3.11). */
function wantsVerify(r: { trust?: string; new_fingerprint?: string }): boolean {
    return r.trust === 'undecided' || r.trust === 'compromised' || !!r.new_fingerprint;
}

mockHandler('verify.undecided', (_args, ctx) =>
    listFor(ctx, ctx.acc)
        .filter((r) => r.device !== OWN_DEVICE && r.active && wantsVerify(r) && !!r.fingerprint)
        .map((r) => ({ ...r, online: r.device === PEER })) as unknown as JsonValue,
);

mockHandler('verify.start', (args, ctx) => {
    const device = Number(args.device);
    const row = ownRow(ctx, device);
    if (!row || !row.fingerprint) throw new Error('{VERIFY NO_DEVICE} not a device of this account');
    if (row.trust === 'compromised' || row.new_fingerprint) {
        // Pressing Verify is the user's word that the new key is to be looked at: pinned, undecided.
        if (row.new_fingerprint) row.fingerprint = row.new_fingerprint;
        row.new_fingerprint = '';
        row.trust = row.trust === 'untrusted' ? 'untrusted' : 'undecided';
        row.verified = false;
        const rows = listFor(ctx, ctx.acc);
        ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: ctx.acc, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    }
    const running = [...sessions(ctx).values()].find((s) => s.device === device && live(s));
    if (running) return { ...running };
    const s = make(ctx, device, 'initiator');
    // Only the Qt device speaks verify/0; another one is compared by hand.
    if (device !== PEER) s.state = 'manual';
    else ready(ctx, s);
    return tell(ctx, s);
});

mockHandler('verify.confirm', (args, ctx) => {
    const s = find(ctx, args.sid);
    if (s.state === 'waiting') throw new Error('{VERIFY NOT_READY} the other device has not answered');
    if (!live(s)) return { ...s };
    s.confirmed = true;
    if (s.state === 'manual') {
        Object.assign(s, { state: 'done', mutual: false });
        trust(ctx, s.device);
        return tell(ctx, s);
    }
    ctx.later(() => {
        if (s.state !== 'ready') return;
        Object.assign(s, { peer_confirmed: true, state: 'done', mutual: true });
        trust(ctx, s.device);
        tell(ctx, s);
    }, 600);
    return tell(ctx, s);
});

mockHandler('verify.cancel', (args, ctx) => {
    const s = find(ctx, args.sid);
    if (live(s)) Object.assign(s, { state: 'cancelled', reason: String(args.reason ?? 'user') || 'user', by: 'self' });
    return tell(ctx, s);
});

mockHandler('verify.scan', (args, ctx) => {
    const s = find(ctx, args.sid);
    const uri = String(args.uri ?? '').trim();
    const m = /^xmpp:([^?]+)\?(.*)$/i.exec(uri);
    if (!m || decodeURIComponent(m[1]!).split('/')[0]!.toLowerCase() !== ctx.acc) throw new Error('{VERIFY BAD_URI} not a code of this account');
    const params = new Map(m[2]!.split(';').map((p) => p.split('=') as [string, string]));
    const other = params.get('verify');
    if (other && other !== s.sid) throw new Error('{VERIFY BAD_URI} the code of another verification');
    const fp = params.get(`omemo-sid-${s.device}`);
    if (!fp) throw new Error('{VERIFY BAD_URI} no key of this device');
    if (fp.toLowerCase() !== String(s.fingerprint)) throw new Error("{VERIFY KEY_MISMATCH} the code's key is not the one pinned");
    Object.assign(s, { state: 'done', mutual: s.state === 'ready' && !!other });
    trust(ctx, s.device);
    return tell(ctx, s);
});

mockHandler('verify.sessions', (_args, ctx) => [...sessions(ctx).values()].filter((s) => s.acc === ctx.acc).map((s) => ({ ...s })) as unknown as JsonValue);

mockHandler('mock.verifyUndecided', (_args, ctx) => {
    const row = ownRow(ctx, PEER);
    ctx.emit('verify', 'Undecided', { acc: ctx.acc, devices: row ? ([{ ...row, online: true }] as unknown as JsonValue) : [] });
    return null;
});

mockHandler('mock.ownNewDevice', (_args, ctx) => {
    const row = ownRow(ctx, PEER);
    if (row) {
        ctx.emit('omemo', 'NewDevice', {
            acc: ctx.acc,
            jid: ctx.acc,
            device: PEER,
            fingerprint: row.fingerprint ?? '',
            profiles: (row.profiles ?? ['v2']) as unknown as JsonValue,
            own: true,
        });
    }
    return null;
});

mockHandler('mock.ownKeyChanged', (args, ctx) => {
    const row = ownRow(ctx, Number(args.device) || PEER);
    if (!row) return null;
    row.new_fingerprint = '05' + 'c4'.repeat(32);
    if (row.trust === 'undecided') row.trust = 'compromised';
    const rows = listFor(ctx, ctx.acc);
    ctx.emit('omemo', 'TrustList', { acc: ctx.acc, jid: ctx.acc, trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
    ctx.emit('verify', 'Undecided', { acc: ctx.acc, devices: [{ ...row, online: row.device === PEER }] as unknown as JsonValue });
    return null;
});

mockHandler('mock.verifyRequest', (_args, ctx) => {
    const s = make(ctx, PEER, 'responder');
    tell(ctx, s);
    ready(ctx, s);
    return null;
});

mockHandler('mock.verifyPeerCancel', (_args, ctx) => {
    const s = [...sessions(ctx).values()].reverse().find((x) => x.acc === ctx.acc && live(x));
    if (s) {
        Object.assign(s, { state: 'cancelled', reason: 'peer', by: 'peer' });
        tell(ctx, s);
    }
    return null;
});
