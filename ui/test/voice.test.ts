// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isVoiceNote } from '../src/protocol/model.js';
import { canRecord, offeredTypes, VoiceRecorder } from '../src/state/voice-recorder.js';
import { AimVoiceNote, clock } from '../src/views/voice-note.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';

describe('voice notes: what counts as one', () => {
    it('is what the Qt client draws as a player', () => {
        const a = { mime: 'audio/ogg', type: 'audio', kind: '', duration: 0 };
        expect(isVoiceNote({ ...a, kind: 'voice' })).toBe(true);
        // Audio that knows its length, from a client that does not mark notes.
        expect(isVoiceNote({ ...a, duration: 3000 })).toBe(true);
        expect(isVoiceNote(a)).toBe(false);
        expect(isVoiceNote({ mime: 'application/pdf', type: 'file', kind: '', duration: 3000 })).toBe(false);
    });

    it('records in the first container the engine supports, MP4 AAC first, then Ogg Opus', () => {
        // What Conversations, Dino and Monal all play.
        expect(offeredTypes(() => true)[0] ?? '').toBe('audio/mp4;codecs=mp4a.40.2');
        // Firefox.
        expect(offeredTypes((t) => !t.startsWith('audio/mp4'))[0] ?? '').toBe('audio/ogg;codecs=opus');
        // Chromium without an AAC encoder: Opus in MP4 before WebM.
        expect(offeredTypes((t) => t === 'audio/mp4;codecs=opus' || t.startsWith('audio/webm'))[0] ?? '').toBe('audio/mp4;codecs=opus');
        expect(offeredTypes((t) => t.startsWith('audio/webm'))[0] ?? '').toBe('audio/webm;codecs=opus');
        expect(offeredTypes(() => false)[0] ?? '').toBe('');
    });

    it('writes a length as m:ss', () => {
        expect(clock(0)).toBe('0:00');
        expect(clock(4200)).toBe('0:04');
        expect(clock(125_000)).toBe('2:05');
    });
});

/** A MediaRecorder that records nothing but says it did. */
class FakeRecorder extends EventTarget {
    static isTypeSupported = (t: string) => t.startsWith('audio/webm');
    state: 'inactive' | 'recording' = 'inactive';
    mimeType: string;
    constructor(_s: unknown, opts?: { mimeType?: string }) {
        super();
        this.mimeType = opts?.mimeType ?? 'audio/webm';
    }
    start() {
        this.state = 'recording';
    }
    stop() {
        this.state = 'inactive';
        const e = new Event('dataavailable') as Event & { data: Blob };
        e.data = new Blob([new Uint8Array(64)], { type: this.mimeType });
        this.dispatchEvent(e);
        this.dispatchEvent(new Event('stop'));
    }
}

function stubMedia(permission: 'granted' | 'denied' = 'granted') {
    const track = { stop: vi.fn() };
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            getUserMedia: async () => {
                if (permission === 'denied') throw new DOMException('no', 'NotAllowedError');
                return { getTracks: () => [track] };
            },
        },
    });
    return track;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('VoiceRecorder', () => {
    it('hands back the note and releases the microphone', async () => {
        const track = stubMedia();
        expect(canRecord()).toBe(true);
        const r = new VoiceRecorder();
        const t0 = performance.now();
        vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 2500);
        await r.start();
        const note = await r.stop();
        expect(note?.durationMs).toBe(2500);
        expect(note?.blob.type).toBe('audio/webm');
        expect(track.stop).toHaveBeenCalled();
    });

    it('drops a tap too short to be a note', async () => {
        stubMedia();
        const r = new VoiceRecorder();
        const t0 = performance.now();
        vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 100);
        await r.start();
        expect(await r.stop()).toBeNull();
    });

    it('tries the next offered type when one is offered and refused, as WebKitGTK refuses Ogg', async () => {
        const track = stubMedia();
        const tried: string[] = [];
        class Picky extends FakeRecorder {
            static override isTypeSupported = (t: string) => t.startsWith('audio/ogg') || t.startsWith('audio/webm');
            override start() {
                tried.push(this.mimeType);
                if (this.mimeType.startsWith('audio/ogg')) throw new DOMException('unsupported', 'NotSupportedError');
                super.start();
            }
        }
        vi.stubGlobal('MediaRecorder', Picky);
        expect(offeredTypes()).toEqual(['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm']);
        const r = new VoiceRecorder();
        const t0 = performance.now();
        vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 2000);
        await r.start();
        expect(tried).toEqual(['audio/ogg;codecs=opus', 'audio/webm;codecs=opus']);
        const note = await r.stop();
        expect(note?.blob.type).toBe('audio/webm');
        expect(note?.durationMs).toBe(2000);
        expect(track.stop).toHaveBeenCalled();
    });

    it('says the system cannot record when every offered type is refused, and lets the microphone go', async () => {
        const track = stubMedia();
        class Refuses extends FakeRecorder {
            override start() {
                throw new DOMException('The MediaRecorder is unsupported on this platform', 'NotSupportedError');
            }
        }
        vi.stubGlobal('MediaRecorder', Refuses);
        const r = new VoiceRecorder();
        await expect(r.start()).rejects.toThrow('This system cannot record voice messages.');
        expect(r.recording).toBe(false);
        expect(track.stop).toHaveBeenCalled();
    });

    it('says the microphone is off, in words', async () => {
        stubMedia('denied');
        await expect(new VoiceRecorder().start()).rejects.toThrow('Microphone access is off for another.im.');
    });
});

