// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import { Calls } from '../src/state/calls.js';
import { callSinks, sinkSids } from '../src/views/call-media.js';

/*
 * The default leg sink (B2 item 8): a group call's leg has no card, so the
 * dock never makes it an `<audio>`; the engine makes one in call-media.ts,
 * at the speaker's volume, and drops it when the leg's pc closes.
 */

class FakeTrack {
    readonly kind = 'audio';
    stop() {}
}

// A happy-dom MediaStream underneath, so the sink takes it as its srcObject.
const Base = MediaStream as unknown as new () => object;
class FakeStream extends Base {
    tracks: FakeTrack[] = [];
    addTrack = (t: FakeTrack) => void this.tracks.push(t);
    getTracks = () => this.tracks;
}

afterEach(() => vi.unstubAllGlobals());

class FakePc {
    static last: FakePc | null = null;
    ontrack: ((e: { track: FakeTrack }) => void) | null = null;
    onicecandidate: unknown = null;
    onconnectionstatechange: unknown = null;
    ondatachannel: unknown = null;
    closed = false;
    constructor() {
        FakePc.last = this;
    }
    addTrack() {}
    async createOffer() {
        return { type: 'offer', sdp: '' };
    }
    async setLocalDescription() {}
    close() {
        this.closed = true;
    }
}

describe('a group call leg in the browser', () => {
    it('gets an <audio> sink fed with the remote stream at the speaker volume, released on MediaClose', async () => {
        vi.stubGlobal('MediaStream', FakeStream);
        const api = new Proxy({}, { get: () => () => Promise.resolve(null) }) as unknown as TackyApi;
        const eng = new Calls(api, () => undefined, {
            peerConnection: () => new FakePc() as unknown as RTCPeerConnection,
            userMedia: () => Promise.resolve(new FakeStream() as unknown as MediaStream),
        });
        eng.usePlayback(() => ({ volume: 0.25, sinkId: '' }));
        eng.handle('MediaOpen', { acc: 'a@x', sid: 'leg-9', role: 'answer', video: false, ice_servers: [] });
        await new Promise((r) => setTimeout(r, 0));
        FakePc.last!.ontrack?.({ track: new FakeTrack() });
        expect(sinkSids()).toContain('leg-9');
        const audio = callSinks('leg-9').audio;
        expect(audio.autoplay).toBe(true);
        expect((audio.srcObject as unknown as FakeStream).tracks).toHaveLength(1);
        expect(audio.volume).toBe(0.25);
        eng.handle('MediaClose', { acc: 'a@x', sid: 'leg-9' });
        expect(FakePc.last!.closed).toBe(true);
        expect(sinkSids()).not.toContain('leg-9');
    });
});
