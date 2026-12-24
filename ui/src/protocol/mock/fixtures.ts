import type { Attachment, ChatEntry, Message, MessageContent, RosterItem, StyledBlock, StyledRun, StyledStyle } from '../model.js';
import { giveIds } from './ids.js';

/**
 * A small, fixed world for the mock backend. Everything here is invented; the
 * point is to exercise every shape the real backend sends -- an outgoing
 * message with a delivery status, an edited one, a retracted one, reactions, a
 * reply, an attachment, a groupchat, an unread count -- not to look plausible.
 */

export const ACCOUNT = 'ann@another.im';

/** A Telegram user, as the another.im Telegram gateway names one (people.ts lists the gateway). */
export const TELEGRAM_PEER = '100200300@telegram.example.org';

export const ROSTER: RosterItem[] = [
    { jid: 'pavel@another.im', name: 'Pavel', subscription: 'both', approved: true, groups: ['Duck pond'] },
    { jid: 'mira@example.org', name: 'Mira', subscription: 'both', approved: true, groups: ['Duck pond'] },
    { jid: 'reed@example.net', name: 'Reed', subscription: 'from', ask: 'subscribe', approved: false, groups: [] },
    // Behind the server's Telegram gateway (people.ts): no end-to-end encryption to be had.
    { jid: TELEGRAM_PEER, name: 'Mari Kask', subscription: 'both', approved: true, groups: [] },
];

/*
 * Microseconds, like the real backend. A mock that counted in milliseconds
 * would be a mock every date in the client renders correctly against and the
 * server does not.
 */
const US = 1000;
const SECOND = 1000 * US;
const MINUTE = 60 * SECOND;
const HOUR = 3_600_000 * US;
const NOW = Date.UTC(2026, 8, 18, 9, 0, 0) * US;

/*
 * The two content shapes, built separately, because that is how
 * `messagestore` builds them: a text row has a `body` and no `attachments`
 * key at all, a media row has `attachments` and a `caption` and no `body`.
 * Filling in the absent half with empty values is what let a client that
 * assumed they were always there pass every test here and then fail on the
 * first real message it was handed.
 */
function text(body: string, extra: Partial<MessageContent> = {}): MessageContent {
    return { type: 'text', body, ...extra };
}

export function media(caption: string, attachments: Attachment[]): MessageContent {
    return { type: 'media', caption, attachments };
}

/**
 * The third shape: a call that ended, which the backend logs into the chat as
 * a message of its own. Every key is spelled out because the backend sends
 * all of them, and there is no `body` because a call has nothing to say.
 */
function call(over: Partial<MessageContent> & Pick<MessageContent, 'state' | 'direction'>): MessageContent {
    return { type: 'call', duration_ms: 0, video: false, sid: `call-${over.state}`, reason: '', ...over };
}

/*
 * XEP-0393 as tacky's `styling.tcl` hands it over beside the body: runs of
 * one line, each with the spans over it, a directive its own `marker` run.
 * `plain(text)` is an unstyled piece, `span(style, text)` the three runs of
 * one span, `line(...)` a plain block of them.
 */
function plain(text: string): StyledRun {
    return { text, styles: [], marker: false };
}

function span(style: StyledStyle, text: string, over: StyledStyle[] = []): StyledRun[] {
    const marker = { '*': 'bold', _: 'italic', '~': 'strike', '`': 'mono' } as const;
    const ch = (Object.keys(marker) as Array<keyof typeof marker>).find((k) => marker[k] === style)!;
    const styles = [...over, style];
    return [
        { text: ch, styles, marker: true },
        { text, styles, marker: false },
        { text: ch, styles, marker: true },
    ];
}

function line(...runs: Array<StyledRun | StyledRun[]>): StyledBlock {
    return { kind: 'plain', runs: runs.flat() };
}

/**
 * Microseconds, which is the only unit any timestamp here is in. Never the
 * same twice: a row's timestamp is unique within its chat in libtacky (the
 * store's key), and two sends in one millisecond shared one here.
 */
