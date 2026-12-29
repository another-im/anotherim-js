// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/views/device-test.js';
import type { AimDeviceTest } from '../src/views/device-test.js';
import { phoneLocked } from '../src/state/phone-lock.js';
import { WAIT } from './timing.js';

/** A stream whose tracks remember being stopped. */
function fakeStream() {
    const tracks = [{ stop: vi.fn() }];
    return Object.assign(new MediaStream(), { getTracks: () => tracks, tracks }) as unknown as MediaStream & { tracks: Array<{ stop: ReturnType<typeof vi.fn> }> };
}

type Gum = (c: MediaStreamConstraints) => Promise<MediaStream>;

function mediaDevices(gum: Gum | undefined, devices: () => Promise<MediaDeviceInfo[]> = async () => []) {
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: gum ? { getUserMedia: vi.fn(gum), enumerateDevices: vi.fn(devices) } : {},
    });
    return (navigator as unknown as { mediaDevices: { getUserMedia: ReturnType<typeof vi.fn>; enumerateDevices: ReturnType<typeof vi.fn> } }).mediaDevices;
}

/** WebAudio's analyser, giving a chosen sample value. */
function fakeAudio(sample: number, opts: { throws?: boolean } = {}) {
    const close = vi.fn(async () => undefined);
    class Ctx {
        constructor() {
            if (opts.throws) throw new Error('no audio');
        }
        createAnalyser() {
            return {
                fftSize: 0,
                getFloatTimeDomainData: (buf: Float32Array) => buf.fill(sample),
            };
        }
        createMediaStreamSource() {
            return { connect: () => undefined };
        }
        close = close;
    }
    (globalThis as { AudioContext?: unknown }).AudioContext = Ctx;
    return { close };
}

async function mount(props: Partial<AimDeviceTest>): Promise<AimDeviceTest> {
    const el = document.createElement('aim-device-test') as AimDeviceTest;
    Object.assign(el, props);
    document.body.replaceChildren(el);
    await el.updateComplete;
    return el;
}

const sub = (el: AimDeviceTest) => el.shadowRoot!.querySelector('.sub')!;
const btn = (el: AimDeviceTest) => el.shadowRoot!.querySelector<HTMLButtonElement>('.btn')!;

const realAudio = (globalThis as { AudioContext?: unknown }).AudioContext;

beforeEach(() => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
});

afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as { AudioContext?: unknown }).AudioContext = realAudio;
    document.body.replaceChildren();
});

