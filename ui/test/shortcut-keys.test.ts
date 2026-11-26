// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { chatSearch } from '../src/state/chat-search.js';
import { exportStamp, selection } from '../src/state/selection.js';
import { Store } from '../src/state/store.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import { deepActiveElement } from '../src/views/sheet.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/chat-list.js';
import '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimChatList } from '../src/views/chat-list.js';

/*
 * The window's keys by where the focus is (the user, 2026-11-01, 2026-11-04):
 * Ctrl+F searches the chat from inside the chat and otherwise the chat list,
 * and Ctrl+C copies the picked messages when nothing else takes the copy.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
    await stop?.();
    stop = undefined;
    vi.restoreAllMocks();
    document.body.replaceChildren();
    window.getSelection()?.removeAllRanges();
    localStorage.clear();
});

async function page(opts: { list?: boolean; chat?: boolean } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    if (opts.chat !== false) await store.openChat(PAVEL);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.append(view);
    await view.updateComplete;
    let list: AimChatList | null = null;
    if (opts.list !== false) {
        list = document.createElement('aim-chat-list') as AimChatList;
        list.store = store;
        list.acc = ACC;
        list.chats = store.state.chats;
        document.body.append(list);
        await list.updateComplete;
    }
    stop = () => backend.stop();
    const composer = () => view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!;
    const filter = () => list!.shadowRoot!.querySelector<HTMLInputElement>('input.search')!;
    const row = () => list!.shadowRoot!.querySelector<HTMLElement>('.search-row')!;
    return { store, view, list, composer, filter, row };
}

const press = (store: Store, key: string, over: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...over });
    return dispatchShortcut(e, store);
};

/** The focus off whatever has it, through the shadow roots (the chat puts the caret in its input bar as it opens). */
const blurAll = () => (deepActiveElement() as HTMLElement | null)?.blur();

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('Ctrl+F', () => {
    it('with the caret in the input bar opens the search in the chat', async () => {
        const { store, view, composer, list } = await page();
        await view.shadowRoot!.querySelector('aim-composer')!.updateComplete;
        composer().focus();
        expect(press(store, 'f')).toBe(true);
        await view.updateComplete;
        expect(chatSearch(store).state.open).toBe(true);
        expect(view.shadowRoot!.querySelector('aim-chat-search-bar')).not.toBeNull();
        expect(deepActiveElement()).not.toBe(list!.shadowRoot!.querySelector('input.search'));
    });

    it('with the focus elsewhere in the chat view (a button of its header) searches the chat too', async () => {
        const { store, view, list, row } = await page();
        blurAll();
        const button = view.shadowRoot!.querySelector<HTMLButtonElement>('button')!;
        button.focus();
        expect(deepActiveElement()).toBe(button);
        expect(press(store, 'f')).toBe(true);
        await settle();
        await list!.updateComplete;
        expect(chatSearch(store).state.open).toBe(true);
        expect(row().hidden).toBe(true);
    });

    it('with the focus anywhere else shows the chat list\'s search box and puts the caret in it', async () => {
        // The row away (the default since 2026-11-04), so the key must bring it out.
        const { store, list, filter, row } = await page();
        await list!.updateComplete;
        expect(row().hidden).toBe(true);
        blurAll();
        expect(press(store, 'f')).toBe(true);
        await settle();
        await list!.updateComplete;
        expect(chatSearch(store).state.open).toBe(false);
        expect(row().hidden).toBe(false);
        expect(deepActiveElement()).toBe(filter());
        // Brought out for this search only: nothing is remembered for it.
        expect(localStorage.getItem('anotherim.chatlist.searchBar')).toBeNull();
    });

    it('with a Cyrillic layout too (the letter read from the key\'s place)', async () => {
        const { store, filter } = await page();
        blurAll();
        expect(press(store, 'а', { code: 'KeyF' })).toBe(true);
        await settle();
        expect(deepActiveElement()).toBe(filter());
    });

    it('with no chat open goes to the chat list', async () => {
        const { store, filter } = await page({ chat: false });
        blurAll();
        expect(press(store, 'f')).toBe(true);
        await settle();
        expect(deepActiveElement()).toBe(filter());
    });

    // #76: messages picked by a drag leave the caret in the input bar, picked
    // by the menu's Select they leave it nowhere; the key did two things.
    it('with messages picked searches the chat wherever the focus is, the search under the selection\'s bar (#76)', async () => {
        const [m] = HISTORY[PAVEL]!;
        for (const focus of ['composer', 'none'] as const) {
            const { store, view, list, composer, row } = await page();
            await view.shadowRoot!.querySelector('aim-composer')!.updateComplete;
            selection(store).toggle(m!);
            await view.updateComplete;
            if (focus === 'composer') composer().focus();
            else blurAll();
            expect(press(store, 'f')).toBe(true);
            await settle();
            await view.updateComplete;
            await list!.updateComplete;
            expect(chatSearch(store).state.open).toBe(true);
            expect(row().hidden).toBe(true);
            // Both at once (2026-11-26): the picks keep the header, the search sits under it.
            expect(view.shadowRoot!.querySelector('.search-row aim-chat-search-bar')).not.toBeNull();
            expect(view.shadowRoot!.querySelector('header .count')?.textContent).toContain('1 selected');
            expect(selection(store).count).toBe(1);
            chatSearch(store).close();
            await view.updateComplete;
            expect(view.shadowRoot!.querySelector('aim-chat-search-bar')).toBeNull();
            expect(view.shadowRoot!.querySelector('header .count')?.textContent).toContain('1 selected');
            await stop?.();
            stop = undefined;
            document.body.replaceChildren();
        }
    });

    it('on a phone with a chat open, where the list is off-screen, searches the chat wherever the focus is', async () => {
        const phone = (q: string) => ({ matches: q === '(max-width: 720px)', media: q, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
        vi.spyOn(window, 'matchMedia').mockImplementation(phone);
        const { store, list } = await page();
        blurAll();
        expect(press(store, 'f')).toBe(true);
        await settle();
        expect(chatSearch(store).state.open).toBe(true);
        expect(deepActiveElement()).not.toBe(list!.shadowRoot!.querySelector('input.search'));
    });
});

describe('Ctrl+C on picked messages', () => {
    const [a, b] = HISTORY[PAVEL]!;
    const text =
        `${PAVEL}, [${exportStamp(a!.timestamp)}]\nDid the archive relink after the another-zippy trim?\n\n` +
        `${ACC}, [${exportStamp(b!.timestamp)}]\nIt did, once I deleted the old one. Five megabytes smaller.`;

    it('copies them as the selection header\'s Copy does', async () => {
        const { store } = await page();
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        selection(store).toggle(b!);
        selection(store).toggle(a!);
        blurAll();
        expect(press(store, 'c')).toBe(true);
        expect(copied).toEqual([text]);
        expect(selection(store).count).toBe(0);
    });

    it('with a Cyrillic layout and with Cmd on a Mac too', async () => {
        const { store } = await page();
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(async () => undefined);
        selection(store).toggle(a!);
        blurAll();
        expect(press(store, 'с', { code: 'KeyC' })).toBe(true);
        selection(store).toggle(a!);
        expect(press(store, 'c', { ctrlKey: false, metaKey: true })).toBe(true);
        expect(copy).toHaveBeenCalledTimes(2);
    });

    // #75: a drag beside the bubbles leaves the caret in the input bar
    // (empty-space.ts keeps it there), and the key went to the empty field.
    it('copies them with the caret in the input bar, as a drag leaves it (#75)', async () => {
        const { store, view, composer } = await page();
        await view.shadowRoot!.querySelector('aim-composer')!.updateComplete;
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        composer().focus();
        selection(store).toggle(a!);
        selection(store).toggle(b!);
        expect(press(store, 'c')).toBe(true);
        expect(copied).toEqual([text]);
        expect(selection(store).count).toBe(0);
    });

    it('copies them from a focused field with nothing selected in it', async () => {
        const { store, filter } = await page();
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(async () => undefined);
        selection(store).toggle(a!);
        filter().value = 'pav';
        filter().focus();
        filter().setSelectionRange(3, 3);
        expect(press(store, 'c')).toBe(true);
        expect(copy).toHaveBeenCalledTimes(1);
    });

    it('leaves the copy to words selected in a focused field', async () => {
        const { store, view, filter, composer } = await page();
        await view.shadowRoot!.querySelector('aim-composer')!.updateComplete;
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(async () => undefined);
        selection(store).toggle(a!);
        for (const field of [filter(), composer()]) {
            field.value = 'some words';
            field.focus();
            field.setSelectionRange(0, 4);
            expect(press(store, 'c')).toBe(false);
        }
        expect(copy).not.toHaveBeenCalled();
        expect(selection(store).count).toBe(1);
    });

    it('leaves the copy to words selected in the page', async () => {
        const { store } = await page();
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(async () => undefined);
        selection(store).toggle(a!);
        const p = document.createElement('p');
        p.textContent = 'some words';
        document.body.append(p);
        const range = document.createRange();
        range.selectNodeContents(p);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        blurAll();
        expect(press(store, 'c')).toBe(false);
        expect(copy).not.toHaveBeenCalled();
    });

    // The search bar selects its query whenever it takes the focus: the key
    // is for the picks there, not for the query (2026-11-26).
    it('copies them from the chat search box, its query selected', async () => {
        const { store, view } = await page();
        const copied: string[] = [];
        vi.spyOn(store.ui, 'copy').mockImplementation(async (t) => void copied.push(t));
        chatSearch(store).open();
        chatSearch(store).setQuery('archive');
        selection(store).toggle(a!);
        selection(store).toggle(b!);
        await view.updateComplete;
        const bar = view.shadowRoot!.querySelector('aim-chat-search-bar')!;
        await bar.updateComplete;
        const box = bar.shadowRoot!.querySelector('input')!;
        box.focus();
        box.select();
        expect(press(store, 'c')).toBe(true);
        expect(copied).toEqual([text]);
        expect(chatSearch(store).state.open).toBe(true);
        // Nothing picked, the box's own copy.
        expect(press(store, 'c')).toBe(false);
    });

    it('is not taken with nothing picked, nor under a sheet such as the media viewer', async () => {
        const { store } = await page();
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(async () => undefined);
        blurAll();
        expect(press(store, 'c')).toBe(false);
        selection(store).toggle(a!);
        store.ui.open('media-viewer', { items: [], index: 0 });
        expect(press(store, 'c')).toBe(false);
        expect(copy).not.toHaveBeenCalled();
    });
});
