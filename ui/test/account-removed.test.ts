import { describe, expect, it } from 'vitest';
import { bookmarks } from '../src/state/bookmarks.js';
import { mlsRooms } from '../src/state/mls-rooms.js';
import { mux } from '../src/state/mux.js';
import { muxVoice } from '../src/state/mux-voice.js';
import { dropAccount } from '../src/state/per-account.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@example.org';
const ROOM = 'p@mux.example.org';
const VOICE = 'voice@mux.example.org';

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.sent = [];
    return { transport, store };
}

describe('an account removed and added again in the same session', () => {
    it('starts with no MUX membership, MLS status, voice channel or bookmarks left from before', async () => {
        const { transport, store } = await setup();
        const m = mux(store);
        // Each store made before the events, as the app makes them at start.
        mlsRooms(store);
        muxVoice(store);
        transport.event('mux', 'Joined', { acc: ACC, room: ROOM, nick: 'ann', occupant_id: 'o' });
        transport.event('mls', 'Status', { acc: ACC, jid: ROOM, on: true, ready: true, members: 2, people: 2, epoch: 3, strangers: 0, full: false });
        const voice = muxVoice(store).resolve(ACC, VOICE);
        transport.answer('muxvoice', 'channel', { room: ROOM });
        await voice;
        expect(bookmarks(store).list(ACC)).toBeUndefined();
        transport.answer('bookmarks', 'get', [{ jid: ROOM, name: 'P', autojoin: true }]);
        await flush();
        expect(m.member(ACC, ROOM)).toBe(true);
        expect(mlsRooms(store).status(ACC, ROOM)?.on).toBe(true);
        expect(muxVoice(store).peekInfo(ACC, VOICE)).not.toBeNull();
        expect(bookmarks(store).peek(ACC)?.map((b) => b.jid)).toEqual([ROOM]);

        transport.event('account', 'Removed', { acc: ACC });
        transport.event('account', 'Added', { acc: ACC });
        expect(m.member(ACC, ROOM)).toBe(false);
        expect(mlsRooms(store).status(ACC, ROOM)?.on ?? false).toBe(false);
        expect(muxVoice(store).peekInfo(ACC, VOICE)).toBeNull();
        expect(bookmarks(store).peek(ACC)).toBeUndefined();
    });
});

describe('dropAccount', () => {
    it("takes the account's own keys and its `acc\\n…` and `acc …` ones, nobody else's", () => {
        const map = new Map<string, number>([
            [ACC, 1],
            [`${ACC}\nx@y`, 2],
            [`${ACC} x@y`, 3],
            [`${ACC}.other`, 4],
            ['bob@example.org\nx@y', 5],
        ]);
        const set = new Set([`${ACC}\nz`, 'bob@example.org']);
        expect(dropAccount(ACC, map, set)).toBe(true);
        expect([...map.keys()]).toEqual([`${ACC}.other`, 'bob@example.org\nx@y']);
        expect([...set]).toEqual(['bob@example.org']);
        expect(dropAccount(ACC, map, set)).toBe(false);
    });
});
