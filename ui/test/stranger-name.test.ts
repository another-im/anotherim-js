// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { gateways } from '../src/state/gateways.js';
import { addressText, matrixUserId, plainName, strangerAddress, unvouchedName, withAddress } from '../src/state/stranger-name.js';
import { Notifications, type Alert, type Notifier } from '../src/state/notifications.js';
import { keepNoticeContext, noticeContext } from '../src/state/notice-context.js';
import { gateText } from '../src/state/presence-gate.js';
import { splitAddress } from '../src/views/address-tag.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/contact-info.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import '../src/views/message-hits.js';
import type { AimMessageHits } from '../src/views/message-hits.js';
import { chatRow, seededStore } from './seeded-store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * A stranger's self-chosen name never stands alone (state/stranger-name.ts;
 * the user, 2026-10-26: "yes, show the address beside a stranger's name"):
 * a carried nick, or a published one of someone outside the roster, comes
 * with the address; the roster's own names, and a contact's published
 * nick, stand alone as before.
 */

const ACC = 'ann@another.im';
const MOM = 'mom@another.im';
const EVIL = 'mallory@evil.example';
const TG = '100200399@telegram.another.im';
const MX = 'mallory%matrix.org@matrix.another.im';

const GATEWAYS = [
    { jid: 'telegram.another.im', name: 'Telegram', category: 'gateway', type: 'telegram', features: [], identities: [{ category: 'gateway', type: 'telegram', name: 'Telegram' }] },
    { jid: 'matrix.another.im', name: '', category: 'gateway', type: 'matrix', features: [], identities: [{ category: 'gateway', type: 'matrix', name: '' }] },
];

const mom = chatRow({ jid: MOM, name: 'Mom', name_source: 'roster', source: 'roster', subscription: 'both' });
const impostor = chatRow({ jid: EVIL, name: 'Mom', name_source: 'carried', source: 'free' });
const published = chatRow({ jid: EVIL, name: 'Mom', name_source: 'pep', source: 'free' });
const contactNick = chatRow({ jid: 'kati@another.im', name: 'Kati', name_source: 'pep', source: 'roster', subscription: 'both' });

afterEach(() => {
    document.body.innerHTML = '';
});

describe('whose names need the address', () => {
    it('a carried nick, and a published one of someone not in the roster; never the roster name, a contact nick, a room or a PM', () => {
        expect(unvouchedName(impostor)).toBe(true);
        expect(unvouchedName(published)).toBe(true);
        expect(unvouchedName(mom)).toBe(false);
        expect(unvouchedName(contactNick)).toBe(false);
        // A carried nick on a roster item the user left unnamed: still nobody vouched for the name.
        expect(unvouchedName({ ...impostor, source: 'roster' })).toBe(true);
        expect(unvouchedName({ ...impostor, groupchat: true })).toBe(false);
        expect(unvouchedName({ ...impostor, pm: true })).toBe(false);
        expect(unvouchedName({ ...impostor, name: '' })).toBe(false);
        // An older backend says nothing: as before, the name alone.
        expect(unvouchedName({ ...impostor, name_source: undefined })).toBe(false);
    });

    it('says the bare address, "via Telegram" for a Telegram user, the Matrix ID for a Matrix one', () => {
        expect(addressText('Mallory@Evil.example/phone', null)).toBe(EVIL);
        expect(addressText(TG, { jid: 'telegram.another.im', kind: 'telegram', name: 'Telegram' })).toBe('via Telegram');
        expect(addressText(MX, { jid: 'matrix.another.im', kind: 'matrix', name: '' })).toBe('@mallory:matrix.org');
        expect(addressText('x@irc.another.im', { jid: 'irc.another.im', kind: 'irc', name: 'IRC' })).toBe('x@irc.another.im');
        expect(matrixUserId('plain@matrix.another.im')).toBe('');
    });

    it('puts it in brackets after the name for plain text, and leaves a vouched name alone', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        expect(withAddress('Mom', EVIL)).toBe(`Mom (${EVIL})`);
        expect(withAddress('Mom', '')).toBe('Mom');
        expect(plainName(store, ACC, impostor)).toBe(`Mom (${EVIL})`);
        expect(plainName(store, ACC, mom)).toBe('Mom');
        // A name that is the address already says it once.
        expect(strangerAddress(store, ACC, { ...impostor, name: EVIL })).toBe('');
    });

    it('names a Telegram stranger "via Telegram" once the gateway is known', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        gateways(store).apply(ACC, GATEWAYS);
        const tg = chatRow({ jid: TG, name: 'Mari Kask', name_source: 'carried', source: 'free' });
        expect(strangerAddress(store, ACC, tg)).toBe('via Telegram');
        expect(plainName(store, ACC, tg)).toBe('Mari Kask (via Telegram)');
    });

    it('cuts an address in the middle, keeping the domain whole when it is short', () => {
        expect(splitAddress('a@b.example')).toEqual(['a@b.example', '']);
        expect(splitAddress('mallory.the.long.one@evil.example')).toEqual(['mallory.the.long.one', '@evil.example']);
        const [head, tail] = splitAddress('someone@a-very-long-subdomain.of.an.evil.example');
        expect(tail).toBe('il.example');
        expect(head + tail).toBe('someone@a-very-long-subdomain.of.an.evil.example');
    });
});

