// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { knownSpelling, normJid, sameJid, shownJid, unescapeNode } from '../src/protocol/jid.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { parseXmppUri } from '../src/protocol/xmpp-uri.js';
import { classify } from '../src/state/deep-link.js';
import { addressTarget } from '../src/state/signin-methods.js';
import { accountsState } from '../src/state/accounts.js';
import { Store } from '../src/state/store.js';
import { bareJid } from '../src/views/jid.js';
import { jidOf } from '../src/views/signin-card.js';
import { shortJid } from '../src/views/format.js';
import { FRONT_KEY } from '../src/state/local-keys.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * RFC 7622: the localpart and the domain are case-insensitive, the resource
 * is not. An account signed in as `Ivan@another.im` is the account the
 * server binds as `ivan@another.im`, and `Bob@x` the chat with `bob@x`.
 * libtacky 1.2.0-rc3 kept the stored spelling and emitted the bound one
 * after bind; from its JID fix it normalises on entry. The app must not
 * depend on either.
 */

const IVAN = 'Ivan@another.im';

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return {
        name: over.jid.split('@')[0],
        groupchat: false,
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        ...over,
    };
}

afterEach(() => localStorage.clear());

/** A store begun on `lists`' accounts as `account list` spells them, the first in front. */
async function seeded(lists: Record<string, ChatEntry[]>) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', Object.keys(lists));
    await flush();
    answerLists(transport, lists);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, backend, store };
}

function answerLists(transport: FakeTransport, lists: Record<string, ChatEntry[]>) {
    for (const [args, token] of transport.calls('chatlist', 'get')) {
        transport.deliver(['result', token!, (lists[String(args.acc)] ?? []) as never]);
    }
}

describe('normJid', () => {
    it('lower-cases the localpart and the domain and keeps the resource as given', () => {
        expect(normJid('Ivan@Another.IM')).toBe('ivan@another.im');
        expect(normJid('Bob@X.org/Phone')).toBe('bob@x.org/Phone');
        expect(normJid('Room@Conference.X/Some Nick/With@Slash')).toBe('room@conference.x/Some Nick/With@Slash');
        expect(normJid('Room@Conference.X?join')).toBe('room@conference.x?join');
        expect(normJid('Telegram.Example.org')).toBe('telegram.example.org');
        expect(normJid('')).toBe('');
    });

    it('compares and finds addresses whatever their case, the resource still telling apart', () => {
        expect(sameJid('Bob@x', 'bob@X')).toBe(true);
        expect(sameJid('bob@x/Phone', 'BOB@x/Phone')).toBe(true);
        expect(sameJid('bob@x/Phone', 'bob@x/phone')).toBe(false);
        expect(knownSpelling([IVAN, 'ann@x'], 'IVAN@ANOTHER.IM')).toBe(IVAN);
        expect(knownSpelling(['ann@x'], 'Ivan@Another.IM')).toBe('ivan@another.im');
    });
});

describe('the doors an address comes in by', () => {
    it('sign-in: the address field names the normalised account', () => {
        expect(addressTarget('Ivan@Another.IM', 'another.im')).toEqual({ kind: 'account', jid: 'ivan@another.im', domain: 'another.im' });
        expect(addressTarget('Ivan', 'Another.IM')).toEqual({ kind: 'account', jid: 'ivan@another.im', domain: 'another.im' });
        expect(jidOf('Ivan', 'Another.IM')).toBe('ivan@another.im');
        expect(jidOf('Ivan@Another.IM', 'x')).toBe('ivan@another.im');
    });

    it('a link: xmpp: URIs and deep links name the normalised chat, a resource and a password kept', () => {
        expect(parseXmppUri('xmpp:Bob@Example.ORG/Phone')?.jid).toBe('bob@example.org/Phone');
        expect(classify('xmpp:Bob@Example.ORG?message;body=Hi')).toEqual({ kind: 'chat', uri: 'xmpp:Bob@Example.ORG?message;body=Hi', jid: 'bob@example.org', body: 'Hi' });
        expect(classify('xmpp:Room@Conf.X?join;password=PwD')).toMatchObject({ kind: 'join', jid: 'room@conf.x', password: 'PwD' });
        expect(classify('xmpp:Room@Conf.X?invite;jid=Bob@X/Phone')).toMatchObject({ kind: 'unknown' });
        expect(classify('xmpp:Room@Conf.X?invite;jid=Bob@X')).toMatchObject({ kind: 'room-invite', jid: 'room@conf.x', to: 'bob@x' });
        expect(classify('xmpp:Bob@X?roster;name=Bob')).toMatchObject({ kind: 'contact', jid: 'bob@x' });
    });

    it('Add contact and the typed-address sheets: the bare address, normalised', () => {
        expect(bareJid('  Bob@X.org/Phone ')).toBe('bob@x.org');
        expect(bareJid('Room@Conf.X?join')).toBe('room@conf.x');
    });
});

