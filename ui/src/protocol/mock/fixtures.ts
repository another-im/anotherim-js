import type { ChatEntry, Message, RosterItem } from '../model.js';

/**
 * A small, fixed world for the mock backend. Everything here is invented; the
 * point is to exercise every shape the real backend sends -- an outgoing
 * message with a delivery status, an edited one, a retracted one, reactions, a
 * reply, an attachment, a groupchat, an unread count -- not to look plausible.
 */

export const ACCOUNT = 'ann@another.im';

export const ROSTER: RosterItem[] = [
    { jid: 'pavel@another.im', name: 'Pavel', subscription: 'both', approved: true, groups: ['Duck pond'] },
    { jid: 'mira@example.org', name: 'Mira', subscription: 'both', approved: true, groups: ['Duck pond'] },
    { jid: 'reed@example.net', name: 'Reed', subscription: 'from', ask: 'subscribe', approved: false, groups: [] },
];

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 8, 18, 9, 0, 0);

function content(body: string, extra: Partial<Message['content']> = {}): Message['content'] {
    return { type: 'text', body, caption: '', formatting: [], matches: [], attachments: [], ...extra };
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
            content: content('Did the archive relink after the zippy trim?'),
        }),
        msg({
            timestamp: NOW - 3 * HOUR + 90_000,
            is_outgoing: true,
            server_status: 'delivered',
            remote_status: 'read',
            encryption: 'omemo',
            content: content('It did, once I deleted the old one. Five megabytes smaller.'),
        }),
        msg({
            timestamp: NOW - 2 * HOUR,
            is_outgoing: false,
            nick: 'Pavel',
            content: content('Good. I still owe you a browser client.'),
            reactions: { '\u{1f44d}': { reactors: ['ann@another.im'], mine: true } },
        }),
        msg({
            timestamp: NOW - 40 * 60_000,
            is_outgoing: true,
            server_status: 'delivered',
            edited: true,
            edited_ts: NOW - 39 * 60_000,
            content: content('Starting on it now -- the UI first, since the Rust side is gated upstream.'),
        }),
        msg({
            timestamp: NOW - 30 * 60_000,
            is_outgoing: false,
            nick: 'Pavel',
            retracted: true,
            content: content(''),
        }),
        msg({
            timestamp: NOW - 12 * 60_000,
            is_outgoing: false,
            nick: 'Pavel',
            reply_to_ts: NOW - 40 * 60_000,
            content: content('Which part is gated?'),
        }),
    ],
    'mira@example.org': [
        msg({
            timestamp: NOW - 26 * HOUR,
            is_outgoing: false,
            nick: 'Mira',
            content: content('Photo from the pond', {
                attachments: [
                    {
                        url: 'https://example.org/upload/pond.jpg',
                        path: '',
                        type: 'image',
                        name: 'pond.jpg',
                        size: 184_320,
                        mime: 'image/jpeg',
                    },
                ],
            }),
        }),
        msg({
            timestamp: NOW - 25 * HOUR,
            is_outgoing: true,
            server_status: 'sent',
            content: content('Lovely. Is that the mallard?'),
        }),
    ],
    'tacky@conference.another.im': [
        msg({
            timestamp: NOW - 5 * HOUR,
            is_outgoing: false,
            nick: 'reed',
            content: content('Anyone got Tcl 9 running under Emscripten yet?'),
        }),
        msg({
            timestamp: NOW - 4 * HOUR,
            is_outgoing: false,
            nick: 'mira',
            content: content('The notifier is the whole problem. A browser thread cannot block.'),
        }),
        msg({
            timestamp: NOW - 20 * 60_000,
            is_outgoing: false,
            nick: 'pavel',
            content: content('ann is spiking it. Asyncify is the fallback.'),
        }),
    ],
};

export const CHATS: ChatEntry[] = [
    {
        jid: 'pavel@another.im',
        name: 'Pavel',
        groupchat: false,
        autojoin: false,
        last_activity: NOW - 12 * 60_000,
        unread: 1,
        unread_mentions: 0,
        approved: true,
        groups: ['Duck pond'],
    },
    {
        jid: 'tacky@conference.another.im',
        name: 'tacky',
        groupchat: true,
        autojoin: true,
        last_activity: NOW - 20 * 60_000,
        unread: 3,
        unread_mentions: 1,
        approved: true,
        groups: [],
    },
    {
        jid: 'mira@example.org',
        name: 'Mira',
        groupchat: false,
        autojoin: false,
        last_activity: NOW - 25 * HOUR,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: ['Duck pond'],
    },
];
