import { BOT_CARD, mockBot } from './content.js';
import type { JsonValue } from '../frames.js';
import type { VcardCard } from '../generated/api.js';
import type { ChatEntry, RosterItem } from '../model.js';
import { mockHandler, mockStartup, mockWorld, type MockContext } from './handlers.js';
import { ROSTER } from './fixtures.js';
import { parseXmppUri } from '../xmpp-uri.js';
import { mockAskCaptcha, mockCaptchaRoom } from './captcha.js';
import { MOCK_PASSWORD_ROOM, MOCK_ROOM_PASSWORD, mockJoinedRoom } from './rooms.js';
import { wireBool } from '../coerce.js';
import { mockAnonymous } from './guests.js';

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
        pinned: 0,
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

/*
 * Pins, as tacky's chatlist module keeps them: an ordered list of chat JIDs,
 * each entry's `pinned` its 1-based place in it. Every entry whose place
 * changed is re-emitted, an unpin included -- the rows behind it move up.
 */
function pins(ctx: MockContext): string[] {
    const kept = ctx.state.get('chatlist_pinned') as string[] | undefined;
    if (kept) return kept;
    // Before the first change, the pins the world's rows carry, in their places.
    return ctx.chats
        .filter((c) => (c.pinned ?? 0) > 0)
        .sort((a, b) => (a.pinned ?? 0) - (b.pinned ?? 0))
        .map((c) => c.jid);
}

function setPins(ctx: MockContext, next: string[]): void {
    ctx.state.set('chatlist_pinned', next);
    for (const chat of ctx.chats) {
        const place = next.indexOf(chat.jid) + 1;
        if ((chat.pinned ?? 0) === place) continue;
        chat.pinned = place;
        publish(ctx, chat);
    }
}

mockHandler('chatlist.pin', (args, ctx) => {
    const jid = String(args.jid ?? '');
    if (!ctx.chats.some((c) => c.jid === jid)) throw new Error(`no such chat: ${jid}`);
    const now = pins(ctx);
    if (!now.includes(jid)) setPins(ctx, [...now, jid]);
    return pins(ctx);
});

mockHandler('chatlist.unpin', (args, ctx) => {
    const jid = String(args.jid ?? '');
    setPins(
        ctx,
        pins(ctx).filter((j) => j !== jid),
    );
    return pins(ctx);
});

/*
 * A pinned chat moved to a place in the pin list (`chatlist move`): below 1
 * is the head, past the end the foot; the rows whose place changed are
 * re-emitted, and the place it already has changes nothing.
 */
mockHandler('chatlist.move', (args, ctx) => {
    const jid = String(args.jid ?? '');
    if (!ctx.chats.some((c) => c.jid === jid)) throw new Error(`no such chat: ${jid}`);
    const now = pins(ctx);
    const from = now.indexOf(jid);
    if (from < 0) throw new Error(`not pinned: ${jid}`);
    const rest = now.filter((j) => j !== jid);
    const at = Math.min(Math.max(Math.trunc(Number(args.place) || 0), 1), now.length) - 1;
    if (at !== from) setPins(ctx, [...rest.slice(0, at), jid, ...rest.slice(at)]);
    return pins(ctx);
});

/*
 * Closed chats, as tacky's chatlist module keeps them: the row stays, with
 * `closed` set, until it is reopened or a message arrives in it (the
 * history writers clear the flag).
 */
mockHandler('chatlist.close', (args, ctx) => {
    const jid = String(args.jid ?? '');
    const chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) throw new Error(`no such chat: ${jid}`);
    if (!chat.closed) {
        chat.closed = true;
        publish(ctx, chat);
    }
    return '';
});

mockHandler('chatlist.reopen', (args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === String(args.jid ?? ''));
    if (chat?.closed) {
        chat.closed = false;
        publish(ctx, chat);
    }
    return '';
});

/*
 * The user's own unread mark (chatlist.tcl `mark_unread`): the row comes
 * again with `marked_unread`, `unread` keeping the real count. A mark needs
 * a row, as a pin does; taking away one that is not there changes nothing.
 * Reading the chat here takes it away too (mock-transport's mark_own_read).
 */
mockHandler('chatlist.mark_unread', (args, ctx) => {
    const jid = String(args.jid ?? '');
    if (args.on === undefined || args.on === null || args.on === '') throw new Error('chatlist mark_unread needs -on, a boolean');
    const on = wireBool(args.on);
    const chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) {
        if (on) throw new Error(`no such chat: ${jid}`);
        return '';
    }
    if (!!chat.marked_unread === on) return '';
    if (on) chat.marked_unread = true;
    else delete chat.marked_unread;
    publish(ctx, chat);
    return '';
});

