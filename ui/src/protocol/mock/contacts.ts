import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';

/*
 * The roster and bookmark writers, as far as the chat list can see them: each
 * one lands as the `chatlist <Item>` or `<Remove>` tacky's chatlist module
 * would emit for it. All notifies, so nothing here returns anything.
 */

function blank(jid: string, over: Partial<ChatEntry>): ChatEntry {
    return {
        jid,
        name: '',
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
        ...over,
    };
}

/** The mock's rooms carry no `?join` (see fixtures.ts); a real one does. Either finds it. */
function findRoom(ctx: MockContext, jid: string): ChatEntry | undefined {
    const bare = jid.replace(/\?join$/, '');
    return ctx.chats.find((c) => c.groupchat && c.jid.replace(/\?join$/, '') === bare);
}

function publish(ctx: MockContext, chat: ChatEntry): void {
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
}

function drop(ctx: MockContext, chat: ChatEntry): void {
    ctx.chats.splice(ctx.chats.indexOf(chat), 1);
    ctx.emit('chatlist', 'Remove', { acc: ctx.acc, jid: chat.jid });
}

mockHandler('roster.add', (args, ctx) => {
    const jid = String(args.jid ?? '');
    let chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) {
        chat = blank(jid, {});
        ctx.chats.push(chat);
    }
    chat.source = 'roster';
    if (args.name) chat.name = String(args.name);
    // The subscription goes out with the item; it stays asked until the
    // other side answers, which in this world is two seconds later.
    chat.subscription = chat.subscription === 'from' ? 'from' : 'none';
    chat.ask = 'subscribe';
    publish(ctx, chat);
    const asked = chat;
    ctx.later(() => {
        asked.subscription = asked.subscription === 'from' ? 'both' : 'to';
        asked.ask = '';
        publish(ctx, asked);
    }, 2000);
});

mockHandler('roster.item', (args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === String(args.jid ?? ''));
    if (!chat) return;
    chat.name = String(args.name ?? '');
    publish(ctx, chat);
});

mockHandler('roster.remove', (args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === String(args.jid ?? ''));
    if (!chat) return;
    // History outlives the roster item: the chat stays, as a free one.
    if (ctx.history[chat.jid]?.length) {
        chat.source = 'free';
        chat.subscription = 'none';
        publish(ctx, chat);
    } else drop(ctx, chat);
});

mockHandler('bookmarks.item', (args, ctx) => {
    const jid = String(args.jid ?? '');
    let room = findRoom(ctx, jid);
    if (!room) {
        room = blank(`${jid.replace(/\?join$/, '')}?join`, {
            groupchat: true,
            source: 'bookmarks',
            name: jid.split('@')[0] ?? jid,
        });
        ctx.chats.push(room);
    }
    if ('name' in args) room.name = String(args.name ?? '');
    if (args.autojoin === 1 || args.autojoin === true) {
        room.autojoin = true;
        room.room_state = 'joining';
        room.room_reason = '';
        const joined = room;
        ctx.later(() => {
            joined.room_state = 'joined';
            publish(ctx, joined);
            ctx.emit('muc', 'Joined', { acc: ctx.acc, jid: joined.jid.replace(/\?join$/, '') });
        }, 900);
    }
    publish(ctx, room);
});

mockHandler('bookmarks.leave', (args, ctx) => {
    const room = findRoom(ctx, String(args.jid ?? ''));
    if (!room) return;
    room.autojoin = false;
    room.room_state = 'idle';
    publish(ctx, room);
    ctx.emit('muc', 'Left', { acc: ctx.acc, jid: room.jid.replace(/\?join$/, '') });
});

mockHandler('bookmarks.forceJoin', (args, ctx) => {
    const room = findRoom(ctx, String(args.jid ?? ''));
    if (!room) return null;
    room.room_state = 'joining';
    publish(ctx, room);
    ctx.later(() => {
        room.room_state = 'joined';
        publish(ctx, room);
    }, 900);
    return null;
});

mockHandler('bookmarks.remove', (args, ctx) => {
    const room = findRoom(ctx, String(args.jid ?? ''));
    if (room) drop(ctx, room);
});

/*
 * A stranger knocking: one pending request a moment after login, carrying
 * the nick and status XEP-0172 lets a request carry, and a public vCard with
 * a fuller name than the nick -- the card's two sources of who is asking.
 */
const VCARDS: Record<string, { fn: string; given: string; family: string; nickname: string }> = {
    'lena@example.org': { fn: 'Lena Kask', given: 'Lena', family: 'Kask', nickname: 'lena' },
};

mockStartup((ctx) => {
    ctx.later(() => {
        ctx.emit('roster', 'Subscribe', {
            acc: ctx.acc,
            jid: 'lena@example.org',
            type: 'subscribe',
            nick: 'lena',
            status: 'Hi, we met at the Tcl meetup',
            preauth: false,
        });
    }, 800);
});

mockHandler('vcard.fetch', (args) => {
    // Nobody published anything is an empty answer, not an error (vcard.tcl).
    return VCARDS[String(args.jid ?? '')] ?? { fn: '', given: '', family: '', nickname: '' };
});

mockHandler('roster.approve', () => null);

mockHandler('roster.deny', () => null);
