// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { backAtRoot, dismissRootLayer, installShellBack, resetBackHandled } from '../src/state/shell.js';
import { SEARCH_BAR_KEY, type AimChatList } from '../src/views/chat-list.js';
import {
    ACTION_PX,
    SYSTEM_EDGE_PX,
    listAxis,
    listSwipeKind,
    nextTab,
    revealOffset,
    revealStays,
    rowSwipeMayStart,
    tabStep,
    type ListSwipeChoice,
    type RowSwipeStart,
} from '../src/views/row-swipe.js';
import { USE_TAGS } from '../src/state/preferences.js';
import { tags } from '../src/state/tags.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/contacts.js';
import '../src/views/chat-list.js';
import '../src/views/chat-actions.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The user, 2026-11-04:
 * 1) "In chat list, using touchscreen (Android Linux Windows) swipe from
 *    right to the left should close the chat just like telegram." --
 *    and 2026-11-21: "while you swipe at the roster (mid to left) you
 *    expect groups to switch — All, Unread, Groups. But instead it
 *    silently (!) closes a dialog. Please make the close gesture two
 *    actions: first from right to left to fix the 'close' button and then
 *    close." And 2026-11-21 again: "swipe from left to right always
 *    switches page clockwise (all -> unread -> group). When swipe to the
 *    left on some contact, among 'close' there should be 'mute' and 'pin'.
 *    This phantom swipe which sometimes switches pages for now -
 *    completely remove." A row's swipe to the left reveals Close, Mute and
 *    Pin, a tap on one runs it; a swipe to the right is the next tab, and
 *    nothing else switches one.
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

let clock = 1000;

function pointer(type: string, el: Element, x: number, y = 100, over: PointerEventInit = {}) {
    const e = new PointerEvent(type, { pointerType: 'touch', pointerId: 1, isPrimary: true, clientX: x, clientY: y, bubbles: true, composed: true, ...over });
    // A steady finger: 30 ms between events, never a fling unless asked.
    clock = Math.max(clock, performance.now()) + 30;
    Object.defineProperty(e, 'timeStamp', { value: clock });
    el.dispatchEvent(e);
}

/** A drag on `el` from x0 to x1, in steps, let go at the end when the returned function is called. */
function drag(el: Element, x0: number, x1: number, over: PointerEventInit = {}, steps = 6) {
    pointer('pointerdown', el, x0, 100, over);
    for (let i = 1; i <= steps; i++) pointer('pointermove', el, x0 + ((x1 - x0) * i) / steps, 100, over);
    return () => pointer('pointerup', el, x1, 100, over);
}

/** A tap: down and up in place, then the click a touch sends. */
function tap(el: HTMLElement, x: number) {
    pointer('pointerdown', el, x);
    pointer('pointerup', el, x);
    el.click();
}

const settle = () => new Promise((r) => setTimeout(r, 260));
const W = () => window.innerWidth;
/** A finger near a row's end, and one in its middle. */
const END_X = () => W() * 0.85;
const MID_X = () => W() * 0.45;
const liOf = (root: ShadowRoot, jid: string) => root.querySelector<HTMLElement>(`li[data-jid="${jid}"]`)!;
const revealed = (root: ShadowRoot) => [...root.querySelectorAll<HTMLElement>('li.revealed')].map((li) => li.dataset.jid);

async function revealRow(el: AimChatList, root: ShadowRoot, jid: string) {
    drag(rowOf(root, jid), END_X(), END_X() - 3 * ACTION_PX - 20)();
    await el.updateComplete;
    await settle();
    await el.updateComplete;
    expect(revealed(root)).toEqual([jid]);
}

beforeEach(() => localStorage.clear());

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
    delete (globalThis as { __anotherBack?: Back }).__anotherBack;
    resetBackHandled();
    localStorage.clear();
});

