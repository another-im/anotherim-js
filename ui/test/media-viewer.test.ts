// @vitest-environment happy-dom
import { traceSink } from '../src/trace.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import { HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import { Attachments } from '../src/state/attachments.js';
import type { TackyApi } from '../src/protocol/api.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import { voicePlayback } from '../src/state/voice-playback.js';
import {
    type AimMediaViewer,
    type PlayFrom,
    type ViewerItem,
    viewAttachment,
    viewable,
    pagingOrder,
    viewerItemsOf,
} from '../src/views/media-viewer.js';
import { FileTooLarge } from '../src/state/android-files.js';
import { fakeFileShell } from './android-file-shell.js';
import '../src/views/message-row.js';
import '../src/views/media-viewer.js';

const CHAT = 'pavel@another.im';
const ACC = 'ann@another.im';
const base: Message = HISTORY[CHAT]![0]!;

function withAttachment(ts: number, over: Partial<Attachment> & Pick<Attachment, 'url'>): Message {
    return {
        ...base,
        timestamp: ts,
        is_outgoing: false,
        nick: 'Pavel',
        content: { type: 'media', caption: '', attachments: [attachment(over)] },
    } as Message;
}

const PHOTO = withAttachment(1_000_000, { url: 'https://x/a.jpg', type: 'image', name: 'a.jpg', mime: 'image/jpeg', size: 2048 });
const CLIP = withAttachment(2_000_000, { url: 'https://x/b.mp4', type: 'video', name: 'b.mp4', mime: 'video/mp4', thumb: 'data:image/webp;base64,UklGRg==' });
const SONG = withAttachment(3_000_000, { url: 'https://x/c.ogg', type: 'audio', name: 'c.ogg', mime: 'audio/ogg', duration: 65_000 });
const NOTES = withAttachment(4_000_000, { url: 'https://x/d.pdf', type: 'file', name: 'd.pdf', mime: 'application/pdf' });

const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, width: 640, height: 480, error: '' });

/** What the viewer asks of a store, counted. */
function fakeStore(messages: Message[] = []) {
    let n = 0;
    const opened: string[] = [];
    const closed: string[] = [];
    const saved: string[] = [];
    const store = {
        state: { messages, openChat: CHAT, activeAccount: ACC, chats: [] as Array<{ acc: string; jid: string; kind: string }>, roster: [] as Array<{ jid: string; name: string }>, transfers: {} },
        ui: new Ui(),
        /* `authors` for the forward bar's author: no names known. */
        feature: () => ({ names: () => ({}) }),
        openAttachment: vi.fn(async (url: string) => {
            const src = `blob:${++n}:${url}`;
            opened.push(src);
            return src;
        }),
        closeAttachment: vi.fn((src: string) => closed.push(src)),
        saveAttachment: vi.fn(async (url: string) => {
            saved.push(url);
            return '';
        }),
        copyImage: vi.fn(async (_src: string, _mime?: string) => undefined),
        /* A page not here yet is put to the auto-download rules (#236). */
        fetchPreview: vi.fn(),
    };
    return { store: store as unknown as Store & typeof store, opened, closed, saved };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

async function mountViewer(store: Store, items: ViewerItem[], index = 0): Promise<AimMediaViewer> {
    const el = document.createElement('aim-media-viewer');
    el.store = store;
    el.items = items;
    el.index = index;
    document.body.appendChild(el);
    await el.updateComplete;
    await settle();
    await el.updateComplete;
    return el;
}

function photos(n: number): ViewerItem[] {
    return Array.from({ length: n }, (_, i) => ({
        key: `k${i}`,
        url: `https://x/${i}.png`,
        mime: 'image/png',
        name: `${i}.png`,
        kind: 'image' as const,
        author: 'Pavel',
        ts: (i + 1) * 1_000_000,
        poster: '',
        duration: 0,
        size: 0,
    }));
}

const key = (el: HTMLElement, k: string, init: KeyboardEventInit = {}) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));

afterEach(() => {
    document.body.replaceChildren();
    delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    vi.restoreAllMocks();
});

describe('the media viewer: what it shows', () => {
    it('takes the pictures, videos and sounds of a chat, oldest first, and no other file', () => {
        const items = viewerItemsOf([PHOTO, NOTES, CLIP, SONG], CHAT);
        expect(items.map((i) => [i.kind, i.name])).toEqual([
            ['image', 'a.jpg'],
            ['video', 'b.mp4'],
            ['audio', 'c.ogg'],
        ]);
        expect(items[1]!.poster).toBe('data:image/webp;base64,UklGRg==');
        expect(items[2]!.duration).toBe(65_000);
        expect(items[0]!.author).toBe('Pavel');
    });

    it('leaves out a sticker: swiping through the photos never lands on one (#37)', () => {
        const sticker = { ...withAttachment(1_500_000, { url: 'https://x/s.webp', type: 'image', name: 's.webp', mime: 'image/webp' }), sticker: true } as Message;
        const items = viewerItemsOf([PHOTO, sticker, CLIP], CHAT);
        expect(items.map((i) => i.name)).toEqual(['a.jpg', 'b.mp4']);
        const { store } = fakeStore([PHOTO, sticker, CLIP]);
        // A tap on the sticker itself is no way into the photos either: it is shown alone.
        expect(viewAttachment(store, 'https://x/s.webp', 'image/webp', 'image')).toBe(true);
        expect((store.ui.state.sheets[0]!.props.items as ViewerItem[]).map((i) => i.url)).toEqual(['https://x/s.webp']);
    });

    it('opens from a row for each kind: a tap on a picture, the button over a video and a sound', async () => {
        const { store } = fakeStore([PHOTO, CLIP, SONG]);
        const asked: Array<{ url: string; mime: string; kind: string }> = [];
        const rows = await Promise.all(
            [
                [PHOTO, 'https://x/a.jpg'],
                [CLIP, 'https://x/b.mp4'],
                [SONG, 'https://x/c.ogg'],
            ].map(async ([m, url]) => {
                const row = document.createElement('aim-message-row');
                row.message = m as Message;
                row.transfers = { [url as string]: done(`blob:row:${url}`) };
                row.addEventListener('open-attachment', (e) => asked.push((e as CustomEvent).detail));
                document.body.appendChild(row);
                await row.updateComplete;
                return row;
            }),
        );
        rows[0]!.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!.click();
        rows[1]!.shadowRoot!.querySelector<HTMLButtonElement>('.player .expand')!.click();
        rows[2]!.shadowRoot!.querySelector<HTMLButtonElement>('.sound .expand')!.click();
        // The inline players stay what they were.
        expect(rows[1]!.shadowRoot!.querySelector('video.clip')).not.toBeNull();
        expect(rows[2]!.shadowRoot!.querySelector('aim-voice-note')).not.toBeNull();
        expect(asked).toEqual([
            { url: 'https://x/a.jpg', mime: 'image/jpeg', kind: 'image' },
            { url: 'https://x/b.mp4', mime: 'video/mp4', kind: 'video' },
            { url: 'https://x/c.ogg', mime: 'audio/ogg', kind: 'audio' },
        ]);
        for (const [i, a] of asked.entries()) {
            expect(viewAttachment(store, a.url, a.mime, a.kind)).toBe(true);
            const sheets = store.ui.state.sheets;
            // One viewer at a time: a second open replaces the first.
            expect(sheets.map((s) => s.kind)).toEqual(['media-viewer']);
            expect(sheets[0]!.props.index).toBe(i);
            expect((sheets[0]!.props.items as ViewerItem[]).map((v) => v.kind)).toEqual(['image', 'video', 'audio']);
        }
    });

    it('shows an attachment that is not among the chat rows alone, and declines a plain file', () => {
        const { store } = fakeStore([PHOTO]);
        expect(viewAttachment(store, 'https://y/elsewhere.webm', 'video/webm', 'video')).toBe(true);
        const items = store.ui.state.sheets[0]!.props.items as ViewerItem[];
        expect(items.map((i) => [i.url, i.kind])).toEqual([['https://y/elsewhere.webm', 'video']]);
        expect(viewAttachment(store, 'https://y/x.pdf', 'application/pdf', 'file')).toBe(false);
    });

    it('draws a picture as an <img>, a video with its poster and controls, a sound with its name and length', async () => {
        const { store } = fakeStore();
        const items = viewerItemsOf([PHOTO, CLIP, SONG], CHAT);
        const el = await mountViewer(store, items, 0);
        const root = el.shadowRoot!;
        const img = root.querySelector<HTMLImageElement>('img.photo')!;
        expect(img.getAttribute('src')).toMatch(/^blob:/);
        expect(root.querySelector('aim-sheet')!.hasAttribute('stage')).toBe(true);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('a.jpg');
        expect(root.querySelector('.band .info .name')!.textContent).toBe('a.jpg');
        expect(root.querySelector('.band .info .meta')!.textContent).toMatch(/^Pavel · .+, \d{1,2}:\d{2}.* · \S+/);
        el.go(1);
        await settle();
        await el.updateComplete;
        const video = root.querySelector<HTMLVideoElement>('video.movie')!;
        expect(video.hasAttribute('controls')).toBe(true);
        expect(video.hasAttribute('playsinline')).toBe(true);
        expect(video.getAttribute('poster')).toBe('data:image/webp;base64,UklGRg==');
        el.go(2);
        await settle();
        await el.updateComplete;
        expect(root.querySelector('audio')!.hasAttribute('controls')).toBe(true);
        expect(root.querySelector('.sound .name')!.textContent).toBe('c.ogg');
        expect(root.querySelector('.sound .length')!.textContent).toBe('1:05');
        // Never a frame or an object, for any kind.
        expect(root.querySelector('iframe, object, embed')).toBeNull();
    });
});

