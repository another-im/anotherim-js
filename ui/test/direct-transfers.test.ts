// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import type { Attachment, Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import { HISTORY, attachment, nowUs } from '../src/protocol/mock/fixtures.js';
import { Calls } from '../src/state/calls.js';
import { DirectTransfers, transferFileOf, transferOf } from '../src/state/direct-transfers.js';
import { Attachments } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import { ChatHistory } from '../src/state/history.js';
import { fromBase64, toBase64 } from '../src/protocol/bytes.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * The page's side of a direct file transfer (JINGLE-FT.md): the data
 * channel the backend drives through `calls <Media*>`, the rows' cards from
 * `file <Update>`, the `p2p:` files read back through `file read`, the
 * setting, and the send that hands the bytes to the backend first.
 */

const ACC = 'ann@example.test';

// -- a fake peer connection with a data channel ------------------------------

class FakeChannel {
    readyState: RTCDataChannelState = 'connecting';
    binaryType = 'blob';
    bufferedAmountLowThreshold = 0;
    /** What the browser would report; a test raises it to stand for a full buffer. */
    bufferedAmount = 0;
    sent: Uint8Array[] = [];
    closed = false;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onbufferedamountlow: (() => void) | null = null;
    constructor(
        readonly label: string,
        readonly init: RTCDataChannelInit | undefined,
    ) {}
    send(data: Uint8Array) {
        if (this.readyState !== 'open') throw new Error('not open');
        this.sent.push(data);
    }
    close() {
        this.closed = true;
        this.readyState = 'closed';
        this.onclose?.();
    }
    open() {
        this.readyState = 'open';
        this.onopen?.();
    }
}

class FakePc {
    static made: FakePc[] = [];
    log: string[] = [];
    channels: FakeChannel[] = [];
    localDescription: RTCSessionDescriptionInit | null = null;
    connectionState: RTCPeerConnectionState = 'new';
    onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string | null } | null }) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    ontrack: unknown = null;
    ondatachannel: ((e: { channel: FakeChannel }) => void) | null = null;
    closed = false;
    constructor(readonly config: RTCConfiguration) {
        FakePc.made.push(this);
    }
    createDataChannel(label: string, init?: RTCDataChannelInit) {
        this.log.push('createDataChannel');
        const ch = new FakeChannel(label, init);
        this.channels.push(ch);
        return ch;
    }
    addTrack() {
        this.log.push('addTrack');
    }
    async createOffer() {
        this.log.push('createOffer');
        return { type: 'offer' as const, sdp: 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n' };
    }
    async createAnswer() {
        this.log.push('createAnswer');
        return { type: 'answer' as const, sdp: 'v=0\r\no=answer\r\n' };
    }
    async setLocalDescription(d: RTCSessionDescriptionInit) {
        this.log.push(`setLocalDescription:${d.type}`);
        this.localDescription = d;
    }
    async setRemoteDescription(d: RTCSessionDescriptionInit) {
        this.log.push(`setRemoteDescription:${d.type}`);
    }
    async addIceCandidate() {
        this.log.push('addIceCandidate');
    }
    close() {
        this.closed = true;
    }
}

