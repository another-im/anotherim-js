// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { roomRows } from '../src/protocol/mux.js';
import { Store } from '../src/state/store.js';
import { unreadTotal } from '../src/state/unread.js';
import { unreadBadge } from '../src/views/badge.js';
import { voiceChatBadges } from '../src/views/mux-voice.js';
import '../src/views/chat-list.js';
import '../src/views/drawer.js';
import '../src/views/group-bar.js';
import { chatRow } from './seeded-store.js';

/*
 * A count of a part (ChatEntry.unread_more, libtacky 1.5.0): a new device
 * holds the newest of what the archive has, so the count reads "11+", and
 * so does every total with such a chat in it.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const WAIT = { timeout: 3000 };
let backend: Backend | undefined;

afterEach(async () => {
    document.body.replaceChildren();
    await backend?.stop();
    backend = undefined;
    localStorage.clear();
});

async function world() {
    backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin(ACC);
    await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === PAVEL)?.last_message).toBeTruthy(), WAIT);
    const told = async (over: Partial<ChatEntry>) => {
        const was = store.state.chats.find((c) => c.jid === PAVEL)!;
        backend!.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { ...was, ...over } } } as never);
        await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === PAVEL)).toMatchObject(over), WAIT);
    };
    return { store, told };
}

const drawn = (t: unknown) => {
    const at = document.createElement('div');
    render(t as never, at);
    return at.querySelector('.badge:not(.badge--at)')!;
};

describe('an unread count of a part', () => {
    it("is the row's number with a plus, plain again once the rest is here", async () => {
        const { store, told } = await world();
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        document.body.append(el);
        const badge = async () => {
            el.chats = store.state.chats;
            await el.updateComplete;
            return el.shadowRoot!.querySelector(`li[data-jid="${PAVEL}"] .badge`)?.textContent!.trim();
        };
        await told({ unread: 11, unread_more: true });
        expect(await badge()).toBe('11+');
        await told({ unread: 11, unread_more: false });
        expect(await badge()).toBe('11');
        await told({ unread: 0, unread_more: false });
        expect(await badge()).toBeUndefined();
    });

    it('keeps the plus shortened, muted and mentioned, and in the exact number', () => {
        const b = drawn(unreadBadge(1234, { more: true }));
        expect(b.textContent!.trim()).toBe('1.2K+');
        expect(b.getAttribute('title')).toBe('1234+');
        expect(drawn(unreadBadge(3, { more: true, muted: true, mentions: true })).textContent!.trim()).toBe('3+');
        expect(drawn(voiceChatBadges(chatRow({ jid: 'v@x', unread: 4, unread_more: true })))!.textContent!.trim()).toBe('4+');
    });

    it("is one in a folder's tab with such a chat, and not with a whole one", async () => {
        const { store } = await world();
        const bar = document.createElement('aim-group-bar');
        bar.store = store;
        document.body.append(bar);
        const tab = async (rows: ChatEntry[]) => {
            bar.rows = rows;
            await bar.updateComplete;
            return bar.shadowRoot!.querySelector('[data-tab="all"] .badge')!;
        };
        const whole = chatRow({ jid: 'b@x', unread: 3 });
        const part = await tab([whole, chatRow({ jid: 'a@x', unread: 8, unread_more: true })]);
        expect(part.textContent!.trim()).toBe('11+');
        expect(part.getAttribute('aria-label')).toBe('11+ unread messages');
        expect((await tab([whole])).textContent!.trim()).toBe('3');
    });

    it("is one in a MUX room's row when a channel of it is", () => {
        const ch = (jid: string, over: Partial<ChatEntry>) => chatRow({ jid, groupchat: true, autojoin: true, mux_room: 'p@m', ...over });
        const opts = { acc: () => ACC, listed: () => [], channels: () => null, muted: () => false };
        const head = (over: Partial<ChatEntry>) => roomRows([ch('p@m', { unread: 1 }), ch('p.dev@m', { unread: 2, ...over })], opts)[0] as ChatEntry;
        expect(head({ unread_more: true })).toMatchObject({ unread: 3, unread_more: true });
        expect(head({}).unread_more).toBeFalsy();
    });

    it('is one beside another account and in the ☰', async () => {
        const { store } = await world();
        const total = unreadTotal(store);
        const other = 'bob@another.im';
        store.state.accounts = [ACC, other];
        vi.spyOn(total, 'shown').mockImplementation((x) => (x === other ? 7 : 0));
        vi.spyOn(total, 'shownMore').mockImplementation((x) => x === other);
        const el = document.createElement('aim-chat-list');
        el.store = store;
        el.acc = ACC;
        el.chats = store.state.chats;
        document.body.append(el);
        await el.updateComplete;
        const mark = el.shadowRoot!.querySelector('.others')!;
        expect(mark.textContent).toBe('7+');
        expect(mark.getAttribute('title')).toBe('7+ unread in your other accounts');
        const drawer = document.createElement('aim-drawer');
        drawer.store = store;
        document.body.append(drawer);
        await drawer.updateComplete;
        drawer.shadowRoot!.querySelector<HTMLButtonElement>('.head .names')!.click();
        await drawer.updateComplete;
        expect(drawer.shadowRoot!.querySelector(`.acc[data-acc="${other}"] .badge`)?.textContent?.trim()).toBe('7+');
    });
});