describe('the media viewer: moving through a chat', () => {
    it('says where it is, steps with the buttons and the arrow keys, and stops at the ends', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(17), 2);
        const root = el.shadowRoot!;
        expect(root.querySelector('.pos')!.textContent).toBe('3 of 17');
        root.querySelector<HTMLButtonElement>('.next')!.click();
        await el.updateComplete;
        expect(root.querySelector('.pos')!.textContent).toBe('4 of 17');
        root.querySelector<HTMLButtonElement>('.prev')!.click();
        root.querySelector<HTMLButtonElement>('.prev')!.click();
        await el.updateComplete;
        expect(root.querySelector('.pos')!.textContent).toBe('2 of 17');
        key(el, 'ArrowRight');
        await el.updateComplete;
        expect(el.current!.key).toBe('k2');
        key(el, 'ArrowLeft');
        key(el, 'ArrowLeft');
        key(el, 'ArrowLeft');
        await el.updateComplete;
        expect(el.current!.key).toBe('k0');
        expect(root.querySelector<HTMLButtonElement>('.prev')!.disabled).toBe(true);
        key(el, 'End');
        await el.updateComplete;
        expect(root.querySelector('.pos')!.textContent).toBe('17 of 17');
        expect(root.querySelector<HTMLButtonElement>('.next')!.disabled).toBe(true);
        key(el, 'Home');
        await el.updateComplete;
        expect(el.current!.key).toBe('k0');
    });

    it('steps on a swipe across the stage and closes on a swipe down', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(3), 1);
        const stage = el.shadowRoot!.querySelector<HTMLElement>('.stage')!;
        const swipe = (dx: number, dy: number) => {
            const at = { pointerId: 1, pointerType: 'touch', bubbles: true, composed: true };
            stage.dispatchEvent(new PointerEvent('pointerdown', { ...at, clientX: 200, clientY: 200 }));
            stage.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: 200 + dx, clientY: 200 + dy }));
            stage.dispatchEvent(new PointerEvent('pointerup', { ...at, clientX: 200 + dx, clientY: 200 + dy }));
        };
        swipe(-120, 5);
        expect(el.current!.key).toBe('k2');
        swipe(120, -5);
        expect(el.current!.key).toBe('k1');
        let closed = 0;
        el.addEventListener('close', () => closed++);
        swipe(4, 160);
        expect(closed).toBe(1);
    });

    it('zooms a picture with the keys and the wheel, and a click goes back to fit', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(1));
        const root = el.shadowRoot!;
        const transform = () => root.querySelector<HTMLImageElement>('img.photo')!.style.transform;
        expect(transform()).toContain('scale(1)');
        key(el, '+');
        await el.updateComplete;
        expect(transform()).toContain('scale(1.5)');
        key(el, '0');
        await el.updateComplete;
        expect(transform()).toContain('scale(1)');
        root.querySelector('.stage')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true, cancelable: true }));
        await el.updateComplete;
        expect(transform()).not.toContain('scale(1)');
        click(el, 500, 300);
        await el.updateComplete;
        expect(transform()).toContain('scale(1)');
        // Never below fit.
        key(el, '-');
        await el.updateComplete;
        expect(transform()).toContain('scale(1)');
    });
});

/** A mouse press on the picture, let go at `to` (where it went down when not given), and the click after it. */
function click(el: AimMediaViewer, x: number, y: number, to = { x, y }) {
    const root = el.shadowRoot!;
    const stage = root.querySelector<HTMLElement>('.stage')!;
    const at = { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, composed: true };
    root.querySelector('img.photo')!.dispatchEvent(new PointerEvent('pointerdown', { ...at, clientX: x, clientY: y }));
    stage.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: to.x, clientY: to.y }));
    stage.dispatchEvent(new PointerEvent('pointerup', { ...at, clientX: to.x, clientY: to.y }));
    root.querySelector('img.photo')!.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: to.x, clientY: to.y }));
}

