import type { Args, JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import type { MatrixDevice, MatrixTrust } from '../generated/api.js';
import { nowUs, share } from './fixtures.js';
import { findMockHandler, MockRefusal, mockHandler, mockStartup, type MockContext } from './handlers.js';
import './omemo.js';
import './chat.js';
import { MEGOLM_NS, type MatrixPerson } from '../megolm.js';
import { CLEAR_NS } from '../requires.js';
import { clearWorld, MUX_SERVICE } from './mux.js';
import { addMockService, MATRIX_SERVICE } from './people.js';

/*
 * libtacky's module `matrix` as libtacky has it (docs/protocol/matrix-e2e-0.md,
 * the schema's module `matrix`): a Matrix gateway at
 * matrix.another.im (people.ts lists it once the world is added), an encrypted DM with Bob of
 * matrix.org (two devices, neither verified), an unencrypted DM with Dave,
 * and an encrypted room, Matrix lounge, with Bob and Carol (Carol verified).
 * The world is added by `mock.matrix` -- and by itself under the timed script,
 * so `make dev` shows it -- leaving the fixture's chats alone for the tests
 * and screens that count them:
 *
 *     anotherim.backend.notify('mock', 'matrix', {})
 *     anotherim.backend.notify('mock', 'matrixRequest', {})     // Bob asks to verify
 *     anotherim.backend.notify('mock', 'matrixKey', {})         // the waiting message's key arrives
 *     anotherim.backend.notify('mock', 'matrixKeyChanged', {})  // Bob's phone claims a new key
 *     anotherim.backend.notify('mock', 'matrixWithheld', {})    // Bob's app withheld a key
 *     anotherim.backend.notify('mock', 'matrixIdentity', {})    // Bob, verified before, set up his account anew (after 1.5-rc9)
 *
 *     anotherim.backend.notify('mock', 'matrixNewDevice', {})   // Carol, verified, signs in on a tablet
 *     anotherim.backend.notify('mock', 'megolmChat', {})        // megolm/0 with Pavel, no gateway
 *     anotherim.backend.notify('mock', 'megolmMessage', {})     // Pavel writes in Megolm while his chat is OMEMO's
 *
 * megolm/0 between XMPP accounts (`megolmChat`): Pavel of another.im has a
 * Megolm device, his phone, bound to his OMEMO device 1837462 (both ways:
 * and an old laptop gone from his node;
 * `MatrixDevice.omemo_device`/`bound`, `OmemoTrust.megolm_device`); his
 * chat is OMEMO's until Megolm is turned on (`matrix set_encrypted`), after
 * which its row carries `matrix` as a gateway chat's does. Every other
 * XMPP chat answers `matrix state` with NO_CHAT, as libtacky before
 * megolm/0 did.
 *
 * Verification runs as Element's does, a stage every 400 ms: our request is
 * accepted, both keys exchanged, the seven emoji (dog, cake, robot, …);
 * "They match" verifies Bob's master key and both his devices.
 */

export const MATRIX_GATEWAY = 'matrix.another.im';
export const MATRIX_BOB = `bob%matrix.org@${MATRIX_GATEWAY}`;
export const MATRIX_DAVE = `dave%matrix.org@${MATRIX_GATEWAY}`;
export const MATRIX_ROOM = `!lounge%matrix.org@${MATRIX_GATEWAY}`;
export const MATRIX_OWN = '@ann:another.im';
/** Bob's file in the encrypted DM: `mxc://server/id#<hex iv><hex key><hex sha256>`, 160 hex digits. */
export const MATRIX_FILE_URL = `mxc://matrix.org/MinutesOfTheLounge#${'0a1b2c3d4e5f6071'.padEnd(32, '0')}${'ab'.repeat(32)}${'cd'.repeat(32)}`;

/** megolm/0's XMPP contact (`mock.megolmChat`): Pavel, his user id, his phone's Megolm device and the OMEMO device it is bound to. */
export const MEGOLM_PEER = 'pavel@another.im';
export const MEGOLM_PEER_MXID = '@pavel:another.im';
export const MEGOLM_PEER_DEVICE = 'PAVELPHONEAAAAAA';
export const MEGOLM_PEER_OMEMO = 1837462;
export const MEGOLM_PEER_GONE = 'PAVELLAPTOPAAAAA';

/** Seven of the spec's 64, as libtacky's SAS_EMOJI names them. */
export const MOCK_SAS_EMOJI = [
    { emoji: '🐶', name: 'Dog' },
    { emoji: '🎂', name: 'Cake' },
    { emoji: '🤖', name: 'Robot' },
    { emoji: '🔑', name: 'Key' },
    { emoji: '🌍', name: 'Globe' },
    { emoji: '🎸', name: 'Guitar' },
    { emoji: '🐧', name: 'Penguin' },
];

const US = 1000;
const MINUTE = 60_000 * US;

function key(seed: string): string {
    // 43 characters of unpadded base64, as a Curve25519 or Ed25519 key is.
    return (seed.repeat(8) + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789').replace(/[^A-Za-z0-9+/]/g, 'x').slice(0, 43);
}

interface MatrixWorld {
    devices: Map<string, MatrixDevice[]>;
    verifiedUsers: Set<string>;
    rooms: Map<string, { encrypted: boolean; direct: boolean; members: string[] }>;
    names: Map<string, string>;
    sas: Map<string, { mxid: string; device: string; ours: boolean }>;
    nextTxn: number;
    added: boolean;
    /** "chat device": the room key held back from it in that chat, told (`<KeyWithheld>`). */
    withheld: Set<string>;
    /** Users whose identity changed since it was verified (`mock.matrixIdentity`), until verified or accepted. */
    changed: Set<string>;
    /** Their master keys now, once one changed: members then have `identity` and `master_key`, which libtacky 1.5-rc9 has not. */
    masters?: Map<string, string>;
    /** Users one of whose devices was verified, and is gone (`mock.matrixReinstall`): the others get no key till one is. */
    strict?: Set<string>;
    /** `<MegolmOffer>` told for Pavel's chat. */
    offered?: boolean;
}

function device(mxid: string, id: string, name: string, trust: MatrixTrust, ssk = true): MatrixDevice {
    return {
        mxid,
        device_id: id,
        name,
        ed25519: key(`${id}ed`),
        curve25519: key(`${id}cv`),
        trust,
        signed_by_ssk: ssk,
        first_seen: Date.UTC(2026, 9, 20),
        last_used: Date.UTC(2026, 9, 25),
        // Of our own devices alone; false for any other's.
        compared: mxid === MATRIX_OWN,
    };
}

export function matrixWorld(ctx: Pick<MockContext, 'state'>): MatrixWorld {
    let w = ctx.state.get('matrix') as MatrixWorld | undefined;
    if (!w) {
        w = {
            devices: new Map([
                ['@bob:matrix.org', [device('@bob:matrix.org', 'BOBPHONE01', 'Element X (Pixel)', 'unverified'), device('@bob:matrix.org', 'BOBDESKTOP', 'Element Web', 'unverified')]],
                ['@carol:matrix.org', [device('@carol:matrix.org', 'CAROLLAPTP', 'Element Desktop', 'verified')]],
                ['@dave:matrix.org', [device('@dave:matrix.org', 'DAVEPHONE0', '', 'unverified', false)]],
                [MATRIX_OWN, [device(MATRIX_OWN, 'ANNDESKTOP', 'another.im (Js)', 'verified'), device(MATRIX_OWN, 'ANNPHONE00', 'another.im (Android)', 'verified')]],
            ]),
            verifiedUsers: new Set(['@carol:matrix.org']),
            rooms: new Map([
                [MATRIX_BOB, { encrypted: true, direct: true, members: [MATRIX_OWN, '@bob:matrix.org'] }],
                [MATRIX_DAVE, { encrypted: false, direct: true, members: [MATRIX_OWN, '@dave:matrix.org'] }],
                [MATRIX_ROOM, { encrypted: true, direct: false, members: [MATRIX_OWN, '@bob:matrix.org', '@carol:matrix.org'] }],
            ]),
            names: new Map([
                ['@bob:matrix.org', 'Bob'],
                ['@carol:matrix.org', 'Carol'],
                ['@dave:matrix.org', 'Dave'],
                [MATRIX_OWN, 'Ann'],
            ]),
            sas: new Map(),
            nextTxn: 1,
            added: false,
            withheld: new Set(),
            changed: new Set(),
        };
        ctx.state.set('matrix', w);
    }
    return w;
}

function bare(jid: string): string {
    return jid.replace(/\?join$/, '');
}

function members(w: MatrixWorld, jid: string): MatrixPerson[] {
    const room = w.rooms.get(bare(jid));
    if (!room) return [];
    return room.members.map((mxid) => member(w, mxid));
}

/** One member as `matrix members` has it: an XMPP account's (of another.im) with its bare JID, a Matrix user's with none. */
function member(w: MatrixWorld, mxid: string): MatrixPerson {
    const hit = /^@([^:]+):another\.im$/.exec(mxid);
    return {
        mxid,
        jid: hit ? `${hit[1]}@another.im` : '',
        // Empty, as libtacky's always is (its MemberView).
        name: '',
        verified: w.verifiedUsers.has(mxid),
        ...(w.masters
            ? { identity: w.verifiedUsers.has(mxid) ? ('verified' as const) : w.changed.has(mxid) ? ('changed' as const) : ('unverified' as const), master_key: w.masters.get(mxid) ?? key(`${mxid}master`) }
            : {}),
        devices: (w.devices.get(mxid) ?? []).map((d) => ({ ...d })),
    };
}

/** The chat's trust in a word, as libtacky words ChatEntry.matrix: our own devices left out. */
function chatTrust(w: MatrixWorld, jid: string): 'verified' | 'unverified' | 'mixed' | 'none' {
    const room = w.rooms.get(bare(jid));
    if (!room?.encrypted) return 'none';
    const devices = members(w, jid)
        .filter((m) => m.mxid !== MATRIX_OWN)
        .flatMap((m) => m.devices);
    const v = devices.filter((d) => d.trust === 'verified').length;
    return devices.length && v === devices.length ? 'verified' : v === 0 ? 'unverified' : 'mixed';
}

/** Whether a chat is the gateway's (a Matrix user or room) rather than one between XMPP accounts. */
function atGateway(jid: string): boolean {
    return bare(jid).endsWith(`@${MATRIX_GATEWAY}`);
}

/** Megolm switched off: libtacky says of the gateway's chats alone whether they are encrypted, and nothing goes into one that is. */
function isOff(ctx: Pick<MockContext, 'settings'>): boolean {
    return ctx.settings.get('olm_enabled') === '0';
}

/** The devices of the chat's `strict` members that wait for the user (`attention`). */
function waiting(w: MatrixWorld, jid: string): number {
    return (w.rooms.get(bare(jid))?.members ?? []).filter((m) => w.strict?.has(m)).flatMap((m) => (w.devices.get(m) ?? []).filter((d) => d.trust === 'unverified')).length;
}

function row(w: MatrixWorld, jid: string): ChatEntry['matrix'] {
    return { encrypted: w.rooms.get(bare(jid))?.encrypted ?? false, trust: chatTrust(w, jid), gateway: atGateway(jid) };
}

/** Tell the views a chat moved: its row (ChatEntry.matrix) and matrix <State>, <Members>. */
function changed(ctx: MockContext, jid: string): void {
    const w = matrixWorld(ctx);
    const chat = ctx.chats.find((c) => bare(c.jid) === bare(jid));
    if (chat) {
        chat.matrix = row(w, jid);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    }
    ctx.emit('matrix', 'State', { acc: ctx.acc, jid: bare(jid), encrypted: w.rooms.get(bare(jid))?.encrypted ?? false, attention: waiting(w, jid) });
    ctx.emit('matrix', 'Members', { acc: ctx.acc, jid: bare(jid) });
}

function msg(over: Partial<Message> & Pick<Message, 'timestamp' | 'is_outgoing'>): Message {
    return { edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, ...over };
}

function bobKey(w: MatrixWorld, id: string): string {
    return (w.devices.get('@bob:matrix.org') ?? []).find((d) => d.device_id === id)?.ed25519 ?? '';
}

/** The waiting message, as it reads once its key came. */
const UTD_TS_OFFSET = 2 * MINUTE;
const UTD_TEXT = 'The key came after all: this one was waiting for it.';

function addWorld(ctx: MockContext): void {
    const w = matrixWorld(ctx);
    if (w.added) return;
    w.added = true;
    // The domain lists the gateway from now on, and says so.
    ctx.emit('search', 'Services', { acc: ctx.acc, services: addMockService(MATRIX_SERVICE) as unknown as JsonValue });
    const now = nowUs();
    const phone = bobKey(w, 'BOBPHONE01');
    const desk = bobKey(w, 'BOBDESKTOP');
    const carol = (w.devices.get('@carol:matrix.org') ?? [])[0]!.ed25519;
    ctx.history[MATRIX_BOB] = [
        msg({ timestamp: now - 30 * MINUTE, is_outgoing: false, from_jid: MATRIX_BOB, content: { type: 'text', body: 'Hi Ann, writing from Element.' }, encryption: 'matrix', sender_fp: phone }),
        msg({ timestamp: now - 28 * MINUTE, is_outgoing: true, content: { type: 'text', body: 'Hello Bob! This is end-to-end encrypted on Matrix.' }, encryption: 'matrix', sender_fp: '', server_status: '', remote_status: 'read' }),
        msg({ timestamp: now - 20 * MINUTE, is_outgoing: false, from_jid: MATRIX_BOB, retracted: true, has_history: true, encryption: 'matrix', sender_fp: desk }),
        msg({ timestamp: now - UTD_TS_OFFSET, is_outgoing: false, from_jid: MATRIX_BOB, unreadable: 'matrix_key', content: { type: 'text', body: '' } }),
        // A file of his, Matrix's EncryptedFile: an mxc with its iv, key and
        // hash in the fragment, fetched through the gateway on a tap.
        msg({
            timestamp: now - MINUTE,
            is_outgoing: false,
            from_jid: MATRIX_BOB,
            content: share({ url: MATRIX_FILE_URL, name: 'minutes.pdf', mime: 'application/pdf', size: 48_213 }),
            encryption: 'matrix',
            sender_fp: phone,
        }),
    ];
    ctx.history[MATRIX_DAVE] = [msg({ timestamp: now - 3 * 60 * MINUTE, is_outgoing: false, from_jid: MATRIX_DAVE, content: { type: 'text', body: 'Plain old Matrix, no encryption here.' } })];
    ctx.history[MATRIX_ROOM] = [
        msg({ timestamp: now - 50 * MINUTE, is_outgoing: false, from_jid: `${MATRIX_ROOM}/bob:matrix.org`, nick: 'bob:matrix.org', content: { type: 'text', body: 'Welcome to the lounge.' }, encryption: 'matrix', sender_fp: phone }),
        msg({ timestamp: now - 45 * MINUTE, is_outgoing: false, from_jid: `${MATRIX_ROOM}/carol:matrix.org`, nick: 'carol:matrix.org', content: { type: 'text', body: 'Verified and all.' }, encryption: 'matrix', sender_fp: carol }),
    ];
    const entry = (jid: string, name: string, groupchat: boolean, last: Message): ChatEntry => ({
        jid,
        name,
        source: groupchat ? 'bookmarks' : 'roster',
        ...(groupchat ? {} : { subscription: 'both' }),
        groupchat,
        ...(groupchat ? { room_state: 'joined' } : {}),
        autojoin: groupchat,
        last_activity: last.timestamp,
        last_message: last,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        matrix: row(w, jid),
        // The gateway carries calls (https://ns.another.im/matrix-e2e/0#calls): a 1:1 is callable.
        ...(groupchat ? {} : { callable: true }),
    });
    const chats = [
        entry(MATRIX_BOB, 'Bob (Matrix)', false, ctx.history[MATRIX_BOB]![1]!),
        entry(MATRIX_DAVE, 'Dave (Matrix)', false, ctx.history[MATRIX_DAVE]![0]!),
        entry(MATRIX_ROOM, 'Matrix lounge', true, ctx.history[MATRIX_ROOM]![1]!),
    ];
    for (const c of chats) {
        ctx.chats.push(c);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: c as unknown as JsonValue });
    }
}

