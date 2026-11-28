// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { pendingOpen, type AimMessageRow } from '../src/views/message-row.js';
import '../src/views/message-row.js';

/*
 * One tap opens a picture (2026-10-02, the user: "it takes two clicks to
 * view outgoing picture.. why?"). A picture whose bytes were not here yet
 * used to spend the first tap fetching them and need a second to open the
 * viewer. The tap now starts the fetch and the viewer opens when it is done
 * -- unless it failed, or the reader has gone elsewhere since.
 */

const CHAT = 'pavel@another.im';
const URL_A = 'https://x/a.jpg';

function photo(over: Partial<Message> = {}, a: Partial<Attachment> & Pick<Attachment, 'url'> = { url: URL_A }): Message {
    return {
        timestamp: 1_000_000,
        jid: CHAT,
        from_jid: CHAT,
        is_outgoing: false,
        body: '',
        content: {
            type: 'media',
            caption: '',
            attachments: [attachment({ type: 'image', name: 'a.jpg', mime: 'image/jpeg', size: 2048, ...a })],
        },
        ...over,
    } as Message;
}

const state = (s: Transfer['state'], src = ''): Transfer => ({
    state: s,
    loaded: s === 'done' ? 9 : 0,
    total: 9,
    src,
    width: 640,
    height: 480,
    error: s === 'failed' ? 'HTTP 404' : '',
});

async function row(m: Message, transfers: Record<string, Transfer> = {}) {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    document.body.appendChild(el);
    await el.updateComplete;
    const loads: string[] = [];
    const opens: Array<{ url: string; kind: string }> = [];
    el.addEventListener('load-attachment', (e) => loads.push((e as CustomEvent<{ url: string }>).detail.url));
    el.addEventListener('open-attachment', (e) => {
        const d = (e as CustomEvent<{ url: string; kind: string }>).detail;
        opens.push({ url: d.url, kind: d.kind });
    });
    return { el, loads, opens };
}

async function moveTo(el: AimMessageRow, transfers: Record<string, Transfer>) {
    el.transfers = transfers;
    await el.updateComplete;
}

/** The tap a finger makes: a pointerdown on the page, then the click. */
function tap(target: HTMLElement) {
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    target.click();
}

afterEach(() => {
    // Leave no intent behind for the next test.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
    document.body.innerHTML = '';
});

describe('a tap on a picture that is not here yet', () => {
    it('fetches it and opens the viewer once it is in: one tap', async () => {
        const { el, loads, opens } = await row(photo());
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!);
        expect(loads).toEqual([URL_A]);
        expect(opens).toEqual([]);
        expect(pendingOpen()).toEqual({ url: URL_A, kind: 'image' });

        await moveTo(el, { [URL_A]: state('active') });
        expect(opens).toEqual([]);
        await moveTo(el, { [URL_A]: state('done', 'blob:scaled') });
        expect(opens).toEqual([{ url: URL_A, kind: 'image' }]);
        expect(pendingOpen()).toBeNull();
        // Later updates open nothing more.
        await moveTo(el, { [URL_A]: state('done', 'blob:scaled2') });
        expect(opens).toHaveLength(1);
    });

    it('a tap on the thumbnail the message carried does the same', async () => {
        const { el, loads, opens } = await row(photo({}, { url: URL_A, thumb: 'data:image/webp;base64,UklGRg==' }));
        tap(el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!);
        expect(loads).toEqual([URL_A]);
        await moveTo(el, { [URL_A]: state('active') });
        await moveTo(el, { [URL_A]: state('done', 'blob:scaled') });
        expect(opens).toEqual([{ url: URL_A, kind: 'image' }]);
    });

    it('opens nothing when the fetch fails, and says so in the row', async () => {
        const { el, opens } = await row(photo());
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!);
        await moveTo(el, { [URL_A]: state('active') });
        await moveTo(el, { [URL_A]: state('failed') });
        expect(pendingOpen()).toBeNull();
        expect(el.shadowRoot!.textContent).toContain('Try again');
        expect(el.shadowRoot!.textContent).toContain('HTTP 404');
        // A later success (another reader's retry, a re-render) opens nothing by itself.
        await moveTo(el, { [URL_A]: state('done', 'blob:scaled') });
        expect(opens).toEqual([]);
    });

    it('is dropped when another chat is opened', async () => {
        const { el, opens } = await row(photo());
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!);
        await moveTo(el, { [URL_A]: state('active') });
        // The list redraws with the other chat's rows (a row element is
        // reused for them as it is in the chat view).
        const other = await row(photo({ jid: 'mira@example.org', from_jid: 'mira@example.org', timestamp: 5 }, { url: 'https://x/m.jpg' }));
        expect(pendingOpen()).toBeNull();
        // The fetch finishing anyway (back in the first chat) opens nothing.
        await moveTo(el, { [URL_A]: state('done', 'blob:scaled') });
        expect(opens).toEqual([]);
        expect(other.opens).toEqual([]);
    });

    it('is dropped when the chat is left and its pictures released', async () => {
        const { el, opens } = await row(photo());
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!);
        await moveTo(el, { [URL_A]: state('active') });
        await moveTo(el, {});
        expect(pendingOpen()).toBeNull();
        await moveTo(el, { [URL_A]: state('done', 'blob:scaled') });
        expect(opens).toEqual([]);
    });

    it('is dropped by a tap elsewhere, and a tap on another picture takes its place', async () => {
        const first = await row(photo());
        const second = await row(photo({ timestamp: 2_000_000 }, { url: 'https://x/b.jpg' }));
        tap(first.el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!);
        tap(second.el.shadowRoot!.querySelector<HTMLButtonElement>('.shot--waiting')!);
        expect(pendingOpen()).toEqual({ url: 'https://x/b.jpg', kind: 'image' });
        await moveTo(first.el, { [URL_A]: state('done', 'blob:a') });
        expect(first.opens).toEqual([]);

        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
        expect(pendingOpen()).toBeNull();
        await moveTo(second.el, { 'https://x/b.jpg': state('done', 'blob:b') });
        expect(second.opens).toEqual([]);
    });

    it('a picture already in opens at once, with no fetch', async () => {
        const { el, loads, opens } = await row(photo(), { [URL_A]: state('done', 'blob:scaled') });
        tap(el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!);
        expect(loads).toEqual([]);
        expect(opens).toEqual([{ url: URL_A, kind: 'image' }]);
    });
});

