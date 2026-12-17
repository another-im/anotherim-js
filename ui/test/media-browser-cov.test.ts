// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Args } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { PAGE } from '../src/state/media.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { AimMediaBrowser } from '../src/views/media-browser.js';
import '../src/views/media-browser.js';
import { calls, overlaysFor, rig, sheetEl, tick, until, type Rig } from './views2-cov-helpers.js';

/*
 * The media browser's lists on what the backend answers: a list that
 * cannot be read and Try again, a full page with Show more and the end of
 * the list coming into view, a file's row with Save and Show in chat, a
 * picture's own menu, and the words for an empty Voice tab.
 */

const MIRA = 'mira@example.org';

/* No network: the cells' fetches fail at once, as media-views.test.ts has it. */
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
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

function row(ts: number, over: Parameters<typeof attachment>[0]): Message {
    return {
        timestamp: ts,
        is_outgoing: false,
        from_jid: MIRA,
        nick: 'Mira',
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'media', caption: '', attachments: [attachment(over)] },
    } as Message;
}

async function opened(r: Rig, tab?: string): Promise<{ el: AimMediaBrowser; root: ShadowRoot; overlays: Awaited<ReturnType<typeof overlaysFor>> }> {
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('media-browser', { acc: r.acc, jid: MIRA, name: 'Mira', ...(tab ? { tab } : {}) });
    const el = await sheetEl<AimMediaBrowser>(overlays, 'aim-media-browser');
    await tick(20);
    await el.updateComplete;
    return { el, root: el.shadowRoot!, overlays };
}

describe('the media list', () => {
    it('says when it cannot be read, and Try again asks again', async () => {
        const r = await rig();
        r.answer('message', 'media', () => {
            throw new Error('the archive is away');
        });
        const { el, root } = await opened(r);
        expect(root.querySelector('.status')!.textContent).toContain('The media list could not be read.');
        r.answer('message', 'media', null);
        const before = calls(r, 'message', 'media').length;
        root.querySelector<HTMLButtonElement>('.status .link-button')!.click();
        await until(() => !!root.querySelector('.cell'));
        await el.updateComplete;
        expect(calls(r, 'message', 'media').length).toBe(before + 1);
        expect(root.querySelector('.status')).toBeNull();
        await r.stop();
    });

    it('a full page offers Show more, which asks for the rows before the last; so does the end coming into view', async () => {
        const io: { fire: () => void } = { fire: () => {} };
        vi.stubGlobal(
            'IntersectionObserver',
            class {
                constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
                    io.fire = () => cb([{ isIntersecting: true }]);
                }
                observe() {}
                disconnect() {}
            },
        );
        const r = await rig();
        const page = (from: number) => Array.from({ length: PAGE }, (_, i) => row(from - i, { url: `https://x/${from - i}.pdf`, name: `${from - i}.pdf`, mime: 'application/pdf', size: 2048 }));
        let served = 0;
        r.answer('message', 'media', (a: Args) => {
            served++;
            return served === 1 ? page(10_000) : served === 2 ? page(Number(a.before) - 1) : [];
        });
        const { el, root } = await opened(r, 'file');
        expect(root.querySelectorAll('.row.file').length).toBe(PAGE);
        root.querySelector<HTMLButtonElement>('.more')!.click();
        await until(() => root.querySelectorAll('.row.file').length === 2 * PAGE);
        expect(calls(r, 'message', 'media').at(-1)!.a).toMatchObject({ kind: 'file', before: 10_000 - PAGE + 1 });
        await el.updateComplete;
        io.fire();
        await until(() => served === 3);
        await el.updateComplete;
        expect(served).toBe(3);
        expect(root.querySelector('.more')).toBeNull();
        await r.stop();
    });
});

