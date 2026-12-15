import type { JsonValue } from '../frames.js';
import type { Message, MessageContent, Poll } from '../model.js';
import { attachment, nowUs, TELEGRAM_PEER } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { stanzaId } from './ids.js';

/*
 * libtacky's richer content in the mock: the sends (send_contact,
 * send_location with a venue, polls send/vote/close/results (and
 * `mock polls`, a room's four polls, and `mock poll_vote`, someone's vote),
 * set_caption), `roster last_activity` for a gateway's contact, and
 * `mock content`, which puts one of every new row into a chat -- a venue, a
 * live location, a contact card, two polls, a gateway's service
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

/**
 * An outgoing row stored and told, as libtacky's sends answer: its stamp.
 * Inside the OMEMO envelope where the chat encrypts (send_contact,
 * send_location: "inside the OMEMO envelope in an encrypted chat"), and the
 * chat's row carrying it, as chatlist.tcl re-emits a chat on a new message.
 */
function sendRow(ctx: MockContext, jid: string, content: MessageContent, extra: Partial<Message> = {}): number {
    const sealed: Partial<Message> = ctx.encrypts?.(jid) ? { encryption: 'omemo', omemo_profiles: ['v2'] } : {};
    const row = base({ is_outgoing: true, server_status: '', own_id: stanzaId(), from_jid: ctx.acc || ACC, content, ...sealed, ...extra });
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    newTail(ctx, jid, row);
    return row.timestamp;
}

/** The chat's row with a new newest message, re-emitted (chatlist.tcl OnNewMessage); a closed chat comes back. */
function newTail(ctx: MockContext, jid: string, row: Message): void {
    const chat = ctx.chats.find((c) => c.jid.replace(/\?join$/, '') === jid);
    if (!chat || (chat.last_message && chat.last_message.timestamp > row.timestamp)) return;
    chat.last_message = row;
    chat.last_activity = row.timestamp;
    chat.closed = false;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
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
    else {
        delete row.caption_ts;
        delete row.caption_id;
    }
    row.edited = !!caption || row.edited;
    edited(ctx, jid, row);
    return caption ? String(row.caption_ts) : '';
});

/** A poll's counts from its votes (the reactions), as libtacky tallies them. */
function tally(p: Poll): void {
    if (p.results) return;
    for (const o of p.options) {
        o.count = 0;
        o.voters = [];
    }
    for (const [voter, choices] of Object.entries(p.votes)) {
        for (const c of choices) {
            const o = p.options[c];
            if (!o) continue;
            o.count += 1;
            o.voters.push(voter);
        }
    }
    p.total = Object.keys(p.votes).length;
}

/** A poll's change told as libtacky tells it: `polls <Updated>` with the whole poll, then the row's `message <Edited>`. */
function pollUpdated(ctx: MockContext, jid: string, row: Message, p: Poll): void {
    ctx.emit('polls', 'Updated', { acc: ctx.acc, jid, id: row.id ?? '', poll: p as unknown as JsonValue, timestamp: row.timestamp });
    edited(ctx, jid, row);
}

/** The emojis a poll's options vote with unless the sender names its own: 1️⃣ to 9️⃣. */
const POLL_EMOJIS = Array.from({ length: 9 }, (_, i) => `${i + 1}\uFE0F\u20E3`);

function pollRow(ctx: MockContext, jid: string, id: string): Message | undefined {
    return (ctx.history[jid] ?? []).find((m) => m.content?.type === 'poll' && m.content.poll?.id === id);
}

