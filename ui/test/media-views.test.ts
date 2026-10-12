// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/overlays.js';
import '../src/views/media-browser.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimMediaBrowser, AimMediaRows } from '../src/views/media-browser.js';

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
        const tab = kind === 'image' || kind === 'video' ? 'media' : kind;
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
    it('opens on the Media tab, in month sections, a cell per picture, and pages the other tabs on a click', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('media-browser', { acc: ACC, jid: 'mira@example.org', name: 'Mira' });
        const el = await browser(overlays);
        await wait(30);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const tabs = [...root.querySelectorAll<HTMLButtonElement>('.tab')];
        expect(tabs.map((b) => b.getAttribute('data-tab'))).toEqual(['media', 'file', 'audio', 'link']);
        expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Media — Mira');
        // The pond picture, under its month.
        const months = [...root.querySelectorAll<HTMLElement>('.month')];
        expect(months.length).toBeGreaterThan(0);
        expect(months[0]!.textContent).toMatch(/\d{4}/);
        const cells = [...root.querySelectorAll<HTMLButtonElement>('.cell')];
        expect(cells.length).toBeGreaterThan(0);
        expect(cells[0]!.classList.contains('image')).toBe(true);
        // The bytes could not be fetched (no network), so the cell waits for a tap.
        expect(cells[0]!.querySelector('.fetch')).not.toBeNull();
        // A tab switch asks for that kind.
        tabs[1]!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('.tab[aria-selected="true"]')!.getAttribute('data-tab')).toBe('file');
        expect(root.querySelector('.status')!.textContent).toContain('No files here yet.');
        tabs[3]!.click();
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

    it('opens the media viewer on a cell, among the pictures and videos it has loaded', async () => {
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
        expect(items.every((i) => i.kind === 'image' || i.kind === 'video')).toBe(true);
        await backend.stop();
    });
});
