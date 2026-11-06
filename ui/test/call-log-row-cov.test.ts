// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/call-log-row.js';
import type { AimCallLogRow } from '../src/views/call-log-row.js';

/*
 * A logged call's row in the chat takes the message menu like a bubble: a
 * right click, or a finger resting on it; a finger that moves is a scroll,
 * and the call-back button is not the bubble.
 */

const TS = Date.UTC(2026, 8, 18, 9, 0, 0) * 1000;

const logged: Message = {
    timestamp: TS,
    is_outgoing: true,
    edited: false,
    edited_ts: 0,
    retracted: false,
    reply_to_ts: 0,
    reactions: {},
    content: { type: 'call', state: 'ended', direction: 'out', duration_ms: 42_000, video: true, sid: 'c1', reason: '' },
} as Message;

async function row(): Promise<{ el: AimCallLogRow; bubble: HTMLElement; menus: Array<{ key: string; x: number; y: number; long: boolean }> }> {
    const el = document.createElement('aim-call-log-row') as AimCallLogRow;
    el.message = logged;
    el.jid = 'pavel@example.test';
    document.body.replaceChildren(el);
    await el.updateComplete;
    const menus: Array<{ key: string; x: number; y: number; long: boolean }> = [];
    el.addEventListener('message-menu', (e) => menus.push((e as CustomEvent).detail));
    return { el, bubble: el.shadowRoot!.querySelector<HTMLElement>('.bubble')!, menus };
}

const pointer = (target: Element, type: string, x: number, y: number, pointerType = 'touch') =>
    target.dispatchEvent(new PointerEvent(type, { pointerType, clientX: x, clientY: y, bubbles: true, composed: true }));

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('<aim-call-log-row> menu', () => {
    it('a right click opens the message menu where it was', async () => {
        const { bubble, menus } = await row();
        const e = new MouseEvent('contextmenu', { clientX: 30, clientY: 40, bubbles: true, cancelable: true });
        bubble.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(true);
        expect(menus).toEqual([{ key: `@${TS}`, x: 30, y: 40, long: false }]);
    });

    it('a resting finger opens it as a long press, and the engine’s own contextmenu for that touch is ignored', async () => {
        const { bubble, menus } = await row();
        pointer(bubble, 'pointerdown', 10, 20);
        // A wobble inside the slop keeps the press.
        pointer(bubble, 'pointermove', 14, 24);
        await vi.advanceTimersByTimeAsync(499);
        expect(menus).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(menus).toEqual([{ key: `@${TS}`, x: 10, y: 20, long: true }]);
        bubble.dispatchEvent(new MouseEvent('contextmenu', { clientX: 10, clientY: 20, bubbles: true, cancelable: true }));
        expect(menus).toHaveLength(1);
        pointer(bubble, 'pointerup', 10, 20);
        // Once the finger is up, a later right click is a menu again.
        await vi.advanceTimersByTimeAsync(1);
        bubble.dispatchEvent(new MouseEvent('contextmenu', { clientX: 1, clientY: 2, bubbles: true, cancelable: true }));
        expect(menus).toHaveLength(2);
    });

    it('a finger that moves past the slop is a scroll, not a press', async () => {
        const { bubble, menus } = await row();
        pointer(bubble, 'pointerdown', 10, 20);
        pointer(bubble, 'pointermove', 10, 40);
        await vi.advanceTimersByTimeAsync(1000);
        expect(menus).toEqual([]);
        // A move with no press under way does nothing.
        pointer(bubble, 'pointermove', 50, 50);
        expect(menus).toEqual([]);
    });

    it('a mouse button, or a finger on the call-back button, starts no press', async () => {
        const { el, bubble, menus } = await row();
        pointer(bubble, 'pointerdown', 10, 20, 'mouse');
        await vi.advanceTimersByTimeAsync(1000);
        pointer(el.shadowRoot!.querySelector('.back')!, 'pointerdown', 10, 20);
        await vi.advanceTimersByTimeAsync(1000);
        expect(menus).toEqual([]);
    });

    it('a press under way ends with the row', async () => {
        const { el, bubble, menus } = await row();
        pointer(bubble, 'pointerdown', 10, 20);
        el.remove();
        await vi.advanceTimersByTimeAsync(1000);
        expect(menus).toEqual([]);
    });

    it('the call-back button asks for the same kind of call', async () => {
        const { el } = await row();
        const asked: unknown[] = [];
        el.addEventListener('start-call', (e) => asked.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        expect(asked).toEqual([{ jid: 'pavel@example.test', video: true }]);
    });
});
