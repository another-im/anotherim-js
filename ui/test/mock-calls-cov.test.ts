import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { frameSource } from '../src/protocol/video-frames.js';
import { mockFrames } from '../src/protocol/mock/video-frames.js';

/*
 * The audio and video prefs and the console's call helpers on the mock
 * (protocol/mock/calls.ts), and the frame streams it serves for the native
 * engine's video (protocol/mock/video-frames.ts).
 */

const acc = ACCOUNT;

let rig: MockRig;
afterEach(async () => {
    await rig?.stop();
    vi.useRealTimers();
});

describe('the audio and video prefs', () => {
    it('keeps each kind\'s device and volume under tacky\'s keys, echoing every write', async () => {
        rig = await mockRig();
        await expect(rig.call('audio', 'get_preferred_device', { kind: 'capture' })).resolves.toBe('');
        await expect(rig.call('audio', 'get_volume', { kind: 'playback' })).resolves.toBe(1);
        await rig.tell('audio', 'set_preferred_device', { kind: 'capture', id: 'usb-mic' });
        await rig.tell('audio', 'set_volume', { kind: 'playback', volume: 0.5 });
        await rig.tell('audio', 'set_volume', { kind: 'capture' });
        expect(rig.seen('audio', 'PreferredDevice')).toEqual([{ kind: 'capture', id: 'usb-mic' }]);
        expect(rig.seen('audio', 'Volume')).toEqual([
            { kind: 'playback', volume: 0.5 },
            { kind: 'capture', volume: 1 },
        ]);
        await expect(rig.call('audio', 'get_preferred_device', { kind: 'capture' })).resolves.toBe('usb-mic');
        await expect(rig.call('audio', 'get_preferred_device', { kind: 'playback' })).resolves.toBe('');
        await expect(rig.call('audio', 'get_volume', { kind: 'playback' })).resolves.toBe('0.5');
        await expect(rig.call('setting', 'get', { key: 'audio_input_device' })).resolves.toBe('usb-mic');
    });

    it('refuses a kind that is neither capture nor playback', async () => {
        rig = await mockRig();
        await expect(rig.refused('audio', 'get_volume', { kind: 'speaker' })).resolves.toBe('bad kind "speaker"');
        await expect(rig.refused('audio', 'set_preferred_device', {})).resolves.toBe('bad kind "undefined"');
    });

    it('lists two cameras and keeps the chosen one, echoed bracketed', async () => {
        rig = await mockRig();
        await expect(rig.call('video', 'enumerate_cameras')).resolves.toEqual([
            { id: '/dev/video0', name: 'Integrated Camera', facing: 0 },
            { id: 'test', name: 'Test pattern', facing: 0 },
        ]);
        await expect(rig.call('video', 'get_preferred_camera')).resolves.toBe('');
        await rig.tell('video', 'set_preferred_camera', { id: 'test' });
        await rig.tell('video', 'set_preferred_camera', {});
        expect(rig.seen('video', '<PreferredCamera>')).toEqual([{ id: 'test' }, { id: '' }]);
        await expect(rig.call('video', 'get_preferred_camera')).resolves.toBe('');
    });
});

describe('the console\'s call helpers', () => {
    it('rings us on demand, each ring a sid of its own', async () => {
        rig = await mockRig();
        await expect(rig.call('mock', 'incomingCall', {})).resolves.toBe('tk-mock-rung-1');
        await expect(rig.call('mock', 'incomingCall', { acc: 'bob@another.im', from: 'mira@example.org', video: '1' })).resolves.toBe('tk-mock-rung-2');
        expect(rig.seen('calls', 'Incoming')).toEqual([
            { acc, sid: 'tk-mock-rung-1', from: 'pavel@another.im', video: false },
            { acc: 'bob@another.im', sid: 'tk-mock-rung-2', from: 'mira@example.org', video: true },
        ]);
    });

    it('puts a call through to active with the verdict, and wants a sid', async () => {
        rig = await mockRig();
        await expect(rig.call('mock', 'callActive', { sid: 's1' })).resolves.toBe('s1');
        expect(rig.events.filter((e) => e.module === 'calls').map((e) => e.name)).toEqual(['Encryption', 'Security', 'Active']);
        expect(rig.seen('calls', 'Encryption')[0]).toMatchObject({ acc, sid: 's1', encryption: 'omemo', device: 4242, trust: 'undecided' });
        expect(rig.seen('calls', 'Security')[0]).toMatchObject({ acc, sid: 's1', sas_emoji: ['🐓', '🌽', '🦁', '🚀', '🎁', '🤖', '🐢', '🐧'], sas_committed: true });
        await expect(rig.refused('mock', 'callActive', {})).resolves.toBe('mock.callActive: sid missing');
    });

    it('names the native video streams of a call, ours and the peer\'s, and wants a sid', async () => {
        rig = await mockRig();
        await expect(rig.call('mock', 'nativeVideo', { sid: 's2', acc: 'bob@another.im' })).resolves.toBe('s2');
        expect(rig.seen('calls', 'VideoPreview')).toEqual([{ acc: 'bob@another.im', sid: 's2', direction: 'preview', name: 'mock-self-s2' }]);
        expect(rig.seen('calls', 'VideoTrack')).toEqual([{ acc: 'bob@another.im', sid: 's2', mid: 'video', direction: 'incoming', name: 'mock-remote-s2' }]);
        await expect(rig.refused('mock', 'nativeVideo', {})).resolves.toBe('mock.nativeVideo: sid missing');
    });
});

