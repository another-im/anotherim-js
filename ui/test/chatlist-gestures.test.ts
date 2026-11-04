// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { backAtRoot, dismissRootLayer, installShellBack, resetBackHandled } from '../src/state/shell.js';
import { SEARCH_BAR_KEY, type AimChatList } from '../src/views/chat-list.js';
import { SYSTEM_EDGE_PX, rowSwipeMayStart, type RowSwipeStart } from '../src/views/row-swipe.js';
import { CLOSE_FRACTION } from '../src/views/swipe-close.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/contacts.js';
import '../src/views/chat-list.js';
import '../src/views/chat-actions.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The user, 2026-11-04:
 * 1) "In chat list, using touchscreen (Android Linux Windows) swipe from
 *    right to the left should close the chat just like telegram."
 * 2) "When in chat list and search is active, the 'Swipe left' gesture
 *    should close the search, not the application."
 * 3) "When search is active, the search close button (cross) should be
 *    visible always - not only when focused."
 */

const ACC = 'ann@another.im';
type Back = () => boolean;
const back = () => (globalThis as { __anotherBack?: Back }).__anotherBack!;

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

const ROWS = [
    chat({ jid: 'pavel@another.im', name: 'Pavel', last_activity: 5 }),
    chat({ jid: 'room@muc.another.im', name: 'Room', groupchat: true, room_state: 'joined', last_activity: 4 }),
    chat({ jid: ACC, name: 'Saved', last_activity: 3 }),
];

async function seeded(chats: ChatEntry[]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings();
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', [] as never);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, store };
}

async function list(chats: ChatEntry[] = ROWS) {
    const { transport, store } = await seeded(chats);
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.store = store;
    el.acc = ACC;
    el.chats = store.state.chats;
    document.body.appendChild(el);
    await el.updateComplete;
    return { el, store, transport, root: el.shadowRoot! };
}

const rowOf = (root: ShadowRoot, jid: string) => root.querySelector<HTMLButtonElement>(`li[data-jid="${jid}"] button.row`)!;
const closes = (transport: { sent: unknown[] }) => transport.sent.filter((f) => (f as unknown[])[0] === 'chatlist' && (f as unknown[])[1] === 'close');

function pointer(type: string, el: Element, x: number, y = 100, over: PointerEventInit = {}) {
    el.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: x, clientY: y, bubbles: true, composed: true, ...over }));
}

/** A drag on `row` from x0 to x1, in steps, let go at the end. */
function drag(row: Element, x0: number, x1: number, over: PointerEventInit = {}) {
    pointer('pointerdown', row, x0, 100, over);
    const steps = 6;
    for (let i = 1; i <= steps; i++) pointer('pointermove', row, x0 + ((x1 - x0) * i) / steps, 100, over);
    return () => pointer('pointerup', row, x1, 100, over);
}

const settle = () => new Promise((r) => setTimeout(r, 260));

beforeEach(() => localStorage.clear());

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    delete (globalThis as { __anotherBack?: Back }).__anotherBack;
    resetBackHandled();
    localStorage.clear();
});

describe('rowSwipeMayStart', () => {
    const base: RowSwipeStart = { pointerType: 'touch', primary: true, closable: true, android: false, x: 200, width: 400 };

    it('takes a primary touch on a row that has a close', () => {
        expect(rowSwipeMayStart(base)).toBe(true);
    });

    it('never a mouse or a pen, a second finger, or a row with no close (the self chat)', () => {
        expect(rowSwipeMayStart({ ...base, pointerType: 'mouse' })).toBe(false);
        expect(rowSwipeMayStart({ ...base, pointerType: 'pen' })).toBe(false);
        expect(rowSwipeMayStart({ ...base, primary: false })).toBe(false);
        expect(rowSwipeMayStart({ ...base, closable: false })).toBe(false);
    });

    it("leaves the right edge's band to Android's back gesture, and only on Android", () => {
        const edge = { ...base, x: 400 - SYSTEM_EDGE_PX + 1 };
        expect(rowSwipeMayStart({ ...edge, android: true })).toBe(false);
        expect(rowSwipeMayStart({ ...edge, x: 400 - SYSTEM_EDGE_PX - 1, android: true })).toBe(true);
        expect(rowSwipeMayStart(edge)).toBe(true);
    });
});

