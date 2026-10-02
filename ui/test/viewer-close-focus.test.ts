// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { installShellBack } from '../src/state/shell.js';
import type { ViewerItem } from '../src/views/media-viewer.js';
import { openMediaViewer } from '../src/views/media-viewer.js';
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
 * Back from the media viewer to the chat, the feed is at the newest message
 * and the caret in the composer, at its end (the user: "after we close
 * picture with escape, we should 'scroll down and focus'. to prevent
 * situations of loss of focus"), whichever way the viewer was closed. Over
 * the media browser, closing the viewer goes back to the browser and leaves
 * the chat alone; closing the browser then does it. On a touch screen whose
 * keyboard was down, only the feed moves.
 *
 * happy-dom lays nothing out: the scroller gets a geometry of its own, every
 * row ROW tall in a viewport of VIEW, as in chat-follow.test.ts.
 */

const PAVEL = 'pavel@another.im';
const ROW = 200;
const VIEW = 300;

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
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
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
    const up = async () => {
        el.scrollTop = 0;
        el.dispatchEvent(new Event('scroll'));
        await wait(30);
    };
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 10;
    const focused = () => deepActiveElement() === area();
    // What the reader pressed to open the viewer: the sheet gives it the
    // focus back as it goes, and the caret was not in the field after all.
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const sheet = (host: Element) => host.shadowRoot!.querySelector<AimSheet>('aim-sheet')!;
    const viewer = () => overlays.shadowRoot!.querySelector('aim-media-viewer')!;
    return { backend, store, view, overlays, el, area, drawn, up, atBottom, focused, sheet, viewer, opener };
}

type Page = Awaited<ReturnType<typeof page>>;

/** The viewer opened on a picture over the chat, the reader up in the history with a draft and the caret elsewhere. */
async function viewing(p: Page) {
    expect(p.el.querySelectorAll('[data-ts]').length * ROW).toBeGreaterThan(VIEW);
    await p.up();
    p.area().value = 'half a line';
    p.area().setSelectionRange(0, 0);
    p.opener.focus();
    openMediaViewer(p.store, [picture], 0);
    await p.drawn();
    expect(p.store.ui.state.sheets.map((s) => s.kind)).toEqual(['media-viewer']);
    expect(p.atBottom()).toBe(false);
    expect(p.focused()).toBe(false);
}

function landed(p: Page) {
    expect(p.store.ui.state.sheets).toEqual([]);
    expect(p.atBottom()).toBe(true);
    expect(p.focused()).toBe(true);
    expect(p.area().selectionStart).toBe('half a line'.length);
    expect(p.area().selectionEnd).toBe('half a line'.length);
}

describe('closing the media viewer over the chat', () => {
    it('Esc scrolls the feed to the newest message and puts the caret at the end of the composer', async () => {
        pointer(false);
        const p = await page();
        await viewing(p);
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        landed(p);
        await p.backend.stop();
    });

    it('so does an Esc that fell to the body', async () => {
        pointer(false);
        const p = await page();
        await viewing(p);
        document.body.dispatchEvent(escape());
        await p.drawn();
        landed(p);
        await p.backend.stop();
    });

    it("so does Android's back gesture", async () => {
        pointer(false);
        const p = await page();
        installShellBack(p.store);
        await viewing(p);
        expect((globalThis as { __anotherBack?: () => boolean }).__anotherBack!()).toBe(true);
        await p.drawn();
        landed(p);
        await p.backend.stop();
    });

    it('so does the ✕', async () => {
        pointer(false);
        const p = await page();
        await viewing(p);
        p.sheet(p.viewer()).shadowRoot!.querySelector<HTMLButtonElement>('.x')!.click();
        await p.drawn();
        landed(p);
        await p.backend.stop();
    });

    it('so does a click on the scrim', async () => {
        pointer(false);
        const p = await page();
        await viewing(p);
        p.sheet(p.viewer()).dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
        await p.drawn();
        landed(p);
        await p.backend.stop();
    });

    it('over the media browser goes back to the browser alone; closing the browser then lands in the chat', async () => {
        pointer(false);
        const p = await page();
        await p.up();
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
        landed(p);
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

describe('on a touch screen', () => {
    it('with the keyboard down, only scrolls: focusing would pop the keyboard up', async () => {
        pointer(true);
        const p = await page();
        await viewing(p);
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        expect(p.store.ui.state.sheets).toEqual([]);
        expect(p.atBottom()).toBe(true);
        expect(p.focused()).toBe(false);
        await p.backend.stop();
    });

    it('with the keyboard up when the picture was tapped, gives the caret back', async () => {
        pointer(true);
        const p = await page();
        await p.up();
        p.area().value = 'half a line';
        p.area().focus();
        // The tap on the picture: the press comes while the field has the caret, then the field blurs.
        p.el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'touch' }));
        p.opener.focus();
        openMediaViewer(p.store, [picture], 0);
        await p.drawn();
        p.sheet(p.viewer()).dispatchEvent(escape());
        await p.drawn();
        landed(p);
        await p.backend.stop();
    });
});
