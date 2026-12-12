// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isVoiceNote } from '../src/protocol/model.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { oggOpusPackets, oggOpusToWebm, webmOpusPackets } from '../src/state/ogg-opus.js';
import { asOggOpus, canRecord, offeredTypes, VoiceRecorder } from '../src/state/voice-recorder.js';
import { AimVoiceNote, clock } from '../src/views/voice-note.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import { WAIT } from './timing.js';

/** ffmpeg's two seconds of Ogg Opus (tools/media-samples); a path, happy-dom's URL being no file URL. */
const OPUS_OGG = join(dirname(fileURLToPath(import.meta.url)), '../../tools/media-samples/opus.ogg');

describe('voice notes: what counts as one', () => {
    it('is what the Qt client draws as a player', () => {
        const a = { mime: 'audio/ogg', type: 'audio', kind: '', duration: 0 };
        expect(isVoiceNote({ ...a, kind: 'voice' })).toBe(true);
        // Audio that knows its length, from a client that does not mark notes.
        expect(isVoiceNote({ ...a, duration: 3000 })).toBe(true);
        expect(isVoiceNote(a)).toBe(false);
        expect(isVoiceNote({ mime: 'application/pdf', type: 'file', kind: '', duration: 3000 })).toBe(false);
    });

    it('records a voice note in Opus wherever the engine records it, AAC only where none does', () => {
        // Every engine below, by what its MediaRecorder offers.
        const engines: Record<string, (t: string) => boolean> = {
            // Firefox: Ogg (and WebM) Opus.
            firefox: (t) => t.startsWith('audio/ogg') || t.startsWith('audio/webm'),
            // Chromium -- WebView2, Android's WebView, Chrome -- with an AAC encoder.
            chromium: (t) => t.startsWith('audio/webm') || t.startsWith('audio/mp4'),
            // Chromium without one (Debian's, measured: no mp4a.40.2).
            'chromium, no AAC': (t) => t.startsWith('audio/webm') || t === 'audio/mp4;codecs=opus' || t === 'audio/mp4',
            // WebKitGTK: offers Ogg and refuses it at start (tried in turn), records WebM.
            webkitgtk: (t) => t.startsWith('audio/ogg') || t.startsWith('audio/webm'),
            // WKWebView from macOS 15.4 (Safari 18.4): WebM Opus and MP4 AAC.
            'wkwebview 15.4': (t) => t.startsWith('audio/webm') || t === 'audio/mp4;codecs=mp4a.40.2' || t === 'audio/mp4',
            // WKWebView before: MP4 AAC alone.
            'wkwebview old': (t) => t === 'audio/mp4;codecs=mp4a.40.2' || t === 'audio/mp4',
        };
        const first = Object.fromEntries(Object.entries(engines).map(([k, f]) => [k, offeredTypes(f)[0] ?? '']));
        expect(first).toEqual({
            firefox: 'audio/ogg;codecs=opus',
            chromium: 'audio/webm;codecs=opus',
            'chromium, no AAC': 'audio/webm;codecs=opus',
            webkitgtk: 'audio/ogg;codecs=opus',
            'wkwebview 15.4': 'audio/webm;codecs=opus',
            'wkwebview old': 'audio/mp4;codecs=mp4a.40.2',
        });
        // WebKitGTK's refused Ogg is followed by WebM Opus.
        expect(offeredTypes(engines.webkitgtk!)[1]).toBe('audio/webm;codecs=opus');
        // Opus in MP4 where it is the only Opus offered, before AAC.
        expect(offeredTypes((t) => t.startsWith('audio/mp4'))[0]).toBe('audio/mp4;codecs=opus');
        expect(offeredTypes(() => true)).toEqual([
            'audio/ogg;codecs=opus',
            'audio/webm;codecs=opus',
            'audio/mp4;codecs=opus',
            'audio/mp4;codecs=mp4a.40.2',
            'audio/mp4',
            'audio/webm',
        ]);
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

    it('sends a WebM Opus recording as Ogg Opus, the same packets', async () => {
        stubMedia();
        const ogg = new Uint8Array(readFileSync(OPUS_OGG));
        const webm = oggOpusToWebm(ogg)!;
        class Records extends FakeRecorder {
            override stop() {
                this.state = 'inactive';
                const e = new Event('dataavailable') as Event & { data: Blob };
                e.data = new Blob([webm], { type: this.mimeType });
                this.dispatchEvent(e);
                this.dispatchEvent(new Event('stop'));
            }
        }
        vi.stubGlobal('MediaRecorder', Records);
        const r = new VoiceRecorder();
        const t0 = performance.now();
        vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 2000);
        await r.start();
        const note = await r.stop();
        expect(note?.blob.type).toBe('audio/ogg');
        const sent = new Uint8Array(await note!.blob.arrayBuffer());
        expect(oggOpusPackets(sent)!.packets).toEqual(webmOpusPackets(webm)!.packets);
        expect(note?.durationMs).toBe(2000);
    });

    it('names a recording by its bytes, and sends what it cannot rewrite as it came', async () => {
        const mp4 = Uint8Array.of(0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20);
        // An engine that called its MP4 WebM.
        expect((await asOggOpus(new Blob([mp4], { type: 'audio/webm' }))).type).toBe('audio/mp4');
        const ogg = new Blob([readFileSync(OPUS_OGG)], { type: 'audio/ogg' });
        expect(await asOggOpus(ogg)).toBe(ogg);
        const unknown = new Blob([new Uint8Array(64)], { type: 'audio/webm' });
        expect(await asOggOpus(unknown)).toBe(unknown);
        // A WebM with no Opus in it that can be read: as it came, a WebM.
        const broken = new Blob([Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x80)], { type: 'audio/webm' });
        expect((await asOggOpus(broken)).type).toBe('audio/webm');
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

    it('hands an engine that refuses an Ogg note the same note as WebM, and plays it', async () => {
        const ogg = new Uint8Array(readFileSync(OPUS_OGG));
        const fetched = vi.fn(async () => new Response(ogg));
        vi.stubGlobal('fetch', fetched);
        let made: Blob | null = null;
        vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
            made = b as Blob;
            return 'blob:webm';
        });
        const revoked = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        // WKWebView before macOS 15.4: Ogg refused, WebM played.
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
            return this.src.endsWith('blob:webm') ? Promise.resolve() : Promise.reject(new DOMException('no', 'NotSupportedError'));
        });
        const el = document.createElement('aim-voice-note') as AimVoiceNote;
        el.src = 'blob:ogg';
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.click();
        await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2), WAIT);
        expect(fetched).toHaveBeenCalledWith('blob:ogg');
        expect(made!.type).toBe('audio/webm');
        expect(webmOpusPackets(new Uint8Array(await made!.arrayBuffer()))!.packets).toEqual(oggOpusPackets(ogg)!.packets);
        expect(el.shadowRoot!.querySelector('audio')!.src).toContain('blob:webm');
        expect(el.shadowRoot!.querySelector('.error')).toBeNull();
        // The element's own error for the Ogg shares the one rewrite.
        el.shadowRoot!.querySelector('audio')!.dispatchEvent(new Event('error'));
        await el.updateComplete;
        expect(fetched).toHaveBeenCalledOnce();
        el.remove();
        expect(revoked).toHaveBeenCalledWith('blob:webm');
        play.mockRestore();
    });

    it('says it failed when the note is not Ogg Opus, as before', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(64))));
        const el = document.createElement('aim-voice-note') as AimVoiceNote;
        el.src = 'blob:other';
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector('audio')!.dispatchEvent(new Event('error'));
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.error')?.textContent).toBe('Failed');
        }, WAIT);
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
        el.media = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.media')).not.toBeNull();
        const sent = vi.fn();
        el.addEventListener('voice-note', sent);
        const t0 = performance.now();
        const now = vi.spyOn(performance, 'now').mockReturnValue(t0);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.mic')!.dispatchEvent(new MouseEvent('click', { detail: 0 }));
        await new Promise((r) => setTimeout(r, 0));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.recording')).not.toBeNull();
        // The recording bar stands where the words stood, in the same pill;
        // the "+" stays at the left, the stickers step aside for it.
        expect(el.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!.hidden).toBe(true);
        expect(el.shadowRoot!.querySelector<HTMLElement>('.words')!.hidden).toBe(true);
        expect(el.shadowRoot!.querySelector('form > .attach + .pill > .recording:first-child')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('.media')).toBeNull();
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
