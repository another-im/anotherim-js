// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import type { TrustedSender } from '../src/protocol/generated/api.js';
import { ownService } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import { trustedSenders } from '../src/state/trusted-senders.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Who counts as a contact for the `contacts` autofetch policy, as the store
 * answers it. A room's sender is `room/nick`, judged by the backend by the
 * real JID the room shows behind it (`file sender_admitted`, libtacky
 * 1.3.0-beta6; the user, 2026-11-22: "in MUCs, even from my contacts I don't
 * receive images automatically, and that's a bug"; from 2026-11-08 no
 * occupant counted). A sender the user trusts for auto-download counts as a
 * contact. The files here are on a foreign host with foreign hosts allowed,
 * the one place the sender still decides.
 */

const ACC = 'ann@another.im';
const FRIEND = 'friend@example.org';
const ROOM = 'pond@conference.example.org';
/** Half a subscription each way: we see TO's presence, FROM sees ours. */
const TO = 'to@example.org';
const FROM = 'from@example.org';

/** An XHR that records the request and never answers: started is all we ask. */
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

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        ...over,
    };
}

async function seeded(settings: Record<string, string> = {}, trust: Array<Partial<TrustedSender>> | null = []) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings((key) => settings[key] ?? (key === 'attachment_autofetch_foreign' ? '1' : ''));
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    // libtacky names a room's row `room?join` (chatlist.tcl), never the bare address (interop#88 bug 13).
    transport.answer('chatlist', 'get', [chat({ jid: `${ROOM}?join`, groupchat: true })] as never);
    transport.answer(
        'roster',
        'get',
        [
            { jid: FRIEND, subscription: 'both', approved: true, groups: [] },
            { jid: TO, subscription: 'to', approved: true, groups: [] },
            { jid: FROM, subscription: 'from', approved: true, groups: [] },
        ] as never,
    );
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    // The "Always download from" list, libtacky's (none, unless the case
    // says), so a stranger's file is judged at once; null leaves it to be
    // read on first use.
    if (trust) {
        void trustedSenders(store).read(ACC);
        await flush();
        transport.answer('file', 'trusted_senders', trust as never);
        await flush();
    }
    // The sync store's read stays answerable.
    transport.sent = transport.sent.filter((f) => f[0] === 'sync' && f[1] === 'list');
    return { transport, store };
}

function fromRoom(nick: string, url: string): Message {
    return {
        timestamp: 1,
        is_outgoing: false,
        jid: ROOM,
        from_jid: `${ROOM}/${nick}`,
        nick,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: {
            type: 'media',
            caption: '',
            attachments: [{ url, path: '', type: 'image', name: 'a.png', size: 10, mime: 'image/png' }],
        },
    } as Message;
}

describe('the contacts policy in a room (the user, 2026-11-22; libtacky 1.3.0-beta6)', () => {
    it("asks the backend who the occupant is, by the message's occupant id: a contact's file comes, a stranger's waits", async () => {
        const { transport, store } = await seeded();
        for (const [nick, admitted] of [
            ['fr', 1],
            ['masked', 0],
        ] as const) {
            const m = { ...fromRoom(nick, `https://files.example.org/${nick}.png`), occupant_id: `occ-${nick}` };
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
            const asked = transport.calls('file', 'sender_admitted');
            expect(asked.at(-1)?.[0]).toEqual({ acc: ACC, from: `${ROOM}/${nick}`, occupant_id: `occ-${nick}` });
            transport.answer('file', 'sender_admitted', admitted);
            await flush();
            if (admitted) transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
            await flush();
            expect(store.state.transfers[`https://files.example.org/${nick}.png`]?.state, nick).toBe(admitted ? 'active' : 'idle');
        }
        // Before 1.3.0-beta6 no occupant's file came (the page asked the occupants, and only our own nick counted).
        expect(transport.calls('muc', 'occupants')).toEqual([]);
        expect(opened).toEqual(['https://files.example.org/fr.png']);
    });

    it('a backend without sender_admitted: only our own nick, by the real JID it holds', async () => {
        const { transport, store } = await seeded();
        const occupants = [
            { nick: 'fr', jid: `${FRIEND}/phone`, caps: {} },
            { nick: 'me', jid: `${ACC}/laptop`, caps: {} },
        ];
        for (const nick of ['fr', 'me']) {
            const m = fromRoom(nick, `https://files.example.org/old-${nick}.png`);
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
            transport.fail('file', 'sender_admitted', 'no such method');
            await flush();
            transport.answer('muc', 'occupants', occupants as never);
            await flush();
            if (nick === 'me') transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
            await flush();
        }
        expect(store.state.transfers['https://files.example.org/old-fr.png']?.state).toBe('idle');
        expect(opened).toEqual(['https://files.example.org/old-me.png']);
    });
});