describe('the media viewer: zoom by a click and by the buttons (#30)', () => {
    const scaleOf = (el: AimMediaViewer) => Number(/scale\(([\d.]+)\)/.exec(el.shadowRoot!.querySelector<HTMLImageElement>('img.photo')!.style.transform)![1]);

    it('a click on the picture shows it at real size, at the point clicked; another fits it again', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(2));
        const img = el.shadowRoot!.querySelector<HTMLImageElement>('img.photo')!;
        Object.defineProperty(img, 'naturalWidth', { value: 3000, configurable: true });
        Object.defineProperty(img, 'clientWidth', { value: 1000, configurable: true });
        el.shadowRoot!.querySelector<HTMLElement>('.stage')!.getBoundingClientRect = () =>
            ({ left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
        click(el, 700, 300);
        await el.updateComplete;
        expect(scaleOf(el)).toBe(3);
        // The point under the pointer stays put: 200 px right of the centre, three times over.
        expect(img.style.transform).toContain('translate(-400px, 0px)');
        expect(el.shadowRoot!.querySelector('.pct')!.textContent).toBe('100%');
        click(el, 700, 300);
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1);
        expect(el.shadowRoot!.querySelector('.pct')!.textContent).toBe('33%');
        // Nothing stepped or closed.
        expect(el.current!.key).toBe('k0');
    });

    it('a pan of a zoomed picture let go away from where it began is no click: the zoom stays', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(1));
        click(el, 500, 300);
        await el.updateComplete;
        expect(scaleOf(el)).toBe(2);
        click(el, 500, 300, { x: 560, y: 340 });
        await el.updateComplete;
        expect(scaleOf(el)).toBe(2);
        expect(el.shadowRoot!.querySelector<HTMLImageElement>('img.photo')!.style.transform).toContain('translate(');
        // A touch's single tap is no zoom (a double tap is).
        const stage = el.shadowRoot!.querySelector<HTMLElement>('.stage')!;
        key(el, '0');
        await el.updateComplete;
        const at = { pointerId: 3, pointerType: 'touch', bubbles: true, composed: true, clientX: 500, clientY: 300 };
        el.shadowRoot!.querySelector('img.photo')!.dispatchEvent(new PointerEvent('pointerdown', at));
        stage.dispatchEvent(new PointerEvent('pointerup', at));
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1);
    });

    it('the bottom-right buttons zoom out, in, and back to fit; each stops where it must', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(1));
        const root = el.shadowRoot!;
        const out = root.querySelector<HTMLButtonElement>('.tool.zoom-out')!;
        const inn = root.querySelector<HTMLButtonElement>('.tool.zoom-in')!;
        expect(out.disabled).toBe(true);
        expect(root.querySelector('.pct')!.textContent).toBe('100%');
        inn.click();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1.5);
        expect(out.disabled).toBe(false);
        inn.click();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(2.25);
        out.click();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1.5);
        for (let i = 0; i < 10; i++) inn.click();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(8);
        expect(inn.disabled).toBe(true);
        root.querySelector<HTMLButtonElement>('.pct')!.click();
        await el.updateComplete;
        expect(scaleOf(el)).toBe(1);
        expect(out.disabled).toBe(true);
    });

    it('offers the zoom buttons for a picture only', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, viewerItemsOf([PHOTO, CLIP, SONG], CHAT), 0);
        expect(el.shadowRoot!.querySelector('.zoom')).not.toBeNull();
        for (const at of [1, 2]) {
            el.go(at);
            await settle();
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.zoom')).toBeNull();
        }
    });

    it('the cursor says what a click does: zoom in at fit, zoom out when zoomed, a grab while dragging', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(1));
        const root = el.shadowRoot!;
        const img = () => root.querySelector<HTMLImageElement>('img.photo')!;
        const stage = root.querySelector<HTMLElement>('.stage')!;
        expect(img().classList.contains('zoomed')).toBe(false);
        click(el, 500, 300);
        await el.updateComplete;
        expect(img().classList.contains('zoomed')).toBe(true);
        const at = { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, composed: true };
        img().dispatchEvent(new PointerEvent('pointerdown', { ...at, clientX: 500, clientY: 300 }));
        stage.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: 540, clientY: 300 }));
        await el.updateComplete;
        expect(stage.classList.contains('panning')).toBe(true);
        stage.dispatchEvent(new PointerEvent('pointerup', { ...at, clientX: 540, clientY: 300 }));
        await el.updateComplete;
        expect(stage.classList.contains('panning')).toBe(false);
        expect(img().classList.contains('zoomed')).toBe(true);
        // The rules behind the classes.
        const css = (el.constructor as typeof AimMediaViewer & { styles: Array<{ cssText: string }> }).styles.map((x) => x.cssText).join('\n');
        expect(css).toMatch(/\.photo \{[^}]*cursor: zoom-in/);
        expect(css).toMatch(/\.photo\.zoomed \{[^}]*cursor: zoom-out/);
        expect(css).toMatch(/\.stage\.panning \.photo \{[^}]*cursor: grabbing/);
    });
});

