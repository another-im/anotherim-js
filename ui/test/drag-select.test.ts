// @vitest-environment happy-dom
import { keyOf } from '../src/protocol/message-key.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Selection, selection } from '../src/state/selection.js';
import type { Store } from '../src/state/store.js';
import { Store as RealStore } from '../src/state/store.js';
import { DragSelect, EDGE_PX, EDGE_SPEED_PX, EDGE_TICK_MS, pressIsOwn } from '../src/views/drag-select.js';
import { dispatchShortcut } from '../src/views/shortcuts.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * Picking messages by sweeping over them (the user: "we need a way to
 * select messages, ideally if we just hold left mouse button and scroll"):
 * the run logic in Selection, the sweep in drag-select.ts on a feed of
 * fixed 50px rows, and the long press of a real row in the chat page.
 */

const PAVEL = 'pavel@another.im';

function msg(ts: number, over: Partial<Message> = {}): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `m${ts}` },
        ...over,
    };
}

function fakeStore(): Store {
    return { state: { openChat: '' }, subscribe: () => () => {} } as unknown as Store;
}

const picked = (sel: Selection) => sel.rows.map((m) => m.timestamp);

// -- the run ------------------------------------------------------------------

describe('Selection runs', () => {
    const list = [1, 2, 3, 4, 5, 6].map((ts) => msg(ts));

    it('runs from the anchor to the row named, both ways, and shrinks when it comes back', () => {
        const sel = new Selection(fakeStore());
        sel.beginRange(list[2]!);
        expect(sel.anchor).toBe('@3');
        sel.extend(list, '@5');
        expect(picked(sel)).toEqual([3, 4, 5]);
        sel.extend(list, '@4');
        expect(picked(sel)).toEqual([3, 4]);
        sel.extend(list, '@1');
        expect(picked(sel)).toEqual([1, 2, 3]);
        sel.extend(list, '@3');
        expect(picked(sel)).toEqual([3]);
    });

    it('keeps what Ctrl-click picked before the anchor, and Shift-click runs from the last one so picked', () => {
        const sel = new Selection(fakeStore());
        sel.toggle(list[0]!); // Ctrl-click 1
        sel.toggle(list[3]!); // Ctrl-click 4: the anchor
        sel.extend(list, '@6'); // Shift-click 6
        expect(picked(sel)).toEqual([1, 4, 5, 6]);
        sel.extend(list, '@5'); // Shift-click 5 instead: the run is replaced, 1 stays
        expect(picked(sel)).toEqual([1, 4, 5]);
        sel.toggle(list[4]!); // Ctrl-click 5 off: it becomes the anchor
        expect(picked(sel)).toEqual([1, 4]);
        sel.extend(list, '@6');
        expect(picked(sel)).toEqual([1, 4, 5, 6]);
    });

    it('picks the one message on a first Shift-click, passes over calls, and forgets the anchor on clear', () => {
        const withCall = [msg(1), msg(2, { content: { type: 'call' } as never }), msg(3)];
        const sel = new Selection(fakeStore());
        sel.extend(withCall, '@1');
        expect(picked(sel)).toEqual([1]);
        sel.extend(withCall, '@3');
        expect(picked(sel)).toEqual([1, 3]);
        sel.clear();
        expect(sel.anchor).toBe('');
        expect(sel.count).toBe(0);
    });

    it('keeps rows of the run the window paged away while they are still inside it', () => {
        const sel = new Selection(fakeStore());
        sel.beginRange(list[5]!);
        sel.extend(list, '@2');
        expect(picked(sel)).toEqual([2, 3, 4, 5, 6]);
        // Older rows land and the newest leave the window.
        const paged = [msg(-2), msg(-1), ...list.slice(0, 3)];
        sel.extend(paged, '@-1');
        expect(picked(sel)).toEqual([-1, 1, 2, 3, 4, 5, 6]);
        sel.extend(paged, '@3');
        expect(picked(sel)).toEqual([3, 4, 5, 6]);
    });

    it('notifies only when the picked set changes', () => {
        const sel = new Selection(fakeStore());
        let n = 0;
        sel.subscribe(() => n++);
        sel.beginRange(list[0]!);
        sel.extend(list, '@2');
        sel.extend(list, '@2');
        expect(n).toBe(2);
    });
});

