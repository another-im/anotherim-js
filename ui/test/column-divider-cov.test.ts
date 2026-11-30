// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { AimColumnDivider } from '../src/views/column-divider.js';
import '../src/views/column-divider.js';

/*
 * The left edge of a column docked at the window's right (views/column-divider.ts):
 * dragging it left widens the column, the arrow keys move it by 16px, and the
 * width it asks for stays within min and max. It only asks (resize-column); the
 * owner sets the width.
 */

async function divider(width = 400, min = 200, max = 600) {
    const el = document.createElement('aim-column-divider') as AimColumnDivider;
    el.width = width;
    el.min = min;
    el.max = max;
    el.label = 'Resize the console';
    document.body.appendChild(el);
    await el.updateComplete;
    const asked: number[] = [];
    // The owner: takes the width asked for, as app-shell does.
    el.addEventListener('resize-column', (e) => {
        const w = (e as CustomEvent<{ width: number }>).detail.width;
        asked.push(w);
        el.width = w;
    });
    return { el, asked };
}

function pointer(type: string, clientX: number, button = 0) {
    const e = new MouseEvent(type, { clientX, button, bubbles: true, cancelable: true });
    Object.defineProperty(e, 'pointerId', { value: 7 });
    return e;
}

const key = (k: string) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

afterEach(() => document.body.replaceChildren());

describe('<aim-column-divider>', () => {
    it('is a named vertical separator that says the width now', async () => {
        const { el } = await divider(321.6);
        expect(el.tabIndex).toBe(0);
        expect(el.getAttribute('role')).toBe('separator');
        expect(el.getAttribute('aria-orientation')).toBe('vertical');
        expect(el.getAttribute('aria-label')).toBe('Resize the console');
        expect(el.getAttribute('aria-valuenow')).toBe('322');
    });

    it('widens the column dragged left, narrows it dragged right, and stops when let go', async () => {
        const { el, asked } = await divider(400);
        const down = pointer('pointerdown', 500);
        el.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        expect(el.classList.contains('dragging')).toBe(true);
        el.dispatchEvent(pointer('pointermove', 450));
        el.dispatchEvent(pointer('pointermove', 530));
        expect(asked).toEqual([450, 370]);
        el.dispatchEvent(pointer('pointerup', 530));
        expect(el.classList.contains('dragging')).toBe(false);
        el.dispatchEvent(pointer('pointermove', 100));
        expect(asked).toEqual([450, 370]);
    });

    it('keeps to its limits, and turning back at a limit moves the edge at once', async () => {
        const { el, asked } = await divider(500, 200, 600);
        el.dispatchEvent(pointer('pointerdown', 500));
        // 300px left would be 800: held at 600, and the drag starts over from here.
        el.dispatchEvent(pointer('pointermove', 200));
        expect(asked).toEqual([600]);
        // 10px back right is 590 straight away, not after the 200px overshoot.
        el.dispatchEvent(pointer('pointermove', 210));
        expect(asked).toEqual([600, 590]);
        el.dispatchEvent(pointer('pointercancel', 210));
        expect(el.classList.contains('dragging')).toBe(false);
    });

    it('ignores any button but the primary', async () => {
        const { el, asked } = await divider();
        const down = pointer('pointerdown', 500, 2);
        el.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(false);
        expect(el.classList.contains('dragging')).toBe(false);
        el.dispatchEvent(pointer('pointermove', 400));
        expect(asked).toEqual([]);
    });

    it('moves 16px per arrow key, left widening, and lets other keys through', async () => {
        const { el, asked } = await divider(400);
        el.dispatchEvent(key('ArrowLeft'));
        el.dispatchEvent(key('ArrowRight'));
        el.dispatchEvent(key('ArrowRight'));
        const other = key('Enter');
        el.dispatchEvent(other);
        expect(asked).toEqual([416, 400, 384]);
        expect(other.defaultPrevented).toBe(false);
    });

    it('grows the other way for the right edge of something at the left (the drawer)', async () => {
        const { el, asked } = await divider(300);
        el.grows = 'right';
        el.dispatchEvent(pointer('pointerdown', 300));
        el.dispatchEvent(pointer('pointermove', 340));
        el.dispatchEvent(pointer('pointerup', 340));
        el.dispatchEvent(key('ArrowLeft'));
        expect(asked).toEqual([340, 324]);
    });

    it("asks for the column's own width back on a double-click", async () => {
        const { el } = await divider();
        let reset = 0;
        el.addEventListener('reset-column', () => reset++);
        el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(reset).toBe(1);
    });

    it('stops listening once removed', async () => {
        const { el, asked } = await divider();
        el.remove();
        el.dispatchEvent(key('ArrowLeft'));
        el.dispatchEvent(pointer('pointerdown', 10));
        expect(asked).toEqual([]);
        expect(el.classList.contains('dragging')).toBe(false);
    });
});
