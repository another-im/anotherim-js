// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import { type AimMediaViewer, type ViewerItem } from '../src/views/media-viewer.js';
import '../src/views/media-viewer.js';

/*
 * The viewer's full screen (the key and the button, refused or not), Ctrl+C
 * left to a field that has the caret, a two-finger pinch and a double tap
 * on a picture, and a sound's length read from the file.
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    delete (document as { fullscreenEnabled?: boolean }).fullscreenEnabled;
    delete (document as { fullscreenElement?: Element | null }).fullscreenElement;
    delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
});

function fakeStore() {
    let n = 0;
    const store = {
        state: { messages: [], openChat: 'pavel@another.im' },
        ui: new Ui(),
        openAttachment: vi.fn(async (url: string) => `blob:${++n}:${url}`),
        closeAttachment: vi.fn(),
        saveAttachment: vi.fn(async () => ''),
        copyImage: vi.fn(async () => undefined),
    };
    return store as unknown as Store & typeof store;
}

function item(i: number, kind: ViewerItem['kind'] = 'image', duration = 0): ViewerItem {
    const mime = kind === 'image' ? 'image/png' : kind === 'audio' ? 'audio/ogg' : 'video/mp4';
    return { key: `k${i}`, url: `https://x/${i}`, mime, name: `${i}`, kind, author: 'Pavel', ts: (i + 1) * 1_000_000, poster: '', duration } as ViewerItem;
}

async function mount(store: Store, items: ViewerItem[]): Promise<AimMediaViewer> {
    const el = document.createElement('aim-media-viewer') as AimMediaViewer;
    el.store = store;
    el.items = items;
    el.index = 0;
    document.body.appendChild(el);
    await el.updateComplete;
    await new Promise((r) => setTimeout(r, 0));
    await el.updateComplete;
    return el;
}

function canFullscreen(request: () => Promise<void>, exit: () => Promise<void>) {
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, writable: true, value: null });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, writable: true, value: request });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
}

const key = (target: EventTarget, k: string, over: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...over }));

describe('full screen', () => {
    it('F and the button go full screen and back; the button says which', async () => {
        const asked: string[] = [];
        canFullscreen(
            async () => void asked.push('enter'),
            async () => void asked.push('exit'),
        );
        const el = await mount(fakeStore(), [item(0), item(1, 'audio')]);
        const fs = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.fs');
        expect(fs()!.getAttribute('title')).toBe('Full screen');
        key(el, 'f');
        await Promise.resolve();
        expect(asked).toEqual(['enter']);
        // The engine says it went: the button turns to Exit.
        (document as { fullscreenElement: Element | null }).fullscreenElement = el;
        document.dispatchEvent(new Event('fullscreenchange'));
        await el.updateComplete;
        expect(fs()!.getAttribute('title')).toBe('Exit full screen');
        fs()!.click();
        await Promise.resolve();
        expect(asked).toEqual(['enter', 'exit']);
        // A sound has no full screen.
        el.go(1);
        await el.updateComplete;
        expect(fs()).toBeNull();
    });

    it('a refusal leaves the viewer as it is; with no Fullscreen API there is neither key nor button', async () => {
        let asked = 0;
        canFullscreen(
            async () => {
                asked++;
                throw new Error('no gesture');
            },
            async () => undefined,
        );
        const el = await mount(fakeStore(), [item(0)]);
        key(el, 'F');
        await new Promise((r) => setTimeout(r, 0));
        expect(asked).toBe(1);
        expect(el.isConnected).toBe(true);
        expect(el.shadowRoot!.querySelector('.tool.fs')!.getAttribute('title')).toBe('Full screen');
        delete (document as { fullscreenEnabled?: boolean }).fullscreenEnabled;
        const plain = await mount(fakeStore(), [item(0)]);
        expect(plain.shadowRoot!.querySelector('.tool.fs')).toBeNull();
        key(plain, 'f');
        expect(asked).toBe(1);
    });
});

describe('Ctrl+C while a field has the caret', () => {
    it('is the field’s: the picture is not copied; with the caret elsewhere it is', async () => {
        const store = fakeStore();
        store.ui.open('media-viewer', {});
        // Put on the page after the viewer, so not made inert behind it (modal-layer.ts):
        // a field still alive over the window, as a notice's.
        const field = document.createElement('input');
        await mount(store, [item(0)]);
        document.body.appendChild(field);
        field.focus();
        key(field, 'c', { ctrlKey: true });
        expect(store.copyImage).not.toHaveBeenCalled();
        field.blur();
        key(document.body, 'c', { ctrlKey: true });
        await Promise.resolve();
        expect(store.copyImage).toHaveBeenCalledTimes(1);
    });
});

describe('touch on a picture', () => {
    const scaleOf = (el: AimMediaViewer) => Number(/scale\(([\d.]+)\)/.exec(el.shadowRoot!.querySelector<HTMLImageElement>('img.photo')!.style.transform)![1]);

    it('two fingers spread apart zoom in; one lifted, the other carries on', async () => {
        const el = await mount(fakeStore(), [item(0)]);
        const stage = el.shadowRoot!.querySelector<HTMLElement>('.stage')!;
        stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        const touch = (type: string, id: number, x: number, y = 300) =>
            stage.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', bubbles: true, composed: true, clientX: x, clientY: y }));
        touch('pointerdown', 1, 400);
        touch('pointerdown', 2, 600);
        touch('pointermove', 1, 300);
        touch('pointermove', 2, 700);
        await el.updateComplete;
        // From 200 px apart to 400: twice the size.
        expect(scaleOf(el)).toBe(2);
        touch('pointerup', 2, 700);
        touch('pointermove', 1, 350);
        await el.updateComplete;
        expect(scaleOf(el)).toBe(2);
        touch('pointerup', 1, 350);
        await el.updateComplete;
        expect(scaleOf(el)).toBe(2);
    });

    it('a double tap zooms in at the point and another fits it again; a pointer the engine will not capture is no matter', async () => {
        const el = await mount(fakeStore(), [item(0)]);
        const stage = el.shadowRoot!.querySelector<HTMLElement>('.stage')!;
        stage.setPointerCapture = () => {
            throw new DOMException('no such pointer', 'NotFoundError');
        };
        const img = el.shadowRoot!.querySelector<HTMLElement>('img.photo')!;
        const tap = () => {
            const at = { pointerId: 4, pointerType: 'touch', bubbles: true, composed: true, clientX: 500, clientY: 300 };
            img.dispatchEvent(new PointerEvent('pointerdown', at));
            stage.dispatchEvent(new PointerEvent('pointerup', at));
        };
        tap();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1);
        tap();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(2);
        tap();
        tap();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1);
    });
});

describe('a sound', () => {
    it('shows the length its file says once read, and keeps the given one when the file says nothing', async () => {
        const el = await mount(fakeStore(), [item(0, 'audio'), item(1, 'audio', 65_000)]);
        const audio = () => el.shadowRoot!.querySelector('audio')!;
        const length = () => el.shadowRoot!.querySelector('.length')?.textContent;
        expect(length()).toBeUndefined();
        Object.defineProperty(audio(), 'duration', { configurable: true, value: 125.4 });
        audio().dispatchEvent(new Event('loadedmetadata'));
        await el.updateComplete;
        expect(length()).toBe('2:05');
        el.go(1);
        await new Promise((r) => setTimeout(r, 0));
        await el.updateComplete;
        Object.defineProperty(audio(), 'duration', { configurable: true, value: Infinity });
        audio().dispatchEvent(new Event('loadedmetadata'));
        await el.updateComplete;
        expect(length()).toBe('1:05');
    });
});

describe('Ctrl+C in the viewer (the user, 2026-11-01: "ctrl+c should copy image if viewer is opened")', () => {
    it('copies the picture whatever the layout: a Cyrillic с is read from the key\'s place', async () => {
        const store = fakeStore();
        store.ui.open('media-viewer', {});
        await mount(store, [item(0)]);
        key(document.body, 'с', { code: 'KeyC', ctrlKey: true });
        await Promise.resolve();
        expect(store.copyImage).toHaveBeenCalledTimes(1);
        expect(store.copyImage).toHaveBeenCalledWith('blob:1:https://x/0', 'image/png');
    });

    it('does nothing new on a video', async () => {
        const store = fakeStore();
        store.ui.open('media-viewer', {});
        const el = await mount(store, [item(0, 'video')]);
        const e = new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, composed: true, cancelable: true });
        document.body.dispatchEvent(e);
        key(el, 'c', { code: 'KeyC', metaKey: true });
        await Promise.resolve();
        expect(store.copyImage).not.toHaveBeenCalled();
        expect(e.defaultPrevented).toBe(false);
    });
});
