// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatEntry, LinkMetadata, Message } from '../src/protocol/model.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { BOOK_URL, MOCK_LINK_PREVIEWS, TRAIL_URL } from '../src/protocol/mock/link-previews.js';
import { Store } from '../src/state/store.js';
import { DEFAULTS, LINK_PREVIEWS, linkPreviewMode, linkPreviewsOn } from '../src/state/preferences.js';
import { decide } from '../src/state/links.js';
import { Attachments } from '../src/state/attachments.js';
import { Ui } from '../src/state/ui.js';
import type { TackyApi } from '../src/protocol/api.js';
import { type ViewerItem, viewAttachment } from '../src/views/media-viewer.js';
import { saveAttachment } from '../src/views/file-actions.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { MAX_IMAGE_URI, MAX_PREVIEWS, MAX_PREVIEW_PIXELS, cleanText, safeImage, shownPreviews } from '../src/views/rows/link-card.js';
import { sectionId } from '../src/views/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';
import { firstHttpsLink, linkPreviews, secretChat } from '../src/state/link-previews.js';
import '../src/views/composer.js';
import { secretChats } from '../src/state/otr.js';
import type { AimComposer } from '../src/views/composer.js';

/*
 * Link previews (XEP-0511, #41): the card under a message's words, drawn only
 * from what the sender attached and never fetched; and the setting
 * `link_previews` (one Link previews switch: on `always`, off `never`) in Privacy and
 * security.
 */

afterEach(() => {
    document.body.innerHTML = '';
});

/** A PNG's signature and IHDR declaring `w` by `h`: all safeImage reads. */
function pngUri(w: number, h: number): string {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, w);
    new DataView(b.buffer).setUint32(20, h);
    b.set([8, 6, 0, 0, 0], 24);
    return `data:image/png;base64,${btoa(String.fromCharCode(...b))}`;
}

const PNG = pngUri(16, 16);

function msg(body: string, previews: LinkMetadata[] | undefined, over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: 'lena@example.org',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body },
        ...(previews ? { link_metadata: previews } : {}),
        ...over,
    };
}

async function draw(m: Message, set: (el: AimMessageRow) => void = () => {}): Promise<ShadowRoot> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    for (const c of el.shadowRoot!.querySelectorAll('aim-link-card')) await (c as unknown as { updateComplete: Promise<unknown> }).updateComplete;
    return el.shadowRoot!;
}

const cards = (root: ShadowRoot) => [...root.querySelectorAll('aim-link-card')].map((c) => c.shadowRoot!);