describe('a row and a cell', () => {
    it("a file's row: its name and size, Save through the store, Show in chat", async () => {
        const r = await rig();
        r.answer('message', 'media', () => [row(5_000, { url: 'https://x/notes.pdf', name: 'notes.pdf', mime: 'application/pdf', size: 2048 })]);
        const saved: string[] = [];
        r.store.saveAttachment = (async (url: string) => {
            saved.push(url);
            return '';
        }) as typeof r.store.saveAttachment;
        const { root } = await opened(r, 'file');
        const file = root.querySelector('.row.file')!;
        expect(file.querySelector('.l1')!.textContent).toBe('notes.pdf');
        expect(file.querySelector('.l2')!.textContent).toMatch(/^2\.0 KB · /);
        file.querySelector<HTMLButtonElement>('.save')!.click();
        await until(() => saved.length > 0);
        expect(saved).toEqual(['https://x/notes.pdf']);
        expect(r.store.ui.state.toast).toBe('Saved');
        file.querySelector<HTMLButtonElement>('.show')!.click();
        await until(() => r.store.state.openChat === MIRA);
        expect(r.store.ui.state.sheets).toEqual([]);
        await r.stop();
    });

    // Issue #253 K93: Show in chat left the profile sheet the browser was opened from over the chat.
    it('Show in chat closes the profile sheet under it too, never an attached column', async () => {
        const r = await rig();
        r.answer('message', 'media', () => [row(5_000, { url: 'https://x/notes.pdf', name: 'notes.pdf', mime: 'application/pdf', size: 2048 })]);
        r.store.ui.open('contact-info', { acc: r.acc, jid: MIRA });
        const { root } = await opened(r, 'file');
        expect(r.store.ui.state.sheets.map((s) => s.kind)).toEqual(['contact-info', 'media-browser']);
        root.querySelector('.row.file')!.querySelector<HTMLButtonElement>('.show')!.click();
        await until(() => r.store.state.openChat === MIRA);
        expect(r.store.ui.state.sheets).toEqual([]);
        await r.stop();
    });

    it("a picture's own menu: Save and Show in chat", async () => {
        const r = await rig();
        r.answer('message', 'media', () => [row(5_000, { url: 'https://x/pond.jpg', type: 'image', name: 'pond.jpg', mime: 'image/jpeg', size: 9 })]);
        const saved: string[] = [];
        r.store.saveAttachment = (async (url: string) => {
            saved.push(url);
            return '/home/ann/pond.jpg';
        }) as typeof r.store.saveAttachment;
        const { root } = await opened(r);
        const ev = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 7, clientY: 8 });
        root.querySelector('.cell')!.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true);
        const menu = r.store.ui.state.menu!;
        expect(menu).toMatchObject({ x: 7, y: 8 });
        expect(menu.items.map((i) => i.label)).toEqual(['Save', 'Show in chat']);
        menu.items[0]!.run();
        await until(() => saved.length > 0);
        expect(r.store.ui.state.toast).toBe('Saved to /home/ann/pond.jpg.');
        menu.items[1]!.run();
        await until(() => r.store.state.openChat === MIRA);
        await r.stop();
    });

    it("a picture's cell opens the viewer, whose Forward is the picker for its message (the user, 2026-11-06)", async () => {
        const r = await rig();
        const pond = row(5_000, { url: 'https://x/pond.jpg', type: 'image', name: 'pond.jpg', mime: 'image/jpeg', size: 9 });
        r.answer('message', 'media', () => [pond]);
        const { root, overlays } = await opened(r);
        root.querySelector<HTMLButtonElement>('.cell')!.click();
        await until(() => r.store.ui.state.sheets.some((x) => x.kind === 'media-viewer'));
        const sheet = r.store.ui.state.sheets.find((x) => x.kind === 'media-viewer')!;
        const items = (sheet.props as { items: Array<{ source?: { acc: string; chat: string; message: Message } }> }).items;
        expect(items).toHaveLength(1);
        expect(items[0]!.source).toMatchObject({ acc: r.acc, chat: MIRA, message: { timestamp: 5_000 } });
        const viewer = await sheetEl<HTMLElement>(overlays, 'aim-media-viewer');
        await until(() => !!viewer.shadowRoot?.querySelector('.tool.forward'));
        viewer.shadowRoot!.querySelector<HTMLButtonElement>('.tool.forward')!.click();
        await until(() => r.store.ui.state.sheets.some((x) => x.kind === 'forward'));
        expect(r.store.ui.state.sheets.some((x) => x.kind === 'media-viewer')).toBe(false);
        expect(r.store.ui.state.sheets.find((x) => x.kind === 'forward')!.props).toMatchObject({ acc: r.acc, chat: MIRA, messageKey: keyOf(pond) });
        await r.stop();
    });

    it('an empty Voice tab says there are no voice messages', async () => {
        const r = await rig();
        r.answer('message', 'media', () => []);
        const { root } = await opened(r, 'audio');
        expect(root.querySelector('.status')!.textContent).toBe('No voice messages here yet.');
        await r.stop();
    });
});
