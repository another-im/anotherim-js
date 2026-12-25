import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Args, JsonValue } from '../src/protocol/frames.js';
import { ChatSearch } from '../src/state/chat-search.js';
import { rig, tick, type Rig } from './state-cov-helpers-a.js';

/*
 * The chat's search bar past its first page: opened twice (it only takes
 * the focus again), Enter walking down the hits and on into the next page
 * the archive has, Shift+Enter back up, and an emptied box dropping the
 * hits and their marks.
 */

const PAVEL = 'pavel@another.im';

const hit = (ts: number): JsonValue => ({
    timestamp: ts,
    chat_jid: PAVEL,
    is_outgoing: false,
    from_jid: PAVEL,
    content: { type: 'text', body: 'the pond', matches: [{ offset: 4, length: 4 }] },
});

let r: Rig | null = null;
afterEach(async () => {
    vi.restoreAllMocks();
    await r?.stop();
    r = null;
});

/** A search whose pages the test hands out, one per request, every request kept. */
async function searchWith(pages: JsonValue[]) {
    r = await rig();
    await r.store.openChat(PAVEL);
    const asked: Args[] = [];
    const request = r.backend.request.bind(r.backend);
    vi.spyOn(r.backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        if (m === 'message' && n === 'search') {
            asked.push(a ?? {});
            return Promise.resolve(pages.shift() ?? { messages: [], complete: true, last: 0 });
        }
        return request(m, n, a);
    }) as typeof r.backend.request);
    return { store: r.store, asked, search: new ChatSearch(r.store) };
}

describe('the chat search bar', () => {
    it('opened again only takes the focus again', async () => {
        const { search } = await searchWith([]);
        search.open();
        search.setQuery('pond');
        const focus = search.state.focus;
        search.open();
        expect(search.state.focus).toBe(focus + 1);
        expect(search.state.query).toBe('pond');
    });

    it('walks down the hits with Enter, on into the next page, and back up with Shift+Enter', async () => {
        const { search, asked, store } = await searchWith([
            { messages: [hit(30), hit(20)], complete: false, last: 20 },
            { messages: [hit(10)], complete: true, last: 10 },
        ]);
        search.open();
        search.setQuery('pond');
        search.step(false);
        await tick(5);
        expect(search.state.hitIndex).toBe(0);
        expect(search.hasOlder).toBe(true);
        expect(search.hasNewer).toBe(false);
        search.step(false);
        expect(search.state.hitIndex).toBe(1);
        expect(store.history.state.marks.key).toBe('@20');
        // Past the page's end: the next page is asked for, from the cursor, and its first hit shown.
        search.step(false);
        expect(asked.at(-1)).toMatchObject({ query: 'pond', before: 20, source: 'local' });
        await tick(5);
        expect(search.state.hitIndex).toBe(2);
        expect(store.history.state.marks.key).toBe('@10');
        expect(search.hasOlder).toBe(false);
        // At the very end Enter asks for nothing more.
        search.step(false);
        expect(asked).toHaveLength(2);
        search.step(true);
        expect(search.state.hitIndex).toBe(1);
        expect(search.hasNewer).toBe(true);
    });

    it('says it when the device could not store what the server found (libtacky 1.5)', async () => {
        const { search, store } = await searchWith([]);
        const said = vi.spyOn(store.ui, 'toast');
        vi.spyOn(store.api, 'messageSearch').mockRejectedValue(new Error('The messages could not be saved on this device'));
        search.open();
        search.setQuery('pond');
        search.run();
        await tick(5);
        expect(search.state.failed).toBe(true);
        expect(said).toHaveBeenCalledWith('The messages could not be saved on this device', 5000);
    });

    it('drops the hits and their marks when the box is emptied', async () => {
        const { search, store } = await searchWith([{ messages: [hit(30)], complete: true, last: 30 }]);
        search.open();
        search.setQuery('pond');
        search.run();
        await tick(5);
        expect(store.history.state.marks.key).toBe('@30');
        search.setQuery('');
        expect(search.state).toMatchObject({ hits: [], hitIndex: -1, searched: false, complete: false, failed: false });
        expect(store.history.state.marks.key).toBe('');
    });
});

describe('the chat search bar with no network', () => {
    const emit = (state: string) =>
        r!.backend.notify('mock', 'emit', { module: 'conn', name: 'State', args: { acc: r!.store.state.activeAccount, state } });

    it('searches the store alone and hides the Server toggle while the account is offline', async () => {
        const { search, asked } = await searchWith([
            { messages: [hit(30)], complete: true, last: 30 },
            { messages: [hit(30)], complete: true, last: 30 },
        ]);
        search.open();
        await tick(5);
        expect(search.state).toMatchObject({ online: true, remoteAvailable: true });
        search.toggleServer();
        search.setQuery('pond');
        search.run();
        await tick(5);
        expect(asked.at(-1)).toMatchObject({ query: 'pond', source: 'both' });
        emit('offline');
        await tick(5);
        expect(search.state.online).toBe(false);
        search.run();
        await tick(5);
        expect(asked.at(-1)).toMatchObject({ query: 'pond', source: 'local' });
        expect(search.state.hits).toHaveLength(1);
        emit('connected');
        await tick(5);
        expect(search.state.online).toBe(true);
    });
});
