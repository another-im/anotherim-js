import { describe, expect, it } from 'vitest';
import { bookmarks, bookmarkJoined } from '../src/state/bookmarks.js';
import { seededStore } from './seeded-store.js';
import { until } from './state-cov-helpers.js';

/*
 * A room's join state as the backend reports it (`bookmarks <RoomState>`)
 * onto the bookmark the list shows, and a list the backend cannot give.
 */

const ACC = 'ann@another.im';
const ROOM = 'tcl@conference.another.im';

describe('the bookmarks’ join states', () => {
    it('follow the backend’s word for a room listed, and ignore one not listed or an account not read', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const b = bookmarks(store);
        expect(b.list(ACC)).toBeUndefined();
        await until(() => transport.calls('bookmarks', 'get').length > 0, 'bookmarks get');
        transport.answer('bookmarks', 'get', [{ jid: ROOM, name: 'Tcl', nick: 'ann', autojoin: true }]);
        await until(() => b.peek(ACC)?.length === 1, 'the list');
        expect(bookmarkJoined(b.find(ACC, ROOM)!)).toBe(false);

        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'joined', reason: '' });
        expect(bookmarkJoined(b.find(ACC, ROOM)!)).toBe(true);
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: ROOM, state: 'error', reason: 'banned' });
        expect(b.find(ACC, ROOM)).toMatchObject({ state: 'error', reason: 'banned' });
        // A room not bookmarked, an account never read: nothing changes.
        const before = b.peek(ACC);
        transport.event('bookmarks', 'RoomState', { acc: ACC, jid: 'other@conference.another.im', state: 'joined' });
        transport.event('bookmarks', 'RoomState', { acc: 'bob@another.im', jid: ROOM, state: 'joined' });
        expect(b.peek(ACC)).toBe(before);
        expect(b.peek('bob@another.im')).toBeUndefined();
    });

    it('a list the backend cannot give is an empty one, read once', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const b = bookmarks(store);
        void b.list(ACC);
        await until(() => transport.calls('bookmarks', 'get').length > 0, 'bookmarks get');
        transport.fail('bookmarks', 'get', 'not connected');
        await until(() => b.peek(ACC) !== undefined, 'the list');
        expect(b.peek(ACC)).toEqual([]);
    });
});
