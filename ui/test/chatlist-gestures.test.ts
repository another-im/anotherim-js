// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { subscriptionRequests, withRequestRows } from '../src/state/requests.js';
import { Store } from '../src/state/store.js';
import { backAtRoot, dismissRootLayer, installShellBack, resetBackHandled } from '../src/state/shell.js';
import { type AimChatList } from '../src/views/chat-list.js';
import {
    EDGE_MIN_PX,
    EDGE_SHARE,
    FULL_EXTRA_PX,
    SNAP_PX,
    LIST_SLOP_PX,
    SCROLL_REST_MS,
    SYSTEM_EDGE_PX,
    TAB_FRACTION,
    inStartZone,
    listAxis,
    listSwipeKind,
    neighbourTab,
    revealFull,
    revealOffset,
    revealStays,
    revealWidth,
    rowSwipeMayStart,
    tabStep,
    type ListSwipeChoice,
    type RowSwipeStart,
} from '../src/views/row-swipe.js';
import { GLIDE_MAX_MS, GLIDE_MIN_MS, easeOut, glideMs, pageShift } from '../src/views/tab-pager.js';
import { chatlistView, SHOW_GROUPS, SHOW_SEARCH } from '../src/state/chatlist-view.js';
import { workspaces } from '../src/state/workspaces.js';
import { DEFAULT_WORKSPACE } from '../src/protocol/mock/sync.js';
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
 *    And 2026-11-27: "please implement gesture to switch groups
 *    left-right, just like in telegram swipe. and contact swipe - we need
 *    to swipe from almost right corner to left corner. and if you start
 *    somewhere in center - doing group change swipe thing." So now a
 *    leftward swipe from a row's end zone reveals; any other sideways
 *    swipe switches the tab, leftward the next, rightward the one before.
 *    And 2026-12-14: "swipe for actions goes LEFT TO RIGHT", the tiles
 *    (Pin, Mute, Close) on the row's left as the design has them: so the
 *    reveal is rightward from the row's start zone (its avatar) now, and
 *    dragged on past the tiles it pins (the design's full swipe).
 *    And 2026-12-24: the full swipe closes the chat, not pins it; Close is
 *    the first tile now, then Mute and Pin.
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

/*
 * The workspaces the list swipes between (state/workspaces.ts): Default
 * (every chat, first, as it is made), an Unread one (a workspace with the older
 * `unread` filter, as a tag "Unread" becomes one) and a Groups one (kind
 * groups).
 */
const WSS = [
    { id: DEFAULT_WORKSPACE, name: 'Chats', filter: { auto: 'default' } },
    { id: 'tunread', name: 'Unread', filter: { unread: true, color: 'blue' } },
    { id: 'tgroups', name: 'Groups', filter: { types: ['groups'], color: 'green' } },
];

async function seeded(chats: ChatEntry[], wss: unknown[] = WSS) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    // The windows' records (state/tags.ts, the installation setting `windows`), Default first as it is made.
    const windows = JSON.stringify({ value: { workspaces: (wss as object[]).map((w) => ({ ...w, ts: 2 })), removed: [], gone: [] }, undocked: {} });
    transport.answerSettings((key) => (key === 'windows' ? windows : ''));
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', chats as never);
    transport.answer('roster', 'get', [] as never);
    await flush();
    transport.answer('calls', 'list', []);
    transport.answerSync();
    await begun;
    await flush();
    transport.sent = [];
    return { transport, store };
}