describe('the media viewer: its own close and the focus (#29, #31)', () => {
    it('draws its own round close button over the picture, and none in the header', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(2));
        let closed = 0;
        el.addEventListener('close', () => closed++);
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        expect(sheet.hasAttribute('own-close')).toBe(true);
        expect(sheet.shadowRoot!.querySelector('.x')).toBeNull();
        const shut = el.shadowRoot!.querySelector<HTMLButtonElement>('.frame > .shut')!;
        expect(shut.title).toBe('Close');
        shut.click();
        expect(closed).toBe(1);
        expect(el.current!.key).toBe('k0');
    });

    // The user, 2026-10-25: "file name - above 'You 25 October 2.4 MB'
    // (bottom left). counter - after file info, in same area. control
    // buttons, like zoom, copy, save - bottom right. close button - top
    // right. top right - only close button, yes."
    it('keeps the top for the close alone: the sheet bare, no title, nothing slotted into its header', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(3), 1);
        const root = el.shadowRoot!;
        const sheet = root.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        expect(sheet.hasAttribute('bare')).toBe(true);
        expect(root.querySelector('[slot]')).toBeNull();
        // The sheet's heading names the dialog for a screen reader; bare hides its h2.
        expect(sheet.getAttribute('heading')).toBe('1.png');
        const css = (sheet.constructor as unknown as { styles: Array<{ cssText: string }> }).styles.map((x) => x.cssText).join('\n');
        expect(css).toMatch(/:host\(\[bare\]\) h2 \{[^}]*display: none/);
        // Only the close is outside the stage and the band.
        const loose = [...root.querySelectorAll('.frame > *')].filter((x) => !x.matches('.stage, .band'));
        expect(loose.map((x) => x.className.trim())).toEqual(['shut']);
    });

    it('the bottom band: the name over author · date · size, the counter after them, the tools at the right in order', async () => {
        const { store } = fakeStore();
        const items = photos(12).map((p) => ({
            ...p,
            author: 'You',
            ts: Date.UTC(2026, 9, 25, 12, 0) * 1000,
            size: 2.4 * 1024 * 1024,
            source: { acc: ACC, chat: CHAT, message: PHOTO },
        }));
        const el = await mountViewer(store, items, 2);
        const root = el.shadowRoot!;
        const band = root.querySelector('.band')!;
        const info = band.querySelector('.info')!;
        expect(info.querySelector('.file .name')!.textContent).toBe('2.png');
        const meta = info.querySelector('.file .meta')!.textContent!;
        expect(meta.split(' · ')).toHaveLength(3);
        expect(meta).toMatch(/^You · .*25.*, \d{1,2}:\d{2}.* · 2\.4 MB$/);
        expect(info.querySelector('.file + .pos')!.textContent).toBe('3 of 12');
        const tools = [...band.querySelectorAll('.tools button')].map((b) => b.classList[1]);
        expect(tools.filter((c) => c !== 'fs')).toEqual(['zoom-out', 'pct', 'zoom-in', 'forward', 'copy', 'save']);
        expect(band.lastElementChild!.classList.contains('tools')).toBe(true);
    });

    it('says only what it knows: the kind for a nameless item, no counter for one, no empty parts', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, [{ ...photos(1)[0]!, name: '', author: '', ts: 0, size: 2048 }]);
        const root = el.shadowRoot!;
        expect(root.querySelector('.info .name')!.textContent).toBe('Photo');
        expect(root.querySelector('.info .meta')!.textContent).toBe('2.0 KB');
        expect(root.querySelector('.pos')).toBeNull();
        expect(root.querySelector('.step')).toBeNull();
    });

    it('lets a video or a sound end above the band, so their own controls are not under it', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, viewerItemsOf([PHOTO, CLIP, SONG], CHAT), 1);
        await settle();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.frame')!.classList.contains('video')).toBe(true);
        const css = (el.constructor as typeof AimMediaViewer & { styles: Array<{ cssText: string }> }).styles.map((x) => x.cssText).join('\n');
        expect(css).toMatch(/\.frame\.video \.stage,\s*\.frame\.audio \.stage \{[^}]*grid-area: 1 \/ 1 \/ 2 \/ 2/);
        expect(css).toMatch(/\.stage \{[^}]*grid-area: 1 \/ 1 \/ 3 \/ 2/);
        el.go(2);
        await settle();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.frame')!.classList.contains('audio')).toBe(true);
        expect(el.shadowRoot!.querySelector('.zoom, .tool.copy')).toBeNull();
        expect(el.shadowRoot!.querySelector('.tool.save')).not.toBeNull();
    });

    it('closes on a click in the margin round the picture (the backdrop)', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(2));
        let closed = 0;
        el.addEventListener('close', () => closed++);
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        await sheet.updateComplete;
        sheet.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        expect(closed).toBe(1);
    });

    it('has the focus inside it once open, so the arrow keys step at once', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, photos(3));
        await settle();
        const stage = el.shadowRoot!.querySelector<HTMLElement>('.stage')!;
        expect(stage.getAttribute('tabindex')).toBe('-1');
        expect(el.shadowRoot!.activeElement).toBe(stage);
        key(stage, 'ArrowRight');
        await el.updateComplete;
        expect(el.current!.key).toBe('k1');
    });

    it('takes its keys whatever has the focus while it is the top layer, a field under it included (the user, 2026-10-24)', async () => {
        const { store } = fakeStore();
        store.ui.open('media-viewer', {});
        // The composer under the viewer, with the caret in it.
        const field = document.createElement('textarea');
        field.value = 'half a line';
        document.body.appendChild(field);
        const el = await mountViewer(store, photos(3));
        let closed = 0;
        el.addEventListener('close', () => closed++);
        // Fallen to the body: steps.
        (el.shadowRoot!.activeElement as HTMLElement | null)?.blur();
        expect(key(document.body, 'ArrowRight')).toBe(false);
        await el.updateComplete;
        expect(el.current!.key).toBe('k1');
        // In the field under it: steps too, the field never hears it, and the focus comes into the viewer.
        field.focus();
        const heard: string[] = [];
        field.addEventListener('keydown', (e) => heard.push(e.key));
        expect(key(field, 'ArrowRight')).toBe(false);
        await el.updateComplete;
        expect(el.current!.key).toBe('k2');
        expect(el.shadowRoot!.activeElement).toBe(el.shadowRoot!.querySelector('.stage'));
        field.focus();
        expect(key(field, 'ArrowLeft')).toBe(false);
        await el.updateComplete;
        expect(el.current!.key).toBe('k1');
        // Escape from the field closes the viewer (a step back), and leaves the field alone.
        field.focus();
        expect(key(field, 'Escape')).toBe(false);
        expect(closed).toBe(1);
        expect(heard).toEqual([]);
        expect(field.value).toBe('half a line');
        // A key the viewer has no use for is the field's.
        expect(key(field, 'a')).toBe(true);
        expect(heard).toEqual(['a']);
    });

    it("leaves the keys to whatever lies over it: a sheet, the shell's add-account sheet, the app lock", async () => {
        const { store } = fakeStore();
        store.ui.open('media-viewer', {});
        const el = await mountViewer(store, photos(3));
        let closed = 0;
        el.addEventListener('close', () => closed++);
        (el.shadowRoot!.activeElement as HTMLElement | null)?.blur();
        const step = async (k = 'ArrowRight') => {
            key(document.body, k);
            await el.updateComplete;
            return el.current!.key;
        };
        store.ui.open('forward', {});
        expect(await step()).toBe('k0');
        expect(await step('Escape')).toBe('k0');
        store.ui.closeKind('forward');
        store.ui.shellModal = true;
        expect(await step()).toBe('k0');
        store.ui.shellModal = false;
        el.inert = true;
        expect(await step()).toBe('k0');
        el.inert = false;
        expect(closed).toBe(0);
        expect(await step()).toBe('k1');
    });
});

describe('the media viewer: a click around the item', () => {
    /** The stage, 1000 by 600, and a press let go on `to` (the press's own target when not given). */
    async function stageOf(items: ViewerItem[], index: number) {
        const { store } = fakeStore();
        const el = await mountViewer(store, items, index);
        const stage = el.shadowRoot!.querySelector<HTMLElement>('.stage')!;
        stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0, toJSON: () => ({}) });
        let closed = 0;
        el.addEventListener('close', () => closed++);
        const press = (on: Element, x: number, y: number, to = { x, y }, pointerType = 'mouse') => {
            const at = { pointerId: 1, pointerType, button: 0, bubbles: true, composed: true };
            on.dispatchEvent(new PointerEvent('pointerdown', { ...at, clientX: x, clientY: y }));
            stage.dispatchEvent(new PointerEvent('pointermove', { ...at, clientX: to.x, clientY: to.y }));
            // Captured by the stage: the rest goes to it, wherever the pointer is.
            stage.dispatchEvent(new PointerEvent('pointerup', { ...at, clientX: to.x, clientY: to.y }));
            stage.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: to.x, clientY: to.y }));
        };
        return { el, stage, press, closed: () => closed };
    }

    it('closes on a click or a tap on the backdrop left, right, above and below the picture', async () => {
        for (const [x, y] of [
            [150, 300],
            [850, 300],
            [500, 20],
            [500, 580],
        ] as const) {
            const v = await stageOf(photos(3), 1);
            v.press(v.stage, x, y);
            expect(v.closed(), `${x},${y}`).toBe(1);
            expect(v.el.current!.key).toBe('k1');
            document.body.replaceChildren();
        }
        const v = await stageOf(photos(1), 0);
        v.press(v.stage, 300, 300, undefined, 'touch');
        expect(v.closed()).toBe(1);
    });

    it("steps on a click in the arrow's strip at either side", async () => {
        const v = await stageOf(photos(3), 1);
        v.press(v.stage, 990, 300);
        await v.el.updateComplete;
        expect(v.el.current!.key).toBe('k2');
        v.press(v.stage, 20, 100);
        await v.el.updateComplete;
        expect(v.el.current!.key).toBe('k1');
        expect(v.closed()).toBe(0);
    });

    it('closes from the strip where there is nothing more that way', async () => {
        const v = await stageOf(photos(3), 2);
        v.press(v.stage, 990, 300);
        expect(v.closed()).toBe(1);
        expect(v.el.current!.key).toBe('k2');
        const first = await stageOf(photos(3), 0);
        first.press(first.stage, 10, 300);
        expect(first.closed()).toBe(1);
        expect(first.el.current!.key).toBe('k0');
    });

    it('does not close on a click on the picture, nor on a drag from the picture or the backdrop', async () => {
        const v = await stageOf(photos(3), 1);
        const img = v.el.shadowRoot!.querySelector('img.photo')!;
        v.press(img, 500, 300);
        v.press(img, 500, 300, { x: 150, y: 300 });
        v.press(img, 500, 300, { x: 990, y: 300 });
        v.press(v.stage, 150, 300, { x: 170, y: 310 });
        await v.el.updateComplete;
        expect(v.closed()).toBe(0);
        expect(v.el.current!.key).toBe('k1');
        // Nor on a press with another button, or a click with no press before it.
        v.stage.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2, pointerType: 'mouse', button: 2, bubbles: true, composed: true, clientX: 150, clientY: 300 }));
        v.stage.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, pointerType: 'mouse', button: 2, bubbles: true, composed: true, clientX: 150, clientY: 300 }));
        v.stage.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: 150, clientY: 300 }));
        expect(v.closed()).toBe(0);
    });
});

