// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TAB_FRACTION } from '../src/views/row-swipe.js';
import {
    WHEEL_END_MS,
    WHEEL_SLOP_PX,
    WheelSwipe,
    touchpadWheel,
    wheelAxis,
    type WheelSwipeHost,
} from '../src/views/wheel-swipe.js';

const WIDTH = 400;

function host(over: Partial<WheelSwipeHost> = {}) {
    const calls: string[] = [];
    const moves: number[] = [];
    const h: WheelSwipeHost = {
        tabs: () => true,
        tabDragStart: (w, step, way) => {
            calls.push(`start ${w} ${step} ${way}`);
            return true;
        },
        tabDragMove: (o) => moves.push(o),
        tabDragEnd: (next) => calls.push(`end ${next}`),
        rtl: () => false,
        ...over,
    };
    return { h, calls, moves };
}

function scroller(): HTMLElement {
    const el = document.createElement('div');
    el.getBoundingClientRect = () => ({ width: WIDTH, height: 600, top: 0, left: 0, right: WIDTH, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
    document.body.append(el);
    return el;
}

let now = 0;
function wheel(sw: WheelSwipe, el: HTMLElement, dx: number, dy = 0, init: WheelEventInit = {}): WheelEvent {
    const e = new WheelEvent('wheel', { deltaX: dx, deltaY: dy, deltaMode: 0, cancelable: true, ...init });
    // happy-dom's WheelEvent may drop the modifiers and the mode from its init.
    for (const k of ['deltaMode', 'shiftKey', 'ctrlKey'] as const) if (k in init) Object.defineProperty(e, k, { value: init[k] });
    Object.defineProperty(e, 'timeStamp', { value: now });
    Object.defineProperty(e, 'composedPath', { value: () => [el] });
    sw.wheel(e, el);
    return e;
}

/** `n` events of `dx` each, `every` ms apart. */
function stroke(sw: WheelSwipe, el: HTMLElement, dx: number, n: number, every = 8, dy = 0) {
    for (let i = 0; i < n; i++) {
        now += every;
        vi.advanceTimersByTime(every);
        wheel(sw, el, dx, dy);
    }
}

beforeEach(() => {
    vi.useFakeTimers();
    now = 1000;
});
afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

describe('touchpadWheel / wheelAxis', () => {
    it('takes pixel deltas only, with no modifier', () => {
        const base = { deltaMode: 0, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false };
        expect(touchpadWheel(base)).toBe(true);
        expect(touchpadWheel({ ...base, deltaMode: 1 })).toBe(false);
        expect(touchpadWheel({ ...base, ctrlKey: true })).toBe(false);
        expect(touchpadWheel({ ...base, shiftKey: true })).toBe(false);
    });

    it('judges sideways, the scroll, or not yet', () => {
        expect(wheelAxis(5, 1)).toBe('pending');
        expect(wheelAxis(WHEEL_SLOP_PX, 2)).toBe('side');
        expect(wheelAxis(-WHEEL_SLOP_PX, 2)).toBe('side');
        expect(wheelAxis(2, 12)).toBe('none');
        expect(wheelAxis(20, 15)).toBe('pending');
        expect(wheelAxis(25, 20)).toBe('none');
    });
});

describe('WheelSwipe', () => {
    it('two fingers leftward drag the next tab in, following, and go on past the fraction', () => {
        const { h, calls, moves } = host();
        const sw = new WheelSwipe(h);
        const el = scroller();
        // Fingers leftward: content leftward, deltaX positive.
        stroke(sw, el, 10, 20);
        expect(calls[0]).toBe(`start ${WIDTH} 1 -1`);
        expect(moves.length).toBeGreaterThan(10);
        expect(moves.at(-1)!).toBeGreaterThan(TAB_FRACTION * WIDTH);
        // Moves grow with the fingers.
        expect(moves.at(-1)!).toBeGreaterThan(moves[0]!);
        vi.advanceTimersByTime(WHEEL_END_MS + 1);
        expect(calls).toEqual([`start ${WIDTH} 1 -1`, 'end true']);
    });

    it('rightward goes to the tab before; mirrored right to left', () => {
        const a = host();
        stroke(new WheelSwipe(a.h), scroller(), -10, 3);
        expect(a.calls[0]).toBe(`start ${WIDTH} -1 1`);
        const b = host({ rtl: () => true });
        stroke(new WheelSwipe(b.h), scroller(), 10, 3);
        expect(b.calls[0]).toBe(`start ${WIDTH} -1 -1`);
    });

    it('a short slow drag goes back', () => {
        const { h, calls } = host();
        const sw = new WheelSwipe(h);
        stroke(sw, scroller(), 2, 20, 16);
        vi.advanceTimersByTime(WHEEL_END_MS + 1);
        expect(calls.at(-1)).toBe('end false');
    });

    it('a quick flick goes on though short', () => {
        const { h, calls } = host();
        const sw = new WheelSwipe(h);
        stroke(sw, scroller(), 12, 8, 6);
        vi.advanceTimersByTime(WHEEL_END_MS + 1);
        expect(calls.at(-1)).toBe('end true');
    });

    it('momentum after the lift is swallowed, never a second switch', () => {
        const { h, calls } = host();
        const sw = new WheelSwipe(h);
        const el = scroller();
        stroke(sw, el, 10, 20);
        vi.advanceTimersByTime(WHEEL_END_MS + 1);
        expect(calls.filter((c) => c.startsWith('end'))).toHaveLength(1);
        // Momentum keeps coming, closer than WHEEL_END_MS.
        now += 20;
        const e = wheel(sw, el, 6);
        expect(e.defaultPrevented).toBe(true);
        stroke(sw, el, 4, 20, 16);
        vi.advanceTimersByTime(WHEEL_END_MS + 1);
        expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(1);
        // Quiet again: a new gesture is a new swipe.
        stroke(sw, el, 10, 5);
        expect(calls.filter((c) => c.startsWith('start'))).toHaveLength(2);
    });

    it('a vertical scroll stays the list’s, sideways drift included', () => {
        const { h, calls } = host();
        const sw = new WheelSwipe(h);
        const el = scroller();
        now += 8;
        const first = wheel(sw, el, 1, 12);
        stroke(sw, el, 10, 10, 8, 1);
        expect(calls).toEqual([]);
        expect(first.defaultPrevented).toBe(false);
    });

    it('no tab that way is nothing; a mouse with Shift or a pinch is not ours', () => {
        const a = host({ tabs: () => false });
        stroke(new WheelSwipe(a.h), scroller(), 10, 10);
        expect(a.calls).toEqual([]);
        const b = host();
        const sw = new WheelSwipe(b.h);
        const el = scroller();
        for (const init of [{ shiftKey: true }, { ctrlKey: true }, { deltaMode: 1 }]) {
            now += 8;
            const e = wheel(sw, el, 40, 0, init);
            expect(e.defaultPrevented).toBe(false);
        }
        expect(b.calls).toEqual([]);
    });

    it('cancel puts a following drag back', () => {
        const { h, calls } = host();
        const sw = new WheelSwipe(h);
        stroke(sw, scroller(), 10, 5);
        sw.cancel();
        expect(calls.at(-1)).toBe('end false');
        vi.advanceTimersByTime(WHEEL_END_MS + 1);
        expect(calls.filter((c) => c.startsWith('end'))).toHaveLength(1);
    });
});
