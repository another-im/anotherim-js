import { describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { Store } from '../src/state/store.js';
import { markMentionsRead, nextMention, unreadMentions } from '../src/state/mention-jump.js';

/* Telegram's "@" over a room's feed (the user, 2026-11-30): its unread mentions, found in the local history. */

const ACC = 'ann@another.im';
const ROOM = 'tea@conference.another.im';

function msg(ts: number, over: Partial<Message> = {}): Message {
    return {
        id: `m${ts}`,
        timestamp: ts,
        from_jid: `${ROOM}/pavel`,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        remote_status: '',
        content: { type: 'text', body: `at ${ts}` },
        ...over,
    } as Message;
}

function storeWith(messages: Message[]) {
    const goto = vi.fn(async () => ({ anchor: 0, bounded_after: true, bounded_before: false, messages }));
    const markRead = vi.fn();
    const store = { api: { messageGoto: goto, chatMarkRead: markRead } } as unknown as Store;
    return { store, goto, markRead };
}

describe("a room's unread mentions", () => {
    it('are the rows mentioning us among the unread tail of theirs, oldest first; none counted, none asked', async () => {
        const rows = [msg(1, { mentions_me: true }), msg(2), msg(3, { mentions_me: true }), msg(4, { is_outgoing: true, from_jid: ACC }), msg(5, { mentions_me: true }), msg(6)];
        const { store, goto } = storeWith(rows);
        // Three of theirs unread: 3, 5, 6.
        const got = await unreadMentions(store, ACC, { jid: ROOM, unread: 3, unread_mentions: 2 });
        expect(got.map((m) => m.timestamp)).toEqual([3, 5]);
        expect(goto).toHaveBeenCalledWith(ACC, ROOM, Number.MAX_SAFE_INTEGER, expect.objectContaining({ source: 'local' }));
        goto.mockClear();
        expect(await unreadMentions(store, ACC, { jid: ROOM, unread: 3, unread_mentions: 0 })).toEqual([]);
        expect(goto).not.toHaveBeenCalled();
    });

    it('are gone to one after another, round again past the last', () => {
        const list = [msg(3, { mentions_me: true }), msg(5, { mentions_me: true })];
        const seen = new Set<string>();
        expect(nextMention(list, seen)?.timestamp).toBe(3);
        expect(nextMention(list, seen)?.timestamp).toBe(5);
        expect(nextMention(list, seen)?.timestamp).toBe(3);
        expect(nextMention([], seen)).toBeNull();
    });

    it('are marked read by moving the read point to the newest of them', async () => {
        const { store, markRead } = storeWith([msg(3, { mentions_me: true }), msg(5, { mentions_me: true }), msg(6)]);
        expect(await markMentionsRead(store, ACC, { jid: ROOM, unread: 3, unread_mentions: 2 })).toBe(true);
        expect(markRead).toHaveBeenCalledWith(ACC, ROOM, 'm5');
        markRead.mockClear();
        expect(await markMentionsRead(store, ACC, { jid: ROOM, unread: 3, unread_mentions: 0 })).toBe(false);
        expect(markRead).not.toHaveBeenCalled();
    });
});
