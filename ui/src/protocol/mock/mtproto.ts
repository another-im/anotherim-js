import type { Args, JsonValue } from '../frames.js';
import type { MtprotoChatInfo, MtprotoDevice, MtprotoKey, MtprotoState } from '../generated/api.js';
import type { ChatEntry, Message } from '../model.js';
import { ACCOUNT, AVATARS, CHATS, HISTORY, TELEGRAM_PEER, nowUs, share } from './fixtures.js';
import { findMockHandler, mockHandler, mockStartup, type MockContext } from './handlers.js';
import { stanzaId } from './ids.js';

/*
 * Telegram secret chats as libtacky's `mtproto` module keeps them (the
 * design's §3.3, until the module lands): Mari Kask, the mock's Telegram
 * contact, is behind a gateway that relays them (her row's
 * `mtproto_capable`), and one secret chat with her is ready, with a
 * 30-second timer and three messages; `mock mtprotoOffer` has her offer
 * another, `mock mtprotoTyping` has her type, `mock mtprotoNudge` is the
 * gateway's offline nudge. A chat started here is `requested` and, in a
 * scripted run, `ready` two seconds later, as if she accepted on her phone.
 * Edits and reactions in a secret chat are refused, as libtacky refuses
 * them. The key is a fixed 36-byte hash, drawn as Telegram draws it. Mari
 * sent a picture, `mtproto:<id>/<chat tag>/<name>` as libtacky names
 * a secret chat's file: not on the device until it is opened (`file
 * download`, which the mock answers at once, the file then kept for `file
 * read`), never fetched by itself.
 *
 * The direct mode (experimental: a Telegram-style secret
 * chat with an XMPP contact's device): Pavel is online on two devices that
 * speak it (the picker), Mira on one (straight in), as the OTR mock has
 * them. A chat started with a device is `requested` and goes `ready` when
 * `mock mtprotoPeerAccepts` says so (or two seconds later in a scripted
 * run); `mtproto verify` keeps the user's comparison; `mock
 * mtprotoDirectOffer` has Pavel's laptop ask for one, `mock mtprotoLost`
 * has the peer's device lose a chat (ended, reason `lost`).
 */

/** The ready chat's JID: Mari's, on the gateway, chat 1001. */
export const SECRET_CHAT = TELEGRAM_PEER.replace('@', '+e2e-1001@');
/** The chat `mock mtprotoOffer` offers. */
export const OFFERED_CHAT = TELEGRAM_PEER.replace('@', '+e2e-2002@');

/** The key hash every mock chat shows: bytes 0..35 stepped so the picture has every colour. */
export const MOCK_KEY_HASH = Uint8Array.from({ length: 36 }, (_, i) => (i * 73 + 41) & 0xff);
export const MOCK_EMOJI = ['🐳', '🍀', '🚲', '🎈', '🦉'];

function b64(bytes: Uint8Array): string {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
}

/** The first 32 bytes as Telegram's key screen prints them: pairs, a gap after four, eight to a line. */
export function telegramHex(hash: Uint8Array): string {
    const lines: string[] = [];
    for (let row = 0; row < 4; row++) {
        const pairs = [...hash.slice(row * 8, row * 8 + 8)].map((b) => b.toString(16).padStart(2, '0').toUpperCase());
        lines.push(`${pairs.slice(0, 4).join(' ')}  ${pairs.slice(4).join(' ')}`);
    }
    return lines.join('\n');
}

const US = 1_000_000;
/** The fixtures' clock: an hour before Mari's last message, so the chat sits under hers. */
const BASE = (CHATS.find((c) => c.jid === TELEGRAM_PEER)?.last_activity ?? nowUs()) - 3600 * US;

