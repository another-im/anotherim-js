// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { groupCallGrid } from '../src/state/group-call-grid.js';

/*
 * A call's bar held by the views that draw it in their own place (the room
 * view's channels, views/chat-list.ts; the space panel, views/mux-space.ts),
 * the dock drawing none meanwhile (RVK-3).
 */
describe("a call's bar held in place", () => {
    it('stays held while any holder keeps it: the panel let go, the room view still draws it, the dock none', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const grid = groupCallGrid(store);
        let told = 0;
        const off = grid.subscribe(() => told++);
        grid.holdBar('k', true); // the space panel
        grid.holdBar('k', true); // the chat list in the room's own window
        grid.holdBar('k', false); // the panel is closed
        expect(grid.barHeld('k')).toBe(true);
        grid.holdBar('k', false); // the room's window put away
        expect(grid.barHeld('k')).toBe(false);
        // A release with no hold is nothing, and does not go below none.
        grid.holdBar('k', false);
        grid.holdBar('k', true);
        expect(grid.barHeld('k')).toBe(true);
        // Told when held or let go, not for a second holder.
        expect(told).toBe(3);
        off();
        await backend.stop();
    });
});
