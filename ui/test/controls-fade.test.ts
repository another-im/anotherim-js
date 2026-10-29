// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTROLS_IDLE_MS, ControlsFade } from '../src/views/controls-fade.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import type { AimMediaViewer, ViewerItem } from '../src/views/media-viewer.js';
import '../src/views/media-viewer.js';

/*
 * The media viewer's controls fade after a while with nothing done (the
 * user, 2026-10-29: "controls should fade within 5 seconds or similar,
 * because when we view screenshots in the phone the info pane overlaps the
 * screenshot").
 */

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('ControlsFade: the clock', () => {
    function fade(held = () => false) {
        vi.useFakeTimers();
        const seen: boolean[] = [];
        const f = new ControlsFade((s) => seen.push(s), held);
        return { f, seen };
    }

    it('waits about five seconds, then hides', () => {
        expect(CONTROLS_IDLE_MS).toBeGreaterThanOrEqual(4000);
        expect(CONTROLS_IDLE_MS).toBeLessThanOrEqual(5000);
        const { f, seen } = fade();
        f.show();
        vi.advanceTimersByTime(CONTROLS_IDLE_MS - 1);
        expect(f.shown).toBe(true);
        vi.advanceTimersByTime(1);
        expect(f.shown).toBe(false);
        expect(seen).toEqual([false]);
    });

    it('starts the wait again on anything done while they show', () => {
        const { f } = fade();
        f.show();
        vi.advanceTimersByTime(CONTROLS_IDLE_MS - 100);
        f.poke();
        vi.advanceTimersByTime(CONTROLS_IDLE_MS - 100);
        expect(f.shown).toBe(true);
        vi.advanceTimersByTime(100);
        expect(f.shown).toBe(false);
    });

    it('a poke does not bring hidden ones back (a pan of a screenshot); show and toggle do', () => {
        const { f, seen } = fade();
        f.show();
        f.hide();
        f.poke();
        expect(f.shown).toBe(false);
        f.toggle();
        expect(f.shown).toBe(true);
        f.toggle();
        expect(f.shown).toBe(false);
        f.show();
        expect(seen).toEqual([false, true, false, true]);
        // Shown by a toggle, they go again on their own.
        vi.advanceTimersByTime(CONTROLS_IDLE_MS);
        expect(f.shown).toBe(false);
    });

    it('stays while held (the focus or the mouse on a control), and goes once let be', () => {
        let held = true;
        const { f } = fade(() => held);
        f.show();
        vi.advanceTimersByTime(CONTROLS_IDLE_MS * 3);
        expect(f.shown).toBe(true);
        held = false;
        vi.advanceTimersByTime(CONTROLS_IDLE_MS);
        expect(f.shown).toBe(false);
    });

    it('does nothing once stopped', () => {
        const { f, seen } = fade();
        f.show();
        f.stop();
        vi.advanceTimersByTime(CONTROLS_IDLE_MS * 2);
        f.toggle();
        f.show();
        expect(f.shown).toBe(true);
        expect(seen).toEqual([]);
    });
});

function shots(n: number): ViewerItem[] {
    return Array.from({ length: n }, (_, i) => ({
        key: `k${i}`,
        url: `https://x/${i}.png`,
        mime: 'image/png',
        name: `Screenshot_${i}.png`,
        kind: 'image' as const,
        author: 'Pavel',
        ts: (i + 1) * 1_000_000,
        poster: '',
        duration: 0,
        size: 2048,
    }));
}