describe('the media viewer: memory', () => {
    it('holds the item shown and its picture neighbours, and gives back what it walks away from', async () => {
        const { store, opened, closed } = fakeStore();
        const el = await mountViewer(store, photos(6), 0);
        expect(Object.keys(el.held).sort()).toEqual(['k0', 'k1']);
        el.go(3);
        await settle();
        await el.updateComplete;
        expect(Object.keys(el.held).sort()).toEqual(['k2', 'k3', 'k4']);
        // k0 and k1 went back the moment they were two away.
        expect(closed).toEqual(opened.slice(0, 2));
        expect(Object.values(el.held).every((src) => !closed.includes(src))).toBe(true);
    });

    it('fetches a video only once it is shown, not as a neighbour', async () => {
        const { store } = fakeStore();
        const items = viewerItemsOf([PHOTO, CLIP], CHAT);
        await mountViewer(store, items, 0);
        expect(store.openAttachment.mock.calls.map((c) => c[0])).toEqual(['https://x/a.jpg']);
    });

    it('closes on Escape, and every url it held is revoked as it goes', async () => {
        const { store, opened, closed } = fakeStore();
        const el = await mountViewer(store, photos(3), 1);
        let closes = 0;
        el.addEventListener('close', () => closes++);
        const sheet = el.shadowRoot!.querySelector('aim-sheet')!;
        sheet.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        expect(closes).toBe(1);
        el.remove();
        expect(opened.length).toBe(3);
        expect([...closed].sort()).toEqual([...opened].sort());
    });

    it('gives back a url that arrives after the reader has moved on', async () => {
        const { store, closed } = fakeStore();
        let resolve: (src: string) => void = () => {};
        store.openAttachment.mockImplementationOnce(() => new Promise<string>((r) => (resolve = r)));
        const el = await mountViewer(store, photos(5), 0);
        el.go(4);
        resolve('blob:late');
        await settle();
        expect(closed).toContain('blob:late');
        expect(Object.values(el.held)).not.toContain('blob:late');
    });
});

describe('the media viewer: what it will not show', () => {
    it('says an SVG or an HTML page called a picture cannot be shown, without fetching it, and offers Save', async () => {
        const { store, saved } = fakeStore();
        const items: ViewerItem[] = [
            { ...photos(1)[0]!, key: 's', mime: 'image/svg+xml', name: 'x.svg' },
            { ...photos(1)[0]!, key: 'h', mime: 'text/html', name: 'x.html' },
        ];
        expect(items.map(viewable)).toEqual([false, false]);
        const el = await mountViewer(store, items, 0);
        const root = el.shadowRoot!;
        expect(store.openAttachment).not.toHaveBeenCalled();
        expect(root.querySelector('.unsupported')!.textContent).toContain('This file cannot be shown here.');
        expect(root.querySelector('img.photo')).toBeNull();
        root.querySelector<HTMLButtonElement>('.unsupported .save')!.click();
        await settle();
        expect(saved).toEqual(['https://x/0.png']);
        el.go(1);
        await el.updateComplete;
        expect(root.querySelector('.unsupported')).not.toBeNull();
    });

    it('turns a video the engine cannot decode into the same notice, with no broken player left', async () => {
        const { store, closed } = fakeStore();
        const el = await mountViewer(store, viewerItemsOf([CLIP], CHAT), 0);
        const root = el.shadowRoot!;
        const video = root.querySelector('video.movie')!;
        const src = video.getAttribute('src')!;
        video.dispatchEvent(new Event('error'));
        await el.updateComplete;
        expect(root.querySelector('video')).toBeNull();
        expect(root.querySelector('.unsupported')).not.toBeNull();
        expect(closed).toContain(src);
    });

    it("says and logs the engine's reason when a video will not play", async () => {
        const { store } = fakeStore();
        const lines: string[] = [];
        traceSink((level, text) => void lines.push(`${level} ${text}`));
        try {
            const el = await mountViewer(store, viewerItemsOf([CLIP], CHAT), 0);
            const root = el.shadowRoot!;
            const video = root.querySelector('video.movie')!;
            Object.defineProperty(video, 'error', { value: { code: 4, message: 'no decoder for video/x-h265' } });
            video.dispatchEvent(new Event('error'));
            await el.updateComplete;
            expect(root.querySelector('.unsupported')!.getAttribute('title')).toBe('unsupported: no decoder for video/x-h265');
            expect(lines.some((l) => l.startsWith('warning') && l.includes('unsupported: no decoder for video/x-h265'))).toBe(true);
        } finally {
            traceSink(null);
        }
    });

    it('starts a decoder that failed on the way anew, once, then says so and offers another player where there is one', async () => {
        for (const app of [true, false]) {
            const { store, closed } = fakeStore();
            const openAttachmentOnDevice = vi.fn(async () => undefined);
            Object.assign(store, { canShareFiles: app, openAttachmentOnDevice, backend: {} });
            const el = await mountViewer(store, viewerItemsOf([CLIP], CHAT), 0);
            const root = el.shadowRoot!;
            const video = root.querySelector<HTMLVideoElement>('video.movie')!;
            const load = vi.fn();
            video.load = load;
            Object.defineProperty(video, 'error', { value: { code: 3, message: 'PIPELINE_ERROR_DECODE' } });
            video.dispatchEvent(new Event('error'));
            await el.updateComplete;
            expect(load).toHaveBeenCalledTimes(1);
            expect(root.querySelector('.unsupported')).toBeNull();
            expect(closed).toEqual([]);
            video.dispatchEvent(new Event('error'));
            await el.updateComplete;
            expect(load).toHaveBeenCalledTimes(1);
            const open = root.querySelector<HTMLButtonElement>('.unsupported .open');
            expect(!!open).toBe(app);
            open?.click();
            expect(openAttachmentOnDevice.mock.calls).toEqual(app ? [['https://x/b.mp4', 'b.mp4', 'video/mp4']] : []);
            el.remove();
        }
    });

    it('offers Try again when the bytes could not be fetched', async () => {
        const { store } = fakeStore();
        store.openAttachment.mockRejectedValueOnce(new Error('404'));
        const el = await mountViewer(store, photos(1), 0);
        const root = el.shadowRoot!;
        expect(root.querySelector('.failed')!.textContent).toContain('Could not fetch it');
        root.querySelector<HTMLButtonElement>('.retry')!.click();
        await settle();
        await el.updateComplete;
        expect(root.querySelector('img.photo')).not.toBeNull();
    });

    it('types every blob with safeBlobType: a script-bearing type is never the blob a viewer gets', async () => {
        const blobs: Blob[] = [];
        vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
            blobs.push(b as Blob);
            return `blob:${blobs.length}`;
        });
        const api = { fileRead: async () => new Uint8Array([60, 115, 118, 103, 62]) } as unknown as TackyApi;
        const att = new Attachments(api, () => {});
        for (const [i, mime] of ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'image/png', 'video/webm; codecs=vp9'].entries()) {
            await att.full(`p2p:abc/x${i}`, mime);
        }
        expect(blobs.map((b) => b.type)).toEqual([
            'application/octet-stream',
            'application/octet-stream',
            'application/octet-stream',
            'image/png',
            'video/webm',
        ]);
        // And `revoke` gives one back before the chat's release: the media
        // cache keeps it for the next open and revokes it only when it is
        // evicted, once.
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        att.revoke('blob:4');
        att.revoke('blob:4');
        expect(revoke).not.toHaveBeenCalled();
        // The four still open stay (pinned), whatever the quota.
        att.useMediaQuota(0);
        expect(revoke.mock.calls).toEqual([['blob:4']]);
    });
});

