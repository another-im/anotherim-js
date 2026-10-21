// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/overlays.js';
import '../src/views/media-browser.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimMediaBrowser, AimMediaRows } from '../src/views/media-browser.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Attachment, Message } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';

/*
 * No network: a cell the policy lets through asks for its bytes, and in a
 * test the request must fail at once rather than reach a host. The fake
 * fires `error`, which leaves the cell waiting for a tap.
 */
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
    document.body.replaceChildren();
});

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function browser(overlays: AimOverlays): Promise<AimMediaBrowser> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector('aim-media-browser') as AimMediaBrowser;
    await el.updateComplete;
    return el;
}

describe('<aim-media-rows>', () => {
    it('draws a row per kind there is once the counts arrive, each opening the browser on its tab', async () => {
        const { backend, store, overlays } = await opened();
        const el = document.createElement('aim-media-rows') as AimMediaRows;
        el.store = store;
        el.acc = ACC;
        el.jid = 'mira@example.org';
        el.name = 'Mira';
        document.body.appendChild(el);
        await el.updateComplete;
        await wait(30);
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.media-row')];
        expect(rows.length).toBeGreaterThan(0);
        expect(el.hidden).toBe(false);
        // Each its glyph and "N kind", no zero row.
        expect(rows.every((r) => !!r.querySelector('.glyph svg') && /^\d+ /.test(r.textContent!.trim()) && !/^0 /.test(r.textContent!.trim()))).toBe(true);
        rows[0]!.click();
        const kind = rows[0]!.dataset.kind!;
        const tab = kind === 'image' ? 'photo' : kind;
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([
            ['media-browser', { acc: ACC, jid: 'mira@example.org', name: 'Mira', tab }],
        ]);
        const browserEl = await browser(overlays);
        await wait(30);
        await browserEl.updateComplete;
        expect(browserEl.shadowRoot!.querySelector(`.tab[data-tab=${tab}]`)!.getAttribute('aria-selected')).toBe('true');
        el.remove();
        await backend.stop();
    });
});

describe('<aim-media-browser>', () => {
    it('opens on the Photos tab, in month sections, a cell per picture, and pages the other tabs on a click', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('media-browser', { acc: ACC, jid: 'mira@example.org', name: 'Mira' });
        const el = await browser(overlays);
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const tabs = [...root.querySelectorAll<HTMLButtonElement>('.tab')];
        expect(tabs.map((b) => b.getAttribute('data-tab'))).toEqual(['photo', 'video', 'file', 'audio', 'link']);
        expect(tabs.slice(0, 2).map((b) => b.textContent!.replace(/\d+/g, '').trim())).toEqual(['Photos', 'Videos']);
        expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Media — Mira');
        // The pond picture, under its month.
        const months = [...root.querySelectorAll<HTMLElement>('.month')];
        expect(months.length).toBeGreaterThan(0);
        expect(months[0]!.textContent).toMatch(/\d{4}/);
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.cell')];
        expect(cells.length).toBeGreaterThan(0);
        expect(cells.every((c) => c.classList.contains('image'))).toBe(true);
        // The bytes could not be fetched (no network), so the cell waits for a tap.
        expect(cells[0]!.querySelector('.fetch')).not.toBeNull();
        // The mock has no video: Videos says so in its own words.
        tabs[1]!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('.status')!.textContent).toContain('No videos here yet.');
        // A tab switch asks for that kind.
        tabs[2]!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('.tab[aria-selected="true"]')!.getAttribute('data-tab')).toBe('file');
        expect(root.querySelector('.status')!.textContent).toContain('No files here yet.');
        tabs[4]!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('.status')!.textContent).toContain('No links here yet.');
        await backend.stop();
    });

    it('draws a link as a message draws it, one the link guard asks about', async () => {
        const { backend, store, overlays } = await opened();
        await store.openChat('mira@example.org');
        store.send('see https://example.com/a.');
        await wait(60);
        store.ui.open('media-browser', { acc: ACC, jid: 'mira@example.org', name: 'Mira' });
        const el = await browser(overlays);
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.tab[data-tab="link"]')!.click();
        await wait(30);
        await el.updateComplete;
        const a = root.querySelector<HTMLAnchorElement>('.row.link .l1 a')!;
        expect(a.getAttribute('href')).toBe('https://example.com/a');
        expect(a.hasAttribute('data-ask')).toBe(true);
        await backend.stop();
    });

    it('lists voice notes as players and shows one in its chat', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('media-browser', { acc: ACC, jid: 'pavel@another.im', name: 'Pavel' });
        const el = await browser(overlays);
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.tab[data-tab="audio"]')!.click();
        await wait(30);
        await el.updateComplete;
        const rows = [...root.querySelectorAll<HTMLElement>('.row.voice')];
        expect(rows.length).toBeGreaterThan(0);
        expect(rows[0]!.querySelector('aim-voice-note')).not.toBeNull();
        expect(rows[0]!.querySelector('.l2')!.textContent).toMatch(/Pavel|You/);
        const ts = el.mediaList!.state.items[0]!.ts;
        rows[0]!.querySelector<HTMLButtonElement>('.show')!.click();
        await wait(30);
        expect(store.ui.state.sheets).toEqual([]);
        expect(store.state.openChat).toBe('pavel@another.im');
        expect(store.history.state.chat).toBe('pavel@another.im');
        expect(ts).toBeGreaterThan(0);
        await backend.stop();
    });

    it('opens the media viewer on a cell, among the photos it has loaded', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('media-browser', { acc: ACC, jid: '', name: '' });
        const el = await browser(overlays);
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Media, files and links');
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.cell')];
        expect(cells.length).toBeGreaterThan(0);
        cells[0]!.click();
        const top = store.ui.state.sheets.at(-1)!;
        expect(top.kind).toBe('media-viewer');
        const items = top.props.items as Array<{ key: string; kind: string }>;
        // Oldest first, as a chat reads; the newest cell is the last of them.
        expect(items.length).toBe(cells.length);
        expect(top.props.index).toBe(items.length - 1);
        expect(items[items.length - 1]!.key).toBe(cells[0]!.dataset.key);
        expect(items.every((i) => i.kind === 'image')).toBe(true);
        await backend.stop();
    });
});