mockHandler('roster.add', (args, ctx) => {
    const jid = String(args.jid ?? '');
    let chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) {
        chat = blank(jid, {});
        ctx.chats.push(chat);
    }
    chat.source = 'roster';
    // The user's own name for them, as libtacky says it (`name_source`).
    if (args.name) {
        chat.name = String(args.name);
        chat.name_source = 'roster';
    }
    // The subscription goes out with the item; it stays asked until the
    // other side answers, which in this world is two seconds later.
    chat.subscription = chat.subscription === 'from' ? 'from' : 'none';
    chat.ask = 'subscribe';
    publish(ctx, chat);
    // The server's roster push: the item in the roster `roster get` answers,
    // told as roster.tcl tells it (<Changed>), which a contacts list reads.
    const roster = mockRoster(ctx);
    let item = roster.find((r) => r.jid === jid);
    if (!item) roster.push((item = { jid, approved: false, groups: [] }));
    if (args.name) item.name = String(args.name);
    item.subscription = chat.subscription;
    item.ask = 'subscribe';
    ctx.emit('roster', 'Changed', { acc: ctx.acc, action: 'add', jid });
    const asked = chat;
    const pushed = item;
    ctx.later(() => {
        asked.subscription = asked.subscription === 'from' ? 'both' : 'to';
        asked.ask = '';
        publish(ctx, asked);
        pushed.subscription = asked.subscription;
        pushed.ask = '';
        ctx.emit('roster', 'Changed', { acc: ctx.acc, action: 'update', jid });
    }, 2000);
});

/**
 * The roster `roster get` answers (mock-transport.ts), this transport's own
 * copy of the fixture once something changed it.
 */
export function mockRoster(ctx: Pick<MockContext, 'state'>): RosterItem[] {
    let roster = ctx.state.get('roster') as RosterItem[] | undefined;
    if (!roster) {
        roster = ROSTER.map((r) => ({ ...r, groups: [...r.groups] }));
        ctx.state.set('roster', roster);
    }
    return roster;
}

/*
 * As roster.tcl: what the call leaves out keeps its stored value (a groups
 * change keeps the name), and the server's push comes back as <Changed>.
 */
mockHandler('roster.item', (args, ctx) => {
    const jid = String(args.jid ?? '');
    const item = mockRoster(ctx).find((r) => r.jid === jid);
    if (item) {
        if ('name' in args) item.name = String(args.name ?? '');
        if (Array.isArray(args.groups)) item.groups = [...new Set(args.groups.map(String))].sort();
        ctx.later(() => ctx.emit('roster', 'Changed', { acc: ctx.acc, action: 'update', jid }), 10);
    }
    const chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat || (!('name' in args) && !Array.isArray(args.groups))) return;
    if ('name' in args) {
        chat.name = String(args.name ?? '');
        if (chat.name) chat.name_source = 'roster';
        // Their name over their messages follows (author.tcl resolves the roster name first).
        if (chat.name && (ctx.history[jid] ?? []).some((m) => m.from_jid === jid)) {
            ctx.emit('author', 'Changed', { acc: ctx.acc, chat: jid, from: jid, name: chat.name });
        }
    }
    // The row carries the roster item's groups, as chatlist.tcl's does.
    if (Array.isArray(args.groups) && item) chat.groups = [...item.groups];
    publish(ctx, chat);
});

