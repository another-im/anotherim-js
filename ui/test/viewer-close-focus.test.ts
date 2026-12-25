// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { installShellBack } from '../src/state/shell.js';
import type { AimMediaViewer, ViewerItem } from '../src/views/media-viewer.js';
import { openMediaViewer, viewAttachment } from '../src/views/media-viewer.js';
import type { AimSheet } from '../src/views/sheet.js';
import { deepActiveElement } from '../src/views/sheet.js';
import '../src/views/overlays.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { flush } from './fake-transport.js';

/*
 * Back from the media viewer to the chat, the caret is in the composer, at
 * its end (the user: "after we close picture with escape, we should 'scroll
 * down and focus'. to prevent situations of loss of focus"), whichever way
 * the viewer was closed -- and the feed is where the reader left it (the
 * user, 2026-10-15: "when you scroll chat up, then open a picture, close it
 * and chat goes down to current, we need to fix that"): no jump to the
 * newest message, and what arrived meanwhile waits on the arrow's badge as
 * it does for anyone reading history. Over the media browser, closing the
 * viewer goes back to the browser and leaves the chat alone; closing the
 * browser then gives the caret back. On a touch screen whose keyboard was
 * down, nothing moves.
 *
 * happy-dom lays nothing out: the scroller gets a geometry of its own, every
 * row ROW tall in a viewport of VIEW, as in chat-follow.test.ts.
 */

const PAVEL = 'pavel@another.im';
const ROW = 200;
const VIEW = 300;

/*
 * A row's place in that geometry: ROW below each row drawn before it, so
 * the read point (chat-view.ts `#newestOnScreen`) finds the rows below
 * the fold unread, and the arrow keeps counting them.
 */
Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-ts]') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('[data-ts]')) n++;
        return n * ROW;
    },
});

/** The mock, with a way to deliver an event of the test's own into the backend. */
class Tapped implements Transport {
    #inner: MockTransport;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    constructor(inner: MockTransport) {
        this.#inner = inner;
    }
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
        return this.#inner.start(onFrame);
    }
    send(frame: OutboundFrame) {
        this.#inner.send(frame);
    }
    stop() {
        this.#onFrame = null;
        return this.#inner.stop();
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
}

let stamp = 1_900_000_000_000_000;

function incoming(): Message {
    return {
        timestamp: (stamp += 1_000_000),
        is_outgoing: false,
        from_jid: PAVEL,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'another one' },
    };
}

/** No network: the viewer's fetch fails at once. */
class NoXhr extends EventTarget {
    static readonly DONE = 4;
    status = 0;
    response = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    open() {}
    setRequestHeader() {}
    send() {
        setTimeout(() => this.dispatchEvent(new Event('error')), 0);
    }
    abort() {}
}

let savedXhr: typeof globalThis.XMLHttpRequest;
beforeEach(() => {
    savedXhr = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = NoXhr as unknown as typeof globalThis.XMLHttpRequest;
});
afterEach(() => {
    globalThis.XMLHttpRequest = savedXhr;
    vi.unstubAllGlobals();
    // The caret off the field before it leaves the page: happy-dom cannot
    // answer a shadow root's activeElement for a detached focused element.
    (deepActiveElement() as HTMLElement | null)?.blur();
    document.body.replaceChildren();
    delete (globalThis as { __anotherBack?: unknown }).__anotherBack;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true });

const picture: ViewerItem = {
    key: 'p1',
    url: 'https://x/a.png',
    mime: 'image/png',
    name: 'a.png',
    kind: 'image',
    author: 'Pavel',
    ts: 2_000_000,
    poster: '',
    duration: 0,
    size: 0,
};

/** A touch screen (`pointer: coarse`), or a mouse. */
function pointer(coarse: boolean) {
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: coarse && q.includes('coarse'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
    }));
}