describe('the decisions', () => {
    const base: RowSwipeStart = { pointerType: 'touch', primary: true, android: false, x: 200, width: 400 };

    it('a swipe is a primary touch, never a mouse, a pen or a second finger', () => {
        expect(rowSwipeMayStart(base)).toBe(true);
        expect(rowSwipeMayStart({ ...base, pointerType: 'mouse' })).toBe(false);
        expect(rowSwipeMayStart({ ...base, pointerType: 'pen' })).toBe(false);
        expect(rowSwipeMayStart({ ...base, primary: false })).toBe(false);
    });

    it("leaves both edges' bands to Android's back gesture, and only on Android", () => {
        expect(rowSwipeMayStart({ ...base, android: true, x: 400 - SYSTEM_EDGE_PX + 1 })).toBe(false);
        expect(rowSwipeMayStart({ ...base, android: true, x: SYSTEM_EDGE_PX - 1 })).toBe(false);
        expect(rowSwipeMayStart({ ...base, android: true, x: 400 - SYSTEM_EDGE_PX - 1 })).toBe(true);
        expect(rowSwipeMayStart({ ...base, x: 400 - SYSTEM_EDGE_PX + 1 })).toBe(true);
    });

    it('a drag is sideways only when clearly so, and before a long press', () => {
        expect(listAxis(4, 0, 10)).toBe('pending');
        expect(listAxis(-40, 10, 50)).toBe('side');
        expect(listAxis(40, 10, 50)).toBe('side');
        expect(listAxis(-20, 15, 50)).toBe('none');
        expect(listAxis(-40, 0, 600)).toBe('none');
    });

    it('toward the end a row with actions reveals from anywhere, a gap is nothing; toward the start it is the tabs, or nothing with no bar', () => {
        const c: ListSwipeChoice = { actions: true, revealed: false, towardEnd: true, tabs: true };
        expect(listSwipeKind(c)).toBe('reveal');
        expect(listSwipeKind({ ...c, tabs: false })).toBe('reveal');
        // Right to left between the rows (or on a row with nothing to reveal) switches nothing.
        expect(listSwipeKind({ ...c, actions: false })).toBe('none');
        expect(listSwipeKind({ ...c, towardEnd: false })).toBe('tabs');
        expect(listSwipeKind({ ...c, actions: false, towardEnd: false })).toBe('tabs');
        expect(listSwipeKind({ ...c, towardEnd: false, tabs: false })).toBe('none');
        // A revealed row's own drag moves it, back or on, and is no tab swipe.
        expect(listSwipeKind({ ...c, revealed: true, towardEnd: false })).toBe('reveal');
    });

    it('the reveal follows the finger to the buttons, slower past them; it stays past half of them or on a fling out', () => {
        const full = 3 * ACTION_PX;
        expect(revealOffset(-10, full)).toBe(0);
        expect(revealOffset(40, full)).toBe(40);
        expect(revealOffset(full + 100, full)).toBeLessThan(full + 100);
        expect(revealOffset(full + 1000, full)).toBe(full + ACTION_PX / 2);
        expect(revealStays(full / 2, 0, full)).toBe(true);
        expect(revealStays(full / 2 - 1, 0, full)).toBe(false);
        expect(revealStays(20, 0.5, full)).toBe(true);
        expect(revealStays(full, -0.5, full)).toBe(false);
    });

    it('only a swipe toward the start switches a tab (rightward, leftward right to left), past a share of the width or on a fling that way', () => {
        expect(tabStep(120, 0, 0, 400, false)).toBe(true);
        expect(tabStep(-120, 0, 0, 400, false)).toBe(false);
        expect(tabStep(-120, 0, 0, 400, true)).toBe(true);
        expect(tabStep(120, 0, 0, 400, true)).toBe(false);
        expect(tabStep(40, 0, 0, 400, false)).toBe(false);
        expect(tabStep(50, 0, 1, 400, false)).toBe(true);
        expect(tabStep(50, 0, -1, 400, false)).toBe(false);
        expect(tabStep(-50, 0, -1, 400, false)).toBe(false);
        // A drag that ended as a scroll is none.
        expect(tabStep(120, 200, 0, 400, false)).toBe(false);
    });

    it('the next tab is always forward, from the last back to the first', () => {
        const ids = ['all', 'unread', 'groupchats', 'work', 'family'];
        expect(nextTab(ids, 'all')).toBe('unread');
        expect(nextTab(ids, 'unread')).toBe('groupchats');
        expect(nextTab(ids, 'groupchats')).toBe('work');
        expect(nextTab(ids, 'family')).toBe('all');
        expect(nextTab(['all'], 'all')).toBe('');
    });
});

