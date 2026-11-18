// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Drafts } from '../src/state/drafts.js';
import type { Message } from '../src/protocol/model.js';
import { attachDraftSync, DRAFT_SYNC_MS, stampMs } from '../src/state/draft-sync.js';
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
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('mine');
        transport.event('chats', '<Draft>', { acc: ANN, jid: MOLE, text: 'newer', ts: new Date(edited + 60_000).toISOString() });
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('newer');
        // Applied words count as published: the pending timer does not echo them back.
        expect(sync.published(ANN, MOLE)).toBe('newer');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(transport.calls('chats', 'draft')).toHaveLength(0);
    });

    it('is applied to the account it names, the same JID on the other account untouched', async () => {
        const { transport, d } = await synced({ [ANN]: [chatRow({ jid: REED })], [WORK]: [chatRow({ jid: REED })] });
        transport.event('chats', 'Draft', { acc: WORK, jid: REED, text: 'from the laptop', ts: '1700000000' });
        await heard();
        expect(d.get(WORK, REED).text).toBe('from the laptop');
        expect(d.get(ANN, REED).text).toBe('');
    });

    it('arrives on a list <Item> as well, a row with no draft field changing nothing', async () => {
        const { transport, d } = await synced();
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: REED, draft: 'via the row', draft_ts: '1700000000000' }) as never });
        await heard();
        expect(d.get(ANN, REED).text).toBe('via the row');
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: REED }) as never });
        await heard();
        expect(d.get(ANN, REED).text).toBe('via the row');
    });

    it("keeps newer words typed here over another device's older draft stamped in microseconds, as libtacky stamps it", async () => {
        const { transport, d } = await synced();
        d.setText(ANN, MOLE, 'mine');
        const edited = Date.now();
        transport.event('chats', 'Draft', { acc: ANN, jid: MOLE, text: 'older', ts: String((edited - 60_000) * 1000) });
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('mine');
        transport.event('chats', 'Draft', { acc: ANN, jid: MOLE, text: 'newer', ts: String((edited + 60_000) * 1000) });
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('newer');
    });

    it('applies only the newest of a run of drafts for one chat, in one redraw, and never an older one after it', async () => {
        // The user, 2026-10-21: "even drafts being synced, however we
        // interested only in last drafts".
        const { transport, d } = await synced();
        let told = 0;
        d.subscribe(() => void told++);
        const at = (min: number) => new Date(Date.UTC(2026, 9, 21, 12, min)).toISOString();
        transport.event('chats', 'Draft', { acc: ANN, jid: REED, text: 'one', ts: at(1) });
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: REED, draft: 'one', draft_ts: at(1) }) as never });
        transport.event('chats', 'Draft', { acc: ANN, jid: REED, text: 'three', ts: at(3) });
        transport.event('chats', 'Draft', { acc: ANN, jid: REED, text: 'two', ts: at(2) });
        transport.event('chats', 'Draft', { acc: ANN, jid: MOLE, text: 'mole', ts: at(2) });
        expect(d.get(ANN, REED).text).toBe('');
        await heard();
        expect(d.get(ANN, REED).text).toBe('three');
        expect(d.get(ANN, MOLE).text).toBe('mole');
        expect(told).toBe(1);
        // An older one heard in a later batch is stale.
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: REED, draft: 'two', draft_ts: at(2) }) as never });
        await heard();
        expect(d.get(ANN, REED).text).toBe('three');
        // A retraction carries no stamp and still takes the words away.
        transport.event('chats', 'Draft', { acc: ANN, jid: REED, text: '', ts: '0' });
        await heard();
        expect(d.get(ANN, REED).text).toBe('');
    });

    it('ignores a draft event that names no account or no chat', async () => {
        const { transport, d } = await synced();
        transport.event('chats', 'Draft', { jid: REED, text: 'x' });
        transport.event('chats', 'Draft', { acc: ANN, text: 'x' });
        expect(d.get(ANN, REED).text).toBe('');
    });
});

/** The batch another device's drafts gather in (draft-sync.ts #heard): a microtask under test. */
const heard = () => Promise.resolve();