/** Records every frame; answers the few requests the engine makes. */
class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;
    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }
    async stop() {
        this.#onFrame = null;
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const token = frame[3];
        if (token !== undefined) queueMicrotask(() => this.#onFrame?.(['result', token, null]));
    }
    emit(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
    notifies(module: string, method: string): Array<Record<string, unknown>> {
        return this.sent
            .filter((f) => f[0] === module && f[1] === method && f[3] === undefined)
            .map((f) => f[2] as Record<string, unknown>);
    }
}

async function engine() {
    const transport = new StubTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    await backend.start();
    const api = new TackyApi(backend);
    let calls = {};
    const eng = new Calls(api, (c) => (calls = c), {
        peerConnection: (cfg) => new FakePc(cfg) as unknown as RTCPeerConnection,
        userMedia: () => Promise.reject(new Error('no media on a data pc')),
    });
    backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
    return { transport, eng, calls: () => calls };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
    FakePc.made = [];
});

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('the data channel on the page (JINGLE-FT.md §2.3)', () => {
    it('as the offerer: makes the channel before the offer, and reports open, low and the bytes', async () => {
        const { transport, calls } = await engine();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'ft1', role: 'offer', data: 1, ice_servers: [] });
        await settle();
        const pc = FakePc.made[0]!;
        expect(pc.log).toEqual(['createDataChannel', 'createOffer', 'setLocalDescription:offer']);
        const ch = pc.channels[0]!;
        expect(ch.label).toBe('file');
        expect(ch.init?.protocol).toBe('xmpp-jingle');
        expect(ch.binaryType).toBe('arraybuffer');
        expect(ch.bufferedAmountLowThreshold).toBe(65536);
        // No media, no card: a file is not a call.
        expect(calls()).toEqual({});
        expect(transport.notifies('calls', 'local_description')).toEqual([
            { acc: ACC, sid: 'ft1', sdp: expect.stringContaining('webrtc-datachannel'), type: 'offer' },
        ]);

        ch.open();
        expect(transport.notifies('calls', 'data_state')).toEqual([{ acc: ACC, sid: 'ft1', state: 'open' }]);
        // Once right after open, so a waiting sender is released.
        expect(transport.notifies('calls', 'data_low')).toEqual([{ acc: ACC, sid: 'ft1' }]);

        const chunk = new Uint8Array([1, 2, 3, 250]);
        transport.emit('calls', 'MediaData', { acc: ACC, sid: 'ft1', b64: toBase64(chunk) });
        expect(ch.sent).toHaveLength(1);
        expect([...ch.sent[0]!]).toEqual([1, 2, 3, 250]);

        // The chunk drained at once (a fast channel): the page reports low
        // itself, once, after the send -- the browser's event alone would
        // never fire again, and the backend would wait for its window.
        await settle();
        expect(transport.notifies('calls', 'data_low')).toHaveLength(2);
        ch.onbufferedamountlow?.();
        expect(transport.notifies('calls', 'data_low')).toHaveLength(3);

        ch.onmessage?.({ data: new Uint8Array([9, 8, 7]).buffer });
        const got = transport.notifies('calls', 'data_message');
        expect(got).toHaveLength(1);
        expect([...fromBase64(String(got[0]!.b64))]).toEqual([9, 8, 7]);

        transport.emit('calls', 'MediaDataClose', { acc: ACC, sid: 'ft1' });
        expect(ch.closed).toBe(true);
        expect(transport.notifies('calls', 'data_state').at(-1)).toEqual({ acc: ACC, sid: 'ft1', state: 'closed' });

        transport.emit('calls', 'MediaClose', { acc: ACC, sid: 'ft1' });
        expect(pc.closed).toBe(true);
        // Nothing after the close reaches the backend.
        ch.onmessage?.({ data: new ArrayBuffer(2) });
        expect(transport.notifies('calls', 'data_message')).toHaveLength(1);
    });

    it('reports low once per burst of sends, and not while the buffer is full', async () => {
        const { transport } = await engine();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'ft4', role: 'offer', data: 1, ice_servers: [] });
        await settle();
        const ch = FakePc.made[0]!.channels[0]!;
        ch.open();
        const lows = () => transport.notifies('calls', 'data_low').length;
        expect(lows()).toBe(1);
        // A window of sixteen chunks that drain at once: one report.
        for (let i = 0; i < 16; i++) transport.emit('calls', 'MediaData', { acc: ACC, sid: 'ft4', b64: toBase64(new Uint8Array(3)) });
        expect(lows()).toBe(1);
        await settle();
        expect(lows()).toBe(2);
        // A buffer that filled: nothing from the page; the browser's own
        // event says when it drains.
        ch.bufferedAmount = 200_000;
        transport.emit('calls', 'MediaData', { acc: ACC, sid: 'ft4', b64: toBase64(new Uint8Array(3)) });
        await settle();
        expect(lows()).toBe(2);
        ch.bufferedAmount = 0;
        ch.onbufferedamountlow?.();
        expect(lows()).toBe(3);
        // A close between the send and the microtask: no report for a dead channel.
        transport.emit('calls', 'MediaData', { acc: ACC, sid: 'ft4', b64: toBase64(new Uint8Array(3)) });
        transport.emit('calls', 'MediaClose', { acc: ACC, sid: 'ft4' });
        await settle();
        expect(lows()).toBe(3);
    });

    it('as the answerer: takes the channel the offer brings and answers the offer', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { transport } = await engine();
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'ft2', role: 'answer', data: 1, ice_servers: [] });
        await settle();
        const pc = FakePc.made[0]!;
        expect(pc.log).toEqual([]);
        expect(pc.channels).toHaveLength(0);
        transport.emit('calls', 'MediaRemote', { acc: ACC, sid: 'ft2', type: 'offer', sdp: 'v=0\r\n' });
        await settle();
        expect(pc.log).toEqual(['setRemoteDescription:offer', 'createAnswer', 'setLocalDescription:answer']);
        expect(transport.notifies('calls', 'local_description').at(-1)?.type).toBe('answer');

        const theirs = new FakeChannel('whatever-they-called-it', undefined);
        pc.ondatachannel?.({ channel: theirs });
        theirs.open();
        expect(transport.notifies('calls', 'data_state')).toEqual([{ acc: ACC, sid: 'ft2', state: 'open' }]);
        theirs.onmessage?.({ data: new Uint8Array([4, 2]).buffer });
        expect(transport.notifies('calls', 'data_message')).toHaveLength(1);
        // A chunk before the channel is open is not sent, and not an exception.
        const late = new FakeChannel('x', undefined);
        pc.ondatachannel?.({ channel: late });
        transport.emit('calls', 'MediaData', { acc: ACC, sid: 'ft2', b64: toBase64(new Uint8Array([1])) });
        expect(late.sent).toHaveLength(0);
    });

    it('tells the backend when no peer connection can be made', async () => {
        const transport = new StubTransport();
        const backend = new Backend(transport, { timeoutMs: 1000 });
        await backend.start();
        const eng = new Calls(new TackyApi(backend), () => undefined, {
            peerConnection: () => {
                throw new Error('WebRTC is off');
            },
            userMedia: () => Promise.reject(new Error('none')),
        });
        backend.on('calls', null, (args, _m, name) => eng.handle(name, args));
        transport.emit('calls', 'MediaOpen', { acc: ACC, sid: 'ft3', role: 'offer', data: 1, ice_servers: [] });
        await settle();
        expect(transport.notifies('calls', 'media_failed')).toEqual([
            { acc: ACC, sid: 'ft3', reason: expect.stringContaining('WebRTC is off') },
        ]);
        expect(FakePc.made).toHaveLength(0);
    });
});