const actionsOf = (root: ShadowRoot, jid: string) => [...liOf(root, jid).querySelectorAll<HTMLButtonElement>('.row-actions button.row-action')];
const words = (root: ShadowRoot, jid: string) => actionsOf(root, jid).map((b) => b.textContent?.trim());
const buttonOf = (root: ShadowRoot, jid: string, kind: string) => liOf(root, jid).querySelector<HTMLButtonElement>(`.row-actions button.row-${kind}`)!;

describe("a chat row's Close, Mute and Pin, revealed by a swipe toward its end", () => {
    it("a swipe from the row's middle reveals its three buttons, Close, Mute, Pin outward, and they stay; nothing is closed and the tab stays", async () => {
        const { el, root, transport, store } = await list();
        const row = rowOf(root, 'pavel@another.im');
        const up = drag(row, MID_X(), MID_X() - 3 * ACTION_PX - 30);
        await el.updateComplete;
        expect(row.style.transform).toMatch(/^translateX\(-\d+/);
        expect(liOf(root, 'pavel@another.im').classList.contains('swiping')).toBe(true);
        up();
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(words(root, 'pavel@another.im')).toEqual(['Close', 'Mute', 'Pin']);
        expect(actionsOf(root, 'pavel@another.im').map((b) => b.getAttribute('aria-label'))).toEqual(['Close chat', 'Mute…', 'Pin chat']);
        expect(actionsOf(root, 'pavel@another.im').every((b) => b.tabIndex === 0)).toBe(true);
        expect(liOf(root, 'pavel@another.im').style.getPropertyValue('--reveal-w')).toBe(`${3 * ACTION_PX}px`);
        // Its place is the stylesheet's now, not the finger's.
        expect(row.style.transform).toBe('');
        expect(closes(transport)).toEqual([]);
        expect(tags(store).active).toBe('all');
        // The click a drag may end with opens nothing.
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        row.click();
        expect(opened).toEqual([]);
    });

    it('a tap on the revealed Close closes the chat', async () => {
        const { el, root, transport } = await list();
        await revealRow(el, root, 'pavel@another.im');
        tap(buttonOf(root, 'pavel@another.im', 'close'), W() - 200);
        await flush();
        expect(closes(transport)).toEqual([['chatlist', 'close', { acc: ACC, jid: 'pavel@another.im' }]]);
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
    });

    it("Mute asks how long, as the row menu's Mute… does; a muted chat's says Unmute and unmutes", async () => {
        const { el, root, store, transport } = await list([
            chat({ jid: 'pavel@another.im', name: 'Pavel', last_activity: 5 }),
            chat({ jid: 'mira@example.org', name: 'Mira', last_activity: 4, muted: true }),
        ]);
        await revealRow(el, root, 'pavel@another.im');
        tap(buttonOf(root, 'pavel@another.im', 'mute'), W() - 120);
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(store.ui.state.sheets.at(-1)?.kind).toBe('mute-chat');
        store.ui.close();
        await settle();
        await revealRow(el, root, 'mira@example.org');
        const mute = buttonOf(root, 'mira@example.org', 'mute');
        expect(mute.textContent?.trim()).toBe('Unmute');
        expect(mute.getAttribute('aria-label')).toBe('Unmute');
        transport.sent = [];
        tap(mute, W() - 120);
        await flush();
        expect(transport.sent.some((f) => (f as unknown[])[0] === 'chats' && (f as unknown[])[1] === 'unmute')).toBe(true);
    });

    it("Pin pins, at the row's corner; a pinned chat's says Unpin and unpins", async () => {
        const { el, root, transport } = await list([
            chat({ jid: 'pavel@another.im', name: 'Pavel', last_activity: 5 }),
            chat({ jid: 'mira@example.org', name: 'Mira', last_activity: 4, pinned: 1 }),
        ]);
        await revealRow(el, root, 'pavel@another.im');
        expect(actionsOf(root, 'pavel@another.im').at(-1)!.classList.contains('row-pin')).toBe(true);
        tap(buttonOf(root, 'pavel@another.im', 'pin'), W() - 20);
        await flush();
        expect(transport.sent.some((f) => JSON.stringify((f as unknown[]).slice(0, 2)) === '["chatlist","pin"]')).toBe(true);
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        await settle();
        await revealRow(el, root, 'mira@example.org');
        const pin = buttonOf(root, 'mira@example.org', 'pin');
        expect(pin.textContent?.trim()).toBe('Unpin');
        expect(pin.getAttribute('aria-label')).toBe('Unpin chat');
        transport.sent = [];
        tap(pin, W() - 20);
        await flush();
        expect(transport.sent.some((f) => JSON.stringify((f as unknown[]).slice(0, 2)) === '["chatlist","unpin"]')).toBe(true);
    });

    it('a tap elsewhere puts them away and opens nothing; the next tap opens', async () => {
        const { el, root, transport } = await list();
        await revealRow(el, root, 'pavel@another.im');
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        const other = rowOf(root, ACC);
        tap(other, MID_X());
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(opened).toEqual([]);
        tap(other, MID_X());
        expect(opened).toEqual([{ acc: ACC, jid: ACC }]);
        await settle();
        await el.updateComplete;
        expect(root.querySelector('.row-actions')).toBeNull();
        expect(closes(transport)).toEqual([]);
    });

    it('a tap on the revealed row itself puts them away and opens nothing', async () => {
        const { el, root } = await list();
        await revealRow(el, root, 'pavel@another.im');
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        tap(rowOf(root, 'pavel@another.im'), MID_X());
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(opened).toEqual([]);
    });

    it('a press on the header puts them away too', async () => {
        const { el, root } = await list();
        await revealRow(el, root, 'pavel@another.im');
        pointer('pointerdown', root.querySelector('header') ?? root.firstElementChild!, 100);
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
    });

    it('scrolling the list puts them away', async () => {
        const { el, root } = await list();
        await revealRow(el, root, 'pavel@another.im');
        root.querySelector('.scroll')!.dispatchEvent(new Event('scroll'));
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
    });

    it('a drag back puts them away; it is no tab swipe', async () => {
        const { el, root, store } = await list();
        await revealRow(el, root, 'pavel@another.im');
        drag(rowOf(root, 'pavel@another.im'), MID_X() - 100, MID_X() + W() * 0.4)();
        await el.updateComplete;
        await settle();
        expect(revealed(root)).toEqual([]);
        expect(tags(store).active).toBe('all');
    });

    it('one row at a time', async () => {
        const { el, root } = await list();
        await revealRow(el, root, 'pavel@another.im');
        await revealRow(el, root, 'room@muc.another.im');
        expect(revealed(root)).toEqual(['room@muc.another.im']);
    });

    it('springs back short of half the buttons and closes nothing', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        // Slowly: no fling either.
        drag(row, END_X(), END_X() - (3 * ACTION_PX) / 2 + 14, {}, 24)();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        expect(root.querySelector('.row-actions')).toBeNull();
        expect(closes(transport)).toEqual([]);
    });

    it('a long swipe still only reveals: no single swipe closes anything', async () => {
        const { el, root, transport } = await list();
        drag(rowOf(root, 'pavel@another.im'), END_X(), 10)();
        await settle();
        await flush();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(closes(transport)).toEqual([]);
    });

    it('a vertical drag is the scroll, a mouse drag is nothing', async () => {
        const { el, root, transport, store } = await list();
        const row = rowOf(root, 'pavel@another.im');
        pointer('pointerdown', row, END_X(), 100);
        pointer('pointermove', row, END_X() - 4, 140);
        pointer('pointermove', row, 0, 150);
        pointer('pointerup', row, 0, 150);
        drag(row, END_X(), 10, { pointerType: 'mouse' })();
        drag(row, 10, END_X(), { pointerType: 'mouse' })();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        expect(tags(store).active).toBe('all');
        expect(closes(transport)).toEqual([]);
    });

    it('a room we are in asks first ("Leave and close…") from its Close; a No leaves it', async () => {
        const { el, root, transport, store } = await list();
        await revealRow(el, root, 'room@muc.another.im');
        const button = buttonOf(root, 'room@muc.another.im', 'close');
        expect(button.getAttribute('aria-label')).toBe('Leave and close…');
        tap(button, W() - 200);
        await flush();
        const d = store.ui.state.dialog;
        expect(d?.type).toBe('confirm');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        expect(closes(transport)).toEqual([]);
    });

    it('the self chat has no close and no pin: Mute alone', async () => {
        const { el, root } = await list();
        await revealRow(el, root, ACC);
        expect(words(root, ACC)).toEqual(['Mute']);
        expect(liOf(root, ACC).style.getPropertyValue('--reveal-w')).toBe(`${ACTION_PX}px`);
    });

    it("on Android, a drag from the right edge's band is the system's", async () => {
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}' });
        const { el, root } = await list();
        const row = rowOf(root, 'pavel@another.im');
        drag(row, W() - 4, 100);
        await el.updateComplete;
        expect(row.style.transform).toBe('');
    });
});

