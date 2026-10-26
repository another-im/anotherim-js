// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { WindowFrame } from '../src/state/window-frame.js';
import { installWindowDrag } from '../src/views/window-drag.js';

/*
 * The header bars as the title bar, the cases the frame tests leave: a
 * press whose button was let go outside the window (the page never saw the
 * release) moves nothing, and a finger on a drag region holds the page's
 * pan back until it lifts, while one elsewhere pans as ever.
 */

afterEach(() => {
    document.body.replaceChildren();
});

function frame() {
    const calls: string[] = [];
    const f = {
        titleBar: true,
        startDragging: async () => void calls.push('drag'),
        startTouchDragging: async () => void calls.push('touch-drag'),
        doubleClick: async () => void calls.push('double'),
    } as unknown as WindowFrame;
    return { f, calls };
}

function bar() {
    const header = document.createElement('header');
    header.setAttribute('data-window-drag', '');
    header.innerHTML = '<span class="space"></span>';
    const page = document.createElement('main');
    page.innerHTML = '<p>words</p>';
    document.body.append(header, page);
    return { header, space: header.querySelector('.space')!, page: page.querySelector('p')! };
}

const mouse = (type: string, init: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, composed: true, button: 0, buttons: 1, detail: 1, ...init });

/** A touch event with its finger count, as happy-dom's TouchEvent may not carry one. */
function touch(type: string, fingers: number): Event {
    const e = new Event(type, { bubbles: true, composed: true, cancelable: true });
    Object.defineProperty(e, 'touches', { value: Array.from({ length: fingers }, () => ({})) });
    return e;
}

describe('a mouse press on the title bar', () => {
    it('whose button was let go outside the window moves nothing, then or after', async () => {
        const { f, calls } = frame();
        const { space } = bar();
        const off = installWindowDrag(document, f);
        space.dispatchEvent(mouse('mousedown', { clientX: 10, clientY: 10 }));
        // The button is up by the time the pointer comes back.
        space.dispatchEvent(mouse('mousemove', { clientX: 40, clientY: 10, buttons: 0 }));
        space.dispatchEvent(mouse('mousemove', { clientX: 60, clientY: 10, buttons: 1 }));
        await Promise.resolve();
        expect(calls).toEqual([]);
        off();
    });
});

describe('a finger on the title bar', () => {
    it("holds the page's pan back until it lifts; one finger elsewhere, or two, pan as ever", () => {
        const { f } = frame();
        const { space, page } = bar();
        const off = installWindowDrag(document, f);
        space.dispatchEvent(touch('touchstart', 1));
        const held = touch('touchmove', 1);
        space.dispatchEvent(held);
        expect(held.defaultPrevented).toBe(true);
        // A second finger still down: still held.
        space.dispatchEvent(touch('touchend', 1));
        const still = touch('touchmove', 1);
        space.dispatchEvent(still);
        expect(still.defaultPrevented).toBe(true);
        space.dispatchEvent(touch('touchend', 0));
        const after = touch('touchmove', 1);
        space.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);

        page.dispatchEvent(touch('touchstart', 1));
        const elsewhere = touch('touchmove', 1);
        page.dispatchEvent(elsewhere);
        expect(elsewhere.defaultPrevented).toBe(false);

        space.dispatchEvent(touch('touchstart', 2));
        const pinch = touch('touchmove', 2);
        space.dispatchEvent(pinch);
        expect(pinch.defaultPrevented).toBe(false);
        space.dispatchEvent(touch('touchcancel', 0));
        off();
        // Removed: nothing held any more.
        space.dispatchEvent(touch('touchstart', 1));
        const gone = touch('touchmove', 1);
        space.dispatchEvent(gone);
        expect(gone.defaultPrevented).toBe(false);
    });
});