describe('DirectTransfers: what `file <Update>` becomes', () => {
    it("an album's transfer is the file going up, also with the same file in it twice", () => {
        const at = (state: string, url: string, files: Array<{ path: string; url: string }>) =>
            transferFileOf({ direction: 'upload', state, url, localpath: '/o/a.jpg' } as never, files);
        const [one, two, up] = [{ path: '/o/a.jpg', url: '' }, { path: '/o/a.jpg', url: '' }, 'https://x/1'];
        expect(at('active', '', [one, two])).toBe(0);
        expect(at('done', up, [one, two])).toBe(0);
        expect(at('done', up, [{ ...one, url: up }, two])).toBe(0);
        // The first is up: its twin is the one moving, or failing, now.
        expect(at('active', '', [{ ...one, url: up }, two])).toBe(1);
        expect(at('failed', '', [{ ...one, url: up }, two])).toBe(1);
    });

    it("an album's cross stops it between two files too, the one done and the next not begun", async () => {
        const { backend, transport } = await fakeBackend();
        const d = new DirectTransfers(new TackyApi(backend), () => {});
        d.handle({ acc: ACC, id: 78, direction: 'upload', state: 'done', loaded: 5, total: 5, url: 'https://x/1', transport: 'http', message: 0 });
        d.cancel('@78');
        await flush();
        expect(transport.calls('file', 'cancel')).toEqual([[{ acc: ACC, id: 78 }, undefined]]);
        // A direct transfer that is done has nothing to stop.
        d.handle({ acc: ACC, id: 79, direction: 'upload', state: 'done', loaded: 5, total: 5, url: 'p2p:1', transport: 'p2p', message: 79 });
        d.cancel('@79');
        await flush();
        expect(transport.calls('file', 'cancel')).toHaveLength(1);
        await backend.stop();
    });

    it('keeps a transfer per row, and accept/decline/cancel go back as notifies', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        let seen = {};
        const d = new DirectTransfers(api, (t) => (seen = t));
        d.handle({ acc: ACC, id: 77, direction: 'download', state: 'offered', loaded: 0, total: 5000, transport: 'p2p', peer: 'pavel@example.test/phone', url: '', error: '' });
        expect(d.get('@77')).toMatchObject({ state: 'offered', total: 5000, transport: 'p2p', peer: 'pavel@example.test/phone' });
        expect(Object.keys(seen)).toEqual(['@77']);
        // An HTTP download of the file module (no transport, no timestamp) is not ours.
        d.handle({ acc: ACC, id: 3, direction: 'download', state: 'active', loaded: 1, total: 2 });
        expect(d.get('@3')).toBeUndefined();
        // The row's timestamp names it when the id is the module's own counter.
        d.handle({ acc: ACC, id: 9, message: 78, direction: 'download', state: 'active', loaded: 10, total: 20, transport: 'ibb' });
        expect(d.get('@78')).toMatchObject({ id: 9, message: '@78', transport: 'ibb', loaded: 10 });
        // libtacky 1.2 names the row by its id as well: kept under it, and
        // later updates of the same transfer that carry no id stay there.
        d.handle({ acc: ACC, id: 10, message: 79, message_id: 'r79', direction: 'download', state: 'offered', total: 7, transport: 'p2p' });
        d.handle({ acc: ACC, id: 10, message: 79, direction: 'download', state: 'active', loaded: 3, total: 7, transport: 'p2p' });
        expect(d.get('r79')).toMatchObject({ id: 10, message: 'r79', state: 'active', loaded: 3 });
        expect(d.get('@79')).toBeUndefined();
        // A row finds its transfer by its id, else by its stamp.
        expect(transferOf(d.transfers, { id: 'r79', timestamp: 79 })?.id).toBe(10);
        expect(transferOf(d.transfers, { id: 'x78', timestamp: 78 })?.id).toBe(9);
        expect(transferOf(d.transfers, { id: 'x80', timestamp: 80 })).toBeUndefined();

        d.accept('@77');
        expect(transport.calls('file', 'accept')).toEqual([[{ acc: ACC, id: 77 }, undefined]]);
        // The row's key in, the module's id out.
        d.cancel('@78');
        expect(transport.calls('file', 'cancel')).toEqual([[{ acc: ACC, id: 9 }, undefined]]);
        d.handle({ acc: ACC, id: 12, message: 82, direction: 'download', state: 'offered', total: 9, transport: 'p2p' });
        d.decline('@82');
        expect(transport.calls('file', 'decline')).toEqual([[{ acc: ACC, id: 12 }, undefined]]);
        expect(d.get('@82')?.state).toBe('idle');
        // A second press does nothing: neither is offered any more.
        d.accept('@77');
        d.accept('@82');
        expect(transport.calls('file', 'accept')).toHaveLength(1);
        d.handle({ acc: ACC, id: 77, direction: 'download', state: 'done', loaded: 5000, total: 5000, transport: 'p2p', url: 'p2p:abc/pic.png' });
        expect(d.get('@77')).toMatchObject({ state: 'done', url: 'p2p:abc/pic.png', peer: 'pavel@example.test/phone' });
        d.clear();
        expect(seen).toEqual({});
    });

    it('shows an accepted offer in progress at once, and reads the offered updates that follow as progress', async () => {
        // libtacky 1.2.13 leaves an accepted transfer offered until it is
        // done, so the row kept Accept and Decline and showed no progress
        // while the file came (reported by tlasol).
        const { transport, backend } = await fakeBackend();
        const d = new DirectTransfers(new TackyApi(backend), () => {});
        d.handle({ acc: ACC, id: 21, message: 90, direction: 'download', state: 'offered', total: 8000, transport: 'p2p', peer: 'pavel@example.test/phone' });
        d.accept('@90');
        expect(transport.calls('file', 'accept')).toEqual([[{ acc: ACC, id: 21 }, undefined]]);
        expect(d.get('@90')).toMatchObject({ state: 'active', loaded: 0, total: 8000 });
        d.handle({ acc: ACC, id: 21, message: 90, direction: 'download', state: 'offered', loaded: 4000, total: 8000, transport: 'p2p' });
        expect(d.get('@90')).toMatchObject({ state: 'active', loaded: 4000 });
        d.handle({ acc: ACC, id: 21, message: 90, direction: 'download', state: 'done', loaded: 8000, total: 8000, transport: 'p2p', url: 'p2p:abc/f.bin' });
        expect(d.get('@90')?.state).toBe('done');
        // An offer not accepted here stays offered.
        d.handle({ acc: ACC, id: 22, message: 91, direction: 'download', state: 'offered', total: 5, transport: 'p2p' });
        expect(d.get('@91')?.state).toBe('offered');
    });
});

