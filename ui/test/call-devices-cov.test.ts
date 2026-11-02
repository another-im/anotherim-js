import { afterEach, describe, expect, it, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import { CallDevices } from '../src/state/call-devices.js';
import { fakeBackend } from './fake-transport.js';

/*
 * The device pickers where the page owns the media: a browser that will not
 * list its devices, the microphone's volume (which only the backend's
 * engine has), and a page whose storage throws when touched.
 */

afterEach(() => vi.restoreAllMocks());

describe('the page’s own devices', () => {
    it('keeps its lists when the browser will not enumerate, and says so on the console', async () => {
        const { backend } = await fakeBackend();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const d = new CallDevices(backend, new TackyApi(backend), {
            engine: () => 'remote',
            browser: { enumerate: async () => Promise.reject(new DOMException('denied', 'NotAllowedError')), canPickSpeaker: false, onDeviceChange: () => () => undefined, storage: null },
        });
        await d.refresh();
        expect(d.state.capture.devices).toEqual([]);
        expect(warn).toHaveBeenCalledWith('anotherim: enumerateDevices failed:', expect.stringContaining('denied'));
    });

    it('has no microphone volume of its own: only the speaker’s is kept and put in force', async () => {
        const { transport, backend } = await fakeBackend();
        const kept = new Map<string, string>();
        const d = new CallDevices(backend, new TackyApi(backend), {
            engine: () => 'remote',
            browser: { enumerate: async () => [], canPickSpeaker: true, onDeviceChange: () => () => undefined, storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } },
        });
        await d.refresh();
        const before = d.state.capture.volume;
        d.setVolume('capture', 0.3);
        expect(d.state.capture.volume).toBe(before);
        expect(transport.sent).toEqual([]);
        d.setVolume('playback', 0.4);
        expect(d.state.playback.volume).toBe(0.4);
        expect(kept.get('anotherim.calls.playbackVolume')).toBe('0.4');
    });

    it('is made over a page whose localStorage throws, keeping nothing', async () => {
        const { backend } = await fakeBackend();
        const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            get() {
                throw new DOMException('insecure', 'SecurityError');
            },
        });
        try {
            const d = new CallDevices(backend, new TackyApi(backend), { engine: () => 'remote', browser: { enumerate: async () => [] } });
            await d.refresh();
            expect(() => d.setVolume('playback', 0.5)).not.toThrow();
            expect(d.state.playback.volume).toBe(0.5);
        } finally {
            if (had) Object.defineProperty(globalThis, 'localStorage', had);
            else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });
});