function row(body: string, outgoing: boolean, ago: number, extra: Partial<Message> = {}): Message {
    const timestamp = BASE - ago * US;
    return {
        timestamp,
        is_outgoing: outgoing,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'mtproto',
        server_status: '',
        remote_status: outgoing ? 'read' : '',
        ...(outgoing ? { own_id: stanzaId() } : { nick: 'Mari Kask', from_jid: SECRET_CHAT }),
        content: { type: 'text', body },
        ...extra,
    } as Message;
}

/** Mari's picture in the ready chat: the chat tag is the first 16 hex digits of the chat JID's SHA-1. */
export const SECRET_PHOTO_URL = 'mtproto:5077001/3f1c9a07b2d45e86/harbour.png';

const secretRows: Message[] = [
    row('Tere! Is this the secret one?', false, 300),
    row('', false, 270, { content: share({ url: SECRET_PHOTO_URL, name: 'harbour.png', mime: 'image/png', size: 2_780, width: 48, height: 48 }) }),
    row('Yes: only my laptop and your phone have the key.', true, 240),
    row('Then this goes away 30 seconds after you read it.', false, 60, { ttl: 30 }),
];

/** The contacts whose devices speak the direct mode, best first. */
export const DIRECT_DEVICES: Record<string, MtprotoDevice[]> = {
    'pavel@another.im': [
        { jid: 'pavel@another.im/phone', resource: 'phone', show: 'available', client: 'Another IM' },
        { jid: 'pavel@another.im/laptop', resource: 'laptop', show: 'away', client: 'Another IM' },
    ],
    'mira@example.org': [{ jid: 'mira@example.org/desk', resource: 'desk', show: 'available', client: 'Another IM' }],
};

/** The chat `mock mtprotoDirectOffer` offers, from Pavel's laptop. */
export const DIRECT_OFFERED = 'pavel@another.im/mtproto-4242';

function secretEntry(jid: string, state: string, extra: Partial<ChatEntry> = {}): ChatEntry {
    const tail = HISTORY[jid]?.at(-1);
    return {
        jid,
        kind: 'mtproto',
        peer: TELEGRAM_PEER,
        name: 'Mari Kask',
        source: 'mtproto',
        groupchat: false,
        autojoin: false,
        last_activity: tail?.timestamp ?? nowUs(),
        ...(tail ? { last_message: tail } : {}),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: false,
        mtproto_state: state,
        mtproto_owner: 'desktop',
        ...extra,
    };
}

// The world: Mari's gateway relays secret chats, and one is ready.
HISTORY[SECRET_CHAT] = secretRows;
const mari = CHATS.find((c) => c.jid === TELEGRAM_PEER);
if (mari) mari.mtproto_capable = true;
CHATS.push(secretEntry(SECRET_CHAT, 'ready'));
for (const jid of Object.keys(DIRECT_DEVICES)) {
    const c = CHATS.find((x) => x.jid === jid);
    if (c) c.mtproto_direct_capable = true;
}

interface Chat {
    state: string;
    ttl: number;
    role: string;
    /** A direct chat's peer device (full JID); '' for a gateway's. */
    device?: string;
    verified?: boolean;
}

function chats(ctx: MockContext): Map<string, Chat> {
    let m = ctx.state.get('mtproto') as Map<string, Chat> | undefined;
    if (!m) {
        m = new Map([[SECRET_CHAT, { state: 'ready', ttl: 30, role: 'creator' }]]);
        ctx.state.set('mtproto', m);
    }
    return m;
}

function chatOf(args: Args, ctx: MockContext): [string, Chat] {
    const jid = String(args.chat ?? '');
    const c = chats(ctx).get(jid);
    if (!c) throw new Error(`no such secret chat: ${jid}`);
    return [jid, c];
}