mockHandler('roster.remove', (args, ctx) => {
    const jid = String(args.jid ?? '');
    // The server's push of the removal: gone from the roster `roster get` answers.
    const roster = mockRoster(ctx);
    const at = roster.findIndex((r) => r.jid === jid);
    if (at >= 0) {
        roster.splice(at, 1);
        ctx.emit('roster', 'Changed', { acc: ctx.acc, action: 'remove', jid });
    }
    const chat = ctx.chats.find((c) => c.jid === jid);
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
    // An anonymous account keeps no bookmarks (libtacky's bookmarks.tcl): the
    // room is joined, and listed by nothing -- no row until a message makes one.
    if (mockAnonymous(ctx.state).has(ctx.acc)) {
        if (args.autojoin === 1 || args.autojoin === true) {
            const bare = jid.replace(/\?join$/, '');
            ctx.later(() => ctx.emit('muc', 'Joined', { acc: ctx.acc, jid: bare }), 300);
        }
        return null;
    }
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
    if (args.autojoin === 0 || args.autojoin === false) room.autojoin = false;
    if (args.autojoin === 1 || args.autojoin === true) {
        room.autojoin = true;
        room.room_state = 'joining';
        room.room_reason = '';
        room.room_error = '';
        const joined = room;
        const bare = joined.jid.replace(/\?join$/, '');
        // A room that asks a CAPTCHA first (mock/captcha.ts) lets us in on the answer.
        if (mockCaptchaRoom(room.jid)) mockAskCaptcha(ctx, room);
        else if (bare === MOCK_PASSWORD_ROOM && String(args.password ?? '') !== MOCK_ROOM_PASSWORD) {
            // A password room refuses a join without its password, as XEP-0045 §7.2.6 has it.
            ctx.later(() => {
                joined.room_state = 'error';
                joined.room_error = 'not-authorized';
                joined.room_reason = 'A password is required to enter this room';
                publish(ctx, joined);
                ctx.emit('bookmarks', 'RoomState', { acc: ctx.acc, jid: bare, state: 'error', reason: joined.room_reason, error: 'not-authorized' });
            }, 300);
        }
        else ctx.later(() => {
            joined.room_state = 'joined';
            // In it now, a room the mock had no people for included (an invitation's).
            mockJoinedRoom(ctx, bare);
            publish(ctx, joined);
            ctx.emit('muc', 'Joined', { acc: ctx.acc, jid: joined.jid.replace(/\?join$/, '') });
            ctx.emit('bookmarks', 'RoomState', { acc: ctx.acc, jid: joined.jid.replace(/\?join$/, ''), state: 'joined', reason: '' });
        }, 900);
    }
    publish(ctx, room);
    ctx.emit('bookmarks', 'Changed', { acc: ctx.acc, action: 'update', jid: room.jid.replace(/\?join$/, '') });
});

/*
 * A room's XEP-0492 level and XEP-0469 pin, as its bookmark's extensions
 * carry them (bookmarks.tcl set_notification, pin): kept beside the row
 * and answered by `bookmarks get`, each change a <Changed> as the server's
 * notification would be.
 */
type BookmarkExtras = { notification: string; pinned: boolean; listed: string[] };
const bookmarkExtras = new WeakMap<ChatEntry, BookmarkExtras>();

export function mockBookmarkExtras(chat: ChatEntry): BookmarkExtras {
    return bookmarkExtras.get(chat) ?? { notification: 'unspecified', pinned: false, listed: [] };
}

function setExtras(ctx: MockContext, jid: string, v: Partial<BookmarkExtras>): void {
    const room = findRoom(ctx, jid);
    if (!room) throw new Error(`bookmarks: no bookmark for ${jid}`);
    bookmarkExtras.set(room, { ...mockBookmarkExtras(room), ...v });
    ctx.emit('bookmarks', 'Changed', { acc: ctx.acc, action: 'update', jid: room.jid.replace(/\?join$/, '') });
}

mockHandler('bookmarks.set_notification', (args, ctx) => {
    setExtras(ctx, String(args.jid ?? ''), { notification: String(args.value ?? 'unspecified') });
    return '';
});

mockHandler('bookmarks.pin', (args, ctx) => {
    const pinned = wireBool(args.pinned);
    const room = findRoom(ctx, String(args.jid ?? ''));
    if (room && mockBookmarkExtras(room).pinned === pinned) return '';
    setExtras(ctx, String(args.jid ?? ''), { pinned });
    return '';
});

/* A MUX room's channels shown in the chat list (bookmarks.tcl set_listed): the room's own JID and repeats left out. */
mockHandler('bookmarks.set_listed', (args, ctx) => {
    const room = String(args.jid ?? '').replace(/\?join$/, '').toLowerCase();
    const listed = [...new Set((Array.isArray(args.channels) ? args.channels : []).map((j) => String(j).toLowerCase()))].filter((j) => j !== room);
    setExtras(ctx, room, { listed });
    return '';
});

/* A room's groups (bookmarks.tcl set_groups): its bookmark's <folders/>, which its row carries as `groups`. */
mockHandler('bookmarks.set_groups', (args, ctx) => {
    const room = findRoom(ctx, String(args.jid ?? ''));
    const groups = [...new Set((Array.isArray(args.groups) ? args.groups : []).map((g) => String(g).trim()).filter(Boolean))].sort();
    if (!room) {
        // A room listed with no bookmark: libtacky's private list (folders-0 section 3).
        const bare = String(args.jid ?? '').toLowerCase();
        const row = ctx.chats.find((c) => c.groupchat && c.jid.toLowerCase().replace(/\?join$/, '') === bare);
        if (!row) throw new Error(`bookmarks set_groups: no bookmark for ${String(args.jid ?? '')}`);
        row.groups = groups;
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        return '';
    }
    if (groups.join('\n') === (room.groups ?? []).join('\n')) return '';
    room.groups = groups;
    publish(ctx, room);
    ctx.emit('bookmarks', 'Changed', { acc: ctx.acc, action: 'update', jid: room.jid.replace(/\?join$/, '') });
    return '';
});