describe('a chat row swiped to the left', () => {
    it('slides over the red Close stripe and closes a one-to-one chat past the threshold', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        const width = window.innerWidth;
        const up = drag(row, width - 40, width - 40 - width * CLOSE_FRACTION - 20);
        await el.updateComplete;
        expect(row.style.transform).toMatch(/^translateX\(-\d+/);
        const stripe = root.querySelector('li[data-jid="pavel@another.im"] .close-stripe');
        expect(stripe?.textContent?.trim()).toBe('Close');
        expect(root.querySelector('li[data-jid="pavel@another.im"]')!.classList.contains('swiping')).toBe(true);
        up();
        expect(closes(transport)).toEqual([]);
        await settle();
        expect(closes(transport)).toEqual([['chatlist', 'close', { acc: ACC, jid: 'pavel@another.im' }]]);
        // The click a drag may end with opens nothing.
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        row.click();
        expect(opened).toEqual([]);
    });

    it('springs back short of the threshold and closes nothing', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        drag(row, 300, 260)();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(root.querySelector('.close-stripe')).toBeNull();
        expect(closes(transport)).toEqual([]);
    });

    it('a vertical drag is the scroll, a mouse drag is nothing', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        pointer('pointerdown', row, 300, 100);
        pointer('pointermove', row, 296, 140);
        pointer('pointermove', row, 0, 150);
        pointer('pointerup', row, 0, 150);
        drag(row, 600, 10, { pointerType: 'mouse' })();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(closes(transport)).toEqual([]);
    });

    it('asks first for a room we are in: the row springs back, a No leaves it', async () => {
        const { el, root, transport, store } = await list();
        const row = rowOf(root, 'room@muc.another.im');
        drag(row, 700, 100)();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        const d = store.ui.state.dialog;
        expect(d?.type).toBe('confirm');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        expect(closes(transport)).toEqual([]);
    });

    it('the self chat has no close, so its row does not slide', async () => {
        const { el, root } = await list();
        const row = rowOf(root, ACC);
        drag(row, 700, 100);
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(root.querySelector('.close-stripe')).toBeNull();
    });

    it("on Android, a drag from the right edge's band is the system's", async () => {
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}' });
        const { el, root } = await list();
        const row = rowOf(root, 'pavel@another.im');
        drag(row, window.innerWidth - 4, 100);
        await el.updateComplete;
        expect(row.style.transform).toBe('');
    });
});

describe('the search as a step back', () => {
    function phone() {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('720'), media: q }));
    }

    async function typed(el: AimChatList, root: ShadowRoot, words: string) {
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        input.value = words;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        return input;
    }

    it('is the page\'s while the search holds words; a step back empties them and leaves the remembered bar', async () => {
        phone();
        localStorage.setItem(SEARCH_BAR_KEY, '1');
        const { el, root, store } = await list();
        installShellBack(store);
        expect(backAtRoot(store)).toBe(true);
        await typed(el, root, 'pav');
        expect(backAtRoot(store)).toBe(false);
        expect(back()()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('');
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
        expect(backAtRoot(store)).toBe(true);
        // With the bar remembered out and empty, the back is the system's again.
        expect(back()()).toBe(false);
    });

    it('puts a search brought out only for itself away', async () => {
        phone();
        const { el, root, store } = await list();
        installShellBack(store);
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
        await el.findChats();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
        expect(backAtRoot(store)).toBe(false);
        expect(back()()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
        expect(backAtRoot(store)).toBe(true);
    });

    it('tells the Android shell when the search opens and closes', async () => {
        phone();
        const said: boolean[] = [];
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}', setBackHandled: (h: boolean) => void said.push(h) });
        const { el, root, store } = await list();
        installShellBack(store);
        expect(said.at(-1)).toBe(false);
        await typed(el, root, 'pav');
        expect(said.at(-1)).toBe(true);
        back()();
        await el.updateComplete;
        expect(said.at(-1)).toBe(false);
    });

    it('closes after an open chat and a sheet, in that order', async () => {
        phone();
        const { el, root, store } = await list();
        installShellBack(store);
        await typed(el, root, 'pav');
        // Its history is never answered here: the chat is open at once all the same.
        void store.openChat('pavel@another.im');
        store.ui.open('preferences');
        expect(back()()).toBe(true);
        expect(store.ui.state.sheets).toHaveLength(0);
        expect(store.state.openChat).toBe('pavel@another.im');
        expect(back()()).toBe(true);
        expect(store.state.openChat).toBe('');
        expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('pav');
        expect(back()()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('');
        expect(back()()).toBe(false);
    });

    it('Esc with the focus elsewhere puts it away once no chat is open', async () => {
        const { el, root, store } = await list();
        await typed(el, root, 'pav');
        const esc = () => dispatchShortcut(new KeyboardEvent('keydown', { key: 'Escape' }), store);
        expect(esc()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('input.search')!.value).toBe('');
        expect(esc()).toBe(false);
        expect(dismissRootLayer()).toBe(false);
    });

    it('lets go of the layer when the list goes', async () => {
        const { el, root, store } = await list();
        await typed(el, root, 'pav');
        expect(backAtRoot(store)).toBe(false);
        el.remove();
        expect(backAtRoot(store)).toBe(true);
    });
});

describe("the search's cross", () => {
    it('is there whenever the row is out, focused or not, empty or not, and WebKit\'s own is hidden', async () => {
        localStorage.setItem(SEARCH_BAR_KEY, '1');
        const { el, root } = await list();
        const cross = () => root.querySelector<HTMLButtonElement>('.search-row button.close-search');
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
        expect(cross()?.title).toBe('Close search');
        expect(cross()!.querySelector('svg')).not.toBeNull();
        const css = String((customElements.get('aim-chat-list') as unknown as { styles: unknown }).styles).replace(/\s+/g, ' ');
        expect(css).toMatch(/\.search::-webkit-search-cancel-button \{[^}]*display: none/);
        // The sort button stays where it was, after the field.
        expect(root.querySelector('.search-row > .search-box + button.sort, .search-row > .search-box + .tags-toggle')).not.toBeNull();
        void el;
    });

    it('empties the field and puts the row away, remembered as the glass does', async () => {
        localStorage.setItem(SEARCH_BAR_KEY, '1');
        const { el, root, store } = await list();
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        input.value = 'pav';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('button.close-search')!.click();
        await el.updateComplete;
        expect(input.value).toBe('');
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
        expect(localStorage.getItem(SEARCH_BAR_KEY)).toBe('0');
        expect(backAtRoot(store)).toBe(true);
        root.querySelector<HTMLButtonElement>('button.find')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
    });
});
