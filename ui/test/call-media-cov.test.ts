// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyPlayback, callSinks, feedSinks, releaseSinks } from '../src/views/call-media.js';
import { WAIT } from './timing.js';

/*
 * The speaker's volume and output onto a call's audio: an output the
 * engine refuses is said in the log and the call plays on.
 */

afterEach(() => {
    releaseSinks('pb');
    releaseSinks('fs');
    vi.restoreAllMocks();
});

describe('the speaker onto a call', () => {
    it('sets the volume, moves the output where it differs, and logs an output the engine refuses', async () => {
        const audio = callSinks('pb').audio as HTMLAudioElement & { sinkId?: string; setSinkId?: (id: string) => Promise<void> };
        const setSinkId = vi.fn(async (_id: string) => {
            throw new Error('NotFoundError');
        });
        let sink = '';
        Object.defineProperty(audio, 'sinkId', { configurable: true, get: () => sink });
        Object.defineProperty(audio, 'setSinkId', { configurable: true, value: setSinkId });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        applyPlayback({ volume: 0.4, sinkId: 'headphones' });
        expect(audio.volume).toBe(0.4);
        expect(setSinkId).toHaveBeenCalledWith('headphones');
        await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('anotherim: setSinkId refused:', expect.any(Error)), WAIT);

        // Already there: asked nothing again.
        sink = 'headphones';
        applyPlayback({ volume: 0.4, sinkId: 'headphones' });
        expect(setSinkId).toHaveBeenCalledTimes(1);
    });
});

describe('a call\'s sound onto its sink', () => {
    /** A stand-in MediaStream whose audio tracks can grow, as an SFU call's does when someone joins. */
    function stream(ids: string[]): MediaStream {
        const tracks = ids.map((id) => ({ id, kind: 'audio' }));
        return { getAudioTracks: () => tracks, getTracks: () => tracks, add: (id: string) => tracks.push({ id, kind: 'audio' }) } as unknown as MediaStream;
    }

    it('sets the stream again when an audio track joined it, and leaves it alone otherwise', () => {
        const sinks = callSinks('fs');
        const audio = sinks.audio as HTMLAudioElement;
        for (const el of [sinks.remote, sinks.self]) {
            let v: unknown = null;
            Object.defineProperty(el, 'srcObject', { configurable: true, get: () => v, set: (x) => { v = x; } });
        }
        const sets: unknown[] = [];
        let src: unknown = null;
        Object.defineProperty(audio, 'srcObject', { configurable: true, get: () => src, set: (v) => { src = v; sets.push(v); } });
        const s = stream(['a']);
        feedSinks('fs', s, null);
        expect(sets).toEqual([null, s]);
        // The same stream, the same tracks: playback not restarted.
        feedSinks('fs', s, null);
        expect(sets).toHaveLength(2);
        // A participant who came after us: the element plays the new track only once set again.
        (s as unknown as { add: (id: string) => void }).add('b');
        feedSinks('fs', s, null);
        expect(sets).toEqual([null, s, null, s]);
        expect(audio.dataset.tracks).toBe('a b');
        feedSinks('fs', null, null);
        expect(src).toBeNull();
    });
});