let lastUs = 0;
export function nowUs(): number {
    const t = Date.now() * US;
    // Within the millisecond of the last one: the next microsecond. A clock
    // set back (a test's fake time) is taken as it is.
    lastUs = t <= lastUs && t > lastUs - US ? lastUs + 1 : t;
    return lastUs;
}

/**
 * One attachment with every key the backend fills in.
 *
 * Spelled out rather than left partial: `messagestore` merges defaults over
 * every attachment it returns, so a row always carries all of these, and a
 * fixture that omitted some would let a view bind to a field the real backend
 * always sends.
 */
export function attachment(over: Partial<Attachment> & Pick<Attachment, 'url'>): Attachment {
    return {
        path: '',
        type: 'file',
        name: '',
        size: 0,
        mime: '',
        thumb: '',
        thumb_width: 0,
        thumb_height: 0,
        ...over,
    };
}

/** A `media` content for a share, built the way `ShareAttachment` builds one. */
export function share(over: Partial<Attachment> & Pick<Attachment, 'url'>): MessageContent {
    const mime = over.mime ?? '';
    return media('', [attachment({ type: mime.startsWith('image/') ? 'image' : 'file', ...over })]);
}

function msg(over: Partial<Message> & Pick<Message, 'timestamp' | 'is_outgoing' | 'content'>): Message {
    return {
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        ...over,
    };
}

