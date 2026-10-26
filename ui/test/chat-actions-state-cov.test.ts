import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { chatActions, joinFailure } from '../src/state/chat-actions.js';
import { rig, tick, type Rig } from './state-cov-helpers-a.js';

/*
 * "Leave and close" on a room we are not in (closed with no question) and
 * the words for the ways a join fails that the room's banner shows.
 */

const room = (over: Partial<ChatEntry> = {}): ChatEntry => ({
    jid: 'old@rooms.example.org?join',
    name: 'old',
    groupchat: true,
    autojoin: false,
    last_activity: 1,
    unread: 0,
    unread_mentions: 0,
    approved: true,
    groups: [],
    ...over,
});

let r: Rig | null = null;
afterEach(async () => {
    vi.restoreAllMocks();
    await r?.stop();
    r = null;
});

describe('Leave and close', () => {
    it('only closes a room we are not in, without asking', async () => {
        r = await rig();
        // The mock knows no such chat and says so; the page's side is what is under test.
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const closed = await chatActions(r.store).leaveAndClose(r.acc, room());
        expect(closed).toBe(true);
        expect(r.store.ui.state.dialog).toBeNull();
        await tick(5);
        expect(r.transport.sentArgs('chatlist', 'close')).toEqual([{ acc: r.acc, jid: 'old@rooms.example.org?join' }]);
        expect(r.transport.sentArgs('bookmarks', 'leave')).toEqual([]);
    });
});

describe('why a join failed', () => {
    it('says it in words for each condition, else the server\'s own', () => {
        const why = (room_error: string, room_reason?: string) => joinFailure(room({ room_error, room_reason } as Partial<ChatEntry>));
        expect(why('not-authorized')).toBe('This room needs a password, or the one saved is wrong.');
        expect(why('service-unavailable')).toBe('The room is full or not taking anyone now.');
        expect(why('item-not-found')).toBe('This room does not exist.');
        expect(why('gone')).toBe('This room no longer exists.');
        expect(why('remote-server-timeout')).toBe("The room's server did not answer.");
        expect(why('jid-malformed')).toBe('The room does not take this nickname.');
        expect(why('undefined-condition', 'Try later')).toBe('Try later');
        expect(why('undefined-condition')).toBe('');
    });
});
