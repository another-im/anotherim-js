import { mockPrivacyValue } from './privacy.js';
import type { JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import { mockHandler, mockStartup, mockWorld, type MockContext } from './handlers.js';
import { nowUs, TELEGRAM_PEER } from './fixtures.js';
import { BOT_CARD, mockBot } from './content.js';

/*
 * The profile screen's and the contacts-first gate's corner of the mock: the
 * frames the profile screen writes (`vcard get/set/set_name/clear_name`, `nick
 * publish`; `avatar publish` is the accounts mock's), and a stranger to meet
 * the gate. The broker is not the backend, so it is not here: `make dev`
 * signs in through `mock/sso-broker.ts`, which the Vite server answers.
 */

/**
 * Our own card as `vcard set` stores it: every field of a Profile, and who
 * may read it. `set_name`/`clear_name` (the profile screen's) touch the
 * names alone.
 */
type OwnCard = Record<string, JsonValue>;

const LISTS = ['email', 'tel', 'urls', 'impp'];

const TEXTS = ['fn', 'given', 'family', 'nickname', 'org', 'orgunit', 'title', 'role', 'street', 'postcode', 'locality', 'region', 'country', 'bday', 'desc', 'tz', 'pronouns'];

/** A whole VcardProfile, every field there and empty where the card says nothing, as `vcard get` answers; `url` the first of `urls`. */
function profile(over: Record<string, JsonValue>): Record<string, JsonValue> {
    const p: Record<string, JsonValue> = {};
    for (const k of TEXTS) p[k] = '';
    for (const k of LISTS) p[k] = [];
    const out: Record<string, JsonValue> = { ...p, access: '', source: '', fetched: true, updated: 0, ...over };
    out.url = (out.urls as JsonValue[])[0] ?? '';
    return out;
}

/** The showcase's own account (ann), as the README's pictures show her. */
const SHOWCASE_OWN: OwnCard = {
    fn: 'Ann Kask',
    given: 'Ann',
    family: 'Kask',
    pronouns: 'she/her',
    desc: 'Weekend hikes, book club on Thursdays.',
    email: ['ann@example.org'],
    urls: ['https://ann.example.org'],
    locality: 'Tallinn',
    country: 'Estonia',
    tz: 'Europe/Tallinn',
    access: 'contacts',
};

/**
 * Contacts' cards, made up: Pavel's is a full vCard4 one, Mira's an older
 * client's vcard-temp, Mari Kask's what a gateway says of a Telegram user;
 * the showcase's people have theirs. Anyone else published nothing.
 */
const PROFILES: Record<string, Record<string, JsonValue>> = {
    'pavel@another.im': {
        fn: 'Pavel Tamm',
        given: 'Pavel',
        family: 'Tamm',
        pronouns: 'he/him',
        desc: 'Duck pond regular. Writes Tcl since 8.0.',
        email: ['pavel@example.org'],
        tel: ['+372 5555 0101'],
        urls: ['https://pavel.example.org'],
        org: 'another.im',
        orgunit: 'Apps',
        title: 'Developer',
        locality: 'Tartu',
        country: 'Estonia',
        bday: '1990-04-17',
        tz: 'Europe/Tallinn',
        source: 'vcard4',
    },
    'mira@example.org': {
        fn: 'Mira Lind',
        desc: 'Ducks, mostly.',
        email: ['mira@example.org'],
        locality: 'Helsinki',
        country: 'Finland',
        tz: '+02:00',
        source: 'vcardtemp',
    },
    [TELEGRAM_PEER]: {
        fn: 'Mari Kask',
        nickname: '@marikask',
        desc: 'Photographer in Tallinn.',
        tel: ['+372 5555 0202'],
        bday: '--06-21',
        source: 'vcardtemp',
    },
    'lena@example.org': {
        fn: 'Lena Kask',
        given: 'Lena',
        family: 'Kask',
        nickname: 'lena',
        email: ['lena@example.org'],
        org: 'Tcl meetup',
        source: 'vcardtemp',
    },
    'tomas@another.im': {
        fn: 'Tomas Berg',
        pronouns: 'he/him',
        desc: 'Maps every trail before walking it.',
        tel: ['+46 70 555 01 23'],
        locality: 'Stockholm',
        country: 'Sweden',
        tz: 'Europe/Stockholm',
        source: 'vcard4',
    },
    'noor@example.net': {
        fn: 'Noor Haddad',
        title: 'Librarian',
        org: 'City Library',
        desc: 'Runs the Thursday book club.',
        urls: ['https://books.example.net'],
        locality: 'Riga',
        country: 'Latvia',
        tz: 'Europe/Riga',
        source: 'vcard4',
    },
    'jonas@another.im': {
        fn: 'Jonas Vaitkus',
        title: 'Product designer',
        org: 'another.im',
        email: ['jonas@example.org'],
        locality: 'Vilnius',
        country: 'Lithuania',
        bday: '1988-11-02',
        tz: 'Europe/Vilnius',
        source: 'vcard4',
    },
};

function card(ctx: MockContext): OwnCard | undefined {
    const had = ctx.state.get(`vcard:${ctx.acc}`) as OwnCard | undefined;
    if (had || !mockWorld.showcase) return had;
    ctx.state.set(`vcard:${ctx.acc}`, { ...SHOWCASE_OWN });
    return ctx.state.get(`vcard:${ctx.acc}`) as OwnCard;
}

/**
 * `vcard get`: our own card with no jid or our own (`{fetched, ...}`, as
 * the profile screen reads it, and who may see it), else a contact's.
 */
mockHandler('vcard.get', (args, ctx) => {
    const jid = String(args.jid ?? '');
    if (jid && jid !== ctx.acc) {
        const known = PROFILES[jid];
        const base = known ? profile(known) : profile({});
        // A TZ put in its place: `mock.vcardChanged`'s, else the page's `__ANOTHERIM_MOCK_TZ__` (the smoke's, so a chat is not night by the wall clock).
        const tz = ctx.state.get(`tz:${jid}`) ?? (globalThis as { __ANOTHERIM_MOCK_TZ__?: Record<string, unknown> }).__ANOTHERIM_MOCK_TZ__?.[jid];
        if (typeof tz === 'string') (base as Record<string, JsonValue>).tz = tz;
        return (mockBot(ctx, jid) ? { ...base, ...BOT_CARD, urls: [BOT_CARD.url] } : base) as JsonValue;
    }
    const c = card(ctx) ?? {};
    return profile({ jid: ctx.acc, access: 'contacts', source: Object.keys(c).length ? 'vcard4' : '', ...c });
});

/** `vcard set`: every field given replaces ours ("" or [] drops it), the rest kept; who may see it. */
mockHandler('vcard.set', (args, ctx) => {
    const next: OwnCard = { ...(card(ctx) ?? {}) };
    for (const k of TEXTS) if (typeof args[k] === 'string') next[k] = (args[k] as string).trim();
    for (const k of LISTS) if (Array.isArray(args[k])) next[k] = (args[k] as JsonValue[]).map(String).filter((x) => x.trim() !== '');
    if (args.access === 'public' || args.access === 'contacts') next.access = args.access;
    ctx.state.set(`vcard:${ctx.acc}`, next);
    ctx.later(() => ctx.emit('vcard', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
    return profile({ jid: ctx.acc, source: 'vcard4', updated: Date.now(), ...next });
});

/**
 * `vcard visibility`: the level chosen, else the vCard's
 * access read off the card, public or contacts.
 */
mockHandler('vcard.visibility', (_args, ctx) => {
    const chosen = ctx.state.get(`visibility:${ctx.acc}`);
    if (typeof chosen === 'string') return chosen;
    return card(ctx)?.access === 'public' ? 'public' : 'contacts';
});

/** `vcard set_visibility`: kept, and the card published again at public, or contacts for the other two. */
mockHandler('vcard.set_visibility', (args, ctx) => {
    const level = String(args.level ?? '');
    if (!['contacts', 'basic', 'public'].includes(level)) throw new Error(`level must be contacts, basic or public, not "${level}"`);
    ctx.state.set(`visibility:${ctx.acc}`, level);
    const c = card(ctx);
    if (c) ctx.state.set(`vcard:${ctx.acc}`, { ...c, access: level === 'public' ? 'public' : 'contacts' });
    ctx.later(() => ctx.emit('vcard', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
    return '';
});

/**
 * For a test or the console: `anotherim.backend.notify('mock', 'vcardChanged', { jid })`, as a contact's PEP notification would;
 * with `tz`, their card says that TZ from now on.
 */
mockHandler('mock.vcardChanged', (args, ctx) => {
    if (typeof args.tz === 'string' && args.jid) ctx.state.set(`tz:${String(args.jid)}`, args.tz);
    ctx.emit('vcard', 'Changed', { acc: ctx.acc, jid: String(args.jid ?? ctx.acc) });
    return null;
});

/*
 * Our vcard-temp name written (vcard.tcl set_name): once the server has it,
 * `vcard <Update>`, the account's own card changed.
 */
mockHandler('vcard.set_name', (args, ctx) => {
    ctx.state.set(`vcard:${ctx.acc}`, {
        ...(card(ctx) ?? {}),
        fn: String(args.fn ?? ''),
        given: String(args.given ?? ''),
        family: String(args.family ?? ''),
        nickname: String(args.nickname ?? ''),
    });
    ctx.later(() => ctx.emit('vcard', 'Update', { acc: ctx.acc }), 10);
    return {};
});

mockHandler('vcard.clear_name', (_args, ctx) => {
    const c = { ...(card(ctx) ?? {}) };
    for (const k of ['fn', 'given', 'family', 'nickname']) delete c[k];
    if (Object.keys(c).length) ctx.state.set(`vcard:${ctx.acc}`, c);
    else ctx.state.delete(`vcard:${ctx.acc}`);
    ctx.later(() => ctx.emit('vcard', 'Update', { acc: ctx.acc }), 10);
    return {};
});

/** The XEP-0172 nick, where `nick get` (the switch) reads it back. */
mockHandler('nick.publish', (args, ctx) => {
    ctx.state.set(`nick:${ctx.acc}`, String(args.nick ?? ''));
    ctx.later(() => ctx.emit('nick', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
    return null;
});

/**
 * Contacts' XEP-0172 nicks as their PEP nodes hold them: `nick fetch` reads
 * one into the cache `nick get` answers from, as nick.tcl does. Pavel goes
 * by Pasha; the rest publish none.
 */
const PEP_NICKS: Record<string, string> = { 'pavel@another.im': 'Pasha' };

mockHandler('nick.fetch', (args, ctx) => {
    const jid = String(args.jid ?? '');
    const nick = PEP_NICKS[jid] ?? '';
    if (nick) ctx.state.set(`nick:${jid}`, nick);
    return nick;
});

/**
 * When a stranger last wrote: two days ago. On 1 and 2 January that is last
 * year, whose date on the row is wider and cuts the address beside the name
 * (views/chat-list.ts, rowStamp); then two days ahead, so the row says a day
 * and a month on every day of the year.
 */
function strangerStamp(): number {
    const now = Date.now();
    const days = 2 * 24 * 3600_000;
    const lastYear = new Date(now - days).getFullYear() !== new Date(now).getFullYear();
    return (lastYear ? now + days : now - days) * 1000;
}

/**
 * Someone with history and no roster item: what a directory hit or an
 * invitation link leaves, and what the gate stands in front of. The roster
 * mock's `add` asks and, two seconds later, is granted.
 */
function addStranger(ctx: MockContext, jid = 'kadri.kask@another.im', name = 'Kadri Kask', body = ''): ChatEntry {
    const had = ctx.chats.find((c) => c.jid === jid);
    if (had) return had;
    const chat: ChatEntry = {
        jid,
        // The name their own message carried: nobody
        // vouched for it, so the app shows the address beside it.
        name,
        name_source: 'carried',
        source: 'free',
        subscription: 'none',
        groupchat: false,
        autojoin: false,
        last_activity: strangerStamp(),
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
    };
    if (body) chat.last_message = { timestamp: chat.last_activity, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: jid, content: { type: 'text', body } } as Message;
    ctx.chats.push(chat);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return chat;
}

/**
 * For the smoke test and the console: `anotherim.backend.notify('mock',
 * 'stranger', {})`; `{ jid, name }` brings another one, e.g. a Telegram user
 * calling themselves after a contact, and `body` a message of theirs in the
 * row's preview.
 */
mockHandler('mock.stranger', (args, ctx) => {
    const jid = typeof args.jid === 'string' && args.jid ? args.jid : undefined;
    const name = typeof args.name === 'string' && args.name ? args.name : undefined;
    addStranger(ctx, jid, name, String(args.body ?? ''));
    return null;
});

/*
 * A stranger writes a 1:1 message: what tacky does with it under
 * "Messages from strangers" (libtacky's `messages_from_strangers`, MEDIA.md
 * §5.4). Off, the default, it is dropped unread and told as `message
 * <Blocked>` with reason `stranger`; on, it is kept in a chat of its own.
 *
 *     anotherim.backend.notify('mock', 'strangerWrites', { jid: 'spam@example.com' })
 */
mockHandler('mock.strangerWrites', (args, ctx) => {
    const jid = String(args.jid ?? 'kadri.kask@another.im');
    const allowed = mockPrivacyValue(ctx.settings, ctx.acc, 'messages_from_strangers', ctx.state.get(`privacy-joined:${ctx.acc}`) === true).value;
    if (!allowed) {
        ctx.emit('message', 'Blocked', { acc: ctx.acc, from: `${jid}/phone`, reason: 'stranger' });
        return null;
    }
    const chat = addStranger(ctx, jid, String(args.name ?? '') || undefined);
    const row: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: jid,
        content: { type: 'text', body: String(args.body ?? 'Hi, is this the duck pond?') },
    };
    (ctx.history[jid] ??= []).push(row);
    chat.last_activity = row.timestamp;
    chat.last_message = row;
    chat.unread += 1;
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return null;
});

// A built page (the smoke test's) asks for the stranger, so the screens keep
// their three rows; `make dev` has nothing extra either.
mockStartup(() => undefined);