describe('the media viewer in the Android app: Save', () => {
    /** The fake store with the Android app's two doors, each recorded. */
    function androidStore(messages: Message[] = []) {
        const base = fakeStore(messages);
        const shared: Array<[string, string, string]> = [];
        const savedWith: Array<[string, string, string]> = [];
        const toasts: string[] = [];
        const store = Object.assign(base.store, {
            canShareFiles: true,
            saveAttachment: vi.fn(async (url: string, name: string, mime: string) => {
                savedWith.push([url, name, mime]);
                return name;
            }),
            shareAttachment: vi.fn(async (url: string, name: string, mime: string) => {
                shared.push([url, name, mime]);
            }),
        });
        vi.spyOn(store.ui, 'toast').mockImplementation((text) => void toasts.push(text));
        return { store, shared, savedWith, toasts };
    }

    it('offers Save and Forward, no Share (the user, 2026-11-06), and Save puts the file in Downloads', async () => {
        fakeFileShell();
        const { store, savedWith, toasts } = androidStore();
        const el = await mountViewer(store, viewerItemsOf([CLIP], CHAT, ACC), 0);
        const root = el.shadowRoot!;
        expect(root.querySelector('.tool.save')).not.toBeNull();
        expect(root.querySelector('.tool.forward')).not.toBeNull();
        expect(root.querySelector('.share')).toBeNull();
        // Full screen stays off in the Android app.
        expect(root.querySelector('.fs')).toBeNull();
        expect(root.querySelector('video')!.getAttribute('controlslist')).toBe('nofullscreen');
        root.querySelector<HTMLButtonElement>('.tool.save')!.click();
        await settle();
        expect(savedWith).toEqual([['https://x/b.mp4', 'b.mp4', 'video/mp4']]);
        expect(toasts).toEqual(['Saved to Downloads']);
    });

    it('says a file is too large rather than that it failed', async () => {
        fakeFileShell();
        const { store, toasts } = androidStore();
        store.saveAttachment.mockRejectedValueOnce(new FileTooLarge());
        const el = await mountViewer(store, viewerItemsOf([CLIP], CHAT), 0);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.save')!.click();
        await settle();
        expect(toasts).toEqual(['This file is too large to save from here.']);
    });

    it('says when the shell could not save', async () => {
        fakeFileShell();
        const { store, toasts } = androidStore();
        store.saveAttachment.mockRejectedValueOnce(new Error('Downloads refused the file'));
        const el = await mountViewer(store, viewerItemsOf([PHOTO], CHAT), 0);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.save')!.click();
        await settle();
        expect(toasts).toEqual(['Could not save the file.']);
    });

    it('offers Save and Forward on a file it cannot show, too, and never the share sheet', async () => {
        fakeFileShell();
        const { store, shared } = androidStore();
        const odd = withAttachment(5_000_000, { url: 'https://x/e.svg', type: 'image', name: 'e.svg', mime: 'image/svg+xml' });
        const el = await mountViewer(store, viewerItemsOf([odd], CHAT, ACC), 0);
        const notice = el.shadowRoot!.querySelector('.notice.unsupported')!;
        expect(notice.querySelector('.btn.save')).not.toBeNull();
        expect(notice.querySelector('.btn.share')).toBeNull();
        notice.querySelector<HTMLButtonElement>('.btn.forward')!.click();
        await settle();
        expect(shared).toEqual([]);
        expect(store.ui.state.sheets.map((x) => x.kind)).toEqual(['forward']);
        expect(store.ui.state.sheets[0]!.props).toMatchObject({ acc: ACC, chat: CHAT, messageKey: keyOf(odd) });
    });
});