function stateOf(c: Chat): MtprotoState {
    const ready = c.state === 'ready';
    return {
        state: c.state as MtprotoState['state'],
        role: c.role,
        owner: 'desktop',
        layer: 144,
        peer_layer: ready ? 144 : 46,
        ttl: c.ttl,
        key_hash: ready ? b64(MOCK_KEY_HASH) : '',
        emoji: ready ? [...MOCK_EMOJI] : [],
        hex: ready ? telegramHex(MOCK_KEY_HASH) : '',
        created: Math.floor(Date.now() / 1000) - 600,
        rekeyed_at: 0,
        reason: '',
        direct: !!c.device,
        device: c.device ?? '',
        verified: !!c.verified,
    };
}

/** `mtproto <State>`, and the row moved with it. */
function moved(ctx: MockContext, jid: string, c: Chat, reason = ''): void {
    const s = stateOf(c);
    ctx.emit('mtproto', 'State', {
        acc: ctx.acc,
        chat: jid,
        state: c.state,
        reason,
        owner: s.owner,
        key_hash: s.key_hash,
        emoji: s.emoji,
        ttl: c.ttl,
        layer: s.layer,
        verified: !!c.verified,
        direct: !!c.device,
    });
    const entry = ctx.chats.find((x) => x.jid === jid);
    if (entry) {
        entry.mtproto_state = c.state;
        if (c.device) entry.mtproto_verified = !!c.verified;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: entry as unknown as JsonValue });
    }
}

function addRow(ctx: MockContext, jid: string, state: string, extra: Partial<ChatEntry> = {}): void {
    if (ctx.chats.some((x) => x.jid === jid)) return;
    const entry = secretEntry(jid, state, { last_activity: nowUs(), ...extra });
    ctx.chats.push(entry);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: entry as unknown as JsonValue });
}

function dropRow(ctx: MockContext, jid: string): void {
    const i = ctx.chats.findIndex((x) => x.jid === jid);
    if (i >= 0) ctx.chats.splice(i, 1);
    delete ctx.history[jid];
    chats(ctx).delete(jid);
    ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid });
}

let seq = 3000;

/** A direct chat's row: the contact's name and picture, the device's resource. */
function directRow(ctx: MockContext, device: string): Partial<ChatEntry> {
    const bare = device.split('/')[0]!;
    const contact = ctx.chats.find((x) => x.jid === bare);
    return {
        peer: bare,
        name: contact?.name ?? bare.split('@')[0]!,
        mtproto_direct: true,
        mtproto_device: device.slice(bare.length + 1),
        mtproto_verified: false,
        mtproto_owner: '',
    };
}

mockHandler('mtproto.devices', (args) => (DIRECT_DEVICES[String(args.jid ?? '').split('/')[0]!] ?? []) as unknown as JsonValue);

mockHandler('mtproto.start', (args, ctx) => {
    const peer = String(args.jid ?? '');
    const bare = peer.split('/')[0]!;
    const devices = DIRECT_DEVICES[bare];
    if (devices) {
        let device = peer.includes('/') ? peer : '';
        if (!device) {
            if (devices.length > 1) throw new Error(`${bare} has ${devices.length} devices: choose one (mtproto devices)`);
            device = devices[0]!.jid;
        }
        if (!devices.some((d) => d.jid === device)) throw new Error(`${device} is offline`);
        const jid = `${bare}/mtproto-${++seq}`;
        const c: Chat = { state: 'requested', ttl: 0, role: 'creator', device, verified: false };
        chats(ctx).set(jid, c);
        addRow(ctx, jid, 'requested', directRow(ctx, device));
        moved(ctx, jid, c);
        if (ctx.scripted) {
            ctx.later(() => {
                c.state = 'ready';
                moved(ctx, jid, c);
            }, 2000);
        }
        return jid;
    }
    const entry = ctx.chats.find((x) => x.jid === peer);
    if (!entry?.mtproto_capable) throw new Error('MTPROTO REFUSED unsupported: the gateway does not relay Telegram secret chats');
    const jid = peer.replace('@', `+e2e-${++seq}@`);
    const c: Chat = { state: 'requested', ttl: 0, role: 'creator' };
    chats(ctx).set(jid, c);
    addRow(ctx, jid, 'requested');
    moved(ctx, jid, c);
    if (ctx.scripted) {
        ctx.later(() => {
            c.state = 'ready';
            moved(ctx, jid, c);
        }, 2000);
    }
    return jid;
});