describe('"Always download from" (the owner, 2026-12-03: trust in a person; issue #305: only from verified devices)', () => {
    const STRANGER = 'stranger@example.org';
    function direct(from: string, url: string): Message {
        return { ...fromRoom('x', url), jid: from, from_jid: from, nick: '' } as Message;
    }

    it("a trusted stranger's picture comes by itself, the list read first; once another device drops them, the next waits", async () => {
        const { transport, store } = await seeded({}, null);
        const m = direct(STRANGER, 'https://files.example.org/s.png');
        store.fetchPreview(m, m.content!.attachments![0]!);
        await flush();
        transport.answer('file', 'trusted_senders', [{ jid: STRANGER, room: '', occupant_id: '', nick: '' }] as never);
        await flush();
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.example.org/s.png']);

        transport.event('file', 'TrustedSenders', { acc: ACC, senders: [] });
        await flush();
        const n = direct(STRANGER, 'https://files.example.org/s2.png');
        store.fetchPreview(n, n.content!.attachments![0]!);
        await flush();
        expect(store.state.transfers['https://files.example.org/s2.png']?.state).toBe('idle');
    });

    it("an entry under `shared`, which any device with the password writes, fetches nothing (issue #305)", async () => {
        const { transport, store } = await seeded();
        transport.answerSync(() => ({ [`autodl/${STRANGER}`]: '{"nick":"","at":1}' }));
        await flush();
        transport.event('sync', 'Changed', { acc: ACC, ns: 'shared', key: 'autodl/second@example.org', value: '{"nick":"","at":2}', deleted: false, ts: 2, remote: true });
        await flush();
        for (const jid of [STRANGER, 'second@example.org']) {
            const m = direct(jid, `https://files.example.org/${jid}.png`);
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
            expect(store.state.transfers[`https://files.example.org/${jid}.png`]?.state, jid).toBe('idle');
        }
        expect(opened).toEqual([]);
        expect(trustedSenders(store).older(ACC).map((e) => e.jid)).toEqual([STRANGER, 'second@example.org']);
    });

    it('works with "Auto-download from contacts" off: a trusted person\'s picture comes, a contact\'s and a stranger\'s wait', async () => {
        const { transport, store } = await seeded({ attachment_autofetch: 'never' }, [{ jid: STRANGER }]);
        for (const jid of [STRANGER, FRIEND, 'other@example.org']) {
            const m = direct(jid, `https://files.example.org/${jid}.png`);
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
        }
        for (const [, token] of transport.calls('file', 'get_thumbnail')) transport.deliver(['result', token!, { data: '', mime: '', width: 0, height: 0 }]);
        await flush();
        expect(opened).toEqual([`https://files.example.org/${STRANGER}.png`]);
        expect(store.state.transfers[`https://files.example.org/${FRIEND}.png`]?.state).toBe('idle');
        expect(store.state.transfers['https://files.example.org/other@example.org.png']?.state).toBe('idle');
    });

    it('keeps the size cap and refuses an address literal of the local network', async () => {
        const { store } = await seeded({ attachment_autofetch_max: '100' }, [{ jid: STRANGER }]);
        const lan = direct(STRANGER, 'https://192.168.1.10/a.png');
        store.fetchPreview(lan, lan.content!.attachments![0]!);
        const plain = direct(STRANGER, 'http://files.example.org/b.png');
        store.fetchPreview(plain, plain.content!.attachments![0]!);
        await flush();
        expect(store.state.transfers['https://192.168.1.10/a.png']?.state).toBe('idle');
        expect(store.state.transfers['http://files.example.org/b.png']?.state).toBe('idle');
        expect(opened).toEqual([]);
    });

    it('in a room that hides JIDs: by the occupant id trusted in that room, never by the nick', async () => {
        const { transport, store } = await seeded({}, [{ room: ROOM, occupant_id: 'occ-masked', nick: 'masked' }]);
        const m = { ...fromRoom('masked', 'https://files.example.org/m1.png'), occupant_id: 'occ-masked' };
        store.fetchPreview(m, m.content!.attachments![0]!);
        await flush();
        transport.answer('file', 'sender_admitted', 0);
        await flush();
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.example.org/m1.png']);
        // Someone else under the same nick (another occupant id) waits.
        const other = { ...fromRoom('masked', 'https://files.example.org/m2.png'), occupant_id: 'occ-impostor' };
        store.fetchPreview(other, other.content!.attachments![0]!);
        await flush();
        transport.answer('file', 'sender_admitted', 0);
        await flush();
        transport.answer('muc', 'occupants', [{ nick: 'masked', occupant_id: 'occ-impostor', caps: {} }] as never);
        await flush();
        expect(store.state.transfers['https://files.example.org/m2.png']?.state).toBe('idle');
        expect(opened).toEqual(['https://files.example.org/m1.png']);
    });

    it('in a room that shows JIDs: by the real JID behind the occupant id', async () => {
        const REAL = 'carol@example.org';
        const { transport, store } = await seeded({}, [{ jid: REAL }]);
        const m = { ...fromRoom('carol', 'https://files.example.org/c.png'), occupant_id: 'occ-carol' };
        store.fetchPreview(m, m.content!.attachments![0]!);
        await flush();
        transport.answer('file', 'sender_admitted', 0);
        await flush();
        transport.answer('muc', 'occupants', [{ nick: 'carol', jid: `${REAL}/phone`, occupant_id: 'occ-carol', caps: {} }] as never);
        await flush();
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.example.org/c.png']);
    });
});