describe('a `p2p:` attachment is read from the backend, not fetched', () => {
    it('want() reads it under no policy, and bytes() hands the same bytes to a reader', async () => {
        const reads: string[] = [];
        const api = {
            fileRead: async (acc: string, url: string) => {
                reads.push(`${acc} ${url}`);
                return new Uint8Array([104, 105]);
            },
            settingGet: async () => '',
        } as unknown as TackyApi;
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:direct', revokeObjectURL: () => undefined }));
        const changes: string[] = [];
        const att = new Attachments(api, (url, t) => changes.push(`${url}:${t.state}`));
        att.useAccount(() => ACC);
        att.useContactTest(() => false);
        // A stranger's automatic fetch would be refused for a URL; this file
        // is already on the device, so nothing is asked of anyone.
        att.want('p2p:0abc/hi.txt', { auto: true, from: 'stranger@x', mime: 'text/plain' });
        await flush();
        await flush();
        expect(reads).toEqual([`${ACC} p2p:0abc/hi.txt`]);
        expect(att.get('p2p:0abc/hi.txt')).toMatchObject({ state: 'done', loaded: 2, total: 2, src: 'blob:direct' });
        expect(changes).toEqual(['p2p:0abc/hi.txt:active', 'p2p:0abc/hi.txt:done']);
        expect([...(await att.bytes('p2p:0abc/hi.txt'))]).toEqual([104, 105]);
        // Still nothing fetchable about a scheme nobody serves.
        att.want('p3p://nope');
        expect(att.get('p3p://nope')).toBeUndefined();
    });

    it('a read the backend refuses ends failed, with its words', async () => {
        const api = {
            fileRead: async () => {
                throw new Error('file.read: no such file');
            },
        } as unknown as TackyApi;
        const att = new Attachments(api, () => undefined);
        att.want('p2p:dead/x.bin');
        await flush();
        await flush();
        expect(att.get('p2p:dead/x.bin')).toMatchObject({ state: 'failed', error: expect.stringContaining('no such file') });
    });
});