describe('<aim-voice-note>', () => {
    it('shows the length, and asks for the note before it can play', async () => {
        const el = document.createElement('aim-voice-note') as AimVoiceNote;
        el.duration = 65_000;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.time')!.textContent!.trim()).toBe('1:05');
        const asked = vi.fn();
        el.addEventListener('want-load', asked);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.click();
        await el.updateComplete;
        expect(asked).toHaveBeenCalledOnce();
        // Waiting for the bytes, the button does not take a second press.
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.disabled).toBe(true);
        // The fetch failed: the button asks again rather than waiting forever.
        el.state = 'active';
        await el.updateComplete;
        el.state = 'failed';
        await el.updateComplete;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.disabled).toBe(false);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.click();
        expect(asked).toHaveBeenCalledTimes(2);
        el.remove();
    });

    it('draws its symbols as the SVG icons, not glyphs', async () => {
        const el = document.createElement('aim-voice-note') as AimVoiceNote;
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.play svg')?.getAttribute('data-icon')).toBe('playArrow');
        el.remove();
    });
});

describe('the composer mic', () => {
    async function composer(voice = true) {
        const el = document.createElement('aim-composer') as AimComposer;
        el.voice = voice;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('takes the place of Send while there is nothing to send, and gives it back once there is', async () => {
        const el = await composer();
        expect(el.shadowRoot!.querySelector('.mic')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.send')).toBeNull();
        el.value = 'hi';
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.mic')).toBeNull();
        el.remove();
    });

    it('is not offered where nothing can record', async () => {
        const el = await composer(false);
        expect(el.shadowRoot!.querySelector('.mic')).toBeNull();
        el.remove();
    });

    it('records from the keyboard: one press starts, the next sends', async () => {
        stubMedia();
        const el = await composer();
        el.stickers = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.stickers')).not.toBeNull();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.mic')!.dispatchEvent(new MouseEvent('click', { detail: 0 }));
        await new Promise((r) => setTimeout(r, 0));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.recording')).not.toBeNull();
        // The recording bar stands where the words stood, in the same strip;
        // the paperclip stays at the left, the stickers step aside for it.
        expect(el.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!.hidden).toBe(true);
        expect(el.shadowRoot!.querySelector('form > .attach + .recording')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.stickers')).toBeNull();
        now.mockReturnValue(t0 + 3000);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.mic')!.dispatchEvent(new MouseEvent('click', { detail: 0 }));
        await new Promise((r) => setTimeout(r, 0));
        expect(sent).toHaveBeenCalledOnce();
        expect((sent.mock.calls[0]![0] as CustomEvent<{ durationMs: number }>).detail.durationMs).toBe(3000);
        el.remove();
    });

    it('says why when the microphone is refused', async () => {
        stubMedia('denied');
        const el = await composer();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.mic')!.dispatchEvent(new MouseEvent('click', { detail: 0 }));
        await new Promise((r) => setTimeout(r, 0));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.voice-error')!.textContent).toContain('Microphone access is off');
        expect(el.shadowRoot!.querySelector('.recording')).toBeNull();
        el.remove();
    });
});