// -- the sweep ------------------------------------------------------------------

const ROW = 50;
const VIEW = 400;

/** A feed of 50px rows in a 400px viewport, laid out by hand: happy-dom lays nothing out. */
function feed(n: number) {
    let messages = Array.from({ length: n }, (_, i) => msg(i + 1));
    const scroller = document.createElement('div');
    let top = 0;
    Object.defineProperty(scroller, 'scrollTop', {
        get: () => top,
        set: (v: number) => (top = Math.max(0, Math.min(v, messages.length * ROW - VIEW))),
        configurable: true,
    });
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: VIEW, height: VIEW, left: 0, right: 300, width: 300 }) as DOMRect;
    const draw = () => {
        scroller.replaceChildren();
        messages.forEach((m, i) => {
            const row = document.createElement('aim-message-row') as HTMLElement;
            row.dataset.ts = String(m.timestamp);
            row.dataset.key = keyOf(m);
            row.getBoundingClientRect = () => ({ top: i * ROW - top, bottom: (i + 1) * ROW - top, height: ROW }) as DOMRect;
            const bubble = document.createElement('div');
            bubble.className = 'bubble';
            const body = document.createElement('span');
            body.className = 'body';
            body.textContent = m.content?.body ?? '';
            const link = document.createElement('a');
            link.textContent = 'link';
            bubble.append(body, link);
            row.append(bubble);
            scroller.append(row);
        });
    };
    draw();
    document.body.append(scroller);
    const sel = new Selection(fakeStore());
    const menus: Array<[string, number, number]> = [];
    let sweeping = false;
    const ds = new DragSelect({
        scroller,
        get messages() {
            return messages;
        },
        selection: sel,
        openMenu: (key, x, y) => menus.push([key, x, y]),
        sweeping: (on) => (sweeping = on),
    });
    scroller.addEventListener('pointerdown', ds.down);
    scroller.addEventListener('message-press', ds.press as EventListener);
    scroller.addEventListener('click', ds.click, { capture: true });
    const body = (ts: number) => scroller.querySelector(`[data-ts="${ts}"] .body`)!;
    /** Older rows land above, the viewport kept where it was, as chat-view's #settle does. */
    const prepend = (older: Message[]) => {
        messages = [...older, ...messages];
        top += older.length * ROW;
        draw();
    };
    return {
        scroller,
        sel,
        ds,
        menus,
        get messages() {
            return messages;
        },
        body,
        prepend,
        get sweeping() {
            return sweeping;
        },
        done: () => {
            ds.cancel();
            scroller.remove();
        },
    };
}

function pointer(target: EventTarget, type: string, y: number, init: PointerEventInit = {}) {
    const e = new PointerEvent(type, {
        pointerType: 'mouse',
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: y,
        bubbles: true,
        composed: true,
        cancelable: true,
        ...init,
    });
    target.dispatchEvent(e);
    return e;
}

/** A row's y on screen, mid-row. */
const yOf = (index: number, scrollTop = 0) => index * ROW + ROW / 2 - scrollTop;

