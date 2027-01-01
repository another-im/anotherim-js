// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MOCK_ROOMS } from '../src/protocol/mock/rooms.js';
import type { Message, Occupant } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { syncStore } from '../src/state/sync.js';
import { trustedSenders } from '../src/state/trusted-senders.js';
import { autoDownloadItem, trustOffer } from '../src/views/trust-sender.js';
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

/*
 * A Telegram channel (issue #350): a room whose posts are its own, said by an
 * occupant named as the channel with the room's JID for a real one and an
 * occupant id. A group's anonymous admins speak so too, in the group's name.
 */
describe("a channel's pictures", () => {
    const ROOM = 'tacky@conference.another.im';
    const NEWS = { nick: 'Verona News', jid: ROOM, role: 'moderator', affiliation: 'owner', show: '', status: '', occupant_id: 'occ-news' } as const;
    const POST = { nick: 'Verona News', occupant_id: 'occ-news' };
    const version = (features?: string[]) => mockHandler('library.version', () => ({ version: '1.5', known: [], protocols: [], ...(features ? { features } : {}) }));

    beforeEach(() => void MOCK_ROOMS[ROOM]!.occupants.push({ ...NEWS }));
    afterEach(() => {
        MOCK_ROOMS[ROOM]!.occupants.pop();
        version(['conversations_backup', 'trust_room_voice']);
    });

    /** The room open with a post of its own that waits for a tap; `channel` as its row says. */
    async function post(channel: boolean, name: string) {
        const b = await booted();
        await trustedSenders(b.store).read(b.acc);
        const row = b.store.state.chats.find((c) => c.jid.startsWith(ROOM))!;
        row.channel = channel;
        await b.store.openChat(row.jid);
        const say = (n: string, over: Partial<Message> = {}) =>
            b.backend.notify('mock', 'message', { jid: row.jid, message: { ...picture(`${ROOM}/Verona News`, n), ...POST, ...over } as never });
        const url = (n: string) => `https://files.example.org/${n}.png`;
        say(name);
        await waitUntil(() => b.store.state.transfers[url(name)]?.state === 'idle');
        const m = b.store.history.state.messages.find((x) => x.content?.attachments?.[0]?.url === url(name))!;
        const offer = (here: readonly Occupant[] | undefined) => trustOffer(b.store, b.acc, row.jid, true, m, 'Verona News', here);
        return { ...b, say, url, offer, here: [NEWS] as unknown as Occupant[] };
    }

    it("are offered by the channel's name; taken, they come, a member's still waits, and Settings takes it off", async () => {
        const { backend, store, acc, say, url, offer, here } = await post(true, 'c1');
        const o = offer(here);
        expect(o?.name).toBe('Verona News');
        o!.run();
        await waitUntil(() => opened.includes(url('c1')));
        const trust = trustedSenders(store);
        expect(trust.list(acc)).toEqual([{ jid: '', room: ROOM, occupant_id: 'occ-news', nick: 'Verona News' }]);
        expect(offer(here)).toBeNull();
        say('c2', { from_jid: `${ROOM}/reed`, nick: 'reed', occupant_id: 'occ-reed' });
        await waitUntil(() => store.state.transfers[url('c2')]?.state === 'idle');
        expect(opened).not.toContain(url('c2'));
        const item = autoDownloadItem(store, acc, { jid: ROOM, room: ROOM, occupantId: 'occ-news' }, 'Verona News');
        expect(item).toMatchObject({ checked: true });
        await trust.setTrusted(acc, { room: ROOM, occupantId: 'occ-news' }, false);
        expect(trust.list(acc)).toEqual([]);
        await backend.stop();
    });

    it('are offered with nobody known in the room yet, by the occupant id', async () => {
        const { backend, offer } = await post(true, 'c3');
        expect(offer(undefined)?.name).toBe('Verona News');
        await backend.stop();
    });

    it.each([
        ['libtacky 1.5-rc9, which has no such trust', ['conversations_backup']],
        ['one that names no features', undefined],
    ])('are not offered on %s', async (_what, features) => {
        version(features);
        const { backend, store, acc, offer, here } = await post(true, 'c4');
        expect(offer(here)).toBeNull();
        expect(offer(undefined)).toBeNull();
        expect(autoDownloadItem(store, acc, { jid: ROOM, room: ROOM, occupantId: 'occ-news' }, 'Verona News')).toBe(false);
        await backend.stop();
    });

    it("are not offered where a room that is no channel speaks: a group's anonymous admin", async () => {
        const { backend, store, acc, offer, here } = await post(false, 'c5');
        expect(offer(here)).toBeNull();
        expect(autoDownloadItem(store, acc, { jid: ROOM, room: ROOM, occupantId: 'occ-news' }, 'Verona News')).toBe(false);
        // A member of it is a person: as before.
        expect(autoDownloadItem(store, acc, { jid: 'reed@example.net', room: ROOM, occupantId: 'occ-reed' }, 'reed')).toMatchObject({ checked: false });
        await backend.stop();
    });
});
