// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { findMockHandler, mockHandler } from '../src/protocol/mock/handlers.js';
import { mockCertOf } from '../src/protocol/mock/certificates.js';
import { MATRIX_ROOM, MEGOLM_PEER } from '../src/protocol/mock/matrix.js';
import { SECRET_CHAT } from '../src/protocol/mock/mtproto.js';
import { mockId } from '../src/protocol/mock/ids.js';

/*
 * What the app's own code asks of libtacky, and the events it listens
 * for, as the mock answers and tells them: an `unimplemented method` or an
 * event the mock never sends is a screen the UI crawl cannot reach.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let rig: MockRig;
const p2pTarget = findMockHandler('message.p2p_target')!;
afterEach(async () => {
    await rig.stop();
    mockHandler('message.p2p_target', p2pTarget);
    vi.restoreAllMocks();
});

/** What a call came back with: its answer, or the words it was refused in. */
async function answer(module: string, method: string, args: Record<string, unknown> = {}): Promise<string> {
    try {
        return JSON.stringify(await rig.call(module, method, { acc, ...args } as never));
    } catch (err) {
        return String((err as Error).message);
    }
}

/** An account added and enabled, as the sign-in sheet does it. */
async function signIn(jid: string): Promise<void> {
    await rig.call('account', 'add', { acc: jid, password: 'pw' });
    await rig.tell('account', 'enable', { acc: jid });
}

const ASKED = [
    'account.certificates',
    'account.change_password',
    'account.ignore_certificate_errors',
    'account.trust_certificate',
    'account.untrust_certificate',
    'calls.audio_level',
    'calls.data_low',
    'calls.data_message',
    'calls.data_state',
    'calls.media_track',
    'calls.set_screen_share',
    'calls.set_video',
    'calls.status',
    'chatlist.mark_unread',
    'conn.network_changed',
    'conn.set_active',
    'conn.set_online',
    'file.export',
    'message.send_direct',
    'message.upload_file',
    'roster.subscribe',
    'setting.certificates',
    'setting.ignore_certificate_errors',
    'setting.list',
    'setting.trust_certificate',
    'setting.untrust_certificate',
    'stickers.add_files',
    'stickers.remove',
    'storage.close_main',
];

describe('what the app asks', () => {
    it.each(ASKED)('answers %s', async (name) => {
        rig = await mockRig(name === 'calls.status' ? { nativeCalls: true } : {});
        const [module, method] = name.split('.') as [string, string];
        expect(await answer(module, method)).not.toMatch(/unimplemented method/);
    });
});

describe('calls status', () => {
    it('is the method no handler knows unless asked for (`?nativecalls`): a call in WebKitGTK stays Mute and Hang up', async () => {
        rig = await mockRig();
        expect(await answer('calls', 'status')).toMatch(/unimplemented method calls\.status/);
    });

    it('with it, answers as the in-process webrtc backend, which captures a screen', async () => {
        rig = await mockRig({ nativeCalls: true });
        expect(JSON.parse(await answer('calls', 'status'))).toMatchObject({ backends: expect.any(Object), screen: expect.any(Boolean) });
    });
});

