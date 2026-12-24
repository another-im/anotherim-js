import type { Args, JsonValue } from '../frames.js';
import type { MtprotoChatInfo, MtprotoKey, MtprotoState } from '../generated/api.js';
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
 * read`), never fetched by itself. `mock mtprotoPeerAccepts` makes a
 * requested chat ready at once; `mtproto verify` keeps the user's
 * comparison.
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

interface Chat {
    state: string;
    ttl: number;
    role: string;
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
    });
    const entry = ctx.chats.find((x) => x.jid === jid);
    if (entry) {
        entry.mtproto_state = c.state;
        entry.mtproto_verified = !!c.verified;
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

mockHandler('mtproto.start', (args, ctx) => {
    const peer = String(args.jid ?? '');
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
        peer: chat.replace(/\+e2e--?\d+@/, '@'),
        owner: 'desktop',
        mine: true,
        state: c.state as MtprotoChatInfo['state'],
    }));
    // One more, owned by the phone: shown on Mari's page, never as a row here.
    return [...mine, { chat: TELEGRAM_PEER.replace('@', '+e2e-77@'), peer: TELEGRAM_PEER, owner: 'phone', mine: false, state: 'elsewhere' }] as unknown as JsonValue;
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

/** The peer took the request: the chat is ready. */
mockHandler('mock.mtprotoPeerAccepts', (args, ctx) => {
    const [jid, c] = chatOf(args, ctx);
    c.state = 'ready';
    moved(ctx, jid, c);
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
    // A Delta Chat contact's file, here as soon as its row is (mock/openpgp.ts).
    if (!held(ctx).has(url) && !url.startsWith('p2p:0d0d')) throw new Error('file is not on disk');
    return AVATARS['pavel@another.im']!.data;
});

mockHandler('mock.mtprotoOffer', (_args, ctx) => offer(ctx));

/*
 * The peer's app took a screenshot of the secret chat (`chat`, the ready
 * one by default): the notice row libtacky stores (`mtproto_screenshot`
 * by `peer`), then `<Screenshot>`.
 *
 *     anotherim.backend.notify('mock', 'mtprotoScreenshot', {})
 */
mockHandler('mock.mtprotoScreenshot', (args, ctx) => {
    const chat = String(args.chat ?? SECRET_CHAT);
    const id = stanzaId();
    const row: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: chat,
        own_id: id,
        content: { type: 'mtproto_screenshot', by: 'peer' },
    };
    (ctx.history[chat] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: chat, message: row as unknown as JsonValue });
    ctx.emit('mtproto', 'Screenshot', { acc: ctx.acc, chat, ids: [id] });
    return null;
});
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
        if (/\+e2e--?\d+@/.test(ctx.jid)) throw new Error(`MTPROTO REFUSED ${what}`);
        return inner?.(args, ctx);
    });
}