async function page() {
    const transport = new Tapped(new MockTransport({ autoScript: false }));
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.replaceChildren(view, overlays);
    await view.updateComplete;
    await overlays.updateComplete;
    await wait(30);

    const el = view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    let top = 0;
    Object.defineProperty(el, 'scrollHeight', { get: () => el.querySelectorAll('[data-ts]').length * ROW, configurable: true });
    Object.defineProperty(el, 'clientHeight', { get: () => VIEW, configurable: true });
    Object.defineProperty(el, 'scrollTop', {
        get: () => top,
        set: (v: number) => {
            top = Math.max(0, Math.min(v, el.scrollHeight - VIEW));
        },
        configurable: true,
    });
    // Where an opened chat is: at its newest row, as the view put it before
    // the stand-in geometry above existed (jsdom lays nothing out). The
    // view lets go of the bottom on the feed moving up from there, not on
    // merely being off it, so `up` has to start from the bottom.
    top = Math.max(0, el.scrollHeight - VIEW);
    el.dispatchEvent(new Event('scroll'));
    await wait(30);
    const area = () => view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!;
    const drawn = async () => {
        for (let i = 0; i < 3; i++) {
            await overlays.updateComplete;
            await flush();
        }
        await wait(30);
    };
    // Up in the history, but not so far up that the older-page threshold asks for more.
    // By the wheel, which lets go of the bottom at once: a bare scroll does only in the
    // next frame, and a redraw of the opening still under way put the feed back before it.
    const up = async () => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }));
        el.scrollTop = Math.max(0, el.scrollHeight - VIEW - 2 * ROW);
        el.dispatchEvent(new Event('scroll'));
        await wait(30);
    };
    const arrive = async () => {
        const m = incoming();
        transport.event('message', 'New', { acc: ACCOUNT, jid: PAVEL, timestamp: m.timestamp, message: m as unknown as JsonValue });
        await drawn();
    };
    const latest = () => view.shadowRoot!.querySelector<HTMLButtonElement>('.latest');
    // Any jump to the newest message, by either of its two ways: a pin to the
    // bottom of the rows at hand, or a reload of the history's tail.
    const toBottom = vi.spyOn(store.history, 'resetToBottom');
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 10;
    const focused = () => deepActiveElement() === area();
    // What the reader pressed to open the viewer: the sheet gives it the
    // focus back as it goes, and the caret was not in the field after all.
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const sheet = (host: Element) => host.shadowRoot!.querySelector<AimSheet>('aim-sheet')!;
    const viewer = () => overlays.shadowRoot!.querySelector('aim-media-viewer')!;
    // Pictures in the feed, the way they come: a media message each.
    const arrivePictures = async (n: number): Promise<string[]> => {
        const urls: string[] = [];
        for (let i = 0; i < n; i++) {
            const url = `https://x/shot${i}.png`;
            urls.push(url);
            const m: Message = {
                ...incoming(),
                content: { type: 'media', caption: '', attachments: [{ url, path: '', type: 'image', name: `shot${i}.png`, size: 0, mime: 'image/png', thumb: '', thumb_width: 0, thumb_height: 0 }] },
            } as Message;
            transport.event('message', 'New', { acc: ACCOUNT, jid: PAVEL, timestamp: m.timestamp, message: m as unknown as JsonValue });
        }
        await drawn();
        return urls;
    };
    return { backend, store, view, overlays, el, area, drawn, up, arrive, arrivePictures, latest, toBottom, atBottom, focused, sheet, viewer, opener };
}

type Page = Awaited<ReturnType<typeof page>>;

/**
 * The viewer opened on a picture over the chat, the reader up in the
 * history with a draft and the caret elsewhere. What it gives back is where
 * the feed stood.
 */