describe('certificates that do not verify', () => {
    const SELF = 'me@selfsigned.example';
    const FP = mockCertOf('selfsigned.example');

    it('refuses an account at selfsigned.example until the week is accepted, and dials again with it', async () => {
        rig = await mockRig();
        await signIn(SELF);
        await rig.after(600);
        expect(rig.seen('account', 'CertificateUntrusted')).toEqual([
            expect.objectContaining({ acc: SELF, source: 'xmpp', host: 'selfsigned.example', reason: 'self_signed', sha256: FP, changed: false }),
        ]);
        expect(rig.seen('conn', 'State').filter((s) => s.acc === SELF).map((s) => s.state)).toEqual(['connecting', 'disconnected']);
        await expect(rig.call('account', 'certificates', { acc: SELF })).resolves.toEqual([]);
        // Another certificate than the one shown is refused, as a late answer is.
        const other = 'AB'.repeat(32);
        await expect(rig.refused('account', 'ignore_certificate_errors', { acc: SELF, host: 'SelfSigned.example', sha256: other })).resolves.toMatch(/is AB|is [0-9A-F]{2}:/);
        const until = await rig.call<number>('account', 'ignore_certificate_errors', { acc: SELF, host: 'selfsigned.example', sha256: FP.replace(/:/g, '').toLowerCase() });
        expect(until).toBeGreaterThan(Date.now() / 1000 + 6 * 24 * 3600);
        await rig.after(600);
        expect(rig.seen('conn', 'State').filter((s) => s.acc === SELF).map((s) => s.state).slice(-1)).toEqual(['connected']);
        expect(await rig.call('account', 'certificates', { acc: SELF })).toEqual([
            expect.objectContaining({ host: 'selfsigned.example', sha256: '', ignore_sha256: FP, ignore_until: until, expired: false }),
        ]);
        await expect(rig.call('account', 'untrust_certificate', { acc: SELF, host: 'selfsigned.example' })).resolves.toBe('');
        await expect(rig.call('account', 'certificates', { acc: SELF })).resolves.toEqual([]);
        await expect(rig.refused('account', 'ignore_certificate_errors', { acc: SELF, host: 'selfsigned.example' })).resolves.toMatch(/^No certificate of selfsigned\.example was refused/);
    });

    it('pins a certificate for the use it was refused for, and a pin meeting another says changed', async () => {
        rig = await mockRig();
        await signIn(SELF);
        await rig.after(600);
        await expect(rig.call('account', 'trust_certificate', { acc: SELF, host: 'selfsigned.example', sha256: FP })).resolves.toEqual({ host: 'selfsigned.example', sha256: FP, pin_use: 'xmpp' });
        await rig.after(600);
        expect(rig.seen('conn', 'State').filter((s) => s.acc === SELF).map((s) => s.state).slice(-1)).toEqual(['connected']);
        await rig.tell('mock', 'certificate', { acc: SELF, host: 'selfsigned.example', sha256: 'CD'.repeat(32) });
        expect(rig.seen('account', 'CertificateUntrusted').at(-1)).toMatchObject({ changed: true, previous_sha256: FP });
        await expect(rig.refused('account', 'trust_certificate', { acc: SELF, host: 'h', sha256: 'nope' })).resolves.toBe('-sha256 is not a SHA-256 fingerprint: nope');
        await expect(rig.refused('account', 'certificates', { acc: 'nobody@nowhere.example' })).resolves.toBe("Account doesn't exist: nobody@nowhere.example");
    });

    it("keeps the installation's answers apart, for a refusal of no account", async () => {
        rig = await mockRig();
        await rig.tell('mock', 'certificate', { app: 1, host: 'sso.example.org' });
        const [told] = rig.seen('setting', 'CertificateUntrusted');
        expect(told).toMatchObject({ source: 'https', host: 'sso.example.org', sha256: mockCertOf('sso.example.org') });
        expect(told).not.toHaveProperty('acc');
        await expect(rig.call('setting', 'trust_certificate', { host: 'sso.example.org', sha256: told!.sha256 })).resolves.toEqual({ host: 'sso.example.org', sha256: told!.sha256 });
        await expect(rig.call('setting', 'certificates', {})).resolves.toEqual([expect.objectContaining({ host: 'sso.example.org', sha256: told!.sha256, pin_use: '' })]);
        await expect(rig.call('account', 'certificates', { acc })).resolves.toEqual([]);
        await expect(rig.call('setting', 'ignore_certificate_errors', { host: 'sso.example.org' })).resolves.toBeGreaterThan(0);
        await expect(rig.call('setting', 'untrust_certificate', { host: 'sso.example.org' })).resolves.toBe('');
        await expect(rig.call('setting', 'certificates', {})).resolves.toEqual([]);
    });
});

