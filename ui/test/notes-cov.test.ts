// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AimVideoNote } from '../src/views/video-note.js';
import type { AimVoiceNote } from '../src/views/voice-note.js';
import '../src/views/video-note.js';
import '../src/views/voice-note.js';
import { WAIT } from './timing.js';

/*
 * The voice note's and the round video note's player: playing once the
 * bytes asked for arrive, pausing, seeking on the bar, the end, and an
 * engine that refuses the note (even as WebM); the round note's silent
 * loop in and out of view, with and without motion, and a retry in place.
 */

const OPUS_OGG = join(dirname(fileURLToPath(import.meta.url)), '../../tools/media-samples/opus.ogg');

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

/** Playing in happy-dom: the element says it plays, or `refuse` says why not. */
function stubPlayback(refuse: (el: HTMLMediaElement) => boolean = () => false) {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        if (refuse(this)) return Promise.reject(new DOMException('no', 'NotSupportedError'));
        Object.defineProperty(this, 'paused', { value: false, configurable: true });
        this.dispatchEvent(new Event('play'));
        return Promise.resolve();
    });
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
        Object.defineProperty(this, 'paused', { value: true, configurable: true });
        this.dispatchEvent(new Event('pause'));
    });
    return { play, pause };
}

async function voice(set: (el: AimVoiceNote) => void = () => {}): Promise<AimVoiceNote> {
    const el = document.createElement('aim-voice-note') as AimVoiceNote;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const button = (el: HTMLElement, sel: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(sel)!;

describe('<aim-voice-note>', () => {
    it('plays as soon as the bytes asked for arrive, pauses on a second press, and is back at the start when it ends', async () => {
        const { play, pause } = stubPlayback();
        const el = await voice((v) => (v.duration = 10_000));
        button(el, '.play').click();
        await el.updateComplete;
        expect(play).not.toHaveBeenCalled();
        el.src = 'blob:note';
        await el.updateComplete;
        await vi.waitFor(() => expect(play).toHaveBeenCalledOnce(), WAIT);
        await el.updateComplete;
        expect(button(el, '.play').title).toBe('Pause');
        button(el, '.play').click();
        expect(pause).toHaveBeenCalledOnce();
        await el.updateComplete;
        expect(button(el, '.play').title).toBe('Play');
        const audio = el.shadowRoot!.querySelector('audio')!;
        Object.defineProperty(audio, 'currentTime', { value: 4, configurable: true, writable: true });
        audio.dispatchEvent(new Event('timeupdate'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.time')!.textContent!.trim()).toBe('0:04');
        audio.dispatchEvent(new Event('ended'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.time')!.textContent!.trim()).toBe('0:10');
    });

    it('a tap on the bar seeks to that point of the note; with no note or no length it does nothing', async () => {
        stubPlayback();
        const el = await voice((v) => {
            v.src = 'blob:note';
            v.duration = 60_000;
        });
        const track = el.shadowRoot!.querySelector<HTMLElement>('.track')!;
        track.getBoundingClientRect = () => ({ left: 100, width: 200, top: 0, height: 10, right: 300, bottom: 10, x: 100, y: 0, toJSON: () => ({}) }) as DOMRect;
        track.dispatchEvent(new MouseEvent('click', { clientX: 150, bubbles: true }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('audio')!.currentTime).toBe(15);
        expect(el.shadowRoot!.querySelector<HTMLElement>('.fill')!.getAttribute('style')).toContain('--at:25%');
        // Past the end, clamped.
        track.dispatchEvent(new MouseEvent('click', { clientX: 900, bubbles: true }));
        expect(el.shadowRoot!.querySelector('audio')!.currentTime).toBe(60);

        const none = await voice((v) => (v.duration = 60_000));
        const t2 = none.shadowRoot!.querySelector<HTMLElement>('.track')!;
        t2.dispatchEvent(new MouseEvent('click', { clientX: 150, bubbles: true }));
        await none.updateComplete;
        expect(none.shadowRoot!.querySelector<HTMLElement>('.fill')!.getAttribute('style')).toContain('--at:0%');
    });

    it('an Ogg note the engine refuses even as WebM says it failed', async () => {
        const ogg = new Uint8Array(readFileSync(OPUS_OGG));
        vi.stubGlobal('fetch', vi.fn(async () => new Response(ogg)));
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:webm');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const { play } = stubPlayback(() => true);
        const el = await voice((v) => (v.src = 'blob:ogg'));
        button(el, '.play').click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.error')?.textContent).toBe('Failed');
        }, WAIT);
        expect(play).toHaveBeenCalledTimes(2);
        // The WebM it was handed failing too is the end of it.
        el.shadowRoot!.querySelector('audio')!.dispatchEvent(new Event('error'));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.error')?.textContent).toBe('Failed');
    });

    it("an element's error for an Ogg note it can have as WebM is no failure", async () => {
        const ogg = new Uint8Array(readFileSync(OPUS_OGG));
        vi.stubGlobal('fetch', vi.fn(async () => new Response(ogg)));
        vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:webm');
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const el = await voice((v) => (v.src = 'blob:ogg'));
        el.shadowRoot!.querySelector('audio')!.dispatchEvent(new Event('error'));
        await vi.waitFor(() => expect(el.shadowRoot!.querySelector('audio')!.src).toContain('blob:webm'), WAIT);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.error')).toBeNull();
    });

    it('a note whose bytes cannot be fetched again says it failed', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('gone'))));
        const el = await voice((v) => (v.src = 'blob:gone'));
        el.shadowRoot!.querySelector('audio')!.dispatchEvent(new Event('error'));
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.error')?.textContent).toBe('Failed');
        }, WAIT);
    });
});

