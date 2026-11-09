// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { installNoZoom } from '../src/views/no-zoom.js';

/* A pinch never zooms the page (the user: "we need to disable multitouch zoom at least in the desktop but I guess that everywhere"). */
describe('no pinch-zoom', () => {
    installNoZoom(window);
    const wheel = (ctrlKey: boolean) => {
        const e = new WheelEvent('wheel', { ctrlKey, deltaY: -10, cancelable: true, bubbles: true });
        // happy-dom's WheelEvent leaves ctrlKey out of its init.
        Object.defineProperty(e, 'ctrlKey', { value: ctrlKey });
        document.body.dispatchEvent(e);
        return e;
    };

    it("cancels a touchpad pinch's ctrl+wheel and leaves a plain scroll", () => {
        expect(wheel(true).defaultPrevented).toBe(true);
        expect(wheel(false).defaultPrevented).toBe(false);
    });

    it('still hands the pinch to a listener of its own, as the media viewer zooms its picture', () => {
        let seen = false;
        document.body.addEventListener('wheel', () => (seen = true), { once: true });
        wheel(true);
        expect(seen).toBe(true);
    });

    /** A touch event with its finger count, as happy-dom's TouchEvent may not carry one. */
    const touch = (type: string, fingers: number) => {
        const e = new Event(type, { bubbles: true, composed: true, cancelable: true });
        Object.defineProperty(e, 'touches', { value: Array.from({ length: fingers }, () => ({})) });
        document.body.dispatchEvent(e);
        return e;
    };

    it("takes a touchscreen's pinch from WebKitGTK's own zoom and leaves one finger be", () => {
        for (const type of ['touchstart', 'touchmove']) {
            expect(touch(type, 2).defaultPrevented).toBe(true);
            expect(touch(type, 3).defaultPrevented).toBe(true);
            expect(touch(type, 1).defaultPrevented).toBe(false);
        }
    });

    it("cancels Safari's gesture events", () => {
        for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
            const e = new Event(type, { cancelable: true, bubbles: true });
            document.body.dispatchEvent(e);
            expect(e.defaultPrevented).toBe(true);
        }
    });
});
