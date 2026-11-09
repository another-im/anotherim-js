// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { installNoZoom, webKitGtk } from '../src/views/no-zoom.js';

/* A pinch never zooms the page (the user: "we need to disable multitouch zoom at least in the desktop but I guess that everywhere"). */
describe('no pinch-zoom', () => {
    const GTK = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    installNoZoom(window, GTK);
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

    it('takes the touches in WebKitGTK only, whose zoom ignores touch-action', () => {
        expect(webKitGtk(GTK)).toBe(true);
        expect(webKitGtk('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36')).toBe(false);
        expect(webKitGtk('Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36')).toBe(false);
        expect(webKitGtk('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0')).toBe(false);
        expect(webKitGtk('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(false);
        expect(webKitGtk('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148')).toBe(false);
        expect(webKitGtk('Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0')).toBe(false);
        // Elsewhere a two-finger touch is left to the engine (touch-action, user-scalable=no).
        const types: string[] = [];
        const win = { addEventListener: (type: string) => types.push(type) } as unknown as Window;
        installNoZoom(win, 'Mozilla/5.0 (Linux; Android 15; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36');
        expect(types).not.toContain('touchstart');
        expect(types).not.toContain('touchmove');
        expect(types).toContain('wheel');
    });

    it("cancels Safari's gesture events", () => {
        for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
            const e = new Event(type, { cancelable: true, bubbles: true });
            document.body.dispatchEvent(e);
            expect(e.defaultPrevented).toBe(true);
        }
    });
});