mockHandler('mock.matrix', (_args, ctx) => {
    addWorld(ctx);
    return null;
});

// `make dev` shows the Matrix chats; a quiet page (tests, the smoke) asks.
mockStartup((ctx) => {
    if (ctx.scripted) addWorld(ctx);
});

mockHandler('matrix.state', (args, ctx) => {
    const w = matrixWorld(ctx);
    const jid = bare(String(args.jid ?? ''));
    const room = w.rooms.get(jid);
    // Any other chat between XMPP accounts (megolm/0): not Megolm, its peer with no Megolm device.
    if (!room) {
        if (atGateway(jid) || !jid.includes('@') || ctx.chats.find((c) => bare(c.jid) === jid)?.groupchat) throw new Error('MATRIX NO_CHAT');
        const peer = `@${jid.split('@')[0]}:${jid.split('@')[1]}`;
        return {
            jid,
            room_id: '',
            encrypted: false,
            algorithm: '',
            direct: true,
            members: [member(w, MATRIX_OWN), { mxid: peer, jid, name: '', verified: false, devices: [] }],
            own_device: 'ANNDESKTOP',
            own_verified: true,
            attention: 0,
            gateway: false,
            can_encrypt: false,
            reason: 'no_devices',
        } as unknown as JsonValue;
    }
    const off = isOff(ctx);
    const devices = room.members.filter((m) => m !== MATRIX_OWN).every((m) => (w.devices.get(m) ?? []).length > 0);
    return {
        jid,
        room_id: jid.startsWith('!') ? `${jid.split('%')[0]}:matrix.org` : `!dm${jid.length}:matrix.org`,
        encrypted: room.encrypted,
        algorithm: room.encrypted ? 'm.megolm.v1.aes-sha2' : '',
        direct: room.direct,
        members: off ? [] : members(w, jid),
        own_device: off ? '' : 'ANNDESKTOP',
        own_verified: true,
        attention: waiting(w, jid),
        gateway: atGateway(jid),
        can_encrypt: !room.encrypted && devices,
        reason: room.encrypted || devices ? '' : 'no_devices',
    } as unknown as JsonValue;
});