describe('the preview card', () => {
    const url = 'https://trails.example.org/lake-loop';
    const meta: LinkMetadata = { url, site: 'Trails', title: 'Lake loop', description: 'An easy day hike.', image: PNG };

    it('draws the host, title, description and thumbnail under the words, the whole card the link', async () => {
        const root = await draw(msg(`Look: ${url}`, [meta]));
        const [card] = cards(root);
        expect(card).toBeTruthy();
        // The address's own host heads it, never the sender's site text (L14).
        expect(card!.querySelector('.site')!.textContent).toBe('trails.example.org');
        expect(card!.querySelector('.title')!.textContent).toBe('Lake loop');
        expect(card!.querySelector('.desc')!.textContent).toBe('An easy day hike.');
        expect(card!.querySelector('img')!.getAttribute('src')).toBe(PNG);
        const a = card!.querySelector('a.what') as HTMLAnchorElement;
        expect(a.getAttribute('href')).toBe(url);
        // Asks before it leaves the app, as a body's address does.
        expect(a.hasAttribute('data-ask')).toBe(true);
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
        expect(decide(a, true)).toEqual({ what: 'open', url });
        // Under the body, inside the bubble.
        const bubble = root.querySelector('.body')!.parentElement!;
        expect(bubble.querySelector('aim-link-card')).toBeTruthy();
    });

    it('heads a card with the host whatever site the sender named (L14)', async () => {
        const root = await draw(msg('https://evil.example/login', [{ url: 'https://evil.example/login', site: 'PayPal', title: 'Log in' }]));
        const [card] = cards(root);
        expect(card!.querySelector('.site')!.textContent).toBe('evil.example');
        expect(card!.textContent).not.toContain('PayPal');
    });

    it('names the host when the sender gave no site, and needs no picture', async () => {
        const root = await draw(msg(`https://www.example.org/a`, [{ url: 'https://www.example.org/a', title: 'A page' }]));
        const [card] = cards(root);
        expect(card!.querySelector('.site')!.textContent).toBe('example.org');
        expect(card!.querySelector('img')).toBeNull();
        expect(card!.querySelector('.desc')).toBeNull();
    });

    it('is not drawn with Link previews at Never', async () => {
        const root = await draw(msg(`Look: ${url}`, [meta]), (el) => (el.noLinkPreviews = true));
        expect(root.querySelector('aim-link-card')).toBeNull();
        expect(root.querySelector('.body')!.textContent).toContain(url);
    });

    it('is not drawn for a retracted row, nor for a row without previews', async () => {
        expect((await draw(msg(`Look: ${url}`, [meta], { retracted: true }))).querySelector('aim-link-card')).toBeNull();
        document.body.innerHTML = '';
        expect((await draw(msg(`Look: ${url}`, undefined))).querySelector('aim-link-card')).toBeNull();
    });

    it('never fetches anything to draw one', async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        try {
            const remote = { ...meta, image: 'https://tracker.example.com/pixel.png' };
            const root = await draw(msg(`Look: ${url}`, [remote]));
            const [card] = cards(root);
            // A URL for a picture is not drawn: only a data: URI the sender attached.
            expect(card!.querySelector('img')).toBeNull();
            expect(card!.innerHTML).not.toContain('tracker.example.com');
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe("the preview's picture (issue #236)", () => {
    const url = 'https://trails.example.org/lake-loop';
    const meta: LinkMetadata = { url, site: 'Trails', title: 'Lake loop', description: 'An easy day hike.', image: PNG };

    /** What a click on `el` sends up as `open-attachment`, and whether a link was on its way. */
    function tap(root: ShadowRoot, el: HTMLElement) {
        const opened: Array<{ url: string; mime: string; kind?: string }> = [];
        let viaLink: HTMLAnchorElement | null = null;
        const host = root.host;
        const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
        const onClick = (e: Event) => {
            viaLink = (e.composedPath().find((n) => n instanceof HTMLAnchorElement) as HTMLAnchorElement | undefined) ?? null;
            e.preventDefault();
        };
        host.addEventListener('open-attachment', onOpen);
        document.addEventListener('click', onClick);
        el.click();
        host.removeEventListener('open-attachment', onOpen);
        document.removeEventListener('click', onClick);
        return { opened, viaLink: viaLink as HTMLAnchorElement | null };
    }

    it('a tap on the picture opens that very picture in the viewer, not the link', async () => {
        const root = await draw(msg(`Look: ${url}`, [meta]));
        const [card] = cards(root);
        const pic = card!.querySelector<HTMLButtonElement>('button.pic')!;
        expect(pic).toBeTruthy();
        expect(pic.querySelector('img')!.getAttribute('src')).toBe(PNG);
        // Its own target, outside the link, for the keyboard and a screen reader too.
        expect(pic.closest('a')).toBeNull();
        expect(pic.getAttribute('type')).toBe('button');
        expect(pic.getAttribute('aria-label')).toBe('Open picture');
        const { opened, viaLink } = tap(root, pic);
        expect(viaLink).toBeNull();
        expect(opened).toEqual([{ url: PNG, mime: 'image/png', kind: 'image' }]);
    });

    it('a tap on the rest of the card is still the link', async () => {
        const root = await draw(msg(`Look: ${url}`, [meta]));
        const [card] = cards(root);
        const { opened, viaLink } = tap(root, card!.querySelector<HTMLElement>('.title')!);
        expect(opened).toEqual([]);
        expect(viaLink?.getAttribute('href')).toBe(url);
        expect(viaLink!.hasAttribute('data-ask')).toBe(true);
        expect(decide(viaLink!, true)).toEqual({ what: 'open', url });
        expect(viaLink!.getAttribute('aria-label')).toBe('Link preview: Lake loop');
    });

    it('a preview without a picture is the link alone, as before', async () => {
        const root = await draw(msg(`https://www.example.org/a`, [{ url: 'https://www.example.org/a', title: 'A page' }]));
        const [card] = cards(root);
        expect(card!.querySelector('button.pic, img')).toBeNull();
        expect(card!.querySelectorAll('a').length).toBe(1);
    });

    it('the viewer shows it alone, from the bytes the card holds: nothing is fetched or asked of the backend', async () => {
        // The viewer opened on it: one page, no message behind it (no album, no Forward).
        const ui = new Ui();
        const store = { state: { messages: [msg(`Look: ${url}`, [meta])], openChat: 'lena@example.org', activeAccount: 'me@example.org' }, ui } as unknown as Store;
        expect(viewAttachment(store, PNG, 'image/png', 'image')).toBe(true);
        const sheet = ui.state.sheets.at(-1)!;
        expect(sheet.kind).toBe('media-viewer');
        const items = sheet.props.items as ViewerItem[];
        expect(items.length).toBe(1);
        expect(items[0]!.url).toBe(PNG);
        expect(items[0]!.kind).toBe('image');
        expect(items[0]!.source).toBeUndefined();
        // Its bytes: decoded in the page. Any fetch, XHR or backend call fails the test.
        const fetchSpy = vi.fn(() => Promise.reject(new Error('fetched')));
        vi.stubGlobal('fetch', fetchSpy);
        const xhr = vi.fn(() => {
            throw new Error('XHR');
        });
        vi.stubGlobal('XMLHttpRequest', xhr);
        const asked: string[] = [];
        const api = new Proxy({}, { get: (_t, k) => (asked.push(String(k)), () => Promise.reject(new Error(`api ${String(k)}`))) }) as TackyApi;
        const blobs: Blob[] = [];
        vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (blobs.push(b as Blob), `blob:${blobs.length}`));
        try {
            const att = new Attachments(api, () => {});
            expect(await att.full(PNG, 'image/png')).toBe('blob:1');
            const want = Uint8Array.from(atob(PNG.slice(PNG.indexOf(',') + 1)), (c) => c.charCodeAt(0));
            expect(new Uint8Array(await blobs[0]!.arrayBuffer())).toEqual(want);
            expect(blobs[0]!.type).toBe('image/png');
            // Save: the same bytes, by path where the host takes one, still with nothing asked.
            expect(await att.bytes(PNG)).toEqual(want);
            const written: Uint8Array[] = [];
            att.useBackendFiles({
                put: async (_n: string, b: Uint8Array) => (written.push(b), '/tmp/x.png'),
                keep: async () => '',
                scratch: async () => '',
            } as never);
            expect(await att.toFile(PNG, 'x.png')).toBe('/tmp/x.png');
            expect(written[0]).toEqual(want);
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(xhr).not.toHaveBeenCalled();
            expect(asked).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
            vi.restoreAllMocks();
        }
    });
});

describe("the preview's picture saved from the viewer (review RVJ-4)", () => {
    it('is named by the type of its data: URI, never "file" and never by the link', async () => {
        const named: string[] = [];
        const store = {
            ui: new Ui(),
            saveAttachment: vi.fn(async (_url: string, name: string) => (named.push(name), '')),
        } as unknown as Store;
        const uri = (type: string) => `data:image/${type};base64,AAAA`;
        for (const type of ['png', 'jpeg', 'gif', 'webp']) {
            // The lone viewer item a preview's picture opens as: no name of its own.
            await saveAttachment(store, { url: uri(type), name: '', mime: `image/${type}` });
        }
        expect(named).toEqual(['Photo.png', 'Photo.jpg', 'Photo.gif', 'Photo.webp']);
        // Any other data: URI keeps the old name.
        await saveAttachment(store, { url: 'data:image/svg+xml;base64,PHN2Zz4=', name: '', mime: 'image/svg+xml' });
        expect(named.at(-1)).toBe('file');
    });
});

describe('what a preview may show', () => {
    it('only a link the body has, http or https, once each, at most three', () => {
        const body = 'https://a.example/ https://b.example/ https://c.example/ https://d.example/ javascript:alert(1)';
        const p = (u: string) => ({ url: u, title: u });
        expect(shownPreviews(body, [p('https://elsewhere.example/')])).toEqual([]);
        expect(shownPreviews('javascript:alert(1)', [p('javascript:alert(1)')])).toEqual([]);
        expect(shownPreviews(body, [p('https://a.example/'), p('https://a.example/')]).length).toBe(1);
        const four = ['a', 'b', 'c', 'd'].map((x) => p(`https://${x}.example/`));
        expect(shownPreviews(body, four).length).toBe(MAX_PREVIEWS);
    });

    it('only an address that is one of the body links exactly, not a piece of one (L14)', () => {
        const p = (u: string) => ({ url: u, title: u });
        expect(shownPreviews('see https://a.com.evil.net/', [p('https://a.com')])).toEqual([]);
        expect(shownPreviews('see https://a.com/path', [p('https://a.com/pa')])).toEqual([]);
        expect(shownPreviews('see https://a.com/path.', [p('https://a.com/path')]).length).toBe(1);
        // In a code span the address is no link: no card for it.
        expect(shownPreviews('`https://a.com/`', [p('https://a.com/')])).toEqual([]);
    });

    it('nothing for a preview with nothing to say beyond its address', () => {
        expect(shownPreviews('https://a.example/', [{ url: 'https://a.example/', site: 'A' }])).toEqual([]);
        expect(shownPreviews('https://a.example/', null)).toEqual([]);
    });

    it('texts cleaned: no controls or bidi overrides, space folded, cut', () => {
        expect(cleanText('a\u202e\u0007b\n\n  c', 50)).toBe('ab c');
        expect(cleanText('x'.repeat(30), 10)).toBe(`${'x'.repeat(9)}…`);
        expect(cleanText(42, 10)).toBe('');
    });

    it('a picture only as a small data: PNG, JPEG, GIF or WebP', () => {
        expect(safeImage(PNG)).toBe(PNG);
        expect(safeImage('data:image/svg+xml;base64,PHN2Zz4=')).toBe('');
        expect(safeImage('https://example.org/a.png')).toBe('');
        expect(safeImage('data:image/png;base64,AAAA"onerror="x')).toBe('');
        expect(safeImage(`data:image/png;base64,${'A'.repeat(MAX_IMAGE_URI)}`)).toBe('');
    });

    it('a picture whose header declares too many pixels, or none it can read, is not drawn (L15)', () => {
        expect(safeImage(pngUri(3000, 3000))).toBe(pngUri(3000, 3000));
        expect(safeImage(pngUri(4000, 3000))).toBe('');
        expect(safeImage(pngUri(65535, 65535))).toBe('');
        expect(safeImage(pngUri(0, 10))).toBe('');
        // A bare signature, a truncated JPEG: no size to judge, refused.
        expect(safeImage('data:image/png;base64,iVBORw0KGgo=')).toBe('');
        expect(safeImage('data:image/jpeg;base64,/9j/4AAQ')).toBe('');
        expect(MAX_PREVIEW_PIXELS).toBe(10_000_000);
    });

    it('the card draws no picture over the pixel cap', async () => {
        const url = 'https://big.example/';
        const root = await draw(msg(url, [{ url, title: 'Big', image: pngUri(20000, 20000) }]));
        const [card] = cards(root);
        expect(card!.querySelector('.title')!.textContent).toBe('Big');
        expect(card!.querySelector('img')).toBeNull();
    });
});

describe('the setting', () => {
    it('is Show received by default, anything unknown read as that', () => {
        expect(DEFAULTS[LINK_PREVIEWS]).toBe('sender');
        const s = (v?: string) => ({ get: (_k: string, d = '') => v ?? d });
        expect(linkPreviewMode(s())).toBe('sender');
        expect(linkPreviewMode(s('never'))).toBe('never');
        expect(linkPreviewMode(s('always'))).toBe('always');
        expect(linkPreviewMode(s('bogus'))).toBe('sender');
        expect(linkPreviewMode(null)).toBe('sender');
    });

    it('is on unless never: a stored sender (the old Show received) stays on', () => {
        const s = (v?: string) => ({ get: (_k: string, d = '') => v ?? d });
        expect(linkPreviewsOn(s())).toBe(true);
        expect(linkPreviewsOn(s('sender'))).toBe(true);
        expect(linkPreviewsOn(s('always'))).toBe(true);
        expect(linkPreviewsOn(s('never'))).toBe(false);
        expect(linkPreviewsOn(null)).toBe(true);
    });

    it('is one switch in Privacy and security, with its privacy line: off writes never, on writes always', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences');
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('privacy')}"]`)!.click();
        await el.updateComplete;
        const sw = () => root.querySelector<HTMLButtonElement>('.privacy button.switch.link-previews')!;
        await vi.waitFor(() => expect(sw()).toBeTruthy(), WAIT);
        expect(root.querySelector('.privacy select[data-group="link-previews"]')).toBeNull();
        expect(sw().getAttribute('aria-label')).toBe('Link previews');
        // Unset is libtacky's `sender`: on.
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect(sw().closest('.row')!.textContent).toContain('Sending a link shows the site your IP');
        expect(sw().closest('.row')!.textContent).toContain('shows the site your IP');
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet(LINK_PREVIEWS)).toBe('never');
            expect(sw().getAttribute('aria-checked')).toBe('false');
        }, WAIT);
        sw().click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet(LINK_PREVIEWS)).toBe('always');
            expect(sw().getAttribute('aria-checked')).toBe('true');
        }, WAIT);
    });
});