export const HISTORY: Record<string, Message[]> = {
    'pavel@another.im': [
        msg({
            timestamp: NOW - 3 * HOUR,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            content: text('Did the archive relink after the another-zippy trim?'),
        }),
        msg({
            timestamp: NOW - 3 * HOUR + 90 * SECOND,
            is_outgoing: true,
            server_status: '',
            remote_status: 'read',
            encryption: 'omemo',
            omemo_profiles: ['v2'],
            content: text('It did, once I deleted the old one. Five megabytes smaller.'),
        }),
        msg({
            timestamp: NOW - 2 * HOUR,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            content: text('Good. I still owe you a browser client.'),
            reactions: { '\u{1f44d}': { reactors: ['ann@another.im'], mine: true } },
        }),
        // A voice note, as tacky stores one: an audio share marked `voice`
        // with its length, which every client draws as a player.
        msg({
            timestamp: NOW - 2 * HOUR + 30 * SECOND,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            content: media('', [
                attachment({
                    url: 'https://upload.another.im/voice/pavel-1.ogg',
                    type: 'audio',
                    name: 'voice-note.ogg',
                    size: 18_432,
                    mime: 'audio/ogg',
                    kind: 'voice',
                    duration: 7_300,
                }),
            ]),
        }),
        /*
         * Five calls, logged the way the backend logs them: `is_outgoing`
         * false on every one -- the content's `direction` is the truth of
         * which way it went -- no body, and a stamp of when the call
         * *ended*. Theirs declined here, theirs answered (17 minutes), ours
         * on video (4 minutes), ours answered (2 minutes), and theirs on
         * video missed: the call bubbles' every look (call-log-row.ts).
         */
        msg({
            timestamp: NOW - 110 * MINUTE,
            is_outgoing: false,
            content: call({ state: 'declined', direction: 'in' }),
        }),
        msg({
            timestamp: NOW - 100 * MINUTE,
            is_outgoing: false,
            content: call({ state: 'ended', direction: 'in', duration_ms: 17 * 60_000 + 12_000, sid: 'call-incoming' }),
        }),
        msg({
            timestamp: NOW - 95 * MINUTE,
            is_outgoing: false,
            content: call({ state: 'ended', direction: 'out', video: true, duration_ms: 4 * 60_000 + 40_000, sid: 'call-video' }),
        }),
        msg({
            timestamp: NOW - 90 * MINUTE,
            is_outgoing: false,
            content: call({ state: 'ended', direction: 'out', duration_ms: 125_000 }),
        }),
        msg({
            timestamp: NOW - 50 * MINUTE,
            is_outgoing: false,
            content: call({ state: 'missed', direction: 'in', video: true }),
        }),
        msg({
            timestamp: NOW - 40 * MINUTE,
            is_outgoing: true,
            server_status: '',
            edited: true,
            edited_ts: NOW - 39 * MINUTE,
            own_id: 'oid-starting',
            content: text('Starting on it now -- the UI first, since the Rust side is gated upstream.'),
        }),
        msg({
            timestamp: NOW - 30 * MINUTE,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            retracted: true,
            content: text(''),
        }),
        msg({
            timestamp: NOW - 12 * MINUTE,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            reply_to_ts: NOW - 40 * MINUTE,
            // As tacky resolves a XEP-0461 reply from its own row: one line of
            // the target, its author ("" for ourselves) and how to find it.
            reply_body: 'Starting on it now -- the UI first, since the Rust side is gated upstream.',
            reply_author_jid: '',
            reply_id: 'oid-starting',
            reply_to: '',
            content: text('Which part is gated?'),
        }),
        /*
         * XEP-0393, as tacky hands it over: the body as written, directives
         * and all (the duck in front is one code point and two UTF-16 units,
         * which a search mark's offset has to count right), and the `styled`
         * tree beside it, parsed from that text, which is what the bubble
         * draws.
         */
        msg({
            timestamp: NOW - 8 * MINUTE,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            content: text('\u{1f986} The build is green: *bold*, _italic_, `code` and ~struck~.'),
            styled: [
                line(
                    plain('\u{1f986} The build is green: '),
                    span('bold', 'bold'),
                    plain(', '),
                    span('italic', 'italic'),
                    plain(', '),
                    span('mono', 'code'),
                    plain(' and '),
                    span('strike', 'struck'),
                    plain('.'),
                ),
            ],
        }),
        // A preformatted block with a language: the fences stay in the body
        // but are not in the block's text, the frame is the client's.
        msg({
            timestamp: NOW - 7 * MINUTE,
            is_outgoing: true,
            server_status: '',
            remote_status: 'delivered',
            content: text('Here is the fix:\n```tcl\nproc styled {b} { styling::parse $b }\n```'),
            styled: [
                line(plain('Here is the fix:')),
                { kind: 'pre', text: 'proc styled {b} { styling::parse $b }', lang: 'tcl', fence: true },
            ],
        }),
        // A quotation two deep, then a line with a strike-through and a
        // directive inside a word, which the XEP lets close a span.
        msg({
            timestamp: NOW - 6 * MINUTE,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            content: text('>> Did the archive relink?\n> It did, once I deleted the old one.\nStill true, and ~slower~ faster now.'),
            styled: [
                {
                    kind: 'quote',
                    depth: 1,
                    blocks: [
                        { kind: 'quote', depth: 2, blocks: [line(plain('Did the archive relink?'))] },
                        line(plain('It did, once I deleted the old one.')),
                    ],
                },
                line(plain('Still true, and '), span('strike', 'slower'), plain(' faster now.')),
            ],
        }),
        /* A XEP-0297 forward: `forward_date` is in seconds. */
        msg({
            timestamp: NOW - 5 * MINUTE,
            is_outgoing: false,
            nick: 'Pavel',
            from_jid: 'pavel@another.im',
            forward_author: 'mira@example.org',
            forward_from: 'mira@example.org',
            forward_date: Math.floor((NOW - 26 * HOUR) / SECOND),
            // Left in the clear in an encrypted chat, to show the red bubble.
            encryption: '',
            content: text('The pond froze over last night.'),
        }),
    ],
    // A private message with an occupant of the tacky room (XEP-0045 PM):
    // its chat JID is the occupant's `room/nick`.
    'tacky@conference.another.im/Kalev': [
        msg({
            timestamp: NOW - 30 * HOUR,
            is_outgoing: false,
            nick: 'Kalev',
            from_jid: 'tacky@conference.another.im/Kalev',
            content: text('Quick question off the room: is stage 5 on a branch yet?'),
        }),
    ],
    'mira@example.org': [
        // Mira's direct invitation (XEP-0249) to a members-only room, as
        // libtacky files it in her chat: a card with Decline and Join
        // (rows/room-invite-row.ts, `muc accept_invite` in mock/rooms.ts).
        msg({
            timestamp: NOW - 30 * HOUR,
            is_outgoing: false,
            from_jid: 'mira@example.org',
            content: {
                type: 'invite',
                room: 'design@conference.another.im',
                inviter: 'mira@example.org',
                reason: 'The redesign crew',
                state: 'pending',
                body: 'mira@example.org invites you to the room design@conference.another.im',
            } as unknown as MessageContent,
        }),
        /*
         * A day's run of OMEMO messages this device could not read, as
         * libtacky keeps it: one row standing for them all, stamped with the
         * newest of them, never the chat list's preview.
         */
        msg({
            timestamp: NOW - 27 * HOUR,
            is_outgoing: false,
            from_jid: '',
            encryption: 'omemo',
            unreadable: 'run',
            content: {
                type: 'unreadable',
                count: 358,
                not_for_us: 346,
                crypto: 12,
                first_ts: NOW - 30 * HOUR,
                last_ts: NOW - 27 * HOUR,
                body: "358 encrypted messages can't be read on this device",
            },
        }),
        // Sent quietly (https://ns.another.im/silent/0): the bell-off by its time.
        msg({
            timestamp: NOW - 26 * HOUR,
            is_outgoing: false,
            nick: 'Mira',
            silent: true,
            content: media('Photo from the pond', [
                attachment({
                    url: 'https://example.org/upload/pond.jpg',
                    type: 'image',
                    name: 'pond.jpg',
                    size: 184_320,
                    mime: 'image/jpeg',
                }),
            ]),
        }),
        msg({
            timestamp: NOW - 25 * HOUR,
            is_outgoing: true,
            server_status: '',
            own_id: 'oid-mallard',
            origin_id: 'oid-mallard',
            content: text('Lovely. Is that the mallard?'),
        }),
        /*
         * XEP-0201 (THREADS.md §2): a thread opened from the message above,
         * under its id. Each reply names the root the way tacky sends one --
         * a reply to it, quote and all -- and is out of the timeline's scope,
         * so `message history … thread:""` leaves these two out and the
         * thread pane pages them by `thread`.
         */
        msg({
            timestamp: NOW - 24 * HOUR,
            is_outgoing: false,
            nick: 'Mira',
            from_jid: 'mira@example.org',
            thread: 'oid-mallard',
            thread_root_ts: NOW - 25 * HOUR,
            reply_to_ts: NOW - 25 * HOUR,
            reply_body: 'Lovely. Is that the mallard?',
            reply_author_jid: '',
            reply_id: 'oid-mallard',
            reply_to: '',
            content: text('It is. He comes by every morning.'),
        }),
        msg({
            timestamp: NOW - 23 * HOUR,
            is_outgoing: true,
            server_status: '',
            own_id: 'oid-tomorrow',
            thread: 'oid-mallard',
            thread_root_ts: NOW - 25 * HOUR,
            reply_to_ts: NOW - 25 * HOUR,
            reply_body: 'Lovely. Is that the mallard?',
            reply_author_jid: '',
            reply_id: 'oid-mallard',
            reply_to: '',
            content: text('Then I know where to be tomorrow.'),
        }),
    ],
    'tacky@conference.another.im': [
        msg({
            timestamp: NOW - 5 * HOUR,
            is_outgoing: false,
            nick: 'reed',
            from_jid: 'tacky@conference.another.im/reed',
            server_id: 'sid-tcl9',
            content: text('Anyone got Tcl 9 running under Emscripten yet?'),
        }),
        /*
         * A thread opened under reed's question by its stanza-id, with three
         * who replied in it: the faces a root's footer stacks ("Threads"
         * on), and rows among the rest of the room's with it off.
         */
        ...(
            [
                [NOW - 4 * HOUR - 40 * MINUTE, 'pavel', 'Not yet. The build goes through, the event loop does not.'],
                [NOW - 4 * HOUR - 30 * MINUTE, 'ann', 'I have a branch with a polling notifier, if anyone wants to try it.'],
                [NOW - 4 * HOUR - 10 * MINUTE, 'mira', 'Me. Push it and I will run the test suite on it tonight.'],
            ] as const
        ).map(([timestamp, nick, body]) =>
            msg({
                timestamp,
                is_outgoing: nick === 'ann',
                ...(nick === 'ann' ? { server_status: '' } : {}),
                nick,
                from_jid: `tacky@conference.another.im/${nick}`,
                thread: 'sid-tcl9',
                thread_root_ts: NOW - 5 * HOUR,
                reply_to_ts: NOW - 5 * HOUR,
                reply_body: 'Anyone got Tcl 9 running under Emscripten yet?',
                reply_author_jid: 'tacky@conference.another.im/reed',
                reply_id: 'sid-tcl9',
                reply_to: 'tacky@conference.another.im/reed',
                content: text(body),
            }),
        ),
        msg({
            timestamp: NOW - 4 * HOUR,
            is_outgoing: false,
            nick: 'mira',
            from_jid: 'tacky@conference.another.im/mira',
            content: text('The notifier is the whole problem. A browser thread cannot block.'),
        }),
        // mira's group call in the room (XEP-0482 with Muji), still on: the
        // invite row's Join (rows/call-invite-row.ts, mock/group-calls.ts).
        msg({
            timestamp: NOW - 30 * MINUTE,
            is_outgoing: false,
            nick: 'mira',
            from_jid: 'tacky@conference.another.im/mira',
            content: {
                type: 'call_invite',
                room: 'call-7f3a@muc.another.im',
                id: 'inv-7f3a',
                inviter: 'mira@example.org',
                video: false,
                state: 'pending',
                active: false,
                live: true,
                body: 'mira invites you to a group call',
            } as unknown as MessageContent,
        }),
        msg({
            timestamp: NOW - 20 * MINUTE,
            is_outgoing: false,
            nick: 'pavel',
            from_jid: 'tacky@conference.another.im/pavel',
            content: text('ann is spiking it. Asyncify is the fallback.'),
        }),
    ],
    // Through the gateway: in the clear to it, as every Telegram chat is.
    [TELEGRAM_PEER]: [
        msg({
            timestamp: NOW - 50 * HOUR,
            is_outgoing: false,
            nick: 'Mari Kask',
            from_jid: TELEGRAM_PEER,
            content: text('Tere! Writing from Telegram.'),
        }),
        /*
         * A Telegram GIF through the gateway: a silent MP4 the share
         * marks https://ns.another.im/animation/0, which libtacky reads as kind
         * `animation`: it plays in place, muted and looping, no name.
         */
        msg({
            timestamp: NOW - 50 * HOUR + 2 * MINUTE,
            is_outgoing: false,
            nick: 'Mari Kask',
            from_jid: TELEGRAM_PEER,
            content: media('', [
                attachment({
                    url: 'https://example.org/upload/tg/IMG_5649.MOV',
                    type: 'file',
                    name: 'IMG_5649.MOV',
                    size: 183_402,
                    mime: 'video/mp4',
                    kind: 'animation',
                    width: 480,
                    height: 270,
                    duration: 2400,
                }),
            ]),
        }),
        msg({
            timestamp: NOW - 49 * HOUR,
            is_outgoing: true,
            server_status: '',
            content: text('Hello Mari, it reaches me fine.'),
        }),
    ],
};
// Every stored row has its id, as libtacky (1.3.0 names a row by -id alone) serves it: the ids the mock gives (mock/ids.ts).
giveIds(HISTORY);

