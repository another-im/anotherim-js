// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Drafts } from '../src/state/drafts.js';
import { attachDraftSync, draftSyncOf, DRAFT_SYNC_MS, stampMs } from '../src/state/draft-sync.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The PEP half of drafts (state/draft-sync.ts) at its edges: a sync timer
 * that fires once the backend has stopped (a lock, a quit, a test's end)
 * neither throws out of the timer nor forgets that the words were never
 * published; drafts from another device are taken only when newer than the
 * last local edit; and each account's rows seed their own fields.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const REED = 'reed@example.net';
const MOLE = 'mole@example.net';

async function synced(lists: Parameters<typeof seededStore>[0] = { [ANN]: [chatRow({ jid: REED }), chatRow({ jid: MOLE })] }) {
    const seeded = await seededStore(lists);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const d = new Drafts(seeded.store);
    const sync = attachDraftSync(seeded.store, d);
    return { ...seeded, d, sync };
}

afterEach(() => {
    vi.useRealTimers();
});

describe('a draft whose timer outlives the backend', () => {
    it('does not throw from the timer once the backend has stopped, and publishes on the next flush after a restart', async () => {
        const { transport, backend, d, sync } = await synced();
        d.setText(ANN, REED, 'see you at');
        await backend.stop();
        // The timer fires against a stopped backend: Backend.notify throws
        // "backend not started" there, which must not escape the timer.
        await expect(vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10)).resolves.not.toThrow();
        expect(transport.calls('chats', 'draft')).toHaveLength(0);
        // Nothing went out, so nothing counts as published.
        expect(sync.published(ANN, REED)).toBe('');
        await backend.start();
        sync.flush(ANN, REED);
        expect(transport.calls('chats', 'draft').map(([a]) => a)).toEqual([{ acc: ANN, jid: REED, text: 'see you at' }]);
        expect(sync.published(ANN, REED)).toBe('see you at');
        // And once it is out, the same words are not sent again.
        sync.flush(ANN, REED);
        expect(transport.calls('chats', 'draft')).toHaveLength(1);
    });

    it('lets flushAll run over a stopped backend, every pending chat retried later', async () => {
        const { transport, backend, d, sync } = await synced();
        d.setText(ANN, REED, 'one');
        d.setText(ANN, MOLE, 'two');
        await backend.stop();
        expect(() => sync.flushAll()).not.toThrow();
        expect([sync.published(ANN, REED), sync.published(ANN, MOLE)]).toEqual(['', '']);
        await backend.start();
        sync.flush(ANN, REED);
        sync.flush(ANN, MOLE);
        expect(transport.calls('chats', 'draft').map(([a]) => a.text)).toEqual(['one', 'two']);
    });
});

describe("another device's draft", () => {
    it('is applied when stamped after the last local edit, and dropped when stamped before it', async () => {
        const { transport, d, sync } = await synced();
        d.setText(ANN, MOLE, 'mine');
        const edited = Date.now();
        transport.event('chats', 'Draft', { acc: ANN, jid: MOLE, text: 'older', ts: new Date(edited - 60_000).toISOString() });
        expect(d.get(ANN, MOLE).text).toBe('mine');
        transport.event('chats', '<Draft>', { acc: ANN, jid: MOLE, text: 'newer', ts: new Date(edited + 60_000).toISOString() });
        expect(d.get(ANN, MOLE).text).toBe('newer');
        // Applied words count as published: the pending timer does not echo them back.
        expect(sync.published(ANN, MOLE)).toBe('newer');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(transport.calls('chats', 'draft')).toHaveLength(0);
    });

    it('is applied to the account it names, the same JID on the other account untouched', async () => {
        const { transport, d } = await synced({ [ANN]: [chatRow({ jid: REED })], [WORK]: [chatRow({ jid: REED })] });
        transport.event('chats', 'Draft', { acc: WORK, jid: REED, text: 'from the laptop', ts: '1700000000' });
        expect(d.get(WORK, REED).text).toBe('from the laptop');
        expect(d.get(ANN, REED).text).toBe('');
    });

    it('arrives on a list <Item> as well, a row with no draft field changing nothing', async () => {
        const { transport, d } = await synced();
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: REED, draft: 'via the row', draft_ts: '1700000000000' }) as never });
        expect(d.get(ANN, REED).text).toBe('via the row');
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: REED }) as never });
        expect(d.get(ANN, REED).text).toBe('via the row');
    });

    it('ignores a draft event that names no account or no chat', async () => {
        const { transport, d } = await synced();
        transport.event('chats', 'Draft', { jid: REED, text: 'x' });
        transport.event('chats', 'Draft', { acc: ANN, text: 'x' });
        expect(d.get(ANN, REED).text).toBe('');
    });
});

describe('the rows of several accounts', () => {
    it("seed each account's field from its own row's draft", async () => {
        const { d } = await synced({
            [ANN]: [chatRow({ jid: REED, draft: 'for ann', draft_ts: '1700000000' })],
            [WORK]: [chatRow({ jid: REED, draft: 'for work', draft_ts: '1700000000' })],
        });
        await flush();
        expect([d.get(ANN, REED).text, d.get(WORK, REED).text]).toEqual(['for ann', 'for work']);
    });

    it('attach once per Drafts, and are found again by it', async () => {
        const { store, d, sync } = await synced();
        expect(attachDraftSync(store, d)).toBe(sync);
        expect(draftSyncOf(d)).toBe(sync);
        expect(draftSyncOf(new Drafts(store))).toBeUndefined();
    });
});

describe('stampMs', () => {
    it('reads RFC 3339, seconds and milliseconds since the epoch, and 0 for anything else', () => {
        expect(stampMs('2023-11-14T22:13:20Z')).toBe(1_700_000_000_000);
        expect(stampMs('1700000000')).toBe(1_700_000_000_000);
        expect(stampMs('1700000000.5')).toBe(1_700_000_000_500);
        expect(stampMs('1700000000000')).toBe(1_700_000_000_000);
        expect(stampMs('')).toBe(0);
        expect(stampMs('yesterday')).toBe(0);
    });
});
