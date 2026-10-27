// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LinkMetadata, Message } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { BOOK_URL, MOCK_LINK_PREVIEWS, TRAIL_URL } from '../src/protocol/mock/link-previews.js';
import { Store } from '../src/state/store.js';
import { DEFAULTS, LINK_PREVIEWS, linkPreviewMode } from '../src/state/preferences.js';
import { decide } from '../src/state/links.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { MAX_IMAGE_URI, MAX_PREVIEWS, cleanText, safeImage, shownPreviews } from '../src/views/rows/link-card.js';
import { sectionId } from '../src/views/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';
import { firstHttpsLink, linkPreviews } from '../src/state/link-previews.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';

/*
 * Link previews (XEP-0511, #41): the card under a message's words, drawn only
 * from what the sender attached and never fetched; and the setting
 * `link_previews` (Never, Show received, Send and show) in Privacy and
 * security.
 */

afterEach(() => {
    document.body.innerHTML = '';
});

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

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

    it('draws the site, title, description and thumbnail under the words, the whole card the link', async () => {
        const root = await draw(msg(`Look: ${url}`, [meta]));
        const [card] = cards(root);
        expect(card).toBeTruthy();
        expect(card!.querySelector('.site')!.textContent).toBe('Trails');
        expect(card!.querySelector('.title')!.textContent).toBe('Lake loop');
        expect(card!.querySelector('.desc')!.textContent).toBe('An easy day hike.');
        expect(card!.querySelector('img')!.getAttribute('src')).toBe(PNG);
        const a = card!.querySelector('a.card') as HTMLAnchorElement;
        expect(a.getAttribute('href')).toBe(url);
        // Asks before it leaves the app, as a body's address does.
        expect(a.hasAttribute('data-ask')).toBe(true);
        expect(a.getAttribute('rel')).toBe('noopener noreferrer');
        expect(decide(a, true)).toEqual({ what: 'open', url });
        // Under the body, inside the bubble.
        const bubble = root.querySelector('.body')!.parentElement!;
        expect(bubble.querySelector('aim-link-card')).toBeTruthy();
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
        expect(safeImage('data:image/jpeg;base64,/9j/4AAQ')).toBe('data:image/jpeg;base64,/9j/4AAQ');
        expect(safeImage('data:image/svg+xml;base64,PHN2Zz4=')).toBe('');
        expect(safeImage('https://example.org/a.png')).toBe('');
        expect(safeImage('data:image/png;base64,AAAA"onerror="x')).toBe('');
        expect(safeImage(`data:image/png;base64,${'A'.repeat(MAX_IMAGE_URI)}`)).toBe('');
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

    it('is a row in Privacy and security: Never, Show received, Send and show, with its privacy line', async () => {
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
        const sel = () => root.querySelector<HTMLSelectElement>('.privacy select[data-group="link-previews"]')!;
        await vi.waitFor(() => expect(sel()).toBeTruthy(), WAIT);
        const opts = [...sel().querySelectorAll('option')];
        expect(opts.map((o) => [o.getAttribute('value'), o.textContent!.trim()])).toEqual([
            ['never', 'Never'],
            ['sender', 'Show received'],
            ['always', 'Send and show'],
        ]);
        expect(sel().querySelector('option[selected]')?.getAttribute('value')).toBe('sender');
        expect(sel().closest('.row')!.textContent).toContain('the site sees your address when you send a link');
        sel().value = 'always';
        sel().dispatchEvent(new Event('change'));
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(await store.api.settingGet(LINK_PREVIEWS)).toBe('always');
            expect(sel().querySelector('option[selected]')?.getAttribute('value')).toBe('always');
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

    it('under Send and show: the preview as the typing rests, removed with the cross, and the send told so', async () => {
        const store = await mock({ link_previews: 'always' });
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', `look ${TRAIL_URL}`);
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        await vi.waitFor(() => expect(lp.chip(acc, 'x@example.org')?.title).toBe(MOCK_LINK_PREVIEWS[TRAIL_URL]!.title), WAIT);
        // More words, the same address: the same preview.
        lp.typed(acc, 'x@example.org', `look ${TRAIL_URL} now`);
        expect(lp.chip(acc, 'x@example.org')).not.toBeNull();
        lp.dismiss(acc, 'x@example.org');
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        expect(lp.take(acc, 'x@example.org', `look ${TRAIL_URL} now`)).toEqual({ linkPreview: false });
        // Gone with the send; a send left alone says nothing.
        expect(lp.take(acc, 'x@example.org', `look ${TRAIL_URL} now`)).toEqual({});
    });

    it('a page with no preview, or a link taken out, is no chip', async () => {
        const store = await mock({ link_previews: 'always' });
        const lp = linkPreviews(store);
        const acc = store.state.activeAccount;
        lp.typed(acc, 'x@example.org', 'https://unknown.example/');
        await new Promise((r) => setTimeout(r, 1200));
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
        lp.typed(acc, 'x@example.org', TRAIL_URL);
        await vi.waitFor(() => expect(lp.chip(acc, 'x@example.org')).not.toBeNull(), WAIT);
        lp.typed(acc, 'x@example.org', 'no link now');
        expect(lp.chip(acc, 'x@example.org')).toBeNull();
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