describe('our own picture', () => {
    /*
     * The page adopts the file it uploaded (`Attachments.adopt`), and a
     * file sent by path is read from there, so our own row's transfer is
     * `done` without a download: the first tap is the viewer.
     */
    it('opens on the first tap', async () => {
        const own = photo({ is_outgoing: true, from_jid: '' }, { url: URL_A, thumb: 'data:image/webp;base64,UklGRg==', path: '/outbox/a.jpg' });
        const { el, loads, opens } = await row(own, { [URL_A]: state('done', 'blob:own') });
        tap(el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!);
        expect(loads).toEqual([]);
        expect(opens).toEqual([{ url: URL_A, kind: 'image' }]);
    });

    it('still being read when tapped, opens when it is in', async () => {
        const own = photo({ is_outgoing: true, from_jid: '' }, { url: URL_A, thumb: 'data:image/webp;base64,UklGRg==', path: '/outbox/a.jpg' });
        const { el, loads, opens } = await row(own, { [URL_A]: state('active') });
        tap(el.shadowRoot!.querySelector<HTMLImageElement>('img.shot')!);
        // Already on its way: joined, not asked for again.
        expect(loads).toEqual([]);
        await moveTo(el, { [URL_A]: state('done', 'blob:own') });
        expect(opens).toEqual([{ url: URL_A, kind: 'image' }]);
    });
});

describe('a tap on a clip that is not here yet', () => {
    it('fetches it and plays it in its bubble once it is in', async () => {
        const clip = photo({}, { url: 'https://x/b.mp4', type: 'video', name: 'b.mp4', mime: 'video/mp4' });
        const { el, loads, opens } = await row(clip);
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.clip--idle')!);
        expect(loads).toEqual(['https://x/b.mp4']);
        expect(pendingOpen()).toEqual({ url: 'https://x/b.mp4', kind: 'video' });
        await moveTo(el, { 'https://x/b.mp4': state('active') });
        let played = 0;
        const proto = HTMLMediaElement.prototype as unknown as { play: () => Promise<void> };
        const savedPlay = proto.play;
        proto.play = async () => {
            played++;
        };
        try {
            await moveTo(el, { 'https://x/b.mp4': state('done', 'blob:clip') });
            expect(played).toBe(1);
            expect(opens).toEqual([]);
            expect(pendingOpen()).toBeNull();
        } finally {
            proto.play = savedPlay;
        }
    });
});

describe('a clip whose engine refuses sound without a fresh gesture', () => {
    it('plays muted rather than standing still', async () => {
        const clip = photo({}, { url: 'https://x/c.mp4', type: 'video', name: 'c.mp4', mime: 'video/mp4' });
        const { el } = await row(clip);
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.clip--idle')!);
        await moveTo(el, { 'https://x/c.mp4': state('active') });
        const calls: boolean[] = [];
        const proto = HTMLMediaElement.prototype as unknown as { play: () => Promise<void> };
        const savedPlay = proto.play;
        proto.play = function (this: HTMLMediaElement) {
            calls.push(this.muted);
            return this.muted ? Promise.resolve() : Promise.reject(new DOMException('no gesture', 'NotAllowedError'));
        };
        try {
            await moveTo(el, { 'https://x/c.mp4': state('done', 'blob:clip') });
            await new Promise((r) => setTimeout(r, 0));
            expect(calls).toEqual([false, true]);
            expect(el.shadowRoot!.querySelector<HTMLVideoElement>('video.clip')!.muted).toBe(true);
        } finally {
            proto.play = savedPlay;
        }
    });

    it('is left alone when the play fails for another reason', async () => {
        const clip = photo({}, { url: 'https://x/d.mp4', type: 'video', name: 'd.mp4', mime: 'video/mp4' });
        const { el } = await row(clip);
        tap(el.shadowRoot!.querySelector<HTMLButtonElement>('.clip--idle')!);
        await moveTo(el, { 'https://x/d.mp4': state('active') });
        const calls: boolean[] = [];
        const proto = HTMLMediaElement.prototype as unknown as { play: () => Promise<void> };
        const savedPlay = proto.play;
        proto.play = function (this: HTMLMediaElement) {
            calls.push(this.muted);
            return Promise.reject(new DOMException('codec', 'NotSupportedError'));
        };
        try {
            await moveTo(el, { 'https://x/d.mp4': state('done', 'blob:clip') });
            await new Promise((r) => setTimeout(r, 0));
            expect(calls).toEqual([false]);
        } finally {
            proto.play = savedPlay;
        }
    });
});
