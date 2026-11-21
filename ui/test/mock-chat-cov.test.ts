import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';

/*
 * The chat page's methods on the mock (protocol/mock/chat.ts) the other
 * suites leave: a jump to the message a reply quotes, reactions toggled, a
 * failed row sent again, and the console's typing notice.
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

const history = (chat = PAVEL) => rig.call<Message[]>('message', 'history', { acc, chat, limit: 200 });

describe('a reply\'s quote', () => {
    it('jumps to the quoted message, anchored on it, and finds nothing for an id it does not have', async () => {
        const rows = await history();
        const quoted = rows.find((m) => m.own_id === 'oid-starting')!;
        const page = await rig.call<{ messages: Message[]; anchor: number; bounded_before: boolean; bounded_after: boolean }>('message', 'goto_reply', {
            acc,
            chat: PAVEL,
            reply_id: 'oid-starting',
            limit: 2,
        });
        expect(page.anchor).toBe(quoted.timestamp);
        expect(page.messages).toHaveLength(2);
        expect(page.messages.map((m) => m.timestamp)).toContain(quoted.timestamp);
        await expect(rig.call('message', 'goto_reply', { acc, chat: PAVEL, reply_id: 'nope' })).resolves.toEqual({ messages: [], anchor: '' });
    });
});

describe('reactions', () => {
    it('adds ours to a message, and takes it back, the emoji gone with nobody left on it', async () => {
        const target = (await history()).find((m) => !m.is_outgoing && !Object.keys(m.reactions ?? {}).length)!;
        const ts = target.timestamp;
        // By its id, as libtacky 1.2 names a row; the event carries it back.
        await rig.call('message', 'react', { acc, chat: PAVEL, id: target.id!, emoji: '👍' });
        expect(rig.seen('message', 'Reactions').at(-1)).toEqual({ acc, jid: PAVEL, timestamp: ts, id: target.id, reactions: { '👍': { reactors: [acc], mine: true } } });
        // A second one beside it; the first again takes it back.
        await rig.call('message', 'react', { acc, chat: PAVEL, id: target.id!, emoji: '🦆' });
        expect(Object.keys(rig.seen('message', 'Reactions').at(-1)!.reactions as object)).toEqual(['👍', '🦆']);
        await rig.call('message', 'react', { acc, chat: PAVEL, id: target.id!, emoji: '👍' });
        expect(rig.seen('message', 'Reactions').at(-1)!.reactions).toEqual({ '🦆': { reactors: [acc], mine: true } });
    });

    it('takes back the one we had put on a message before', async () => {
        const reacted = (await history()).find((m) => m.reactions?.['👍']?.mine)!;
        await rig.call('message', 'react', { acc, chat: PAVEL, id: reacted.id!, emoji: '👍' });
        expect(rig.seen('message', 'Reactions')).toEqual([{ acc, jid: PAVEL, timestamp: reacted.timestamp, id: reacted.id, reactions: {} }]);
    });

    it('refuses what is not one emoji, and a message it does not have (libtacky 1.3.0 names rows by -id alone)', async () => {
        const row = (await history())[0]!;
        await expect(rig.refused('message', 'react', { acc, chat: PAVEL, id: row.id!, emoji: 'ok' })).resolves.toBe('react: "ok" is not one emoji');
        await expect(rig.refused('message', 'react', { acc, chat: PAVEL, id: 'nope', emoji: '👍' })).resolves.toBe('no message with id nope');
        await expect(rig.refused('message', 'react', { acc, chat: PAVEL, timestamp: row.timestamp, emoji: '👍' })).resolves.toMatch(/-timestamp was removed/);
        expect(rig.seen('message', 'Reactions')).toEqual([]);
    });
});

describe('a failed row sent again', () => {
    it('goes pending at once and is confirmed a moment later, by resend or by a retried upload', async () => {
        const [a, b] = (await history()).filter((m) => m.is_outgoing).slice(-2);
        await rig.call('message', 'resend', { acc, chat: PAVEL, id: a!.id! });
        await rig.call('message', 'retry_upload', { acc, chat: PAVEL, id: b!.id! });
        expect(rig.seen('message', 'Status')).toEqual([
            { acc, jid: PAVEL, timestamp: a!.timestamp, id: a!.id, server_status: 'pending', fail_reason: '' },
            { acc, jid: PAVEL, timestamp: b!.timestamp, id: b!.id, server_status: 'pending', fail_reason: '' },
        ]);
        expect(rig.seen('message', 'Confirmed')).toEqual([]);
        await rig.after(400);
        expect(rig.seen('message', 'Confirmed').map((c) => c.timestamp)).toEqual([a!.timestamp, b!.timestamp]);
        expect((await history()).find((m) => m.timestamp === a!.timestamp)!.server_status).toBe('');
        await expect(rig.refused('message', 'resend', { acc, chat: PAVEL, id: 'nope' })).resolves.toBe('no message with id nope');
    });
});

describe('a forward', () => {
    it('stores the copy in the target with the author\'s roster name, and tells the target\'s row', async () => {
        const theirs = (await history()).find((m) => !m.is_outgoing)!;
        await rig.call('message', 'forward', { acc, chat: PAVEL, id: theirs.id!, to: 'mira@example.org' });
        const [n] = rig.seen('message', 'New');
        expect(n).toMatchObject({
            jid: 'mira@example.org',
            message: { is_outgoing: true, forward_author: 'Pavel', forward_from: PAVEL, forward_date: Math.floor(theirs.timestamp / 1_000_000), content: theirs.content },
        });
        expect(rig.seen('chatlist', 'Item')).toEqual([{ acc, item: expect.objectContaining({ jid: 'mira@example.org', closed: false }) }]);
        const copy = (await history('mira@example.org')).at(-1)!;
        expect(copy.forward_author).toBe('Pavel');
    });

    it('names us by our address for our own message, and leaves the list be for a chat not in it', async () => {
        const ours = (await history()).find((m) => m.is_outgoing)!;
        await rig.call('message', 'forward', { acc, chat: PAVEL, id: ours.id!, to: 'new@example.org' });
        expect(rig.seen('message', 'New')[0]).toMatchObject({ jid: 'new@example.org', message: { forward_author: acc, forward_from: acc } });
        expect(rig.seen('chatlist', 'Item')).toEqual([]);
        await rig.call('message', 'forward', { acc, chat: PAVEL, id: ours.id! });
        await expect(rig.refused('message', 'forward', { acc, chat: PAVEL, id: 'nope', to: 'mira@example.org' })).resolves.toBe('no message with id nope');
        expect(rig.seen('message', 'New')).toHaveLength(1);
    });

    it('forwards a forward under its original author and date, not the forwarder', async () => {
        const theirs = (await history()).find((m) => !m.is_outgoing)!;
        await rig.call('message', 'forward', { acc, chat: PAVEL, id: theirs.id!, to: 'mira@example.org' });
        const first = (await history('mira@example.org')).at(-1)!;
        await rig.call('message', 'forward', { acc, chat: 'mira@example.org', id: first.id!, to: 'new@example.org' });
        expect(rig.seen('message', 'New')[1]).toMatchObject({
            jid: 'new@example.org',
            message: { forward_author: 'Pavel', forward_from: PAVEL, forward_date: Math.floor(theirs.timestamp / 1_000_000) },
        });
    });

    it('names a room\'s occupant by their nick in the room\'s messages', async () => {
        await expect(rig.call('author', 'get', { acc, chat: 'tacky@conference.another.im' })).resolves.toMatchObject({
            'tacky@conference.another.im/reed': 'reed',
        });
    });
});

describe('the console\'s typing notice', () => {
    it('says someone is typing in a chat, or an occupant in a room, as tacky\'s <ChatState> does', async () => {
        await rig.tell('mock', 'chatState', { jid: PAVEL });
        await rig.tell('mock', 'chatState', { acc: 'bob@another.im', jid: 'tacky@conference.another.im', nick: 'mira', state: 'paused' });
        expect(rig.seen('message', 'ChatState')).toEqual([
            { acc, jid: PAVEL, state: 'composing' },
            { acc: 'bob@another.im', jid: 'tacky@conference.another.im', state: 'paused', nick: 'mira' },
        ]);
    });
});
