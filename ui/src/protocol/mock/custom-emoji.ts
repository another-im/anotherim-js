import type { JsonValue } from '../frames.js';
import type { CustomEmoji } from '../generated/api.js';
import type { Message } from '../model.js';
import { nowUs } from './fixtures.js';
import { mockHandler } from './handlers.js';
import { mockFace, mockPrime } from './stickers.js';

/*
 * XEP-0514 custom emoji as libtacky 1.1.9 hands them on a row
 * (Message.custom_emoji): spans over the body naming a picture by hash and
 * where it is. `mock emoji` puts two of Mira's messages in her chat, one
 * with an emoji in its words and one with three alone; the pictures are
 * the stickers' drawn faces, put into the attachments' cache first.
 */

const HOST = 'https://emoji.mock.another.im';

function emoji(name: string, hue: number, mood: number, begin: number, end: number): CustomEmoji {
    const url = mockFace(`${HOST}/${name}.png`, hue, mood);
    return { algo: 'sha-256', hash: `mock-${name}`, begin, end, name: `:${name}:`, media_type: 'image/png', url };
}

mockHandler('mock.emoji', (args, ctx) => {
    const jid = String(args.jid ?? 'mira@example.org');
    const now = nowUs();
    // "Lunch was :yum: again" -- code points 10..15 are ":yum:".
    const inline = 'Lunch was :yum: again';
    const at = [...inline.slice(0, inline.indexOf(':yum:'))].length;
    const rows: Message[] = [
        {
            timestamp: now + 10,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            from_jid: jid,
            nick: 'Mira',
            server_id: `emoji-${now}-1`,
            content: { type: 'text', body: inline },
            custom_emoji: [emoji('yum', 0, 0, at, at + 5)],
        },
        {
            timestamp: now + 20,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            from_jid: jid,
            nick: 'Mira',
            server_id: `emoji-${now}-2`,
            content: { type: 'text', body: ':party: :duck: :party:' },
            custom_emoji: [emoji('party', 4, 2, 0, 7), emoji('duck', 2, 0, 8, 14), emoji('party', 4, 2, 15, 22)],
        },
    ];
    void mockPrime().then(() => {
        for (const row of rows) {
            (ctx.history[jid] ??= []).push(row);
            ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
        }
    });
    return null;
});
