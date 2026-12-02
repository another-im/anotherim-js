// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { ownName, personName, personNameOf } from '../src/state/person-name.js';
import { rosterName } from '../src/state/member-name.js';
import { vcardProfiles } from '../src/state/vcard-profiles.js';
import { Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import { AimAppShell } from '../src/views/app-shell.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/contact-info.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * The owner, 2026-12-02: a contact renamed locally kept their old name in
 * the chat's header. The user's own name for a contact wins everywhere
 * (state/person-name.ts): the roster's name, then the nick they publish or
 * their vCard, then the address; and a rename shows without the chat being
 * opened again.
 */

const ACC = 'ann@another.im';
const BOB = 'bob@another.im';

afterEach(() => {
    document.body.replaceChildren();
});

class Recorder implements Notifier {
    shown: Alert[] = [];
    ready() {
        return true;
    }
    show(_key: string, a: Alert) {
        this.shown.push(a);
    }
    withdraw() {}
}

/** A store with Bob's row (`row`), the roster read again with `roster` after a roster <Changed>, his vCard read as `card`. */
async function world(row: ChatEntry, roster: Array<{ jid: string; name: string }>, card?: Record<string, string>) {
    const seeded = await seededStore({ [ACC]: [row] });
    const { transport, store } = seeded;
    transport.event('roster', 'Changed', { acc: ACC, action: 'update', jid: BOB });
    // Read again once the roster's changes settle (ROSTER_SETTLE_MS).
    await vi.waitFor(() => expect(transport.calls('roster', 'get')).toHaveLength(1));
    transport.answer(
        'roster',
        'get',
        roster.map((r) => ({ ...r, subscription: 'both', ask: '', approved: 0, groups: [] })),
    );
    await flush();
    if (card) {
        vcardProfiles(store).ensure(ACC, BOB);
        await flush();
        transport.answer('vcard', 'get', card);
        await flush();
    }
    return seeded;
}

describe('what a person is called', () => {
    it('is the roster name before their published nick and their vCard, then theirs, then nothing', async () => {
        // A row that names Bob by the nick he publishes, his roster item the user's own name for him.
        const nick = chatRow({ jid: BOB, name: 'Bobby', source: 'roster' });
        const { store } = await world(nick, [{ jid: BOB, name: 'Uncle Bob' }], { fn: 'Robert Card', nickname: 'rc' });
        expect(store.state.roster.map((r) => r.name)).toEqual(['Uncle Bob']);
        expect(personName(store, ACC, nick)).toBe('Uncle Bob');
        expect(ownName(store, ACC, nick)).toBe('Uncle Bob');
        expect(personNameOf(store, ACC, BOB)).toBe('Uncle Bob');
        // No roster name: the nick, else the vCard, else '' for the address.
        const unnamed = await world(chatRow({ jid: BOB, name: 'Bobby', name_source: 'pep', source: 'roster' }), [{ jid: BOB, name: '' }], {
            fn: 'Robert Card',
        });
        expect(personNameOf(unnamed.store, ACC, BOB)).toBe('Bobby');
        const carded = await world(chatRow({ jid: BOB, name: '', name_source: '', source: 'roster' }), [{ jid: BOB, name: '' }], { fn: 'Robert Card' });
        expect(personNameOf(carded.store, ACC, BOB)).toBe('Robert Card');
        const bare = await world(chatRow({ jid: BOB, name: '', name_source: '', source: 'roster' }), [{ jid: BOB, name: '' }]);
        expect(personNameOf(bare.store, ACC, BOB)).toBe('');
        // A room keeps its own name.
        expect(personName(store, ACC, chatRow({ jid: 'r@muc.another.im?join', name: 'Tea', groupchat: true }))).toBe('Tea');
    });

    it("trusts the contact's row over a roster read from before it: a name the roster dropped is gone", async () => {
        const row = chatRow({ jid: BOB, name: 'Bobby', name_source: 'pep', source: 'roster' });
        const { store } = await world(row, [{ jid: BOB, name: 'Old name' }]);
        expect(rosterName(store, ACC, BOB)).toBe('');
        expect(personName(store, ACC, row)).toBe('Bobby');
    });

    it("names a secret chat by its contact's row as it is now", async () => {
        const plain = chatRow({ jid: BOB, name: 'Uncle Bob', name_source: 'roster', source: 'roster' });
        const secret = chatRow({ jid: `${BOB}/phone`, name: 'Old name', kind: 'secret', peer: BOB, source: 'secret' });
        const { store } = await seededStore({ [ACC]: [plain, secret] });
        expect(personName(store, ACC, secret)).toBe('Uncle Bob');
    });
});

describe('a contact with their own name and a roster name', () => {
    const row = chatRow({ jid: BOB, name: 'Bobby', source: 'roster', subscription: 'both' });

    it('shows the roster name in the header', async () => {
        const { store } = await world(row, [{ jid: BOB, name: 'Uncle Bob' }], { fn: 'Robert Card' });
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = store.state.chats[0]!;
        document.body.appendChild(view);
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('header .who .name')!.textContent).toBe('Uncle Bob');
    });

    it('shows the roster name in the chat list', async () => {
        const { store } = await world(row, [{ jid: BOB, name: 'Uncle Bob' }], { fn: 'Robert Card' });
        const list = document.createElement('aim-chat-list') as AimChatList;
        list.store = store;
        list.acc = ACC;
        list.chats = store.state.chats;
        document.body.appendChild(list);
        await list.updateComplete;
        expect(list.shadowRoot!.querySelector(`li[data-jid="${BOB}"] .title .name`)!.textContent).toBe('Uncle Bob');
    });

    it("titles a notification by the roster name", async () => {
        const { store, transport } = await world(row, [{ jid: BOB, name: 'Uncle Bob' }], { fn: 'Robert Card' });
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: BOB, nick: 'Bobby', body: 'hi', unread: 1 });
        expect(n.shown.map((a) => a.title)).toEqual(['Uncle Bob']);
    });

    it('shows the roster name on the contact page', async () => {
        const { store } = await world(row, [{ jid: BOB, name: 'Uncle Bob' }], { fn: 'Robert Card' });
        const page = document.createElement('aim-contact-info') as AimContactInfo;
        page.store = store;
        page.acc = ACC;
        page.jid = BOB;
        document.body.appendChild(page);
        await page.updateComplete;
        expect(page.shadowRoot!.querySelector('.head .name')!.textContent!.trim()).toBe('Uncle Bob');
    });
});

