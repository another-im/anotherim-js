import type { Mention, OmemoTrust } from '../generated/api.js';
import type { ChatEntry, Message, MessageContent, RosterItem } from '../model.js';
import { CHATS, HISTORY, ROSTER, TELEGRAM_PEER, attachment, nowUs } from './fixtures.js';
import { findMockHandler, mockHandler, mockStartup, mockWorld } from './handlers.js';
import { MOCK_ROOMS } from './rooms.js';
import { BOOK_URL, MOCK_LINK_PREVIEWS, TRAIL_URL } from './link-previews.js';

/*
 * The README's world (`?backend=mock&showcase`, tools/screenshots.py): the
 * mock's fixtures swapped for a few invented people whose chats read like
 * chats -- a weekend hike being planned, a book club, a colleague, a friend
 * on Telegram -- rather than the fixtures' every shape of a row. Nothing here
 * is anyone's: the names, the addresses and the words are made up. The test
 * world (fixtures.ts) is left as it is everywhere else.
 */

const US = 1000;
const SECOND = 1000 * US;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const LENA = 'lena@example.org';
const TOMAS = 'tomas@another.im';
const NOOR = 'noor@example.net';
const JONAS = 'jonas@another.im';
const HIKE = 'hike@conference.another.im';
const BOOKS = 'books@conference.another.im';

/** A sticker of the server's catalogue (stickers.ts): the Ducks pack's duck, smiling, drawn and cached at start. */
const DUCK_HAPPY = 'https://stickers.mock.another.im/Ducks0pondRegulars00aaa-0.png';
const DUCK_PACK = 'Ducks0pondRegulars00aaa';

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

/** Ours, read by the other side. */
function mine(timestamp: number, body: string, over: Partial<Message> = {}): Message {
    return row({ timestamp, is_outgoing: true, server_status: '', remote_status: 'read', own_id: `sc-${timestamp}`, content: text(body), ...over });
}

/** One occupant's line in a room. */
function said(room: string, nick: string, timestamp: number, body: string, over: Partial<Message> = {}): Message {
    return row({ timestamp, is_outgoing: nick === 'ann', ...(nick === 'ann' ? { server_status: '' } : {}), nick, from_jid: `${room}/${nick}`, server_id: `sc-${room}-${timestamp}`, content: text(body), ...over });
}

/** A mention of `nick` in a room, over the first place its name stands in `body` (code points). */
function mention(room: string, body: string, nick: string): Mention {
    const begin = [...body.slice(0, body.indexOf(`@${nick}`))].length;
    return { begin, end: begin + 1 + [...nick].length, uri: `xmpp:${room}/${nick}`, kind: 'user' };
}

function reacted(emoji: string, reactors: string[], me = false) {
    return { [emoji]: { reactors, mine: me } };
}

function omemo(rows: Message[]): Message[] {
    for (const m of rows) {
        if (m.content?.type === 'text' || m.content?.type === 'media') {
            m.encryption = 'omemo';
            m.omemo_profiles = ['v2'];
        }
    }
    return rows;
}

