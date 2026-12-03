// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_SIDEBAR } from '../src/protocol/mock/mux.js';
import { isPrivateChannel } from '../src/protocol/mux.js';
import { mux } from '../src/state/mux.js';
import { dmMembers, roomDms } from '../src/state/mux-dms.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { dmPickerItems } from '../src/views/mux-dms.js';
import { waitUntil } from './timing.js';

/*
 * A MUX room's page as a sidebar (the owner, 2026-12-03, against
 * Mattermost's): the Find channel field, the channels' globe or lock, Add
 * channels and Invite members, and Direct messages -- the room's members'
 * one-to-one chats, the chat list's own rows -- with "+" picking a member
 * to write to. Against the mock's `lovesyou` (mock mux_sidebar).
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

async function page() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'mux_sidebar', {});
    await waitUntil(() => store.state.chats.some((c) => c.jid === 'bob@work.example') && store.state.chats.filter((c) => c.mux_room === MUX_SIDEBAR).length === 3);
    await mux(store).refreshChannels(ACC, MUX_SIDEBAR);
    await mux(store).refreshMembers(ACC, MUX_SIDEBAR);
    const el = document.createElement('aim-chat-list') as AimChatList;
    Object.assign(el, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(el);
    const off = store.subscribe(() => (el.chats = store.state.chats));
    mux(store).openPage(ACC, MUX_SIDEBAR);
    const root = el.shadowRoot!;
    await waitUntil(() => !!root.querySelector('ul.room-dms li.dm') && !!root.querySelector('li[data-jid="lovesyou.voice@mux.another.im"]'));
    return { store, el, root, off };
}

const jids = (root: ShadowRoot, sel: string) => [...root.querySelectorAll<HTMLElement>(sel)].map((li) => li.dataset.jid);

describe("a room's Direct messages", () => {
    it("are the listed one-to-one chats with the room's members whose address we know, newest first; never us, a guest or a stranger", async () => {
        const { store, off } = await page();
        expect(dmMembers(store, ACC, MUX_SIDEBAR).map((p) => p.jid)).toEqual(['pavel@another.im', 'mira@example.org', 'bob@work.example', 'lena@example.org']);
        const dms = roomDms(store, ACC, MUX_SIDEBAR);
        expect(new Set(dms.map((c) => c.jid))).toEqual(new Set(['pavel@another.im', 'mira@example.org', 'bob@work.example']));
        for (let i = 1; i < dms.length; i++) expect(dms[i - 1]!.last_activity).toBeGreaterThanOrEqual(dms[i]!.last_activity);
        // Nadia has a chat but is no member; the room with no members read has none.
        expect(dms.some((c) => c.jid === 'nadia@example.org')).toBe(false);
        expect(roomDms(store, ACC, 'nowhere@mux.another.im')).toEqual([]);
        off();
    });

    it('are drawn under Direct messages with Invite members after them; a press opens the chat itself', async () => {
        const { store, root, el, off } = await page();
        expect(root.querySelector('ul.room-dms .dm-head .cat-name')!.textContent).toBe('Direct messages');
        expect(jids(root, 'ul.room-dms li.dm')).toEqual(roomDms(store, ACC, MUX_SIDEBAR).map((c) => c.jid));
        expect(root.querySelector('ul.room-dms > li:last-child')!.getAttribute('data-action')).toBe('invite-members');
        expect(root.querySelector('ul.room-adds li[data-action="add-channels"] .name')!.textContent).toBe('Add channels');
        let opened: unknown = null;
        el.addEventListener('open-chat', (e) => (opened = (e as CustomEvent).detail));
        root.querySelector<HTMLButtonElement>('li.dm[data-jid="bob@work.example"] button.row')!.click();
        expect(opened).toEqual({ acc: ACC, jid: 'bob@work.example' });
        root.querySelector<HTMLButtonElement>('li[data-action="invite-members"] button.row')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'muc-invite', props: { acc: ACC, jid: MUX_SIDEBAR } });
        off();
    });

    it("'s + picks a member and opens or starts the one-to-one chat with them", async () => {
        const { store, root, off } = await page();
        root.querySelector<HTMLButtonElement>('ul.room-dms .dm-add')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Direct message');
        expect(menu.search).toBe('Find people');
        expect(menu.items.map((i) => i.label)).toEqual(['pavel', 'mira', 'bob', 'lena']);
        expect(dmPickerItems(store, ACC, MUX_SIDEBAR).map((i) => i.subtitle)).toEqual(['pavel@another.im', 'mira@example.org', 'bob@work.example', 'lena@example.org']);
        // Lena has no chat yet: picking her starts one, the chat list's own.
        menu.items.find((i) => i.label === 'lena')!.run();
        await waitUntil(() => store.state.openChat === 'lena@example.org');
        off();
    });
});

describe("a room page's Find channel field and channels", () => {
    it('is always there; its words keep the channels whose names hold them, joined or not, and the chats they find', async () => {
        const { root, el, off } = await page();
        const input = root.querySelector<HTMLInputElement>('#chat-filter')!;
        expect(input.placeholder).toBe('Find channel');
        expect(root.querySelector('.search-row')!.hasAttribute('hidden')).toBe(false);
        const type = async (v: string) => {
            input.value = v;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        };
        await type('mod');
        await waitUntil(() => jids(root, 'ul.chats:not(.room-dms) > li').join() === 'lovesyou.moderation@mux.another.im');
        expect(root.querySelector('ul.room-dms')).toBeNull();
        expect(root.querySelector('li.mux-cat')).toBeNull();
        // A voice channel never joined is found by its name too.
        await type('VOI');
        await waitUntil(() => jids(root, 'ul.chats:not(.room-dms) > li').join() === 'lovesyou.voice@mux.another.im');
        // A person's name: no channel, their chat under Direct messages, no "Nothing matches.".
        await type('pav');
        await waitUntil(() => jids(root, 'ul.room-dms li.dm').join() === 'pavel@another.im');
        expect(root.querySelector('.empty')).toBeNull();
        expect(root.querySelector('li[data-action="invite-members"], li[data-action="add-channels"]')).toBeNull();
        await type('');
        await waitUntil(() => !!root.querySelector('li[data-action="add-channels"]'));
        off();
    });

    it('marks a channel kept to some with a lock, one every member sees with a globe; Channels heads those outside a category, after the lobby', async () => {
        const { store, root, off } = await page();
        const glyph = (jid: string) => root.querySelector(`li[data-jid="${jid}"] .kind-glyph [data-privacy]`)?.getAttribute('data-privacy');
        expect(glyph('lovesyou.test@mux.another.im')).toBe('public');
        expect(glyph('lovesyou.moderation@mux.another.im')).toBe('private');
        expect(isPrivateChannel(mux(store).channel(ACC, MUX_SIDEBAR, 'lovesyou.moderation@mux.another.im'))).toBe(true);
        expect(isPrivateChannel({ privacy: 'inherit' })).toBe(false);
        // A voice channel keeps its speaker, no lock while every member sees it.
        expect(root.querySelector('li[data-jid="lovesyou.voice@mux.another.im"] .kind-glyph [data-private]')).toBeNull();
        const order = [...root.querySelectorAll<HTMLElement>('ul.chats:not(.room-dms):not(.room-adds) > li')].map((li) => (li.classList.contains('mux-cat') ? `[${li.querySelector('.cat-name')!.textContent}]` : li.dataset.jid));
        expect(order).toEqual([
            MUX_SIDEBAR,
            '[Channels]',
            'lovesyou.test@mux.another.im',
            'lovesyou.megolm@mux.another.im',
            '[Moderation]',
            'lovesyou.moderation@mux.another.im',
            '[Voice]',
            'lovesyou.voice@mux.another.im',
        ]);
        // The header's +: New channel for an owner; no floating pencil on the page.
        expect(root.querySelector('header .room-add')!.getAttribute('data-action')).toBe('new-channel');
        expect(root.querySelector('.fab')).toBeNull();
        root.querySelector<HTMLButtonElement>('header .room-add')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'mux-channel-new', props: { acc: ACC, jid: MUX_SIDEBAR } });
        off();
    });
});