/** The list; the swipe goes through the workspaces unless `groups` puts the groups' bar out (its tabs are the swipe's then). */
async function list(chats: ChatEntry[] = ROWS, wss: unknown[] = WSS, groups = false) {
    const { transport, store } = await seeded(chats, wss);
    store.settings.set(SHOW_GROUPS, groups ? '1' : '0');
    transport.sent = [];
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

const settle = () => new Promise((r) => setTimeout(r, 340));
const W = () => window.innerWidth;
/** A finger near a row's end, and one in its middle. */
const END_X = () => W() * 0.85;
/** A finger on a row's start (its avatar), where a rightward swipe reveals. */
const START_X = () => W() * 0.1;
/** How far a row with three tiles slides open. */
const OPEN = revealWidth(3);
const MID_X = () => W() * 0.45;
const liOf = (root: ShadowRoot, jid: string) => root.querySelector<HTMLElement>(`li[data-jid="${jid}"]`)!;
const revealed = (root: ShadowRoot) => [...root.querySelectorAll<HTMLElement>('li.revealed')].map((li) => li.dataset.jid);

async function revealRow(el: AimChatList, root: ShadowRoot, jid: string) {
    drag(rowOf(root, jid), START_X(), START_X() + OPEN + 20)();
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

    it("a swipe is a primary touch, or a mouse's or a pen's main button, never a second finger", () => {
        expect(rowSwipeMayStart(base)).toBe(true);
        expect(rowSwipeMayStart({ ...base, pointerType: 'mouse', button: 0 })).toBe(true);
        expect(rowSwipeMayStart({ ...base, pointerType: 'mouse', button: 2 })).toBe(false);
        expect(rowSwipeMayStart({ ...base, pointerType: 'pen', button: 0 })).toBe(true);
        expect(rowSwipeMayStart({ ...base, primary: false })).toBe(false);
    });

    it("leaves both edges' bands to Android's back gesture, and only on Android", () => {
        expect(rowSwipeMayStart({ ...base, android: true, x: 400 - SYSTEM_EDGE_PX + 1 })).toBe(false);
        expect(rowSwipeMayStart({ ...base, android: true, x: SYSTEM_EDGE_PX - 1 })).toBe(false);
        expect(rowSwipeMayStart({ ...base, android: true, x: 400 - SYSTEM_EDGE_PX - 1 })).toBe(true);
        expect(rowSwipeMayStart({ ...base, x: 400 - SYSTEM_EDGE_PX + 1 })).toBe(true);
    });

    it('a drag is sideways only when clearly so (24 px, three times as wide as high), never once it went up or down first, and before a long press', () => {
        expect(LIST_SLOP_PX).toBe(24);
        expect(listAxis(4, 0, 10)).toBe('pending');
        // Under the slop it is undecided yet, however sideways.
        expect(listAxis(20, 0, 50)).toBe('pending');
        expect(listAxis(-20, 3, 50)).toBe('pending');
        expect(listAxis(-40, 10, 50)).toBe('side');
        expect(listAxis(40, 10, 50)).toBe('side');
        expect(listAxis(30, 0, 50)).toBe('side');
        // Twice as wide as high is not enough any more.
        expect(listAxis(-30, 12, 50)).toBe('none');
        expect(listAxis(-20, 15, 50)).toBe('none');
        // 10 px up or down before the slop: the scroll's.
        expect(listAxis(6, 10, 50)).toBe('none');
        expect(listAxis(-2, -11, 50)).toBe('none');
        expect(listAxis(-40, 0, 600)).toBe('none');
    });

    it("a row's start zone is its first fifth from its start, 64 px at least", () => {
        expect(EDGE_SHARE).toBe(0.2);
        expect(inStartZone(70, 0, 400, false)).toBe(true);
        expect(inStartZone(90, 0, 400, false)).toBe(false);
        expect(inStartZone(200, 0, 400, false)).toBe(false);
        // A narrow row keeps a zone a thumb can find.
        expect(inStartZone(EDGE_MIN_PX, 0, 300, false)).toBe(true);
        expect(inStartZone(EDGE_MIN_PX + 1, 0, 300, false)).toBe(false);
        // Right to left it is the right.
        expect(inStartZone(330, 0, 400, true)).toBe(true);
        expect(inStartZone(70, 0, 400, true)).toBe(false);
        expect(inStartZone(1330, 1000, 400, true)).toBe(true);
        expect(inStartZone(10, 0, 0, false)).toBe(false);
    });

    it('toward the start from the start zone a row with actions reveals; from anywhere else, or either way, it is the tabs, or nothing with none that way', () => {
        const c: ListSwipeChoice = { actions: true, revealed: false, towardStart: true, edge: true, tabs: true };
        expect(listSwipeKind(c)).toBe('reveal');
        expect(listSwipeKind({ ...c, tabs: false })).toBe('reveal');
        // From the centre: the tabs.
        expect(listSwipeKind({ ...c, edge: false })).toBe('tabs');
        expect(listSwipeKind({ ...c, edge: false, tabs: false })).toBe('none');
        // Between the rows (or on a row with nothing to reveal), even from the start zone: the tabs.
        expect(listSwipeKind({ ...c, actions: false })).toBe('tabs');
        expect(listSwipeKind({ ...c, towardStart: false })).toBe('tabs');
        expect(listSwipeKind({ ...c, actions: false, towardStart: false })).toBe('tabs');
        expect(listSwipeKind({ ...c, towardStart: false, tabs: false })).toBe('none');
        // A revealed row's own drag moves it, back or on, from anywhere, and is no tab swipe.
        expect(listSwipeKind({ ...c, revealed: true, towardStart: false, edge: false })).toBe('reveal');
    });

    it("the reveal follows the finger to the tiles and on to a full swipe (a rubber band with none to make); it stays past 70 px or on a fling out", () => {
        // The design's: 8 px in, 72 px tiles 6 px apart, 10 px to the content.
        expect(revealWidth(3)).toBe(246);
        expect(revealWidth(1)).toBe(90);
        expect(revealWidth(0)).toBe(0);
        const full = revealWidth(3);
        expect(revealOffset(-10, full)).toBe(0);
        expect(revealOffset(40, full)).toBe(40);
        expect(revealOffset(full + 100, full)).toBeLessThan(full + 100);
        expect(revealOffset(full + 1000, full)).toBe(full + 40);
        // With a full swipe to make, with the finger up to the stop.
        expect(revealOffset(full + 100, full, 330)).toBe(full + 84);
        expect(revealOffset(full + 1000, full, 330)).toBe(330);
        expect(revealFull(full + FULL_EXTRA_PX, full)).toBe(false);
        expect(revealFull(full + FULL_EXTRA_PX + 1, full)).toBe(true);
        expect(revealStays(SNAP_PX + 1, 0, full)).toBe(true);
        expect(revealStays(SNAP_PX, 0, full)).toBe(false);
        // A flick has to be a clear one, and have gone a quarter of the way.
        expect(revealStays(20, 0.5, full)).toBe(false);
        expect(revealStays(full / 4 - 1, 2, full)).toBe(false);
        expect(revealStays(full / 4, 0.6, full)).toBe(true);
        expect(revealStays(full / 4, 0.5, full)).toBe(false);
        expect(revealStays(full, -0.6, full)).toBe(false);
    });

    it('a tab swipe goes on its way past a share of the width or on a fling that way', () => {
        expect(TAB_FRACTION).toBe(0.35);
        expect(tabStep(140, 0, 0, 400, 1)).toBe(true);
        expect(tabStep(-140, 0, 0, 400, -1)).toBe(true);
        // Past a fifth is short: the page goes back.
        expect(tabStep(120, 0, 0, 400, 1)).toBe(false);
        // Turned back past where it was claimed: back.
        expect(tabStep(-140, 0, 0, 400, 1)).toBe(false);
        expect(tabStep(140, 0, 0, 400, -1)).toBe(false);
        expect(tabStep(40, 0, 0, 400, 1)).toBe(false);
        expect(tabStep(50, 0, 1, 400, 1)).toBe(true);
        expect(tabStep(-50, 0, -1, 400, -1)).toBe(true);
        expect(tabStep(40, 0, 1, 400, 1)).toBe(false);
        expect(tabStep(50, 0, 0.5, 400, 1)).toBe(false);
        expect(tabStep(50, 0, -1, 400, 1)).toBe(false);
        // Flung back, it goes back however far it went.
        expect(tabStep(300, 0, -1, 400, 1)).toBe(false);
        expect(tabStep(-300, 0, 1, 400, -1)).toBe(false);
        // A drag that ended more up or down than sideways is none.
        expect(tabStep(150, 100, 0, 400, 1)).toBe(true);
        expect(tabStep(150, 200, 0, 400, 1)).toBe(false);
    });

    it("the pages: the list goes the finger's way, the next one a width behind it; the glide starts at the finger's speed", () => {
        expect(pageShift(0, 400, 1)).toEqual({ page: 0, peek: -400 });
        expect(pageShift(100, 400, 1)).toEqual({ page: 100, peek: -300 });
        expect(pageShift(400, 400, 1)).toEqual({ page: 400, peek: 0 });
        expect(pageShift(100, 400, -1)).toEqual({ page: -100, peek: 300 });
        expect(easeOut(0)).toBe(0);
        expect(easeOut(1)).toBe(1);
        expect(easeOut(0.5)).toBeGreaterThan(0.5);
        expect(glideMs(0, 400, 0)).toBe(0);
        expect(glideMs(400, 400, 0)).toBe(GLIDE_MAX_MS);
        expect(glideMs(40, 400, 0)).toBeLessThan(GLIDE_MAX_MS);
        // Flung: on at the finger's speed (the ease's first slope is 3), never quicker than the floor.
        expect(glideMs(300, 400, 6)).toBe(150);
        expect(glideMs(100, 400, 10)).toBe(GLIDE_MIN_MS);
    });

    it('the tab either way, none past the first or the last (Telegram\'s, no wrapping round)', () => {
        const ids = ['all', 'unread', 'groupchats', 'work', 'family'];
        expect(neighbourTab(ids, 'all', 1)).toBe('unread');
        expect(neighbourTab(ids, 'unread', 1)).toBe('groupchats');
        expect(neighbourTab(ids, 'unread', -1)).toBe('all');
        expect(neighbourTab(ids, 'family', 1)).toBe('');
        expect(neighbourTab(ids, 'all', -1)).toBe('');
        expect(neighbourTab(['all'], 'all', 1)).toBe('');
        expect(neighbourTab(ids, 'gone', 1)).toBe('');
    });
});

