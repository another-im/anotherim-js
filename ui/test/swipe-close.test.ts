// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    CLOSE_FRACTION,
    EDGE_PX,
    FLING_MIN_FRACTION,
    REST_MS,
    SLOP_PX,
    SwipeClose,
    type SwipeStart,
    backEdgeTakes,
    inBackEdge,
    inCloseEdge,
    innerSidewaysGesture,
    ownHorizontalGesture,
    swipeAxis,
    swipeCommits,
    swipeMayStart,
    swipeOffset,
} from '../src/views/swipe-close.js';

/*
 * The user, 2026-10-29: "in the chat, swipe chat to the left to close it
 * (but not to do it accidentally)".
 */

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('swipeAxis: what a drag is', () => {
    it('waits until the finger has clearly moved', () => {
        expect(swipeAxis(-SLOP_PX + 2, 0, 50)).toBe('pending');
        expect(swipeAxis(0, 0, 10)).toBe('pending');
    });

    it('a leftward drag well under 27 degrees is the close swipe', () => {
        expect(swipeAxis(-30, 0, 80)).toBe('close');
        expect(swipeAxis(-30, 14, 80)).toBe('close');
        expect(swipeAxis(-30, -15, 80)).toBe('close');
    });

    it('anything steeper is the scroll, and a rightward drag is not this', () => {
        expect(swipeAxis(-30, 16, 80)).toBe('none');
        expect(swipeAxis(-5, 40, 80)).toBe('none');
        expect(swipeAxis(0, -40, 80)).toBe('none');
        expect(swipeAxis(30, 0, 80)).toBe('none');
    });

    it('a finger that rested first is a long press, whichever way it then goes', () => {
        expect(swipeAxis(0, 0, REST_MS)).toBe('none');
        expect(swipeAxis(-60, 0, REST_MS + 10)).toBe('none');
    });
});

describe('swipeCommits: let go, does it close', () => {
    const W = 400;
    it('past the share of the width, yes; short of it and slow, no (it springs back)', () => {
        expect(CLOSE_FRACTION).toBeGreaterThanOrEqual(0.35);
        expect(CLOSE_FRACTION).toBeLessThanOrEqual(0.4);
        expect(swipeCommits(-W * CLOSE_FRACTION, 0, W)).toBe(true);
        expect(swipeCommits(-W * CLOSE_FRACTION + 1, 0, W)).toBe(false);
        expect(swipeCommits(-W * 0.3, -0.2, W)).toBe(false);
    });

    it('a fast fling closes from a shorter way, but not from a flick of a few pixels', () => {
        expect(swipeCommits(-W * FLING_MIN_FRACTION, -1.2, W)).toBe(true);
        expect(swipeCommits(-W * FLING_MIN_FRACTION + 1, -3, W)).toBe(false);
        // A fling to the right is no fling to close.
        expect(swipeCommits(-W * 0.2, 1.5, W)).toBe(false);
    });

    it('nothing on a view with no width', () => {
        expect(swipeCommits(-500, -3, 0)).toBe(false);
    });
});

describe('swipeOffset and the edge', () => {
    it('follows the finger to the left only, at most the width', () => {
        expect(swipeOffset(-120, 400)).toBe(-120);
        expect(swipeOffset(40, 400)).toBe(0);
        expect(swipeOffset(-900, 400)).toBe(-400);
    });

    it('the band along the right edge', () => {
        expect(inCloseEdge(400 - EDGE_PX, 400)).toBe(true);
        expect(inCloseEdge(399, 400)).toBe(true);
        expect(inCloseEdge(400 - EDGE_PX - 1, 400)).toBe(false);
        expect(inCloseEdge(10, 0)).toBe(false);
    });
});