describe("a swipe from left to right switches to the next tag's tab, and nothing else does", () => {
    const active = (store: Store) => tags(store).active;

    it('on a row: All, Unread, Group chats, then All again; the row is not touched', async () => {
        const { el, root, transport, store } = await list();
        expect(tags(store).barShown).toBe(true);
        const row = rowOf(root, 'pavel@another.im');
        drag(row, MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('unread');
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        expect(closes(transport)).toEqual([]);
        expect(transport.sent.some((f) => JSON.stringify((f as unknown[]).slice(0, 3)) === JSON.stringify(['tags', 'select', { id: 'unread' }]))).toBe(true);
        // The click the swipe may end with opens nothing.
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        row.click();
        expect(opened).toEqual([]);
        // Under Unread no row is left: the swipe is the list's between them.
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        drag(scroller, MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        expect(active(store)).toBe('groupchats');
        await el.updateComplete;
        // From the last tab, the first.
        drag(rowOf(root, 'room@muc.another.im'), MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        expect(active(store)).toBe('all');
    });

    it('from right to left nothing switches: on a row it reveals, between the rows it is nothing', async () => {
        const { el, root, store } = await list();
        drag(rowOf(root, 'pavel@another.im'), MID_X(), MID_X() - W() * 0.35)();
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('all');
        expect(revealed(root)).toEqual(['pavel@another.im']);
        root.querySelector('.scroll')!.dispatchEvent(new Event('scroll'));
        await settle();
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        drag(scroller, MID_X(), MID_X() - W() * 0.35)();
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('all');
        expect(revealed(root)).toEqual([]);
        // Nor from a row's end part, nor flung.
        drag(scroller, END_X(), 20)();
        await settle();
        expect(active(store)).toBe('all');
    });

    it('a short one, or one that turned back, switches nothing', async () => {
        const { root, store } = await list();
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        drag(scroller, MID_X(), MID_X() + 30)();
        await settle();
        expect(active(store)).toBe('all');
        // Out rightward, then back past where it began.
        pointer('pointerdown', scroller, MID_X());
        pointer('pointermove', scroller, MID_X() + 40);
        pointer('pointermove', scroller, MID_X() + W() * 0.3);
        pointer('pointermove', scroller, MID_X() - 40);
        pointer('pointerup', scroller, MID_X() - 40);
        await settle();
        expect(active(store)).toBe('all');
        drag(scroller, MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        expect(active(store)).toBe('unread');
    });

    it('the list slides out the way the finger went and the new tab slides in from the other side; at once with reduced motion', async () => {
        const { el, root, store } = await list();
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const frames: string[] = [];
        scroller.animate = ((keys: Keyframe[]) => {
            frames.push(`${keys[0]!.transform} -> ${keys[1]!.transform}`);
            return { cancel() {}, finished: Promise.resolve() } as unknown as Animation;
        }) as typeof scroller.animate;
        drag(scroller, MID_X() - 80, MID_X() + W() * 0.35)();
        // The old page goes first, the tab in front changing after it.
        expect(frames).toEqual(['none -> translateX(30%)']);
        expect(active(store)).toBe('all');
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('unread');
        expect(frames).toEqual(['none -> translateX(30%)', 'translateX(-30%) -> none']);
        // Right to left, mirrored.
        document.documentElement.setAttribute('dir', 'rtl');
        onTestFinished(() => document.documentElement.removeAttribute('dir'));
        frames.length = 0;
        drag(scroller, MID_X() + 80, MID_X() - W() * 0.35)();
        await settle();
        expect(frames).toEqual(['none -> translateX(-30%)', 'translateX(30%) -> none']);
        expect(active(store)).toBe('groupchats');
        document.documentElement.removeAttribute('dir');
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }));
        frames.length = 0;
        drag(scroller, MID_X() - 80, MID_X() + W() * 0.35)();
        expect(frames).toEqual([]);
        expect(active(store)).toBe('all');
    });

    it('a swipe on a revealed list puts the buttons away as it switches', async () => {
        const { el, root, store } = await list();
        await revealRow(el, root, 'pavel@another.im');
        drag(rowOf(root, ACC), MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(active(store)).toBe('unread');
    });

    it("right to left, it is mirrored: leftward is the next tab, rightward on a row reveals", async () => {
        const { el, root, store } = await list();
        document.documentElement.setAttribute('dir', 'rtl');
        onTestFinished(() => document.documentElement.removeAttribute('dir'));
        drag(rowOf(root, 'pavel@another.im'), W() * 0.45, W() * 0.45 + 3 * ACTION_PX + 20)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(active(store)).toBe('all');
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        // Rightward between the rows: nothing.
        root.querySelector('.scroll')!.dispatchEvent(new Event('scroll'));
        drag(scroller, MID_X(), MID_X() + W() * 0.35)();
        await settle();
        expect(active(store)).toBe('all');
        drag(scroller, MID_X() + 80, MID_X() - W() * 0.35)();
        await settle();
        expect(active(store)).toBe('unread');
    });

    it('with the tag bar away there are no tabs: left to right is nothing, right to left still reveals', async () => {
        const { el, root, store } = await list();
        store.settings.set(USE_TAGS, '0');
        await el.updateComplete;
        expect(tags(store).barShown).toBe(false);
        drag(rowOf(root, 'pavel@another.im'), MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        expect(tags(store).active).toBe('all');
        drag(rowOf(root, 'pavel@another.im'), MID_X(), MID_X() - 3 * ACTION_PX - 20)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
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
        // The field is the row's only thing: the sort and folder buttons are gone (2026-11-05).
        expect(root.querySelector('.search-row > .search-box:only-child')).not.toBeNull();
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