describe("our own server's services count as contacts (the user, 2026-11-08)", () => {
    it('ownService: no localpart, no resource, the account domain or a subdomain', () => {
        expect(ownService('pubsub.another.im', 'another.im')).toBe(true);
        expect(ownService('another.im', 'another.im')).toBe(true);
        expect(ownService('PubSub.Another.IM.', 'another.im')).toBe(true);
        expect(ownService('pubsub.example.org', 'another.im')).toBe(false);
        expect(ownService('evilanother.im', 'another.im')).toBe(false);
        expect(ownService('stranger@another.im', 'another.im')).toBe(false);
        expect(ownService('pubsub.another.im/res', 'another.im')).toBe(false);
        expect(ownService('pubsub.another.im', '')).toBe(false);
    });

    it("a sticker the catalogue's service of our server serves comes by itself; another server's service's and a stranger of ours' wait", async () => {
        const { store } = await seeded();
        const from = {
            'https://files.another.im/cat.webp': 'pubsub.another.im',
            'https://files.example.org/svc.webp': 'pubsub.example.org',
            'https://files.another.im/str.webp': 'stranger@another.im',
            'https://files.another.im/res.webp': 'pubsub.another.im/bot',
        };
        for (const [url, jid] of Object.entries(from)) store.autoloadSticker(url, jid, 'image/webp', 1000);
        await flush();
        for (const url of Object.keys(from).slice(1)) expect(store.state.transfers[url]?.state, url).toBe('idle');
        expect(store.state.transfers['https://files.another.im/cat.webp']?.state).not.toBe('idle');
    });

    it("a picture from our server's service comes by itself under contacts", async () => {
        const { store, transport } = await seeded();
        const m = { ...fromRoom('x', 'https://files.another.im/p.png'), jid: 'pubsub.another.im', from_jid: 'pubsub.another.im', nick: '' } as Message;
        store.fetchPreview(m, m.content!.attachments![0]!);
        await flush();
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.another.im/p.png']);
    });
});

describe('contacts are mutual contacts (the user, 2026-11-09; libtacky 1.2.5)', () => {
    function direct(jid: string, url: string): Message {
        return { ...fromRoom('', url), jid, from_jid: jid, nick: '' } as Message;
    }

    it('a picture comes by itself only from a contact at subscription both; to or from alone waits for a tap', async () => {
        const { store, transport } = await seeded();
        for (const jid of [TO, FROM, FRIEND]) {
            const m = direct(jid, `https://files.example.org/${jid}.png`);
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
        }
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual([`https://files.example.org/${FRIEND}.png`]);
        expect(store.state.transfers[`https://files.example.org/${TO}.png`]?.state).toBe('idle');
        expect(store.state.transfers[`https://files.example.org/${FROM}.png`]?.state).toBe('idle');
    });

    it("a sticker too (the user, 2026-11-09: \"yes, stickers too\"; libtacky 1.2.5): to or from alone waits, both comes", async () => {
        const { store } = await seeded();
        store.autoloadSticker('https://files.example.org/to.webp', TO, 'image/webp', 1000);
        store.autoloadSticker('https://files.example.org/from.webp', FROM, 'image/webp', 1000);
        store.autoloadSticker('https://files.example.org/both.webp', FRIEND, 'image/webp', 1000);
        await flush();
        expect(store.state.transfers['https://files.example.org/to.webp']?.state).toBe('idle');
        expect(store.state.transfers['https://files.example.org/from.webp']?.state).toBe('idle');
        expect(store.state.transfers['https://files.example.org/both.webp']?.state).not.toBe('idle');
    });
});

describe("a file from a device its sender's list of devices does not name (`untrusted_reason` `unlisted`)", () => {
    const from = (jid: string, own: boolean, name: string): Message => ({ ...fromRoom('', `https://files.example.org/${name}.png`), jid, from_jid: jid, is_outgoing: own, encryption: 'omemo', untrusted_sender: true, untrusted_reason: 'unlisted' }) as Message;

    it("waits for a tap, a contact's, a trusted sender's and our own alike; once confirmed it is judged as any", async () => {
        const { transport, store } = await seeded({}, [{ jid: FRIEND }]);
        const state = (name: string) => store.state.transfers[`https://files.example.org/${name}.png`]?.state;
        for (const [jid, own, name] of [
            [FRIEND, false, 'his'],
            [ACC, true, 'ours'],
        ] as const) {
            const m = from(jid, own, name);
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
            transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
            await flush();
            expect(state(name), name).toBe('idle');
        }
        expect(opened).toEqual([]);
        const { untrusted_sender: _f, untrusted_reason: _r, ...listed } = from(FRIEND, false, 'his');
        store.fetchPreview(listed as Message, (listed as Message).content!.attachments![0]!);
        await flush();
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.example.org/his.png']);
        // Asked for by a tap.
        store.loadAttachment('https://files.example.org/ours.png');
        await flush();
        expect(state('ours')).toBe('active');
    });
});
