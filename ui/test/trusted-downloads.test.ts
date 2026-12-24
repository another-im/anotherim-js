// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { trustedSenders } from '../src/state/trusted-senders.js';
import { trustOffer } from '../src/views/trust-sender.js';
import { waitUntil } from './timing.js';

/*
 * "Always download from" (the owner, 2026-12-03) over the mock backend: the
 * list is libtacky's own, which takes another device's add and removal only
 * from a verified one (issue #305); trusting someone has the open
 * chat's pictures from them that waited for a tap come; a stranger nobody
 * trusted still waits.
 */

const STRANGER = 'kadri.kask@another.im';
const OTHER = 'nobody@example.org';

const opened: string[] = [];
class SilentXhr {
    upload = { addEventListener() {} };
    responseType = '';
    timeout = 0;
    open(_m: string, url: string) {
        opened.push(url);
    }
    setRequestHeader() {}
    addEventListener() {}
    send() {}
    abort() {}
}

let saved: typeof globalThis.XMLHttpRequest;
beforeEach(() => {
    opened.length = 0;
    saved = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = SilentXhr as unknown as typeof globalThis.XMLHttpRequest;
});
afterEach(() => {
    globalThis.XMLHttpRequest = saved;
});

async function booted() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const acc = store.state.activeAccount;
    await syncStore(store).load(acc);
    return { backend, store, acc };
}

function picture(from: string, name: string): Partial<Message> {
    return {
        from_jid: from,
        content: { type: 'media', caption: '', attachments: [{ url: `https://files.example.org/${name}.png`, path: '', type: 'image', name: `${name}.png`, size: 10, mime: 'image/png' }] },
    } as Partial<Message>;
}