/**
 * A device's trust changed elsewhere (a scanned OMEMO code, a verification
 * on another device): the world takes it and libtacky says <DeviceTrust>.
 *
 *     anotherim.backend.notify('mock', 'deviceTrust', { mxid, device, trust })
 *     anotherim.backend.notify('mock', 'deviceTrust', { mxid: '@ann:another.im', device: 'ANNPHONE00', trust: 'verified', compared: 0 })
 */
mockHandler('mock.deviceTrust', (args, ctx) => {
    // `compared` 0: one of ours the user only marked (libtacky 1.5).
    const compared = args.compared === undefined ? {} : { compared: !!Number(args.compared) };
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '');
    const id = String(args.device ?? '');
    const trust = String(args.trust ?? 'unverified') as MatrixTrust;
    w.devices.set(
        mxid,
        (w.devices.get(mxid) ?? []).map((d) => (d.device_id === id ? { ...d, trust, ...compared } : d)),
    );
    ctx.emit('matrix', 'DeviceTrust', { acc: ctx.acc, mxid, device: id, trust });
    return null;
});

/** Pavel's Megolm world (see the head of this file). */
mockHandler('mock.megolmChat', (_args, ctx) => {
    const w = matrixWorld(ctx);
    if (w.rooms.has(MEGOLM_PEER)) return null;
    w.devices.set(MEGOLM_PEER_MXID, [
        { ...device(MEGOLM_PEER_MXID, MEGOLM_PEER_DEVICE, 'Pavel phone', 'unverified'), omemo_device: MEGOLM_PEER_OMEMO, bound: true },
        // His old laptop, gone from his node (kept, marked gone).
        { ...device(MEGOLM_PEER_MXID, MEGOLM_PEER_GONE, 'Old laptop', 'unverified'), gone: true },
    ]);
    w.names.set(MEGOLM_PEER_MXID, 'Pavel');
    w.rooms.set(MEGOLM_PEER, { encrypted: false, direct: true, members: [MATRIX_OWN, MEGOLM_PEER_MXID] });
    ctx.emit('matrix', 'Members', { acc: ctx.acc, jid: MEGOLM_PEER });
    return null;
});

