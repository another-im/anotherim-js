// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import '../src/protocol/mock/features.js';
import { waitUntil } from './timing.js';

/*
 * The account's sync store (libtacky's `sync`, docs/protocol/sync-0.md) as
 * the app keeps it: the `shared` namespace read whole, kept by <Changed>,
 * a write drawn at once.
 */

async function opened() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { transport, backend, store };
}

describe('the sync store', () => {
    it('keeps a write at once, stamps it from the answer, and reads it back whole', async () => {
        const { store } = await opened();
        const s = syncStore(store);
        await s.ready();
        const heard: Array<[string, string | null, boolean]> = [];
        s.on('draft/', (_acc, key, v, remote) => heard.push([key, v?.value ?? null, remote]));
        const going = s.set(ACCOUNT, 'draft/pavel@another.im', { text: 'hi' });
        expect(s.json(ACCOUNT, 'draft/pavel@another.im')).toEqual({ text: 'hi' });
        await going;
        expect(s.get(ACCOUNT, 'draft/pavel@another.im')!.ts).toBeGreaterThan(0);
        expect(heard).toEqual([['draft/pavel@another.im', '{"text":"hi"}', false]]);
        await s.set(ACCOUNT, 'draft/pavel@another.im', null);
        expect(s.get(ACCOUNT, 'draft/pavel@another.im')).toBeUndefined();
        expect(heard.at(-1)).toEqual(['draft/pavel@another.im', null, false]);
    });

    it('takes another device\'s change from <Changed>', async () => {
        const { store } = await opened();
        const s = syncStore(store);
        await s.ready();
        const heard: boolean[] = [];
        s.on('pins/', (_a, _k, _v, remote) => heard.push(remote));
        // The mock tells a remote write as libtacky would.
        await store.api.wire.sync.set({ acc: ACCOUNT, ns: 'shared', key: 'pins/x@y', value: '[]' });
        await waitUntil(() => s.get(ACCOUNT, 'pins/x@y') !== undefined);
        expect(s.entries(ACCOUNT, 'pins/').map(([k]) => k)).toEqual(['pins/x@y']);
        expect(heard).toEqual([false]);
    });
});