describe('the rows of several accounts', () => {
    it("seed each account's field from its own row's draft", async () => {
        const { d } = await synced({
            [ANN]: [chatRow({ jid: REED, draft: 'for ann', draft_ts: '1700000000' })],
            [WORK]: [chatRow({ jid: REED, draft: 'for work', draft_ts: '1700000000' })],
        });
        await flush();
        expect([d.get(ANN, REED).text, d.get(WORK, REED).text]).toEqual(['for ann', 'for work']);
    });

    it('attach once per Drafts', async () => {
        const { store, d, sync } = await synced();
        expect(attachDraftSync(store, d)).toBe(sync);
        expect(attachDraftSync(store, new Drafts(store))).not.toBe(sync);
    });
});

describe('stampMs', () => {
    it('reads RFC 3339, seconds and milliseconds since the epoch, and 0 for anything else', () => {
        expect(stampMs('2023-11-14T22:13:20Z')).toBe(1_700_000_000_000);
        expect(stampMs('1700000000')).toBe(1_700_000_000_000);
        expect(stampMs('1700000000.5')).toBe(1_700_000_000_500);
        expect(stampMs('1700000000000')).toBe(1_700_000_000_000);
        // libtacky's own: microseconds (chatsync.tcl, pte_seal stampOf).
        expect(stampMs('1700000000000123')).toBeCloseTo(1_700_000_000_000.123, 3);
        expect(stampMs('')).toBe(0);
        expect(stampMs('yesterday')).toBe(0);
    });
});

describe('a secret chat (U1-1, U1-5)', () => {
    // The user, 2026-11-02 ("Keep, local only"): a secret chat's draft is
    // handed to libtacky's `chats draft` like any chat's; libtacky saves it
    // on this device and never publishes it (chatsync.tcl, `Secret`).
    it("hands an OTR or MTProto chat's draft to libtacky, which keeps it on this device", async () => {
        const OTR = `${REED}/phone`;
        const TG = `${MOLE}/mtproto-1`;
        const { transport, d, sync } = await synced({
            [ANN]: [chatRow({ jid: REED }), chatRow({ jid: OTR, kind: 'secret', peer: REED }), chatRow({ jid: TG, kind: 'mtproto' })],
        });
        d.setText(ANN, OTR, 'quiet words');
        d.setText(ANN, TG, 'other words');
        sync.flushAll();
        expect(transport.calls('chats', 'draft').map(([a]) => a)).toEqual([
            { acc: ANN, jid: OTR, text: 'quiet words' },
            { acc: ANN, jid: TG, text: 'other words' },
        ]);
    });
});

describe('an edit (r14: the edited words stayed in the field)', () => {
    // The tester, 0.8.11: "after editing a message, with some chance the
    // text being edited also stays in the input field". A pause of
    // DRAFT_SYNC_MS in an edit published the edited words as the chat's
    // draft; the edit's Send gave the field back its stash and published
    // nothing, so libtacky's echo or the row's copy of that draft, newer
    // than the last keystroke, put the edited words back.
    const own = { id: 'm1', is_outgoing: true, from_jid: ANN, timestamp: 1, content: { type: 'text', body: 'helo' } } as unknown as Message;

    it('never publishes the edited words, not on a pause, a blur or the Send, and the field is empty after it', async () => {
        const { transport, d, sync } = await synced();
        d.edit(ANN, REED, own);
        d.setText(ANN, REED, 'hello');
        // The pause that published them, and the window losing focus.
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        sync.flushAll();
        d.send(ANN, REED);
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        sync.flush(ANN, REED);
        expect(transport.calls('chats', 'draft')).toHaveLength(0);
        expect(sync.published(ANN, REED)).toBe('');
        expect(d.get(ANN, REED)).toMatchObject({ editing: '', text: '' });
    });

    it('keeps the draft it displaced as the one published, and gives it back after the Send', async () => {
        const { transport, d, sync } = await synced();
        d.setText(ANN, REED, 'half a thought');
        sync.flush(ANN, REED);
        d.edit(ANN, REED, own);
        d.setText(ANN, REED, 'hello');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(transport.calls('chats', 'draft').map(([a]) => a.text)).toEqual(['half a thought']);
        d.send(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('half a thought');
    });

    it("takes another device's draft heard during the edit as what the edit gives back, the edit's words untouched", async () => {
        const { transport, d } = await synced();
        d.edit(ANN, REED, own);
        transport.event('chats', 'Draft', { acc: ANN, jid: REED, text: 'from the phone', ts: String((Date.now() + 60_000) * 1000) });
        await heard();
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'helo' });
        d.cancelEdit(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('from the phone');
    });
});