describe('"Always download from" on libtacky\'s list', () => {
    it("trusting a stranger fetches their waiting picture in the open chat; another stranger's still waits", async () => {
        const { backend, store, acc } = await booted();
        backend.notify('mock', 'stranger', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid === STRANGER));
        await store.openChat(STRANGER);
        backend.notify('mock', 'message', { jid: STRANGER, message: picture(STRANGER, 'k1') as never });
        backend.notify('mock', 'message', { jid: STRANGER, message: picture(OTHER, 'o1') as never });
        const k1 = 'https://files.example.org/k1.png';
        await waitUntil(() => store.state.transfers[k1]?.state === 'idle');
        expect(opened).not.toContain(k1);

        // The picture's offer names them, and runs the trust.
        const m = store.history.state.messages.find((x) => x.content?.attachments?.[0]?.url === k1)!;
        const offer = trustOffer(store, acc, STRANGER, false, m, 'Kadri Kask', undefined);
        expect(offer?.name).toBe('Kadri Kask');
        offer!.run();
        await waitUntil(() => opened.includes(k1));
        expect(trustedSenders(store).trusts(acc, { jid: STRANGER })).toBe(true);
        expect(await store.api.fileTrustedSenders(acc)).toMatchObject([{ jid: STRANGER }]);
        // Nothing is written where any device of the account writes.
        expect(syncStore(store).entries(acc, 'autodl/')).toEqual([]);
        // Trusted now: no offer any more.
        expect(trustOffer(store, acc, STRANGER, false, m, 'Kadri Kask', undefined)).toBeNull();
        // The message from someone else in the same chat is not theirs.
        expect(opened).not.toContain('https://files.example.org/o1.png');
        await backend.stop();
    });

    it("follows another device: its add fetches the open chat's waiting picture, its removal makes the next one wait", async () => {
        const { backend, store, acc } = await booted();
        backend.notify('mock', 'stranger', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid === STRANGER));
        await store.openChat(STRANGER);
        const k2 = 'https://files.example.org/k2.png';
        backend.notify('mock', 'message', { jid: STRANGER, message: picture(STRANGER, 'k2') as never });
        await waitUntil(() => store.state.transfers[k2]?.state === 'idle');

        let told = 0;
        const off = trustedSenders(store).subscribe(() => told++);
        await backend.request('file', 'trust_sender', { acc, jid: STRANGER });
        await waitUntil(() => opened.includes(k2));
        expect(trustedSenders(store).list(acc)).toEqual([{ jid: STRANGER, room: '', occupant_id: '', nick: '' }]);
        expect(told).toBeGreaterThan(0);

        await backend.request('file', 'untrust_sender', { acc, jid: STRANGER });
        await waitUntil(() => trustedSenders(store).list(acc).length === 0);
        const k3 = 'https://files.example.org/k3.png';
        backend.notify('mock', 'message', { jid: STRANGER, message: picture(STRANGER, 'k3') as never });
        await waitUntil(() => store.state.transfers[k3]?.state === 'idle');
        expect(opened).not.toContain(k3);
        off();
        await backend.stop();
    });

    it("another device's entry under `shared`, verified or not, fetches nothing in the open chat (issue #305)", async () => {
        const { backend, store } = await booted();
        backend.notify('mock', 'stranger', {});
        await waitUntil(() => store.state.chats.some((c) => c.jid === STRANGER));
        await store.openChat(STRANGER);
        const waiting = 'https://files.example.org/k4.png';
        const next = 'https://files.example.org/k5.png';
        backend.notify('mock', 'message', { jid: STRANGER, message: picture(STRANGER, 'k4') as never });
        await waitUntil(() => store.state.transfers[waiting]?.state === 'idle');
        backend.notify('mock', 'syncRemote', { key: `autodl/${STRANGER}`, value: '{"nick":"","at":5}' });
        backend.notify('mock', 'message', { jid: STRANGER, message: picture(STRANGER, 'k5') as never });
        await waitUntil(() => !!store.state.transfers[next] && store.state.transfers[next]?.state !== 'active');
        expect(opened).toEqual([]);
        await backend.stop();
    });

    it('removal takes the entry, both forms of an occupant; an anonymous room keeps the occupant id per room', async () => {
        const { backend, store, acc } = await booted();
        const trust = trustedSenders(store);
        const ROOM = 'pond@conference.example.org';
        await trust.setTrusted(acc, { room: ROOM, occupantId: 'occ/1' }, true, 'masked');
        await trust.setTrusted(acc, { jid: 'Carol@Example.org/phone' }, true);
        expect(trust.list(acc)).toEqual([
            { jid: '', room: ROOM, occupant_id: 'occ/1', nick: 'masked' },
            { jid: 'carol@example.org', room: '', occupant_id: '', nick: '' },
        ]);
        expect(trust.trusts(acc, { room: ROOM, occupantId: 'occ/1' })).toBe(true);
        expect(trust.trusts(acc, { room: 'other@conference.example.org', occupantId: 'occ/1' })).toBe(false);
        // The room now shows their JID: the removal takes the occupant id's entry too.
        await trust.setTrusted(acc, { jid: 'someone@example.org', room: ROOM, occupantId: 'occ/1' }, false);
        await trust.setTrusted(acc, { jid: 'carol@example.org' }, false);
        expect(trust.list(acc)).toEqual([]);
        await backend.stop();
    });

    it("an older version's entry is shown, not obeyed: allowed again it counts; removed it is gone", async () => {
        const { backend, store, acc } = await booted();
        const trust = trustedSenders(store);
        await trust.read(acc);
        for (const jid of ['one@example.org', 'two@example.org']) backend.notify('mock', 'syncRemote', { key: `autodl/${jid}`, value: JSON.stringify({ nick: '', at: 5 }) });
        await waitUntil(() => trust.older(acc).length === 2);
        expect(trust.list(acc)).toEqual([]);
        expect(trust.trusts(acc, { jid: 'one@example.org' })).toBe(false);
        // Another device takes the entry of someone trusted here away: nothing changes.
        await trust.setTrusted(acc, { jid: 'one@example.org' }, true);
        backend.notify('mock', 'syncRemote', { key: 'autodl/one@example.org', value: null });
        await waitUntil(() => !syncStore(store).get(acc, 'autodl/one@example.org'));
        expect(trust.trusts(acc, { jid: 'one@example.org' })).toBe(true);
        await trust.dropOlder(acc, { jid: 'two@example.org' });
        expect(trust.older(acc)).toEqual([]);
        // Taken off here, with an older version's entry of theirs: not offered again.
        backend.notify('mock', 'syncRemote', { key: 'autodl/one@example.org', value: '{}' });
        await waitUntil(() => !!syncStore(store).get(acc, 'autodl/one@example.org'));
        await trust.setTrusted(acc, { jid: 'one@example.org' }, false);
        expect(trust.list(acc)).toEqual([]);
        expect(trust.older(acc)).toEqual([]);
        await backend.stop();
    });
});
