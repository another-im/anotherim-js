// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { drafts } from '../src/state/drafts.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * A reply begun on a message that then goes (UI audit K96, #253): retracted
 * by its author, moderated in a room, deleted on this device, expired, or the
 * chat's history cleared. The banner over the field must not keep naming a
 * message that is gone, nor send a reply to it; the words typed stay, as a
 * plain draft (the owner's never-lose-a-draft rule).
 */

const ANN = 'ann@another.im';
const REED = 'reed@example.net';
const OTHER = 'kati@another.im';

const msg = (id: string, ts: number) =>
    ({ id, is_outgoing: false, from_jid: REED, timestamp: ts, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'hi' } }) as unknown as Message;

async function replying() {
    const seeded = await seededStore({ [ANN]: [chatRow({ jid: REED }), chatRow({ jid: OTHER })] });
    const d = drafts(seeded.store);
    d.setText(ANN, REED, 'my answer');
    d.replyTo(ANN, REED, msg('p1', 1700000000000001));
    expect(d.get(ANN, REED).reply?.key).toBe('p1');
    return { ...seeded, d };
}

describe('a reply whose message goes', () => {
    it('retracted: the reply is dropped, the words stay', async () => {
        const { d, transport } = await replying();
        transport.event('message', 'Retracted', { acc: ANN, jid: REED, id: 'p1', timestamp: 1700000000000001 });
        await flush();
        expect(d.get(ANN, REED)).toMatchObject({ reply: null, text: 'my answer' });
    });

    it('moderated (a retraction with its moderator): the same', async () => {
        const { d, transport } = await replying();
        transport.event('message', 'Retracted', { acc: ANN, jid: REED, id: 'p1', timestamp: 1700000000000001, moderated_by: 'mod@another.im' });
        await flush();
        expect(d.get(ANN, REED)).toMatchObject({ reply: null, text: 'my answer' });
    });

    it('re-sent as a retracted row: the same', async () => {
        const { d, transport } = await replying();
        transport.event('message', 'Edited', { acc: ANN, jid: REED, id: 'p1', message: { ...msg('p1', 1700000000000001), retracted: true, content: null } as never });
        await flush();
        expect(d.get(ANN, REED)).toMatchObject({ reply: null, text: 'my answer' });
    });

    it('deleted on this device, expired, or the history cleared: the same', async () => {
        const gone: Array<[string, Record<string, JsonValue>]> = [
            ['Deleted', { ids: ['p1'] }],
            ['Expired', { message_id: 'p1' }],
            ['Removed', { id: 'p1' }],
            ['Cleared', {}],
        ];
        for (const [name, args] of gone) {
            const { d, transport } = await replying();
            transport.event('message', name, { acc: ANN, jid: REED, ...args });
            await flush();
            expect(d.get(ANN, REED), name).toMatchObject({ reply: null, text: 'my answer' });
        }
    });

    it("another message's going, or another chat's, leaves the reply", async () => {
        const { d, transport } = await replying();
        transport.event('message', 'Retracted', { acc: ANN, jid: REED, id: 'p2', timestamp: 1700000000000002 });
        transport.event('message', 'Deleted', { acc: ANN, jid: REED, ids: ['p2'] });
        transport.event('message', 'Cleared', { acc: ANN, jid: OTHER });
        transport.event('message', 'Edited', { acc: ANN, jid: REED, id: 'p1', message: { ...msg('p1', 1700000000000001), content: { type: 'text', body: 'hi!' } } as never });
        await flush();
        expect(d.get(ANN, REED).reply?.key).toBe('p1');
    });

    it('expired by its stanza id alone (server_id, own_id or origin_id): the same (RVK-6)', async () => {
        for (const id of ['srv-1', 'own-1', 'org-1']) {
            const seeded = await seededStore({ [ANN]: [chatRow({ jid: REED })] });
            const d = drafts(seeded.store);
            d.setText(ANN, REED, 'my answer');
            d.replyTo(ANN, REED, { ...msg('p1', 1700000000000001), server_id: 'srv-1', own_id: 'own-1', origin_id: 'org-1' } as Message);
            seeded.transport.event('message', 'Expired', { acc: ANN, jid: REED, id: 'srv-x' });
            await flush();
            expect(d.get(ANN, REED).reply?.key, id).toBe('p1');
            seeded.transport.event('message', 'Expired', { acc: ANN, jid: REED, id });
            await flush();
            expect(d.get(ANN, REED), id).toMatchObject({ reply: null, text: 'my answer' });
        }
    });
});