describe('our own direct file, its url now `p2p:` (#47)', () => {
    /*
     * bmt: "after sending a picture/video to a contact, the sender can't
     * open it ... the viewer shows \"couldn't fetch it\"". The backend
     * rewrites the sender's url to `p2p:` once the contact's device has the
     * file, and the sender's store need not hold it under that url: it is
     * read from the path it was sent from, as an uploaded one is.
     */
    function reader(there: () => boolean) {
        const reads: Array<[string, string]> = [];
        const api = {
            fileRead: async (_acc: string, url: string, path = '') => {
                reads.push([url, path]);
                if (!path) throw new Error('file is not on disk');
                if (!there()) throw new Error('file is not on disk');
                return new Uint8Array([7, 8, 9]);
            },
            settingGet: async () => '',
        } as unknown as TackyApi;
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:own', revokeObjectURL: () => undefined }));
        const att = new Attachments(api, () => undefined);
        att.useAccount(() => ACC);
        return { att, reads };
    }

    it('a picture is read from its path, and so is the viewer\'s original', async () => {
        const { att, reads } = reader(() => true);
        att.want('p2p:beef/pic.png', { mime: 'image/png', path: '/outbox/pic.png' });
        await flush();
        await flush();
        await flush();
        expect(att.get('p2p:beef/pic.png')?.state).toBe('done');
        expect([...(await att.bytes('p2p:beef/pic.png'))]).toEqual([7, 8, 9]);
        expect(reads).toEqual([
            ['p2p:beef/pic.png', '/outbox/pic.png'],
            ['p2p:beef/pic.png', '/outbox/pic.png'],
        ]);
    });

    it('a file gone from its path is read by its url, as before', async () => {
        const { att, reads } = reader(() => false);
        att.want('p2p:beef/pic.png', { mime: 'image/png', path: '/outbox/pic.png' });
        await flush();
        await flush();
        await flush();
        expect(reads).toEqual([
            ['p2p:beef/pic.png', '/outbox/pic.png'],
            ['p2p:beef/pic.png', ''],
        ]);
        expect(att.get('p2p:beef/pic.png')?.state).toBe('failed');
    });

    it('a video only noted (never drawn in place) opens from its path', async () => {
        const { att, reads } = reader(() => true);
        att.notePath('p2p:cafe/clip.mp4', '/outbox/clip.mp4');
        expect(att.get('p2p:cafe/clip.mp4')).toBeUndefined();
        expect([...(await att.bytes('p2p:cafe/clip.mp4'))]).toEqual([7, 8, 9]);
        expect(reads).toEqual([['p2p:cafe/clip.mp4', '/outbox/clip.mp4']]);
    });

    it('the picture drawn while it went out settles a `p2p:` row too', async () => {
        const { att, reads } = reader(() => true);
        expect(att.settle('p2p:beef/pic.png', { src: 'blob:shot', width: 4, height: 3 }, { path: '/outbox/pic.png' })).toBe(true);
        expect(att.get('p2p:beef/pic.png')).toMatchObject({ state: 'done', src: 'blob:shot' });
        expect([...(await att.bytes('p2p:beef/pic.png'))]).toEqual([7, 8, 9]);
        expect(reads).toEqual([['p2p:beef/pic.png', '/outbox/pic.png']]);
    });

    describe('the store records the path of every outgoing file', () => {
        const PAVEL = 'pavel@another.im';
        let saved: Message[];
        beforeEach(() => {
            saved = HISTORY[PAVEL]!;
            const own = (ts: number, a: Partial<Attachment> & Pick<Attachment, 'url'>): Message =>
                ({
                    ...saved[0]!,
                    id: `own-${ts}`,
                    timestamp: ts,
                    is_outgoing: true,
                    from_jid: '',
                    content: { type: 'media', caption: '', attachments: [attachment(a)] },
                }) as Message;
            HISTORY[PAVEL] = [
                ...saved,
                own(nowUs() - 2_000_000, { url: 'p2p:cafe/clip.mp4', path: '/outbox/clip.mp4', type: 'video', name: 'clip.mp4', mime: 'video/mp4' }),
                own(nowUs() - 1_000_000, { url: 'p2p:beef/pic.png', path: '/outbox/pic.png', type: 'image', name: 'pic.png', mime: 'image/png' }),
            ];
        });
        afterEach(() => {
            HISTORY[PAVEL] = saved;
            mockHandler('file.read', () => {
                throw new Error('file is not on disk');
            });
        });

        it('a picture and a video sent directly both read with their paths', async () => {
            const reads: Array<{ url: string; path: string }> = [];
            mockHandler('file.read', (args) => {
                reads.push({ url: String(args.url), path: String(args.path ?? '') });
                if (!args.path) throw new Error('file is not on disk');
                return toBase64(new Uint8Array([1, 2]));
            });
            vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:own', revokeObjectURL: () => undefined }));
            const { store } = await opened();
            await store.openChat(PAVEL);
            await vi.waitFor(() => expect(store.state.transfers['p2p:beef/pic.png']?.state).toBe('done'), WAIT);
            await store.openAttachment('p2p:cafe/clip.mp4', 'video/mp4');
            expect(reads).toContainEqual({ url: 'p2p:beef/pic.png', path: '/outbox/pic.png' });
            expect(reads).toContainEqual({ url: 'p2p:cafe/clip.mp4', path: '/outbox/clip.mp4' });
            expect(reads.filter((r) => !r.path)).toEqual([]);
        });

        it('a picture sent directly opens from its path as soon as the backend patches the row with its p2p: url (#47)', async () => {
            const reads: Array<{ url: string; path: string }> = [];
            mockHandler('file.read', (args) => {
                reads.push({ url: String(args.url), path: String(args.path ?? '') });
                if (!args.path) throw new Error('file is not on disk');
                return toBase64(new Uint8Array([1, 2]));
            });
            vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:own', revokeObjectURL: () => undefined }));
            const ts = nowUs() - 500_000;
            HISTORY[PAVEL] = [
                ...saved,
                {
                    ...saved[0]!,
                    id: `own-${ts}`,
                    timestamp: ts,
                    is_outgoing: true,
                    from_jid: '',
                    server_status: 'uploading',
                    content: { type: 'media', caption: '', attachments: [attachment({ url: '', path: '/outbox/sent.png', type: 'image', name: 'sent.png', mime: 'image/png', p2p: true })] },
                } as Message,
            ];
            // libtacky's SendAnnouncement once the peer has the file: the
            // row again, whole, under its p2p: url (<Edited>), then <Status>.
            mockHandler('test.direct_done', (_args, ctx) => {
                const row = ctx.history[PAVEL]!.find((m) => m.timestamp === ts)!;
                row.content!.attachments![0]!.url = 'p2p:f00d/sent.png';
                row.server_status = 'pending';
                ctx.emit('message', 'Edited', { acc: ctx.acc, jid: PAVEL, timestamp: ts, message: row as unknown as JsonValue });
                ctx.emit('message', 'Status', { acc: ctx.acc, jid: PAVEL, timestamp: ts, server_status: 'pending' });
                return null;
            });
            const { backend, store } = await opened();
            await store.openChat(PAVEL);
            await vi.waitFor(() => expect(store.state.messages.some((m) => m.timestamp === ts)).toBe(true), WAIT);
            await backend.request('test', 'direct_done', {});
            await vi.waitFor(() => {
                expect(store.state.messages.find((m) => m.timestamp === ts)?.content?.attachments?.[0]?.url).toBe('p2p:f00d/sent.png');
                expect(store.state.transfers['p2p:f00d/sent.png']?.state).toBe('done');
            }, WAIT);
            expect(reads).toContainEqual({ url: 'p2p:f00d/sent.png', path: '/outbox/sent.png' });
            expect(reads.filter((r) => !r.path)).toEqual([]);
        });
    });
});

