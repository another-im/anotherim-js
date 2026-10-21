// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { unreadTotal } from '../src/state/unread.js';
import { TapTransport } from './catchup-replay.js';

/*
 * The list, the unread count and the tray each re-read the whole list on
 * `chatlist <Changed>`, and a connect brings two of those besides the
 * store's own re-read on `connected`: seven `chatlist get`s on libtacky's
 * one thread in the middle of its catch-up (the user, 2026-10-21: the
 * desktop slow to catch up). One read out per account is shared by
 * whoever asks while it is out (api.ts chatList).
 */

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

async function boot() {
    const transport = new TapTransport();
    const backend = new Backend(transport, { timeoutMs: 5000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    const unread = unreadTotal(store);
    for (let i = 0; i < 5; i++) await tick();
    transport.sent = [];
    const gets = () => transport.sent.filter((f) => f[0] === 'chatlist' && f[1] === 'get').length;
    return { transport, backend, store, unread, gets };
}

describe('chatlist get, shared', () => {
    it('asks once for a <Changed> however many listen for it', async () => {
        const { transport, backend, gets } = await boot();
        transport.deliver(['event', 'chatlist', 'Changed', { acc: ACCOUNT }]);
        expect(gets()).toBe(1);
        // A second change while the first read is out: its answer comes
        // after this event, so it speaks for it too.
        transport.deliver(['event', 'chatlist', 'Changed', { acc: ACCOUNT }]);
        expect(gets()).toBe(1);
        for (let i = 0; i < 5; i++) await tick();
        // Answered: the next change is read again.
        transport.deliver(['event', 'chatlist', 'Changed', { acc: ACCOUNT }]);
        expect(gets()).toBe(2);
        for (let i = 0; i < 5; i++) await tick();
        await backend.stop();
    });

    it('lands the one answer in the list and the unread count alike', async () => {
        const { transport, backend, store, unread, gets } = await boot();
        const held = hold(transport);
        transport.deliver(['event', 'chatlist', 'Changed', { acc: ACCOUNT }]);
        expect(gets()).toBe(1);
        const row = { jid: 'mira@example.org', name: 'Mira', groupchat: false, approved: true, groups: [], last_activity: 1, unread: 4, unread_mentions: 0 };
        transport.deliver(['result', held.token(), [row]]);
        held.release();
        for (let i = 0; i < 5; i++) await tick();
        expect(store.state.chats.map((c) => c.jid)).toEqual(['mira@example.org']);
        expect(unread.total).toBe(4);
        await backend.stop();
    });

    it('asks again for an event that follows the answer in the same run of frames', async () => {
        const { transport, backend, gets } = await boot();
        const held = hold(transport);
        transport.deliver(['event', 'chatlist', 'Changed', { acc: ACCOUNT }]);
        expect(gets()).toBe(1);
        // The answer and a <Changed> after it, in one go, as the shell
        // hands a run of frames over: the answer's promise has not run its
        // callbacks yet when the event is heard.
        transport.deliver(['result', held.token(), []]);
        transport.deliver(['event', 'chatlist', 'Changed', { acc: ACCOUNT }]);
        expect(gets()).toBe(2);
        held.release();
        await backend.stop();
    });
});

/** Keep the mock from answering `chatlist get`, and say the token it went out with. */
function hold(transport: TapTransport) {
    let token = 0;
    const send = transport.inner.send.bind(transport.inner);
    transport.inner.send = (f) => {
        if (f[0] === 'chatlist' && f[1] === 'get') {
            token = f[3] as number;
            return;
        }
        send(f);
    };
    return { token: () => token, release: () => void (transport.inner.send = send) };
}