describe('the mock', () => {
    async function mock(settings: Record<string, string> = {}) {
        const backend = new Backend(new MockTransport({ autoScript: false, settings }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        return store;
    }

    it('answers linkmeta preview from its pages only under Send and show, never by fetching', async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        try {
            const on = await mock({ link_previews: 'always' });
            const p = await on.api.wire.linkmeta.preview({ acc: on.state.activeAccount, url: TRAIL_URL });
            expect(p).toEqual(MOCK_LINK_PREVIEWS[TRAIL_URL]);
            await expect(on.api.wire.linkmeta.preview({ acc: on.state.activeAccount, url: 'https://unknown.example/' })).rejects.toBeTruthy();
            const off = await mock();
            await expect(off.api.wire.linkmeta.preview({ acc: off.state.activeAccount, url: TRAIL_URL })).rejects.toBeTruthy();
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('attaches a preview to a sent link under Send and show, none under Show received or with -link_preview 0', async () => {
        for (const [mode, opts, n] of [
            ['always', {}, 1],
            ['always', { linkPreview: false }, 0],
            ['sender', {}, 0],
        ] as const) {
            const store = await mock({ link_previews: mode });
            const acc = store.state.activeAccount;
            const chat = store.state.chats.find((c) => !c.groupchat)!.jid;
            const rows: Message[] = [];
            store.backend.on('message', 'New', (e) => rows.push((e as unknown as { message: Message }).message));
            await store.api.messageSend(acc, chat, `the book ${BOOK_URL}`, opts);
            await vi.waitFor(() => expect(rows.length).toBeGreaterThan(0), WAIT);
            expect(rows.at(-1)!.link_metadata?.length ?? 0, `${mode} ${JSON.stringify(opts)}`).toBe(n);
        }
    });

    it('sends link_preview 0 on the wire only when the preview was removed', async () => {
        const store = await mock();
        const req = vi.spyOn(store.backend, 'request');
        const acc = store.state.activeAccount;
        await store.api.messageSend(acc, 'x@example.org', 'a', { linkPreview: false });
        await store.api.messageSend(acc, 'x@example.org', 'b');
        const sent = req.mock.calls.filter((c) => c[0] === 'message' && c[1] === 'send').map((c) => c[2] as Record<string, unknown>);
        expect(sent[0]!.link_preview).toBe(0);
        expect('link_preview' in sent[1]!).toBe(false);
    });
});

describe('the composer chip', () => {
    async function mock(settings: Record<string, string> = {}) {
        const backend = new Backend(new MockTransport({ autoScript: false, settings }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.settings.read(LINK_PREVIEWS).catch(() => '');
        return store;
    }

    it('takes the first https address the words have, as typed', () => {
        expect(firstHttpsLink(`see http://a.example/ and ${TRAIL_URL}.`)).toBe(TRAIL_URL);
        expect(firstHttpsLink('www.example.org only')).toBe('');
        expect(firstHttpsLink('`https://in.code/` no')).toBe('');
        expect(firstHttpsLink('nothing')).toBe('');
    });

    const linkCalls = (req: { mock: { calls: unknown[][] } }) => req.mock.calls.filter((c) => c[0] === 'linkmeta').length;

    it('under Send and show: typing fetches nothing, the address is offered (M5)', async () => {
        const store = await mock({ link_previews: 'always' });
        const req = vi.spyOn(store.backend, 'request');
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', `look ${TRAIL_URL}`);
        expect(lp.offer(acc, 'x@example.org')).toEqual({ url: TRAIL_URL, loading: false });
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        await new Promise((r) => setTimeout(r, 1200));
        // Pasted, rested on and deleted unsent: the page was never asked for.
        lp.typed(acc, 'x@example.org', 'never mind');
        expect(lp.offer(acc, 'x@example.org')).toBeNull();
        expect(linkCalls(req)).toBe(0);
        // A send left alone is libtacky's to preview (linkmeta ForSend): no option.
        lp.typed(acc, 'x@example.org', `look ${TRAIL_URL}`);
        expect(lp.take(acc, 'x@example.org', `look ${TRAIL_URL}`)).toEqual({});
        expect(linkCalls(req)).toBe(0);
    });

    it('Show preview fetches it once; removed with the cross, the send told so', async () => {
        const store = await mock({ link_previews: 'always' });
        const req = vi.spyOn(store.backend, 'request');
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', `look ${TRAIL_URL}`);
        lp.show(acc, 'x@example.org');
        expect(lp.offer(acc, 'x@example.org')).toEqual({ url: TRAIL_URL, loading: true });
        await vi.waitFor(() => expect(lp.chip(acc, 'x@example.org')?.title).toBe(MOCK_LINK_PREVIEWS[TRAIL_URL]!.title), WAIT);
        expect(lp.offer(acc, 'x@example.org')).toBeNull();
        lp.show(acc, 'x@example.org');
        expect(linkCalls(req)).toBe(1);
        // More words, the same address: the same preview.
        lp.typed(acc, 'x@example.org', `look ${TRAIL_URL} now`);
        expect(lp.chip(acc, 'x@example.org')).not.toBeNull();
        lp.dismiss(acc, 'x@example.org');
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        expect(lp.take(acc, 'x@example.org', `look ${TRAIL_URL} now`)).toEqual({ linkPreview: false });
        // Gone with the send; a send left alone says nothing.
        expect(lp.take(acc, 'x@example.org', `look ${TRAIL_URL} now`)).toEqual({});
    });

    it('the cross before any preview: nothing fetched, the send without one', async () => {
        const store = await mock({ link_previews: 'always' });
        const req = vi.spyOn(store.backend, 'request');
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', TRAIL_URL);
        lp.dismiss(acc, 'x@example.org');
        expect(lp.offer(acc, 'x@example.org')).toBeNull();
        lp.show(acc, 'x@example.org');
        expect(linkCalls(req)).toBe(0);
        expect(lp.take(acc, 'x@example.org', TRAIL_URL)).toEqual({ linkPreview: false });
    });

    it('a page with no preview, or a link taken out, is no chip', async () => {
        const store = await mock({ link_previews: 'always' });
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', 'https://unknown.example/');
        lp.show(acc, 'x@example.org');
        await vi.waitFor(() => expect(lp.offer(acc, 'x@example.org')).toBeNull(), WAIT);
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        lp.typed(acc, 'x@example.org', TRAIL_URL);
        lp.show(acc, 'x@example.org');
        await vi.waitFor(() => expect(lp.chip(acc, 'x@example.org')).not.toBeNull(), WAIT);
        lp.typed(acc, 'x@example.org', 'no link now');
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
    });

    it('a secret chat (OTR or MTProto) is never offered one', () => {
        expect(secretChat({ kind: 'mtproto' })).toBe(true);
        expect(secretChat({ kind: 'secret' } as unknown as { kind: 'chat' })).toBe(true);
        expect(secretChat({ kind: 'chat' })).toBe(false);
        expect(secretChat({ kind: 'muc' })).toBe(false);
        expect(secretChat(null)).toBe(false);
    });

    it('under Show received: nothing asked, no chip', async () => {
        const store = await mock();
        const req = vi.spyOn(store.backend, 'request');
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', TRAIL_URL);
        await new Promise((r) => setTimeout(r, 1000));
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        expect(req.mock.calls.some((c) => c[0] === 'linkmeta')).toBe(false);
        expect(lp.take(acc, 'x@example.org', TRAIL_URL)).toEqual({});
    });

    it('offers an unread link with its host, Show preview and the cross', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        el.linkOffer = { url: 'https://www.trails.example.org/x', loading: false };
        document.body.append(el);
        await el.updateComplete;
        const chip = el.shadowRoot!.querySelector('.link-chip.offer')!;
        expect(chip.querySelector('strong')!.textContent).toBe('trails.example.org');
        expect(chip.querySelector('img')).toBeNull();
        let shown = 0;
        let dismissed = 0;
        el.addEventListener('link-preview-show', () => shown++);
        el.addEventListener('link-preview-dismiss', () => dismissed++);
        const show = chip.querySelector<HTMLButtonElement>('.show')!;
        expect(show.textContent!.trim()).toBe('Show preview');
        show.click();
        chip.querySelector<HTMLButtonElement>('.x')!.click();
        expect([shown, dismissed]).toEqual([1, 1]);
        el.linkOffer = { url: 'https://www.trails.example.org/x', loading: true };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('.link-chip .show')!.disabled).toBe(true);
        // A preview read wins over the offer.
        el.linkPreview = MOCK_LINK_PREVIEWS[TRAIL_URL]!;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.link-chip.offer')).toBeNull();
        expect(el.shadowRoot!.querySelector('.link-chip')).not.toBeNull();
    });

    it('is drawn over the field with the site, title and picture, its cross firing link-preview-dismiss', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        el.linkPreview = MOCK_LINK_PREVIEWS[TRAIL_URL]!;
        document.body.append(el);
        await el.updateComplete;
        const chip = el.shadowRoot!.querySelector('.link-chip')!;
        expect(chip.querySelector('strong')!.textContent).toBe('Trails');
        expect(chip.textContent).toContain('Lake loop');
        expect(chip.querySelector('img')!.getAttribute('src')!.startsWith('data:image/png;base64,')).toBe(true);
        let fired = 0;
        el.addEventListener('link-preview-dismiss', () => fired++);
        chip.querySelector<HTMLButtonElement>('.x')!.click();
        expect(fired).toBe(1);
        el.linkPreview = { url: 'https://a.example/', title: 'A', image: 'https://tracker.example/p.png' };
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.link-chip img')).toBeNull();
        expect(el.shadowRoot!.querySelector('.link-chip strong')!.textContent).toBe('a.example');
    });
});

describe('the chat page', () => {
    it('offers a typed link in a plain chat, never in a secret one, and fetches nothing while typing (M5)', async () => {
        await import('../src/views/features.js');
        await import('../src/views/chat-view.js');
        const backend = new Backend(new MockTransport({ autoScript: false, settings: { link_previews: 'always' } }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.settings.read(LINK_PREVIEWS).catch(() => '');
        const plain = store.state.chats.find((c) => !c.groupchat)!;
        await store.openChat(plain.jid);
        const req = vi.spyOn(store.backend, 'request');
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = store.state.activeAccount;
        view.chat = plain;
        view.messages = store.state.messages;
        document.body.append(view);
        await view.updateComplete;
        const composer = () => view.shadowRoot!.querySelector('aim-composer') as AimComposer;
        const type = async (text: string) => {
            composer().dispatchEvent(new CustomEvent('draft-input', { detail: { text } }));
            await new Promise((r) => setTimeout(r, 900));
            view.requestUpdate();
            await view.updateComplete;
        };
        await type(`look ${TRAIL_URL}`);
        expect(composer().linkOffer?.url).toBe(TRAIL_URL);
        expect(req.mock.calls.some((c) => c[0] === 'linkmeta')).toBe(false);
        await type('');
        // An OTR secret chat shows its composer once the session is encrypted
        // (secret-chats.ts's composer gate); before that there is no field.
        const session = secretChats(store).session(store.state.activeAccount, plain.jid);
        vi.spyOn(secretChats(store), 'session').mockReturnValue({ ...session, state: 'encrypted', fingerprintChanged: false });
        for (const kind of ['mtproto', 'secret']) {
            view.chat = { ...plain, kind } as ChatEntry;
            await view.updateComplete;
            await type(`look ${TRAIL_URL}`);
            expect(composer().linkOffer, kind).toBeNull();
            expect(composer().linkPreview, kind).toBeNull();
        }
        expect(req.mock.calls.some((c) => c[0] === 'linkmeta')).toBe(false);
        view.remove();
        await backend.stop();
    });
});