mockHandler('bookmarks.leave', (args, ctx) => {
    const room = findRoom(ctx, String(args.jid ?? ''));
    if (!room) return;
    room.autojoin = false;
    room.room_state = 'idle';
    publish(ctx, room);
    ctx.emit('muc', 'Left', { acc: ctx.acc, jid: room.jid.replace(/\?join$/, '') });
    ctx.emit('bookmarks', 'Changed', { acc: ctx.acc, action: 'update', jid: room.jid.replace(/\?join$/, '') });
});

mockHandler('bookmarks.force_join', (args, ctx) => {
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

/*
 * As bookmarks.tcl's `remove`, whose -leave is 1 unless asked otherwise: a
 * room we are in or joining is left first (`muc <Left>`), then the bookmark
 * and its row go.
 */
mockHandler('bookmarks.remove', (args, ctx) => {
    const room = findRoom(ctx, String(args.jid ?? ''));
    const leave = args.leave !== 0 && args.leave !== false && args.leave !== '0';
    if (room && leave && (room.room_state === 'joined' || room.room_state === 'joining')) {
        room.room_state = 'idle';
        ctx.emit('muc', 'Left', { acc: ctx.acc, jid: room.jid.replace(/\?join$/, '') });
    }
    if (room) drop(ctx, room);
    ctx.emit('bookmarks', 'Changed', { acc: ctx.acc, action: 'remove', jid: String(args.jid ?? '').replace(/\?join$/, '') });
    return null;
});

/*
 * A stranger knocking: one pending request a moment after login, carrying
 * the nick and status XEP-0172 lets a request carry, and a public vCard with
 * a fuller name than the nick -- the card's two sources of who is asking.
 */
/** `vcard fetch` answers a whole VcardCard, every field present and empty when the card lacks it. */
const EMPTY_CARD: Required<VcardCard> = {
    fn: '',
    given: '',
    family: '',
    nickname: '',
    email: [],
    tel: [],
    url: '',
    org: '',
    orgunit: '',
    title: '',
    role: '',
    bday: '',
    desc: '',
};

const VCARDS: Record<string, VcardCard> = {
    'lena@example.org': { fn: 'Lena Kask', given: 'Lena', family: 'Kask', nickname: 'lena', email: ['lena@example.org'], org: 'Tcl meetup' },
};

mockStartup((ctx) => {
    if (mockWorld.showcase) return;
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

mockHandler('vcard.fetch', (args, ctx) => {
    // Nobody published anything is an empty answer, not an error (vcard.tcl).
    const jid = String(args.jid ?? '');
    return { ...EMPTY_CARD, ...VCARDS[jid], ...(mockBot(ctx, jid) ? BOT_CARD : {}) } as unknown as JsonValue;
});

/*
 * The four subscription verbs, as the server would answer them at once:
 * approve grants them our presence (from), deny refuses or revokes it,
 * unsubscribe withdraws our request or stops theirs coming (to), and
 * preapprove marks the item approved.
 */
function subscriptionEdit(ctx: MockContext, jid: string, edit: (chat: ChatEntry, sub: string) => void): void {
    const chat = ctx.chats.find((c) => c.jid === jid && !c.groupchat);
    if (!chat || chat.source !== 'roster') return;
    edit(chat, chat.subscription ?? 'none');
    publish(ctx, chat);
}

// Accepting asks back too, unless `reciprocate` is false,
// and the other side answers that at once, unasked: both.
mockHandler('roster.approve', (args, ctx) =>
    subscriptionEdit(ctx, String(args.jid ?? ''), (chat, sub) => {
        const back = args.reciprocate !== false && args.reciprocate !== 0 && args.reciprocate !== '0';
        chat.subscription = back || sub === 'to' || sub === 'both' ? 'both' : 'from';
    }),
);

/*
 * Our request to see theirs (RFC 6121 3.1): the server's roster push says
 * it is asked (a contact with no item gets one), and here, as with `add`,
 * the other side grants it two seconds later.
 */
mockHandler('roster.subscribe', (args, ctx) => {
    const jid = String(args.jid ?? '').split('/')[0]!;
    if (!jid) return;
    let chat = ctx.chats.find((c) => c.jid === jid && !c.groupchat);
    if (!chat) {
        chat = blank(jid, { source: 'roster', subscription: 'none' });
        ctx.chats.push(chat);
    }
    const sub = chat.subscription ?? 'none';
    if (sub === 'to' || sub === 'both') return;
    chat.source = 'roster';
    chat.ask = 'subscribe';
    publish(ctx, chat);
    const asked = chat;
    ctx.later(() => {
        if (asked.ask !== 'subscribe') return;
        asked.subscription = asked.subscription === 'from' ? 'both' : 'to';
        asked.ask = '';
        publish(ctx, asked);
    }, 2000);
});

mockHandler('roster.deny', (args, ctx) =>
    subscriptionEdit(ctx, String(args.jid ?? ''), (chat, sub) => {
        chat.subscription = sub === 'both' || sub === 'to' ? 'to' : 'none';
        chat.approved = false;
    }),
);

mockHandler('roster.unsubscribe', (args, ctx) =>
    subscriptionEdit(ctx, String(args.jid ?? ''), (chat, sub) => {
        chat.subscription = sub === 'both' || sub === 'from' ? 'from' : 'none';
        chat.ask = '';
    }),
);

mockHandler('roster.preapprove', (args, ctx) => {
    subscriptionEdit(ctx, String(args.jid ?? ''), (chat) => {
        chat.approved = true;
    });
    return '';
});

/*
 * The account-wide message search, over the mock's history: newest first,
 * case-insensitive, with `content.matches` in code points as messagestore
 * reports them, and the (timestamp, chat) cursor paging walks back from.
 */
mockHandler('message.search', (args, ctx) => {
    const query = String(args.query ?? '').toLowerCase();
    const limit = Number(args.limit ?? 30) || 30;
    const before = Number(args.before ?? 0);
    const beforeChat = String(args.before_chat_jid ?? '');
    const chatOnly = args.chat ? String(args.chat) : '';
    const hits: Array<Record<string, unknown>> = [];
    for (const [chat, rows] of Object.entries(ctx.history)) {
        if (chatOnly && chat !== chatOnly) continue;
        for (const m of rows) {
            if (m.retracted || !m.content) continue;
            const body = (m.content.type === 'media' ? m.content.caption : m.content.body) ?? '';
            const cps = [...body.toLowerCase()];
            const q = [...query];
            const matches: Array<{ offset: number; length: number }> = [];
            for (let i = 0; q.length && i + q.length <= cps.length; i++) {
                if (q.every((c, j) => cps[i + j] === c)) matches.push({ offset: i, length: q.length });
            }
            if (!matches.length) continue;
            hits.push({ ...m, chat_jid: chat, content: { ...m.content, matches } });
        }
    }
    const key = (h: Record<string, unknown>) => [Number(h.timestamp), String(h.chat_jid)] as const;
    hits.sort((a, b) => key(b)[0] - key(a)[0] || (key(b)[1] < key(a)[1] ? -1 : 1));
    const after = before
        ? hits.filter((h) => {
              const [ts, chat] = key(h);
              return ts < before || (ts === before && chat < beforeChat);
          })
        : hits;
    const page = after.slice(0, limit);
    const last = page.at(-1);
    return {
        messages: page as unknown as JsonValue,
        complete: after.length <= limit,
        last: last ? Number(last.timestamp) : 0,
        last_chat_jid: last ? String(last.chat_jid) : '',
        last_id: '',
        error: false,
        unsupported: false,
    };
});

mockHandler('message.cancel', () => null);

/*
 * XEP-0379 invitations, as roster.tcl makes and reads them: 27 base64url
 * characters of token in an `xmpp:` URI, and an accepted one answered with
 * the inviter's bare JID -- which then asks, and is let in.
 */
mockHandler('roster.invite', (_args, ctx) => {
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `xmpp:${ctx.acc}?roster;preauth=${token}`;
});

mockHandler('roster.accept_invite', (args, ctx) => {
    const uri = parseXmppUri(String(args.uri ?? ''));
    if (!uri) throw new Error('not an xmpp: URI');
    const jid = uri.jid.toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(jid)) throw new Error('the invitation names no account');
    let chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) {
        chat = blank(jid, { source: 'roster', subscription: 'none', ask: 'subscribe' });
        ctx.chats.push(chat);
    }
    publish(ctx, chat);
    return jid;
});

// This device's own key comes from mock/omemo.ts, which owns the OMEMO methods.
