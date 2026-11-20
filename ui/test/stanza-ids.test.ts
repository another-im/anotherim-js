import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { messageBody, type Message } from '../src/protocol/model.js';

/*
 * libtacky 1.2.26 (the protocol audit, PA1): a message's stanza id and
 * origin-id are random UUIDs (RFC 9562 v4, XEP-0359), no longer the send's
 * microsecond clock, and a reply of ours says its body holds no quote
 * (`reply_fallback`). The mock says the same, so nothing in the page can
 * lean on an id that reads as a stamp, and the reply's own words stand.
 */

const acc = ACCOUNT;
const PAVEL = 'pavel@another.im';
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let rig: MockRig;
beforeEach(async () => {
    rig = await mockRig();
});
afterEach(async () => {
    await rig.stop();
});

const history = (chat = PAVEL) => rig.call<Message[]>('message', 'history', { acc, chat, limit: 200 });

describe('our sends', () => {
    it('go out under a UUID v4 that says nothing of their stamp, a new one each', async () => {
        await rig.call('message', 'send', { acc, chat: PAVEL, body: 'one' });
        await rig.call('message', 'send', { acc, chat: PAVEL, body: 'two' });
        const mine = (await history()).filter((m) => m.is_outgoing && (m.content?.type === 'text' ? ['one', 'two'].includes(m.content.body ?? '') : false));
        expect(mine).toHaveLength(2);
        for (const m of mine) {
            expect(m.own_id).toMatch(UUID4);
            expect(m.own_id).not.toContain(String(m.timestamp));
        }
        expect(mine[0]!.own_id).not.toBe(mine[1]!.own_id);
    });

    it("a reply says its body holds no quote, so a line of ours starting with '>' is kept", async () => {
        const target = (await history()).find((m) => !m.is_outgoing && m.id)!;
        await rig.call('message', 'send', { acc, chat: PAVEL, body: '> as I said\nyes', reply_to_id: target.id });
        const reply = (await history()).filter((m) => m.is_outgoing).at(-1)!;
        expect(reply.reply_fallback).toBe(true);
        expect(messageBody(reply)).toBe('> as I said\nyes');
    });
});