describe('accounts and settings', () => {
    it("changes the password, refusing a current one that is not the account's", async () => {
        rig = await mockRig();
        await expect(rig.refused('account', 'change_password', { acc, password: 'new', old_password: 'wrong' })).resolves.toBe('The current password is not correct');
        await expect(rig.call('account', 'change_password', { acc, password: 'new', old_password: 'hunter2' })).resolves.toBe('');
        await expect(rig.call('account', 'get', { acc })).resolves.toMatchObject({ password: 'new' });
    });

    it("lists the installation's keys, an account's apart, and reads an account's values many at once", async () => {
        rig = await mockRig();
        await rig.tell('setting', 'set', { key: 'a', value: '1' });
        await rig.tell('setting', 'set', { acc, key: 'draft:x', value: 'hi' });
        expect(await rig.call<string[]>('setting', 'list', {})).toEqual(expect.arrayContaining(['theme', 'a']));
        expect(await rig.call<string[]>('setting', 'list', {})).not.toContain('draft:x');
        await expect(rig.call('setting', 'list', { acc })).resolves.toEqual(['draft:x']);
        await expect(rig.call('setting', 'get_many', { acc, keys: ['draft:x', 'a'] })).resolves.toEqual({ 'draft:x': 'hi', a: '' });
    });
});

describe('the network', () => {
    it('takes the accounts offline and back on the host\'s word, whichever way the mock started', async () => {
        rig = await mockRig();
        await rig.after(500);
        await rig.tell('conn', 'set_online', { online: 0 });
        expect(rig.seen('conn', 'State').at(-1)).toEqual({ acc, state: 'offline' });
        await rig.tell('conn', 'set_online', { online: 1 });
        await rig.after(400);
        expect(rig.seen('conn', 'State').slice(-2).map((s) => s.state)).toEqual(['connecting', 'connected']);
        await rig.tell('conn', 'set_active', { active: 0 });
        await rig.tell('conn', 'network_changed', {});
    });

    it('says a server that never answers, again when pulled and when the network changes', async () => {
        rig = await mockRig();
        await signIn('me@down.example');
        await rig.after(600);
        expect(rig.seen('conn', 'ConnError')).toEqual([{ acc: 'me@down.example', message: 'timed out waiting for the server' }]);
        await rig.tell('conn', 'pull', { acc: 'me@down.example', event: 'ConnError' });
        await rig.tell('conn', 'network_changed', {});
        await rig.after(400);
        expect(rig.seen('conn', 'ConnError')).toHaveLength(3);
        await rig.tell('conn', 'pull', { acc: 'me@down.example', event: 'State' });
        expect(rig.seen('conn', 'State').at(-1)).toEqual({ acc: 'me@down.example', state: 'connecting' });
    });
});

describe('calls', () => {
    it('says what calls run on, and adds our video to an audio call as the native engine does', async () => {
        rig = await mockRig({ nativeCalls: true });
        // No RTCPeerConnection here: the desktop app's in-process webrtc backend, which shares a screen.
        await expect(rig.call('calls', 'status', { acc })).resolves.toMatchObject({ media: { backend: 'webrtc' }, backends: { webrtc: 'open' }, screen: true });
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL, video: 0 });
        await expect(rig.refused('calls', 'set_screen_share', { acc, sid, enabled: 1 })).resolves.toBe(`set_screen_share: call ${sid} has no video`);
        await expect(rig.call('calls', 'set_video', { acc, sid, on: 1, source: 'camera' })).resolves.toBe('');
        await rig.after(300);
        expect(rig.seen('calls', 'Renegotiated')).toEqual([{ acc, sid, video_local: true, video_remote: false }]);
        expect(rig.seen('calls', 'VideoPreview')).toEqual([{ acc, sid, direction: 'preview', name: `mock-self-${sid}` }]);
        await expect(rig.call('calls', 'set_screen_share', { acc, sid, enabled: 1 })).resolves.toBe('');
        await expect(rig.call('calls', 'set_screen_share', { acc, sid, enabled: 1 })).resolves.toBe('');
        expect(rig.seen('calls', 'ScreenShare')).toEqual([{ acc, sid, jid: acc, enabled: true }]);
        await expect(rig.refused('calls', 'set_video', { acc, sid, on: 1, source: 'window' })).resolves.toBe('set_video: -source must be camera or screen');
        await expect(rig.refused('calls', 'media_track', { acc, sid, track: 't' })).resolves.toBe('media_track: -track and -kind audio|video required');
        for (const m of ['audio_level', 'data_state', 'data_message', 'data_low']) await expect(rig.call('calls', m, { acc, sid })).resolves.toBe('');
    });
});

