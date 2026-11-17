// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Clips, MAX_PLAYING } from '../src/views/clips.js';

/*
 * GIF-like clips play only while on screen, a few at a time, and let their
 * file go off screen (views/clips.ts): a chat of GIFs kept every one decoding
 * at once, which an iPhone's tab did not survive (2026-11-17).
 */

type Entry = { target: Element; isIntersecting: boolean };
let io: { cb: (e: Entry[]) => void; observed: Set<Element> } | null = null;
class FakeIO {
    observed = new Set<Element>();
    constructor(public cb: (e: Entry[]) => void) {
        io = this;
    }
    observe(el: Element) {
        this.observed.add(el);
    }
    unobserve(el: Element) {
        this.observed.delete(el);
    }
}

function video(): HTMLVideoElement {
    const v = document.createElement('video');
    let paused = true;
    Object.defineProperty(v, 'paused', { get: () => paused });
    v.play = vi.fn(async () => void (paused = false));
    v.pause = vi.fn(() => void (paused = true));
    v.load = vi.fn();
    return v;
}

const see = (v: Element, on = true) => io!.cb([{ target: v, isIntersecting: on }]);

describe('GIF-like clips', () => {
    it('get their file and play only on screen, at most MAX_PLAYING at once, the next taking a turn', () => {
        const c = new Clips(FakeIO);
        const vs = Array.from({ length: 6 }, video);
        vs.forEach((v, i) => c.add(v, `blob:${i}`));
        // Drawn is not shown: no file, nothing playing.
        expect(vs.every((v) => !v.hasAttribute('src') && v.paused)).toBe(true);
        vs.forEach((v) => see(v));
        expect(vs.every((v) => v.hasAttribute('src'))).toBe(true);
        expect(vs.filter((v) => !v.paused)).toHaveLength(MAX_PLAYING);
        expect(MAX_PLAYING).toBe(3);
        // The first scrolls off: paused, its file let go; the fourth plays.
        see(vs[0]!, false);
        expect(vs[0]!.paused && !vs[0]!.hasAttribute('src')).toBe(true);
        expect(vs[0]!.load).toHaveBeenCalled();
        expect(vs.filter((v) => !v.paused)).toEqual([vs[1], vs[2], vs[3]]);
        // Back on screen: its file again, waiting its turn.
        see(vs[0]!);
        expect(vs[0]!.getAttribute('src')).toBe('blob:0');
        expect(vs[0]!.paused).toBe(true);
    });

    it('a dropped clip is let go and unobserved; a new file on a loaded clip is taken', () => {
        const c = new Clips(FakeIO);
        const [a, b] = [video(), video()];
        c.add(a, 'blob:a');
        c.add(b, 'blob:b');
        see(a);
        see(b);
        c.retarget(a, 'blob:a2');
        expect(a.getAttribute('src')).toBe('blob:a2');
        c.drop(a);
        expect(io!.observed.has(a)).toBe(false);
        expect(a.hasAttribute('src') || !a.paused).toBe(false);
        expect(c.playing).toEqual([b]);
    });

    it('without IntersectionObserver every clip plays, as before', () => {
        const c = new Clips(null);
        const v = video();
        c.add(v, 'blob:x');
        expect(v.getAttribute('src')).toBe('blob:x');
        expect(v.paused).toBe(false);
    });
});