/**
 * megolm/0's MUX channel mode (megolm-0 §5.2): the MUX service advertises
 * https://ns.another.im/megolm/0 once `mode` is said, and this device has no
 * Megolm device while `device` is false (own_keys answers no device_id):
 *
 *     anotherim.backend.notify('mock', 'megolmMode', { mode: true, device: true })
 */
function modeWorld(ctx: Pick<MockContext, 'state'>): { mode: boolean; device: boolean } {
    let w = ctx.state.get('megolm-mode') as { mode: boolean; device: boolean } | undefined;
    if (!w) ctx.state.set('megolm-mode', (w = { mode: false, device: true }));
    return w;
}

mockHandler('mock.megolmMode', (args, ctx) => {
    const w = modeWorld(ctx);
    const had = w.device;
    if (typeof args.mode === 'boolean') w.mode = args.mode;
    if (typeof args.device === 'boolean') w.device = args.device;
    // This device's keys made, registered and cross-signed: libtacky's <OwnKeysReady>.
    if (w.device && !had) ctx.emit('matrix', 'OwnKeysReady', { acc: ctx.acc });
    return null;
});

/*
 * A Megolm message from Pavel in his chat while it is OMEMO's (megolm-0
 * §5.1): read and shown, the chat kept OMEMO, and `<MegolmOffer>` once,
 * for the host to offer the switch (`set_encrypted`). His world first, as
 * `megolmChat` makes it.
 */
