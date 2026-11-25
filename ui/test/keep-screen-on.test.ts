// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { holdScreenOn } from '../src/state/keep-screen-on.js';
import { VoiceRecorder } from '../src/state/voice-recorder.js';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * The screen kept on while a note records (tester report, 2026-11-25: a
 * forty-second voice note, the screen timed out, the lock cut it off): the
 * Android shell's FLAG_KEEP_SCREEN_ON from the recorder's start to its end,
 * however it ends.
 */

const g = globalThis as { AndroidShell?: unknown };

class FakeStream {
    readonly tracks = [{ kind: 'audio', stop: vi.fn() }];
    getTracks() {
        return this.tracks;
    }
    getAudioTracks() {
        return this.tracks;
    }
    getVideoTracks() {
        return [];
    }
}

class FakeRecorder extends EventTarget {
    static isTypeSupported = (t: string) => t.startsWith('audio/webm');
    static refuse = false;
    static last: FakeRecorder | null = null;
    state: 'inactive' | 'recording' = 'inactive';
    mimeType = 'audio/webm';
    constructor() {
        super();
        if (FakeRecorder.refuse) throw Object.assign(new Error('no'), { name: 'NotSupportedError' });
        FakeRecorder.last = this;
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

/** The shell's flag as the page has set it, every call in order. */
function shell() {
    const calls: boolean[] = [];
    g.AndroidShell = fakeAndroidShell({ keepScreenOn: (on: boolean) => calls.push(on) });
    return calls;
}

function stubMedia(getUserMedia: () => Promise<unknown> = async () => new FakeStream()) {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal('AudioContext', undefined);
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
}

afterEach(() => {
    delete g.AndroidShell;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeRecorder.refuse = false;
    FakeRecorder.last = null;
});

describe('the screen while a note records', () => {
    it('stays on from the start to a stop that sends the note', async () => {
        const calls = shell();
        stubMedia();
        const t0 = performance.now();
        vi.spyOn(performance, 'now').mockReturnValueOnce(t0).mockReturnValue(t0 + 40_000);
        const r = new VoiceRecorder();
        await r.start();
        expect(calls).toEqual([true]);
        const note = await r.stop();
        expect(note?.durationMs).toBe(40_000);
        expect(calls).toEqual([true, false]);
    });

    it('goes back to timing out on a cancel, once however often it is cancelled', async () => {
        const calls = shell();
        stubMedia();
        const r = new VoiceRecorder();
        await r.start();
        r.cancel();
        r.cancel();
        await r.stop();
        expect(calls).toEqual([true, false]);
    });

    it('goes back when the engine ends the recording by itself (the device went away)', async () => {
        const calls = shell();
        stubMedia();
        const r = new VoiceRecorder();
        await r.start();
        FakeRecorder.last!.stop();
        expect(r.recording).toBe(false);
        expect(calls).toEqual([true, false]);
    });

    it('is never kept on when the microphone or the recorder refuses', async () => {
        const calls = shell();
        stubMedia(async () => {
            throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        });
        await expect(new VoiceRecorder().start()).rejects.toThrow();
        stubMedia();
        FakeRecorder.refuse = true;
        await expect(new VoiceRecorder().start()).rejects.toThrow();
        expect(calls).toEqual([]);
    });

    it('lets go when the page goes away mid-recording, and a later release changes nothing', async () => {
        const calls = shell();
        stubMedia();
        const r = new VoiceRecorder();
        await r.start();
        window.dispatchEvent(new Event('pagehide'));
        expect(calls).toEqual([true, false]);
        r.cancel();
        expect(calls).toEqual([true, false]);
        // The next recording holds it again.
        const again = new VoiceRecorder();
        await again.start();
        again.cancel();
        expect(calls).toEqual([true, false, true, false]);
    });
});

describe('holding the screen on', () => {
    it('counts its holders: on with the first, off with the last', () => {
        const calls = shell();
        const a = holdScreenOn();
        const b = holdScreenOn();
        a();
        a();
        expect(calls).toEqual([true]);
        b();
        expect(calls).toEqual([true, false]);
    });

    it('does nothing without the shell, or with one too old to know it', () => {
        holdScreenOn()();
        g.AndroidShell = fakeAndroidShell();
        holdScreenOn()();
        g.AndroidShell = fakeAndroidShell({
            keepScreenOn: () => {
                throw new Error('gone');
            },
        });
        expect(() => holdScreenOn()()).not.toThrow();
    });
});
