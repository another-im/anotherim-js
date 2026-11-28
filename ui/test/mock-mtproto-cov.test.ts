import { afterEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT, AVATARS, TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import { MOCK_EMOJI, OFFERED_CHAT, SECRET_CHAT, SECRET_PHOTO_URL, telegramHex, MOCK_KEY_HASH } from '../src/protocol/mock/mtproto.js';

/*
 * Telegram secret chats on the mock (protocol/mock/mtproto.ts): started,
 * offered, accepted, declined, ended and forgotten, as the secret-chat page
 * and the chat menu ask, each move a <State> and the chat row with it.
 */

const acc = ACCOUNT;

let rig: MockRig;
afterEach(async () => {
    await rig.stop();
});

type Item = { jid: string; mtproto_state?: string };
const rows = () => rig.seen('chatlist', 'Item').map((e) => e.item as unknown as Item);

describe('starting one', () => {
    it('starts a chat with a contact behind a relaying gateway, requested, ready two seconds into a scripted run', async () => {
        rig = await mockRig({ autoScript: true });
        const jid = await rig.call<string>('mtproto', 'start', { acc, jid: TELEGRAM_PEER });
        expect(jid).toMatch(new RegExp(`^${TELEGRAM_PEER.replace('@', '\\+e2e-\\d+@')}$`));
        expect(rows()).toEqual([expect.objectContaining({ jid, mtproto_state: 'requested' }), expect.objectContaining({ jid, mtproto_state: 'requested' })]);
        expect(rig.seen('mtproto', 'State')).toEqual([expect.objectContaining({ chat: jid, state: 'requested', key_hash: '', emoji: [], ttl: 0 })]);
        await expect(rig.call('mtproto', 'state', { acc, chat: jid })).resolves.toMatchObject({ state: 'requested', peer_layer: 46, hex: '' });
        await expect(rig.refused('mtproto', 'fingerprint', { acc, chat: jid })).resolves.toBe('MTPROTO NOT_READY');
        await rig.after(2000);
        expect(rig.seen('mtproto', 'State').at(-1)).toMatchObject({ chat: jid, state: 'ready', emoji: MOCK_EMOJI });
        expect(rows().at(-1)).toMatchObject({ jid, mtproto_state: 'ready' });
    });

    it('stays requested while the script is off, and refuses a contact whose gateway relays none', async () => {
        rig = await mockRig();
        const jid = await rig.call<string>('mtproto', 'start', { acc, jid: TELEGRAM_PEER });
        await rig.after(5000);
        await expect(rig.call('mtproto', 'state', { acc, chat: jid })).resolves.toMatchObject({ state: 'requested' });
        await expect(rig.refused('mtproto', 'start', { acc, jid: 'reed@example.net' })).resolves.toBe(
            'MTPROTO REFUSED unsupported: the gateway does not relay Telegram secret chats',
        );
        await expect(rig.refused('mtproto', 'state', { acc, chat: 'x+e2e-1@tg.example' })).resolves.toBe('no such secret chat: x+e2e-1@tg.example');
    });
});

describe('an offer', () => {
    it('comes from Mari nine seconds into a scripted run, once', async () => {
        rig = await mockRig({ autoScript: true });
        await rig.after(400 + 9000);
        expect(rig.seen('mtproto', 'Request')).toEqual([expect.objectContaining({ acc, chat: OFFERED_CHAT, peer: TELEGRAM_PEER, name: 'Mari Kask' })]);
        await rig.call('mock', 'mtprotoOffer');
        expect(rig.seen('mtproto', 'Request')).toHaveLength(1);
    });

    it('is accepted into a ready chat, and cannot be accepted twice', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mtprotoOffer');
        expect(rows()).toEqual([expect.objectContaining({ jid: OFFERED_CHAT, mtproto_state: 'offered' })]);
        await expect(rig.call('mtproto', 'accept', { acc, chat: OFFERED_CHAT })).resolves.toBe(OFFERED_CHAT);
        expect(rows().at(-1)).toMatchObject({ jid: OFFERED_CHAT, mtproto_state: 'ready' });
        await expect(rig.refused('mtproto', 'accept', { acc, chat: OFFERED_CHAT })).resolves.toBe('MTPROTO NO_REQUEST');
    });

    it('is declined, its row gone', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mtprotoOffer');
        await expect(rig.call('mtproto', 'decline', { acc, chat: OFFERED_CHAT })).resolves.toBe('declined');
        expect(rig.seen('chatlist', 'Remove')).toEqual([{ acc, jid: OFFERED_CHAT }]);
        const list = await rig.call<Item[]>('chatlist', 'get', { acc });
        expect(list.map((c) => c.jid)).not.toContain(OFFERED_CHAT);
        await expect(rig.refused('mtproto', 'state', { acc, chat: OFFERED_CHAT })).resolves.toBe(`no such secret chat: ${OFFERED_CHAT}`);
    });

    it('is forgotten as a decline is, having no history to keep', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mtprotoOffer');
        await expect(rig.call('mtproto', 'forget', { acc, chat: OFFERED_CHAT })).resolves.toBe(OFFERED_CHAT);
        expect(rig.seen('chatlist', 'Remove')).toEqual([{ acc, jid: OFFERED_CHAT }]);
        expect(rig.seen('message', 'Cleared')).toEqual([]);
    });
});

