// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Who counts as a contact for the `contacts` autofetch policy, as the store
 * answers it (the user: "messages from roster contacts in muc - file not
 * downloaded"). A room's sender is `room/nick`; it is judged by the real JID
 * the room gave for that nick. The files here are on a foreign host with
 * foreign hosts allowed, the one place the sender still decides.
 */

const ACC = 'ann@another.im';
const FRIEND = 'friend@example.org';
const ROOM = 'pond@conference.example.org';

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
    for (const [args, token] of transport.calls('setting', 'get')) {
        transport.deliver(['result', token!, args.key === 'attachment_autofetch_foreign' ? '1' : '']);
    }
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', [chat({ jid: ROOM, groupchat: true })] as never);
    transport.answer('roster', 'get', [{ jid: FRIEND, subscription: 'both', approved: true, groups: [] }] as never);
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
    it("fetches a roster contact's file by the real JID the room gave, and not an anonymous occupant's", async () => {
        const { transport, store } = await seeded();
        const occupants = [
            { nick: 'fr', jid: `${FRIEND}/phone`, caps: {} },
            { nick: 'masked', caps: {} },
        ];
        const mine = fromRoom('fr', 'https://files.example.org/fr.png');
        store.fetchPreview(mine, mine.content!.attachments![0]!);
        await flush();
        const asked = transport.calls('muc', 'occupants');
        expect(asked.at(-1)?.[0]).toEqual({ acc: ACC, jid: ROOM });
        transport.answer('muc', 'occupants', occupants as never);
        await flush();
        // Allowed: the store is asked for a thumbnail kept from an earlier
        // run first, and has none.
        transport.answer('file', 'get_thumbnail', { data: '', mime: '', width: 0, height: 0 });
        await flush();
        expect(opened).toEqual(['https://files.example.org/fr.png']);
        expect(store.state.transfers['https://files.example.org/fr.png']?.state).toBe('active');

        const masked = fromRoom('masked', 'https://files.example.org/masked.png');
        store.fetchPreview(masked, masked.content!.attachments![0]!);
        await flush();
        transport.answer('muc', 'occupants', occupants as never);
        await flush();
        expect(opened).toEqual(['https://files.example.org/fr.png']);
        expect(store.state.transfers['https://files.example.org/masked.png']?.state).toBe('idle');
    });
});
