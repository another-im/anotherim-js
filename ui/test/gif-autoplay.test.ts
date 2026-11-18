// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/protocol/thumbs.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/protocol/thumbs.js')>()),
    wireVideoThumbnail: async () => null,
}));

import type { Message, Transfer } from '../src/protocol/model.js';
import { TELEGRAM_PEER, attachment, media } from '../src/protocol/mock/fixtures.js';
import { Clips, clips, type ClipElement } from '../src/views/clips.js';
import { DEFAULTS, GIF_AUTOPLAY, gifAutoplay } from '../src/state/preferences.js';
import '../src/views/message-row.js';
import '../src/views/gif-player.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimGif, AimGifFrame } from '../src/views/gif-player.js';

/*
 * GIFs do not play by themselves unless Settings' "Play GIFs automatically"
 * is on (the user, 2026-11-18: "disable auto-play by default, bad for
 * battery"; views/gif-player.ts, views/clips.ts): off, a chat's GIF holds
 * its first frame under a play mark and a tap plays or stops it; the grid's
 * play while pointed at. On or off, only on screen, none in a hidden page,
 * none by itself under prefers-reduced-motion.
 */

type Entry = { target: Element; isIntersecting: boolean };
/** Every clip drawn is on screen at once, unless a test says otherwise. */
let lastIO: { cb: (e: Entry[]) => void } | null = null;
class OnScreen {
    constructor(public cb: (e: Entry[]) => void) {
        lastIO = this;
    }
    observe(target: Element) {
        this.cb([{ target, isIntersecting: true }]);
    }
    unobserve() {}
}
vi.stubGlobal('IntersectionObserver', OnScreen);

class Quiet {
    constructor(public cb: (e: Entry[]) => void) {
        lastIO = this;
    }
    observe() {}
    unobserve() {}
}

function video(): HTMLVideoElement {
    const v = document.createElement('video');
    let paused = true;
    Object.defineProperty(v, 'paused', { get: () => paused });
    v.play = vi.fn(async () => void (paused = false));
    v.pause = vi.fn(() => void (paused = true));
    v.load = vi.fn();
    return v;
}
const see = (v: Element, on = true) => lastIO!.cb([{ target: v, isIntersecting: on }]);

let reduce = false;
function stubMotion() {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-motion') && reduce, addEventListener() {}, removeEventListener() {} }));
}

const GIF = 'https://example.org/upload/tg/wave.mp4';
const PIC = 'https://example.org/upload/dance.gif';
const THUMB = 'data:image/png;base64,iVBORw0KGgo=';

function msg(over: Partial<Message>): Message {
    return { timestamp: 1000, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: TELEGRAM_PEER, ...over } as Message;
}
const gifMsg = () => msg({ content: media('', [attachment({ url: GIF, type: 'file', mime: 'video/mp4', name: 'wave.mp4', kind: 'animation', size: 9000, width: 320, height: 240 })]) });
const picMsg = () => msg({ content: media('', [attachment({ url: PIC, type: 'image', mime: 'image/gif', name: 'dance.gif', size: 9000, width: 96, height: 64, thumb: THUMB })]) });
const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, width: 320, height: 240, error: '' });

async function draw(m: Message, transfers: Record<string, Transfer>, autoplayGifs = false) {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    el.autoplayGifs = autoplayGifs;
    document.body.appendChild(el);
    await el.updateComplete;
    const gif = el.shadowRoot!.querySelector<AimGif>('aim-gif')!;
    await gif.updateComplete;
    return { el, root: el.shadowRoot!, gif };
}

beforeEach(() => {
    reduce = false;
    stubMotion();
});

