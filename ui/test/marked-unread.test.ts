// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { roomRows } from '../src/protocol/mux.js';
import { chatlistView } from '../src/state/chatlist-view.js';
import { Store } from '../src/state/store.js';
import { unreadTotal } from '../src/state/unread.js';
import { menuItems } from '../src/views/menus.js';
import { readBatch } from '../src/views/chat-batch.js';
import '../src/views/contacts.js';
import '../src/views/chat-list.js';
import '../src/views/group-bar.js';

/*
 * A chat marked unread, here or on another device (ChatEntry.marked_unread,
 * issue #345): its row has a dot where a count would be, its folder's tab
 * too, and reading it takes both away.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const WAIT = { timeout: 3000 };
let backend: Backend;

afterEach(async () => {
    document.body.replaceChildren();
    await backend?.stop();
    localStorage.clear();
});

async function world() {
    backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin(ACC);
    await vi.waitFor(() => expect(store.state.chats.find((c) => c.jid === PAVEL)?.last_message).toBeTruthy(), WAIT);
    const el = document.createElement('aim-chat-list');
    el.store = store;
    el.acc = ACC;
    document.body.append(el);
    const drawn = async () => {
        el.chats = store.state.chats;
        await el.updateComplete;
        return el.shadowRoot!.querySelector<HTMLElement>(`li[data-jid="${PAVEL}"]`)!;
    };
    const entry = () => store.state.chats.find((c) => c.jid === PAVEL)!;
    /** Another device's word: the row as libtacky tells it again. */
    const told = async (over: Partial<ChatEntry>) => {
        backend.notify('mock', 'emit', { module: 'chatlist', name: 'Item', args: { acc: ACC, item: { ...entry(), unread: 0, unread_mentions: 0, ...over } } } as never);
        await vi.waitFor(() => expect(entry()).toMatchObject(over), WAIT);
    };
    return { store, drawn, entry, told };
}

describe('a chat marked unread', () => {
    it('has a dot on its row whichever device marked it, and none once read here or there', async () => {
        const { store, drawn, entry, told } = await world();
        store.api.chatRead(ACC, entry());
        await vi.waitFor(() => expect(entry().unread).toBe(0), WAIT);
        expect((await drawn()).querySelector('.badge')).toBeNull();

        await told({ marked_unread: true });
        const row = await drawn();
        const dot = row.querySelector('.marks .badge--dot')!;
        expect(dot.textContent).toBe('');
        expect(dot.getAttribute('aria-label')).toBe('Marked unread');
        expect(row.hasAttribute('data-marked-unread')).toBe(true);
        expect(row.dataset.unread).toBe('0');
        const there = dot.outerHTML;

        // Read on the other device.
        await told({ marked_unread: false });
        expect((await drawn()).querySelector('.badge')).toBeNull();

        // Our own mark: the same dot.
        store.api.wire.tell.chatlist.mark_unread({ acc: ACC, jid: PAVEL, on: true });
        await vi.waitFor(() => expect(entry().marked_unread).toBe(true), WAIT);
        expect((await drawn()).querySelector('.badge')!.outerHTML).toBe(there);

        // Read here, from the row's menu: offered though no message is unread.
        const read = menuItems('chat-row', { acc: ACC, chat: entry() }, store).find((i) => i.label === 'Mark read');
        expect(read).toBeTruthy();
        expect(readBatch(store, [{ acc: ACC, chat: entry() }])).not.toBeNull();
        await read!.run!();
        await vi.waitFor(() => expect(entry().marked_unread).toBeFalsy(), WAIT);
        expect((await drawn()).querySelector('.badge')).toBeNull();
        expect(menuItems('chat-row', { acc: ACC, chat: entry() }, store).some((i) => i.label === 'Mark read')).toBe(false);
    });

    it('is grey when muted, and gives way to the count', async () => {
        const { drawn, told } = await world();
        await told({ marked_unread: true, muted: 1, muted_until: 'never' });
        expect((await drawn()).querySelector('.badge--dot')!.classList.contains('badge--muted')).toBe(true);
        await told({ marked_unread: true, unread: 2 });
        const row = await drawn();
        expect(row.querySelector('.badge--dot')).toBeNull();
        expect(row.querySelector('.badge')!.textContent!.trim()).toBe('2');
    });

    it("has a dot on its folder's tab, a count there once a message is unread, and adds nothing to the icon's total", async () => {
        const { store, told, entry } = await world();
        await told({ marked_unread: true });
        const bar = document.createElement('aim-group-bar');
        bar.store = store;
        document.body.append(bar);
        const pill = async (rows: ChatEntry[]) => {
            bar.rows = rows;
            await bar.updateComplete;
            return bar.shadowRoot!.querySelector('[data-tab="all"] .badge');
        };
        expect((await pill([entry()]))!.classList.contains('badge--dot')).toBe(true);
        expect((await pill([entry(), { ...entry(), jid: 'b@x', unread: 3, marked_unread: false }]))!.textContent!.trim()).toBe('3');
        expect(await pill([{ ...entry(), marked_unread: false }])).toBeNull();
        expect(chatlistView(store).unread('all', [entry()])).toEqual({ count: 1, muted: 0, messages: 0, more: false });

        const total = unreadTotal(store);
        await vi.waitFor(() => expect(total.total).toBeGreaterThan(0), WAIT);
        const was = total.total;
        await told({ marked_unread: false });
        expect(total.total).toBe(was);
    });

    it("is said on its MUX room's row, grey while the marked channel is muted", () => {
        const row = (over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry => ({ groupchat: true, autojoin: true, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], mux_room: 'p@m', ...over });
        const opts = { acc: () => ACC, listed: () => [], channels: () => null, muted: (c: ChatEntry) => !!c.muted };
        const head = (over: Partial<ChatEntry>) => roomRows([row({ jid: 'p@m' }), row({ jid: 'p.dev@m', ...over })], opts)[0] as ChatEntry & { mux_place?: { head?: { quiet?: boolean } } };
        expect(head({}).marked_unread).toBeFalsy();
        expect(head({ marked_unread: true })).toMatchObject({ marked_unread: true, unread: 0, mux_place: { head: { quiet: false } } });
        expect(head({ marked_unread: true, muted: 1, muted_until: 'never' }).mux_place?.head?.quiet).toBe(true);
    });
});