describe('a rename while the chat is open', () => {
    it('changes the header without the chat being opened again', async () => {
        const before = chatRow({ jid: BOB, name: 'Bob', name_source: 'roster', source: 'roster', subscription: 'both' });
        const { store, transport } = await seededStore({ [ACC]: [before] });
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await shell.updateComplete;
        void store.openChat(BOB, ACC);
        await flush();
        await shell.updateComplete;
        const view = shell.shadowRoot!.querySelector('aim-chat-view') as AimChatView;
        await view.updateComplete;
        const name = () => view.shadowRoot!.querySelector('header .who .name')!.textContent;
        expect(name()).toBe('Bob');
        // What libtacky says after `roster item`: the roster's push, then the row again.
        transport.event('roster', 'Changed', { acc: ACC, action: 'update', jid: BOB });
        transport.event('chatlist', 'Item', { acc: ACC, jid: BOB, item: { ...before, name: 'Uncle Bob' } as never });
        await flush();
        await shell.updateComplete;
        await view.updateComplete;
        expect(name()).toBe('Uncle Bob');
        // The roster in front is read again too, once its changes settle, for whatever names him by it.
        await vi.waitFor(() => expect(transport.calls('roster', 'get')).toHaveLength(1));
        transport.answer('roster', 'get', [{ jid: BOB, name: 'Uncle Bob', subscription: 'both', ask: '', approved: 0, groups: [] }]);
        await flush();
        expect(store.state.roster.map((r) => r.name)).toEqual(['Uncle Bob']);
    });
});