/*
 * Three pages' worth of older room chatter, so the history pages backwards
 * in `make dev` the way a real archive does.
 */
{
    const nicks = ['reed', 'mira', 'pavel'];
    const older: Message[] = [];
    for (let i = 0; i < 130; i++) {
        const nick = nicks[i % nicks.length]!;
        older.push(
            msg({
                timestamp: NOW - 2 * 24 * HOUR - (130 - i) * 7 * MINUTE,
                is_outgoing: false,
                nick,
                from_jid: `tacky@conference.another.im/${nick}`,
                content: text(`Older message ${i + 1} of the backlog.`),
            }),
        );
    }
    HISTORY['tacky@conference.another.im']!.unshift(...older);
}

/*
 * The mock's encrypted chats -- Pavel, Mira and the tacky room are on by
 * tacky's default (mock-transport.ts `#omemoOn`) -- hold what such a chat
 * holds: OMEMO 2 rows. A row in the clear there is drawn red (message-row.ts
 * `exposed`), so only the one that shows it is left plain: Pavel's forward
 * of the frozen pond (`encryption: ''`). Calls, withdrawn rows, notices and
 * the unreadable run keep what they had.
 */
for (const jid of ['pavel@another.im', 'mira@example.org', 'tacky@conference.another.im']) {
    for (const m of HISTORY[jid] ?? []) {
        const type = m.content?.type;
        if (m.encryption !== undefined || m.retracted || m.unreadable || (type !== 'text' && type !== 'media')) continue;
        m.encryption = 'omemo';
        m.omemo_profiles ??= ['v2'];
    }
}

