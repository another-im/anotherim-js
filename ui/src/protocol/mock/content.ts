import type { JsonValue } from '../frames.js';
import type { Message, MessageContent, Poll } from '../model.js';
import { DICE } from '../model.js';
import { attachment, nowUs, TELEGRAM_PEER } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * libtacky 1.1.5's richer content in the mock: the sends (send_contact,
 * send_dice, send_location with a venue, polls send/vote/close,
 * set_caption), `roster last_activity` for a gateway's contact, and
 * `mock content`, which puts one of every new row into a chat -- a venue, a
 * live location, a contact card, a die, two polls, a gateway's service
 * lines, hidden links and a spoiler, an album announced before its sources
 * -- for the tests and the WebKit smoke's screens.
 */

const ACC = 'ann@another.im';

function base(over: Partial<Message> & Pick<Message, 'content'>): Message {
    const timestamp = over.timestamp ?? nowUs();
    return {
        timestamp,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        ...over,
    };
}

/** An outgoing row stored and told, as libtacky's sends answer: its stamp. */
function sendRow(ctx: MockContext, jid: string, content: MessageContent, extra: Partial<Message> = {}): number {
    const row = base({ is_outgoing: true, server_status: '', own_id: `own-${nowUs()}`, from_jid: ctx.acc || ACC, content, ...extra });
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return row.timestamp;
}

function chatOf(args: Record<string, unknown>): string {
    return String(args.jid ?? args.chat ?? '').replace(/\?join$/, '');
}

function find(ctx: MockContext, jid: string, ts: unknown): Message | undefined {
    return (ctx.history[jid] ?? []).find((m) => m.timestamp === Number(ts));
}

function edited(ctx: MockContext, jid: string, row: Message): void {
    ctx.emit('message', 'Edited', { acc: ctx.acc, jid, timestamp: row.timestamp, message: row as unknown as JsonValue });
}

mockHandler('message.send_contact', (args, ctx) => {
    const jid = chatOf(args);
    const contactJid = String(args.contact_jid ?? '');
    const tel = (Array.isArray(args.tel) ? args.tel : []).map(String).slice(0, 8);
    if (!contactJid && !tel.length) throw new Error('send_contact: a contact_jid or a tel is needed');
    const name = String(args.name ?? '').slice(0, 256);
    const body = [`\u{1F464} ${name || contactJid}`, ...tel, ...(contactJid ? [`xmpp:${contactJid}`] : [])].join('\n');
    return sendRow(ctx, jid, { type: 'contact', jid: contactJid, name, tel, body });
});

mockHandler('message.send_dice', (args, ctx) => {
    const jid = chatOf(args);
    const emoji = String(args.emoji ?? '');
    const max = DICE[emoji];
    if (!max) throw new Error(`send_dice: not a die: ${emoji}`);
    const value = 1 + Math.floor(Math.random() * max);
    return sendRow(ctx, jid, { type: 'dice', emoji, value, body: `${emoji} ${value}` });
});