mockHandler('mock.megolmMessage', (args, ctx) => {
    const w = matrixWorld(ctx);
    if (!w.rooms.has(MEGOLM_PEER)) findMockHandler('mock.megolmChat')?.({}, ctx);
    const row = msg({
        timestamp: nowUs(),
        is_outgoing: false,
        from_jid: MEGOLM_PEER,
        content: { type: 'text', body: String(args.body ?? 'Sent from my Megolm phone.') },
        encryption: 'matrix',
        sender_fp: (w.devices.get(MEGOLM_PEER_MXID) ?? [])[0]?.ed25519 ?? '',
    });
    (ctx.history[MEGOLM_PEER] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: MEGOLM_PEER, message: row as unknown as JsonValue });
    if (!w.rooms.get(MEGOLM_PEER)?.encrypted && !w.offered) {
        w.offered = true;
        ctx.emit('matrix', 'MegolmOffer', { acc: ctx.acc, jid: MEGOLM_PEER, sender: MEGOLM_PEER });
    }
    return null;
});

/*
 * Carol, whom the user verified, signs in on a new device (`device`,
 * CAROLTABLET by default), unverified: <NewDevice>. The next send in a
 * chat she is in gives it no room key (`message.send:before` below).
 */
mockHandler('mock.matrixNewDevice', (args, ctx) => {
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '@carol:matrix.org');
    const id = String(args.device ?? 'CAROLTABLET');
    const list = w.devices.get(mxid) ?? [];
    if (!list.some((d) => d.device_id === id)) w.devices.set(mxid, [...list, device(mxid, id, 'Element (iPad)', 'unverified')]);
    ctx.emit('matrix', 'NewDevice', { acc: ctx.acc, mxid, device: id });
    for (const jid of chatsOf(w, mxid)) ctx.emit('matrix', 'Members', { acc: ctx.acc, jid });
    return null;
});

/*
 * A send in an encrypted Matrix chat gives the room key to no device of a
 * verified user that is not verified itself: `<KeyWithheld>`, once per
 * device and chat (libtacky tells it once per outbound session).
 */
mockHandler('message.send:before', (_args, ctx) => {
    const w = ctx.state.get('matrix') as MatrixWorld | undefined;
    if (!w) return;
    const jid = bare(ctx.jid);
    const room = w.rooms.get(jid);
    if (!room?.encrypted) return;
    if (isOff(ctx)) throw new MockRefusal('MESSAGE CARRIER_OFF matrix', 'this chat is encrypted with Megolm, which is off here (olm_enabled): nothing is sent in the clear');
    // Nobody but the user could read it: it does not go at all (matrixSeal).
    if (matrixSeal(ctx, jid)) return;
    for (const mxid of room.members) {
        if (!w.verifiedUsers.has(mxid) && !w.changed.has(mxid) && mxid !== MATRIX_OWN) continue;
        const devices = (w.devices.get(mxid) ?? []).filter((d) => d.trust !== 'verified' && !d.gone && !w.withheld.has(`${jid} ${d.device_id}`)).map((d) => d.device_id);
        if (!devices.length) continue;
        for (const d of devices) w.withheld.add(`${jid} ${d}`);
        ctx.emit('matrix', 'KeyWithheld', { acc: ctx.acc, jid, mxid, devices });
    }
});