/**
 * A chat's newest message, as the real `chatlist` carries it: whole, and the
 * one `last_activity` is the stamp of. Undefined for a chat with no history.
 */
function tail(jid: string): Message | undefined {
    return [...(HISTORY[jid] ?? [])].sort((a, b) => a.timestamp - b.timestamp).at(-1);
}

export const CHATS: ChatEntry[] = [
    {
        jid: 'pavel@another.im',
        name: 'Pavel',
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: NOW - 5 * MINUTE,
        last_message: tail('pavel@another.im'),
        unread: 1,
        unread_mentions: 0,
        approved: true,
        groups: ['Duck pond'],
        pinned: 0,
        callable: true,
        // Their one status (libtacky's status module): no mood, so the
        // phone's own <status/> (people.ts presence.resources).
        status: 'On the bus',
    },
    {
        jid: 'tacky@conference.another.im',
        name: 'tacky',
        source: 'bookmarks',
        room_state: 'joined',
        groupchat: true,
        autojoin: true,
        last_activity: NOW - 20 * MINUTE,
        last_message: tail('tacky@conference.another.im'),
        unread: 3,
        unread_mentions: 1,
        approved: true,
        groups: [],
        pinned: 0,
    },
    {
        jid: 'mira@example.org',
        name: 'Mira',
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: NOW - 25 * HOUR,
        last_message: tail('mira@example.org'),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: ['Duck pond'],
        pinned: 0,
        callable: true,
    },
    // A contact on a text-only client: online, and nothing online advertises
    // the call features, so the row and the header offer no call (offline,
    // she would be rung after a confirm, state/call-reach.ts).
    {
        jid: 'nadia@example.org',
        name: 'Nadia',
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: NOW - 48 * HOUR,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: false,
        presence: 'available',
    },
    // A Telegram user through the server's gateway: "Via Telegram", never encrypted.
    {
        jid: TELEGRAM_PEER,
        name: 'Mari Kask',
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: NOW - 49 * HOUR,
        last_message: tail(TELEGRAM_PEER),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: false,
    },
    // A private message with Kalev in the tacky room: tacky's row names the
    // room and the nick, and the list draws it "Kalev · tacky".
    {
        jid: 'tacky@conference.another.im/Kalev',
        name: 'Kalev',
        source: 'free',
        groupchat: false,
        pm: true,
        room: 'tacky@conference.another.im',
        nick: 'Kalev',
        room_name: 'tacky',
        autojoin: false,
        last_activity: NOW - 30 * HOUR,
        last_message: tail('tacky@conference.another.im/Kalev'),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: false,
    },
];

/**
 * Published avatars, by JID: the hash an `avatar <Update>` names and the
 * base64 `avatar data` answers with. One photo-like PNG, and one logo that
 * is transparent outside its circle, the case `Avatar.qml` backs with a
 * neutral surface rather than the coloured initial.
 */
export const AVATARS: Record<string, { hash: string; data: string }> = {
    'pavel@another.im': {
        hash: '7f3c0e5a1b2d4c6e8f9a0b1c2d3e4f5a6b7c8d9e',
        data: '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',
    },
    'tacky@conference.another.im': {
        hash: '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d',
        data: 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAeklEQVR42u2ZyQ0AIAjAHMcRndg1dAUTbmwT/+0PYQwAAMjCXvO8vpLS6WI05EMiNMXdQyzlzSM85M0iPOVNIkoHRMirRUTKq0QQEBmQQV4UQQABBBBAAAEEME4wjRYPKP8j41P/62qFzVzb3WiL7XSb+0CLCw0AgIgL4GPkqbYdKvsAAAAASUVORK5CYII=',
    },
};