describe('the chat list and the roster', () => {
    it('marks a chat unread, tells the row, and reading it takes the mark away with <OwnRead>', async () => {
        rig = await mockRig();
        await expect(rig.call('chatlist', 'mark_unread', { acc, jid: PAVEL, on: true })).resolves.toBe('');
        await expect(rig.call('chatlist', 'mark_unread', { acc, jid: PAVEL, on: true })).resolves.toBe('');
        const items = () => rig.seen('chatlist', 'Item').map((e) => e.item as { jid: string; marked_unread?: boolean });
        expect(items().filter((i) => i.jid === PAVEL).map((i) => !!i.marked_unread)).toEqual([true]);
        await expect(rig.refused('chatlist', 'mark_unread', { acc, jid: 'nobody@example.org', on: 1 })).resolves.toBe('no such chat: nobody@example.org');
        await expect(rig.call('chatlist', 'mark_unread', { acc, jid: 'nobody@example.org', on: 0 })).resolves.toBe('');
        await expect(rig.refused('chatlist', 'mark_unread', { acc, jid: PAVEL })).resolves.toBe('chatlist mark_unread needs -on, a boolean');
        const last = (await rig.call<Array<{ id: string; timestamp: number }>>('message', 'history', { acc, chat: PAVEL })).at(-1)!;
        await rig.tell('message', 'mark_own_read', { acc, chat: PAVEL, id: last.id });
        expect(items().at(-1)).toMatchObject({ jid: PAVEL });
        expect(items().at(-1)!.marked_unread).toBeUndefined();
        expect(rig.seen('message', 'OwnRead')).toEqual([expect.objectContaining({ acc, jid: PAVEL, timestamp: last.timestamp })]);
    });

    it('asks to see a stranger\'s presence, which the other side grants', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'stranger', {});
        await rig.tell('roster', 'subscribe', { acc, jid: 'kadri.kask@another.im' });
        const row = () => rig.seen('chatlist', 'Item').map((e) => e.item as { jid: string; subscription?: string; ask?: string; source?: string }).filter((i) => i.jid === 'kadri.kask@another.im').at(-1);
        expect(row()).toMatchObject({ source: 'roster', subscription: 'none', ask: 'subscribe' });
        await rig.after(2000);
        expect(row()).toMatchObject({ subscription: 'to', ask: '' });
    });

    it("tells a fetched roster as libtacky does, and a contact's new name over their messages", async () => {
        rig = await mockRig();
        await rig.tell('roster', 'request', { acc });
        await rig.after(30);
        expect(rig.seen('roster', 'Changed')).toEqual([{ acc, action: 'clear', jid: '' }]);
        expect(rig.seen('chatlist', 'Changed')).toEqual([{ acc }]);
        await rig.tell('roster', 'item', { acc, jid: PAVEL, name: 'Pasha' });
        expect(rig.seen('author', 'Changed')).toEqual([{ acc, chat: PAVEL, from: PAVEL, name: 'Pasha' }]);
        await expect(rig.call('author', 'get', { acc, chat: PAVEL })).resolves.toMatchObject({ [PAVEL]: 'Pasha' });
    });
});

