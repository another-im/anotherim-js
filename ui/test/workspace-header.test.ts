// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { mux } from '../src/state/mux.js';
import { tags } from '../src/state/tags.js';
import { roomKey, workspaces } from '../src/state/workspaces.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-list.js';
import '../src/views/workspace-editor-sheet.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { shortSymbols, WS_SYMBOL_RECENTS } from '../src/views/workspace-editor-sheet.js';
import { waitUntil } from './timing.js';

/*
 * The list's header names the workspace in front (the user, 2026-11-27:
 * "on Android it's not obvious which tag we're in"): a MUX room's picture,
 * name and description; one account's picture, name and status; a mix's
 * symbol, name and description, else how many accounts are online.
 */

const ACC = 'ann@another.im';
const BOB = 'bob@work.example';

async function world() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => tags(store).loaded && tags(store).kindsLoaded);
    return { backend, store };
}

async function list(store: Store) {
    const el = document.createElement('aim-chat-list') as AimChatList;
    Object.assign(el, { store, acc: ACC, chats: store.state.chats });
    document.body.appendChild(el);
    await el.updateComplete;
    const off = store.subscribe(() => (el.chats = store.state.chats));
    const offWs = workspaces(store).subscribe(() => el.requestUpdate());
    const offMux = mux(store).subscribe(() => el.requestUpdate());
    cleanups.push(off, offWs, offMux);
    return el;
}

const cleanups: Array<() => void> = [];
afterEach(() => {
    for (const c of cleanups.splice(0)) c();
    document.body.innerHTML = '';
});

const head = (el: AimChatList) => ({
    name: el.shadowRoot!.querySelector('.title .me strong')?.textContent?.trim() ?? '',
    line: el.shadowRoot!.querySelector('.title .presence')?.textContent?.trim() ?? '',
    room: !!el.shadowRoot!.querySelector('.title .me aim-avatar[room]'),
    avatar: !!el.shadowRoot!.querySelector('.title .me aim-avatar'),
    glyph: el.shadowRoot!.querySelector('.title .me .pic.glyph')?.textContent?.trim() ?? '',
    burger: !!el.shadowRoot!.querySelector('.title .menu'),
});

describe('the list header names the workspace in front', () => {
    it("a MUX room's: its picture, name and description, with one account too", async () => {
        const { store } = await world();
        await workspaces(store).setAuto({ rooms: true });
        await mux(store).join(ACC, MUX_ROOM);
        await waitUntil(() => workspaces(store).list.some((w) => w.auto === roomKey(ACC, MUX_ROOM)));
        workspaces(store).select(workspaces(store).list.find((w) => w.auto === roomKey(ACC, MUX_ROOM))!.id);
        const el = await list(store);
        await waitUntil(() => {
            el.requestUpdate();
            const h = head(el);
            return h.name === 'Another IM' && h.line === 'The app, the library and the server' && h.room;
        });
    });

    it("one account's (two accounts on): its picture and dot, its name and status; a press opens its menu", async () => {
        const { store } = await world();
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await store.api.accountEnable(BOB);
        await waitUntil(() => store.state.accounts.includes(BOB));
        const w = await tags(store).save({ name: 'Bob only', filter: { accounts: [BOB], symbol: '★' } });
        workspaces(store).select(w.id);
        const el = await list(store);
        await waitUntil(() => {
            el.requestUpdate();
            const h = head(el);
            return h.name === 'bob' && h.avatar && !h.room && !h.glyph && h.burger && !!el.shadowRoot!.querySelector('.title .me .pic .state');
        });
        el.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!.click();
        expect(store.ui.state.menu!.items.map((i) => i.label).slice(0, 2)).toEqual(['Set status…', 'My profile']);
        store.ui.closeMenu();
    });

    it('a mix: its symbol, name and description, else how many accounts are online; one account and Chats keep the account header', async () => {
        const { store } = await world();
        const el = await list(store);
        // One account, Chats in front: the account itself.
        await waitUntil(() => {
            el.requestUpdate();
            return head(el).name === 'ann' && head(el).avatar && !head(el).glyph;
        });
        // A mix with one account: the workspace, over the account's status or its description.
        const work = await tags(store).save({ name: 'Work', filter: { types: ['groups'], symbol: '⚙', color: 'orange', description: 'The team and the customers' } });
        workspaces(store).select(work.id);
        await waitUntil(() => {
            el.requestUpdate();
            const h = head(el);
            return h.name === 'Work' && h.glyph.startsWith('⚙') && h.line === 'The team and the customers';
        });
        // Two accounts, Chats in front: its star, its name, how many are online.
        await store.api.accountAdd({ acc: BOB, password: 'pw' });
        await store.api.accountEnable(BOB);
        workspaces(store).select(workspaces(store).list.find((w) => w.isDefault)!.id);
        await waitUntil(() => {
            el.requestUpdate();
            const h = head(el);
            return h.name === 'Chats' && h.glyph.startsWith('★') && h.line === '2 accounts online' && h.burger;
        });
    });
});

describe('the workspace editor', () => {
    it('keeps a one-line description with the record, and leads with a short set of symbols, the whole set under More', async () => {
        const { store } = await world();
        store.settings.set(WS_SYMBOL_RECENTS, JSON.stringify(['♞', 'bogus']));
        expect(shortSymbols(store, '⚓')).toEqual(['⚓', '♞', '★', '◆', '●', '♥', '⚙', '✉', '☕', '♫', '✈', '⌂']);
        const el = document.createElement('aim-workspace-editor-sheet') as HTMLElement & { store: Store; updateComplete: Promise<unknown> };
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelectorAll('.symbols button.symbol')).toHaveLength(12);
        root.querySelector<HTMLButtonElement>('.symbols button.more')!.click();
        await el.updateComplete;
        expect(root.querySelectorAll('.symbols button.symbol')).toHaveLength(48);
        expect(root.querySelector('.symbols button.more')).toBeNull();
        const type = (sel: string, v: string) => {
            const i = root.querySelector<HTMLInputElement>(sel)!;
            i.value = v;
            i.dispatchEvent(new Event('input'));
        };
        type('#ws-name', 'Garden');
        type('#ws-description', '  Seeds  and\tsoil ');
        root.querySelector<HTMLButtonElement>('.symbols button.symbol[aria-label="☘"]')!.click();
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('#ws-editor')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => workspaces(store).list.some((w) => w.name === 'Garden'));
        expect(workspaces(store).list.find((w) => w.name === 'Garden')).toMatchObject({ description: 'Seeds and soil', symbol: '☘' });
        expect(JSON.parse(store.settings.get(WS_SYMBOL_RECENTS, '[]'))[0]).toBe('☘');
    });
});