describe('sweeping with a mouse', () => {
    let f: ReturnType<typeof feed>;
    afterEach(() => {
        f.done();
        vi.useRealTimers();
    });

    it('leaves a drag inside one bubble to the text selection, and picks rows once it reaches another', () => {
        f = feed(20);
        const clear = vi.spyOn(window.getSelection()!, 'removeAllRanges');
        const down = pointer(f.body(2), 'pointerdown', yOf(1) - 10);
        expect(down.defaultPrevented).toBe(false);
        pointer(window, 'pointermove', yOf(1) + 10);
        expect(f.sel.count).toBe(0);
        expect(f.ds.sweepingRows).toBe(false);
        expect(f.sweeping).toBe(false);
        expect(clear).not.toHaveBeenCalled();
        pointer(window, 'pointerup', yOf(1) + 10);
        expect(f.ds.active).toBe(false);
        expect(f.sel.count).toBe(0);
    });

    it('picks every row the pointer passes, gives them back when it returns, and swallows the click after', () => {
        f = feed(20);
        pointer(f.body(2), 'pointerdown', yOf(1));
        pointer(window, 'pointermove', yOf(2));
        expect(f.ds.sweepingRows).toBe(true);
        expect(f.sweeping).toBe(true);
        expect(picked(f.sel)).toEqual([2, 3]);
        pointer(window, 'pointermove', yOf(5));
        expect(picked(f.sel)).toEqual([2, 3, 4, 5, 6]);
        pointer(window, 'pointermove', yOf(3));
        expect(picked(f.sel)).toEqual([2, 3, 4]);
        // Back past the anchor: the run turns round.
        pointer(window, 'pointermove', yOf(0));
        expect(picked(f.sel)).toEqual([1, 2]);
        pointer(window, 'pointermove', yOf(1));
        pointer(window, 'pointerup', yOf(1));
        expect(f.sweeping).toBe(false);
        expect(picked(f.sel)).toEqual([2]);
        // The click the engine sends on the row it ended on is not a tap that toggles it.
        const tapped = vi.fn();
        f.body(2).addEventListener('click', tapped);
        f.body(2).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
        expect(tapped).not.toHaveBeenCalled();
        f.body(2).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
        expect(tapped).toHaveBeenCalledTimes(1);
    });

    it('does not begin on a link, a right button or a touch', () => {
        f = feed(20);
        pointer(f.scroller.querySelector('[data-ts="2"] a')!, 'pointerdown', yOf(1));
        expect(f.ds.active).toBe(false);
        pointer(f.body(2), 'pointerdown', yOf(1), { button: 2 });
        expect(f.ds.active).toBe(false);
        pointer(f.body(2), 'pointerdown', yOf(1), { pointerType: 'touch' });
        expect(f.ds.active).toBe(false);
        expect(pressIsOwn([document.createElement('button')])).toBe(true);
        const chips = document.createElement('div');
        chips.className = 'reactions';
        expect(pressIsOwn([document.createElement('span'), chips])).toBe(true);
        expect(pressIsOwn([document.createElement('video')])).toBe(true);
        expect(pressIsOwn([document.createElement('span'), document.createElement('aim-message-row')])).toBe(false);
    });

    it('toggles one row on Ctrl-click and Cmd-click, and picks the run on Shift-click', () => {
        f = feed(20);
        expect(pointer(f.body(3), 'pointerdown', yOf(2), { ctrlKey: true }).defaultPrevented).toBe(true);
        expect(f.ds.active).toBe(false);
        expect(picked(f.sel)).toEqual([3]);
        pointer(f.body(6), 'pointerdown', yOf(5), { shiftKey: true });
        expect(picked(f.sel)).toEqual([3, 4, 5, 6]);
        pointer(f.body(9), 'pointerdown', yOf(8), { metaKey: true });
        expect(picked(f.sel)).toEqual([3, 4, 5, 6, 9]);
        pointer(f.body(9), 'pointerdown', yOf(8), { ctrlKey: true });
        expect(picked(f.sel)).toEqual([3, 4, 5, 6]);
        // The mousedown after a taken press starts no text selection.
        const md = new MouseEvent('mousedown', { cancelable: true });
        pointer(f.body(4), 'pointerdown', yOf(3), { ctrlKey: true });
        f.ds.mousedown(md);
        expect(md.defaultPrevented).toBe(true);
    });

    it('scrolls in the edge band, faster the deeper, and the run follows', () => {
        vi.useFakeTimers();
        f = feed(40);
        pointer(f.body(4), 'pointerdown', yOf(3));
        pointer(window, 'pointermove', yOf(5));
        expect(f.ds.edgeSpeed).toBe(0);
        pointer(window, 'pointermove', VIEW - EDGE_PX / 4);
        const shallow = f.ds.edgeSpeed;
        pointer(window, 'pointermove', VIEW - 1);
        const deep = f.ds.edgeSpeed;
        expect(shallow).toBeGreaterThan(0);
        expect(deep).toBeGreaterThan(shallow);
        // Below the feed altogether: full speed.
        pointer(window, 'pointermove', VIEW + 80);
        expect(f.ds.edgeSpeed).toBe(EDGE_SPEED_PX);
        vi.advanceTimersByTime(EDGE_TICK_MS * 10);
        expect(f.scroller.scrollTop).toBe(EDGE_SPEED_PX * 10);
        // The last visible row is the run's end: rows 4 .. the one at the bottom.
        const last = Number(f.ds.rowAt(VIEW - 1).slice(1));
        expect(last).toBe(Math.floor((VIEW - 1 + f.scroller.scrollTop) / ROW) + 1);
        expect(picked(f.sel)).toEqual(Array.from({ length: last - 3 }, (_, i) => i + 4));
        // Out of the band: it stops.
        pointer(window, 'pointermove', VIEW / 2);
        const at = f.scroller.scrollTop;
        vi.advanceTimersByTime(EDGE_TICK_MS * 10);
        expect(f.scroller.scrollTop).toBe(at);
        pointer(window, 'pointerup', VIEW / 2);
        vi.advanceTimersByTime(EDGE_TICK_MS * 10);
        expect(f.ds.edgeSpeed).toBe(0);
    });

    it('follows the wheel while the button is held, and older rows landing above while scrolling up', () => {
        vi.useFakeTimers();
        f = feed(20);
        f.scroller.scrollTop = 300;
        pointer(f.body(12), 'pointerdown', yOf(11, 300));
        pointer(window, 'pointermove', yOf(10, 300));
        expect(picked(f.sel)).toEqual([11, 12]);
        // The wheel scrolls the feed up a row; the pointer has not moved.
        f.scroller.scrollTop = 250;
        f.scroller.dispatchEvent(new Event('scroll'));
        expect(picked(f.sel)).toEqual([10, 11, 12]);
        // Into the top band: scrolling up to the oldest row, and a page lands above.
        pointer(window, 'pointermove', 0);
        expect(f.ds.edgeSpeed).toBe(-EDGE_SPEED_PX);
        vi.advanceTimersByTime(EDGE_TICK_MS * 20);
        expect(f.scroller.scrollTop).toBe(0);
        expect(picked(f.sel)[0]).toBe(1);
        f.prepend([msg(-2), msg(-1), msg(0)]);
        expect(f.scroller.scrollTop).toBe(3 * ROW);
        vi.advanceTimersByTime(EDGE_TICK_MS * 20);
        expect(f.scroller.scrollTop).toBe(0);
        expect(picked(f.sel)).toEqual([-2, -1, 0, ...Array.from({ length: 12 }, (_, i) => i + 1)]);
        pointer(window, 'pointerup', 0);
    });

    it('stops on Esc', () => {
        vi.useFakeTimers();
        f = feed(20);
        pointer(f.body(2), 'pointerdown', yOf(1));
        pointer(window, 'pointermove', VIEW - 1);
        expect(f.ds.edgeSpeed).toBeGreaterThan(0);
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        expect(f.ds.active).toBe(false);
        expect(f.sweeping).toBe(false);
        const at = f.scroller.scrollTop;
        vi.advanceTimersByTime(EDGE_TICK_MS * 10);
        expect(f.scroller.scrollTop).toBe(at);
    });
});