describe('files', () => {
    it('exports our own file from its path, and refuses one not on disk', async () => {
        rig = await mockRig();
        const path = await rig.mock.files.put('a.txt', new Uint8Array([7, 8]));
        await expect(rig.call('file', 'export', { acc, path, to: '/xfer/saved.txt' })).resolves.toBe('ok');
        await expect(rig.mock.files.take('/xfer/saved.txt')).resolves.toEqual(new Uint8Array([7, 8]));
        await expect(rig.refused('file', 'export', { acc, url: 'https://x/y', to: '/xfer/z' })).resolves.toBe('file is not on disk');
        await expect(rig.refused('file', 'export', { acc, path })).resolves.toBe('file export: -to is required');
    });

    it('fails an upload with whether the contact can take it directly, and sends it so when asked', async () => {
        rig = await mockRig({ hostUploads: true });
        rig.mock.uploadFailure = 'the upload service refused it';
        const path = await rig.mock.files.put('a.png', PNG);
        const ts = await rig.call<number>('message', 'send_file', { acc, chat: PAVEL, path, name: 'a.png', size: PNG.length, mime: 'image/png' });
        await rig.after(100);
        expect(rig.seen('message', 'Status').at(-1)).toMatchObject({ server_status: 'failed', fail_reason: 'upload', error: 'the upload service refused it', direct: 0 });
        await expect(rig.refused('message', 'send_direct', { acc, chat: PAVEL, id: mockId(ts) })).resolves.toBe(`send_direct: offline, no device of ${PAVEL} is online`);
        const text = (await rig.call<Array<{ id: string; timestamp: number; content?: { type: string } }>>('message', 'history', { acc, chat: PAVEL })).find((m) => m.content?.type === 'text')!;
        await expect(rig.refused('message', 'send_direct', { acc, chat: PAVEL, id: text.id })).resolves.toBe(`send_direct: no failed file at ${text.timestamp}`);
        mockHandler('message.p2p_target', () => `${PAVEL}/phone`);
        await expect(rig.call('message', 'send_direct', { acc, chat: PAVEL, id: mockId(ts) })).resolves.toBe(ts);
        await rig.after(500);
        expect(rig.seen('file', 'Update').slice(-2).map((u) => [u.transport, u.peer, u.state])).toEqual([
            ['p2p', `${PAVEL}/phone`, 'active'],
            ['p2p', `${PAVEL}/phone`, 'done'],
        ]);
        expect(rig.seen('message', 'Confirmed').at(-1)).toMatchObject({ jid: PAVEL, timestamp: ts });
    });
});

describe('stickers', () => {
    type Pack = { id: string; name: string; stickers: Array<{ id: string; name: string }> };

    it('adds pictures to a pack in one republish, takes one out again, and keeps the last', async () => {
        rig = await mockRig();
        const [signs] = await rig.call<Pack[]>('stickers', 'packs', { acc });
        const a = await rig.mock.files.put('wave.png', PNG);
        const b = await rig.mock.files.put('notes.txt', new TextEncoder().encode('hello'));
        await expect(rig.refused('stickers', 'add_files', { acc, paths: [a, b], pack_id: signs!.id })).resolves.toBe(`stickers add_files: "${b}" is not an image a sticker can be (PNG, WebP, GIF, JPEG or AVIF)`);
        await expect(rig.refused('stickers', 'add_files', { acc, paths: [a], pack_id: 'nope' })).resolves.toBe('stickers add_files: no sticker pack "nope"');
        const got = await rig.call<{ ids: string[]; pack_id: string }>('stickers', 'add_files', { acc, paths: [a, a], pack_id: signs!.id });
        expect(got.ids).toHaveLength(2);
        expect(got.ids[0]).toBe(got.ids[1]);
        expect(got.pack_id).not.toBe(signs!.id);
        await rig.after(10);
        const [now] = await rig.call<Pack[]>('stickers', 'packs', { acc });
        expect(now).toMatchObject({ id: got.pack_id, name: 'Signs' });
        expect(now!.stickers.at(-1)).toMatchObject({ id: got.ids[0], name: expect.stringMatching(/wave$/) });
        const removed = await rig.call<{ pack_id: string }>('stickers', 'remove', { acc, pack_id: now!.id, sticker_id: got.ids[0] });
        expect(removed.pack_id).not.toBe(now!.id);
        const [after] = await rig.call<Pack[]>('stickers', 'packs', { acc });
        expect(after!.stickers).toHaveLength(signs!.stickers.length);
        expect(rig.seen('stickers', 'PacksChanged').length).toBeGreaterThanOrEqual(1);
        await rig.call('stickers', 'create_pack', { acc, name: 'One', files: [{ path: a }] });
        const [one] = (await rig.call<Pack[]>('stickers', 'packs', { acc })).filter((p) => p.name === 'One');
        await expect(rig.refused('stickers', 'remove', { acc, pack_id: one!.id, sticker_id: one!.stickers[0]!.id })).resolves.toMatch(/is the last sticker of the pack/);
    });

    it('tells how far a new pack has got before it answers', async () => {
        rig = await mockRig();
        await rig.call('stickers', 'create_pack', { acc, name: ' Mine ', files: [{ path: '/a.png' }, { path: '/b.png' }] });
        expect(rig.seen('stickers', 'CreateProgress')).toEqual([0, 1, 2].map((done) => ({ acc, done, total: 2, name: 'Mine' })));
    });
});

