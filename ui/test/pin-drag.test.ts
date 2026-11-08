// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { AimChatList } from '../src/views/chat-list.js';
import { pinDragMayStart, pinDragModifier, pinDropAt, type PinDragStart, type PinRow } from '../src/views/pin-drag.js';
import '../src/views/chat-list.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The user, 2026-11-08: "re-arrange pinned chats - at least on desktop -
 * using ctrl+drag/drop".
 */

const ACC = 'ann@another.im';

describe('pinDragModifier', () => {
    it('is Ctrl, and Cmd on macOS where Ctrl-click is the context menu', () => {
        expect(pinDragModifier({ ctrlKey: true, metaKey: false }, false)).toBe(true);
        expect(pinDragModifier({ ctrlKey: false, metaKey: true }, false)).toBe(false);
        expect(pinDragModifier({ ctrlKey: false, metaKey: false }, false)).toBe(false);
        expect(pinDragModifier({ ctrlKey: false, metaKey: true }, true)).toBe(true);
        expect(pinDragModifier({ ctrlKey: true, metaKey: false }, true)).toBe(false);
        expect(pinDragModifier({ ctrlKey: true, metaKey: true }, true)).toBe(false);
    });
});

describe('pinDragMayStart', () => {
    const base: PinDragStart = { pointerType: 'mouse', button: 0, ctrlKey: true, metaKey: false, pinned: 2, desktop: true, mac: false };
    it('starts on a pinned row pressed with the left button and the modifier, by mouse or pen', () => {
        expect(pinDragMayStart(base)).toBe(true);
        expect(pinDragMayStart({ ...base, pointerType: 'pen' })).toBe(true);
    });
    it('never without the modifier, by touch, with another button, on a row not pinned, or off the desktop layout', () => {
        expect(pinDragMayStart({ ...base, ctrlKey: false })).toBe(false);
        expect(pinDragMayStart({ ...base, pointerType: 'touch' })).toBe(false);
        expect(pinDragMayStart({ ...base, button: 2 })).toBe(false);
        expect(pinDragMayStart({ ...base, pinned: 0 })).toBe(false);
        expect(pinDragMayStart({ ...base, desktop: false })).toBe(false);
        expect(pinDragMayStart({ ...base, mac: true })).toBe(false);
        expect(pinDragMayStart({ ...base, mac: true, ctrlKey: false, metaKey: true })).toBe(true);
    });
});

describe('pinDropAt', () => {
    // Four pinned rows 60px tall from y=100; places skip 3 (a chat pinned on another device with no row here).
    const rows: PinRow[] = [
        { key: 'a', jid: 'a', pinned: 1, top: 100, bottom: 160 },
        { key: 'b', jid: 'b', pinned: 2, top: 160, bottom: 220 },
        { key: 'c', jid: 'c', pinned: 4, top: 220, bottom: 280 },
        { key: 'd', jid: 'd', pinned: 5, top: 280, bottom: 340 },
    ];
    it('moving up takes the place of the row it goes in front of', () => {
        expect(pinDropAt(rows, 'd', 110)).toEqual({ key: 'a', edge: 'before', place: 1 });
        expect(pinDropAt(rows, 'd', 200)).toEqual({ key: 'c', edge: 'before', place: 4 });
        expect(pinDropAt(rows, 'c', 170)).toEqual({ key: 'b', edge: 'before', place: 2 });
    });
    it('moving down takes the place of the row it goes after', () => {
        expect(pinDropAt(rows, 'a', 250)).toEqual({ key: 'd', edge: 'before', place: 4 });
        expect(pinDropAt(rows, 'a', 330)).toEqual({ key: 'd', edge: 'after', place: 5 });
        expect(pinDropAt(rows, 'b', 335)).toEqual({ key: 'd', edge: 'after', place: 5 });
    });
    it('is nothing where the row already stands, outside the run, for a row not in it, or with nothing to move among', () => {
        expect(pinDropAt(rows, 'b', 150)).toBeNull();
        expect(pinDropAt(rows, 'b', 210)).toBeNull();
        expect(pinDropAt(rows, 'a', 99)).toBeNull();
        expect(pinDropAt(rows, 'a', 341)).toBeNull();
        expect(pinDropAt(rows, 'x', 200)).toBeNull();
        expect(pinDropAt(rows.slice(0, 1), 'a', 110)).toBeNull();
    });
});