/** An IntersectionObserver whose answers the test gives. */
function stubObserver() {
    const seen: { fire: (visible: boolean) => void; disconnected: boolean } = { fire: () => {}, disconnected: false };
    class FakeObserver {
        constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
            seen.fire = (visible) => cb([{ isIntersecting: visible }]);
        }
        observe() {}
        disconnect() {
            seen.disconnected = true;
        }
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    return seen;
}

async function video(set: (el: AimVideoNote) => void = () => {}): Promise<AimVideoNote> {
    const el = document.createElement('aim-video-note') as AimVideoNote;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

describe('<aim-video-note>', () => {
    it('loops silently while in view and stops out of it; not at all where motion is to be reduced', async () => {
        const { play, pause } = stubPlayback();
        const io = stubObserver();
        const el = await video((v) => {
            v.src = 'blob:clip';
            v.duration = 5000;
        });
        io.fire(true);
        expect(play).toHaveBeenCalledTimes(1);
        const v = el.shadowRoot!.querySelector('video')!;
        expect(v.muted).toBe(true);
        io.fire(false);
        expect(pause).toHaveBeenCalled();
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }));
        play.mockClear();
        io.fire(true);
        expect(play).not.toHaveBeenCalled();
        // A matchMedia that throws is no reduced motion.
        vi.stubGlobal('matchMedia', () => {
            throw new Error('no media queries');
        });
        io.fire(true);
        expect(play).toHaveBeenCalledTimes(1);
        el.remove();
        expect(io.disconnected).toBe(true);
    });

    it('with no IntersectionObserver plays as if in view', async () => {
        const { play } = stubPlayback();
        vi.stubGlobal('IntersectionObserver', undefined);
        await video((v) => (v.src = 'blob:clip'));
        expect(play).toHaveBeenCalled();
    });

    it('a tap with no bytes asks for them and plays with sound once they come', async () => {
        const { play } = stubPlayback();
        stubObserver();
        const el = await video((v) => (v.duration = 5000));
        const asked = vi.fn();
        el.addEventListener('want-load', asked);
        button(el, 'button.face').click();
        await el.updateComplete;
        expect(asked).toHaveBeenCalledOnce();
        el.src = 'blob:clip';
        await el.updateComplete;
        await vi.waitFor(() => expect(play).toHaveBeenCalled(), WAIT);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('video')!.muted).toBe(false);
        expect(button(el, 'button.face').getAttribute('aria-label')).toBe('Pause video message');
    });

    it('a note the engine refuses to play says so, and a tap tries it once more in place', async () => {
        let refuse = true;
        const { play } = stubPlayback(() => refuse);
        stubObserver();
        const el = await video((v) => {
            v.src = 'blob:clip';
            v.duration = 5000;
        });
        // A video element that will not seek yet starts where it is.
        const seek = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
        Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
            configurable: true,
            get: () => 0,
            set: () => {
                throw new DOMException('not seekable', 'InvalidStateError');
            },
        });
        try {
            button(el, 'button.face').click();
            await vi.waitFor(async () => {
                await el.updateComplete;
                expect(el.shadowRoot!.querySelector('.time')!.textContent).toBe('Failed');
            }, WAIT);
            expect(button(el, 'button.face').getAttribute('aria-label')).toBe('Video message could not be loaded; tap to try again');
            refuse = false;
            play.mockClear();
            button(el, 'button.face').click();
            await vi.waitFor(() => expect(play).toHaveBeenCalled(), WAIT);
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.time')!.textContent).not.toBe('Failed');
        } finally {
            if (seek) Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', seek);
            else delete (HTMLMediaElement.prototype as { currentTime?: number }).currentTime;
        }
    });
});