describe('the mock\'s frame streams', () => {
    it('is the source every player fetches from once the mock is loaded', () => {
        expect(frameSource()).toBe(mockFrames);
    });

    it('serves the first frame at once and the next a frame-time later, numbered on', async () => {
        vi.useFakeTimers();
        const first = mockFrames('mock-remote-s1', 0);
        await vi.advanceTimersByTimeAsync(0);
        const f = await first;
        expect(f).toMatchObject({ seq: 1, width: 320, height: 240 });
        let next: unknown = null;
        void mockFrames('mock-remote-s1', 1).then((x) => (next = x));
        await vi.advanceTimersByTimeAsync(65);
        expect(next).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        expect(next).toMatchObject({ seq: 2 });
    });

    it('draws a face on the peer\'s window and on our darker room, in I420', async () => {
        vi.useFakeTimers();
        const get = async (name: string) => {
            const p = mockFrames(name, 0);
            await vi.advanceTimersByTimeAsync(0);
            const f = await p;
            if (!f || f === 'gone') throw new Error('no frame');
            return f;
        };
        const peer = await get('mock-remote-x');
        const self = await get('mock-self-x');
        for (const f of [peer, self]) {
            expect(f.y).toHaveLength(320 * 240);
            expect(f.u).toHaveLength(160 * 120);
            expect(f.v).toHaveLength(160 * 120);
        }
        const luma = (f: typeof peer, x: number, y: number) => f.y[y * 320 + x]!;
        // The background: a bright window behind the peer, a dim room behind us.
        expect(luma(peer, 5, 5)).toBeGreaterThan(200);
        expect(luma(self, 5, 5)).toBeLessThan(80);
        // The same face in both, its hair above it, the shirts unlike.
        expect(luma(peer, 160, 112)).toBe(luma(self, 160, 112));
        expect(luma(peer, 160, 48)).toBe(luma(self, 160, 48));
        expect(luma(peer, 160, 48)).toBeLessThan(luma(peer, 160, 112));
        expect(luma(peer, 160, 230)).not.toBe(luma(self, 160, 230));
    });

    it('says any other stream is gone, and gives up on an aborted wait', async () => {
        await expect(mockFrames('camera-1', 0)).resolves.toBe('gone');
        vi.useFakeTimers();
        const ctl = new AbortController();
        const p = mockFrames('mock-remote-x', 3, ctl.signal);
        ctl.abort();
        const out = p.catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(66);
        expect(await out).toMatchObject({ name: 'AbortError' });
    });
});

describe('the call history', () => {
    it('lists the logged calls newest first, each with its chat, a page at a time', async () => {
        rig = await mockRig();
        const all = await rig.call<Array<{ timestamp: number; chat_jid: string; content: { type: string } }>>('calls', 'history', { acc });
        expect(all.length).toBeGreaterThan(0);
        expect(all.every((m) => m.content.type === 'call' && m.chat_jid)).toBe(true);
        const ts = all.map((m) => m.timestamp);
        expect([...ts].sort((a, b) => b - a)).toEqual(ts);
        await expect(rig.call('calls', 'history', { acc, limit: 1 })).resolves.toHaveLength(1);
        await expect(rig.call('calls', 'history', { acc, before: ts.at(-1) })).resolves.toEqual([]);
    });
});