mockHandler('polls.send', (args, ctx) => {
    const jid = chatOf(args);
    const question = String(args.question ?? '').trim();
    const labels = (Array.isArray(args.options) ? args.options : []).map((o) => String(o).trim());
    if (!question || question.length > 300) throw new Error('polls send: a title of 1 to 300 characters');
    if (labels.length < 2 || labels.length > 20 || labels.some((o) => !o || o.length > 100)) {
        throw new Error('polls send: 2 to 20 options of 1 to 100 characters');
    }
    const own = (Array.isArray(args.emojis) ? args.emojis : []).map(String);
    const emojis = own.length ? own : POLL_EMOJIS;
    if (emojis.length < labels.length || new Set(emojis).size !== emojis.length) throw new Error('polls send: one emoji per option, all different');
    const description = String(args.description ?? '').trim();
    const allowMultiple = args.allow_multiple === true || args.allow_multiple === 1;
    const deadline = Number(args.deadline) || 0;
    if (deadline < 0 || !Number.isInteger(deadline)) throw new Error('polls send: -deadline is a time in microseconds');
    const poll: Poll = {
        id: `poll-${nowUs()}`,
        question,
        ...(description ? { description } : {}),
        options: labels.map((label, i) => ({ emoji: emojis[i], label, count: 0, voters: [] })),
        allow_multiple: allowMultiple,
        hide_results: args.hide_results === true || args.hide_results === 1,
        ...(deadline ? { deadline } : {}),
        closed: false,
        results: false,
        total: 0,
        my_choices: [],
        votes: {},
    };
    const body = [`\u{1F4CA} Poll: ${question}`, ...(description ? [description] : []), ...poll.options.map((o) => `${o.emoji} ${o.label}`)].join('\n');
    return sendRow(ctx, jid, { type: 'poll', poll, body });
});

mockHandler('polls.vote', (args, ctx) => {
    const jid = chatOf(args);
    const row = pollRow(ctx, jid, String(args.id ?? ''));
    const p = row?.content?.poll;
    if (!row || !p) throw new Error('polls vote: no such poll');
    if (p.closed) throw new Error('polls vote: the poll is closed');
    if (p.deadline && p.deadline <= nowUs()) throw new Error('polls vote: past the deadline');
    const choices = (Array.isArray(args.choices) ? args.choices : []).map(Number);
    if (choices.some((c) => !Number.isInteger(c) || c < 0 || c >= p.options.length)) throw new Error('polls vote: a choice out of range');
    if (choices.length > 1 && !p.allow_multiple) throw new Error('polls vote: one choice only');
    // Our vote under the key the tally names us by: our nick in a room, our JID in a 1:1 chat.
    const me = isRoom(jid) ? 'ann' : ctx.acc || ACC;
    if (choices.length) p.votes[me] = choices;
    else delete p.votes[me];
    p.my_choices = choices;
    // A vote that comes after the creator's answer counts the reactions again.
    if (!p.closed) p.results = false;
    tally(p);
    pollUpdated(ctx, jid, row, p);
    return null;
});

mockHandler('polls.close', (args, ctx) => {
    const jid = chatOf(args);
    const row = pollRow(ctx, jid, String(args.id ?? ''));
    const p = row?.content?.poll;
    if (!row || !p) throw new Error('polls close: no such poll');
    if (!row.is_outgoing) throw new Error('polls close: not our poll');
    // The close is a <poll-closed/> message of its own with the tally, which
    // closes the poll here at once (ours passes its check).
    p.closed = true;
    p.results = true;
    pollUpdated(ctx, jid, row, p);
    const close: Poll = {
        ...p,
        id: '',
        closes: p.id,
        verified: true,
        options: p.options.map((o) => ({ ...o })),
        my_choices: [],
        votes: {},
    };
    const body = [`\u{1F4CA} Poll closed: ${p.question}`, ...p.options.map((o) => `${o.emoji} ${o.label}: ${o.count}`)].join('\n');
    sendRow(ctx, jid, { type: 'poll', poll: close, body });
    return null;
});

/** The rooms of the mock, which `polls results` is for (one-to-one chats hold both ends' votes). */
function isRoom(jid: string): boolean {
    return jid.includes('@conference.');
}

mockHandler('polls.results', (args, ctx) => {
    const jid = chatOf(args);
    if (!isRoom(jid)) throw new Error('polls results: for a room\'s poll');
    const row = pollRow(ctx, jid, String(args.id ?? ''));
    const p = row?.content?.poll;
    if (!row || !p) throw new Error('polls results: no such poll');
    // Ours answers at once; another's creator answers with the tally as it
    // has it, which the mock's reactions already are.
    if (!row.is_outgoing) p.results = true;
    pollUpdated(ctx, jid, row, p);
    return p as unknown as JsonValue;
});

/** The room the smoke's polls go to unless told another. */
export const POLL_ROOM = 'tacky@conference.another.im';

