import type { JsonValue } from '../frames.js';
import type { Mention, OmemoTrust } from '../generated/api.js';
import type { ChatEntry, Message, MessageContent, RosterItem } from '../model.js';
import { ACCOUNT, AVATARS, CHATS, HISTORY, ROSTER, TELEGRAM_PEER, attachment, nowUs } from './fixtures.js';
import { findMockHandler, mockHandler, mockStartup, mockWorld } from './handlers.js';
import { MOCK_ROOMS } from './rooms.js';
import { BOOK_URL, MOCK_LINK_PREVIEWS } from './link-previews.js';
import { CACHE } from '../../state/attachments.js';
import { ART, lakePhoto } from './showcase-art.js';

/*
 * The README's world (`?backend=mock&showcase`, tools/screenshots.py): the
 * mock's fixtures swapped for invented people whose chats read like chats
 * -- a weekend hike being planned, a book club, a colleague, friends on
 * Telegram, a climbing group, the family -- rather than the fixtures' every
 * shape of a row, and most of them with a picture (showcase-art.ts, drawn
 * in code). Nothing here is anyone's: the names, the addresses, the
 * pictures and the words are made up. The test world (fixtures.ts) is left
 * as it is everywhere else.
 */

const US = 1000;
const SECOND = 1000 * US;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ME = ACCOUNT;
const LENA = 'lena@example.org';
const TOMAS = 'tomas@another.im';
const NOOR = 'noor@example.net';
const JONAS = 'jonas@another.im';
const KAITO = 'kaito@example.jp';
const SOFIA = 'sofia@example.org';
const ERIK = 'erik@example.se';
const MAJA = 'maja@example.se';
const PRIYA = '100200301@telegram.example.org';
const HIKE = 'hike@conference.another.im';
const BOOKS = 'books@conference.another.im';
const CLIMB = 'climbing@conference.another.im';
const FAMILY = 'family@conference.example.org';

/** A sticker of the server's catalogue (stickers.ts): the Ducks pack's duck, smiling, drawn and cached at start. */
const DUCK_HAPPY = 'https://stickers.mock.another.im/Ducks0pondRegulars00aaa-0.png';
const DUCK_PACK = 'Ducks0pondRegulars00aaa';

/** Lena's picture of the lake, painted at start (showcase-art.ts) and put where a fetched file is kept. */
const LAKE_URL = 'https://upload.another.im/showcase/lake-loop.jpg';

/** Who has which picture (showcase-art.ts); the rest keep their initials. */
const PICTURES: Record<string, keyof typeof ART> = {
    [ME]: 'ann',
    [LENA]: 'fox',
    [HIKE]: 'mountains',
    [TOMAS]: 'tomas',
    [TELEGRAM_PEER]: 'sea',
    [BOOKS]: 'books',
    [NOOR]: 'owl',
    [KAITO]: 'cat',
    [CLIMB]: 'shapes',
    [PRIYA]: 'leaf',
    [FAMILY]: 'forest',
    [MAJA]: 'penguin',
    // Occupants as their rooms show them (an occupant's picture is asked by room/nick).
    [`${HIKE}/Lena`]: 'fox',
    [`${HIKE}/Noor`]: 'owl',
    [`${HIKE}/ann`]: 'ann',
    [`${BOOKS}/Tomás`]: 'tomas',
    [`${BOOKS}/ann`]: 'ann',
};

/** Every contact's one key, verified; its fingerprint as a row's `sender_fp` names it. */
const KEYED = [LENA, NOOR, TOMAS, JONAS, KAITO, SOFIA, ERIK, MAJA];

function fingerprint(jid: string): string {
    const i = KEYED.indexOf(jid);
    return `05${(i + 1).toString(16).padStart(2, '0')}${'5ca1ab1e'.repeat(7)}0a1b2c`;
}

function text(body: string): MessageContent {
    return { type: 'text', body };
}

function row(over: Partial<Message> & Pick<Message, 'timestamp' | 'is_outgoing' | 'content'>): Message {
    return { edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, ...over };
}

/** Theirs, in a 1:1 chat. */
function from(jid: string, nick: string, timestamp: number, body: string, over: Partial<Message> = {}): Message {
    return row({ timestamp, is_outgoing: false, nick, from_jid: jid, content: text(body), ...over });
}

