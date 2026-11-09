// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { ownService } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Who counts as a contact for the `contacts` autofetch policy, as the store
 * answers it. A room's sender is `room/nick`, and since 2026-11-08 no
 * contact whoever the room says is behind the nick (the user: "'auto
 * accept' accepts only from contacts"; libtacky 1.2.2 the same): only our
 * own nick, by the real JID the room gave, counts. The files here are on a
 * foreign host with foreign hosts allowed, the one place the sender still
 * decides.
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

async function seeded() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings((key) => (key === 'attachment_autofetch_foreign' ? '1' : ''));
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', [chat({ jid: ROOM, groupchat: true })] as never);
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
    transport.sent = [];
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

describe('the contacts policy in a room', () => {
    it("fetches nothing of a room's occupant by itself, a roster contact's by the real JID neither; our own nick's file comes", async () => {
        const { transport, store } = await seeded();
        const occupants = [
            { nick: 'fr', jid: `${FRIEND}/phone`, caps: {} },
            { nick: 'me', jid: `${ACC}/laptop`, caps: {} },
            { nick: 'masked', caps: {} },
        ];
        for (const nick of ['fr', 'masked']) {
            const m = fromRoom(nick, `https://files.example.org/${nick}.png`);
            store.fetchPreview(m, m.content!.attachments![0]!);
            await flush();
            const asked = transport.calls('muc', 'occupants');
            expect(asked.at(-1)?.[0]).toEqual({ acc: ACC, jid: ROOM });
            transport.answer('muc', 'occupants', occupants as never);
            await flush();
            expect(store.state.transfers[`https://files.example.org/${nick}.png`]?.state, nick).toBe('idle');
        }
        expect(opened).toEqual([]);

        const mine = fromRoom('me', 'https://files.example.org/me.png');
        store.fetchPreview(mine, mine.content!.attachments![0]!);
        await flush();
        transport.answer('muc', 'occupants', occupants as never);
        await flush();
        // Allowed: the store is asked for a thumbnail kept from an earlier
        // run first, and has none.
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.example.org/me.png']);
        expect(store.state.transfers['https://files.example.org/me.png']?.state).toBe('active');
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
