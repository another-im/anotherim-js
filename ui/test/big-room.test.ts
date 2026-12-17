// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';

/*
 * A big public room on another server (mock/big-room.ts), as the owner
 * opened ru@chat.404.city on 2026-12-17 and 0.10.0's page froze on Android:
 * 2000 long lines, 1500 unread, then the join's 500 presences in one burst,
 * no MUC/Sub. The whole shell on the mock, its requests to the backend
 * counted: the room is joined by nobody here (libtacky joins it, once), it
 * opens with one jump to its read point instead of twenty pages back, and
 * the burst asks our role once, not twice a presence. The time this takes
 * in WebKit is tools/smoke-webkit.py's "big room opens without a long task".
 */

afterEach(() => {
    document.body.innerHTML = '';
});

describe('a big public room, opened and joined', () => {
    it('joins nothing, opens with one jump to its read point, and asks our role a few times, not per presence', { timeout: 60_000 }, async () => {
        const { Backend } = await import('../src/protocol/backend.js');
        const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
        const { MOCK_BIG_ROOM } = await import('../src/protocol/mock/big-room.js');
        const { Store } = await import('../src/state/store.js');
        await import('../src/views/features.js');
        const { AimAppShell } = await import('../src/views/app-shell.js');
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 20000 });
        await backend.start();
        const store = new Store(backend);
        const shell = new AimAppShell();
        const settle = async () => {
            for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
            await shell.updateComplete;
        };
        await store.begin();
        shell.store = store;
        document.body.replaceChildren(shell);
        await settle();
        await backend.request('mock', 'bigRoom', { occupants: 500, messages: 2000, unread: 1500 });
        await settle();
        const asked: Record<string, number> = {};
        const request = backend.request.bind(backend);
        backend.request = ((m: string, f: string, a?: never) => {
            asked[`${m}.${f}`] = (asked[`${m}.${f}`] ?? 0) + 1;
            return request(m, f, a);
        }) as typeof backend.request;
        await store.openChat(MOCK_BIG_ROOM);
        for (let i = 0; i < 10; i++) await settle();
        await backend.request('mock', 'bigRoomJoin', {});
        for (let i = 0; i < 20; i++) await settle();
        expect(asked['muc.join'] ?? 0).toBe(0);
        expect(asked['bookmarks.join'] ?? 0).toBe(0);
        // One jump to the read point. (happy-dom lays nothing out, so the feed
        // reads as scrolled to its top and pages back on its own after it: the
        // pages read are the WebKit smoke's to count.)
        expect(asked['message.goto']).toBe(1);
        // Our role: a few asks (the chat's opening, the join), not two a presence.
        expect(asked['muc.my_role'] ?? 0).toBeLessThanOrEqual(8);
        expect(asked['muc.my_affiliation'] ?? 0).toBeLessThanOrEqual(8);
        await backend.stop();
    });
});