describe('the left edge: the system back gesture (the user, 2026-11-28)', () => {
    it('the band along the left edge', () => {
        expect(inBackEdge(0)).toBe(true);
        expect(inBackEdge(EDGE_PX)).toBe(true);
        expect(inBackEdge(EDGE_PX + 1)).toBe(false);
    });

    it('takes a press only at phone width', () => {
        const mq = (matches: boolean) => (q: string) => ({ matches: matches && q.includes('max-width: 720px'), media: q });
        vi.stubGlobal('matchMedia', mq(true));
        try {
            expect(backEdgeTakes(10)).toBe(true);
            expect(backEdgeTakes(EDGE_PX + 1)).toBe(false);
            vi.stubGlobal('matchMedia', mq(false));
            expect(backEdgeTakes(10)).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('swipeMayStart: never by accident', () => {
    const ok: SwipeStart = {
        pointerType: 'touch',
        primary: true,
        narrow: true,
        textSelected: false,
        picking: false,
        typing: false,
        covered: false,
        onChat: true,
        ownGesture: false,
        atEdge: false,
    };

    it('a finger on the chat at phone width, with nothing in the way', () => {
        expect(swipeMayStart(ok)).toBe(true);
    });

    it.each([
        ['a mouse', { pointerType: 'mouse' }],
        ['a pen', { pointerType: 'pen' }],
        ['a second finger', { primary: false }],
        ['a wide window (both panes)', { narrow: false }],
        ['text selected', { textSelected: true }],
        ['messages being picked', { picking: true }],
        ['the composer or the keyboard', { typing: true }],
        ['a sheet, a menu or the media viewer', { covered: true }],
        ['the composer, a bar of its own', { onChat: false }],
        ['a bubble (the reply swipe), a slider, a sideways strip', { ownGesture: true }],
    ] as const)('not with %s', (_what, over) => {
        expect(swipeMayStart({ ...ok, ...over })).toBe(false);
    });

    it('a bubble in the right edge band leaves it to the close swipe', () => {
        expect(swipeMayStart({ ...ok, ownGesture: true, atEdge: true })).toBe(true);
        // The edge does not beat what is over the chat.
        expect(swipeMayStart({ ...ok, ownGesture: true, atEdge: true, covered: true })).toBe(false);
    });
});

describe('ownHorizontalGesture', () => {
    function pathOf(inner: HTMLElement, stop: HTMLElement): EventTarget[] {
        const out: EventTarget[] = [];
        for (let n: Node | null = inner; n; n = n.parentNode) {
            out.push(n);
            if (n === stop) break;
        }
        return out;
    }

    it('a bubble, a field, a player or a marked widget has its own; the gaps between rows do not', () => {
        const view = document.createElement('div');
        view.innerHTML = `<div class="feed"><div class="row"><div class="bubble"><span id="words">hi</span></div><span id="gap"></span></div>
            <input id="field"><audio id="player"></audio><div data-own-swipe><b id="marked">x</b></div></div>`;
        document.body.append(view);
        const at = (id: string) => pathOf(view.querySelector<HTMLElement>(`#${id}`)!, view);
        expect(ownHorizontalGesture(at('words'), view)).toBe(true);
        expect(ownHorizontalGesture(at('field'), view)).toBe(true);
        expect(ownHorizontalGesture(at('player'), view)).toBe(true);
        expect(ownHorizontalGesture(at('marked'), view)).toBe(true);
        expect(ownHorizontalGesture(at('gap'), view)).toBe(false);
    });
});

describe('innerSidewaysGesture: what inside a bubble keeps its own sideways drag', () => {
    it('a slider, a field, a player with controls, a marked widget, a sideways scroller; not words, a bare clip or the bubble', () => {
        const view = document.createElement('div');
        view.innerHTML = `<div class="bubble" id="bubble"><span id="words">hi</span><input type="range" id="slider">
            <input type="checkbox" id="tick"><video id="clip"></video><video controls id="player"></video>
            <div data-own-swipe><b id="marked">x</b></div><div id="strip" style="overflow-x:auto"><i id="inStrip">x</i></div></div>`;
        document.body.append(view);
        const bubble = view.querySelector<HTMLElement>('#bubble')!;
        const strip = view.querySelector<HTMLElement>('#strip')!;
        Object.defineProperty(strip, 'scrollWidth', { value: 500 });
        Object.defineProperty(strip, 'clientWidth', { value: 200 });
        const at = (id: string) => {
            const out: EventTarget[] = [];
            for (let n: Node | null = view.querySelector(`#${id}`); n; n = n.parentNode) out.push(n);
            return out;
        };
        expect(innerSidewaysGesture(at('slider'), bubble)).toBe(true);
        expect(innerSidewaysGesture(at('player'), bubble)).toBe(true);
        expect(innerSidewaysGesture(at('marked'), bubble)).toBe(true);
        expect(innerSidewaysGesture(at('inStrip'), bubble)).toBe(true);
        expect(innerSidewaysGesture(at('words'), bubble)).toBe(false);
        expect(innerSidewaysGesture(at('tick'), bubble)).toBe(false);
        expect(innerSidewaysGesture(at('clip'), bubble)).toBe(false);
        // The bubble itself is the stop, never its own obstacle.
        expect(innerSidewaysGesture(at('bubble'), bubble)).toBe(false);
    });
});

describe('SwipeClose: the gesture', () => {
    function rig(mayStart = true) {
        vi.useFakeTimers();
        const el = document.createElement('div');
        el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, x: 0, y: 0, toJSON: () => ({}) });
        document.body.append(el);
        const close = vi.fn();
        const g = new SwipeClose({ element: el, mayStart: () => mayStart, close });
        const ev = (type: string, x: number, y: number, t: number, id = 1) =>
            ({ type, pointerId: id, pointerType: 'touch', isPrimary: id === 1, clientX: x, clientY: y, timeStamp: t }) as PointerEvent;
        return { el, close, g, ev };
    }

    it('the chat follows the finger and closes past the threshold', () => {
        const { el, close, g, ev } = rig();
        g.down(ev('pointerdown', 300, 400, 0));
        g.move(ev('pointermove', 280, 402, 30));
        expect(g.active).toBe(true);
        g.move(ev('pointermove', 120, 405, 400));
        expect(el.style.transform).toBe('translateX(-180px)');
        g.up(ev('pointerup', 120, 405, 420));
        vi.advanceTimersByTime(250);
        expect(close).toHaveBeenCalledOnce();
        expect(el.style.transform).toBe('');
    });

    it('short of it and slow, it springs back and nothing closes', () => {
        const { el, close, g, ev } = rig();
        g.down(ev('pointerdown', 300, 400, 0));
        g.move(ev('pointermove', 280, 400, 30));
        g.move(ev('pointermove', 220, 400, 400));
        g.up(ev('pointerup', 220, 400, 600));
        expect(el.style.transform).toBe('');
        vi.advanceTimersByTime(300);
        expect(close).not.toHaveBeenCalled();
    });

    it('a quick fling closes from a shorter way', () => {
        const { close, g, ev } = rig();
        g.down(ev('pointerdown', 300, 400, 0));
        g.move(ev('pointermove', 280, 400, 10));
        g.move(ev('pointermove', 220, 400, 40));
        g.up(ev('pointerup', 220, 400, 50));
        vi.advanceTimersByTime(250);
        expect(close).toHaveBeenCalledOnce();
    });

    it('a vertical start stays a scroll: no drag, nothing drawn', () => {
        const { el, close, g, ev } = rig();
        g.down(ev('pointerdown', 300, 400, 0));
        g.move(ev('pointermove', 296, 370, 30));
        g.move(ev('pointermove', 100, 370, 300));
        g.up(ev('pointerup', 100, 370, 320));
        expect(g.active).toBe(false);
        expect(el.style.transform).toBe('');
        vi.advanceTimersByTime(300);
        expect(close).not.toHaveBeenCalled();
    });

    it('a second finger calls it off', () => {
        const { close, g, ev } = rig();
        g.down(ev('pointerdown', 300, 400, 0));
        g.move(ev('pointermove', 270, 400, 30));
        g.down(ev('pointerdown', 100, 100, 40, 2));
        expect(g.active).toBe(false);
        g.up(ev('pointerup', 50, 400, 300));
        vi.advanceTimersByTime(300);
        expect(close).not.toHaveBeenCalled();
    });

    it('nothing when the view says no, and the click after a drag is swallowed', () => {
        const no = rig(false);
        no.g.down(no.ev('pointerdown', 300, 400, 0));
        no.g.move(no.ev('pointermove', 100, 400, 50));
        expect(no.g.active).toBe(false);
        const { g, ev } = rig();
        g.down(ev('pointerdown', 300, 400, 0));
        g.move(ev('pointermove', 270, 400, 30));
        g.up(ev('pointerup', 250, 400, 600));
        const click = new MouseEvent('click', { cancelable: true });
        Object.defineProperty(click, 'timeStamp', { value: 650 });
        g.click(click);
        expect(click.defaultPrevented).toBe(true);
    });
});
