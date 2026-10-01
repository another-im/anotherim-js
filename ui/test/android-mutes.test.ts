// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { androidMuteSync, muteRows, type MuteShell } from '../src/state/android-mutes.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The mute list the page keeps the Android shell told of (PushMutes.kt), so
 * a push for a muted room or contact stays quiet while no page is up.
 */
const ACC = 'ann@another.im';
const OTHER = 'ann@work.example';
const ROOM = 'lobby@rooms.example.org';
const TEAM = 'team@rooms.example.org';
const REED = 'reed@example.net';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        source: 'roster',
        groupchat: false,
        autojoin: false,
        last_activity: 1,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

async function seeded(chats: ChatEntry[], accounts = [ACC]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', accounts);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    return { transport, store };
}

function fakeShell() {
    const sent: Array<[string, unknown]> = [];
    const withdrawn: string[] = [];
    const shell: MuteShell = {
        pushMutes: (acc, json) => void sent.push([acc, JSON.parse(json)]),
        withdraw: (key) => void withdrawn.push(key),
    };
    return { shell: shell as unknown as AndroidShell, sent, withdrawn };
}

function item(transport: FakeTransport, acc: string, c: ChatEntry) {
    transport.event('chatlist', 'Item', { acc, item: c as never });
}

describe('the mute list for the Android shell', () => {
    it('lists the muted chats with their expiry and whether a mention gets through', () => {
        const rows = muteRows([
            chat({ jid: REED }),
            chat({ jid: `${ROOM}?join`, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }),
            chat({ jid: TEAM, groupchat: true, muted: 1, muted_until: '', notify: 'mentions' }),
            chat({ jid: 'old@example.net', muted: 1, muted_until: '2000-01-01T00:00:00Z', notify: 'none' }),
            chat({ jid: 'later@example.net', muted: 1, muted_until: '2999-01-01T00:00:00Z', notify: 'none' }),
        ]);
        expect(rows).toEqual([
            { jid: 'later@example.net', until: '2999-01-01T00:00:00Z', mentions: false },
            { jid: ROOM, until: 'never', mentions: false },
            { jid: TEAM, until: 'never', mentions: true },
        ]);
    });

    it('is not started for a shell older than the page', async () => {
        const { store } = await seeded([]);
        const old = { ...fakeShell().shell, pushMutes: undefined } as AndroidShell;
        expect(androidMuteSync(store, old)).toBeNull();
        expect(androidMuteSync(store, null)).toBeNull();
    });

    it('sends the active account list once loaded, and again only when a mute moves', async () => {
        const { transport, store } = await seeded([
            chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }),
            chat({ jid: REED }),
        ]);
        const { shell, sent } = fakeShell();
        androidMuteSync(store, shell);
        expect(sent).toEqual([[ACC, [{ jid: ROOM, until: 'never', mentions: false }]]]);
        // a message moving the row is not a change of the list
        item(transport, ACC, chat({ jid: REED, unread: 2, last_activity: 5 }));
        await flush();
        expect(sent).toHaveLength(1);
        // muted on another device: the row arrives muted
        item(transport, ACC, chat({ jid: REED, muted: 1, muted_until: '2999-01-01T00:00:00Z', notify: 'none' }));
        await flush();
        expect(sent.at(-1)).toEqual([
            ACC,
            [
                { jid: ROOM, until: 'never', mentions: false },
                { jid: REED, until: '2999-01-01T00:00:00Z', mentions: false },
            ],
        ]);
        // the room unmuted: gone from the list
        item(transport, ACC, chat({ jid: ROOM, groupchat: true, muted: 0, muted_until: '', notify: 'all' }));
        await flush();
        expect(sent.at(-1)).toEqual([ACC, [{ jid: REED, until: '2999-01-01T00:00:00Z', mentions: false }]]);
    });

    it('never takes a list not loaded yet for "nothing muted"', async () => {
        const { store } = await seeded([]);
        const { shell, sent } = fakeShell();
        androidMuteSync(store, shell);
        expect(sent).toEqual([]);
    });

    it("keeps another account's list from chatlist get on connect and its rows after", async () => {
        const { transport, store } = await seeded([chat({ jid: REED })], [ACC, OTHER]);
        const { shell, sent, withdrawn } = fakeShell();
        androidMuteSync(store, shell);
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        await flush();
        // its senderless push notice gives way to the live session
        expect(withdrawn).toContain(`${OTHER}\u001f`);
        const ask = transport.calls('chatlist', 'get').filter(([a]) => a.acc === OTHER).at(-1)!;
        transport.deliver(['result', ask[1]!, [chat({ jid: TEAM, groupchat: true, muted: 1, muted_until: 'never', notify: 'mentions' })] as never]);
        await flush();
        expect(sent.at(-1)).toEqual([OTHER, [{ jid: TEAM, until: 'never', mentions: true }]]);
        item(transport, OTHER, chat({ jid: TEAM, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }));
        await flush();
        expect(sent.at(-1)).toEqual([OTHER, [{ jid: TEAM, until: 'never', mentions: false }]]);
        // nothing of it was sent as the active account's
        expect(sent.filter(([a]) => a === ACC)).toEqual([[ACC, []]]);
    });
});