const actionsOf = (root: ShadowRoot, jid: string) => [...liOf(root, jid).querySelectorAll<HTMLButtonElement>('.row-actions button.row-action')];
const words = (root: ShadowRoot, jid: string) => actionsOf(root, jid).map((b) => b.textContent?.trim());
const buttonOf = (root: ShadowRoot, jid: string, kind: string) => liOf(root, jid).querySelector<HTMLButtonElement>(`.row-actions button.row-${kind}`)!;

describe("a chat row's Close, Mute and Pin, revealed by a swipe toward its start", () => {
    it("a swipe from the row's start zone reveals its three tiles, Close, Mute, Pin inward, and they stay; nothing is closed and the tab stays", async () => {
        const { el, root, transport, store } = await list();
        const row = rowOf(root, 'pavel@another.im');
        const up = drag(row, START_X(), START_X() + OPEN + 30);
        await el.updateComplete;
        expect(row.style.transform).toMatch(/^translateX\(\d+/);
        // The tiles follow the row (row-swipe.ts's --dx), short of a full swipe.
        expect(Number(liOf(root, 'pavel@another.im').style.getPropertyValue('--dx'))).toBeGreaterThan(OPEN - 30);
        expect(liOf(root, 'pavel@another.im').hasAttribute('data-full')).toBe(false);
        expect(liOf(root, 'pavel@another.im').classList.contains('swiping')).toBe(true);
        up();
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(words(root, 'pavel@another.im')).toEqual(['Close', 'Mute', 'Pin']);
        expect(actionsOf(root, 'pavel@another.im').map((b) => b.getAttribute('aria-label'))).toEqual(['Close chat', 'Mute…', 'Pin chat']);
        expect(actionsOf(root, 'pavel@another.im').every((b) => b.tabIndex === 0)).toBe(true);
        expect(liOf(root, 'pavel@another.im').style.getPropertyValue('--reveal-w')).toBe(`${OPEN}px`);
        expect(liOf(root, 'pavel@another.im').style.getPropertyValue('--dx')).toBe('');
        // Its place is the stylesheet's now, not the finger's.
        expect(row.style.transform).toBe('');
        expect(closes(transport)).toEqual([]);
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        // The click a drag may end with opens nothing.
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        row.click();
        expect(opened).toEqual([]);
    });

    it('a tap on the revealed Close closes the chat', async () => {
        const { el, root, transport } = await list();
        await revealRow(el, root, 'pavel@another.im');
        tap(buttonOf(root, 'pavel@another.im', 'close'), 200);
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
        tap(buttonOf(root, 'pavel@another.im', 'mute'), 120);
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
        tap(mute, 120);
        await flush();
        expect(transport.sent.some((f) => (f as unknown[])[0] === 'chats' && (f as unknown[])[1] === 'unmute')).toBe(true);
    });

    // In the main window the pin is the account's own (`chatlist pin`); another window keeps its own (workspace-pins.test.ts).
    it("Pin pins, next to the row's content; a pinned chat's says Unpin and unpins", async () => {
        const { el, root, transport } = await list([
            chat({ jid: 'pavel@another.im', name: 'Pavel', last_activity: 5 }),
            chat({ jid: 'mira@example.org', name: 'Mira', last_activity: 4, pinned: 1 }),
        ]);
        await revealRow(el, root, 'pavel@another.im');
        expect(actionsOf(root, 'pavel@another.im')[2]!.classList.contains('row-pin')).toBe(true);
        tap(buttonOf(root, 'pavel@another.im', 'pin'), 40);
        await flush();
        // Under the main record a pin is the account's own, synced by libtacky.
        expect(transport.sent.some((f) => (f as unknown[])[0] === 'chatlist' && (f as unknown[])[1] === 'pin' && ((f as unknown[])[2] as { jid: string }).jid === 'pavel@another.im')).toBe(true);
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        await settle();
        await revealRow(el, root, 'mira@example.org');
        const pin = buttonOf(root, 'mira@example.org', 'pin');
        expect(pin.textContent?.trim()).toBe('Unpin');
        expect(pin.getAttribute('aria-label')).toBe('Unpin chat');
        transport.sent = [];
        tap(pin, 40);
        await flush();
        expect(transport.sent.some((f) => (f as unknown[])[0] === 'chatlist' && (f as unknown[])[1] === 'unpin' && ((f as unknown[])[2] as { jid: string }).jid === 'mira@example.org')).toBe(true);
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
        drag(rowOf(root, 'pavel@another.im'), MID_X() + 100, MID_X() - W() * 0.4)();
        await el.updateComplete;
        await settle();
        expect(revealed(root)).toEqual([]);
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
    });

    it('one row at a time', async () => {
        const { el, root } = await list();
        await revealRow(el, root, 'pavel@another.im');
        await revealRow(el, root, 'room@muc.another.im');
        expect(revealed(root)).toEqual(['room@muc.another.im']);
    });

    it('springs back short of 70 px and closes nothing', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        // Slowly: no fling either.
        drag(row, START_X(), START_X() + LIST_SLOP_PX + SNAP_PX - 4, {}, 24)();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        expect(root.querySelector('.row-actions')).toBeNull();
        expect(closes(transport)).toEqual([]);
    });

    it('a long swipe past the tiles is a full swipe: Close takes the strip and, let go, closes the chat; nothing is pinned', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        const up = drag(row, START_X(), START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 40);
        await el.updateComplete;
        expect(liOf(root, 'pavel@another.im').hasAttribute('data-full')).toBe(true);
        expect(closes(transport)).toEqual([]);
        up();
        await settle();
        await flush();
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(liOf(root, 'pavel@another.im').hasAttribute('data-full')).toBe(false);
        expect(transport.sent.some((f) => (f as unknown[])[0] === 'chatlist' && (f as unknown[])[1] === 'pin' && ((f as unknown[])[2] as { jid: string }).jid === 'pavel@another.im')).toBe(false);
        expect(closes(transport)).toHaveLength(1);
        expect((closes(transport)[0] as unknown[])[2]).toMatchObject({ jid: 'pavel@another.im' });
    });

    it('a full swipe on a room we are in asks once the finger lifts; a No keeps it, the row back in its place', async () => {
        const { el, root, transport, store } = await list();
        const row = rowOf(root, 'room@muc.another.im');
        const up = drag(row, START_X(), START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 40);
        expect(store.ui.state.dialog).toBeNull();
        up();
        await flush();
        const d = store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'confirm', confirm: 'Leave and close' });
        if (d?.type === 'confirm') d.resolve(false);
        await settle();
        await el.updateComplete;
        expect(closes(transport)).toEqual([]);
        expect(row.style.transform).toBe('');
        expect(liOf(root, 'room@muc.another.im').hasAttribute('data-full')).toBe(false);
        expect(revealed(root)).toEqual([]);
    });

    it('a row with no Close (only a contact request) has no full swipe: it stops at its tiles, and nothing is pinned', async () => {
        const LENA = 'lena@example.org';
        const { el, root, transport, store } = await list();
        const requests = subscriptionRequests(store);
        transport.event('roster', 'Subscribe', { acc: ACC, jid: LENA, type: 'subscribe' });
        await flush();
        el.chats = withRequestRows(store.state.chats, ACC, requests.rows(ACC));
        await el.updateComplete;
        transport.sent = [];
        const up = drag(rowOf(root, LENA), START_X(), START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 40);
        expect(liOf(root, LENA).hasAttribute('data-full')).toBe(false);
        up();
        await settle();
        await flush();
        await el.updateComplete;
        expect(revealed(root)).toEqual([LENA]);
        expect(words(root, LENA)).toEqual(['Mute', 'Pin']);
        expect(transport.sent.filter((f) => (f as unknown[])[0] === 'chatlist')).toEqual([]);
    });

    it('a full swipe drawn back short of it before the finger lifts only reveals', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        drag(row, START_X(), START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 40, {}, 12);
        for (let x = START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 40; x >= START_X() + LIST_SLOP_PX + OPEN - 20; x -= 12) pointer('pointermove', row, x);
        pointer('pointerup', row, START_X() + LIST_SLOP_PX + OPEN - 20);
        await settle();
        await flush();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(transport.sent.some((f) => (f as unknown[])[0] === 'chatlist' && (f as unknown[])[1] === 'pin')).toBe(false);
        expect(closes(transport)).toEqual([]);
    });

    /** The pane beside the list on a wide window: `jid` open with an unread chat under it, closed by `act`; what is open and asked for then. */
    async function closedOpen(jid: string, act: (w: Awaited<ReturnType<typeof list>>) => Promise<void>) {
        const NEXT = 'mira@example.org';
        const w = await list([...ROWS.slice(0, 2), chat({ jid: NEXT, name: 'Mira', last_activity: 1, unread: 3 })]);
        expect(W()).toBeGreaterThan(720);
        void w.store.openChat(jid, ACC);
        await flush();
        expect(w.store.state.openChat).toBe(jid);
        w.transport.sent = [];
        const open = vi.spyOn(w.store, 'openChat');
        await act(w);
        await settle();
        await flush();
        expect(closes(w.transport)).toEqual([['chatlist', 'close', { acc: ACC, jid }]]);
        expect(w.store.state.openChat).toBe('');
        expect(open).not.toHaveBeenCalled();
        expect(w.store.state.chats.find((c) => c.jid === NEXT)!.unread).toBe(3);
        expect(JSON.stringify(w.transport.sent)).not.toContain(NEXT);
    }
    const fullSwipe = (root: ShadowRoot, jid: string) => drag(rowOf(root, jid), START_X(), START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 40)();

    it('the open chat swiped closed leaves an empty pane on a wide window: the next chat is neither opened nor read', async () => {
        await closedOpen('pavel@another.im', async ({ root }) => fullSwipe(root, 'pavel@another.im'));
    });

    it('so does a tap on its revealed Close', async () => {
        await closedOpen('pavel@another.im', async ({ el, root }) => {
            await revealRow(el, root, 'pavel@another.im');
            tap(buttonOf(root, 'pavel@another.im', 'close'), 200);
        });
    });

    it('and an open room swiped closed, once Leave and close is said yes to', async () => {
        await closedOpen('room@muc.another.im', async ({ root, store }) => {
            fullSwipe(root, 'room@muc.another.im');
            await flush();
            const d = store.ui.state.dialog;
            if (d?.type !== 'confirm') throw new Error('nothing asked');
            d.resolve(true);
        });
    });

    it('a full swipe flung back as the finger lifts closes nothing', async () => {
        const { el, root, transport } = await list();
        const row = rowOf(root, 'pavel@another.im');
        // A wide list: still past the tiles when let go.
        const far = START_X() + LIST_SLOP_PX + OPEN + FULL_EXTRA_PX + 240;
        drag(row, START_X(), far);
        for (let x = far - 30; x >= far - 150; x -= 30) pointer('pointermove', row, x);
        expect(liOf(root, 'pavel@another.im').hasAttribute('data-full')).toBe(true);
        pointer('pointerup', row, far - 150);
        await settle();
        await flush();
        await el.updateComplete;
        expect(closes(transport)).toEqual([]);
        expect(revealed(root)).toEqual([]);
    });

    it('a vertical drag is the scroll; a mouse drag switches no tab but opens a row from its start', async () => {
        const { el, root, transport, store } = await list();
        const row = rowOf(root, 'pavel@another.im');
        pointer('pointerdown', row, START_X(), 100);
        pointer('pointermove', row, START_X() + 4, 140);
        pointer('pointermove', row, W(), 150);
        pointer('pointerup', row, W(), 150);
        drag(row, END_X(), 10, { pointerType: 'mouse', button: 0 })();
        drag(row, MID_X(), END_X(), { pointerType: 'mouse', button: 0 })();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        expect(closes(transport)).toEqual([]);
        drag(row, START_X(), START_X() + OPEN + 20, { pointerType: 'mouse', button: 0 })();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
    });

    it('a diagonal drag, one that went up or down first, or a short flick reveals nothing', async () => {
        const { el, root } = await list();
        const row = rowOf(root, 'pavel@another.im');
        // 30 px right and 12 down when judged: under three times as wide as high.
        pointer('pointerdown', row, START_X(), 100);
        pointer('pointermove', row, START_X() + 30, 112);
        pointer('pointermove', row, START_X() + OPEN, 115);
        pointer('pointerup', row, START_X() + OPEN, 115);
        // 11 px down before any sideways move: the scroll's, all the way.
        pointer('pointerdown', row, START_X(), 100);
        pointer('pointermove', row, START_X() + 2, 111);
        pointer('pointermove', row, START_X() + OPEN, 111);
        pointer('pointerup', row, START_X() + OPEN, 111);
        // A quick flick of 70 px: under a quarter of the tiles past the slop.
        drag(row, START_X(), START_X() + 70, {}, 2)();
        await settle();
        await el.updateComplete;
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        // A clear one past 70 px stays.
        drag(row, START_X(), START_X() + LIST_SLOP_PX + SNAP_PX + 4, {}, 24)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
    });

    it('a room we are in asks first ("Leave and close…") from its Close; a No leaves it', async () => {
        const { el, root, transport, store } = await list();
        await revealRow(el, root, 'room@muc.another.im');
        const button = buttonOf(root, 'room@muc.another.im', 'close');
        expect(button.getAttribute('aria-label')).toBe('Leave and close…');
        tap(button, 200);
        await flush();
        const d = store.ui.state.dialog;
        expect(d?.type).toBe('confirm');
        if (d?.type === 'confirm') d.resolve(false);
        await flush();
        expect(closes(transport)).toEqual([]);
    });

    it('the self chat has no close, no pin and no mute (#140): no reveal, its start zone swipes the tab as the centre does', async () => {
        // Unread, so that every row is under the Unread tab too.
        const { el, root, store } = await list(ROWS.map((c) => ({ ...c, unread: 1 })));
        workspaces(store).select('tunread');
        await el.updateComplete;
        drag(rowOf(root, ACC), START_X(), START_X() + OPEN + 20)();
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        // With no tabs, nothing at all.
        document.body.replaceChildren();
        const one = await list(ROWS, []);
        drag(rowOf(one.root, ACC), START_X(), START_X() + OPEN + 20)();
        await settle();
        await one.el.updateComplete;
        expect(revealed(one.root)).toEqual([]);
        expect(words(one.root, ACC)).toEqual([]);
    });

    it("on Android, a drag from the left edge's band is the system's", async () => {
        vi.stubGlobal('AndroidShell', { pushStatus: () => '{}' });
        const { el, root } = await list();
        const row = rowOf(root, 'pavel@another.im');
        drag(row, 4, OPEN + 100);
        await el.updateComplete;
        expect(row.style.transform).toBe('');
    });
});