afterEach(() => {
    clips().reset();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('the setting', () => {
    it('is off by default', () => {
        expect(DEFAULTS[GIF_AUTOPLAY]).toBe('0');
        expect(gifAutoplay({ get: (k, d) => (k === GIF_AUTOPLAY ? (d ?? '') : '') })).toBe(false);
        expect(gifAutoplay({ get: () => '1' })).toBe(true);
        expect(gifAutoplay(null)).toBe(false);
    });
});

describe('a GIF in the chat, autoplay off (the default)', () => {
    it('stands on its first frame under a play mark; a tap plays it, again stops it', async () => {
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        const { root, gif, el } = await draw(gifMsg(), { [GIF]: done('blob:wave') });
        const v = root.querySelector<HTMLVideoElement>('video.clip.animation')!;
        // On screen: its file (so its first frame shows), the thumbnail as the poster, paused.
        expect(v.getAttribute('src')).toBe('blob:wave');
        expect(v.muted).toBe(true);
        expect(play).not.toHaveBeenCalled();
        expect(root.querySelector('aim-gif .gif-play')).not.toBeNull();
        const opened = vi.fn();
        el.addEventListener('open-attachment', opened);
        v.click();
        await gif.updateComplete;
        expect(play).toHaveBeenCalled();
        expect(clips().started(v)).toBe(true);
        expect(root.querySelector('aim-gif .gif-play')).toBeNull();
        expect(opened).not.toHaveBeenCalled();
        v.click();
        await gif.updateComplete;
        expect(pause).toHaveBeenCalled();
        expect(clips().started(v)).toBe(false);
        expect(root.querySelector('aim-gif .gif-play')).not.toBeNull();
    });

    it('the corner button opens it in the viewer', async () => {
        const { el, root } = await draw(gifMsg(), { [GIF]: done('blob:wave') });
        const opened = vi.fn();
        el.addEventListener('open-attachment', (e) => opened((e as CustomEvent).detail));
        root.querySelector<HTMLButtonElement>('.player .expand')!.click();
        expect(opened).toHaveBeenCalledWith({ url: GIF, mime: 'video/mp4', kind: 'video' });
    });

    it('an image/gif shows a still (the thumbnail, then a painted first frame), never the moving <img>, until a tap', async () => {
        const { root, gif } = await draw(picMsg(), { [PIC]: done('blob:dance') });
        const frame = root.querySelector<AimGifFrame>('aim-gif aim-gif-frame.shot')!;
        expect(frame).not.toBeNull();
        expect(frame.paused).toBe(true);
        expect(['poster', 'canvas']).toContain(frame.showing);
        // No <img> anywhere carries the GIF itself while it stands.
        const imgs = [...root.querySelectorAll('img'), ...frame.shadowRoot!.querySelectorAll('img')];
        expect(imgs.some((i) => i.getAttribute('src') === 'blob:dance')).toBe(false);
        expect(root.querySelector('aim-gif .gif-play')).not.toBeNull();
        frame.click();
        await gif.updateComplete;
        expect(frame.paused).toBe(false);
        expect(frame.showing).toBe('img');
        expect(frame.shadowRoot!.querySelector('img:not([hidden])')!.getAttribute('src')).toBe('blob:dance');
        frame.click();
        expect(frame.paused).toBe(true);
        expect(frame.showing).not.toBe('img');
    });
});

describe('a GIF in the chat, autoplay on', () => {
    it('plays by itself, no play mark, a tap opens the viewer', async () => {
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const { el, root } = await draw(gifMsg(), { [GIF]: done('blob:wave') }, true);
        expect(play).toHaveBeenCalled();
        expect(root.querySelector('aim-gif .gif-play, .player .expand')).toBeNull();
        const opened = vi.fn();
        el.addEventListener('open-attachment', (e) => opened((e as CustomEvent).detail));
        root.querySelector<HTMLVideoElement>('video.clip.animation')!.click();
        expect(opened).toHaveBeenCalledWith({ url: GIF, mime: 'video/mp4', kind: 'video' });
    });

    it('an image/gif plays as the <img> itself', async () => {
        const { root } = await draw(picMsg(), { [PIC]: done('blob:dance') }, true);
        const frame = root.querySelector<AimGifFrame>('aim-gif-frame')!;
        expect(frame.paused).toBe(false);
        expect(frame.showing).toBe('img');
    });

    it('under prefers-reduced-motion counts as off', async () => {
        reduce = true;
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const { root, gif } = await draw(gifMsg(), { [GIF]: done('blob:wave') }, true);
        expect(gif.manual).toBe(true);
        expect(play).not.toHaveBeenCalled();
        expect(root.querySelector('aim-gif .gif-play')).not.toBeNull();
    });
});

describe('when a GIF plays (clips.ts)', () => {
    it('one the user started pauses off screen and plays again when back; one not started stays still', () => {
        const c = new Clips(Quiet);
        const [a, b] = [video(), video()];
        c.add(a, 'blob:a', false);
        c.add(b, 'blob:b', false);
        see(a);
        see(b);
        expect(a.paused && b.paused).toBe(true);
        expect(a.getAttribute('src')).toBe('blob:a');
        c.start(a);
        expect(a.paused).toBe(false);
        expect(b.paused).toBe(true);
        see(a, false);
        expect(a.paused).toBe(true);
        expect(a.hasAttribute('src')).toBe(false);
        see(a);
        expect(a.paused).toBe(false);
        // Forgotten on another chat.
        c.reset();
        expect(a.paused).toBe(true);
    });

    it('an autoplaying one pauses off screen and resumes when back', () => {
        const c = new Clips(Quiet);
        const v = video();
        c.add(v, 'blob:v', true);
        see(v);
        expect(v.paused).toBe(false);
        see(v, false);
        expect(v.paused).toBe(true);
        see(v);
        expect(v.paused).toBe(false);
    });

    it('a user-started one goes before the autoplaying ones under the cap', () => {
        const c = new Clips(Quiet);
        const auto = Array.from({ length: 3 }, video);
        auto.forEach((v, i) => (c.add(v, `blob:${i}`, true), see(v)));
        const mine = video();
        c.add(mine, 'blob:mine', false);
        see(mine);
        c.start(mine);
        expect(c.playing[0]).toBe(mine);
        expect(mine.paused).toBe(false);
        expect(auto[2]!.paused).toBe(true);
    });

    it('a hidden page plays none, and plays them again when it shows', () => {
        const c = new Clips(Quiet);
        const v = video();
        c.add(v, 'blob:v', true);
        see(v);
        let hidden = true;
        const d = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        try {
            document.dispatchEvent(new Event('visibilitychange'));
            expect(v.paused).toBe(true);
            expect(c.playing).toEqual([]);
            hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
            expect(v.paused).toBe(false);
        } finally {
            delete (document as unknown as Record<string, unknown>).hidden;
            if (d) Object.defineProperty(Document.prototype, 'hidden', d);
        }
    });

    it('reduced motion stops the autoplaying ones but not a started one', () => {
        reduce = true;
        const c = new Clips(Quiet);
        const [a, b] = [video(), video()];
        c.add(a, 'blob:a', true);
        c.add(b, 'blob:b', true);
        see(a);
        see(b);
        expect(a.paused && b.paused).toBe(true);
        c.start(b);
        expect(c.playing).toEqual([b as unknown as ClipElement]);
    });
});

describe('the Media sheet grid', () => {
    async function cell(kind: 'video' | 'image', auto: boolean) {
        const g = document.createElement('aim-gif');
        g.mode = 'hover';
        g.kind = kind;
        g.src = kind === 'video' ? 'blob:grid-v' : 'blob:grid-i';
        g.auto = auto;
        document.body.appendChild(g);
        await g.updateComplete;
        return g;
    }

    it('stands still and plays while the mouse is over it, no play mark', async () => {
        const g = await cell('image', false);
        const frame = g.player as unknown as AimGifFrame;
        expect(frame.paused).toBe(true);
        expect(g.querySelector('.gif-play')).toBeNull();
        g.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        expect(frame.paused).toBe(false);
        g.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
        expect(frame.paused).toBe(true);
    });

    it('on a touch screen plays while pressed', async () => {
        const g = await cell('image', false);
        const frame = g.player as unknown as AimGifFrame;
        g.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'touch' }));
        expect(frame.paused).toBe(true);
        g.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' }));
        expect(frame.paused).toBe(false);
        g.dispatchEvent(new PointerEvent('pointerup', { pointerType: 'touch' }));
        expect(frame.paused).toBe(true);
    });

    it('a click is the cell\'s (it sends), not a toggle', async () => {
        const g = await cell('video', false);
        const heard = vi.fn();
        document.body.addEventListener('click', heard);
        g.player!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        document.body.removeEventListener('click', heard);
        expect(heard).toHaveBeenCalled();
        expect(clips().started(g.player!)).toBe(false);
    });

    it('with autoplay on plays by itself', async () => {
        const g = await cell('image', true);
        expect((g.player as unknown as AimGifFrame).paused).toBe(false);
    });
});
