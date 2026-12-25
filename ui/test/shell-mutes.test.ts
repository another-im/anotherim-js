// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { muteRows, muteShell, shellMuteSync, type MuteShell } from '../src/state/shell-mutes.js';
import type { AndroidShell } from '../src/state/android-shell.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The mute list the page keeps the shell told of (Android's PushMutes.kt,
 * the desktop's push_mutes.rs), so a push for a muted room or contact stays
 * quiet while no page is up.
 */
const invoked = vi.hoisted(() => ({ calls: [] as Array<[string, Record<string, unknown>]>, fail: false }));
vi.mock('@tauri-apps/api/core', () => ({
    invoke: async (cmd: string, args: Record<string, unknown>) => {
        invoked.calls.push([cmd, args]);
        if (invoked.fail && cmd === 'push_mutes') throw new Error('the shell said no');
    },
}));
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
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', accounts);
    await flush();
    // Every account's list is read: the first's holds `chats`, the others' none.
    for (const [args, token] of transport.calls('chatlist', 'get')) {
        transport.deliver(['result', token!, (args.acc === accounts[0] ? chats : []) as never]);
    }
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
    return { shell, sent, withdrawn };
}

function item(transport: FakeTransport, acc: string, c: ChatEntry) {
    transport.event('chatlist', 'Item', { acc, item: c as never });
}