/** Ours, read by the other side unless `over` says otherwise. */
function mine(timestamp: number, body: string, over: Partial<Message> = {}): Message {
    return row({ timestamp, is_outgoing: true, server_status: '', remote_status: 'read', own_id: `sc-${timestamp}`, content: text(body), ...over });
}

/** One occupant's line in a room; `real` the occupant's own JID, for the shield's key. */
function said(room: string, nick: string, timestamp: number, body: string, over: Partial<Message> = {}, real = ''): Message {
    return row({
        timestamp,
        is_outgoing: nick === 'ann',
        ...(nick === 'ann' ? { server_status: '' } : {}),
        nick,
        from_jid: `${room}/${nick}`,
        server_id: `sc-${room}-${timestamp}`,
        content: text(body),
        ...(real && KEYED.includes(real) ? { sender_fp: fingerprint(real) } : {}),
        ...over,
    });
}

/** A mention of `nick` in a room, over the first place its name stands in `body` (code points). */
function mention(room: string, body: string, nick: string): Mention {
    const begin = [...body.slice(0, body.indexOf(`@${nick}`))].length;
    return { begin, end: begin + 1 + [...nick].length, uri: `xmpp:${room}/${nick}`, kind: 'user' };
}

function reacted(emoji: string, reactors: string[], me = false) {
    return { [emoji]: { reactors, mine: me } };
}

/** OMEMO on every text and file row; an incoming 1:1 row names its sender's key. */
function omemo(rows: Message[], peer = ''): Message[] {
    for (const m of rows) {
        if (m.content?.type === 'text' || m.content?.type === 'media') {
            m.encryption = 'omemo';
            m.omemo_profiles = ['v2'];
            if (!m.is_outgoing && peer && !m.sender_fp && KEYED.includes(peer)) m.sender_fp = fingerprint(peer);
        }
    }
    return rows;
}