describe('the ready chat', () => {
    it('shows its key as Telegram does, and lists itself beside the phone\'s', async () => {
        rig = await mockRig();
        const key = await rig.call<{ hex: string; emoji: string[]; key_hash: string }>('mtproto', 'fingerprint', { acc, chat: SECRET_CHAT });
        expect(key.emoji).toEqual(MOCK_EMOJI);
        expect(key.hex).toBe(telegramHex(MOCK_KEY_HASH));
        expect(key.hex.split('\n')).toHaveLength(4);
        expect(key.hex.split('\n')[0]).toMatch(/^([0-9A-F]{2} ){3}[0-9A-F]{2} {2}([0-9A-F]{2} ){3}[0-9A-F]{2}$/);
        expect(atob(key.key_hash)).toHaveLength(36);
        await expect(rig.call('mtproto', 'chats', { acc })).resolves.toEqual([
            { chat: SECRET_CHAT, peer: TELEGRAM_PEER, owner: 'desktop', mine: true, state: 'ready', direct: false },
            { chat: `${TELEGRAM_PEER.replace('@', '+e2e-77@')}`, peer: TELEGRAM_PEER, owner: 'phone', mine: false, state: 'elsewhere', direct: false },
        ]);
    });

    it('sets its timer, never below none, and tells its state again when pulled', async () => {
        rig = await mockRig();
        await expect(rig.call('mtproto', 'set_ttl', { acc, chat: SECRET_CHAT, seconds: 60 })).resolves.toBe('60');
        await expect(rig.call('mtproto', 'set_ttl', { acc, chat: SECRET_CHAT, seconds: -5 })).resolves.toBe('0');
        await expect(rig.call('mtproto', 'set_ttl', { acc, chat: SECRET_CHAT, seconds: 'x' })).resolves.toBe('0');
        expect(rig.seen('mtproto', 'State').map((s) => s.ttl)).toEqual([60, 0, 0]);
        await expect(rig.call('mtproto', 'pull', { acc, chat: SECRET_CHAT })).resolves.toBe('');
        expect(rig.seen('mtproto', 'State')).toHaveLength(4);
        await expect(rig.call('mtproto', 'rekey', { acc, chat: SECRET_CHAT })).resolves.toBe('');
    });

    it('clears its history, then ends', async () => {
        rig = await mockRig();
        await expect(rig.call('mtproto', 'clear_history', { acc, chat: SECRET_CHAT })).resolves.toBe('cleared');
        expect(rig.seen('message', 'Cleared')).toEqual([{ acc, jid: SECRET_CHAT }]);
        await expect(rig.call('message', 'history', { acc, chat: SECRET_CHAT, limit: 50 })).resolves.toEqual([]);
        await expect(rig.call('mtproto', 'end', { acc, chat: SECRET_CHAT })).resolves.toBe('ended');
        expect(rig.seen('mtproto', 'State').at(-1)).toMatchObject({ chat: SECRET_CHAT, state: 'ended', reason: 'owner', key_hash: '' });
        expect(rows().at(-1)).toMatchObject({ jid: SECRET_CHAT, mtproto_state: 'ended' });
    });

    it('is forgotten: ended, its rows gone to the archive', async () => {
        rig = await mockRig();
        await expect(rig.call('mtproto', 'forget', { acc, chat: SECRET_CHAT })).resolves.toBe(SECRET_CHAT);
        expect(rig.seen('mtproto', 'State')).toEqual([expect.objectContaining({ state: 'ended', reason: 'owner' })]);
        expect(rig.seen('message', 'Cleared')).toEqual([{ acc, jid: SECRET_CHAT }]);
        await expect(rig.call('message', 'history', { acc, chat: SECRET_CHAT, limit: 50 })).resolves.toEqual([]);
    });

    it('moves a chat whose row is gone without telling the list', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mtprotoOffer');
        await rig.call('mtproto', 'accept', { acc, chat: OFFERED_CHAT });
        // The row went (the list closed it elsewhere); the chat itself goes on.
        const before = rows().length;
        await rig.call('roster', 'remove', { acc, jid: OFFERED_CHAT });
        await rig.call('mtproto', 'pull', { acc, chat: OFFERED_CHAT });
        expect(rig.seen('mtproto', 'State').at(-1)).toMatchObject({ chat: OFFERED_CHAT, state: 'ready' });
        expect(rows()).toHaveLength(before);
    });

    it('has Mari type and the gateway nudge, in the ready chat or the one named', async () => {
        rig = await mockRig();
        await rig.call('mock', 'mtprotoTyping');
        await rig.call('mock', 'mtprotoNudge', { chat: OFFERED_CHAT });
        expect(rig.seen('mtproto', 'Typing')).toEqual([{ acc, chat: SECRET_CHAT }]);
        expect(rig.seen('mtproto', 'Nudge')).toEqual([{ acc, chat: OFFERED_CHAT }]);
    });

    it('refuses an edit or a reaction in it, and lets one through elsewhere', async () => {
        rig = await mockRig();
        const history = await rig.call<Array<{ id: string; timestamp: number; is_outgoing: boolean }>>('message', 'history', { acc, chat: SECRET_CHAT, limit: 50 });
        const mine = history.find((m) => m.is_outgoing)!;
        await expect(rig.refused('message', 'edit', { acc, chat: SECRET_CHAT, id: mine.id, body: 'x' })).resolves.toBe('MTPROTO REFUSED edit');
        await expect(rig.refused('message', 'react', { acc, chat: SECRET_CHAT, id: mine.id, emoji: '👍' })).resolves.toBe(
            'MTPROTO REFUSED reaction',
        );
        const pavel = await rig.call<Array<{ id: string; timestamp: number; is_outgoing: boolean }>>('message', 'history', { acc, chat: 'pavel@another.im', limit: 50 });
        const own = pavel.filter((m) => m.is_outgoing).at(-1)!;
        await rig.call('message', 'edit', { acc, chat: 'pavel@another.im', id: own.id, body: 'Edited here' });
        expect(rig.seen('message', 'Edited').at(-1)).toMatchObject({ jid: 'pavel@another.im' });
    });
});

describe('its files', () => {
    it('fetches a sealed file only when opened, then reads it, and refuses another scheme', async () => {
        rig = await mockRig();
        await expect(rig.refused('file', 'read', { acc, url: SECRET_PHOTO_URL })).resolves.toBe('file is not on disk');
        await expect(rig.call('file', 'download', { acc, url: SECRET_PHOTO_URL, auto: 1 })).resolves.toBe('');
        expect(rig.seen('file', 'Update')).toEqual([]);
        await expect(rig.refused('file', 'read', { acc, url: SECRET_PHOTO_URL })).resolves.toBe('file is not on disk');
        await expect(rig.call('file', 'download', { acc, url: SECRET_PHOTO_URL })).resolves.toBe('');
        expect(rig.seen('file', 'Update').map((u) => [u.state, u.loaded])).toEqual([
            ['active', 0],
            ['done', 2780],
        ]);
        await expect(rig.call('file', 'read', { acc, url: SECRET_PHOTO_URL })).resolves.toBe(AVATARS['pavel@another.im']!.data);
        await expect(rig.refused('file', 'download', { acc, url: 'https://x/a.png' })).resolves.toBe('unsupported url scheme');
    });
});