describe('a sideways swipe from anywhere but a row\'s start zone switches the workspace, Telegram\'s way: leftward the next, rightward the one before', () => {
    const active = (store: Store) => workspaces(store).current?.id;
    /** A swipe from the list's centre: leftward is the next tab, rightward the one before. */
    const NEXT = (el: Element) => drag(el, MID_X() + 80, MID_X() - W() * 0.35)();
    const BACK = (el: Element) => drag(el, MID_X() - 80, MID_X() + W() * 0.35)();

    it('on a row or between them: Chats, Unread, Groups, and no further; back the same way; the row is not touched', async () => {
        const { el, root, transport, store } = await list();
        expect(workspaces(store).enabled).toBe(true);
        const row = rowOf(root, 'pavel@another.im');
        NEXT(row);
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('tunread');
        expect(row.style.transform).toBe('');
        expect(revealed(root)).toEqual([]);
        expect(closes(transport)).toEqual([]);
        // The one in front is this device's: an installation setting.
        expect(transport.sent.some((f) => JSON.stringify((f as unknown[]).slice(0, 3)) === JSON.stringify(['setting', 'set', { key: 'tags_active', value: 'tunread' }]))).toBe(true);
        // The click the swipe may end with opens nothing.
        const opened: unknown[] = [];
        el.addEventListener('open-chat', (e) => opened.push((e as CustomEvent).detail));
        row.click();
        expect(opened).toEqual([]);
        // Under Unread no row is left: the swipe is the list's between them.
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        NEXT(scroller);
        await settle();
        expect(active(store)).toBe('tgroups');
        await el.updateComplete;
        // The last: no further, no wrapping round.
        NEXT(rowOf(root, 'room@muc.another.im'));
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('tgroups');
        expect(root.querySelector('.peek')).toBeNull();
        BACK(rowOf(root, 'room@muc.another.im'));
        await settle();
        expect(active(store)).toBe('tunread');
        BACK(scroller);
        await settle();
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
        // The first: nothing before it.
        BACK(scroller);
        await settle();
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
    });

    it("rightward from a row's start zone reveals instead; between the rows it is the tab still", async () => {
        // Unread, so that every row is under the Unread tab too.
        const { el, root, store } = await list(ROWS.map((c) => ({ ...c, unread: 1 })));
        workspaces(store).select('tunread');
        await el.updateComplete;
        drag(rowOf(root, 'pavel@another.im'), START_X(), START_X() + OPEN + 20)();
        await settle();
        await el.updateComplete;
        expect(active(store)).toBe('tunread');
        expect(revealed(root)).toEqual(['pavel@another.im']);
        root.querySelector('.scroll')!.dispatchEvent(new Event('scroll'));
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        drag(scroller, START_X(), START_X() + W() * 0.4)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
    });

    it('a short one, or one that turned back, switches nothing', async () => {
        const { root, store } = await list();
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        drag(scroller, MID_X(), MID_X() - 30)();
        await settle();
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
        // Out leftward, then back past where it began.
        pointer('pointerdown', scroller, MID_X());
        pointer('pointermove', scroller, MID_X() - 40);
        pointer('pointermove', scroller, MID_X() - W() * 0.3);
        pointer('pointermove', scroller, MID_X() + 40);
        pointer('pointerup', scroller, MID_X() + 40);
        await settle();
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
        NEXT(scroller);
        await settle();
        expect(active(store)).toBe('tunread');
    });

    /** A slow drag, 12 px every 30 ms (0.4 px/ms, never a fling), left down until `up` is called. */
    function slow(el: Element, x0: number, x1: number) {
        return drag(el, x0, x1, {}, Math.ceil(Math.abs(x1 - x0) / 12));
    }
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const shiftOf = (el: HTMLElement | null) => Number(/translate3d\((-?[\d.]+)px/.exec(el?.style.transform ?? '')?.[1] ?? NaN);
    const UNREAD_ROWS = [
        chat({ jid: 'pavel@another.im', name: 'Pavel', last_activity: 5 }),
        chat({ jid: 'mira@example.org', name: 'Mira', last_activity: 4, unread: 2 }),
        chat({ jid: 'room@muc.another.im', name: 'Room', groupchat: true, room_state: 'joined', last_activity: 3 }),
    ];
    /** Where a slow leftward swipe starts: right of the centre. */
    const FROM = () => MID_X() + 200;

    it("the list follows the finger with the next tab's page beside it, coming in from the side the finger left", async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        expect(root.querySelector('.peek')).toBeNull();
        const x0 = FROM();
        slow(scroller, x0, x0 - 100);
        await el.updateComplete;
        await frame();
        const peek = root.querySelector<HTMLElement>('.peek')!;
        // Unread's page: its rows (Mira alone), only to be seen.
        expect(peek.dataset.tab).toBe('tunread');
        expect([...peek.querySelectorAll('li')].map((li) => li.dataset.jid)).toEqual(['mira@example.org']);
        expect(peek.hasAttribute('inert')).toBe(true);
        expect(peek.getAttribute('aria-hidden')).toBe('true');
        expect(el.hasAttribute('data-tab-slide')).toBe(true);
        // Counted from where the drag was claimed: no jump by the slop.
        const at = -shiftOf(scroller);
        expect(at).toBeGreaterThan(100 - LIST_SLOP_PX - 13);
        expect(at).toBeLessThanOrEqual(100 - LIST_SLOP_PX + 13);
        expect(shiftOf(peek)).toBe(W() - at);
        expect(scroller.style.willChange).toBe('transform');
        // Further: both go on with it, the tab in front still Chats.
        for (let x = x0 - 112; x >= x0 - 220; x -= 12) pointer('pointermove', scroller, x);
        await frame();
        expect(-shiftOf(scroller)).toBeGreaterThan(at + 100);
        expect(shiftOf(peek)).toBe(shiftOf(scroller) + W());
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        // Dragged back past where it was claimed, the page stops at its place.
        for (let x = x0 - 200; x <= x0 + 100; x += 12) pointer('pointermove', scroller, x);
        await frame();
        expect(shiftOf(scroller)).toBe(0);
        pointer('pointerup', scroller, x0 + 100);
        await settle();
        await el.updateComplete;
        expect(root.querySelector('.peek')).toBeNull();
        expect(scroller.style.transform).toBe('');
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
    });

    it("rightward the tab before comes in from the left", async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        workspaces(store).select('tunread');
        await el.updateComplete;
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const up = slow(scroller, MID_X() - 200, MID_X() - 50);
        await el.updateComplete;
        await frame();
        const peek = root.querySelector<HTMLElement>('.peek')!;
        expect(peek.dataset.tab).toBe(DEFAULT_WORKSPACE);
        expect(shiftOf(scroller)).toBeGreaterThan(0);
        expect(shiftOf(peek)).toBe(shiftOf(scroller) - W());
        up();
        await settle();
        expect(workspaces(store).current?.id).toBe('tunread');
    });

    it('let go short of 35 % it glides back; past it, on to the next tab, slow or flung', async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const x0 = FROM();
        // 30 % of the width from the claim, slowly: back.
        slow(scroller, x0, x0 - LIST_SLOP_PX - W() * 0.3)();
        await frame();
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        // Mid glide the page is still out, going back.
        expect(root.querySelector('.peek')).not.toBeNull();
        await settle();
        await el.updateComplete;
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        expect(root.querySelector('.peek')).toBeNull();
        expect(scroller.style.transform).toBe('');
        // 40 %, slowly: on. The tab changes when the page is in.
        slow(scroller, x0, x0 - LIST_SLOP_PX - W() * 0.4)();
        await frame();
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        await settle();
        await el.updateComplete;
        expect(workspaces(store).current?.id).toBe('tunread');
        expect(root.querySelector('.peek')).toBeNull();
        expect(scroller.style.transform).toBe('');
        expect(scroller.style.willChange).toBe('');
        expect(el.hasAttribute('data-tab-slide')).toBe(false);
        expect([...root.querySelectorAll('.scroll li')].map((li) => (li as HTMLElement).dataset.jid)).toEqual(['mira@example.org']);
        // A short fling: on as well.
        drag(scroller, x0, x0 - LIST_SLOP_PX - 90, {}, 3)();
        await settle();
        await el.updateComplete;
        expect(workspaces(store).current?.id).toBe('tgroups');
    });

    it('a cancelled drag (the system took the touch) glides back', async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        slow(scroller, FROM(), FROM() - W() * 0.55);
        pointer('pointercancel', scroller, FROM() - W() * 0.55);
        await settle();
        await el.updateComplete;
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        expect(root.querySelector('.peek')).toBeNull();
    });

    it('right to left it is mirrored: rightward the next page comes in from the left as the list goes right', async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        document.documentElement.setAttribute('dir', 'rtl');
        onTestFinished(() => document.documentElement.removeAttribute('dir'));
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const x0 = MID_X() - 200;
        const up = slow(scroller, x0, x0 + 150);
        await el.updateComplete;
        await frame();
        const peek = root.querySelector<HTMLElement>('.peek')!;
        expect(peek.dataset.tab).toBe('tunread');
        expect(shiftOf(scroller)).toBeGreaterThan(0);
        expect(shiftOf(peek)).toBe(shiftOf(scroller) - W());
        up();
        await settle();
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
    });

    it('with reduced motion the pages still follow the finger (it is the finger, not an animation)', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q }));
        const { el, root, store } = await list(UNREAD_ROWS);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const up = slow(scroller, FROM(), FROM() - LIST_SLOP_PX - W() * 0.4);
        await el.updateComplete;
        await frame();
        expect(root.querySelector<HTMLElement>('.peek')?.dataset.tab).toBe('tunread');
        expect(shiftOf(scroller)).toBeLessThan(0);
        up();
        await settle();
        expect(workspaces(store).current?.id).toBe('tunread');
    });

    it('two fingers on a touchpad drag the pages as a finger does, and land on the next tab', async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        onTestFinished(() => {
            vi.useRealTimers();
        });
        let t = 0;
        const step = W() * 0.05;
        for (let i = 0; i < 12; i++) {
            const e = new WheelEvent('wheel', { deltaX: step, deltaY: 0, deltaMode: 0, cancelable: true, bubbles: true, composed: true });
            Object.defineProperty(e, 'timeStamp', { value: (t += 8) });
            scroller.dispatchEvent(e);
            vi.advanceTimersByTime(8);
        }
        await el.updateComplete;
        // A frame of the pager's, whichever clock draws it (well under the gesture's end).
        vi.advanceTimersByTime(20);
        await frame();
        expect(root.querySelector<HTMLElement>('.peek')?.dataset.tab).toBe('tunread');
        expect(shiftOf(scroller)).toBeLessThan(0);
        vi.advanceTimersByTime(500);
        vi.useRealTimers();
        await settle();
        expect(workspaces(store).current?.id).toBe('tunread');
    });

    it('a press just after the list scrolled starts no tab swipe nor reveal; a moment later it does', async () => {
        const { el, root, store } = await list(UNREAD_ROWS);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const scrolled = () => {
            const e = new Event('scroll');
            clock += 30;
            Object.defineProperty(e, 'timeStamp', { value: clock });
            scroller.dispatchEvent(e);
        };
        scrolled();
        drag(scroller, FROM(), FROM() - W() * 0.55, {}, 3)();
        scrolled();
        drag(rowOf(root, 'pavel@another.im'), START_X(), START_X() + OPEN + 20, {}, 3)();
        await settle();
        await el.updateComplete;
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
        expect(revealed(root)).toEqual([]);
        clock += SCROLL_REST_MS;
        drag(scroller, FROM(), FROM() - W() * 0.55, {}, 3)();
        await settle();
        expect(workspaces(store).current?.id).toBe('tunread');
    });

    it('a swipe on a revealed list puts the buttons away as it switches', async () => {
        const { el, root, store } = await list();
        await revealRow(el, root, 'pavel@another.im');
        NEXT(rowOf(root, ACC));
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual([]);
        expect(active(store)).toBe('tunread');
    });

    it('right to left, the start zone is the right: leftward from it on a row reveals, from the centre it is the next tab', async () => {
        const { el, root, store } = await list();
        document.documentElement.setAttribute('dir', 'rtl');
        onTestFinished(() => document.documentElement.removeAttribute('dir'));
        const from = W() - START_X();
        drag(rowOf(root, 'pavel@another.im'), from, from - OPEN - 20)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        root.querySelector('.scroll')!.dispatchEvent(new Event('scroll'));
        // Leftward from the first: nothing before it.
        drag(scroller, MID_X() + 80, MID_X() - W() * 0.35)();
        await settle();
        expect(active(store)).toBe(DEFAULT_WORKSPACE);
        drag(scroller, MID_X() - 80, MID_X() + W() * 0.35)();
        await settle();
        expect(active(store)).toBe('tunread');
    });

    it('with one account and no workspace but Default there are no tabs: from the centre nothing, from the start zone still a reveal', async () => {
        const { el, root, store } = await list(ROWS, []);
        await el.updateComplete;
        expect(workspaces(store).railShown).toBe(false);
        NEXT(rowOf(root, 'pavel@another.im'));
        BACK(rowOf(root, 'pavel@another.im'));
        await settle();
        await el.updateComplete;
        // Workspaces off: the account in front's chats, no workspace in front.
        expect(workspaces(store).current).toBeNull();
        expect(revealed(root)).toEqual([]);
        drag(rowOf(root, 'pavel@another.im'), START_X(), START_X() + OPEN + 20)();
        await settle();
        await el.updateComplete;
        expect(revealed(root)).toEqual(['pavel@another.im']);
    });
});