describe('the mute list for the shell', () => {
    beforeEach(() => {
        invoked.calls = [];
        invoked.fail = false;
    });

    it('names the rooms on every message to a shell that asks for them (Android, while the messages are locked)', () => {
        const chats = [chat({ jid: `${ROOM}?join`, groupchat: true, notify: 'all' }), chat({ jid: TEAM, groupchat: true, notify: 'mentions' }), chat({ jid: REED })];
        expect(muteRows(chats, Date.now(), true)).toEqual([
            { jid: ROOM, until: '', mentions: false, all: true },
            { jid: TEAM, until: 'never', mentions: true },
        ].sort((a, b) => (a.jid < b.jid ? -1 : 1)));
        expect(muteRows(chats)).toEqual([{ jid: TEAM, until: 'never', mentions: true }]);
    });

    it('lists the muted chats with their expiry and whether a mention gets through', () => {
        const rows = muteRows([
            chat({ jid: REED }),
            chat({ jid: `${ROOM}?join`, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }),
            chat({ jid: TEAM, groupchat: true, muted: 1, muted_until: '', notify: 'mentions' }),
            chat({ jid: 'old@example.net', muted: 1, muted_until: '2000-01-01T00:00:00Z', notify: 'none' }),
            chat({ jid: 'later@example.net', muted: 1, muted_until: '2999-01-01T00:00:00Z', notify: 'none' }),
            // A room left on its default of mentions only, never muted: held
            // back on the device too, since the server may hold no list.
            chat({ jid: 'quiet@conf.example.net', groupchat: true, muted: 0, notify: 'mentions' }),
            // A mute whose end passed, its row not sent again yet: alerts.
            chat({ jid: 'gone@conf.example.net', groupchat: true, muted: 1, muted_until: '2000-01-01T00:00:00Z', notify: 'mentions' }),
            // A 1:1 muted outright whose row says `mentions` (libtacky kept
            // the chat's mentions flag): no mention to let through (0.9.4,
            // a muted Telegram contact's pushes shown).
            chat({ jid: 'gw-contact@telegram.example.net', muted: 1, muted_until: 'never', notify: 'mentions' }),
            // A quiet chat: shown silent, said so.
            chat({ jid: 'hush@example.net', notify: 'all', quiet: true }),
        ]);
        expect(rows).toEqual([
            { jid: 'gw-contact@telegram.example.net', until: 'never', mentions: false },
            { jid: 'hush@example.net', until: 'never', mentions: true, quiet: true },
            { jid: 'later@example.net', until: '2999-01-01T00:00:00Z', mentions: false },
            { jid: ROOM, until: 'never', mentions: false },
            { jid: 'quiet@conf.example.net', until: 'never', mentions: true },
            { jid: TEAM, until: 'never', mentions: true },
        ]);
    });

    it('is not started in a browser', async () => {
        const { store } = await seeded([]);
        expect(muteShell(null, false)).toBeNull();
        expect(shellMuteSync(store, null)).toBeNull();
    });

    it("tells the Android bridge when there is one, Tauri's commands or not", () => {
        const { shell, sent, withdrawn } = fakeShell();
        const bridge = muteShell(shell as unknown as AndroidShell, true)!;
        bridge.pushMutes(ACC, '[]');
        bridge.withdraw('k');
        expect(sent).toEqual([[ACC, []]]);
        expect(withdrawn).toEqual(['k']);
        expect(invoked.calls).toEqual([]);
    });

    it("tells the desktop shell through its commands, and again after a list did not arrive", async () => {
        const { store, transport } = await seeded([chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'mentions' })], [ACC, OTHER]);
        invoked.fail = true;
        shellMuteSync(store, muteShell(null, true));
        await flush();
        const json = JSON.stringify([{ jid: ROOM, until: 'never', mentions: true }]);
        expect(invoked.calls).toEqual([['push_mutes', { acc: ACC, json }]]);
        // refused: not taken as sent, so the next look at the list sends it again
        invoked.fail = false;
        item(transport, ACC, chat({ jid: REED, unread: 1, last_activity: 9 }));
        await flush();
        expect(invoked.calls.filter(([c]) => c === 'push_mutes')).toHaveLength(2);
        // and only once it is through
        item(transport, ACC, chat({ jid: REED, unread: 2, last_activity: 10 }));
        await flush();
        expect(invoked.calls.filter(([c]) => c === 'push_mutes')).toHaveLength(2);
        // another account connecting: its senderless push notice is withdrawn in the shell
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        await flush();
        expect(invoked.calls).toContainEqual(['notify_withdraw', { key: `${OTHER}\u001f` }]);
    });

    it('sends the active account list once loaded, and again only when a mute moves', async () => {
        const { transport, store } = await seeded([
            chat({ jid: ROOM, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' }),
            chat({ jid: REED }),
        ]);
        const { shell, sent } = fakeShell();
        shellMuteSync(store, shell);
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
        shellMuteSync(store, shell);
        expect(sent).toEqual([]);
    });

    it("keeps another account's list from chatlist get after a connect and its rows after", async () => {
        const { transport, store } = await seeded([chat({ jid: REED })], [ACC, OTHER]);
        const { shell, sent, withdrawn } = fakeShell();
        shellMuteSync(store, shell);
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        await flush();
        // libtacky's word that the list moved while it was away: read again.
        transport.event('chatlist', 'Changed', { acc: OTHER });
        await flush();
        // its senderless push notice gives way to the live session
        expect(withdrawn).toContain(`${OTHER}\u001f`);
        // and so does the one of a push that did not decrypt, which named no account (review K5-7)
        expect(withdrawn).toContain('\u001f');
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
    it("empties a removed account's list, once", async () => {
        const { transport, store } = await seeded([chat({ jid: REED })], [ACC, OTHER]);
        const { shell, sent } = fakeShell();
        shellMuteSync(store, shell);
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        await flush();
        // libtacky's word that the list moved while it was away: read again.
        transport.event('chatlist', 'Changed', { acc: OTHER });
        await flush();
        const ask = transport.calls('chatlist', 'get').filter(([a]) => a.acc === OTHER).at(-1)!;
        transport.deliver(['result', ask[1]!, [chat({ jid: TEAM, groupchat: true, muted: 1, muted_until: 'never', notify: 'none' })] as never]);
        await flush();
        expect(sent.at(-1)).toEqual([OTHER, [{ jid: TEAM, until: 'never', mentions: false }]]);
        transport.event('account', 'Removed', { acc: OTHER });
        await flush();
        // The attachment policy is read again first.
        transport.answerSettings();
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        expect(sent.at(-1)).toEqual([OTHER, []]);
        const count = sent.length;
        item(transport, ACC, chat({ jid: REED, unread: 1 }));
        await flush();
        expect(sent.filter(([a]) => a === OTHER)).toHaveLength(2);
        expect(sent).toHaveLength(count);
    });
});

describe('what the Android shell alone is told', () => {
    const room = (jid: string, over: Partial<ChatEntry> = {}) => chat({ jid: `${jid}?join`, groupchat: true, notify: 'mentions', muted: true, ...over });

    it('the mutes with their ends, also where the server is given the lists', async () => {
        const { store } = await seeded([room(TEAM, { muted_until: '2999-01-01T00:00:00Z' })]);
        store.settings.set('push_server_mute_lists', '1');
        store.feature('push', () => ({ state: { enabled: true, filters: { [ACC]: true }, accounts: { [ACC]: { status: 'on' } } } }));
        const { shell, sent } = fakeShell();
        shellMuteSync(store, shell);
        expect(sent).toEqual([[ACC, [{ jid: TEAM, until: '2999-01-01T00:00:00Z', mentions: true }]]]);
    });

    it('a room whose messages the backend caught up with, never a contact, the account or an empty one', async () => {
        const { transport, store } = await seeded([chat({ jid: REED }), room(TEAM)]);
        const told: string[] = [];
        const { shell } = fakeShell();
        shellMuteSync(store, { ...shell, caughtUp: (acc, jid) => void told.push(`${acc} ${jid}`) });
        for (const [jid, count] of [['', 3], [REED, 2], [`${TEAM}?join`, 0], [`${TEAM}?join`, 2]] as const) transport.event('message', 'CatchupDone', { acc: ACC, jid, count });
        await flush();
        expect(told).toEqual([`${ACC} ${TEAM}?join`]);
    });

    it('the chat on screen, as it changes and as the page is seen again', async () => {
        const { store } = await seeded([chat({ jid: REED }), room(TEAM)]);
        const opened: string[] = [];
        const { shell } = fakeShell();
        shellMuteSync(store, { ...shell, opened: (key) => void opened.push(key) });
        expect(opened).toEqual([]);
        void store.openChat(`${TEAM}?join`, ACC);
        await flush();
        expect(opened).toEqual([`${ACC}\u001f${TEAM}`]);
        const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        seen.mockRestore();
        document.dispatchEvent(new Event('visibilitychange'));
        expect(opened).toEqual([`${ACC}\u001f${TEAM}`, '', `${ACC}\u001f${TEAM}`]);
    });
});