/*
 * Photos and Videos apart (the user, 2026-10-22: "Photos and Videos both
 * goes to Media - so I guess we need to separate videos and photos in
 * media gallery"), over a fake backend that answers the pages.
 */
describe('<aim-media-browser> Photos and Videos', () => {
    const SEP = Date.UTC(2026, 8, 18, 9, 0, 0) * 1000;
    const row = (ts: number, atts: Array<Partial<Attachment> & Pick<Attachment, 'url'>>): Message => ({
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'media', caption: '', attachments: atts.map((a) => attachment(a)) },
    });
    // A message with a picture and a clip, and one with a clip alone.
    const rows = [
        row(SEP, [
            { url: 'https://h/a.png', mime: 'image/png' },
            { url: 'https://h/v1.mp4', mime: 'video/mp4' },
        ]),
        row(SEP - 60_000_000, [{ url: 'https://h/v2.mp4', mime: 'video/mp4' }]),
    ];

    async function fakeBrowser(tab: string) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-media-browser') as AimMediaBrowser;
        el.store = store;
        el.acc = ACC;
        el.jid = 'mira@example.org';
        el.name = 'Mira';
        el.tab = tab as AimMediaBrowser['tab'];
        document.body.appendChild(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const redraw = async () => {
            await flush();
            await el.updateComplete;
        };
        return { transport, store, el, root, redraw };
    }

    it('lists only videos on Videos, asking for that kind, with its own count; a cell pages the viewer among the videos', async () => {
        const { transport, store, root, redraw } = await fakeBrowser('video');
        expect(transport.calls('message', 'media').at(-1)![0]).toMatchObject({ kind: 'video' });
        transport.answer('message', 'media_counts', { media: 3, image: 1, video: 2, file: 0, audio: 0, link: 0 });
        transport.answer('message', 'media', rows as unknown as JsonValue);
        await redraw();
        expect(root.querySelector('.tab[aria-selected="true"]')!.getAttribute('data-tab')).toBe('video');
        expect(root.querySelector('.tab[data-tab="photo"] .n')!.textContent).toBe('1');
        expect(root.querySelector('.tab[data-tab="video"] .n')!.textContent).toBe('2');
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.cell')];
        expect(cells.map((c) => c.classList.contains('video'))).toEqual([true, true]);
        cells[1]!.click();
        const top = store.ui.state.sheets.at(-1)!;
        expect(top.kind).toBe('media-viewer');
        const items = top.props.items as Array<{ kind: string }>;
        expect(items.map((i) => i.kind)).toEqual(['video', 'video']);
        expect(top.props.index).toBe(0);
    });

    it('lists only photos on Photos, asking for images, and says when there are none', async () => {
        const { transport, root, redraw } = await fakeBrowser('photo');
        expect(transport.calls('message', 'media').at(-1)![0]).toMatchObject({ kind: 'image' });
        transport.answer('message', 'media', rows.slice(0, 1) as unknown as JsonValue);
        await redraw();
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.cell')];
        expect(cells.map((c) => c.classList.contains('image'))).toEqual([true]);
        root.querySelector<HTMLButtonElement>('.tab[data-tab="photo"]')!.click();
        transport.answer('message', 'media', [] as unknown as JsonValue);
        await redraw();
        expect(root.querySelector('.status')!.textContent).toContain('No photos here yet.');
    });

    it("opens an older caller's Media tab as Photos", async () => {
        const { transport, root } = await fakeBrowser('media');
        expect(transport.calls('message', 'media').at(-1)![0]).toMatchObject({ kind: 'image' });
        expect(root.querySelector('.tab[aria-selected="true"]')!.getAttribute('data-tab')).toBe('photo');
    });
});

describe('<aim-media-rows> Photos and Videos', () => {
    it('opens Photos from the photos row and Videos from the videos row', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = document.createElement('aim-media-rows') as AimMediaRows;
        el.store = store;
        el.acc = ACC;
        el.jid = 'mira@example.org';
        el.name = 'Mira';
        document.body.appendChild(el);
        await el.updateComplete;
        transport.answer('message', 'media_counts', { media: 5, image: 3, video: 2, file: 0, audio: 0, link: 0 });
        await flush();
        await el.updateComplete;
        const rows = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.media-row')];
        expect(rows.map((r) => [r.dataset.kind, r.textContent!.replace(/\s+/g, ' ').trim()])).toEqual([
            ['image', '3 photos'],
            ['video', '2 videos'],
        ]);
        rows[0]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'media-browser', props: { tab: 'photo' } });
        rows[1]!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'media-browser', props: { tab: 'video' } });
    });
});