function world(now: number) {
    const roster: RosterItem[] = [
        { jid: LENA, name: 'Lena Ots', subscription: 'both', approved: true, groups: ['Friends'] },
        { jid: NOOR, name: 'Noor Haddad', subscription: 'both', approved: true, groups: ['Friends'] },
        { jid: KAITO, name: 'Kaito Mori', subscription: 'both', approved: true, groups: ['Friends'] },
        { jid: SOFIA, name: 'Sofia Reyes', subscription: 'both', approved: true, groups: ['Friends'] },
        { jid: TOMAS, name: 'Tomás Varga', subscription: 'both', approved: true, groups: ['Work'] },
        { jid: JONAS, name: 'Jonas Berg', subscription: 'both', approved: true, groups: ['Work'] },
        { jid: TELEGRAM_PEER, name: 'Mari Kask', subscription: 'both', approved: true, groups: [] },
        { jid: PRIYA, name: 'Priya Nair', subscription: 'both', approved: true, groups: [] },
        { jid: ERIK, name: 'Erik Lund', subscription: 'both', approved: true, groups: ['Climbing'] },
        { jid: MAJA, name: 'Maja Holm', subscription: 'both', approved: true, groups: ['Climbing'] },
    ];

    // Our own notes: a file to ourselves, kept for the weekend.
    const self = [
        mine(now - 5 * HOUR, 'Packing list for Saturday', { remote_status: '' }),
        row({
            timestamp: now - 5 * HOUR + MINUTE,
            is_outgoing: true,
            server_status: '',
            remote_status: '',
            own_id: 'sc-self-file',
            content: { type: 'media', caption: '', attachments: [attachment({ url: 'https://upload.another.im/showcase/packing-list.pdf', type: 'file', name: 'packing-list.pdf', mime: 'application/pdf', size: 48_213 })] },
        }),
    ];

    const lakeAt = now - 64 * MINUTE;
    const meet = now - 41 * MINUTE;
    const lena = omemo(
        [
            from(LENA, 'Lena Ots', now - 80 * MINUTE, 'Are we still on for Saturday? The forecast says sun until three.'),
            mine(now - 78 * MINUTE, "Yes! I'll bring the thermos and the map."),
            row({
                timestamp: lakeAt,
                is_outgoing: false,
                nick: 'Lena Ots',
                from_jid: LENA,
                own_id: 'sc-lake',
                content: {
                    type: 'media',
                    caption: 'The lake loop, last October \u{1f342}',
                    attachments: [attachment({ url: LAKE_URL, type: 'image', name: 'lake-loop.jpg', mime: 'image/jpeg', size: 182_340, width: 640, height: 420 })],
                },
                reactions: reacted('\u{1f60d}', [ME], true),
            }),
            mine(now - 60 * MINUTE, 'Gorgeous! Is that the old mill on the far shore?', {
                reply_to_ts: lakeAt,
                reply_body: 'The lake loop, last October \u{1f342}',
                reply_kind: 'image',
                reply_author_jid: LENA,
                reply_id: 'sc-lake',
                reply_to: LENA,
            }),
            from(LENA, 'Lena Ots', meet, 'It is! Lunch there halfway. Meet at the station at 8:15?', {
                own_id: 'sc-meet',
                reactions: reacted('\u{1f44d}', [ME], true),
            }),
            mine(now - 39 * MINUTE, "8:15 works. I'll buy the tickets tonight."),
            row({
                timestamp: now - 38 * MINUTE,
                is_outgoing: false,
                nick: 'Lena Ots',
                from_jid: LENA,
                sticker: true,
                sticker_pack: DUCK_PACK,
                content: { type: 'media', caption: '\u{1f986}', attachments: [attachment({ url: DUCK_HAPPY, type: 'image', name: 'sticker.png', mime: 'image/png', size: 2048, width: 96, height: 96 })] },
            }),
            from(LENA, 'Lena Ots', now - 20 * MINUTE, 'Noor asked if she can come along. Fine with you?'),
            mine(now - 18 * MINUTE, 'Of course, the more the merrier. I made a room for the three of us.', {
                reactions: { ...reacted('\u{1f389}', [LENA]), ...reacted('\u{1f44c}', [LENA]) },
            }),
        ],
        LENA,
    );

    const hikeMention = 'Train tickets are booked for all three of us, @ann has the seats in carriage 4.';
    const hikeAsk = '@ann can you bring the first-aid kit? Mine is still at my parents.';
    const hike = omemo([
        said(HIKE, 'ann', now - 17 * MINUTE, 'Welcome, Noor! Saturday, 8:15 at the station.'),
        said(HIKE, 'Noor', now - 16 * MINUTE, 'Thanks for having me! Do I need proper boots or are trainers fine?', {}, NOOR),
        said(HIKE, 'Lena', now - 15 * MINUTE, 'Trainers are fine, the path is dry this time of year.', { reactions: reacted('\u{1f44d}', [`${HIKE}/Noor`]) }, LENA),
        said(HIKE, 'Noor', now - 12 * MINUTE, hikeMention, { mentions: [mention(HIKE, hikeMention, 'ann')], mentions_me: true }, NOOR),
        said(HIKE, 'ann', now - 10 * MINUTE, 'Thank you! I owe you a coffee at the mill.', {
            reactions: reacted('☕', [`${HIKE}/Noor`, `${HIKE}/Lena`]),
        }),
        said(HIKE, 'Lena', now - 4 * MINUTE, hikeAsk, { mentions: [mention(HIKE, hikeAsk, 'ann')], mentions_me: true }, LENA),
        said(HIKE, 'Noor', now - 3 * MINUTE, 'And I will bake something for the top \u{1f370}', {}, NOOR),
    ]);

    const books = omemo([
        said(BOOKS, 'Jonas', now - 6 * HOUR, `Next month: "The Left Hand of Darkness". Any objections? ${BOOK_URL}`, { link_metadata: [MOCK_LINK_PREVIEWS[BOOK_URL]!] }, JONAS),
        said(BOOKS, 'Tomás', now - 5 * HOUR, 'None, I have been meaning to reread it.', {}, TOMAS),
        said(BOOKS, 'Jonas', now - 3 * HOUR, 'Thursday at seven, same café as last time.', {}, JONAS),
    ]);

    const tomas = omemo(
        [
            from(TOMAS, 'Tomás Varga', now - 3 * HOUR, 'The slides for Monday are in the shared folder.'),
            mine(now - 3 * HOUR + 4 * MINUTE, 'Thanks, I will go through them after lunch.'),
            from(TOMAS, 'Tomás Varga', now - 46 * MINUTE, 'No rush. Page 12 is the one I am unsure about.'),
        ],
        TOMAS,
    );

    const mari = [
        from(TELEGRAM_PEER, 'Mari Kask', now - 3 * HOUR - 10 * MINUTE, 'Tere! Writing to you from Telegram.'),
        mine(now - 3 * HOUR - 7 * MINUTE, 'Hello Mari, it reaches me just fine.'),
        row({
            timestamp: now - 2 * HOUR - 25 * MINUTE,
            is_outgoing: false,
            nick: 'Mari Kask',
            from_jid: TELEGRAM_PEER,
            content: {
                type: 'media',
                caption: 'Sunday market finds \u{1f34e}',
                attachments: [
                    attachment({ url: 'https://upload.another.im/showcase/market-1.jpg', type: 'image', name: 'market-1.jpg', mime: 'image/jpeg', size: 201_004, width: 800, height: 600 }),
                    attachment({ url: 'https://upload.another.im/showcase/market-2.jpg', type: 'image', name: 'market-2.jpg', mime: 'image/jpeg', size: 187_552, width: 800, height: 600 }),
                ],
            },
        }),
    ];

    const kaito = omemo(
        [
            from(KAITO, 'Kaito Mori', now - 5 * HOUR, 'How was the concert?'),
            mine(now - 4 * HOUR - 40 * MINUTE, 'Loud and wonderful. Sent you the photos \u{1f4f8}', { remote_status: 'delivered' }),
        ],
        KAITO,
    );

    const climb = omemo([
        said(CLIMB, 'Erik', now - 8 * HOUR, 'New routes on the north wall since Monday.'),
        said(CLIMB, 'Maja', now - 7 * HOUR, 'The orange one is evil \u{1f605}'),
        said(CLIMB, 'Erik', now - 6 * HOUR - 20 * MINUTE, 'Tuesday at 7, who is in?'),
    ]);

    const noor = omemo(
        [
            from(NOOR, 'Noor Haddad', now - 9 * HOUR, 'Lena told me about Saturday, sounds lovely!'),
            mine(now - 8 * HOUR - 50 * MINUTE, 'It will be! See you at the station \u{1f97e}', { remote_status: '' }),
        ],
        NOOR,
    );

    const priya = [
        mine(now - 11 * HOUR, 'Happy birthday, Priya! \u{1f382}'),
        from(PRIYA, 'Priya Nair', now - 10 * HOUR, 'Thank you!! Dinner next week, my treat.'),
    ];

    const family = omemo([
        said(FAMILY, 'Mum', now - DAY - 2 * HOUR, 'Dinner on Sunday at three?'),
        said(FAMILY, 'ann', now - DAY - HOUR, 'Yes, I will bring the apple cake.'),
    ]);

    const jonas = omemo([from(JONAS, 'Jonas Berg', now - DAY - 5 * HOUR, 'Have a good weekend!'), mine(now - DAY - 5 * HOUR + MINUTE, 'You too!')], JONAS);

    const sofia = omemo([from(SOFIA, 'Sofia Reyes', now - 3 * DAY, 'The keys are under the blue pot \u{1f642}'), mine(now - 3 * DAY + 2 * MINUTE, 'Got them, thank you!')], SOFIA);

    const erik = omemo([mine(now - 4 * DAY, 'Thanks for the belay lesson!'), from(ERIK, 'Erik Lund', now - 4 * DAY + 20 * MINUTE, 'Any time. Next week: lead climbing \u{1f9d7}')], ERIK);

    const maja = omemo([from(MAJA, 'Maja Holm', now - 5 * DAY, 'Do you still have my chalk bag?'), mine(now - 5 * DAY + 5 * MINUTE, 'Yes, I will bring it on Tuesday.')], MAJA);

    const history: Record<string, Message[]> = {
        [ME]: self,
        [LENA]: lena,
        [HIKE]: hike,
        [BOOKS]: books,
        [TOMAS]: tomas,
        [JONAS]: jonas,
        [TELEGRAM_PEER]: mari,
        [KAITO]: kaito,
        [CLIMB]: climb,
        [NOOR]: noor,
        [PRIYA]: priya,
        [FAMILY]: family,
        [SOFIA]: sofia,
        [ERIK]: erik,
        [MAJA]: maja,
    };
    const tail = (jid: string) => history[jid]!.at(-1);
    const chat = (jid: string, name: string, over: Partial<ChatEntry> = {}): ChatEntry => ({
        jid,
        name,
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: tail(jid)!.timestamp,
        last_message: tail(jid),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: true,
        ...over,
    });
    const roomChat = (jid: string, name: string, over: Partial<ChatEntry> = {}): ChatEntry =>
        chat(jid, name, { source: 'bookmarks', room_state: 'joined', groupchat: true, autojoin: true, subscription: undefined, callable: undefined, ...over });

    const chats: ChatEntry[] = [
        chat(ME, 'Ann Kask', { self: 1, pinned: 2, source: 'free', subscription: undefined }),
        chat(LENA, 'Lena Ots', { groups: ['Friends'], pinned: 1, presence: 'available' }),
        roomChat(HIKE, 'Saturday hike', { unread: 3, unread_mentions: 2 }),
        chat(TOMAS, 'Tomás Varga', { groups: ['Work'], unread: 1, presence: 'away' }),
        chat(TELEGRAM_PEER, 'Mari Kask', { callable: false, unread: 1 }),
        roomChat(BOOKS, 'Book club', { notify: 'mentions' }),
        chat(KAITO, 'Kaito Mori', { groups: ['Friends'], presence: 'available' }),
        roomChat(CLIMB, 'Climbing crew', { unread: 12, muted: 1, notify: 'none' }),
        chat(NOOR, 'Noor Haddad', { groups: ['Friends'], presence: 'dnd' }),
        chat(PRIYA, 'Priya Nair', { callable: false }),
        roomChat(FAMILY, 'Family'),
        chat(JONAS, 'Jonas Berg', { groups: ['Work'], presence: 'available' }),
        chat(SOFIA, 'Sofia Reyes', { groups: ['Friends'] }),
        chat(ERIK, 'Erik Lund', { groups: ['Climbing'], presence: 'away' }),
        chat(MAJA, 'Maja Holm', { groups: ['Climbing'] }),
    ];

    const rooms = {
        [HIKE]: {
            subject: 'Saturday: lake loop, 14 km, train at 8:15',
            occupants: [
                { nick: 'ann', jid: ME, role: 'moderator', affiliation: 'owner', show: '', status: '' },
                { nick: 'Lena', jid: LENA, role: 'participant', affiliation: 'member', show: '', status: '' },
                { nick: 'Noor', jid: NOOR, role: 'participant', affiliation: 'member', show: '', status: '' },
            ],
        },
        [BOOKS]: {
            subject: 'Thursday at seven',
            occupants: [
                { nick: 'ann', jid: ME, role: 'participant', affiliation: 'member', show: '', status: '' },
                { nick: 'Jonas', jid: JONAS, role: 'moderator', affiliation: 'owner', show: '', status: '' },
                { nick: 'Tomás', jid: TOMAS, role: 'participant', affiliation: 'member', show: 'away', status: '' },
            ],
        },
        [CLIMB]: {
            subject: 'Tuesdays and Thursdays at the gym',
            occupants: [
                { nick: 'ann', jid: ME, role: 'participant', affiliation: 'member', show: '', status: '' },
                { nick: 'Erik', jid: ERIK, role: 'moderator', affiliation: 'owner', show: '', status: '' },
                { nick: 'Maja', jid: MAJA, role: 'participant', affiliation: 'member', show: '', status: '' },
            ],
        },
        [FAMILY]: {
            subject: '',
            occupants: [
                { nick: 'ann', jid: ME, role: 'participant', affiliation: 'member', show: '', status: '' },
                { nick: 'Mum', jid: 'mum@example.org', role: 'moderator', affiliation: 'owner', show: '', status: '' },
            ],
        },
    };
    return { roster, history, chats, rooms };
}

