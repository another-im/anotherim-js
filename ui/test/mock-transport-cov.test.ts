import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockId } from '../src/protocol/mock/ids.js';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT, AVATARS } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';

/*
 * The parts of the mock backend's own switch (protocol/mock/mock-transport.ts)
 * the other suites leave: its timed script, the call signalling and the
 * loopback peer, and the small answers the views ask for.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

let rig: MockRig;
afterEach(async () => {
    await rig.stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** A stand-in `RTCPeerConnection`: enough for the mock's loopback peer, and a record of what it was asked. */
class FakePc {
    static made: FakePc[] = [];
    transceivers: Array<{ direction: string; receiver: { track: { kind: string } | null }; sender: { replaceTrack: ReturnType<typeof vi.fn> } }> = [];
    localDescription: { type: string; sdp: string } | null = null;
    remote: { type: string; sdp: string } | null = null;
    onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string | null } | null }) => void) | null = null;
    ontrack: ((e: { receiver: unknown; track: unknown }) => void) | null = null;
    candidates: unknown[] = [];
    closed = false;
    constructor() {
        FakePc.made.push(this);
    }
    addTransceiver(kind: string, init: { direction: string }) {
        this.transceivers.push({ direction: init.direction, receiver: { track: { kind } }, sender: { replaceTrack: vi.fn(async () => undefined) } });
    }
    getTransceivers() {
        return this.transceivers;
    }
    async createOffer() {
        return { type: 'offer', sdp: 'v=0 loopback-offer' };
    }
    async createAnswer() {
        return { type: 'answer', sdp: 'v=0 loopback-answer' };
    }
    async setLocalDescription(d: { type: string; sdp: string }) {
        this.localDescription = d;
        this.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host', sdpMid: null } });
        this.onicecandidate?.({ candidate: null });
    }
    async setRemoteDescription(d: { type: string; sdp: string }) {
        if (d.sdp === 'garbage') throw new Error('bad sdp');
        this.remote = d;
        if (d.type === 'offer') {
            this.addTransceiver('audio', { direction: 'recvonly' });
            this.transceivers.push({ direction: 'recvonly', receiver: { track: null }, sender: { replaceTrack: vi.fn(async () => undefined) } });
        }
    }
    async addIceCandidate(c: unknown) {
        this.candidates.push(c);
    }
    close() {
        this.closed = true;
    }
}

const names = () => rig.events.filter((e) => e.module === 'calls').map((e) => e.name);

describe('the timed script', () => {
    it('brings Pavel\'s message after six seconds, alerting for a chat nobody looks at, and a call after twenty', async () => {
        rig = await mockRig({ autoScript: true });
        await rig.after(5999);
        expect(rig.seen('message', 'New')).toEqual([]);
        await rig.after(1);
        const [n] = rig.seen('message', 'New');
        expect(n).toMatchObject({ acc, jid: PAVEL, message: { is_outgoing: false, content: { type: 'text' } } });
        expect(rig.seen('notify', 'Notify')).toEqual([expect.objectContaining({ jid: PAVEL, nick: 'Pavel', unread: 1, mention: false })]);
        expect(rig.seen('chatlist', 'Item').at(-1)).toMatchObject({ item: { jid: PAVEL } });
        await rig.after(14000);
        expect(rig.seen('calls', 'Incoming')).toEqual([{ acc, sid: 'tk-mock-1', from: PAVEL, video: false }]);
    });

    it('brings a message on demand, with no alert while the chat is shown', async () => {
        rig = await mockRig();
        await rig.call('chats', 'show', { acc, jid: PAVEL });
        await rig.call('mock', 'incoming');
        expect(rig.seen('message', 'New')).toHaveLength(1);
        expect(rig.seen('notify', 'Notify')).toEqual([]);
        const history = await rig.call<Message[]>('message', 'history', { acc, chat: PAVEL, limit: 100 });
        expect(history.at(-1)!.content).toEqual({ type: 'text', body: 'The storage crate, mostly -- rusqlite is unconditional.' });
    });
});

describe('the protocol rules', () => {
    it('says in the console that a notify has no method, and answers nothing', async () => {
        rig = await mockRig();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await rig.tell('nonesuch', 'poke', { acc });
        expect(warn).toHaveBeenCalledWith('mock backend: no such notify nonesuch.poke');
    });
});