/** Whether everybody else in the encrypted chat has a changed identity. */
function shut(w: MatrixWorld, jid: string): boolean {
    const room = w.rooms.get(bare(jid));
    const others = room?.encrypted ? room.members.filter((m) => m !== MATRIX_OWN) : [];
    return others.length > 0 && others.every((m) => w.changed.has(m));
}

const IDENTITY_FAILED = { server_status: 'failed', fail_reason: 'identity_changed', error: 'the identity of @bob:matrix.org changed since it was verified; verify it again or accept it, then send again' };

/** How a send of ours to an encrypted Matrix chat is stored where nobody may read it: failed at once; null for any other. */
export function matrixSeal(ctx: MockContext, jid: string): Partial<Message> | null {
    const w = ctx.state.get('matrix') as MatrixWorld | undefined;
    const why = w && (shut(w, jid) ? IDENTITY_FAILED : stranded(w, jid) ? STRANDED_FAILED : null);
    return why ? { encryption: 'matrix', ...why } : null;
}

/** Whether everybody else in the encrypted chat had a device verified and has none such now. */
function stranded(w: MatrixWorld, jid: string): boolean {
    const room = w.rooms.get(bare(jid));
    const others = room?.encrypted ? room.members.filter((m) => m !== MATRIX_OWN) : [];
    return others.length > 0 && others.every((m) => w.strict?.has(m) && !(w.devices.get(m) ?? []).some((d) => d.trust === 'verified'));
}

const STRANDED_FAILED = { server_status: 'failed', fail_reason: 'matrix', error: 'no device of @bob:matrix.org is trusted; verify or trust one, then send again' };

/*
 * Bob (`mxid`), one of whose devices the user had verified by hand, put the
 * app on anew: another device, unverified, under the same master key.
 */
mockHandler('mock.matrixReinstall', (args, ctx) => {
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '@bob:matrix.org');
    w.masters ??= new Map();
    (w.strict ??= new Set()).add(mxid);
    w.devices.set(mxid, [device(mxid, 'BOBAGAIN01', 'Element X (reinstalled)', 'unverified')]);
    for (const jid of chatsOf(w, mxid)) changed(ctx, jid);
    return null;
});

const resend = findMockHandler('message.resend')!;
mockHandler('message.resend', (args, ctx) => {
    const m = (ctx.history[ctx.jid] ?? []).find((x) => x.timestamp === Number(args.timestamp));
    const why = matrixSeal(ctx, ctx.jid);
    if (!m || !why) return resend(args, ctx);
    Object.assign(m, why);
    ctx.later(() => ctx.emit('message', 'Status', { acc: ctx.acc, jid: ctx.jid, timestamp: m.timestamp, ...(why as Record<string, JsonValue>) }));
    return null;
});

/*
 * Bob (`mxid`), whom the user had verified, set up his account anew: one new
 * device, unverified, under another master key. Said again, yet another key;
 * `quiet`, with nothing told, as a change libtacky hears of only with the
 * answer to `accept_identity`.
 */
mockHandler('mock.matrixIdentity', (args, ctx) => {
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '@bob:matrix.org');
    const n = w.nextTxn++;
    w.masters ??= new Map();
    w.masters.set(mxid, key(`${n}master${n}`));
    w.verifiedUsers.delete(mxid);
    w.changed.add(mxid);
    w.devices.set(mxid, [device(mxid, `NEWPHONE${n}`, 'Element X (new phone)', 'unverified')]);
    if (args.quiet) return null;
    ctx.emit('matrix', 'KeyChanged', { acc: ctx.acc, mxid, device: '' });
    for (const jid of chatsOf(w, mxid)) changed(ctx, jid);
    return null;
});

mockHandler('matrix.accept_identity', (args, ctx) => {
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '');
    if (w.masters && String(args.master_key ?? '') !== member(w, mxid).master_key) throw new MockRefusal('MATRIX KEY_MISMATCH', `${mxid} has another master key than the one accepted`);
    if (!w.changed.delete(mxid)) throw new MockRefusal('MATRIX NOT_CHANGED', `the identity of ${mxid} has not changed`);
    for (const jid of chatsOf(w, mxid)) changed(ctx, jid);
    return '';
});

const discoInfo = findMockHandler('disco.info');
mockHandler('disco.info', (args, ctx) => {
    const mode = modeWorld(ctx).mode;
    const clear = clearWorld(ctx).on;
    if ((!mode && !clear) || String(args.jid ?? '').toLowerCase() !== MUX_SERVICE) return discoInfo!(args, ctx);
    let got: { features?: string[] } | null = null;
    try {
        got = discoInfo!(args, ctx) as unknown as { features?: string[] } | null;
    } catch {
        // The fixture's service has no info of its own: the features alone.
    }
    return { identities: [], ...(got ?? {}), features: [...(got?.features ?? []), ...(mode ? [MEGOLM_NS] : []), ...(clear ? [CLEAR_NS] : [])] } as unknown as JsonValue;
});