describe('the chat list row', () => {
    async function list(rows: ChatEntry[]) {
        const el = document.createElement('aim-chat-list') as AimChatList;
        el.chats = rows;
        document.body.appendChild(el);
        await el.updateComplete;
        const row = (jid: string) => el.shadowRoot!.querySelector(`li[data-jid="${jid}"]`)!;
        return { el, row };
    }

    it("draws the stranger's address after the name, on the name's line; the roster's Mom has none", async () => {
        const { row } = await list([mom, impostor, contactNick]);
        const addr = row(EVIL).querySelector('.title .addr')!;
        expect(addr).not.toBeNull();
        expect(addr.getAttribute('data-address')).toBe(EVIL);
        expect(addr.getAttribute('dir')).toBe('ltr');
        expect(addr.textContent!.replace(/\s+/g, '')).toBe(EVIL);
        expect(row(EVIL).querySelector('.title .name')!.textContent).toBe('Mom');
        expect(row(EVIL).querySelector('.title .name')!.classList.contains('name--stranger')).toBe(true);
        // Still the row's two lines: the address is in the title, not a third.
        expect(row(EVIL).querySelectorAll('.who > .line').length).toBe(2);
        expect(row(MOM).querySelector('.addr')).toBeNull();
        expect(row('kati@another.im').querySelector('.addr')).toBeNull();
    });

    it('cuts a long address in the middle: a head that ellipsises, a tail that stays', async () => {
        const long = chatRow({ jid: 'mallory.the.long.one@evil.example', name: 'Mom', name_source: 'carried', source: 'free' });
        const { row } = await list([long]);
        const r = row(long.jid);
        expect(r.querySelector('.addr-head')!.textContent).toBe('mallory.the.long.one');
        expect(r.querySelector('.addr-tail')!.textContent).toBe('@evil.example');
    });
});

describe('the chat header', () => {
    async function header(chat: ChatEntry) {
        const { store, transport } = await seededStore({ [ACC]: [chat] });
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = ACC;
        view.chat = chat;
        document.body.appendChild(view);
        await view.updateComplete;
        return { store, transport, view, q: (sel: string) => view.shadowRoot!.querySelector<HTMLElement>(sel) };
    }

    it("leads the line under a stranger's name with the address, then the presence", async () => {
        const { q } = await header(impostor);
        expect(q('header .who .name')!.textContent).toBe('Mom');
        const line = q('header .who .stranger-line')!;
        expect(line).not.toBeNull();
        expect(line.querySelector('.addr')!.getAttribute('data-address')).toBe(EVIL);
        expect(line.querySelector('.rest .presence')).not.toBeNull();
        // The address comes first.
        expect(line.firstElementChild!.classList.contains('addr')).toBe(true);
    });

    it("keeps a contact's header as it was", async () => {
        const { q } = await header(mom);
        expect(q('header .who .stranger-line')).toBeNull();
        expect(q('header .who .addr')).toBeNull();
        expect(q('header .who .presence')).not.toBeNull();
    });
});