mockHandler('message.send_location', (args, ctx) => {
    const jid = chatOf(args);
    const lat = Number(args.lat);
    const lon = Number(args.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('send_location: lat and lon are numbers');
    const accuracy = Number(args.accuracy ?? 0) || 0;
    const name = String(args.name ?? '');
    const address = String(args.address ?? '');
    const geo = `geo:${lat},${lon}${accuracy ? `;u=${accuracy}` : ''}`;
    return sendRow(ctx, jid, {
        type: 'location',
        lat,
        lon,
        accuracy,
        name,
        address,
        text: String(args.text ?? ''),
        uri: '',
        body: name ? `${[name, address].filter(Boolean).join(', ')}\n${geo}` : geo,
    });
});

mockHandler('message.set_caption', (args, ctx) => {
    const jid = chatOf(args);
    const row = find(ctx, jid, args.timestamp);
    if (!row || !row.is_outgoing || row.content?.type !== 'media') throw new Error('set_caption: not a media row of ours');
    const caption = String(args.caption ?? '').trim();
    row.content.caption = caption;
    if (caption) row.caption_ts = row.caption_ts || nowUs();
    else delete row.caption_ts;
    row.edited = !!caption || row.edited;
    edited(ctx, jid, row);
    return caption ? String(row.caption_ts) : '';
});

/** A poll's counts from its votes, as libtacky folds them. */
function tally(p: Poll): void {
    if (p.results) return;
    const counts = p.options.map(() => 0);
    for (const choices of Object.values(p.votes)) for (const c of choices) counts[c] = (counts[c] ?? 0) + 1;
    p.counts = counts;
    p.total = Object.keys(p.votes).length;
}

function pollRow(ctx: MockContext, jid: string, id: string): Message | undefined {
    return (ctx.history[jid] ?? []).find((m) => m.content?.type === 'poll' && m.content.poll?.id === id);
}

mockHandler('polls.send', (args, ctx) => {
    const jid = chatOf(args);
    const question = String(args.question ?? '').trim();
    const options = (Array.isArray(args.options) ? args.options : []).map((o) => String(o).trim());
    if (!question || question.length > 300) throw new Error('polls send: a question of 1 to 300 characters');
    if (options.length < 2 || options.length > 12 || options.some((o) => !o || o.length > 100)) {
        throw new Error('polls send: 2 to 12 options of 1 to 100 characters');
    }
    const multiple = args.multiple === true || args.multiple === 1;
    const poll: Poll = {
        id: `poll-${nowUs()}`,
        question,
        options,
        multiple,
        anonymous: args.anonymous === true || args.anonymous === 1,
        quiz: false,
        closed: false,
        results: false,
        counts: options.map(() => 0),
        total: 0,
        my_choices: [],
        votes: {},
    };
    const body = `\u{1F4CA} ${question}\n${options.map((o, i) => `${i + 1}. ${o}`).join('\n')}${multiple ? '\n(several answers allowed)' : ''}`;
    return sendRow(ctx, jid, { type: 'poll', poll, body });
});

mockHandler('polls.vote', (args, ctx) => {
    const jid = chatOf(args);
    const row = pollRow(ctx, jid, String(args.id ?? ''));
    const p = row?.content?.poll;
    if (!row || !p) throw new Error('polls vote: no such poll');
    if (p.closed) throw new Error('polls vote: the poll is closed');
    const choices = (Array.isArray(args.choices) ? args.choices : []).map(Number);
    if (choices.some((c) => !Number.isInteger(c) || c < 0 || c >= p.options.length)) throw new Error('polls vote: a choice out of range');
    if (choices.length > 1 && !p.multiple) throw new Error('polls vote: one choice only');
    if (choices.length) p.votes[ctx.acc || ACC] = choices;
    else delete p.votes[ctx.acc || ACC];
    p.my_choices = choices;
    tally(p);
    ctx.emit('polls', 'Updated', { acc: ctx.acc, jid, poll: p as unknown as JsonValue, timestamp: row.timestamp });
    edited(ctx, jid, row);
    return null;
});

mockHandler('polls.close', (args, ctx) => {
    const jid = chatOf(args);
    const row = pollRow(ctx, jid, String(args.id ?? ''));
    const p = row?.content?.poll;
    if (!row || !p) throw new Error('polls close: no such poll');
    if (!row.is_outgoing) throw new Error('polls close: not our poll');
    p.closed = true;
    row.edited = true;
    row.edited_ts = nowUs();
    ctx.emit('polls', 'Updated', { acc: ctx.acc, jid, poll: p as unknown as JsonValue, timestamp: row.timestamp });
    edited(ctx, jid, row);
    return null;
});

mockHandler('roster.last_activity', (args) => {
    // The gateway knows when its users were last on Telegram; anyone else's
    // server answers as a server with no such record would.
    if (String(args.jid ?? '').endsWith('@telegram.another.im')) return { seconds: 3 * 3600 + 120, status: '' };
    throw new Error('item-not-found');
});

/** A small picture as a data: URI, for a tile's thumbnail before its source. */
function swatch(a: string, b: string): string {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='160' height='120'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${a}'/><stop offset='1' stop-color='${b}'/></linearGradient></defs><rect width='160' height='120' fill='url(#g)'/></svg>`;
    return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** The rows `mock content` puts into a chat: one of each, oldest first, a minute apart. */
export function contentRows(from: string, start: number): Message[] {
    const at = (i: number) => start + i * 60_000_000;
    const them = { from_jid: from, nick: 'Mari Kask' };
    const pinned = base({ ...them, timestamp: at(0), content: { type: 'text', body: 'See you at 8 by the fountain' } });
    return [
        pinned,
        base({ ...them, timestamp: at(1), reply_to_ts: pinned.timestamp, reply_body: 'See you at 8 by the fountain', content: { type: 'service', kind: 'pin', actor: from, attrs: {}, body: 'Mari pinned "See you at 8 by the fountain"' } }),
        base({
            ...them,
            timestamp: at(2),
            content: { type: 'location', lat: 59.4372, lon: 24.7454, accuracy: 0, name: 'Town Hall Square', address: 'Raekoja plats, 10146 Tallinn, Estonia', text: '', uri: 'https://foursquare.com/v/4b9d6a7af964a520e1a836e3', body: 'Town Hall Square, Raekoja plats, 10146 Tallinn, Estonia\ngeo:59.4372,24.7454' },
        }),
        base({
            ...them,
            timestamp: at(3),
            edited: true,
            edited_ts: at(3) + 90_000_000,
            content: { type: 'location', lat: 59.4401, lon: 24.7525, accuracy: 15, name: '', address: '', text: '', uri: '', live_until: Date.now() * 1000 + 3 * 3600 * 1_000_000, heading: 90, body: 'geo:59.4401,24.7525;u=15' },
        }),
        base({ ...them, timestamp: at(4), content: { type: 'contact', jid: '100200301@telegram.another.im', name: 'Jaan Tamm', tel: ['+372 5555 1234'], body: '\u{1F464} Jaan Tamm\n+372 5555 1234\nxmpp:100200301@telegram.another.im' } }),
        base({ ...them, timestamp: at(5), content: { type: 'dice', emoji: '\u{1F3B2}', value: 4, body: '\u{1F3B2} 4' } }),
        base({
            ...them,
            timestamp: at(6),
            content: {
                type: 'poll',
                body: '\u{1F4CA} Lunch?\n1. Pizza\n2. Ramen\n3. Salad',
                poll: { id: `tg-poll-${at(6)}`, question: 'Lunch?', options: ['Pizza', 'Ramen', 'Salad'], multiple: true, anonymous: false, quiz: false, closed: false, results: false, counts: [1, 2, 0], total: 3, my_choices: [], votes: { a: [0], b: [1], c: [1] } },
            },
        }),
        base({
            ...them,
            timestamp: at(7),
            content: {
                type: 'poll',
                body: '\u{1F4CA} The capital of Estonia?',
                poll: { id: `tg-quiz-${at(7)}`, question: 'The capital of Estonia?', options: ['Tartu', 'Tallinn', 'Narva'], multiple: false, anonymous: true, quiz: true, closed: true, results: true, counts: [2, 9, 1], total: 12, my_choices: [1], correct: [1], solution: 'Tallinn has been the capital since 1918.', votes: {} },
            },
        }),
        base({ ...them, timestamp: at(8), content: { type: 'service', kind: 'ttl', actor: from, attrs: { period: '86400' }, body: 'Mari set messages to auto-delete after 1 day' } }),
        base({
            ...them,
            timestamp: at(9),
            spans: [
                { kind: 'link', begin: 5, end: 15, href: 'https://another.im/docs' },
                { kind: 'spoiler', begin: 33, end: 50 },
            ],
            content: { type: 'text', body: 'Read the manual, and the ending: the butler did it' },
        }),
        base({
            ...them,
            timestamp: at(10),
            caption_ts: at(10) + 2_000_000,
            content: {
                type: 'media',
                caption: 'Our trip, more on the way',
                attachments: [
                    attachment({ url: '', type: 'image', name: 'IMG_1.jpg', mime: 'image/jpeg', size: 812_000, thumb: swatch('#3d7bd9', '#9ad0ff'), thumb_width: 160, thumb_height: 120 }),
                    attachment({ url: '', type: 'image', name: 'IMG_2.jpg', mime: 'image/jpeg', size: 640_000, thumb: swatch('#d97a3d', '#ffe09a'), thumb_width: 160, thumb_height: 120 }),
                    attachment({ url: '', type: 'file', name: 'tickets.pdf', mime: 'application/pdf', size: 120_000 }),
                ],
            },
        }),
        base({ ...them, timestamp: at(11), content: { type: 'service', kind: 'joined', actor: from, attrs: {}, body: 'Mari joined Telegram' } }),
    ];
}

mockHandler('mock.content', (args, ctx) => {
    const jid = String(args.jid ?? TELEGRAM_PEER);
    const rows = contentRows(jid, nowUs() - 20 * 60_000_000);
    const list = (ctx.history[jid] ??= []);
    for (const r of rows) {
        list.push(r);
        ctx.emit('message', 'New', { acc: ctx.acc, jid, message: r as unknown as JsonValue });
    }
    // The history is paged by stamp: kept in order, as the store keeps it.
    list.sort((a, b) => a.timestamp - b.timestamp);
    if (args.bot) ctx.state.set(BOT_KEY, true);
    // `fill`: the album's sources come, as anotherim-desktop's source
    // attachments fill the row (`message <Edited>`).
    if (args.fill) {
        const album = rows.find((r) => r.content?.type === 'media');
        ctx.later(() => {
            for (const a of album?.content?.attachments ?? []) a.url = `https://upload.example/${encodeURIComponent(a.name)}`;
            if (album) edited(ctx, jid, album);
        }, Number(args.fill) || 300);
    }
    return rows.map((r) => r.timestamp);
});

/*
 * The gateway contact of the fixtures (Mari Kask, TELEGRAM_PEER) as a bot
 * with a full profile once `mock content` ran with `bot: 1`: what tackygram
 * 0.3.5 says of a Telegram bot -- its vCard's About, phone, birthday,
 * @username and site, a client/bot identity, its /commands and its page's
 * commands. Read by contacts.ts (vcard fetch) and people.ts (disco info,
 * adhoc list and execute).
 */
const BOT_KEY = 'mock-content-bot';

export function mockBot(ctx: Pick<MockContext, 'state'>, jid: string): boolean {
    return jid === TELEGRAM_PEER && ctx.state.get(BOT_KEY) === true;
}

export const BOT_CARD = {
    desc: 'Weather in Tallinn, every morning.\nhttps://another.im/weather',
    tel: ['+372 5555 0000'],
    bday: '--03-12',
    nickname: '@tallinn_weather_bot',
    url: 'https://t.me/tallinn_weather_bot',
};

export const BOT_COMMANDS = [
    { node: 'bot:start', name: '/start — Start the bot', jid: TELEGRAM_PEER },
    { node: 'bot:today', name: '/today — The weather today', jid: TELEGRAM_PEER },
    { node: 'bot:week', name: '/week — The week ahead', jid: TELEGRAM_PEER },
    { node: 'block', name: 'Block', jid: TELEGRAM_PEER },
    { node: 'refresh', name: 'Refresh profile', jid: TELEGRAM_PEER },
    { node: 'restart', name: 'Restart', jid: TELEGRAM_PEER },
];

mockHandler('mock.bot', (_args, ctx) => {
    ctx.state.set(BOT_KEY, true);
    return null;
});