// -- the row ----------------------------------------------------------------

async function mount<T extends HTMLElement>(el: T): Promise<T> {
    document.body.appendChild(el);
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el;
}

function text(el: HTMLElement): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

const base: Message = HISTORY['pavel@another.im']![0]!;

function fileRow(over: Partial<Message> = {}): Message {
    return {
        ...base,
        id: 'r4242',
        timestamp: 4242,
        is_outgoing: false,
        content: {
            type: 'media',
            attachments: [{ url: '', path: '', type: 'file', name: 'report.pdf', size: 123456, mime: 'application/pdf', thumb: '', thumb_width: 0, thumb_height: 0, p2p: true }],
        },
        ...over,
    } as Message;
}

describe('<aim-message-row> with a direct transfer (JINGLE-FT.md §5)', () => {
    it('draws the offer with Accept and Decline, which name the row', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow();
        el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'download', state: 'offered', loaded: 0, total: 123456, transport: 'p2p', peer: 'pavel@another.im/phone', url: '', error: '' };
        await el.updateComplete;
        expect(text(el)).toContain('wants to send you a file');
        expect(text(el)).toContain('report.pdf');
        const fired: Array<[string, string]> = [];
        el.addEventListener('accept-transfer', (e) => fired.push(['accept', (e as CustomEvent<{ key: string }>).detail.key]));
        el.addEventListener('decline-transfer', (e) => fired.push(['decline', (e as CustomEvent<{ key: string }>).detail.key]));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.accept')!.click();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.decline')!.click();
        expect(fired).toEqual([
            ['accept', 'r4242'],
            ['decline', 'r4242'],
        ]);
    });

    it('marks a name nothing authenticates as unconfirmed, offered or done, and no other (the audit of 2026-10-27, U14)', async () => {
        const file = { url: '', path: '', type: 'file', name: 'report.pdf', size: 123456, mime: 'application/pdf', thumb: '', thumb_width: 0, thumb_height: 0, p2p: true };
        const unconfirmed = (over: Partial<Attachment>) => fileRow({ content: { type: 'media', attachments: [{ ...file, ...over }] } } as Partial<Message>);
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = unconfirmed({ name: 'invoice.pdf', name_unauthenticated: true });
        el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'download', state: 'offered', loaded: 0, total: 123456, transport: 'p2p', peer: 'pavel@another.im/phone', url: '', error: '' };
        await el.updateComplete;
        const mark = () => el.shadowRoot!.querySelector<HTMLElement>('.unconfirmed');
        expect(text(el)).toContain('invoice.pdf (name unconfirmed)');
        expect(mark()!.title).toBe("Nothing confirms this name: it is the sender's word.");
        // Done, as a file to open: still marked (a Tcl 1 is the flag too).
        el.direct = null;
        el.message = unconfirmed({ url: 'p2p:4242', name: 'invoice.pdf', name_unauthenticated: 1 });
        el.transfers = { 'p2p:4242': { state: 'done', loaded: 1, total: 1, src: 'blob:x', width: 0, height: 0, error: '' } };
        await el.updateComplete;
        expect(mark()).not.toBeNull();
        const label = () => el.shadowRoot!.querySelector('button.name')!.getAttribute('aria-label');
        expect(label()).toBe('invoice.pdf (name unconfirmed)');
        el.message = unconfirmed({ url: 'p2p:4242', name: 'invoice.pdf' });
        await el.updateComplete;
        expect(mark()).toBeNull();
        expect(label()).toBe('invoice.pdf');
    });

    it('of ours, going on over the next transport, is being sent, not put up', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow({ is_outgoing: true, server_status: 'uploading' });
        const words = async (transport: string) => {
            el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'upload', state: 'active', loaded: 10, total: 123456, transport, peer: 'pavel@another.im/phone', url: '', error: '' };
            await el.updateComplete;
            return [...el.shadowRoot!.querySelectorAll('.meta [role=img]')].map((x) => x.getAttribute('aria-label'));
        };
        for (const transport of ['p2p', 'socks5', 'ibb']) expect(await words(transport)).toContain('Sending');
        expect(await words('http')).toContain('Uploading');
    });

    it('shows the progress with the transport named, and a cancel', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow();
        el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'download', state: 'active', loaded: 61728, total: 123456, transport: 'ibb', peer: '', url: '', error: '' };
        await el.updateComplete;
        expect(text(el)).toContain('direct, in-band');
        expect(text(el)).toContain('50%');
        let cancelled = '';
        el.addEventListener('cancel-transfer', (e) => (cancelled = (e as CustomEvent<{ key: string }>).detail.key));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(cancelled).toBe('r4242');
    });

    it('says Declined after a decline, and the reason after a failure', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow();
        el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'download', state: 'idle', loaded: 0, total: 0, transport: 'p2p', peer: '', url: '', error: '' };
        await el.updateComplete;
        expect(text(el)).toContain('Declined');
        el.direct = { ...el.direct, state: 'failed', error: 'connectivity-error' };
        await el.updateComplete;
        expect(text(el)).toContain('connectivity-error');
        // The failures libtacky names since the direct transfers verify what
        // they carry: each shown in its words, none lost to "Transfer failed".
        // (A file with no hash to check is no failure: it is kept, unverified.)
        for (const why of ['checksum mismatch', 'more bytes than announced', 'unconfirmed']) {
            el.direct = { ...el.direct, state: 'failed', error: why };
            await el.updateComplete;
            expect(text(el), why).toContain(why);
        }
        // A decline as the backend reports it: failed, with that one word.
        el.direct = { ...el.direct, state: 'failed', error: 'declined' };
        await el.updateComplete;
        expect(text(el)).toContain('Declined');
        // libtacky 1.2.21: the sender gave the offer up (offer_timeout) and
        // sends the file through the server instead.
        el.direct = { ...el.direct, state: 'failed', error: 'expired' };
        await el.updateComplete;
        expect(text(el)).toContain('Offer expired');
    });

    it('a done incoming transfer offers the file by the url the update named', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow();
        el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'download', state: 'done', loaded: 123456, total: 123456, transport: 'p2p', peer: '', url: 'p2p:feed/report.pdf', error: '' };
        await el.updateComplete;
        expect(text(el)).toContain('Download');
        let asked = '';
        el.addEventListener('load-attachment', (e) => (asked = (e as CustomEvent<{ url: string }>).detail.url));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.attachment button')!.click();
        expect(asked).toBe('p2p:feed/report.pdf');
    });

    it('a file on another device of ours is named, not offered; a stale offer says it expired', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow();
        await el.updateComplete;
        expect(text(el)).toContain('Sent directly to another device');
        expect(el.shadowRoot!.querySelector('.attachment button')).toBeNull();
        el.message = fileRow({ fail_reason: 'expired' });
        await el.updateComplete;
        expect(text(el)).toContain('Offer expired');
        // The attachment's own word wins over the row's.
        const m = fileRow();
        m.content!.attachments![0]!.p2p_state = 'cancelled';
        el.message = m;
        await el.updateComplete;
        expect(text(el)).toContain('Cancelled');
        expect(text(el)).not.toContain('another device');
    });

    // r14 DF: the screenshot of 2026-11-18 -- the file row and, under it,
    // "📎 NAME (file offered directly)", the announcement's fallback body
    // that libtacky up to 1.2.20 kept under OMEMO 2.
    it('an announcement of a file another device of ours received is one line: the row, no fallback words', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        const name = 'Screenshot 2026-11-18 at 01.17.53.png';
        const m = fileRow({ origin_id: 'o-1', server_id: 's-1' });
        m.content!.attachments![0]!.name = name;
        m.content!.caption = `\u{1F4CE} ${name} (file offered directly)`;
        el.message = m;
        await el.updateComplete;
        expect(text(el)).toContain('Received on another device');
        expect(text(el)).not.toContain('Sent directly to another device');
        expect(text(el)).not.toContain('file offered directly');
        expect(el.shadowRoot!.querySelector('.attachment button')).toBeNull();
        // Words of the sender's own beside the share stay its caption.
        const said = fileRow({ origin_id: 'o-2' });
        said.content!.caption = 'the minutes';
        el.message = said;
        await el.updateComplete;
        expect(text(el)).toContain('the minutes');
    });

    it('an own row sent directly says to which device, and a declined one says who', async () => {
        const el = (await mount(document.createElement('aim-message-row'))) as AimMessageRow;
        el.message = fileRow({ is_outgoing: true });
        el.direct = { id: 4242, message: 'r4242', acc: ACC, direction: 'upload', state: 'done', loaded: 1, total: 1, transport: 'p2p', peer: 'pavel@another.im/phone', url: 'p2p:feed/report.pdf', error: '' };
        await el.updateComplete;
        expect(text(el)).toContain('Sent directly to phone');
        el.direct = null;
        el.message = fileRow({ is_outgoing: true, server_status: 'failed', fail_reason: 'declined' });
        await el.updateComplete;
        expect(text(el)).toContain('Declined by the contact');
    });
});

