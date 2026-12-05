// @vitest-environment happy-dom
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

// A video's poster is taken from its first frame, which happy-dom never
// decodes: the grab would wait out its timeout.
vi.mock('../src/protocol/thumbs.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/protocol/thumbs.js')>()),
    wireVideoThumbnail: async () => null,
}));

import type { Message, Transfer } from '../src/protocol/model.js';
import { isAnimation } from '../src/protocol/model.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { TELEGRAM_PEER, attachment, media } from '../src/protocol/mock/fixtures.js';
import { Attachments } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import '../src/views/message-row.js';
import { ringText } from './ring-helper.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * #65: a Telegram GIF (a silent MP4) through the gateway, its share marked
 * https://ns.another.im/animation/0, which libtacky reads as kind `animation`. It plays
 * in place while on screen (views/clips.ts), muted and looping, with no play button, name, length
 * or size, and opens in the viewer on a tap, with "GIF autoplay" on; a plain video
 * keeps its card.
 */

const GIF = 'https://example.org/upload/tg/IMG_5649.MOV';
const CLIP = 'https://example.org/upload/tg/clip.mp4';

function msg(over: Partial<Message>): Message {
    return {
        timestamp: 1000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: TELEGRAM_PEER,
        ...over,
    } as Message;
}

const gif = () =>
    msg({
        content: media('', [
            attachment({ url: GIF, type: 'file', mime: 'video/mp4', name: 'IMG_5649.MOV', kind: 'animation', size: 183_402, width: 480, height: 854, duration: 2400 }),
        ]),
    });
const clip = () =>
    msg({
        content: media('', [attachment({ url: CLIP, type: 'file', mime: 'video/mp4', name: 'clip.mp4', size: 20_000, width: 1280, height: 720, duration: 3500 })]),
    });
const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, width: 480, height: 854, error: '' });

async function draw(m: Message, transfers: Record<string, Transfer> = {}) {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    // "GIF autoplay" on: as it was drawn before the setting (off: gif-autoplay.test.ts).
    el.autoplayGifs = true;
    document.body.appendChild(el);
    await el.updateComplete;
    await el.shadowRoot!.querySelector<HTMLElement & { updateComplete: Promise<unknown> }>("aim-gif")?.updateComplete;
    return el;
}

/** Every clip drawn is on screen at once (views/clips.ts plays only those). */
class OnScreen {
    constructor(private cb: (e: Array<{ target: Element; isIntersecting: boolean }>) => void) {}
    observe(target: Element) {
        this.cb([{ target, isIntersecting: true }]);
    }
    unobserve() {}
}
vi.stubGlobal('IntersectionObserver', OnScreen);

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('a GIF through the gateway (#65)', () => {
    it('is an animation only as a clip marked so: not a plain video, not a GIF picture', () => {
        expect(isAnimation({ kind: 'animation', mime: 'video/mp4', type: 'file' })).toBe(true);
        expect(isAnimation({ kind: '', mime: 'video/mp4', type: 'file' })).toBe(false);
        expect(isAnimation({ kind: 'animation', mime: 'image/gif', type: 'image' })).toBe(false);
        expect(isAnimation({ kind: 'animation', mime: 'application/pdf', type: 'file' })).toBe(false);
    });

    it('once here and on screen plays, muted and looping (by hand), with no controls, name, length or size', async () => {
        const play0 = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const el = await draw(gif(), { [GIF]: done('blob:gif') });
        const root = el.shadowRoot!;
        const v = root.querySelector<HTMLVideoElement>('video.clip.animation')!;
        expect(v.getAttribute('src')).toBe('blob:gif');
        expect(play0).toHaveBeenCalled();
        play0.mockRestore();
        expect(['muted', 'playsinline'].every((a) => v.hasAttribute(a))).toBe(true);
        expect(v.muted).toBe(true);
        expect(v.hasAttribute('controls')).toBe(false);
        // Looped by hand (WebKitGTK hangs on `loop` over H.264): its end
        // takes it back to the start and plays on.
        expect(v.hasAttribute('loop')).toBe(false);
        const play = vi.spyOn(v, 'play').mockResolvedValue(undefined);
        v.currentTime = 2;
        v.dispatchEvent(new Event('ended'));
        expect(v.currentTime).toBe(0);
        expect(play).toHaveBeenCalled();
        expect(root.querySelector('.play, .clip-name, .clip-meta, .attachment')).toBeNull();
        expect(root.textContent).not.toContain('IMG_5649');
        expect(v.title).not.toContain('IMG_5649');
    });

    it('a tap opens it in the viewer as a video', async () => {
        const el = await draw(gif(), { [GIF]: done('blob:gif') });
        const opened = vi.fn();
        el.addEventListener('open-attachment', (e) => opened((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLVideoElement>('video.clip.animation')!.click();
        expect(opened).toHaveBeenCalledWith({ url: GIF, mime: 'video/mp4', kind: 'video' });
    });

    it('before it is here: the GIF badge alone, no play button, name or size; while fetched how far', async () => {
        const idle = (await draw(gif())).shadowRoot!;
        const b = idle.querySelector<HTMLButtonElement>('button.clip--idle.animation')!;
        expect(b.querySelector('.gif-badge')!.textContent).toBe('GIF');
        expect(idle.querySelector('.play, .clip-name, .clip-meta')).toBeNull();
        expect(idle.textContent).not.toContain('KB');
        document.body.innerHTML = '';
        const active = (await draw(gif(), { [GIF]: { state: 'active', loaded: 50, total: 100, src: '', width: 0, height: 0, error: '' } })).shadowRoot!;
        // How far, as the ring's numbers (transfer-ring.ts).
        expect(await ringText(active.querySelector('.clip.animation'))).toBe('50 B / 100 B · 50%');
    });

    it('a plain video keeps its card: the play button, its name and its size', async () => {
        const root = (await draw(clip())).shadowRoot!;
        expect(root.querySelector('.animation')).toBeNull();
        expect(root.querySelector('.clip--idle .play')).not.toBeNull();
        expect(root.querySelector('.clip-name')!.textContent).toBe('clip.mp4');
    });

    it('is fetched by itself under the auto-download policy, as a picture is', async () => {
        // Asked for, never answered: the request is all this checks.
        const saved = globalThis.XMLHttpRequest;
        globalThis.XMLHttpRequest = class {
            upload = { addEventListener() {} };
            responseType = '';
            timeout = 0;
            open() {}
            setRequestHeader() {}
            addEventListener() {}
            send() {}
            abort() {}
        } as unknown as typeof globalThis.XMLHttpRequest;
        onTestFinished(() => void (globalThis.XMLHttpRequest = saved));
        const want = vi.spyOn(Attachments.prototype, 'want');
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(TELEGRAM_PEER);
        await vi.waitFor(() => expect(want.mock.calls.some(([u]) => u === GIF)).toBe(true));
        const [, opts] = want.mock.calls.find(([u]) => u === GIF)!;
        expect(opts).toMatchObject({ auto: true, mime: 'video/mp4' });
        const row = store.state.messages.find((m) => m.content?.attachments?.[0]?.url === GIF)!;
        expect(row.content!.attachments![0]!.kind).toBe('animation');
    });
});
