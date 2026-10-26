// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyPlayback, callSinks, releaseSinks } from '../src/views/call-media.js';
import { WAIT } from './timing.js';

/*
 * The speaker's volume and output onto a call's audio: an output the
 * engine refuses is said in the log and the call plays on.
 */

afterEach(() => {
    releaseSinks('pb');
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