describe('accounts and the store', () => {
    it('lists the enabled accounts or the disabled ones when asked', async () => {
        rig = await mockRig({ accounts: [acc, 'bob@another.im'] });
        await rig.call('account', 'disable', { acc: 'bob@another.im' });
        await expect(rig.call('account', 'list', { enabled: 1 })).resolves.toEqual([acc]);
        await expect(rig.call('account', 'list', { enabled: 0 })).resolves.toEqual(['bob@another.im']);
    });

    it('refuses a route over both Tor and I2P', async () => {
        rig = await mockRig();
        await expect(rig.refused('account', 'set', { acc, tor: 1, i2p: '1' })).resolves.toBe('Invalid route: tor and i2p cannot both be set');
        await expect(rig.call('account', 'get', { acc })).resolves.toMatchObject({ proxy: '', tor: false, i2p: false });
    });

    it('drops a route once its proxy is cleared', async () => {
        rig = await mockRig();
        await rig.call('account', 'set', { acc, proxy: 'socks5://127.0.0.1:9050' });
        await expect(rig.call('account', 'get', { acc })).resolves.toMatchObject({ proxy: 'socks5://127.0.0.1:9050', tor: false });
        await rig.call('account', 'set', { acc, proxy: '' });
        await expect(rig.call('account', 'get', { acc })).resolves.toMatchObject({ proxy: '', tor: false, i2p: false });
    });

    it('marks an unlocked store for decryption and takes the mark back, and refuses one with nothing pending', async () => {
        rig = await mockRig({ storageStatus: 'unlocked' });
        await expect(rig.refused('storage', 'request_encrypt')).resolves.toBe('storage is not plaintext');
        await rig.call('storage', 'request_decrypt');
        await expect(rig.call('storage', 'status')).resolves.toBe('pending-decrypt');
        await expect(rig.refused('storage', 'request_decrypt')).resolves.toBe('storage is not unlocked');
        await rig.call('storage', 'cancel_pending');
        await expect(rig.call('storage', 'status')).resolves.toBe('unlocked');
        await expect(rig.refused('storage', 'cancel_pending')).resolves.toBe('nothing is pending');
    });

    it('forgets the device slot once cleared', async () => {
        rig = await mockRig({ storageStatus: 'unlocked' });
        await rig.call('storage', 'set_device_key', { key: btoa('k'.repeat(32)) });
        await expect(rig.call('storage', 'info')).resolves.toMatchObject({ slots: ['passphrase', 'device'] });
        await rig.call('storage', 'clear_device_key');
        await expect(rig.call('storage', 'info')).resolves.toMatchObject({ slots: ['passphrase'] });
    });

    it('takes a roster or bookmarks refresh and answers it with nothing', async () => {
        rig = await mockRig();
        await expect(rig.call('roster', 'request', { acc })).resolves.toBeNull();
        await expect(rig.call('bookmarks', 'request', { acc })).resolves.toBeNull();
    });
});