/** The pictures into the attachments' cache, where a fetch looks first (state/attachments.ts), as stickers.ts does its own. */
async function primePhotos(): Promise<void> {
    if (typeof caches === 'undefined') return;
    const lake = lakePhoto();
    if (!lake) return;
    try {
        const cache = await caches.open(CACHE);
        await cache.put(LAKE_URL, new Response(lake as BlobPart, { headers: { 'Content-Type': 'image/jpeg' } }));
    } catch {
        // A private window: the picture stays a placeholder.
    }
}

/**
 * Swap the fixtures for the showcase world, in place, before the mock
 * transport copies them: every module that reads them (the roster's names,
 * the chat list, the rooms' members) then sees this one.
 */
export function useShowcase(): void {
    const now = Math.floor(nowUs() / MINUTE) * MINUTE;
    const w = world(now);
    ROSTER.splice(0, ROSTER.length, ...w.roster);
    CHATS.splice(0, CHATS.length, ...w.chats);
    for (const k of Object.keys(HISTORY)) delete HISTORY[k];
    Object.assign(HISTORY, w.history);
    Object.assign(MOCK_ROOMS, w.rooms);
    for (const [jid, art] of Object.entries(PICTURES)) {
        const hash = [...jid].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7).toString(16).padStart(8, '0');
        AVATARS[jid] = { hash: `5c${hash}${'0'.repeat(30)}`, data: ART[art] };
    }
    mockWorld.showcase = true;
    void primePhotos();
    // Friends online on a weekday evening, active a moment ago; Tomás away,
    // Noor busy; Lena says what she is up to.
    const shown: Record<string, [string, string]> = {
        [LENA]: ['available', 'counting down to Saturday \u{1f332}'],
        [NOOR]: ['dnd', ''],
        [JONAS]: ['available', ''],
        [KAITO]: ['available', ''],
        [TOMAS]: ['away', ''],
        // Away, as his chat-list row says (`presence: 'away'`), so his header and card say it too.
        [ERIK]: ['away', ''],
    };
    const presence = findMockHandler('presence.get');
    mockHandler('presence.get', (args, ctx) => {
        const jid = String(args.jid ?? '').toLowerCase();
        const p = shown[jid];
        if (p) return { show: p[0], status: p[1], priority: 0, idle_since: p[0] === 'available' ? nowUs() - 40 * SECOND : 0, client: {} };
        return presence?.(args, ctx);
    });
    mockStartup((ctx) => {
        // Our name and our one status, as the header shows them: told
        // again, since the page asked before the startups ran.
        ctx.state.set(`nick:${ctx.acc}`, 'Ann Kask');
        ctx.later(() => ctx.emit('nick', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
        findMockHandler('mood.set')?.({ mood: 'undefined', text: 'be kind, take walks.' }, ctx);
        // Every key already verified (omemo.ts reads these lists before seeding its own), so no chat asks for a review.
        let lists = ctx.state.get('omemo-trust') as Map<string, OmemoTrust[]> | undefined;
        if (!lists) ctx.state.set('omemo-trust', (lists = new Map()));
        const key = (device: number, fp: string): OmemoTrust => ({ device, active: true, trust: 'trusted', fingerprint: fp, label: '', last_active: 0, verified: true, profiles: ['v2'] });
        lists.set(`${ctx.acc}\n${ctx.acc}`, [key(4242, '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd')]);
        // A room's own list (its members' keys, as the bar reads it): nothing undecided.
        const members: Record<string, string[]> = { [HIKE]: [LENA, NOOR], [BOOKS]: [JONAS, TOMAS], [CLIMB]: [], [FAMILY]: [] };
        for (const [room, jids] of Object.entries(members)) {
            lists.set(
                `${ctx.acc}\n${room}`,
                jids.map((jid) => ({ ...key(310_000 + KEYED.indexOf(jid), fingerprint(jid)), jid })),
            );
        }
        KEYED.forEach((jid, i) => lists.set(`${ctx.acc}\n${jid}`, [key(310_000 + i, fingerprint(jid))]));
        // Said, as libtacky says a list that changed: a page that read one
        // before this ran (a chat kept over the lock's reload, opened before
        // the session) holds the fixtures' undecided rows otherwise.
        for (const [k, rows] of lists) {
            const [acc, jid] = k.split('\n');
            if (acc === ctx.acc) ctx.emit('omemo', 'TrustList', { acc, jid: jid ?? '', trustList: rows.map((r) => ({ ...r })) as unknown as JsonValue });
        }
    });
}