// Pavel's OMEMO device names the Megolm device it is bound to, once his Megolm world is in.
const trustList = findMockHandler('omemo.trust_list');
mockHandler('omemo.trust_list', (args, ctx) => {
    const rows = trustList!(args, ctx) as unknown as Array<Record<string, JsonValue>>;
    if (ctx.jid !== MEGOLM_PEER || !matrixWorld(ctx).rooms.has(MEGOLM_PEER) || !Array.isArray(rows)) return rows as unknown as JsonValue;
    return rows.map((r) => (r.device === MEGOLM_PEER_OMEMO ? { ...r, megolm_device: MEGOLM_PEER_DEVICE } : r)) as unknown as JsonValue;
});

mockHandler('matrix.members', (args, ctx) => members(matrixWorld(ctx), String(args.jid ?? '')) as unknown as JsonValue);

mockHandler('matrix.devices', (args, ctx) => (matrixWorld(ctx).devices.get(String(args.mxid ?? '')) ?? []) as unknown as JsonValue);

/**
 * This device's cross-signing (own_keys' `cross_signing`, <CrossSigning>):
 * `ready` until said otherwise. `unavailable` is a device that got none of
 * the account's seeds (the reset row); a reset makes it `ready` again.
 *
 *     anotherim.backend.notify('mock', 'crossSigning', { state: 'unavailable' })
 */
function crossSigningWorld(ctx: Pick<MockContext, 'state'>): { state: string } {
    let w = ctx.state.get('cross-signing') as { state: string } | undefined;
    if (!w) ctx.state.set('cross-signing', (w = { state: 'ready' }));
    return w;
}

function setCrossSigning(ctx: MockContext, state: string): void {
    crossSigningWorld(ctx).state = state;
    ctx.emit('matrix', 'CrossSigning', { acc: ctx.acc, state });
}

mockHandler('mock.crossSigning', (args, ctx) => {
    setCrossSigning(ctx, String(args.state ?? 'ready'));
    return null;
});

mockHandler('matrix.own_keys', (_args, ctx) => {
    const own = matrixWorld(ctx).devices.get(MATRIX_OWN)![0]!;
    // No Megolm device here (a build without tacky::olm): `mock.megolmMode { device: false }`.
    if (!modeWorld(ctx).device) return { mxid: '', device_id: '', ed25519: '', curve25519: '', cross_signing_ready: false, cross_signing: 'waiting', master_key: '' };
    const xs = crossSigningWorld(ctx).state;
    return { mxid: MATRIX_OWN, device_id: own.device_id, ed25519: own.ed25519, curve25519: own.curve25519, cross_signing_ready: xs === 'ready', cross_signing: xs, master_key: key('annmaster') };
});

mockHandler('matrix.set_encrypted', (args, ctx) => {
    const w = matrixWorld(ctx);
    const jid = bare(String(args.jid ?? ''));
    const room = w.rooms.get(jid);
    if (!room) throw new Error('MATRIX NO_CHAT');
    room.encrypted = true;
    ctx.later(() => changed(ctx, jid));
    return '';
});

/** Every chat that has the user in it. */
function chatsOf(w: MatrixWorld, mxid: string): string[] {
    return [...w.rooms.entries()].filter(([, r]) => r.members.includes(mxid)).map(([jid]) => jid);
}

mockHandler('matrix.trust', (args: Args, ctx) => {
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '');
    const id = String(args.device ?? '');
    const trust = String(args.trust ?? 'unverified') as MatrixTrust;
    const list = w.devices.get(mxid) ?? [];
    w.devices.set(
        mxid,
        // Marked again, one whose codes were compared stays so; any other word ends it.
        list.map((d) => (d.device_id === id ? { ...d, trust, compared: trust === 'verified' && (!!args.compared_key || !!d.compared) && mxid === MATRIX_OWN } : d)),
    );
    ctx.later(() => {
        for (const jid of chatsOf(w, mxid)) changed(ctx, jid);
    });
});

function sasEmit(ctx: MockContext, txn: string, stage: string, extra: Record<string, JsonValue> = {}): void {
    const s = matrixWorld(ctx).sas.get(txn);
    if (!s) return;
    ctx.emit('matrix', 'Sas', {
        acc: ctx.acc,
        txn,
        mxid: s.mxid,
        device: s.device,
        stage,
        emoji: stage === 'keys' ? (MOCK_SAS_EMOJI as unknown as JsonValue) : [],
        decimal: stage === 'keys' ? [1903, 4471, 2186] : [],
        reason: '',
        ...extra,
    });
}

/** The other side's half after a start: their key, then the emoji to compare. */
function toKeys(ctx: MockContext, txn: string, from: 'ready' | 'started'): void {
    if (from === 'ready') ctx.later(() => sasEmit(ctx, txn, 'started'), 400);
    ctx.later(() => sasEmit(ctx, txn, 'keys'), from === 'ready' ? 800 : 400);
}

