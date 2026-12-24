// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { SECRET_CHAT } from '../src/protocol/mock/mtproto.js';
import { chatStyles } from '../src/state/chat-style.js';
import { pins, SECRET_PINS } from '../src/state/pins.js';
import { isMtprotoJid } from '../src/state/secret-chat.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import '../src/protocol/mock/features.js';
import { waitUntil } from './timing.js';

/*
 * A secret chat's (OTR, Telegram) pins and style stay on this device (R8
 * review D5): libtacky 1.3.0-rc7's move, and earlier betas of this app,
 * put them in the account's sync store, which every device reads. Such an
 * entry is taken here once (the pins) or not drawn (the style), and
 * deleted from the store; a pin made now goes to this installation's own
 * settings.
 */

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
    vi.restoreAllMocks();
});

const V0 = '100200300@telegram.example.org/e2e-1001';

async function opened(entries: Record<string, string>) {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    for (const [key, value] of Object.entries(entries)) await backend.request('mock', 'syncRemote', { acc: ACCOUNT, key, value });
    const sets: string[] = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((module: string, method: string, args?: Record<string, unknown>) => {
        if (module === 'sync' && method === 'set') sets.push(String(args?.key ?? ''));
        return request(module, method, args as never);
    }) as typeof backend.request);
    const store = new Store(backend);
    await store.begin();
    const sync = syncStore(store);
    await waitUntil(() => sync.loaded(ACCOUNT));
    return { store, sync, sets };
}

describe("a secret chat's pins and style", () => {
    it('knows a Telegram secret chat by either shape of its JID', () => {
        expect(isMtprotoJid(SECRET_CHAT)).toBe(true);
        expect(isMtprotoJid(V0)).toBe(true);
        expect(isMtprotoJid('100200300@telegram.example.org')).toBe(false);
        expect(isMtprotoJid('room@conference.another.im/e2e fan')).toBe(false);
    });

    it("takes a stray store entry's pins onto this device once, deletes the entry, and pins here from then on", async () => {
        const { store, sync, sets } = await opened({ [`pins/${SECRET_CHAT}`]: JSON.stringify([{ id: 'tg-1', at: 5 }]) });
        const p = pins(store);
        p.list(ACCOUNT, SECRET_CHAT);
        await waitUntil(() => sync.get(ACCOUNT, `pins/${SECRET_CHAT}`) === undefined);
        await waitUntil(() => p.list(ACCOUNT, SECRET_CHAT).length === 1);
        expect(JSON.parse(store.settings.get(SECRET_PINS))).toEqual({ [`${ACCOUNT}\u001f${SECRET_CHAT}`]: [{ id: 'tg-1', at: 5 }] });
        // A pin made now stays here: nothing written to the store.
        await p.pin(ACCOUNT, SECRET_CHAT, { id: 'm2', server_id: 'tg-2', timestamp: 300 } as unknown as Message);
        await waitUntil(() => p.list(ACCOUNT, SECRET_CHAT).length === 2);
        expect(sets).toEqual([]);
        expect(sync.get(ACCOUNT, `pins/${SECRET_CHAT}`)).toBeUndefined();
        const kept = JSON.parse(store.settings.get(SECRET_PINS)) as Record<string, Array<{ id: string }>>;
        expect(kept[`${ACCOUNT}\u001f${SECRET_CHAT}`]!.map((x) => x.id)).toEqual(['tg-1', 'tg-2']);
        await p.unpin(ACCOUNT, SECRET_CHAT, { id: 'm2', server_id: 'tg-2', timestamp: 300 } as unknown as Message);
        expect(sets).toEqual([]);
        expect(JSON.parse(store.settings.get(SECRET_PINS))).toEqual({ [`${ACCOUNT}\u001f${SECRET_CHAT}`]: [{ id: 'tg-1', at: 5 }] });
    });

    it('draws no stray style entry of a secret chat, and deletes it', async () => {
        const style = JSON.stringify({ wallpaper: 'plain', accent: '#ff0000' });
        const { store, sync } = await opened({ [`chatstyle/${SECRET_CHAT}`]: style, [`chatstyle/${V0}`]: style, 'chatstyle/bob@another.im': style });
        const styles = chatStyles(store);
        expect(styles.own(ACCOUNT, SECRET_CHAT)).toBeUndefined();
        expect(styles.own(ACCOUNT, V0)).toBeUndefined();
        expect(styles.own(ACCOUNT, 'bob@another.im')).toMatchObject({ accent: '#ff0000' });
        await waitUntil(() => sync.get(ACCOUNT, `chatstyle/${SECRET_CHAT}`) === undefined && sync.get(ACCOUNT, `chatstyle/${V0}`) === undefined);
        expect(sync.get(ACCOUNT, 'chatstyle/bob@another.im')).toBeDefined();
    });
});