describe('messages', () => {
    it('keeps an album sent for later in the schedule, not the history', async () => {
        rig = await mockRig();
        const at = Date.now() * 1000 + 3_600_000_000;
        const before = (await rig.call<Message[]>('message', 'history', { acc, chat: PAVEL, limit: 100 })).length;
        await rig.call('message', 'send_album', {
            acc,
            chat: PAVEL,
            at,
            caption: 'Two',
            files: [
                { url: 'https://x/a.png', name: 'a.png', mime: 'image/png', size: 1 },
                { url: 'https://x/b.txt', name: 'b.txt', mime: 'text/plain', size: 2 },
            ],
        });
        const listed = await rig.call<Message[]>('schedule', 'list', { acc, chat: PAVEL });
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({ scheduled_at: at, content: { type: 'media', caption: 'Two' } });
        expect(listed[0]!.content!.attachments!.map((a) => a.type)).toEqual(['image', 'file']);
        expect((await rig.call<Message[]>('message', 'history', { acc, chat: PAVEL, limit: 100 })).length).toBe(before);
        expect(rig.seen('message', 'New')).toEqual([]);
    });

    it('fails a file the backend uploads itself when its path is gone', async () => {
        rig = await mockRig({ hostUploads: true });
        const ts = await rig.call<number>('message', 'send_file', { acc, chat: PAVEL, path: '/xfer/gone.png', name: 'gone.png', size: 3, mime: 'image/png' });
        // The upload starts on the mock's next task.
        await rig.after(1);
        expect(rig.seen('file', 'Update')).toEqual([expect.objectContaining({ id: ts, state: 'failed', error: 'file not readable', localpath: '/xfer/gone.png' })]);
        expect(rig.seen('message', 'Status')).toEqual([{ acc, jid: PAVEL, timestamp: ts, id: mockId(ts), server_status: 'failed' }]);
    });

    it('forgets a thumbnail once uncached', async () => {
        rig = await mockRig();
        await rig.call('file', 'set_thumbnail', { acc, url: 'https://x/a.png', data: 'AAAA', mime: 'image/webp', width: 4, height: 3 });
        await expect(rig.call('file', 'get_thumbnail', { acc, url: 'https://x/a.png' })).resolves.toEqual({ data: btoa('AAAA'), mime: 'image/webp', width: 4, height: 3 });
        await rig.call('file', 'uncache', { acc, url: 'https://x/a.png' });
        await expect(rig.call('file', 'get_thumbnail', { acc, url: 'https://x/a.png' })).resolves.toEqual({ data: '', mime: '', width: 0, height: 0 });
    });

    it('clears a chat\'s unread count once read, and says nothing for a chat it does not have', async () => {
        rig = await mockRig();
        await expect(rig.call('message', 'own_read', { acc, chat: PAVEL })).resolves.toEqual({ timestamp: 0, unread: 1 });
        await rig.call('message', 'mark_own_read', { acc, chat: PAVEL });
        expect(rig.seen('chatlist', 'Item')).toEqual([{ acc, item: expect.objectContaining({ jid: PAVEL, unread: 0, unread_mentions: 0 }) }]);
        await expect(rig.call('message', 'own_read', { acc, chat: PAVEL })).resolves.toEqual({ timestamp: 0, unread: 0 });
        await rig.call('message', 'mark_own_read', { acc, chat: 'nobody@x' });
        expect(rig.seen('chatlist', 'Item')).toHaveLength(1);
        await expect(rig.call('message', 'own_read', { acc, chat: 'nobody@x' })).resolves.toEqual({ timestamp: 0, unread: 0 });
    });

    it('retracts the chat\'s newest message once, putting the retracted row on the chat', async () => {
        rig = await mockRig();
        const rows = await rig.call<Message[]>('message', 'history', { acc, chat: PAVEL, limit: 100 });
        const last = rows.at(-1)!;
        const said = (last.content as { body: string }).body;
        await rig.call('message', 'retract', { acc, chat: PAVEL, id: last.id! });
        expect(rig.seen('message', 'Retracted')).toEqual([{ acc, jid: PAVEL, timestamp: last.timestamp, id: last.id }]);
        expect(rig.seen('chatlist', 'Item')).toEqual([{ acc, item: expect.objectContaining({ jid: PAVEL, last_message: expect.objectContaining({ retracted: true }) }) }]);
        await rig.call('message', 'retract', { acc, chat: PAVEL, id: last.id! });
        expect(rig.seen('message', 'Retracted')).toHaveLength(1);
        // What it said stays, as its history.
        const revisions = await rig.call<Array<{ kind: string; body: string }>>('message', 'revisions', { acc, chat: PAVEL, id: last.id! });
        expect(revisions.map((r) => r.kind)).toEqual(['original', 'retract']);
        expect(revisions[0]!.body).toBe(said);
    });

    it('answers chat states and idle marks with nothing of note', async () => {
        rig = await mockRig();
        await expect(rig.call('message', 'chat_state', { acc, chat: PAVEL, state: 'composing' })).resolves.toBeNull();
        await expect(rig.call('presence', 'set_idle', { acc, since: 1 })).resolves.toBe('');
    });
});

describe('avatars and OMEMO', () => {
    it('sends a known picture\'s hash a moment after it is shown, and its data for the hash', async () => {
        rig = await mockRig();
        await rig.call('avatar', 'visible', { acc, jid: PAVEL });
        await rig.call('avatar', 'refresh', { acc, jid: 'reed@example.net' });
        expect(rig.seen('avatar', 'Update')).toEqual([]);
        await rig.after(30);
        expect(rig.seen('avatar', 'Update')).toEqual([{ acc, jid: PAVEL, hash: AVATARS[PAVEL]!.hash }]);
        await expect(rig.call('avatar', 'data', { hash: AVATARS[PAVEL]!.hash })).resolves.toBe(AVATARS[PAVEL]!.data);
        await expect(rig.call('avatar', 'data', { hash: 'nope' })).resolves.toBe('');
    });

    it('says whether a chat is encrypted, as switched', async () => {
        rig = await mockRig();
        await expect(rig.call('omemo', 'is_enabled', { acc, jid: PAVEL })).resolves.toBe(true);
        await expect(rig.call('omemo', 'is_enabled', { acc, jid: 'reed@example.net' })).resolves.toBe(false);
        await rig.call('omemo', 'set_enabled', { acc, jid: ROOM, value: 0 });
        await expect(rig.call('omemo', 'is_enabled', { acc, jid: ROOM })).resolves.toBe(false);
    });
});