describe('the media viewer: Forward', () => {
    it('on every platform: the forward picker for the message the item came in, the viewer closed first', async () => {
        const { store } = fakeStore();
        const items = viewerItemsOf([PHOTO, CLIP, SONG], CHAT, ACC);
        store.ui.open('media-viewer', { items, index: 1 });
        const el = await mountViewer(store, items, 1);
        const tool = el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.forward')!;
        expect(tool.title).toBe('Forward…');
        tool.click();
        const sheets = store.ui.state.sheets;
        expect(sheets.map((x) => x.kind)).toEqual(['forward']);
        expect(sheets[0]!.props).toMatchObject({ acc: ACC, chat: CHAT, messageKey: keyOf(CLIP), encryptedFiles: 0 });
        expect((sheets[0]!.props as { preview: { thumb: string } }).preview.thumb).toBe('data:image/webp;base64,UklGRg==');
    });

    // Issue #253 K226: the media browser under the viewer stayed open over the chat forwarded to.
    it('closes the media browser it was opened from too, as a sheet, not what lies under it', async () => {
        const { store } = fakeStore();
        const items = viewerItemsOf([PHOTO, CLIP, SONG], CHAT, ACC);
        store.ui.open('contact-info', { acc: ACC, jid: CHAT });
        store.ui.open('media-browser', { acc: ACC, jid: CHAT });
        store.ui.open('media-viewer', { items, index: 1 });
        const el = await mountViewer(store, items, 1);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.forward')!.click();
        expect(store.ui.state.sheets.map((x) => x.kind)).toEqual(['contact-info', 'forward']);
    });

    it('one picture of an album forwards that picture alone (the user, 2026-11-26)', async () => {
        const { store } = fakeStore();
        const album = {
            ...PHOTO,
            content: {
                type: 'media',
                caption: 'two',
                attachments: [attachment({ url: 'https://x/p1.jpg', type: 'image', name: 'p1.jpg', mime: 'image/jpeg' }), attachment({ url: 'https://x/p2.jpg', type: 'image', name: 'p2.jpg', mime: 'image/jpeg' })],
            },
        } as Message;
        const el = await mountViewer(store, viewerItemsOf([album], CHAT, ACC), 1);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.forward')!.click();
        expect(store.ui.state.sheets[0]!.props).toMatchObject({ messageKey: keyOf(album), files: { [keyOf(album)]: [1] } });
    });

    // Issue #254 K227: tapping the second of an album's two pictures counted "1 of 2".
    it("counts an album's picture by its place in the chat, though the paging starts on it", async () => {
        const { store } = fakeStore();
        const album = {
            ...PHOTO,
            content: {
                type: 'media',
                caption: 'two',
                attachments: [attachment({ url: 'https://x/p1.jpg', type: 'image', name: 'p1.jpg', mime: 'image/jpeg' }), attachment({ url: 'https://x/p2.jpg', type: 'image', name: 'p2.jpg', mime: 'image/jpeg' })],
            },
        } as Message;
        const paged = pagingOrder(viewerItemsOf([album], CHAT, ACC), 1);
        const el = await mountViewer(store, paged.items, paged.index);
        expect(el.shadowRoot!.querySelector('.pos')!.textContent).toBe('2 of 2');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.step.next')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.pos')!.textContent).toBe('1 of 2');
    });

    it('counts an encrypted file, for the question a plain target asks', async () => {
        const { store } = fakeStore();
        const sealed = withAttachment(6_000_000, { url: 'aesgcm://x/f.jpg#00', type: 'image', name: 'f.jpg', mime: 'image/jpeg' });
        const el = await mountViewer(store, viewerItemsOf([sealed], CHAT, ACC), 0);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.tool.forward')!.click();
        expect(store.ui.state.sheets[0]!.props).toMatchObject({ messageKey: keyOf(sealed), encryptedFiles: 1 });
    });

    it('not for an item shown without its message, a retracted one, or out of a secret chat', async () => {
        const { store } = fakeStore();
        let el = await mountViewer(store, viewerItemsOf([PHOTO], CHAT), 0);
        expect(el.shadowRoot!.querySelector('.tool.forward')).toBeNull();
        el.remove();
        el = await mountViewer(store, viewerItemsOf([{ ...PHOTO, retracted: true } as Message], CHAT, ACC), 0);
        expect(el.shadowRoot!.querySelector('.tool.forward')).toBeNull();
        el.remove();
        for (const kind of ['secret', 'mtproto'] as const) {
            store.state.chats = [{ acc: ACC, jid: CHAT, kind } as unknown as (typeof store.state.chats)[number]];
            el = await mountViewer(store, viewerItemsOf([PHOTO], CHAT, ACC), 0);
            expect(el.shadowRoot!.querySelector('.tool.forward')).toBeNull();
            el.remove();
        }
    });

    it("a bubble's tap gives the items the open chat's account", () => {
        const { store } = fakeStore([PHOTO, CLIP]);
        expect(viewAttachment(store, 'https://x/b.mp4', 'video/mp4', 'video')).toBe(true);
        const items = (store.ui.state.sheets[0]!.props as { items: ViewerItem[] }).items;
        expect(items.map((i) => i.source)).toEqual([
            { acc: ACC, chat: CHAT, message: PHOTO },
            { acc: ACC, chat: CHAT, message: CLIP },
        ]);
    });
});

describe('the media viewer: Copy', () => {
    it('copies the picture shown from its button, ⌘C and Ctrl+C, but not a video or a sound', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, viewerItemsOf([PHOTO, CLIP, SONG], CHAT), 0);
        const root = el.shadowRoot!;
        const src = root.querySelector<HTMLImageElement>('img.photo')!.getAttribute('src');
        root.querySelector<HTMLButtonElement>('.tool.copy')!.click();
        key(el, 'c', { metaKey: true });
        key(el, 'c', { ctrlKey: true });
        expect(store.copyImage.mock.calls).toEqual([
            [src, 'image/jpeg'],
            [src, 'image/jpeg'],
            [src, 'image/jpeg'],
        ]);
        // A plain c is no copy.
        key(el, 'c');
        expect(store.copyImage).toHaveBeenCalledTimes(3);
        for (const at of [1, 2]) {
            el.go(at);
            await settle();
            await el.updateComplete;
            expect(root.querySelector('.tool.copy')).toBeNull();
            key(el, 'c', { metaKey: true });
        }
        expect(store.copyImage).toHaveBeenCalledTimes(3);
    });

    it('gives the picture a menu of its own, Copy image and Save, in place of the webview\'s', async () => {
        const { store } = fakeStore();
        const el = await mountViewer(store, viewerItemsOf([PHOTO], CHAT), 0);
        const ev = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 });
        el.shadowRoot!.querySelector('img.photo')!.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => i.label)).toEqual(['Copy image', 'Save']);
        menu.items[0]!.run();
        expect(store.copyImage).toHaveBeenCalledWith(expect.stringMatching(/^blob:/), 'image/jpeg');
    });
});

describe('the media viewer: full screen over a playing video (#87)', () => {
    const CLIP2 = withAttachment(5_000_000, { url: 'https://x/e.mp4', type: 'video', name: 'e.mp4', mime: 'video/mp4' });

    async function clipRow() {
        const row = document.createElement('aim-message-row');
        row.message = CLIP;
        row.transfers = { 'https://x/b.mp4': done('blob:row:clip') };
        const asked: Array<{ url: string; mime: string; kind: string; from?: PlayFrom }> = [];
        row.addEventListener('open-attachment', (e) => asked.push((e as CustomEvent).detail));
        document.body.appendChild(row);
        await row.updateComplete;
        const video = row.shadowRoot!.querySelector<HTMLVideoElement>('video.clip')!;
        const expand = row.shadowRoot!.querySelector<HTMLButtonElement>('.player .expand')!;
        return { video, expand, asked };
    }

    it('the button stops the bubble and hands the viewer where it stood and that it was playing', async () => {
        const { video, expand, asked } = await clipRow();
        video.currentTime = 12.5;
        await video.play();
        expand.click();
        // One playback: the bubble's stops as the viewer opens.
        expect(video.paused).toBe(true);
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({ url: 'https://x/b.mp4', mime: 'video/mp4', kind: 'video', from: { at: 12.5, playing: true } });
        // The viewer's last moment comes back: the bubble stands there, paused.
        asked[0]!.from!.back!(31);
        expect(video.currentTime).toBe(31);
        expect(video.paused).toBe(true);
    });

    it('a clip paused part way is handed over as not playing; one never started hands nothing', async () => {
        const { video, expand, asked } = await clipRow();
        expand.click();
        video.currentTime = 7;
        expand.click();
        expect(asked[0]).toEqual({ url: 'https://x/b.mp4', mime: 'video/mp4', kind: 'video' });
        expect(asked[1]!.from).toMatchObject({ at: 7, playing: false });
    });

    it('carries the position through viewAttachment into the viewer sheet', () => {
        const { store } = fakeStore([PHOTO, CLIP]);
        const from: PlayFrom = { at: 4, playing: true };
        expect(viewAttachment(store, 'https://x/b.mp4', 'video/mp4', 'video', from)).toBe(true);
        expect(store.ui.state.sheets[0]!.props).toMatchObject({ index: 1, from });
        // A plain open carries none.
        viewAttachment(store, 'https://x/b.mp4', 'video/mp4', 'video');
        expect('from' in store.ui.state.sheets[0]!.props).toBe(false);
    });

    async function mountFrom(from: PlayFrom, items = viewerItemsOf([PHOTO, CLIP, CLIP2], CHAT), index = 1) {
        const { store } = fakeStore();
        const el = document.createElement('aim-media-viewer');
        el.store = store;
        el.items = items;
        el.index = index;
        el.from = from;
        document.body.appendChild(el);
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        return el;
    }

    it('seeks the video it opened on to that moment and plays it when the bubble was playing', async () => {
        const back = vi.fn();
        const el = await mountFrom({ at: 12.5, playing: true, back });
        const video = el.shadowRoot!.querySelector<HTMLVideoElement>('video.movie')!;
        // Not from the start on its own: it waits for its metadata, then goes on.
        expect(video.hasAttribute('autoplay')).toBe(false);
        expect(video.paused).toBe(true);
        video.dispatchEvent(new Event('loadedmetadata'));
        expect(video.currentTime).toBe(12.5);
        expect(video.paused).toBe(false);
        video.currentTime = 20;
        video.dispatchEvent(new Event('timeupdate'));
        // Closed: the bubble gets the viewer's last moment.
        el.remove();
        expect(back).toHaveBeenCalledWith(20);
    });

    it('seeks but does not play when the bubble was paused', async () => {
        const back = vi.fn();
        const el = await mountFrom({ at: 7, playing: false, back });
        const video = el.shadowRoot!.querySelector<HTMLVideoElement>('video.movie')!;
        video.dispatchEvent(new Event('loadedmetadata'));
        expect(video.currentTime).toBe(7);
        expect(video.paused).toBe(true);
        el.remove();
        expect(back).toHaveBeenCalledWith(7);
    });

    it('another video stepped to plays from its start as ever, and a close before the metadata hands nothing back', async () => {
        const back = vi.fn();
        const el = await mountFrom({ at: 3, playing: true, back });
        el.go(2);
        await settle();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('video.movie')!.hasAttribute('autoplay')).toBe(true);
        el.remove();
        expect(back).not.toHaveBeenCalled();
        // And one opened without a position autoplays, as before.
        const { store } = fakeStore();
        const plain = await mountViewer(store, viewerItemsOf([CLIP], CHAT), 0);
        expect(plain.shadowRoot!.querySelector('video.movie')!.hasAttribute('autoplay')).toBe(true);
    });
});