mockHandler('mtproto.accept', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    if (c.state !== 'offered') throw new Error('MTPROTO NO_REQUEST');
    c.state = 'ready';
    moved(ctx, jid, c);
    return jid;
});

mockHandler('mtproto.decline', (args, ctx) => {
    const [jid] = chatOf(args, ctx);
    dropRow(ctx, jid);
    return 'declined';
});

mockHandler('mtproto.end', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    c.state = 'ended';
    moved(ctx, jid, c, 'owner');
    return 'ended';
});

// As libtacky, which never deletes a message: the chat ends and its rows
// leave it for the message archive
// (message <Cleared>); only a pending offer, which has none, goes.
mockHandler('mtproto.forget', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    if (c.state === 'offered') {
        dropRow(ctx, jid);
        return jid;
    }
    c.state = 'ended';
    ctx.history[jid] = [];
    moved(ctx, jid, c, 'owner');
    ctx.emit('message', 'Cleared', { acc: ctx.acc, jid });
    return jid;
});

mockHandler('mtproto.clear_history', (args, ctx) => {
    const [jid] = chatOf(args, ctx);
    ctx.history[jid] = [];
    ctx.emit('message', 'Cleared', { acc: ctx.acc, jid });
    return 'cleared';
});

mockHandler('mtproto.set_ttl', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    c.ttl = Math.max(0, Number(args.seconds ?? 0) || 0);
    moved(ctx, jid, c);
    return String(c.ttl);
});

mockHandler('mtproto.state', (args, ctx) => stateOf(chatOf(args, ctx)[1]) as unknown as JsonValue);

mockHandler('mtproto.fingerprint', (args, ctx) => {
    const [, c] = chatOf(args, ctx);
    if (c.state !== 'ready') throw new Error('MTPROTO NOT_READY');
    const key: MtprotoKey = {
        key_hash: b64(MOCK_KEY_HASH),
        identicon: b64(MOCK_KEY_HASH),
        hex: telegramHex(MOCK_KEY_HASH),
        emoji: MOCK_EMOJI,
    };
    return key as unknown as JsonValue;
});

mockHandler('mtproto.chats', (_args, ctx) => {
    const mine: MtprotoChatInfo[] = [...chats(ctx)].map(([chat, c]) => ({
        chat,
        peer: chat.includes('/') ? chat.split('/')[0]! : chat.replace(/\+e2e--?\d+@/, '@'),
        owner: c.device ? '' : 'desktop',
        mine: true,
        state: c.state as MtprotoChatInfo['state'],
        direct: !!c.device,
    }));
    // One more, owned by the phone: shown on Mari's page, never as a row here.
    return [...mine, { chat: TELEGRAM_PEER.replace('@', '+e2e-77@'), peer: TELEGRAM_PEER, owner: 'phone', mine: false, state: 'elsewhere', direct: false }] as unknown as JsonValue;
});

mockHandler('mtproto.pull', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    moved(ctx, jid, c);
    return '';
});

mockHandler('mtproto.rekey', () => '');

mockHandler('mtproto.verify', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    c.verified = args.verified === true || args.verified === 1;
    moved(ctx, jid, c);
    return c.verified;
});

/** Pavel's laptop asks for a Telegram-style secret chat. */
function directOffer(ctx: MockContext): void {
    if (chats(ctx).has(DIRECT_OFFERED)) return;
    const device = 'pavel@another.im/laptop';
    chats(ctx).set(DIRECT_OFFERED, { state: 'offered', ttl: 0, role: 'recipient', device, verified: false });
    addRow(ctx, DIRECT_OFFERED, 'offered', directRow(ctx, device));
    ctx.emit('mtproto', 'Request', {
        acc: ctx.acc,
        chat: DIRECT_OFFERED,
        peer: 'pavel@another.im',
        name: 'Pavel',
        date: Math.floor(Date.now() / 1000),
        direct: true,
        device,
    });
}