function chat(over: Partial<ChatEntry> & Pick<ChatEntry, 'jid'>): ChatEntry {
    return { groupchat: false, autojoin: false, last_activity: 1, unread: 0, unread_mentions: 0, approved: true, groups: [], ...over };
}

const ROWS = [
    chat({ jid: 'pavel@another.im', name: 'Pavel', pinned: 1, last_activity: 5 }),
    chat({ jid: 'mira@another.im', name: 'Mira', pinned: 2, last_activity: 4 }),
    chat({ jid: 'reed@another.im', name: 'Reed', pinned: 3, last_activity: 3 }),
    chat({ jid: 'olev@another.im', name: 'Olev', last_activity: 2 }),
];

async function list(chats: ChatEntry[] = ROWS) {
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
    const el = document.createElement('aim-chat-list') as AimChatList;
    el.store = store;
    el.acc = ACC;
    el.chats = store.state.chats;
    document.body.appendChild(el);
    await el.updateComplete;
    return { el, store, transport, root: el.shadowRoot! };
}

/** Each row 60px tall from the top of the list, in the order drawn. */
function laidOut(root: ShadowRoot) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const lis = [...root.querySelectorAll('ul.chats > li')];
        const i = lis.indexOf(this as HTMLLIElement);
        const top = i < 0 ? 0 : i * 60;
        return { top, bottom: top + 60, left: 0, right: 300, width: 300, height: i < 0 ? 0 : 60, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
}

const rowOf = (root: ShadowRoot, jid: string) => root.querySelector<HTMLButtonElement>(`li[data-jid="${jid}"] button.row`)!;
const moves = (transport: { sent: unknown[] }) => transport.sent.filter((f) => (f as unknown[])[0] === 'chatlist' && (f as unknown[])[1] === 'move').map((f) => (f as unknown[])[2]);
const opens: Array<{ acc: string; jid: string }> = [];
document.addEventListener('open-chat', (e) => opens.push((e as CustomEvent).detail));

function pointer(type: string, el: Element, y: number, over: PointerEventInit = {}) {
    el.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, clientX: 100, clientY: y, ctrlKey: true, bubbles: true, composed: true, ...over }));
}

/** A press on `row` at y0 dragged to y1 in steps; returns the release. */
function drag(row: Element, y0: number, y1: number, over: PointerEventInit = {}) {
    pointer('pointerdown', row, y0, over);
    for (let i = 1; i <= 4; i++) pointer('pointermove', row, y0 + ((y1 - y0) * i) / 4, over);
    return () => {
        pointer('pointerup', row, y1, over);
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, ctrlKey: !!over.ctrlKey }));
    };
}