// -- the store: the send, and the setting -----------------------------------

/** A PUT that succeeds at once, for the upload the mock asks the page to make. */
class OkXhr extends EventTarget {
    static readonly DONE = 4;
    static puts: string[] = [];
    status = 0;
    response = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    #url = '';
    open(_m: string, url: string) {
        this.#url = url;
    }
    setRequestHeader() {}
    send() {
        OkXhr.puts.push(this.#url);
        setTimeout(() => {
            this.status = 201;
            this.dispatchEvent(new Event('load'));
        }, 0);
    }
    abort() {}
}

async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { backend, store };
}

describe('sending a file in a private chat (JINGLE-FT.md §3.2, the page)', () => {
    let savedXhr: typeof globalThis.XMLHttpRequest;
    beforeEach(() => {
        savedXhr = globalThis.XMLHttpRequest;
        globalThis.XMLHttpRequest = OkXhr as unknown as typeof globalThis.XMLHttpRequest;
        OkXhr.puts = [];
    });
    afterEach(() => {
        globalThis.XMLHttpRequest = savedXhr;
        mockHandler('message.p2p_target', () => '');
    });

    it('asks the backend first; with a device to send to, hands it the bytes as a path and uploads only when asked', async () => {
        mockHandler('message.p2p_target', () => 'pavel@another.im/phone');
        const { store } = await opened();
        await store.openChat('pavel@another.im');
        const before = store.state.messages.length;
        store.sendFile([new File([new Uint8Array([1, 2, 3])], 'hello.txt', { type: 'text/plain' })]);
        // The page's own row, from the moment the file was chosen...
        expect(store.state.uploads.map((u) => u.name)).toEqual(['hello.txt']);
        // ...retired by the backend's row, which names the path the bytes
        // were handed over under (no url yet: the backend has the file).
        const rows = () => store.state.messages.slice(before);
        await vi.waitFor(() => {
            expect(store.state.uploads).toEqual([]);
            expect(rows()[0]?.content?.attachments?.[0]?.path).toMatch(/^\/xfer\/\d+-hello\.txt$/);
        }, WAIT);
        // The mock stood in for a transfer that could not be made and asked
        // for the upload; the page made it and handed the url back, and the
        // same row now quotes it.
        await vi.waitFor(() => expect(OkXhr.puts.length).toBeGreaterThan(0), WAIT);
        expect(OkXhr.puts).toEqual([`${location.origin}/mock-upload/hello.txt`]);
        // An OMEMO chat's share (Pavel announces devices): the url with its key.
        await vi.waitFor(() => expect(rows()[0]?.content?.attachments?.[0]?.url).toMatch(/\/mock-upload\/hello\.txt(#[0-9a-f]+)?$/), WAIT);
        expect(rows()).toHaveLength(1);
    });

    it('with nobody to send to, uploads as before, with the page\'s own row while it does', async () => {
        const { store } = await opened();
        await store.openChat('pavel@another.im');
        store.sendFile([new File([new Uint8Array([1])], 'plain.txt', { type: 'text/plain' })]);
        await flush();
        await flush();
        await flush();
        expect(store.state.uploads.map((u) => u.name)).toEqual(['plain.txt']);
        await vi.waitFor(() => expect(OkXhr.puts.length).toBeGreaterThan(0), WAIT);
        expect(OkXhr.puts).toEqual([`${location.origin}/mock-upload/plain.txt`]);
    });

    it('a room never goes direct', async () => {
        let asked = 0;
        mockHandler('message.p2p_target', () => {
            asked++;
            return 'x@y/z';
        });
        const { store } = await opened();
        const room = store.state.chats.find((c) => c.groupchat)!;
        await store.openChat(room.jid);
        store.sendFile([new File([new Uint8Array([1])], 'room.txt', { type: 'text/plain' })]);
        await flush();
        await flush();
        expect(asked).toBe(0);
        expect(store.state.uploads.map((u) => u.name)).toEqual(['room.txt']);
    });

    it('passes the file size to p2pTarget, so the IBB cap applies', async () => {
        let size = 0;
        mockHandler('message.p2p_target', (args) => {
            size = Number(args.size);
            return '';
        });
        const { store } = await opened();
        await store.openChat('pavel@another.im');
        store.sendFile([new File([new Uint8Array(1234)], 'sized.bin')]);
        await flush();
        await flush();
        expect(size).toBe(1234);
    });

    it('keeps a direct transfer per row from `file <Update>`, and the mock answers accept and decline', async () => {
        const { store } = await opened();
        const acc = store.state.activeAccount;
        // The mock's own `file accept` answers with the update the real module sends.
        store.api.fileAccept(acc, 555);
        await vi.waitFor(() => expect(store.state.direct['@555']).toMatchObject({ state: 'active', transport: 'p2p', direction: 'download' }), WAIT);
        store.api.fileDecline(acc, 555);
        await vi.waitFor(() => expect(store.state.direct['@555']?.state).toBe('idle'), WAIT);
        // Another account's transfer is not this page's.
        store.api.fileAccept('other@another.im', 556);
        // Its update went out before this account's next one, which is in once landed.
        store.api.fileAccept(acc, 557);
        await vi.waitFor(() => expect(store.state.direct['@557']?.state).toBe('active'), WAIT);
        expect(store.state.direct['@556']).toBeUndefined();
    });
});

describe('an offer row patched in place (JINGLE-FT.md, stream T)', () => {
    it('<Edited> with the whole row replaces its content, so the landed file or the decline shows', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const chat = 'pavel@another.im';
        const offer = fileRow({ timestamp: 777, server_status: '' });
        const done = history.open(ACC, chat, false);
        transport.answer('message', 'history', [offer] as unknown as JsonValue);
        await done;
        expect(history.state.messages[0]?.content?.attachments?.[0]?.url).toBe('');
        const landed = fileRow({
            timestamp: 777,
            content: {
                type: 'media',
                attachments: [{ ...offer.content!.attachments![0]!, url: 'p2p:beef/report.pdf', p2p_state: 'received', p2p_sid: 'ft9' }],
            },
        });
        transport.event('message', 'Edited', { acc: ACC, jid: chat, timestamp: 777, message: landed as unknown as JsonValue });
        expect(history.state.messages).toHaveLength(1);
        expect(history.state.messages[0]?.content?.attachments?.[0]).toMatchObject({ url: 'p2p:beef/report.pdf', p2p_state: 'received' });
        const declined = fileRow({ timestamp: 777, fail_reason: 'declined', content: { type: 'media', attachments: [{ ...offer.content!.attachments![0]!, p2p_state: 'declined' }] } });
        transport.event('message', 'Edited', { acc: ACC, jid: chat, timestamp: 777, message: declined as unknown as JsonValue });
        expect(history.state.messages[0]).toMatchObject({ fail_reason: 'declined' });
        expect(history.state.messages[0]?.content?.attachments?.[0]?.p2p_state).toBe('declined');
    });
});
