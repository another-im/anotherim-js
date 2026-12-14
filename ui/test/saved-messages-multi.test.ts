// @vitest-environment happy-dom
/**
 * "Saved messages" is one account's self chat. A list that would draw two
 * of them -- several accounts' chats side by side -- draws each as its
 * account's own contact instead, our name and picture, no bookmark (the
 * owner, 2026-12-12). Decided over the rows one list draws: down to one
 * account's, "Saved messages" again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { tags } from '../src/state/tags.js';
import { Store } from '../src/state/store.js';
import { plainSelves, selfMark, selfTitle } from '../src/state/self-chat.js';
import type { AimAvatar } from '../src/views/avatar.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-list.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

const ANN = 'ann@another.im';
const WORK = 'boss@work.example';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], pinned: 0, ...over };
}

const LISTS: Record<string, ChatEntry[]> = {
    [ANN]: [chat({ jid: ANN, self: 1, last_activity: 30 }), chat({ jid: 'mira@x', name: 'Mira', last_activity: 20 })],
    [WORK]: [chat({ jid: WORK, self: 1, last_activity: 10 })],
};

function answerLists(transport: FakeTransport) {
    for (const [args, token] of transport.calls('chatlist', 'get')) transport.deliver(['result', token!, (LISTS[String(args.acc)] ?? []) as never]);
}

async function seeded(accounts: string[]) {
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
    answerLists(transport);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    transport.answerSync();
    await begun;
    return { transport, store };
}

async function list(accounts: string[]) {
    const { transport, store } = await seeded(accounts);
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.store = store;
    el.acc = store.state.activeAccount;
    el.chats = store.state.chats;
    document.body.appendChild(el);
    await el.updateComplete;
    for (const [args, token] of transport.calls('account', 'list')) if (args.enabled) transport.deliver(['result', token!, accounts]);
    await flush();
    answerLists(transport);
    await flush();
    await el.updateComplete;
    const names = () => [...el.shadowRoot!.querySelectorAll('li .name')].map((n) => n.textContent?.trim());
    const marks = () => [...el.shadowRoot!.querySelectorAll('li aim-avatar')].map((a) => (a as AimAvatar).mark);
    return { store, el, names, marks };
}

/** Words in the list's search box, as typed. */
function type(el: AimChatList, text: string) {
    const box = el.shadowRoot!.querySelector<HTMLInputElement>('#chat-filter')!;
    box.value = text;
    box.dispatchEvent(new Event('input'));
}

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

describe('plainSelves', () => {
    it('is true only for the self chats of two accounts or more', () => {
        expect(plainSelves([], ANN)).toBe(false);
        expect(plainSelves([chat({ acc: ANN, jid: ANN }), chat({ acc: ANN, jid: 'mira@x' })], ANN)).toBe(false);
        expect(plainSelves([chat({ acc: ANN, jid: ANN }), chat({ acc: WORK, jid: 'mira@x' })], ANN)).toBe(false);
        expect(plainSelves([chat({ acc: ANN, jid: ANN }), chat({ acc: WORK, jid: WORK })], ANN)).toBe(true);
        // A row with no account stamped is the list's account's.
        expect(plainSelves([chat({ jid: ANN }), chat({ acc: WORK, jid: WORK, self: 1 })], ANN)).toBe(true);
    });

    it('turns selfTitle and selfMark into the contact look', async () => {
        const { store } = await seeded([ANN]);
        expect(selfTitle(store, ANN)).toBe('Saved messages');
        expect(selfMark(store)).toBe('bookmark');
        expect(selfTitle(store, ANN, true)).toBe('ann');
        expect(selfMark(store, true)).toBe('');
    });
});

describe('the chat list', () => {
    it('keeps "Saved messages" with one account', async () => {
        const { names, marks } = await list([ANN]);
        expect(names()).toEqual(['Saved messages', 'Mira']);
        expect(marks()).toEqual(['bookmark', '']);
    });

    it('draws both self chats as their own contacts in the list of two accounts, and "Saved messages" again once one account is left', async () => {
        const { el, names, marks, store } = await list([ANN, WORK]);
        // Every account's chats together: All chats, with Use workspaces on.
        await tags(store).setEnabled(true);
        await el.updateComplete;
        expect(names()).toEqual(['ann', 'Mira', 'boss']);
        expect(marks()).toEqual(['', '', '']);
        expect(el.shadowRoot!.textContent).not.toContain('Saved messages');
        // A search (the account in front's rows): that list has one self chat.
        type(el, 'another.im');
        await el.updateComplete;
        expect(names()).toEqual(['Saved messages']);
        expect(marks()).toEqual(['bookmark']);
        // The rows of one account alone.
        type(el, '');
        el.chats = el.chats.filter((c) => c.acc === WORK);
        await el.updateComplete;
        expect(names()).toEqual(['Saved messages']);
        el.chats = el.store!.state.chats;
        await el.updateComplete;
        expect(names()).toEqual(['ann', 'Mira', 'boss']);
    });
});