describe('calls without WebRTC in the page', () => {
    it('lists none, says the engine is native and the webrtc backend open, and has the default devices', async () => {
        rig = await mockRig();
        await expect(rig.call('calls', 'list', { acc })).resolves.toEqual([]);
        await expect(rig.call('audio', 'engine')).resolves.toBe('native');
        await expect(rig.call('media', 'status')).resolves.toEqual({ backend: 'webrtc', requested: 'auto', reason: '', fallback: false });
        await expect(rig.call('audio', 'enumerate_devices')).resolves.toMatchObject({
            capture: [{ id: 'default', default: true }],
            playback: [{ id: 'default', default: true }],
        });
    });

    it('rings out: outgoing, ringing, media to offer, then active and verified once the page gave its description', async () => {
        rig = await mockRig();
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL, video: 1 });
        expect(sid).toBe('tk-mock-1');
        expect(rig.seen('calls', 'Outgoing')).toEqual([{ acc, sid, to: PAVEL, video: true }]);
        await rig.after(700);
        expect(names()).toEqual(['Outgoing', 'Ringing']);
        await rig.after(900);
        expect(rig.seen('calls', 'MediaOpen')).toEqual([{ acc, sid, role: 'offer', video: true, ice_servers: [] }]);
        await rig.call('calls', 'local_description', { acc, sid, type: 'offer', sdp: 'v=0' });
        await rig.after(300);
        expect(names().slice(-3)).toEqual(['Encryption', 'Security', 'Active']);
        expect(rig.seen('calls', 'Security')[0]).toMatchObject({ acc, sid, sas: [9, 26, 2, 54, 40, 31, 11, 10], sas_committed: true, sas_names: expect.arrayContaining(['Rooster']) });
        await rig.call('calls', 'local_candidate', { acc, sid, candidate: 'c', mid: '0' });
        await rig.call('calls', 'media_state', { acc, sid, state: 'connected' });
        expect(names().slice(-3)).toEqual(['Encryption', 'Security', 'Active']);
        await rig.call('calls', 'hangup', { acc, sid });
        expect(names().at(-1)).toBe('Ended');
        expect(rig.seen('calls', 'MediaClose')).toEqual([]);
    });

    it('opens no media for a call hung up while it rang, and ignores what comes for a call it does not have', async () => {
        rig = await mockRig();
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await rig.call('calls', 'reject', { acc, sid });
        await rig.after(2000);
        expect(names()).toEqual(['Outgoing', 'Ended', 'Ringing']);
        const before = rig.events.length;
        for (const method of ['accept', 'hangup', 'local_description', 'local_candidate', 'media_state', 'media_failed']) {
            await expect(rig.call('calls', method, { acc, sid: 'tk-nobody', state: 'failed' })).resolves.toBeNull();
        }
        await rig.after(1000);
        expect(rig.events.length).toBe(before);
    });

    it('takes an incoming call\'s media to answer, which stays put with no media here', async () => {
        rig = await mockRig({ autoScript: true });
        await rig.after(20000);
        const [inc] = rig.seen('calls', 'Incoming');
        await rig.call('calls', 'accept', { acc, sid: inc!.sid });
        await rig.after(300);
        expect(rig.seen('calls', 'MediaOpen')).toEqual([{ acc, sid: inc!.sid, role: 'answer', video: false, ice_servers: [] }]);
        expect(rig.seen('calls', 'MediaRemote')).toEqual([]);
    });

    it('fails a call whose media failed, in the page\'s words or the ICE path\'s', async () => {
        rig = await mockRig();
        const a = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await rig.call('calls', 'media_failed', { acc, sid: a, reason: 'no microphone' });
        expect(rig.seen('calls', 'Failed')).toEqual([{ acc, sid: a, reason: 'no microphone' }]);
        const b = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await rig.call('calls', 'media_failed', { acc, sid: b });
        const c = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await rig.call('calls', 'media_state', { acc, sid: c, state: 'checking' });
        await rig.call('calls', 'media_state', { acc, sid: c, state: 'failed' });
        expect(rig.seen('calls', 'Failed').map((f) => f.reason)).toEqual(['no microphone', 'media failed', 'media path failed (ICE/DTLS)']);
        expect(rig.seen('calls', 'MediaClose').map((f) => f.sid)).toEqual([a, b, c]);
        await rig.after(2000);
        expect(rig.seen('calls', 'MediaOpen')).toEqual([]);
    });
});