function world(now: number) {
    const roster: RosterItem[] = [
        { jid: LENA, name: 'Lena Ots', subscription: 'both', approved: true, groups: ['Friends'] },
        { jid: NOOR, name: 'Noor Haddad', subscription: 'both', approved: true, groups: ['Friends'] },
        { jid: TOMAS, name: 'Tomás Varga', subscription: 'both', approved: true, groups: ['Work'] },
        { jid: JONAS, name: 'Jonas Berg', subscription: 'both', approved: true, groups: ['Work'] },
        { jid: TELEGRAM_PEER, name: 'Mari Kask', subscription: 'both', approved: true, groups: [] },
    ];

    const meet = now - 52 * MINUTE;
    const lena = omemo([
        from(LENA, 'Lena Ots', now - 70 * MINUTE, 'Are we still on for Saturday? The forecast says sun until three.'),
        mine(now - 66 * MINUTE, "Yes! I'll bring the thermos and the map."),
        from(LENA, 'Lena Ots', now - 60 * MINUTE, `Perfect. The lake loop is 14 km, we could stop for lunch at the old mill: ${TRAIL_URL}`, {
            reactions: reacted('\u{1f44d}', ['ann@another.im'], true),
            link_metadata: [MOCK_LINK_PREVIEWS[TRAIL_URL]!],
        }),
        from(LENA, 'Lena Ots', meet, 'Meet at the station at 8:15?', { own_id: 'sc-meet' }),
        mine(now - 45 * MINUTE, "8:15 works. I'll buy the tickets tonight.", {
            reply_to_ts: meet,
            reply_body: 'Meet at the station at 8:15?',
            reply_author_jid: LENA,
            reply_id: 'sc-meet',
            reply_to: LENA,
        }),
        row({
            timestamp: now - 44 * MINUTE,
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
    ]);

    const hikeMention = 'Train tickets are booked for all three of us, @ann has the seats in carriage 4.';
    const hikeAsk = '@ann can you bring the first-aid kit? Mine is still at my parents.';
    const hike = omemo([
        said(HIKE, 'ann', now - 17 * MINUTE, 'Welcome, Noor! Saturday, 8:15 at the station.'),
        said(HIKE, 'Noor', now - 16 * MINUTE, 'Thanks for having me! Do I need proper boots or are trainers fine?'),
        said(HIKE, 'Lena', now - 15 * MINUTE, 'Trainers are fine, the path is dry this time of year.', {
            reactions: reacted('\u{1f44d}', [`${HIKE}/Noor`]),
        }),
        said(HIKE, 'Noor', now - 12 * MINUTE, hikeMention, { mentions: [mention(HIKE, hikeMention, 'ann')], mentions_me: true }),
        said(HIKE, 'ann', now - 10 * MINUTE, 'Thank you! I owe you a coffee at the mill.', {
            reactions: reacted('☕', [`${HIKE}/Noor`, `${HIKE}/Lena`]),
        }),
        said(HIKE, 'Lena', now - 4 * MINUTE, hikeAsk, { mentions: [mention(HIKE, hikeAsk, 'ann')], mentions_me: true }),
        said(HIKE, 'Noor', now - 3 * MINUTE, 'And I will bake something for the top \u{1f370}'),
    ]);

    const books = omemo([
        said(BOOKS, 'Jonas', now - 5 * HOUR, `Next month: "The Left Hand of Darkness". Any objections? ${BOOK_URL}`, {
            link_metadata: [MOCK_LINK_PREVIEWS[BOOK_URL]!],
        }),
        said(BOOKS, 'Tomás', now - 4 * HOUR, 'None, I have been meaning to reread it.'),
        said(BOOKS, 'Jonas', now - 2 * HOUR, 'Thursday at seven, same café as last time.'),
    ]);

    const tomas = omemo([
        from(TOMAS, 'Tomás Varga', now - 3 * HOUR, 'The slides for Monday are in the shared folder.'),
        mine(now - 3 * HOUR + 4 * MINUTE, 'Thanks, I will go through them after lunch.'),
        from(TOMAS, 'Tomás Varga', now - 95 * MINUTE, 'No rush. Page 12 is the one I am unsure about.'),
    ]);

    const jonas = omemo([from(JONAS, 'Jonas Berg', now - 26 * HOUR, 'Have a good weekend!'), mine(now - 26 * HOUR + MINUTE, 'You too!')]);

    const mari = [
        from(TELEGRAM_PEER, 'Mari Kask', now - 7 * HOUR, 'Tere! Writing to you from Telegram.'),
        mine(now - 7 * HOUR + 3 * MINUTE, 'Hello Mari, it reaches me just fine.'),
        from(TELEGRAM_PEER, 'Mari Kask', now - 6 * HOUR, 'Great, then see you at the market on Sunday.'),
    ];

    const history: Record<string, Message[]> = { [LENA]: lena, [HIKE]: hike, [BOOKS]: books, [TOMAS]: tomas, [JONAS]: jonas, [TELEGRAM_PEER]: mari };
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
        roomChat(HIKE, 'Saturday hike', { unread: 3, unread_mentions: 2 }),
        chat(LENA, 'Lena Ots', { groups: ['Friends'], pinned: 1 }),
        chat(TOMAS, 'Tomás Varga', { groups: ['Work'], unread: 1 }),
        roomChat(BOOKS, 'Book club', { notify: 'mentions' }),
        chat(TELEGRAM_PEER, 'Mari Kask', { callable: false }),
        chat(JONAS, 'Jonas Berg', { groups: ['Work'] }),
    ];

    const rooms = {
        [HIKE]: {
            subject: 'Saturday: lake loop, 14 km, train at 8:15',
            occupants: [
                { nick: 'ann', jid: 'ann@another.im', role: 'moderator', affiliation: 'owner', show: '', status: '' },
                { nick: 'Lena', jid: LENA, role: 'participant', affiliation: 'member', show: '', status: '' },
                { nick: 'Noor', jid: NOOR, role: 'participant', affiliation: 'member', show: '', status: '' },
            ],
        },
        [BOOKS]: {
            subject: 'Thursday at seven',
            occupants: [
                { nick: 'ann', jid: 'ann@another.im', role: 'participant', affiliation: 'member', show: '', status: '' },
                { nick: 'Jonas', jid: JONAS, role: 'moderator', affiliation: 'owner', show: '', status: '' },
                { nick: 'Tomás', jid: TOMAS, role: 'participant', affiliation: 'member', show: 'away', status: '' },
            ],
        },
    };
    return { roster, history, chats, rooms };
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
    mockWorld.showcase = true;
    // Online, as friends on a Saturday are; Tomás away.
    const shown: Record<string, string> = { [LENA]: 'available', [NOOR]: 'available', [JONAS]: 'available', [TOMAS]: 'away' };
    const presence = findMockHandler('presence.get');
    mockHandler('presence.get', (args, ctx) => {
        const jid = String(args.jid ?? '').toLowerCase();
        if (jid in shown) return { show: shown[jid]!, status: '', priority: 0, idle_since: 0, client: {} };
        return presence?.(args, ctx);
    });
    // Every key already verified (omemo.ts reads these lists before seeding its own), so no chat asks for a review.
    mockStartup((ctx) => {
        let lists = ctx.state.get('omemo-trust') as Map<string, OmemoTrust[]> | undefined;
        if (!lists) ctx.state.set('omemo-trust', (lists = new Map()));
        const key = (device: number, fp: string): OmemoTrust => ({ device, active: true, trust: 'trusted', fingerprint: fp, label: '', last_active: 0, verified: true, profiles: ['v2'] });
        lists.set(`${ctx.acc}\n${ctx.acc}`, [key(4242, '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd')]);
        // A room's own list (its members' keys, as the bar reads it): nothing undecided.
        for (const room of [HIKE, BOOKS]) lists.set(`${ctx.acc}\n${room}`, []);
        [LENA, NOOR, TOMAS, JONAS].forEach((jid, i) => lists.set(`${ctx.acc}\n${jid}`, [key(310_000 + i, `05${String(i).repeat(2)}${'5ca1ab1e'.repeat(7)}0a1b2c`)]));
    });
}