/** A room's poll of someone else's, by nick, and its votes by nick (a room's tally names voters by their nicks). */
function roomPoll(jid: string, timestamp: number, nick: string, p: Partial<Poll> & Pick<Poll, 'question' | 'options'>): Message {
    const poll: Poll = {
        id: `room-poll-${timestamp}`,
        allow_multiple: false,
        hide_results: false,
        closed: false,
        results: false,
        total: 0,
        my_choices: [],
        votes: {},
        ...p,
    };
    tally(poll);
    const body = [`\u{1F4CA} Poll: ${poll.question}`, ...(poll.description ? [poll.description] : []), ...poll.options.map((o) => `${o.emoji} ${o.label}`)].join('\n');
    return base({ timestamp, nick, from_jid: `${jid}/${nick}`, server_id: poll.id, id: poll.id, content: { type: 'poll', poll, body } });
}

const opts = (...labels: string[]) => labels.map((label, i) => ({ emoji: POLL_EMOJIS[i]!, label, count: 0, voters: [] as string[] }));

/**
 * The room polls the tests and the WebKit smoke look at (`mock polls`): an
 * open one-answer poll of reed's that three voted in, a several-answer one
 * of mira's with a deadline, one of pavel's that hides its results until we
 * vote, and a closed one with its final tally. Our nick in the room is ann.
 */
export function roomPolls(jid: string, start: number): Message[] {
    const at = (i: number) => start + i * 60_000_000;
    return [
        roomPoll(jid, at(1), 'reed', { question: 'Release on Friday?', options: opts('Yes', 'No', 'Next week'), votes: { reed: [0], mira: [0], pavel: [2] } }),
        roomPoll(jid, at(2), 'mira', {
            question: 'Which talks do we record?',
            description: 'Pick all you would watch',
            options: opts('Tcl 9', 'OMEMO 2', 'Matrix bridge', 'Push'),
            allow_multiple: true,
            votes: { mira: [0, 1], reed: [1] },
            deadline: Date.now() * 1000 + 2 * 86_400_000_000,
        }),
        roomPoll(jid, at(3), 'pavel', { question: 'New room name?', options: opts('tacky', 'tacky-dev'), hide_results: true, votes: { pavel: [1], mira: [0], reed: [1] } }),
        roomPoll(jid, at(4), 'reed', {
            question: 'Meetup city',
            options: opts('Tartu', 'Tallinn'),
            votes: { reed: [0], mira: [1], pavel: [1], ann: [1] },
            my_choices: [1],
            closed: true,
        }),
    ];
}

mockHandler('mock.polls', (args, ctx) => {
    const jid = String(args.jid ?? POLL_ROOM);
    const list = (ctx.history[jid] ??= []);
    for (const r of roomPolls(jid, nowUs() - 10 * 60_000_000)) {
        list.push(r);
        ctx.emit('message', 'New', { acc: ctx.acc, jid, message: r as unknown as JsonValue });
    }
    list.sort((a, b) => a.timestamp - b.timestamp);
    return null;
});