mockHandler('mock.mtprotoDirectOffer', (_args, ctx) => directOffer(ctx));

/** The peer's device took the request: the chat is ready. */
mockHandler('mock.mtprotoPeerAccepts', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    c.state = 'ready';
    moved(ctx, jid, c);
});

/** The peer's device no longer has the chat. */
mockHandler('mock.mtprotoLost', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    c.state = 'ended';
    moved(ctx, jid, c, 'lost');
});

/** Mari offers a secret chat, from her phone. */
function offer(ctx: MockContext): void {
    if (chats(ctx).has(OFFERED_CHAT)) return;
    chats(ctx).set(OFFERED_CHAT, { state: 'offered', ttl: 0, role: 'recipient' });
    addRow(ctx, OFFERED_CHAT, 'offered');
    ctx.emit('mtproto', 'Request', { acc: ctx.acc, chat: OFFERED_CHAT, peer: TELEGRAM_PEER, name: 'Mari Kask', date: Math.floor(Date.now() / 1000) });
}

/*
 * A secret chat's file: `file download` fetches it through the gateway (here
 * at once, with the progress libtacky's file <Update> gives) and answers ''
 * since it is kept sealed; `file read` answers its bytes once it is here,
 * else libtacky's "file is not on disk".
 */
function held(ctx: MockContext): Set<string> {
    let s = ctx.state.get('mtproto-files') as Set<string> | undefined;
    if (!s) ctx.state.set('mtproto-files', (s = new Set()));
    return s;
}

mockHandler('file.download', (args, ctx) => {
    const url = String(args.url ?? '');
    if (!/^mtproto:/i.test(url)) throw new Error('unsupported url scheme');
    if (args.auto === true || args.auto === 1) return '';
    const total = 2_780;
    ctx.emit('file', 'Update', { acc: ctx.acc, id: 1, url, direction: 'download', state: 'active', loaded: 0, total, encrypted: true, localpath: '' });
    held(ctx).add(url);
    ctx.emit('file', 'Update', { acc: ctx.acc, id: 1, url, direction: 'download', state: 'done', loaded: total, total, encrypted: true, localpath: '' });
    return '';
});

mockHandler('file.read', (args, ctx) => {
    const url = String(args.url ?? '');
    if (!held(ctx).has(url)) throw new Error('file is not on disk');
    return AVATARS['pavel@another.im']!.data;
});

mockHandler('mock.mtprotoOffer', (_args, ctx) => offer(ctx));
mockHandler('mock.mtprotoTyping', (args, ctx) => ctx.emit('mtproto', 'Typing', { acc: ctx.acc, chat: String(args.chat ?? SECRET_CHAT) }));
mockHandler('mock.mtprotoNudge', (args, ctx) => ctx.emit('mtproto', 'Nudge', { acc: ctx.acc, chat: String(args.chat ?? SECRET_CHAT) }));

// A scripted run: Mari offers one a while in.
mockStartup((ctx) => {
    if (ctx.acc === ACCOUNT && ctx.scripted) ctx.later(() => offer(ctx), 9000);
});

/*
 * What a secret chat cannot carry is refused, never sent: an edit, a
 * reaction. The rest of `message` goes as for any chat.
 */
for (const [method, what] of [
    ['message.edit', 'edit'],
    ['message.react', 'reaction'],
] as const) {
    const inner = findMockHandler(method);
    mockHandler(method, (args, ctx) => {
        if (/\/mtproto-\d+$|\+e2e--?\d+@/.test(ctx.jid)) throw new Error(`MTPROTO REFUSED ${what}`);
        return inner?.(args, ctx);
    });
}