describe('the media viewer: full screen over a playing voice note', () => {
    /*
     * The tester's doubled playback: a voice note playing in its
     * bubble, the full screen button beside it opened the viewer, whose
     * <audio autoplay> started the note again from its start while the
     * bubble's kept playing -- two copies of one note. The button now hands
     * the note over as it does a video, and the viewer's sound is one of
     * the players of state/voice-playback.ts, so one voice sounds app-wide.
     */
    const VOICE = withAttachment(6_000_000, { url: 'https://x/v.ogg', type: 'audio', name: 'voice.ogg', mime: 'audio/ogg', kind: 'voice', duration: 9_000 });

    /** Playing as an engine plays: play() and pause() fire their events. */
    function stubPlayback() {
        vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
            Object.defineProperty(this, 'paused', { value: false, configurable: true });
            this.dispatchEvent(new Event('play'));
            return Promise.resolve();
        });
        vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
            if (this.paused) return;
            Object.defineProperty(this, 'paused', { value: true, configurable: true });
            this.dispatchEvent(new Event('pause'));
        });
    }

    async function voiceRow() {
        const row = document.createElement('aim-message-row');
        row.message = VOICE;
        row.transfers = { 'https://x/v.ogg': done('blob:row:voice') };
        const asked: Array<{ url: string; mime: string; kind: string; from?: PlayFrom }> = [];
        row.addEventListener('open-attachment', (e) => asked.push((e as CustomEvent).detail));
        document.body.appendChild(row);
        await row.updateComplete;
        const note = row.shadowRoot!.querySelector('aim-voice-note')!;
        await note.updateComplete;
        const audio = note.shadowRoot!.querySelector('audio')!;
        const expand = row.shadowRoot!.querySelector<HTMLButtonElement>('.sound .expand')!;
        return { note, audio, expand, asked };
    }

    async function viewerOn(from?: PlayFrom) {
        const { store } = fakeStore();
        const el = document.createElement('aim-media-viewer');
        el.store = store;
        el.items = viewerItemsOf([VOICE], CHAT);
        el.index = 0;
        if (from) el.from = from;
        document.body.appendChild(el);
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        return { el, audio: el.shadowRoot!.querySelector<HTMLAudioElement>('.sound audio')! };
    }

    it('the button stops the note in its bubble and hands the viewer where it stood', async () => {
        stubPlayback();
        const { note, audio, expand, asked } = await voiceRow();
        note.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.click();
        await settle();
        expect(audio.paused).toBe(false);
        audio.currentTime = 4.5;
        expand.click();
        expect(audio.paused).toBe(true);
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatchObject({ url: 'https://x/v.ogg', kind: 'audio', from: { at: 4.5, playing: true } });
        // The viewer closed: the note stands where the viewer left it, paused.
        asked[0]!.from!.back!(6);
        expect(audio.currentTime).toBe(6);
        expect(audio.paused).toBe(true);
    });

    it('the viewer goes on from that moment, not from the start, and gives its last moment back', async () => {
        stubPlayback();
        const back = vi.fn();
        const { el, audio } = await viewerOn({ at: 4.5, playing: true, back });
        expect(audio.hasAttribute('autoplay')).toBe(false);
        expect(audio.paused).toBe(true);
        audio.dispatchEvent(new Event('loadedmetadata'));
        expect(audio.currentTime).toBe(4.5);
        expect(audio.paused).toBe(false);
        audio.currentTime = 7;
        audio.dispatchEvent(new Event('timeupdate'));
        el.remove();
        expect(back).toHaveBeenCalledWith(7);
        // Opened on a sound with nothing handed over, it plays from the start as before.
        const plain = await viewerOn();
        expect(plain.audio.hasAttribute('autoplay')).toBe(true);
    });

    it('an engine that cannot seek there yet plays at once, and seeks as soon as it learns the length', async () => {
        stubPlayback();
        const { audio } = await viewerOn({ at: 4.5, playing: true });
        // WebKitGTK: no length at the metadata, a seek past it lands on 0.
        let known = 0;
        let now = 0;
        Object.defineProperty(audio, 'currentTime', {
            configurable: true,
            get: () => now,
            set: (v: number) => (now = Math.min(v, known)),
        });
        audio.dispatchEvent(new Event('loadedmetadata'));
        expect(audio.paused).toBe(false);
        expect(now).toBe(0);
        known = 9;
        audio.dispatchEvent(new Event('durationchange'));
        expect(now).toBe(4.5);
        // Once there, a later length leaves where it plays alone.
        now = 6;
        audio.dispatchEvent(new Event('durationchange'));
        expect(now).toBe(6);
    });

    it("the viewer's sound and a chat's voice note never play together", async () => {
        stubPlayback();
        const { note, audio: bubble } = await voiceRow();
        const { audio: viewer } = await viewerOn();
        await viewer.play();
        expect(voicePlayback.current).not.toBeNull();
        // A note pressed in a chat hushes the viewer...
        note.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.click();
        await settle();
        expect(bubble.paused).toBe(false);
        expect(viewer.paused).toBe(true);
        // ...and the viewer played again hushes the note.
        await viewer.play();
        expect(bubble.paused).toBe(true);
        expect(viewer.paused).toBe(false);
    });
});