describe('the contact page', () => {
    async function page(row: ChatEntry) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const begun = store.begin();
        transport.answer('storage', 'status', 'plaintext');
        await flush();
        for (const [, tk] of transport.calls('setting', 'get')) transport.deliver(['result', tk!, '']);
        await flush();
        transport.answer('audio', 'engine', 'native');
        await flush();
        transport.answer('account', 'list', [ACC]);
        await flush();
        transport.answer('chatlist', 'get', [row] as never);
        transport.answer('roster', 'get', []);
        await flush();
        transport.answer('calls', 'list', []);
        await begun;
        const el = document.createElement('aim-contact-info') as AimContactInfo;
        el.store = store;
        el.acc = ACC;
        el.jid = row.jid;
        document.body.appendChild(el);
        await el.updateComplete;
        return (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    }

    it('puts the whole address under the name a stranger chose, saying why on hover', async () => {
        const q = await page(impostor);
        expect(q('.head .name')!.textContent!.trim()).toBe('Mom');
        const a = q('.head .stranger-address')!;
        expect(a.textContent!.trim()).toBe(EVIL);
        expect(a.getAttribute('title')).toBe('The name is their own choice; the address is who they are');
    });

    it("has no such line under a contact's name", async () => {
        const q = await page(mom);
        expect(q('.head .stranger-address')).toBeNull();
    });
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

describe('notifications', () => {
    it('title a stranger\'s message "Mom (mallory@evil.example)", the roster\'s Mom "Mom"', async () => {
        const { transport, store } = await seededStore({ [ACC]: [mom, impostor] });
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: EVIL, nick: 'Mom', body: 'send money', unread: 1 });
        transport.event('notify', 'Notify', { acc: ACC, jid: MOM, nick: 'Mom', body: 'dinner?', unread: 1 });
        expect(n.shown.map((a) => a.title)).toEqual([`Mom (${EVIL})`, 'Mom']);
    });

    it('name the address beside the nick a message carried when the list has no row yet', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const n = new Recorder();
        new Notifications(store, n, () => false);
        transport.event('notify', 'Notify', { acc: ACC, jid: EVIL, nick: 'Mom', body: 'hi', unread: 1 });
        expect(n.shown.map((a) => a.title)).toEqual([`Mom (${EVIL})`]);
    });

    it('keep the address with the name for the locked time and the push worker', async () => {
        const { store } = await seededStore({ [ACC]: [mom, impostor] });
        const kept = new Map<string, string>();
        const storage = { setItem: (k: string, v: string) => kept.set(k, v), getItem: (k: string) => kept.get(k) ?? null };
        keepNoticeContext(store, storage);
        const names = Object.values(noticeContext(storage)).map((c) => c.name);
        expect(names).toContain(`Mom (${EVIL})`);
        expect(names).toContain('Mom');
    });

    it('word the contacts-first gate with the address', () => {
        expect(gateText('ask', withAddress('Mom', EVIL))).toBe(`Mom (${EVIL}) is not a contact yet. Ask first; messages to strangers are not delivered here.`);
    });
});

describe('message search hits', () => {
    it("draw the stranger's address after the chat's name", async () => {
        const { transport, store } = await seededStore({ [ACC]: [mom, impostor] });
        const el = document.createElement('aim-message-hits') as AimMessageHits;
        el.store = store;
        el.acc = ACC;
        el.query = 'money';
        document.body.appendChild(el);
        await el.updateComplete;
        // The search goes out after the query's debounce: answered once asked.
        await vi.waitFor(() => expect(transport.calls('message', 'search').length).toBeGreaterThan(0), WAIT);
        const hit = (ts: number, jid: string) => ({ timestamp: ts, jid, chat_jid: jid, from_jid: jid, is_outgoing: false, body: 'money', content: { type: 'text', body: 'money', matches: [] } });
        transport.answer('message', 'search', { messages: [hit(2, EVIL), hit(1, MOM)], complete: true, last: 0 } as never);
        await flush();
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll('.hit')];
        expect(rows.length).toBe(2);
        expect(rows[0]!.querySelector('.addr')!.getAttribute('data-address')).toBe(EVIL);
        expect(rows[1]!.querySelector('.addr')).toBeNull();
    });
});