describe('calls with a loopback peer in the page', () => {
    it('says the engine is remote, and the page\'s peer is what the media status names', async () => {
        vi.stubGlobal('RTCPeerConnection', FakePc);
        rig = await mockRig();
        await expect(rig.call('audio', 'engine')).resolves.toBe('remote');
        await expect(rig.call('media', 'status')).resolves.toEqual({ backend: 'remote', requested: 'remote', reason: '', fallback: false });
    });

    it('answers the call it rang in with an offer of its own, its candidates, and takes the page\'s answer', async () => {
        vi.stubGlobal('RTCPeerConnection', FakePc);
        FakePc.made = [];
        rig = await mockRig({ autoScript: true });
        await rig.after(20000);
        const sid = String(rig.seen('calls', 'Incoming')[0]!.sid);
        await rig.call('calls', 'accept', { acc, sid });
        await rig.after(300);
        expect(rig.seen('calls', 'MediaRemote')).toEqual([{ acc, sid, type: 'offer', sdp: 'v=0 loopback-offer' }]);
        expect(rig.seen('calls', 'MediaCandidate')).toEqual([{ acc, sid, mid: '', candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host' }]);
        const pc = FakePc.made[0]!;
        expect(pc.transceivers.map((t) => t.receiver.track?.kind)).toEqual(['audio']);

        await rig.call('calls', 'local_description', { acc, sid, type: 'answer', sdp: 'v=0 page-answer' });
        expect(pc.remote).toEqual({ type: 'answer', sdp: 'v=0 page-answer' });
        expect(rig.seen('calls', 'MediaRemote')).toHaveLength(1);
        await rig.call('calls', 'local_candidate', { acc, sid, candidate: 'candidate:2', mid: '0' });
        expect(pc.candidates).toEqual([{ candidate: 'candidate:2', sdpMid: '0' }]);

        await rig.call('calls', 'hangup', { acc, sid });
        expect(pc.closed).toBe(true);
        expect(names().slice(-2)).toEqual(['MediaClose', 'Ended']);
    });

    it('answers the page\'s offer, echoing what arrives back on each transceiver, a late track too', async () => {
        vi.stubGlobal('RTCPeerConnection', FakePc);
        FakePc.made = [];
        rig = await mockRig();
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL, video: true });
        await rig.call('calls', 'local_description', { acc, sid, type: 'offer', sdp: 'v=0 page-offer' });
        await rig.after(0);
        const pc = FakePc.made[0]!;
        expect(rig.seen('calls', 'MediaRemote')).toEqual([{ acc, sid, type: 'answer', sdp: 'v=0 loopback-answer' }]);
        expect(pc.transceivers.map((t) => t.direction)).toEqual(['sendrecv', 'sendrecv']);
        expect(pc.transceivers[0]!.sender.replaceTrack).toHaveBeenCalledWith({ kind: 'audio' });
        expect(pc.transceivers[1]!.sender.replaceTrack).not.toHaveBeenCalled();
        const late = { kind: 'video' };
        pc.ontrack!({ receiver: pc.transceivers[1]!.receiver, track: late });
        expect(pc.transceivers[1]!.sender.replaceTrack).toHaveBeenCalledWith(late);
        pc.ontrack!({ receiver: {}, track: late });
        await rig.call('calls', 'media_state', { acc, sid, state: 'failed' });
        expect(pc.closed).toBe(true);
    });

    it('fails the call when the loopback peer cannot take the page\'s description', async () => {
        vi.stubGlobal('RTCPeerConnection', FakePc);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        rig = await mockRig();
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await rig.call('calls', 'local_description', { acc, sid, type: 'offer', sdp: 'garbage' });
        await rig.after(0);
        expect(warn).toHaveBeenCalledWith('mock backend: loopback peer failed', expect.any(Error));
        expect(rig.seen('calls', 'Failed')).toEqual([{ acc, sid, reason: 'loopback peer failed' }]);
        expect(names().at(-1)).toBe('MediaClose');
        await rig.after(2000);
        expect(rig.seen('calls', 'MediaOpen')).toEqual([]);
    });

    it('closes the peers of the calls still up when it stops', async () => {
        vi.stubGlobal('RTCPeerConnection', FakePc);
        FakePc.made = [];
        rig = await mockRig();
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await rig.call('calls', 'local_description', { acc, sid, type: 'offer', sdp: 'v=0' });
        await rig.after(0);
        await rig.mock.stop();
        expect(FakePc.made[0]!.closed).toBe(true);
    });
});