describe('the device checks on the Calls page', () => {
    it('lets the microphone go as the phone locks', async () => {
        const stream = fakeStream();
        mediaDevices(async () => stream);
        fakeAudio(0.1);
        const el = await mount({ kind: 'microphone' });
        await el.start();
        phoneLocked();
        expect(stream.tracks[0]!.stop).toHaveBeenCalledTimes(1);
        await el.updateComplete;
        expect(btn(el).textContent!.trim()).toBe('Start');
    });

    it('says the browser offers no devices when it has no getUserMedia', async () => {
        mediaDevices(undefined);
        const el = await mount({ kind: 'microphone' });
        btn(el).click();
        await vi.waitFor(() => expect(sub(el).textContent).toContain('this browser offers no camera or microphone here'), WAIT);
        expect(sub(el).classList.contains('error')).toBe(true);
        expect(sub(el).getAttribute('role')).toBe('alert');
    });

    it('opens the microphone on Start, draws the level bar, and closes it all on Stop', async () => {
        const stream = fakeStream();
        const md = mediaDevices(async () => stream);
        const { close } = fakeAudio(0.5);
        const el = await mount({ kind: 'microphone' });
        expect(sub(el).textContent).toContain('Speak: the bar moves with your voice');
        btn(el).click();
        await vi.waitFor(() => expect(el.shadowRoot!.querySelector('.meter')).toBeTruthy(), WAIT);
        expect(md.getUserMedia).toHaveBeenCalledWith({ audio: true });
        const meter = el.shadowRoot!.querySelector('.meter')!;
        // 0.5 RMS on the log scale: 1 + log10(0.5001)/2.5 ≈ 0.88.
        expect(meter.getAttribute('aria-valuenow')).toBe('88');
        expect(btn(el).textContent!.trim()).toBe('Stop');
        btn(el).click();
        await el.updateComplete;
        expect(stream.tracks[0]!.stop).toHaveBeenCalled();
        expect(close).toHaveBeenCalled();
        expect(el.shadowRoot!.querySelector('.meter')).toBeNull();
        expect(btn(el).textContent!.trim()).toBe('Start');
    });

    it('has the microphone open but no bar without WebAudio, or when the analyser fails', async () => {
        mediaDevices(async () => fakeStream());
        (globalThis as { AudioContext?: unknown }).AudioContext = undefined;
        const el = await mount({ kind: 'microphone' });
        await el.start();
        await el.updateComplete;
        expect(btn(el).textContent!.trim()).toBe('Stop');
        expect(el.shadowRoot!.querySelector('.meter')).toBeNull();
        el.stop();

        fakeAudio(0, { throws: true });
        await el.start();
        await el.updateComplete;
        expect(btn(el).textContent!.trim()).toBe('Stop');
        expect(el.shadowRoot!.querySelector('.meter')).toBeNull();
    });

    it('shows the camera picture, the remote engine opening the picked id itself', async () => {
        const md = mediaDevices(async () => fakeStream());
        const el = await mount({ kind: 'camera', engine: 'remote', deviceId: 'cam-1' });
        expect(sub(el).textContent).toContain('Shows what the camera sees');
        await el.start();
        await el.updateComplete;
        expect(md.getUserMedia).toHaveBeenCalledWith({ video: { deviceId: { exact: 'cam-1' } } });
        expect(md.enumerateDevices).not.toHaveBeenCalled();
        expect(el.shadowRoot!.querySelector('video')).toBeTruthy();
    });

    it('finds the native pick by name among the browser devices, else tests the system default and says so', async () => {
        const devs = [
            { kind: 'audioinput', label: 'Desk mic', deviceId: 'b-mic' },
            { kind: 'videoinput', label: 'Desk mic', deviceId: 'b-cam' },
        ] as MediaDeviceInfo[];
        const md = mediaDevices(async () => fakeStream(), async () => devs);
        fakeAudio(0);
        const el = await mount({ kind: 'microphone', engine: 'native', deviceId: 'n1', deviceName: 'Desk mic' });
        await el.start();
        await el.updateComplete;
        expect(md.getUserMedia).toHaveBeenLastCalledWith({ audio: { deviceId: { exact: 'b-mic' } } });
        expect(sub(el).textContent).toContain('Speak');
        el.stop();

        el.deviceName = 'Other mic';
        await el.start();
        await el.updateComplete;
        expect(md.getUserMedia).toHaveBeenLastCalledWith({ audio: true });
        expect(sub(el).textContent).toContain('Tested with the system default');
        el.stop();

        // A browser that cannot list its devices: the default again.
        md.enumerateDevices.mockRejectedValueOnce(new Error('no list'));
        el.deviceName = 'Desk mic';
        await el.start();
        expect(md.getUserMedia).toHaveBeenLastCalledWith({ audio: true });
    });

    it('reopens with another device picked while running', async () => {
        const first = fakeStream();
        const md = mediaDevices(async () => first);
        const el = await mount({ kind: 'camera', engine: 'remote', deviceId: 'cam-1' });
        await el.start();
        await el.updateComplete;
        el.deviceId = 'cam-2';
        await el.updateComplete;
        await vi.waitFor(() => expect(md.getUserMedia).toHaveBeenLastCalledWith({ video: { deviceId: { exact: 'cam-2' } } }), WAIT);
        expect(first.tracks[0]!.stop).toHaveBeenCalled();
        // Left: the device closes.
        el.remove();
        expect(first.tracks[0]!.stop).toHaveBeenCalledTimes(2);
    });

    it('closes a device that opened only after the page was left, or after a second press on Start', async () => {
        const opened: Array<ReturnType<typeof fakeStream>> = [];
        const answers: Array<() => void> = [];
        mediaDevices(() => new Promise((r) => answers.push(() => (opened.push(fakeStream()), r(opened.at(-1)!)))));
        const el = await mount({ kind: 'camera' });
        void el.start();
        await vi.waitFor(() => expect(answers).toHaveLength(1), WAIT);
        void el.start();
        await vi.waitFor(() => expect(answers).toHaveLength(2), WAIT);
        el.remove();
        for (const a of answers) a();
        await vi.waitFor(() => expect(opened).toHaveLength(2), WAIT);
        await new Promise((r) => setTimeout(r, 0));
        for (const s of opened) expect(s.tracks[0]!.stop).toHaveBeenCalled();
    });

    it('names why the device would not open', async () => {
        const cases: Array<[unknown, string]> = [
            [Object.assign(new Error('x'), { name: 'NotFoundError' }), 'no such device was found'],
            [{ name: 'OverconstrainedError' }, 'no such device was found'],
            [Object.assign(new Error('x'), { name: 'NotAllowedError' }), 'access to it was refused'],
            [{ name: 'SecurityError' }, 'access to it was refused'],
            [new Error('the device is busy'), 'the device is busy'],
            [Object.assign(new Error(''), { name: 'AbortError' }), 'AbortError'],
            ['plain words', 'plain words'],
        ];
        for (const [err, words] of cases) {
            mediaDevices(async () => {
                throw err;
            });
            const el = await mount({ kind: 'camera' });
            await el.start();
            await el.updateComplete;
            expect(sub(el).textContent).toContain(`Could not open it: ${words}`);
            expect(btn(el).textContent!.trim()).toBe('Start');
        }
    });
});