/** Someone's vote on a poll (`mock poll_vote`, { jid, id, voter, choices }): their reactions, told as <Updated>. */
mockHandler('mock.poll_vote', (args, ctx) => {
    const jid = chatOf(args);
    const row = pollRow(ctx, jid, String(args.id ?? ''));
    const p = row?.content?.poll;
    if (!row || !p) throw new Error('mock poll_vote: no such poll');
    const choices = (Array.isArray(args.choices) ? args.choices : []).map(Number);
    const voter = String(args.voter ?? 'mira');
    if (choices.length) p.votes[voter] = choices;
    else delete p.votes[voter];
    p.results = false;
    tally(p);
    pollUpdated(ctx, jid, row, p);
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
        base({
            ...them,
            timestamp: at(6),
            content: {
                type: 'poll',
                body: '\u{1F4CA} Poll: Lunch?\n\u{1F355} Pizza\n\u{1F35C} Ramen\n\u{1F957} Salad',
                poll: {
                    id: `tg-poll-${at(6)}`,
                    question: 'Lunch?',
                    options: [
                        { emoji: '\u{1F355}', label: 'Pizza', count: 1, voters: ['a'] },
                        { emoji: '\u{1F35C}', label: 'Ramen', count: 2, voters: ['b', 'c'] },
                        { emoji: '\u{1F957}', label: 'Salad', count: 0, voters: [] },
                    ],
                    allow_multiple: true,
                    hide_results: false,
                    closed: false,
                    results: false,
                    total: 3,
                    my_choices: [],
                    votes: { a: [0], b: [1], c: [1] },
                    // Open for a day: its card says when it ends.
                    deadline: at(6) + 86_400_000_000,
                },
            },
        }),
        base({
            ...them,
            timestamp: at(7),
            content: {
                type: 'poll',
                body: '\u{1F4CA} Poll closed: Where shall we meet?\n1\uFE0F\u20E3 Tartu: 2\n2\uFE0F\u20E3 Tallinn: 9\n3\uFE0F\u20E3 Narva: 1',
                poll: {
                    id: `tg-closed-${at(7)}`,
                    question: 'Where shall we meet?',
                    description: 'The summer trip, three days',
                    options: [
                        { emoji: '1\uFE0F\u20E3', label: 'Tartu', count: 2, voters: [] },
                        { emoji: '2\uFE0F\u20E3', label: 'Tallinn', count: 9, voters: [] },
                        { emoji: '3\uFE0F\u20E3', label: 'Narva', count: 1, voters: [] },
                    ],
                    allow_multiple: false,
                    hide_results: false,
                    closed: true,
                    results: true,
                    total: 12,
                    my_choices: [1],
                    votes: {},
                },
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
        // A XEP-0448 share whose encrypted source libtacky cannot open (1.2.5 Attachment.unreadable): url '', no Download.
        base({
            ...them,
            timestamp: at(12),
            content: { type: 'media', caption: '', attachments: [{ ...attachment({ url: '', type: 'file', name: 'minutes.pdf', mime: 'application/pdf', size: 48_000 }), unreadable: 'cipher' }] },
        }),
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
    // The newest of them is the chat's last message now (a service line never is: never the chat's preview).
    const newest = rows.filter((r) => r.content?.type !== 'service').reduce<Message | undefined>((a, r) => (!a || r.timestamp > a.timestamp ? r : a), undefined);
    if (newest) newTail(ctx, jid, newest);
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
 * says of a Telegram bot -- its vCard's About, phone, birthday,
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

/*
 * A gateway's Retry, as any sender may offer one (XEP-0439 on a notice of
 * a file it could not bridge; tackygram does): `mock retryNotice` {jid?,
 * fail?} lands, from the gateway contact (Mari Kask unless `jid`), a notice
 * offering one action, "Retry". Its press (`message select_action`) is
 * answered after RETRY_MS as such a sender answers: the notice corrected
 * to the file (`message <Edited>`, the action gone), or with `fail` the
 * press refused (`message <ActionRefused>` with its words), the notice as
 * it was. Any other row's press is answered by nobody, as a bot that says
 * nothing.
 */
const RETRY_KEY = 'mock.retryNotice';
export const RETRY_MS = 1500;
export const RETRY_NOTICE = '[Photo, 264 KB: could not be bridged; open it in the app it came from]';
export const RETRY_REFUSED = 'The message is no longer there.';

mockHandler('mock.retryNotice', (args, ctx) => {
    const jid = String(args.jid ?? TELEGRAM_PEER);
    const row = base({ id: stanzaId(), from_jid: jid, nick: 'Mari Kask', content: { type: 'text', body: RETRY_NOTICE }, actions: [{ id: '4242:media-photo', label: 'Retry' }] });
    (ctx.history[jid] ??= []).push(row);
    ctx.state.set(RETRY_KEY, { ts: row.timestamp, fail: !!args.fail });
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return row.id ?? '';
});

mockHandler('message.select_action', (args, ctx) => {
    const jid = chatOf(args);
    const row = find(ctx, jid, args.timestamp);
    const retry = ctx.state.get(RETRY_KEY) as { ts: number; fail: boolean } | undefined;
    if (!row || !retry || retry.ts !== row.timestamp) return null;
    const id = String(args.id);
    ctx.later(() => {
        if (retry.fail) {
            ctx.emit('message', 'ActionRefused', { acc: ctx.acc, chat: jid, id, message_id: row.id ?? '', condition: 'item-not-found', text: RETRY_REFUSED });
            return;
        }
        // A new row object, as the backend sends one: the old one's actions gone.
        const { actions: _gone, ...rest } = row;
        const next: Message = {
            ...rest,
            content: { type: 'media', caption: '', attachments: [attachment({ url: '', type: 'image', name: 'photo.jpg', mime: 'image/jpeg', size: 270_336, thumb: swatch('#2b6cb0', '#9ae6b4'), thumb_width: 160, thumb_height: 120 })] },
            edited: true,
            edited_ts: nowUs(),
        };
        const list = ctx.history[jid] ?? [];
        list[list.indexOf(row)] = next;
        edited(ctx, jid, next);
    }, RETRY_MS);
    return null;
});