describe('an account signed in with capitals', () => {
    it('hears its events spelt lower case (libtacky 1.2.0-rc3 after bind) as the listed account', async () => {
        const { transport, store } = await seeded({ [IVAN]: [chat({ jid: 'bob@x', last_activity: 1 })] });
        const accounts = accountsState(store);
        transport.event('conn', 'State', { acc: 'ivan@another.im', state: 'connected' });
        expect(accounts.connState(IVAN)).toBe('connected');
        expect(store.state.connState[IVAN]).toBe('connected');
        transport.event('chatlist', 'Item', { acc: 'ivan@another.im', item: chat({ jid: 'mira@x', last_activity: 9 }) as never });
        await Promise.resolve();
        expect(store.state.chats.map((c) => `${c.acc} ${c.jid}`)).toEqual([`${IVAN} mira@x`, `${IVAN} bob@x`]);
    });

    it('calls libtacky in the listed spelling whatever case a caller had, and passes an address no list named as it is', async () => {
        const { transport, backend } = await seeded({ [IVAN]: [] });
        backend.notify('conn', 'pull', { acc: 'IVAN@ANOTHER.IM' });
        void backend.request('message', 'history', { acc: 'ivan@another.im', chat: 'bob@x' });
        backend.notify('conn', 'pull', { acc: 'other@x' });
        expect(transport.sent.map((f) => (f[2] as { acc: string }).acc)).toEqual([IVAN, IVAN, 'other@x']);
    });

    it('follows the list once libtacky has normalised the stored address, and a removed account is forgotten', async () => {
        const { transport, backend } = await seeded({ 'ivan@another.im': [] });
        backend.notify('conn', 'pull', { acc: IVAN });
        transport.event('account', 'Removed', { acc: 'ivan@another.im' });
        transport.event('account', 'Added', { acc: 'Ivan@another.im' });
        backend.notify('conn', 'pull', { acc: 'ivan@another.im' });
        expect(transport.calls('conn', 'pull').map(([a]) => a.acc)).toEqual(['ivan@another.im', IVAN]);
    });

    it('keeps the account in front across the change of spelling', async () => {
        localStorage.setItem(FRONT_KEY, IVAN);
        const { store } = await seeded({ 'ann@x': [], 'ivan@another.im': [] });
        expect(store.state.activeAccount).toBe('ivan@another.im');
    });

    it('signs in again as the listed account, and a new one normalised', async () => {
        const { transport, store } = await seeded({ [IVAN]: [] });
        store.signIn('ivan@ANOTHER.im', 'pw');
        await flush();
        store.signIn(' New@Another.IM ', 'pw');
        expect(transport.calls('account', 'add').map(([a]) => a.acc)).toEqual([IVAN, 'new@another.im']);
        expect(transport.calls('account', 'enable').map(([a]) => a.acc)).toEqual([IVAN, 'new@another.im']);
    });
});

describe('a chat opened by an address with capitals', () => {
    it('opens the row already there, not a second, empty chat', async () => {
        const { transport, store } = await seeded({ 'ann@x': [chat({ jid: 'bob@x', last_activity: 1 })] });
        void store.openChat('Bob@X');
        expect(store.state.openChat).toBe('bob@x');
        expect(transport.calls('message', 'history').map(([a]) => a.chat)).toEqual(['bob@x']);
    });

    it('opens a chat no row has yet normalised, a room PM keeping its nick', async () => {
        const { store } = await seeded({ 'ann@x': [] });
        void store.openChat('New@X');
        expect(store.state.openChat).toBe('new@x');
        void store.openChat('Room@Conf.X/Some Nick');
        expect(store.state.openChat).toBe('room@conf.x/Some Nick');
    });
});

describe('a JID as shown (XEP-0106)', () => {
    it('unescapes the localpart only, and only the ten escapes', () => {
        expect(unescapeNode('bob\\40example.org')).toBe('bob@example.org');
        expect(unescapeNode('d\\27artagnan\\20the\\5cgreat')).toBe("d'artagnan the\\great");
        expect(unescapeNode('a\\41b\\zz')).toBe('a\\41b\\zz');
        expect(shownJid('bob\\40example.org@delta.example')).toBe('bob@example.org@delta.example');
        expect(shownJid('bob\\40example.org@delta.example/phone\\40x')).toBe('bob@example.org@delta.example/phone\\40x');
        expect(shownJid('room\\20one@muc.example?join')).toBe('room one@muc.example?join');
        expect(shownJid('ann@another.im')).toBe('ann@another.im');
        expect(shownJid('another.im')).toBe('another.im');
    });

    it('gives the short form unescaped too', () => {
        expect(shortJid('bob\\40example.org@delta.example')).toBe('bob@example.org');
        expect(shortJid('ann@another.im/phone')).toBe('ann');
        expect(shortJid('another.im')).toBe('another.im');
    });
});
