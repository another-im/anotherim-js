import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';

/*
 * Our mood and the presence that follows it (protocol/mock/mood.ts), and
 * muting, drafts and blocking (protocol/mock/quiet.ts), as the presence
 * sheet, the chat menu and the composer drive them on the mock.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

describe('the one status (libtacky 1.1.7 status module)', () => {
    it('sets ours as the mood, said as status <Changed> with the emoji apart, and clears it', async () => {
        await rig.call('status', 'set', { acc, emoji: '🌴', text: 'On vacation' });
        expect(rig.seen('status', 'Changed').at(-1)).toEqual({ acc, jid: acc, emoji: '🌴', text: 'On vacation', source: 'pep', expires: 0 });
        await expect(rig.call('presence', 'own', { acc })).resolves.toMatchObject({ status: '🌴 On vacation', follow_mood: true });
        await expect(rig.call('status', 'get', { acc, jid: acc })).resolves.toMatchObject({ emoji: '🌴', text: 'On vacation', source: 'pep' });
        await rig.call('status', 'clear', { acc });
        expect(rig.seen('status', 'Changed').at(-1)).toMatchObject({ emoji: '', text: '', source: '' });
        await expect(rig.call('status', 'set', { acc })).rejects.toBeTruthy();
    });

    it("reads a contact's device status where they have no mood", async () => {
        await expect(rig.call('status', 'get', { acc, jid: PAVEL })).resolves.toMatchObject({ emoji: '', text: 'On the bus', source: 'presence' });
        await expect(rig.call('status', 'get', { acc, jid: 'mira@example.org' })).resolves.toMatchObject({ text: '', source: '' });
    });

    it("changes Pavel's devices for the smoke's status line screens, saying presence and status <Changed>", async () => {
        await rig.call('mock', 'devices', { resource: '*', show: 'dnd', status: '' });
        expect(rig.seen('presence', 'Changed').at(-1)).toEqual({ acc, jid: PAVEL, show: 'dnd', status: '' });
        expect(rig.seen('status', 'Changed').at(-1)).toMatchObject({ acc, jid: PAVEL, text: '', source: '' });
        const all = (await rig.call('presence', 'resources', { acc, jid: PAVEL })) as Record<string, { show: string; status: string }>;
        expect(Object.values(all).every((d) => d.show === 'dnd' && d.status === '')).toBe(true);
        await rig.call('mock', 'devices', { resource: 'another.im.xac1wFQW-x', status: 'Long words' });
        expect(rig.seen('status', 'Changed').at(-1)).toMatchObject({ jid: PAVEL, text: 'Long words', source: 'presence' });
        const one = (await rig.call('presence', 'resources', { acc, jid: PAVEL })) as Record<string, { show: string; status: string }>;
        expect(one['another.im.xac1wFQW-x']).toMatchObject({ show: 'dnd', status: 'Long words' });
        expect(one.desk).toMatchObject({ show: 'dnd', status: '' });
    });
});

describe('our mood', () => {
    it('is published once, our presence\'s status following it, and taken back', async () => {
        await expect(rig.call('mood', 'get', { acc, jid: acc })).resolves.toEqual({ jid: acc, mood: '', text: '', received: 0 });
        await rig.call('mood', 'set', { acc, mood: 'happy', text: ' Writing ' });
        await rig.call('mood', 'set', { acc, mood: 'happy', text: 'Writing' });
        expect(rig.seen('mood', 'Changed')).toEqual([{ acc, jid: acc, mood: 'happy', text: 'Writing', received: expect.any(Number) }]);
        expect(rig.seen('presence', 'Own')).toEqual([expect.objectContaining({ status: 'Writing', follow_mood: true, explicit_status: '' })]);
        await expect(rig.call('mood', 'get', { acc, jid: acc.toUpperCase() })).resolves.toMatchObject({ mood: 'happy', text: 'Writing' });
        await expect(rig.call('mood', 'list', { acc })).resolves.toEqual([expect.objectContaining({ jid: acc, mood: 'happy' })]);

        await rig.call('mood', 'clear', { acc });
        expect(rig.seen('mood', 'Changed').at(-1)).toEqual({ acc, jid: acc, mood: '', text: '', received: 0 });
        expect(rig.seen('presence', 'Own').at(-1)).toMatchObject({ status: '' });
        await expect(rig.call('mood', 'list', { acc })).resolves.toEqual([]);
    });

    it('says a mood with no text in words, and a text with no mood as itself', async () => {
        await rig.call('mood', 'set', { acc, mood: 'in_love' });
        await expect(rig.call('presence', 'own', { acc })).resolves.toMatchObject({ status: 'in love', follow_mood: true });
        await rig.call('mood', 'set', { acc, text: 'Out' });
        expect(rig.seen('mood', 'Changed').at(-1)).toMatchObject({ mood: 'undefined', text: 'Out' });
        await expect(rig.call('presence', 'own', { acc })).resolves.toMatchObject({ status: 'Out' });
    });

    it('refuses a mood with neither a value nor words', async () => {
        await expect(rig.refused('mood', 'set', { acc, mood: ' ', text: '' })).resolves.toBe(
            'mood set: give -mood, -text or both (`mood clear` takes a mood back)',
        );
    });
});

describe('our presence', () => {
    it('stops following the mood when a status is given, and follows it again when told', async () => {
        await rig.call('mood', 'set', { acc, mood: 'happy', text: 'Mood words' });
        await rig.call('presence', 'set', { acc, show: 'away', status: 'At lunch' });
        expect(rig.seen('presence', 'Own').at(-1)).toMatchObject({ show: 'away', status: 'At lunch', follow_mood: false, explicit_status: 'At lunch' });
        // Not following: a new mood says nothing of our presence.
        const owns = rig.seen('presence', 'Own').length;
        await rig.call('mood', 'set', { acc, mood: 'sad' });
        expect(rig.seen('presence', 'Own')).toHaveLength(owns);
        await expect(rig.call('presence', 'own', { acc })).resolves.toMatchObject({ show: 'away', status: 'At lunch', follow_mood: false });

        await rig.call('presence', 'set', { acc, follow_mood: 1 });
        expect(rig.seen('presence', 'Own').at(-1)).toMatchObject({ show: 'available', status: 'sad', follow_mood: true, explicit_status: 'At lunch' });
        await rig.call('presence', 'set', { acc, show: '', status: 'Kept', follow_mood: true });
        expect(rig.seen('presence', 'Own').at(-1)).toMatchObject({ show: 'available', status: 'sad', follow_mood: true, explicit_status: 'Kept' });
        await rig.call('presence', 'set', { acc, status: null });
        expect(rig.seen('presence', 'Own').at(-1)).toMatchObject({ status: '', follow_mood: false, explicit_status: '' });
    });
});

describe('muting', () => {
    type Item = { jid: string; muted?: number; muted_until?: string; draft?: string; draft_ts?: string };
    const last = () => rig.seen('chatlist', 'Item').at(-1)!.item as unknown as Item;

    it('mutes a chat for good or for a while, unmutes it, and leaves a chat it does not have', async () => {
        await rig.call('chats', 'mute', { acc, jid: PAVEL });
        expect(last()).toMatchObject({ jid: PAVEL, muted: 1, muted_until: 'never' });
        await rig.call('chats', 'mute', { acc, jid: PAVEL, until: 'never' });
        expect(last().muted_until).toBe('never');
        const before = Date.now();
        await rig.call('chats', 'mute', { acc, jid: PAVEL, until: 3600 });
        expect(Date.parse(last().muted_until!)).toBe(before + 3_600_000);
        await rig.call('chats', 'unmute', { acc, jid: PAVEL });
        expect(last()).toMatchObject({ muted: 0, muted_until: '' });
        const n = rig.seen('chatlist', 'Item').length;
        await rig.call('chats', 'mute', { acc, jid: 'x@y' });
        await rig.call('chats', 'unmute', { acc, jid: 'x@y' });
        expect(rig.seen('chatlist', 'Item')).toHaveLength(n);
    });

    it('keeps a draft in the sync store (mock/sync.ts), told as <Changed>, paged in key order, a delete a tombstone', async () => {
        await rig.call('sync', 'set', { acc, ns: 'shared', key: `draft/${PAVEL}`, value: '{"text":"half a thought"}' });
        expect(rig.seen('sync', 'Changed').at(-1)).toMatchObject({ acc, ns: 'shared', key: `draft/${PAVEL}`, remote: false, deleted: false });
        await rig.call('sync', 'set', { acc, ns: 'shared', key: 'draft/a@b', value: '{"text":"x"}' });
        const page = (await rig.call('sync', 'list', { acc, ns: 'shared', prefix: 'draft/', max: 1 })) as { entries: Array<{ key: string }>; more: boolean; last: string };
        expect(page.entries.map((e) => e.key)).toEqual(['draft/a@b']);
        expect(page.more).toBe(true);
        const next = (await rig.call('sync', 'list', { acc, ns: 'shared', prefix: 'draft/', after: page.last })) as { entries: Array<{ key: string }>; more: boolean };
        expect(next.entries.map((e) => e.key)).toEqual([`draft/${PAVEL}`]);
        await rig.call('sync', 'delete', { acc, ns: 'shared', key: `draft/${PAVEL}` });
        await expect(rig.call('sync', 'get', { acc, ns: 'shared', key: `draft/${PAVEL}` })).resolves.toMatchObject({ exists: false, deleted: true });
        await expect(rig.call('sync', 'set', { acc, ns: 'tacky', key: 'x', value: '' })).rejects.toThrow('bad namespace');
    });
});

describe('blocking', () => {
    it('blocks a list or a spaced string, unblocks some and then all, each change told whole', async () => {
        await expect(rig.call('blocking', 'supported', { acc })).resolves.toBe(1);
        await rig.call('blocking', 'block', { acc, jid: ['spam@x', 'troll@y'] });
        await rig.call('blocking', 'block', { acc, jid: 'bot@z  other@w' });
        await rig.call('blocking', 'block', { acc });
        await expect(rig.call('blocking', 'list', { acc })).resolves.toEqual(['spam@x', 'troll@y', 'bot@z', 'other@w']);
        await rig.call('blocking', 'unblock', { acc, jid: 'troll@y' });
        await rig.call('blocking', 'unblock', { acc, jid: ['bot@z'] });
        expect(rig.seen('blocking', 'Changed').map((c) => c.list)).toEqual([
            ['spam@x', 'troll@y'],
            ['spam@x', 'troll@y', 'bot@z', 'other@w'],
            ['spam@x', 'troll@y', 'bot@z', 'other@w'],
            ['spam@x', 'bot@z', 'other@w'],
            ['spam@x', 'other@w'],
        ]);
        await rig.call('blocking', 'unblock_all', { acc });
        expect(rig.seen('blocking', 'Changed').at(-1)).toEqual({ acc, list: [] });
        await expect(rig.call('blocking', 'list', { acc })).resolves.toEqual([]);
    });
});