async function viewing(p: Page): Promise<number> {
    expect(p.el.querySelectorAll('[data-ts]').length * ROW).toBeGreaterThan(VIEW);
    await p.up();
    const top = p.el.scrollTop;
    p.area().value = 'half a line';
    p.area().setSelectionRange(0, 0);
    p.opener.focus();
    openMediaViewer(p.store, [picture], 0);
    await p.drawn();
    expect(p.store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-viewer']);
    expect(p.atBottom()).toBe(false);
    expect(p.focused()).toBe(false);
    expect(p.el.scrollTop).toBe(top);
    return top;
}

/** Where the feed was, not a jump to the newest message. */
function stayed(p: Page, top: number) {
    expect(p.el.scrollTop).toBe(top);
    expect(p.atBottom()).toBe(false);
    expect(p.toBottom).not.toHaveBeenCalled();
}

function landed(p: Page, top: number) {
    expect(p.store.ui.state.sheets).toEqual([]);
    stayed(p, top);
    expect(p.focused()).toBe(true);
    expect(p.area().selectionStart).toBe('half a line'.length);
    expect(p.area().selectionEnd).toBe('half a line'.length);
}

describe('closing the media viewer over the chat', () => {
    it('Esc leaves the feed where it was and puts the caret at the end of the composer', async () => {
        pointer(false);
        const p = await page();
        const top = await viewing(p);
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });

    it('so does an Esc that fell to the body', async () => {
        pointer(false);
        const p = await page();
        const top = await viewing(p);
        document.body.dispatchEvent(escape());
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });

    it("so does Android's back gesture", async () => {
        pointer(false);
        const p = await page();
        installShellBack(p.store);
        const top = await viewing(p);
        expect((globalThis as { __anotherBack?: () => boolean }).__anotherBack!()).toBe(true);
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });

    it("so does the viewer's own close button (#31: no cross in the header, where the window's is)", async () => {
        pointer(false);
        const p = await page();
        const top = await viewing(p);
        expect(p.sheet(p.viewer()).shadowRoot!.querySelector('.x')).toBeNull();
        // The top right holds the close alone (the user, 2026-10-25): the
        // sheet bare, nothing in its header, the tools down in the band.
        expect(p.sheet(p.viewer()).hasAttribute('bare')).toBe(true);
        expect(p.viewer().shadowRoot!.querySelector('[slot]')).toBeNull();
        expect(p.viewer().shadowRoot!.querySelector('.band .tools')).not.toBeNull();
        p.viewer().shadowRoot!.querySelector<HTMLButtonElement>('.frame > .shut')!.click();
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });

    it('so does a click on the scrim', async () => {
        pointer(false);
        const p = await page();
        const top = await viewing(p);
        p.sheet(p.viewer()).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });

    it('over the media browser goes back to the browser alone; closing the browser then lands in the chat where it was', async () => {
        pointer(false);
        const p = await page();
        await p.up();
        const top = p.el.scrollTop;
        p.area().value = 'half a line';
        p.opener.focus();
        p.store.ui.open('media-browser', { acc: ACCOUNT, jid: PAVEL, name: 'Pavel' });
        await p.drawn();
        openMediaViewer(p.store, [picture], 0);
        await p.drawn();
        expect(p.store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-browser', 'media-viewer']);
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        expect(p.store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-browser']);
        expect(p.atBottom()).toBe(false);
        expect(p.focused()).toBe(false);
        document.body.dispatchEvent(escape());
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });

    it('a message arriving under the viewer waits on the arrow, the feed staying up', async () => {
        pointer(false);
        const p = await page();
        const top = await viewing(p);
        const rows = p.el.querySelectorAll('[data-ts]').length;
        await p.arrive();
        expect(p.el.querySelectorAll('[data-ts]').length).toBe(rows + 1);
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message, 1 new');
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        landed(p, top);
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message, 1 new');
        await p.backend.stop();
    });

    it('a reader at the newest message is still there after', async () => {
        pointer(false);
        const p = await page();
        expect(p.atBottom()).toBe(true);
        openMediaViewer(p.store, [picture], 0);
        await p.drawn();
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        expect(p.store.ui.state.sheets).toEqual([]);
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.backend.stop();
    });

    it('leaves the caret alone while a dialog is still up', async () => {
        pointer(false);
        const p = await page();
        await viewing(p);
        void p.store.ui.confirm({ title: 'Sure?', confirm: 'Yes' });
        p.store.ui.closeKind('media-viewer');
        await p.drawn();
        expect(p.focused()).toBe(false);
        p.store.ui.cancelDialog();
        await p.backend.stop();
    });
});

describe('opening the media viewer from a picture in the feed (#29)', () => {
    /** The feed with two fetched pictures, a click on the first, and the viewer up. */
    async function opened() {
        pointer(false);
        const p = await page();
        const urls = await p.arrivePictures(2);
        // What app-shell.ts does with the row's event.
        p.view.addEventListener('open-attachment', (e) => {
            const d = (e as CustomEvent<{ url: string; mime: string; kind: string }>).detail;
            viewAttachment(p.store, d.url, d.mime, d.kind);
        });
        p.view.transfers = Object.fromEntries(urls.map((u) => [u, { state: 'done', loaded: 9, total: 9, src: `blob:${u}`, width: 640, height: 480, error: '' }]));
        await p.view.updateComplete;
        const row = [...p.el.querySelectorAll('aim-message-row')].find((r) => r.shadowRoot!.querySelector(`img.shot[src="blob:${urls[0]}"]`))!;
        await row.updateComplete;
        p.area().focus();
        row.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!.click();
        await p.drawn();
        expect(p.store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-viewer']);
        return p;
    }

    it('the focus is in the viewer, not taken back by the composer, and the arrow keys step at once', async () => {
        const p = await opened();
        const viewer = p.viewer() as AimMediaViewer;
        expect(p.focused()).toBe(false);
        let n: Node | null = deepActiveElement();
        while (n && n !== viewer) n = n instanceof ShadowRoot ? n.host : n.parentNode;
        expect(n).toBe(viewer);
        expect(viewer.current!.name).toBe('shot0.png');
        deepActiveElement()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true, cancelable: true }));
        await viewer.updateComplete;
        expect(viewer.current!.name).toBe('shot1.png');
        // The feed's click-to-refocus, whenever it comes, leaves the caret out of the field while the viewer is up.
        p.view.focusComposer();
        await p.drawn();
        expect(p.focused()).toBe(false);
        await p.backend.stop();
    });

    it('with the focus fallen to the body, the arrow keys still step', async () => {
        const p = await opened();
        const viewer = p.viewer() as AimMediaViewer;
        (deepActiveElement() as HTMLElement).blur();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true, cancelable: true }));
        await viewer.updateComplete;
        expect(viewer.current!.name).toBe('shot1.png');
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, composed: true, cancelable: true }));
        await viewer.updateComplete;
        expect(viewer.current!.name).toBe('shot0.png');
        await p.backend.stop();
    });

    it('with the caret back in the composer under it, Left and Right step and Escape closes, the field untouched (the user, 2026-10-24)', async () => {
        const p = await opened();
        const viewer = p.viewer() as AimMediaViewer;
        p.area().value = 'half a line';
        p.area().focus();
        expect(p.focused()).toBe(true);
        const press = (k: string) => {
            const e = new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true });
            deepActiveElement()!.dispatchEvent(e);
            return e;
        };
        expect(press('ArrowRight').defaultPrevented).toBe(true);
        await viewer.updateComplete;
        expect(viewer.current!.name).toBe('shot1.png');
        // The focus came into the viewer with the key.
        expect(p.focused()).toBe(false);
        p.area().focus();
        press('ArrowLeft');
        await viewer.updateComplete;
        expect(viewer.current!.name).toBe('shot0.png');
        p.area().focus();
        press('Escape');
        await p.drawn();
        expect(p.store.ui.state.sheets).toEqual([]);
        expect(p.area().value).toBe('half a line');
        await p.backend.stop();
    });
});

describe('on a touch screen', () => {
    it('with the keyboard down, leaves both alone: focusing would pop the keyboard up', async () => {
        pointer(true);
        const p = await page();
        const top = await viewing(p);
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        expect(p.store.ui.state.sheets).toEqual([]);
        stayed(p, top);
        expect(p.focused()).toBe(false);
        await p.backend.stop();
    });

    it('with the keyboard up when the picture was tapped, gives the caret back', async () => {
        pointer(true);
        const p = await page();
        await p.up();
        const top = p.el.scrollTop;
        p.area().value = 'half a line';
        p.area().focus();
        // The tap on the picture: the press comes while the field has the caret, then the field blurs.
        p.el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'touch' }));
        p.opener.focus();
        openMediaViewer(p.store, [picture], 0);
        await p.drawn();
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        landed(p, top);
        await p.backend.stop();
    });
});