mockHandler('matrix.verify_user', (args, ctx) => {
    const w = matrixWorld(ctx);
    const mxid = String(args.mxid ?? '');
    const device = String(args.device ?? '');
    const txn = `mocktxn${w.nextTxn++}`;
    w.sas.set(txn, { mxid, device, ours: true });
    // The device of theirs that answers: the one asked, else their first (Bob's phone, Dave's only one).
    const answers = device || w.devices.get(mxid)?.[0]?.device_id || 'BOBPHONE01';
    ctx.later(() => sasEmit(ctx, txn, 'ready', { device: answers }), 400);
    ctx.later(() => toKeys(ctx, txn, 'ready'), 400);
    return { txn, mxid, device, stage: 'requested', emoji: [], decimal: [], reason: '' };
});

mockHandler('matrix.sas_accept', (args, ctx) => {
    const txn = String(args.txn ?? '');
    ctx.later(() => sasEmit(ctx, txn, 'ready'));
    toKeys(ctx, txn, 'ready');
    return '';
});

mockHandler('matrix.sas_match', (args, ctx) => {
    const w = matrixWorld(ctx);
    const txn = String(args.txn ?? '');
    const s = w.sas.get(txn);
    // One the mock did not start (a test's own <Sas>): taken, nothing follows.
    if (!s) return '';
    ctx.later(() => sasEmit(ctx, txn, 'mac'), 300);
    ctx.later(() => {
        // Their master key MACed: the user and every device of theirs verified.
        w.verifiedUsers.add(s.mxid);
        w.changed.delete(s.mxid);
        w.devices.set(
            s.mxid,
            (w.devices.get(s.mxid) ?? []).map((d) => ({ ...d, trust: 'verified' as MatrixTrust, compared: s.mxid === MATRIX_OWN })),
        );
        sasEmit(ctx, txn, 'done');
        for (const jid of chatsOf(w, s.mxid)) changed(ctx, jid);
    }, 700);
    return '';
});

/** A verification ended: told once, and the stages still on their way never come (sasEmit finds no session). */
function sasEnd(ctx: MockContext, txn: string, reason: string): void {
    ctx.later(() => {
        sasEmit(ctx, txn, 'cancelled', { reason });
        matrixWorld(ctx).sas.delete(txn);
    });
}

mockHandler('matrix.sas_mismatch', (args, ctx) => {
    sasEnd(ctx, String(args.txn ?? ''), 'm.mismatched_sas');
    return '';
});

mockHandler('matrix.sas_cancel', (args, ctx) => {
    sasEnd(ctx, String(args.txn ?? ''), 'm.user');
    return '';
});

mockHandler('matrix.reset_cross_signing', (_args, ctx) => {
    ctx.later(() => setCrossSigning(ctx, 'ready'));
    return '';
});

mockHandler('matrix.pull', () => '');

/** Our devices asked again: Ann's phone answers with the key, and the waiting row reads. */
function keyArrives(ctx: MockContext): void {
    const w = matrixWorld(ctx);
    const rows = ctx.history[MATRIX_BOB] ?? [];
    const i = rows.findIndex((m) => m.unreadable === 'matrix_key');
    if (i < 0) return;
    const was = rows[i]!;
    const { unreadable: _u, ...rest } = was;
    const now: Message = { ...rest, content: { type: 'text', body: UTD_TEXT }, encryption: 'matrix', sender_fp: bobKey(w, 'BOBPHONE01') };
    rows[i] = now;
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid: MATRIX_BOB, timestamp: now.timestamp, message: now as unknown as JsonValue });
}

mockHandler('matrix.request_keys', (_args, ctx) => {
    ctx.later(() => keyArrives(ctx), 600);
    return '';
});

mockHandler('mock.matrixKey', (_args, ctx) => {
    keyArrives(ctx);
    return null;
});

mockHandler('mock.matrixRequest', (args, ctx) => {
    const w = matrixWorld(ctx);
    const txn = `mockin${w.nextTxn++}`;
    w.sas.set(txn, { mxid: String(args.mxid ?? '@bob:matrix.org'), device: 'BOBPHONE01', ours: false });
    sasEmit(ctx, txn, 'requested');
    return null;
});

mockHandler('mock.matrixKeyChanged', (_args, ctx) => {
    const w = matrixWorld(ctx);
    w.devices.set(
        '@bob:matrix.org',
        (w.devices.get('@bob:matrix.org') ?? []).map((d) => (d.device_id === 'BOBPHONE01' ? { ...d, ed25519: key('BOBPHONE01new'), trust: 'blocked' as MatrixTrust } : d)),
    );
    ctx.emit('matrix', 'KeyChanged', { acc: ctx.acc, mxid: '@bob:matrix.org', device: 'BOBPHONE01' });
    for (const jid of chatsOf(w, '@bob:matrix.org')) changed(ctx, jid);
    return null;
});

mockHandler('mock.matrixWithheld', (_args, ctx) => {
    ctx.emit('matrix', 'DecryptFailed', {
        acc: ctx.acc,
        jid: MATRIX_BOB,
        reason: 'withheld',
        text: "Bob's app did not share the key with this device (it is not verified).",
    });
    return null;
});