describe('the main tier', () => {
    async function splitStore(): Promise<void> {
        await rig.call('storage', 'encrypt', { passphrase: 'pp' });
        await rig.call('storage', 'split', { mainKey: btoa('m'.repeat(32)) });
    }

    it('closes it again on a split store, keeps what comes sealed, and files it when it opens', async () => {
        rig = await mockRig();
        await expect(rig.refused('storage', 'close_main', {})).resolves.toBe('storage is not unlocked');
        await rig.call('storage', 'encrypt', { passphrase: 'pp' });
        await expect(rig.refused('storage', 'close_main', {})).resolves.toBe('storage is not split');
        await rig.call('storage', 'split', { mainKey: btoa('m'.repeat(32)) });
        await expect(rig.call('storage', 'close_main', {})).resolves.toEqual({ closed: true, pending: '' });
        expect(rig.seen('storage', 'Locked')).toEqual([{ reason: 'main' }]);
        await expect(rig.call('storage', 'status', {})).resolves.toBe('call');
        await expect(rig.call('storage', 'info', {})).resolves.toMatchObject({ tier: 'call' });
        const before = rig.seen('message', 'New').length;
        await rig.tell('mock', 'incoming', {});
        expect(rig.seen('notify', 'Sealed')).toEqual([expect.objectContaining({ acc, chat: PAVEL, nick: 'Pavel', encrypted: true })]);
        expect(rig.seen('message', 'New')).toHaveLength(before);
        await expect(rig.refused('storage', 'unlock', { mainKey: btoa('x'.repeat(32)) })).resolves.toBe('incorrect key');
        await expect(rig.call('storage', 'unlock', { mainKey: btoa('m'.repeat(32)) })).resolves.toBeNull();
        await rig.after(50);
        expect(rig.seen('message', 'New')).toHaveLength(before + 1);
        await expect(rig.call('storage', 'status', {})).resolves.toBe('unlocked');
    });

    it('waits for a call to end before it closes', async () => {
        rig = await mockRig();
        await splitStore();
        const sid = await rig.call<string>('calls', 'start', { acc, to: PAVEL });
        await expect(rig.call('storage', 'close_main', {})).resolves.toEqual({ closed: false, pending: 'call' });
        await rig.tell('calls', 'hangup', { acc, sid });
        await rig.after(1000);
        expect(rig.seen('storage', 'Locked')).toEqual([{ reason: 'main' }]);
        await expect(rig.call('storage', 'close_main', { cancel: true })).resolves.toEqual({ closed: true, pending: '' });
    });
});

