import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { told } = vi.hoisted(() => ({ told: [] as unknown[] }));
vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (cmd: string, args: unknown) => {
        if (cmd === 'call_group') told.push(args);
    },
}));

import type { JsonValue } from '../src/protocol/frames.js';
import { GroupCallGrid } from '../src/state/group-call-grid.js';
import { Backend } from '../src/protocol/backend.js';
import { Store } from '../src/state/store.js';
import { FakeTransport } from './fake-transport.js';

/*
 * The desktop shell keeps the computer awake during a call. A one-to-one
 * call has a window it counts; a group or voice call is told (`call_group`).
 */
beforeEach(() => {
    told.length = 0;
    vi.stubGlobal('__TAURI_INTERNALS__', {});
});
afterEach(() => vi.unstubAllGlobals());

/** The shell heard this, all of it and in this order (each word is sent by a lazy import). */
const heard = (words: boolean[]) => vi.waitFor(() => expect(told).toEqual(words.map((on) => ({ on }))), { timeout: 10_000 });

describe('a group call on the desktop', () => {
    it('says none as the page starts, then as the first call begins and as the last one ends', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        new GroupCallGrid(new Store(backend));
        // A page loaded again was in a call that holds nothing any more.
        await heard([false]);
        const state = (jid: string, phase: string) =>
            transport.event('groupcall', 'State', { acc: 'ann@example.org', jid, kind: 'muji', phase, participants: [] } as Record<string, JsonValue>);
        state('one@muc.x', 'joining');
        state('one@muc.x', 'live');
        state('two@muc.x', 'live');
        state('one@muc.x', 'left');
        await heard([false, true]);
        state('two@muc.x', 'left');
        await heard([false, true, false]);
    });
});
