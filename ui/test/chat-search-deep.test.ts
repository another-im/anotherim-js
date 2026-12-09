import { afterEach, describe, expect, it } from 'vitest';
import { keyOf } from '../src/protocol/message-key.js';
import { ChatSearch } from '../src/state/chat-search.js';
import { rig, until, type Rig } from './state-cov-helpers-a.js';

/*
 * The chat's search over the mock's whole history, not the window's rows:
 * a word only in a page the chat never loaded is found and stepping to it
 * loads that place (a local goto), and Enter / Shift+Enter walk the hits
 * across the search's pages, the window following each one.
 */

const PAVEL = 'pavel@another.im';
const body = (m: { content?: { body?: string } }) => m.content?.body ?? '';

let r: Rig | null = null;
afterEach(async () => {
    await r?.stop();
    r = null;
});

/** Pavel's chat with `count` older rows under it, opened at its newest page. */
async function deep(count: number) {
    r = await rig();
    await r.backend.request('mock', 'backlog', { acc: r.acc, jid: PAVEL, count });
    await r.store.openChat(PAVEL);
    await until(() => r!.store.history.state.messages.length > 0);
    return { store: r.store, search: new ChatSearch(r.store), transport: r.transport };
}

describe('the chat search over the whole store', () => {
    it('finds a match only in a page the window never loaded, and jumping there loads it', async () => {
        const { store, search, transport } = await deep(400);
        expect(store.history.state.messages.some((m) => body(m) === 'Backlog 7 of 400.')).toBe(false);
        search.open();
        search.setQuery('Backlog 7 of');
        search.step(false);
        await until(() => search.state.hitIndex === 0);
        expect(transport.sentArgs('message', 'search').at(-1)).toMatchObject({ chat: PAVEL, source: 'local' });
        expect(transport.sentArgs('message', 'search').at(-1)).not.toHaveProperty('before');
        await until(() => store.history.state.messages.some((m) => body(m) === 'Backlog 7 of 400.'));
        expect(store.history.state.atTail).toBe(false);
        expect(store.history.state.marks.key).toBe(keyOf(search.state.hits[0]!));
    });

    it('walks older and newer across the pages of hits, the window following', async () => {
        const { store, search, transport } = await deep(100);
        search.open();
        search.setQuery('Backlog');
        search.step(false);
        await until(() => search.state.hitIndex === 0);
        expect(search.state.hits).toHaveLength(30);
        expect(search.state.complete).toBe(false);
        // Thirty steps down: the last takes the next page, from the cursor.
        for (let i = 0; i < 30; i++) search.step(false);
        await until(() => search.state.hitIndex === 30);
        expect(transport.sentArgs('message', 'search').at(-1)).toMatchObject({ before: search.state.hits[29]!.timestamp });
        expect(body(search.state.hits[30]!)).toBe('Backlog 70 of 100.');
        await until(() => store.history.state.messages.some((m) => body(m) === 'Backlog 70 of 100.'));
        expect(store.history.state.marks.key).toBe(keyOf(search.state.hits[30]!));
        // And back up over the page's edge.
        search.step(true);
        expect(search.state.hitIndex).toBe(29);
        expect(store.history.state.marks.key).toBe(keyOf(search.state.hits[29]!));
        await until(() => store.history.state.messages.some((m) => body(m) === 'Backlog 71 of 100.'));
        // To the very first: four pages of 30 hold the hundred.
        while (search.hasOlder) {
            const at = search.state.hitIndex;
            search.older();
            await until(() => search.state.hitIndex === at + 1 || (search.state.complete && !search.hasOlder));
        }
        expect(body(search.state.hits[search.state.hitIndex]!)).toBe('Backlog 1 of 100.');
        expect(search.state.hits).toHaveLength(100);
        await until(() => store.history.state.messages.some((m) => body(m) === 'Backlog 1 of 100.'));
    });
});