describe('the media viewer: its controls fade', () => {
    async function mount(items = shots(2)) {
        vi.useFakeTimers({ shouldAdvanceTime: false });
        let n = 0;
        const store = {
            state: { messages: [], openChat: 'pavel@another.im' },
            ui: new Ui(),
            openAttachment: vi.fn(async (url: string) => `blob:${++n}:${url}`),
            closeAttachment: vi.fn(),
            copyImage: vi.fn(async () => undefined),
        } as unknown as Store;
        const el = document.createElement('aim-media-viewer') as AimMediaViewer;
        el.store = store;
        el.items = items;
        el.index = 0;
        document.body.appendChild(el);
        await el.updateComplete;
        await vi.advanceTimersByTimeAsync(1);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const frame = () => root.querySelector<HTMLElement>('.frame')!;
        const stage = root.querySelector<HTMLElement>('.stage')!;
        const tap = async (on: Element, pointerType = 'touch', x = 500, y = 300) => {
            const at = { pointerId: 7, pointerType, button: 0, bubbles: true, composed: true, clientX: x, clientY: y };
            on.dispatchEvent(new PointerEvent('pointerdown', at));
            stage.dispatchEvent(new PointerEvent('pointerup', at));
            stage.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: x, clientY: y }));
            await el.updateComplete;
        };
        const wait = async (ms: number) => {
            await vi.advanceTimersByTimeAsync(ms);
            await el.updateComplete;
        };
        return { el, root, frame, stage, tap, wait };
    }

    it('shows them as it opens and hides them after the wait: the picture whole', async () => {
        const v = await mount();
        expect(v.el.controlsShown).toBe(true);
        expect(v.frame().classList.contains('chrome-off')).toBe(false);
        await v.wait(CONTROLS_IDLE_MS);
        expect(v.el.controlsShown).toBe(false);
        expect(v.frame().classList.contains('chrome-off')).toBe(true);
        // Still in the page for a screen reader: faded, not removed.
        expect(v.root.querySelector('.info .name')!.textContent).toBe('Screenshot_0.png');
        expect(v.root.querySelector('.shut')).not.toBeNull();
    });

    it('a tap on the picture toggles them, after the double tap moment; a double tap zooms and toggles nothing', async () => {
        const v = await mount();
        await v.wait(CONTROLS_IDLE_MS);
        const photo = () => v.root.querySelector('img.photo')!;
        await v.tap(photo());
        expect(v.el.controlsShown).toBe(false);
        await v.wait(400);
        expect(v.el.controlsShown).toBe(true);
        await v.tap(photo());
        await v.wait(400);
        expect(v.el.controlsShown).toBe(false);
        // A double tap.
        await v.tap(photo());
        await v.wait(100);
        await v.tap(photo());
        await v.wait(400);
        expect(v.el.controlsShown).toBe(false);
        expect(photo().getAttribute('style')).toContain('scale(2)');
    });

    it('with them gone, a tap on the backdrop brings them back instead of closing', async () => {
        const v = await mount(shots(1));
        let closed = 0;
        v.el.addEventListener('close', () => closed++);
        await v.wait(CONTROLS_IDLE_MS);
        await v.tap(v.stage, 'touch', 20, 20);
        expect(closed).toBe(0);
        expect(v.el.controlsShown).toBe(true);
        // Shown, the same tap closes as before.
        await v.tap(v.stage, 'touch', 20, 20);
        expect(closed).toBe(1);
    });

    it('a touch while they show starts the wait again; a touch pan while gone keeps them gone', async () => {
        const v = await mount();
        await v.wait(CONTROLS_IDLE_MS - 500);
        v.frame().dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, pointerType: 'touch', bubbles: true, composed: true }));
        await v.wait(CONTROLS_IDLE_MS - 500);
        expect(v.el.controlsShown).toBe(true);
        await v.wait(500);
        expect(v.el.controlsShown).toBe(false);
        v.frame().dispatchEvent(new PointerEvent('pointermove', { pointerId: 7, pointerType: 'touch', bubbles: true, composed: true }));
        await v.wait(0);
        expect(v.el.controlsShown).toBe(false);
    });

    it('on a desk: the mouse moving shows them, and they go after it rests; over a control they stay', async () => {
        const v = await mount();
        await v.wait(CONTROLS_IDLE_MS);
        v.stage.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', bubbles: true, composed: true }));
        await v.wait(0);
        expect(v.el.controlsShown).toBe(true);
        const save = v.root.querySelector('.tools .tool.save')!;
        save.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', bubbles: true, composed: true }));
        await v.wait(CONTROLS_IDLE_MS * 2);
        expect(v.el.controlsShown).toBe(true);
        v.stage.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', bubbles: true, composed: true }));
        await v.wait(CONTROLS_IDLE_MS);
        expect(v.el.controlsShown).toBe(false);
    });

    it('a key, or the keyboard focus on a control, shows them', async () => {
        const v = await mount();
        await v.wait(CONTROLS_IDLE_MS);
        v.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true, cancelable: true }));
        await v.wait(0);
        expect(v.el.controlsShown).toBe(true);
        await v.wait(CONTROLS_IDLE_MS);
        expect(v.el.controlsShown).toBe(false);
        v.root.querySelector<HTMLButtonElement>('.shut')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
        await v.wait(0);
        expect(v.el.controlsShown).toBe(true);
    });

    it('a button press starts the wait again', async () => {
        const v = await mount();
        await v.wait(CONTROLS_IDLE_MS - 500);
        const zoomIn = v.root.querySelector<HTMLButtonElement>('.tool.zoom-in')!;
        zoomIn.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, pointerType: 'touch', bubbles: true, composed: true }));
        zoomIn.click();
        await v.wait(CONTROLS_IDLE_MS - 500);
        expect(v.el.controlsShown).toBe(true);
        await v.wait(500);
        expect(v.el.controlsShown).toBe(false);
    });
});