describe('the long press of a finger', () => {
    let f: ReturnType<typeof feed>;
    afterEach(() => {
        f.done();
        vi.useRealTimers();
    });

    const press = (ts: number, y: number) => {
        const e = new CustomEvent('message-press', {
            detail: { key: `@${ts}`, x: 100, y, pointerId: 7 },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        f.body(ts).dispatchEvent(e);
        return e;
    };
    const finger = (type: string, y: number) => pointer(window, type, y, { pointerType: 'touch', pointerId: 7 });

    // The user, 2026-10-30: "not possible to open context menu (because of selects)".
    it('opens the message menu at once and picks nothing', () => {
        f = feed(20);
        expect(press(3, yOf(2)).defaultPrevented).toBe(true);
        expect(f.menus).toEqual([['@3', 100, yOf(2)]]);
        expect(picked(f.sel)).toEqual([]);
        expect(f.ds.active).toBe(false);
        finger('pointerup', yOf(2));
        expect(f.menus).toHaveLength(1);
        expect(picked(f.sel)).toEqual([]);
    });

    it('opens the menu in selection mode too, for the message pressed, and leaves the selection as it was', () => {
        f = feed(20);
        f.sel.toggle(f.messages[2]!);
        f.sel.toggle(f.messages[4]!);
        expect(press(8, yOf(7)).defaultPrevented).toBe(true);
        expect(f.menus).toEqual([['@8', 100, yOf(7)]]);
        finger('pointerup', yOf(7));
        expect(picked(f.sel)).toEqual([3, 5]);
        // On a picked one alike: its menu, still picked.
        press(3, yOf(2));
        finger('pointerup', yOf(2));
        expect(f.menus).toHaveLength(2);
        expect(picked(f.sel)).toEqual([3, 5]);
    });

    it('is no sweep: a finger moving on after it picks no rows and the feed scrolls under it as ever', () => {
        f = feed(40);
        press(3, yOf(2));
        const tm = new Event('touchmove', { cancelable: true });
        f.scroller.dispatchEvent(tm);
        expect(tm.defaultPrevented).toBe(false);
        finger('pointermove', yOf(6));
        finger('pointerup', yOf(6));
        expect(picked(f.sel)).toEqual([]);
        expect(f.sweeping).toBe(false);
    });

    it('swallows the click of a release that comes long after the menu opened, so a tap in selection mode does not unpick', () => {
        vi.useFakeTimers();
        f = feed(20);
        f.sel.toggle(f.messages[2]!);
        press(3, yOf(2));
        expect(f.menus).toHaveLength(1);
        // The finger rests on the open menu well past any timer.
        vi.advanceTimersByTime(2000);
        const early = new MouseEvent('click', { bubbles: true, cancelable: true });
        finger('pointerup', yOf(2));
        f.body(3).dispatchEvent(early);
        expect(early.defaultPrevented).toBe(true);
        // Once: the next tap is a tap.
        vi.advanceTimersByTime(1000);
        const tap = new MouseEvent('click', { bubbles: true, cancelable: true });
        f.body(3).dispatchEvent(tap);
        expect(tap.defaultPrevented).toBe(false);
    });

    it('leaves a row no selection takes to the row: an unreadable pill opens its own menu', () => {
        f = feed(5);
        f.messages[2] = msg(3, { content: { type: 'unreadable', body: '' } as unknown as Message['content'] });
        expect(press(3, yOf(2)).defaultPrevented).toBe(false);
        expect(f.menus).toEqual([]);
        expect(picked(f.sel)).toEqual([]);
    });
});

// -- the real row and the chat page ------------------------------------------------

describe('the long press of a row', () => {
    afterEach(() => vi.useRealTimers());

    it('is offered as message-press first, and opens the menu at once only when nobody takes it', async () => {
        vi.useFakeTimers();
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.append(el);
        el.message = msg(9);
        await el.updateComplete;
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        const menus: unknown[] = [];
        el.addEventListener('message-menu', (e) => menus.push((e as CustomEvent).detail));
        const t = (type: string) => pointer(bubble, type, 100, { pointerType: 'touch', pointerId: 7 });
        t('pointerdown');
        vi.advanceTimersByTime(600);
        t('pointerup');
        expect(menus).toEqual([{ key: '@9', x: 100, y: 100, long: true }]);
        menus.length = 0;
        const taken = (e: Event) => e.preventDefault();
        el.addEventListener('message-press', taken);
        t('pointerdown');
        // The engine's own long-press contextmenu, while the finger is down, is not the menu.
        bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(600);
        t('pointerup');
        expect(menus).toEqual([]);
        el.remove();
    });
});

describe('the long press of a row, with the caret in a field', () => {
    afterEach(() => vi.useRealTimers());

    // The engine's long press (its contextmenu) raises the keyboard when the
    // focused field holds text, before the menu comes; the field lets go of
    // the caret there, so the keyboard is not brought up under the menu.
    it('takes the caret out of the field at the engine’s long-press event', async () => {
        vi.useFakeTimers();
        const field = document.createElement('textarea');
        field.value = 'a draft';
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.append(field, el);
        el.message = msg(9);
        await el.updateComplete;
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        field.focus();
        expect(document.activeElement).toBe(field);
        // A mouse's right click leaves the field alone.
        bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(document.activeElement).toBe(field);
        pointer(bubble, 'pointerdown', 100, { pointerType: 'touch', pointerId: 7 });
        bubble.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        expect(document.activeElement).not.toBe(field);
        vi.advanceTimersByTime(600);
        pointer(bubble, 'pointerup', 100, { pointerType: 'touch', pointerId: 7 });
        el.remove();
        field.remove();
    });
});

describe('in the chat page', () => {
    it('sweeps by mouse, Esc clears, and a long press opens the menu, whose Select starts selection mode', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new RealStore(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
        };
        view.store = store;
        draw();
        const off = store.subscribe(draw);
        document.body.append(view);
        await view.updateComplete;
        const rows = [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
        await Promise.all(rows.map((r) => r.updateComplete));
        expect(rows.length).toBeGreaterThan(2);
        expect(HISTORY[PAVEL]![0]!.timestamp).toBe(rows[0]!.message!.timestamp);
        // Every row of the feed laid out in order, a call's line too; the first three are messages.
        const all = [...view.shadowRoot!.querySelectorAll<HTMLElement>('[data-ts]')];
        expect(all.slice(0, 3)).toEqual(rows.slice(0, 3));
        all.forEach((r, i) => {
            r.getBoundingClientRect = () => ({ top: i * ROW, bottom: (i + 1) * ROW, height: ROW }) as DOMRect;
        });
        const sc = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
        sc.getBoundingClientRect = () => ({ top: 0, bottom: 1000, height: 1000 }) as DOMRect;
        const bubble = (i: number) => rows[i]!.shadowRoot!.querySelector('.bubble')!;
        const ts = (i: number) => rows[i]!.message!.timestamp;

        // The mouse: from the first row to the third.
        pointer(bubble(0), 'pointerdown', yOf(0));
        pointer(window, 'pointermove', yOf(2));
        expect(view.hasAttribute('sweeping')).toBe(true);
        pointer(window, 'pointerup', yOf(2));
        expect(view.hasAttribute('sweeping')).toBe(false);
        expect(picked(selection(store))).toEqual([ts(0), ts(1), ts(2)]);
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('header .count')?.textContent).toBe('3 selected');
        expect(rows[1]!.hasAttribute('selected')).toBe(true);

        // Esc: the shell's shortcut clears it.
        const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        expect(dispatchShortcut(esc, store)).toBe(true);
        expect(selection(store).count).toBe(0);

        // A finger's long press: the message's menu at once, with its reactions and Select; nothing picked, so no
        // Select text yet (it is offered once the message is picked, the user, 2026-10-31).
        const press = new CustomEvent('message-press', {
            detail: { key: keyOf(rows[1]!.message), x: 30, y: yOf(1), pointerId: 7 },
            bubbles: true,
            composed: true,
            cancelable: true,
        });
        bubble(1).dispatchEvent(press);
        expect(press.defaultPrevented).toBe(true);
        const menu = store.ui.state.menu!;
        expect(menu).toBeTruthy();
        expect(menu.quick).toBeTruthy();
        const labels = menu.items.map((i) => i.label);
        expect(labels).toContain('Select');
        expect(labels).not.toContain('Select text');
        pointer(window, 'pointerup', yOf(1), { pointerType: 'touch', pointerId: 7 });
        expect(store.ui.state.menu).toBeTruthy();
        expect(selection(store).count).toBe(0);
        // Select: selection mode, with that message picked.
        menu.items.find((i) => i.label === 'Select')!.run();
        store.ui.closeMenu();
        expect(picked(selection(store))).toEqual([ts(1)]);
        // In selection mode a long press on another message is its menu, and picks nothing more.
        const again = new CustomEvent('message-press', { detail: { ...press.detail, key: keyOf(rows[0]!.message), y: yOf(0) }, bubbles: true, composed: true, cancelable: true });
        bubble(0).dispatchEvent(again);
        expect(again.defaultPrevented).toBe(true);
        expect(store.ui.state.menu).toBeTruthy();
        expect(picked(selection(store))).toEqual([ts(1)]);
        // An action of that menu leaves the selection alone.
        store.ui.state.menu!.items.find((i) => i.label === 'Copy text')!.run();
        store.ui.closeMenu();
        expect(picked(selection(store))).toEqual([ts(1)]);
        selection(store).clear();

        off();
        view.remove();
        await backend.stop();
    });
});