describe("with the groups' bar out, the swipe goes through its tabs: All, Groups, then the roster groups", () => {
    const GROUPED = [
        chat({ jid: 'pavel@another.im', name: 'Pavel', last_activity: 5, groups: ['Family'], unread: 1 }),
        chat({ jid: 'room@muc.another.im', name: 'Room', groupchat: true, room_state: 'joined', last_activity: 4, kind: 'muc' }),
        chat({ jid: 'mira@example.org', name: 'Mira', last_activity: 3, groups: ['Work'] }),
    ];

    it('All, Groups, Family, Work, and back to All; the workspace stays', async () => {
        const { el, root, store } = await list(GROUPED, WSS, true);
        const view = chatlistView(store);
        const rows = () => [...root.querySelectorAll<HTMLElement>('.scroll > ul.chats > li')].map((li) => li.dataset.jid);
        const tabs = () => [...root.querySelector('aim-group-bar')!.shadowRoot!.querySelectorAll<HTMLElement>('.tab')].map((b) => b.dataset.tab);
        await el.updateComplete;
        await root.querySelector('aim-group-bar')!.updateComplete;
        expect(tabs()).toEqual(['all', 'groups', 'g:Family', 'g:Work']);
        // A tab's count is a muted chat's counter itself (badge.ts), unmuted chats or not (the owner, 2026-12-14).
        const pill = root.querySelector('aim-group-bar')!.shadowRoot!.querySelector<HTMLElement>('.tab[data-tab="all"] .pill')!;
        expect(pill.className).toBe('badge pill badge--muted');
        expect(pill.textContent).toBe('1');
        const scroller = root.querySelector<HTMLElement>('.scroll')!;
        const step = async (back = false) => {
            if (back) drag(scroller, MID_X() - 80, MID_X() + W() * 0.35)();
            else drag(scroller, MID_X() + 80, MID_X() - W() * 0.35)();
            await settle();
            await el.updateComplete;
        };
        await step();
        expect(view.active(store.state.chats)).toBe('groups');
        expect(rows()).toEqual(['room@muc.another.im']);
        await step();
        expect(view.active(store.state.chats)).toBe('g:Family');
        expect(rows()).toEqual(['pavel@another.im']);
        await step();
        expect(view.active(store.state.chats)).toBe('g:Work');
        await step();
        expect(view.active(store.state.chats)).toBe('g:Work');
        for (let i = 0; i < 3; i++) await step(true);
        expect(view.active(store.state.chats)).toBe('all');
        expect(workspaces(store).current?.id).toBe(DEFAULT_WORKSPACE);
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
        const { el, root, store } = await list();
        store.settings.set(SHOW_SEARCH, '1');
        await el.updateComplete;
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
        const { el, root, store } = await list();
        store.settings.set(SHOW_SEARCH, '1');
        await el.updateComplete;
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

    it('empties the field; with Show search bar off it puts the row away too, on it leaves the row out', async () => {
        const { el, root, store } = await list();
        root.querySelector<HTMLButtonElement>('button.find')!.click();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input.search')!;
        input.value = 'pav';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('button.close-search')!.click();
        await el.updateComplete;
        expect(input.value).toBe('');
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(true);
        expect(backAtRoot(store)).toBe(true);
        store.settings.set(SHOW_SEARCH, '1');
        await el.updateComplete;
        input.value = 'pav';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('button.close-search')!.click();
        await el.updateComplete;
        expect(input.value).toBe('');
        expect(root.querySelector<HTMLElement>('.search-row')!.hidden).toBe(false);
    });
});