describe('events the screens wait for', () => {
    it('tells a found plaintext store at start', async () => {
        rig = await mockRig({ foundPlaintext: true });
        await rig.after(0);
        expect(rig.seen('storage', 'FoundPlaintext')).toEqual([{ keyrings: [expect.any(String)] }]);
    });

    it("tells our vcard-temp name's write, and a room's configuration and description", async () => {
        rig = await mockRig();
        await rig.call('vcard', 'set_name', { acc, fn: 'Ann K' });
        await rig.after(10);
        expect(rig.seen('vcard', 'Update')).toEqual([{ acc }]);
        const form = await rig.call<{ fields: Array<{ var: string; value: string[] }> }>('muc', 'get_config', { acc, jid: ROOM });
        await rig.call('muc', 'set_config', { acc, jid: ROOM, form: { type: 'submit', fields: form.fields } });
        await rig.after(100);
        expect(rig.seen('muc', 'ConfigChanged')).toEqual([{ acc, jid: ROOM, codes: [104] }]);
        expect(rig.seen('muc', 'RoomInfo')).toEqual([{ acc, jid: ROOM, info: expect.objectContaining({ members_only: true }) }]);
        await rig.call('muc', 'affiliation', { acc, jid: ROOM, target: 'new@example.org', affiliation: 'member' });
        await rig.after(100);
        expect(rig.seen('muc', 'AffiliationChanged')).toEqual([{ acc, jid: ROOM, target: 'new@example.org', affiliation: 'member' }]);
    });

    it("tells a mediated invitation the room refuses, where we may not invite", async () => {
        rig = await mockRig();
        const TG = '-1001234567@telegram.example.org';
        await rig.tell('muc', 'invite', { acc, jid: ROOM, to: 'x@example.org' });
        await rig.tell('muc', 'invite', { acc, jid: TG, to: 'x@example.org' });
        await rig.after(200);
        expect(rig.seen('muc', 'InviteFailed')).toEqual([{ acc, jid: TG, to: 'x@example.org', error: 'not-allowed', text: 'Invitations are not allowed in this conference' }]);
    });

    it("tells a Muji call's legs, who speaks, and our self-view", async () => {
        rig = await mockRig();
        await rig.call('mock', 'groupCall', { chat: ROOM, n: 2, camera: 0 });
        expect(rig.seen('groupcall', 'PeerJoined').map((p) => [p.nick, p.sid])).toEqual([
            ['Pavel', 'tk-mock-leg-1'],
            ['Mira', 'tk-mock-leg-2'],
        ]);
        expect(rig.seen('groupcall', 'AudioLevels')).toEqual([{ acc, jid: ROOM, levels: [expect.objectContaining({ nick: 'Pavel', level: 0.62 }), expect.objectContaining({ nick: 'Mira', level: 0 })], self: 0 }]);
        await rig.call('groupcall', 'set_video', { acc, jid: ROOM, on: 1 });
        expect(rig.seen('groupcall', 'VideoPreview')).toEqual([{ acc, jid: ROOM, chat: ROOM, id: '', name: 'mock-self-grid' }]);
        await rig.tell('groupcall', 'leave', { acc, jid: ROOM });
        expect(rig.seen('groupcall', 'PeerLeft').map((p) => [p.nick, p.reason])).toEqual([
            ['Pavel', 'left'],
            ['Mira', 'left'],
        ]);
    });

    it("tells Matrix's own keys, a verified user's new device and the key held back from it, and a Megolm offer", async () => {
        rig = await mockRig();
        await rig.tell('mock', 'matrix', {});
        await rig.tell('mock', 'megolmMode', { device: false });
        await rig.tell('mock', 'megolmMode', { device: true });
        expect(rig.seen('matrix', 'OwnKeysReady')).toEqual([{ acc }]);
        await rig.tell('mock', 'matrixNewDevice', {});
        expect(rig.seen('matrix', 'NewDevice')).toEqual([{ acc, mxid: '@carol:matrix.org', device: 'CAROLTABLET' }]);
        await rig.call('message', 'send', { acc, chat: MATRIX_ROOM, body: 'one' });
        await rig.call('message', 'send', { acc, chat: MATRIX_ROOM, body: 'two' });
        expect(rig.seen('matrix', 'KeyWithheld')).toEqual([{ acc, jid: MATRIX_ROOM, mxid: '@carol:matrix.org', devices: ['CAROLTABLET'] }]);
        await rig.tell('mock', 'megolmMessage', {});
        await rig.tell('mock', 'megolmMessage', {});
        expect(rig.seen('matrix', 'MegolmOffer')).toEqual([{ acc, jid: MEGOLM_PEER, sender: MEGOLM_PEER }]);
    });

    it('drops a stranger\'s message unless strangers may write, and then keeps it', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'strangerWrites', { jid: 'spam@example.com' });
        expect(rig.seen('message', 'Blocked')).toEqual([{ acc, from: 'spam@example.com/phone', reason: 'stranger' }]);
        await rig.tell('setting', 'set', { key: 'messages_from_strangers', value: '1' });
        await rig.tell('mock', 'strangerWrites', { jid: 'spam@example.com' });
        expect(rig.seen('message', 'Blocked')).toHaveLength(1);
        expect(rig.seen('message', 'New').at(-1)).toMatchObject({ jid: 'spam@example.com' });
    });

    it('takes back a correction the server refused, and says so', async () => {
        rig = await mockRig();
        const ts = await rig.call<number>('message', 'send', { acc, chat: PAVEL, body: 'first' });
        await rig.call('message', 'edit', { acc, chat: PAVEL, id: mockId(ts), body: 'second' });
        await rig.tell('mock', 'editRefused', { jid: PAVEL });
        const edited = rig.seen('message', 'Edited').at(-1)!.message as { content: { body: string }; edited: boolean };
        expect(edited.content.body).toBe('first');
        expect(edited.edited).toBe(false);
        expect(rig.seen('message', 'EditRefused')).toEqual([expect.objectContaining({ acc, jid: PAVEL, timestamp: ts, condition: 'not-acceptable' })]);
    });

    it('names who reacted in the clear on an encrypted message', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'message', { jid: PAVEL, message: { encryption: 'omemo', content: { type: 'text', body: 'sealed' } } });
        await rig.tell('mock', 'peerReacts', { jid: PAVEL, who: PAVEL, emoji: '\u{1f525}', unsealed: 1 });
        expect(rig.seen('message', 'Reactions').at(-1)).toMatchObject({ jid: PAVEL, reactions: { '\u{1f525}': { reactors: [PAVEL], mine: false, unsealed: [PAVEL] } } });
    });

    it('refuses the sync store\'s next publish once', async () => {
        rig = await mockRig();
        await rig.tell('mock', 'syncRefused', {});
        await rig.call('sync', 'set', { acc, ns: 'shelf', key: 'a', value: '1' });
        await rig.call('sync', 'set', { acc, ns: 'shelf', key: 'b', value: '1' });
        await rig.after(30);
        expect(rig.seen('sync', 'Failed')).toEqual([{ acc, reason: 'resource-constraint' }]);
    });

    it("tells a secret chat's screenshot, with its notice row", async () => {
        rig = await mockRig();
        await rig.tell('mock', 'mtprotoScreenshot', {});
        const [shot] = rig.seen('mtproto', 'Screenshot');
        expect(shot).toMatchObject({ acc, chat: SECRET_CHAT });
        expect(rig.seen('message', 'New').at(-1)).toMatchObject({ jid: SECRET_CHAT, message: expect.objectContaining({ content: { type: 'mtproto_screenshot', by: 'peer' } }) });
    });

    it("verifies a device link's devices for each other, on either side", async () => {
        rig = await mockRig();
        const link = await rig.call<{ uri: string }>('account', 'link_device', { acc });
        const other = await rig.call<string>('account', 'add_from_uri', { uri: link.uri.replace(`xmpp:${acc}`, 'xmpp:bob@another.im') });
        await rig.tell('account', 'enable', { acc: other });
        await rig.after(800);
        expect(rig.seen('omemo', 'LinkVerified')).toEqual([expect.objectContaining({ acc: other, role: 'scanned' })]);
        await rig.tell('mock', 'linkScanned', {});
        await rig.tell('mock', 'linkScanned', { fail: 1 });
        expect(rig.seen('omemo', 'LinkVerified').at(-1)).toMatchObject({ acc, role: 'shown' });
        expect(rig.seen('omemo', 'LinkVerifyFailed')).toEqual([expect.objectContaining({ acc, reason: 'key_mismatch', role: 'shown' })]);
    });
});