beforeEach(() => {
    opens.length = 0;
    vi.stubGlobal('innerWidth', 1100);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the chat list: Ctrl+drag of a pinned row', () => {
    it('marks the pinned rows of the list with their place and account', async () => {
        const { root } = await list();
        const places = [...root.querySelectorAll<HTMLElement>('ul.chats > li')].map((li) => [li.dataset.jid, li.dataset.place ?? '', li.dataset.acc ?? '']);
        expect(places).toEqual([
            ['pavel@another.im', '1', ACC],
            ['mira@another.im', '2', ACC],
            ['reed@another.im', '3', ACC],
            ['olev@another.im', '', ''],
        ]);
    });

    it('draws the line where it lands and, let go, moves it there; the click of the release opens nothing', async () => {
        const { el, root, transport } = await list();
        laidOut(root);
        const reed = rowOf(root, 'reed@another.im');
        const release = drag(reed, 150, 20);
        await el.updateComplete;
        expect(root.querySelector('li[data-jid="reed@another.im"]')!.classList.contains('pin-dragging')).toBe(true);
        expect(root.querySelector('li[data-jid="pavel@another.im"]')!.classList.contains('pin-drop-before')).toBe(true);
        release();
        await el.updateComplete;
        expect(moves(transport)).toEqual([{ acc: ACC, jid: 'reed@another.im', place: 1 }]);
        expect(root.querySelector('.pin-dragging, .pin-drop-before, .pin-drop-after')).toBeNull();
        expect(opens).toEqual([]);
    });

    it('moves down to the foot of the run, the line after its last row', async () => {
        const { el, root, transport } = await list();
        laidOut(root);
        const release = drag(rowOf(root, 'pavel@another.im'), 30, 175);
        await el.updateComplete;
        expect(root.querySelector('li[data-jid="reed@another.im"]')!.classList.contains('pin-drop-after')).toBe(true);
        release();
        expect(moves(transport)).toEqual([{ acc: ACC, jid: 'pavel@another.im', place: 3 }]);
    });

    it('without the modifier a press and drag moves nothing and the click opens the chat as ever', async () => {
        const { el, root, transport } = await list();
        laidOut(root);
        drag(rowOf(root, 'reed@another.im'), 150, 20, { ctrlKey: false })();
        await el.updateComplete;
        expect(root.querySelector('.pin-dragging')).toBeNull();
        expect(moves(transport)).toEqual([]);
        expect(opens).toEqual([{ acc: ACC, jid: 'reed@another.im' }]);
    });

    it('a Ctrl-click that does not move still opens the chat', async () => {
        const { root, transport } = await list();
        laidOut(root);
        drag(rowOf(root, 'mira@another.im'), 90, 91)();
        expect(moves(transport)).toEqual([]);
        expect(opens).toEqual([{ acc: ACC, jid: 'mira@another.im' }]);
    });

    it('refuses a row that is not pinned, and a drop onto one', async () => {
        const { el, root, transport } = await list();
        laidOut(root);
        drag(rowOf(root, 'olev@another.im'), 210, 20)();
        await el.updateComplete;
        expect(moves(transport)).toEqual([]);
        const release = drag(rowOf(root, 'pavel@another.im'), 30, 215);
        await el.updateComplete;
        expect(root.querySelector('.pin-drop-before, .pin-drop-after')).toBeNull();
        release();
        expect(moves(transport)).toEqual([]);
        expect(opens.filter((o) => o.jid === 'pavel@another.im')).toEqual([]);
    });

    it('Esc calls it off: no line, no move, and its release opens nothing', async () => {
        const { el, root, transport } = await list();
        laidOut(root);
        const release = drag(rowOf(root, 'reed@another.im'), 150, 20);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await el.updateComplete;
        expect(root.querySelector('.pin-dragging, .pin-drop-before')).toBeNull();
        release();
        expect(moves(transport)).toEqual([]);
        expect(opens).toEqual([]);
    });

    it('never by touch, nor on a phone-wide list', async () => {
        const { el, root, transport } = await list();
        laidOut(root);
        drag(rowOf(root, 'reed@another.im'), 150, 20, { pointerType: 'touch' })();
        vi.stubGlobal('innerWidth', 380);
        drag(rowOf(root, 'reed@another.im'), 150, 20)();
        await el.updateComplete;
        expect(root.querySelector('.pin-dragging')).toBeNull();
        expect(moves(transport)).toEqual([]);
    });

    it("stays within its own account's pinned rows", async () => {
        const { root, transport } = await list();
        laidOut(root);
        // Reed's row as another account's would be drawn (a list of several accounts' rows).
        root.querySelector<HTMLElement>('li[data-jid="reed@another.im"]')!.dataset.acc = 'bob@example.org';
        drag(rowOf(root, 'pavel@another.im'), 30, 150)();
        expect(moves(transport)).toEqual([]);
        drag(rowOf(root, 'pavel@another.im'), 30, 110)();
        expect(moves(transport)).toEqual([{ acc: ACC, jid: 'pavel@another.im', place: 2 }]);
    });
});
