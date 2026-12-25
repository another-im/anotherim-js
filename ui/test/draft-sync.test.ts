// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Drafts } from '../src/state/drafts.js';
import type { Message } from '../src/protocol/model.js';
import { attachDraftSync, DRAFT_SYNC_MS, SECRET_DRAFTS, stampMs } from '../src/state/draft-sync.js';
import { DECIDE_MS, omemoChats } from '../src/state/omemo-chat.js';
import { flush, type FakeTransport } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/** Another device's draft for `jid` of `acc`, stamped `ms` (a sync <Changed> remote, stamped in microseconds); '' deletes it. */
function remoteDraft(transport: FakeTransport, acc: string | undefined, jid: string | undefined, text: string, ms = Date.now()): void {
    transport.event('sync', 'Changed', {
        ...(acc ? { acc } : {}),
        ns: 'shared',
        key: jid === undefined ? '' : `draft/${jid}`,
        value: text ? JSON.stringify({ text }) : '',
        deleted: !text,
        ts: ms * 1000,
        remote: true,
    });
}

/** What went to the sync store: [acc, key, text] ('' for a delete). */
function written(transport: FakeTransport): Array<[string, string, string]> {
    const sets = transport.calls('sync', 'set').map(([a]) => [String(a.acc), String(a.key), String((JSON.parse(String(a.value)) as { text: string }).text)] as [string, string, string]);
    return sets;
}

/*
 * The synced half of drafts (state/draft-sync.ts) at its edges: a sync timer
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
        // Refused by the stopped backend: nothing counts as written.
        await flush();
        expect(sync.published(ANN, REED)).toBe('');
        await backend.start();
        sync.flush(ANN, REED);
        expect(written(transport)).toEqual([[ANN, `draft/${REED}`, 'see you at']]);
        expect(sync.published(ANN, REED)).toBe('see you at');
        // And once it is out, the same words are not sent again.
        sync.flush(ANN, REED);
        expect(transport.calls('sync', 'set')).toHaveLength(1);
    });

    it('lets flushAll run over a stopped backend, every pending chat retried later', async () => {
        const { transport, backend, d, sync } = await synced();
        d.setText(ANN, REED, 'one');
        d.setText(ANN, MOLE, 'two');
        await backend.stop();
        expect(() => sync.flushAll()).not.toThrow();
        await flush();
        expect([sync.published(ANN, REED), sync.published(ANN, MOLE)]).toEqual(['', '']);
        await backend.start();
        sync.flush(ANN, REED);
        sync.flush(ANN, MOLE);
        expect(written(transport).map((w) => w[2])).toEqual(['one', 'two']);
    });
});

describe('a first line that waits for what its chat is (state/omemo-chat.ts)', () => {
    const NEW = 'mira@elsewhere.example';
    it('is the chat\'s draft until it goes, so a process that ends meanwhile loses nothing; words typed since are the draft after it', async () => {
        for (const typed of ['', 'and one more']) {
            const { transport, d, store } = await synced({ [ANN]: [chatRow({ jid: NEW })] });
            omemoChats(store);
            Object.assign(store.state, { activeAccount: ANN, openChat: NEW, messages: [] });
            d.setText(ANN, NEW, 'hello there');
            d.send(ANN, NEW);
            expect(d.get(ANN, NEW).text).toBe('');
            expect(transport.calls('message', 'send')).toEqual([]);
            expect(written(transport)).toEqual([[ANN, `draft/${NEW}`, 'hello there']]);
            if (typed) d.setText(ANN, NEW, typed);
            await vi.advanceTimersByTimeAsync(DECIDE_MS + 1);
            expect(transport.calls('message', 'send').map(([a]) => a.body)).toEqual(['hello there']);
            await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 1);
            if (typed) expect(written(transport).at(-1)).toEqual([ANN, `draft/${NEW}`, typed]);
            else expect(transport.calls('sync', 'delete').map(([a]) => a.key).concat(transport.calls('sync', 'set').slice(1).map(([a]) => a.key))).toEqual([`draft/${NEW}`]);
            vi.useRealTimers();
        }
    });
});

describe('leaving a chat for one of another account', () => {
    it('writes the words at once, under the account they were typed on', async () => {
        const { transport, store, d } = await synced({ [ANN]: [chatRow({ jid: REED })], [WORK]: [chatRow({ jid: MOLE })] });
        void store.openChat(REED, ANN);
        d.setText(ANN, REED, 'half a thought');
        void store.openChat(MOLE, WORK);
        expect(written(transport)).toEqual([[ANN, `draft/${REED}`, 'half a thought']]);
    });
});

describe("another device's draft", () => {
    it('is applied when stamped after the last local edit, and dropped when stamped before it', async () => {
        const { transport, d, sync } = await synced();
        d.setText(ANN, MOLE, 'mine');
        const edited = Date.now();
        remoteDraft(transport, ANN, MOLE, 'older', edited - 60_000);
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('mine');
        remoteDraft(transport, ANN, MOLE, 'newer', edited + 60_000);
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('newer');
        // Applied words count as published: the pending timer does not echo them back.
        expect(sync.published(ANN, MOLE)).toBe('newer');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        expect(transport.calls('sync', 'set')).toHaveLength(0);
    });

    it('is applied to the account it names, the same JID on the other account untouched', async () => {
        const { transport, d } = await synced({ [ANN]: [chatRow({ jid: REED })], [WORK]: [chatRow({ jid: REED })] });
        remoteDraft(transport, WORK, REED, 'from the laptop', 1_700_000_000_000);
        await heard();
        expect(d.get(WORK, REED).text).toBe('from the laptop');
        expect(d.get(ANN, REED).text).toBe('');
    });

    it('goes when another device deletes it', async () => {
        const { transport, d } = await synced();
        remoteDraft(transport, ANN, REED, 'via the phone', Date.now() + 1000);
        await heard();
        expect(d.get(ANN, REED).text).toBe('via the phone');
        remoteDraft(transport, ANN, REED, '', Date.now() + 2000);
        await heard();
        expect(d.get(ANN, REED).text).toBe('');
    });

    it("keeps newer words typed here over another device's older draft stamped in microseconds, as libtacky stamps it", async () => {
        const { transport, d } = await synced();
        d.setText(ANN, MOLE, 'mine');
        const edited = Date.now();
        remoteDraft(transport, ANN, MOLE, 'older', edited - 60_000);
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('mine');
        remoteDraft(transport, ANN, MOLE, 'newer', edited + 60_000);
        await heard();
        expect(d.get(ANN, MOLE).text).toBe('newer');
    });

    it('applies only the newest of a run of drafts for one chat, in one redraw, and never an older one after it', async () => {
        // The user, 2026-10-21: "even drafts being synced, however we
        // interested only in last drafts".
        const { transport, d } = await synced();
        let told = 0;
        d.subscribe(() => void told++);
        const at = (min: number) => Date.UTC(2026, 9, 21, 12, min);
        remoteDraft(transport, ANN, REED, 'one', at(1));
        remoteDraft(transport, ANN, REED, 'three', at(3));
        remoteDraft(transport, ANN, REED, 'two', at(2));
        remoteDraft(transport, ANN, MOLE, 'mole', at(2));
        expect(d.get(ANN, REED).text).toBe('');
        await heard();
        expect(d.get(ANN, REED).text).toBe('three');
        expect(d.get(ANN, MOLE).text).toBe('mole');
        expect(told).toBe(1);
        // An older one heard in a later batch is stale.
        remoteDraft(transport, ANN, REED, 'two', at(2));
        await heard();
        expect(d.get(ANN, REED).text).toBe('three');
        // A deletion, newer, takes the words away.
        remoteDraft(transport, ANN, REED, '', at(4));
        await heard();
        expect(d.get(ANN, REED).text).toBe('');
    });

    it('ignores a draft event that names no account or no chat', async () => {
        const { transport, d } = await synced();
        remoteDraft(transport, undefined, REED, 'x');
        remoteDraft(transport, ANN, undefined, 'x');
        expect(d.get(ANN, REED).text).toBe('');
    });
});

/** The batch another device's drafts gather in (draft-sync.ts #heard): a microtask under test. */
const heard = () => Promise.resolve();

describe('the rows of several accounts', () => {
    it("seed each account's field from its own store's draft", async () => {
        const seeded = await seededStore({ [ANN]: [chatRow({ jid: REED })], [WORK]: [chatRow({ jid: REED })] });
        const d = new Drafts(seeded.store);
        attachDraftSync(seeded.store, d);
        // Each account's store in step (`<Synced>`), read again (`sync list`) and answered with its own draft.
        for (const acc of [ANN, WORK]) seeded.transport.event('sync', 'Synced', { acc });
        for (const [a, token] of seeded.transport.calls('sync', 'list')) {
            const text = a.acc === ANN ? 'for ann' : 'for work';
            seeded.transport.deliver(['result', token!, { entries: [{ ns: 'shared', key: `draft/${REED}`, exists: true, value: JSON.stringify({ text }), ts: 1_700_000_000_000_000 }], more: false, last: '' }]);
        }
        await flush();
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
    // kept on this device alone (the installation's settings, encrypted in
    // the store), never in the sync store every device reads.
    it("keeps an OTR or MTProto chat's draft on this device, never in the sync store", async () => {
        const OTR = `${REED}/phone`;
        const TG = `${MOLE}/mtproto-1`;
        const { transport, d, sync } = await synced({
            [ANN]: [chatRow({ jid: REED }), chatRow({ jid: OTR, kind: 'secret', peer: REED }), chatRow({ jid: TG, kind: 'mtproto' })],
        });
        // What is kept there is read first, or it would be written over.
        transport.answerSettings();
        await flush();
        d.setText(ANN, OTR, 'quiet words');
        d.setText(ANN, TG, 'other words');
        sync.flushAll();
        expect(transport.calls('sync', 'set')).toHaveLength(0);
        const kept = transport.calls('setting', 'set').filter(([a]) => a.key === SECRET_DRAFTS).at(-1)![0];
        expect(JSON.parse(String(kept.value))).toEqual({ [`${ANN}\u001f${OTR}`]: 'quiet words', [`${ANN}\u001f${TG}`]: 'other words' });
    });
});

describe("a secret chat's entry in the sync store (R8 review D5)", () => {
    // libtacky 1.3.0-rc7's move put the old secret chats' drafts in the
    // store: applied, a cleared or sent one came back at every start (the
    // chat's draft is written to SECRET_DRAFTS only) and sat on the other devices.
    const OTR = `${REED}/phone`;
    const TG = '100200300+e2e-1001@telegram.example.org';
    const V0 = '100200300@telegram.example.org/e2e-1001';

    it('is never applied, and is deleted from the store', async () => {
        const { transport, d } = await synced({ [ANN]: [chatRow({ jid: REED }), chatRow({ jid: OTR, kind: 'secret', peer: REED })] });
        for (const jid of [OTR, TG, V0, REED]) remoteDraft(transport, ANN, jid, `old words ${jid}`, Date.now() + 60_000);
        await heard();
        await flush();
        expect([d.get(ANN, OTR).text, d.get(ANN, TG).text, d.get(ANN, V0).text]).toEqual(['', '', '']);
        expect(d.get(ANN, REED).text).toBe(`old words ${REED}`);
        expect(transport.calls('sync', 'delete').map(([a]) => a.key).sort()).toEqual([`draft/${OTR}`, `draft/${TG}`, `draft/${V0}`].sort());
    });

    it("is deleted when the chat's draft is written, which stays on this device", async () => {
        const { transport, d, sync } = await synced({ [ANN]: [chatRow({ jid: TG, kind: 'mtproto' })] });
        remoteDraft(transport, ANN, TG, 'old words', Date.now() + 60_000);
        await heard();
        // The first delete refused: the entry stays in the store.
        transport.fail('sync', 'delete', 'offline');
        await flush();
        transport.answerSettings();
        await flush();
        d.setText(ANN, TG, 'new words');
        sync.flushAll();
        await flush();
        expect(transport.calls('sync', 'set')).toHaveLength(0);
        expect(transport.calls('sync', 'delete').map(([a]) => a.key)).toEqual([`draft/${TG}`, `draft/${TG}`]);
        const kept = transport.calls('setting', 'set').filter(([a]) => a.key === SECRET_DRAFTS).at(-1)![0];
        expect(JSON.parse(String(kept.value))).toEqual({ [`${ANN}\u001f${TG}`]: 'new words' });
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
        expect(transport.calls('sync', 'set')).toHaveLength(0);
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
        expect(written(transport).map((w) => w[2])).toEqual(['half a thought']);
        d.send(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('half a thought');
    });

    it("takes another device's draft heard during the edit as what the edit gives back, the edit's words untouched", async () => {
        const { transport, d } = await synced();
        d.edit(ANN, REED, own);
        remoteDraft(transport, ANN, REED, 'from the phone', Date.now() + 60_000);
        await heard();
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'helo' });
        d.cancelEdit(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('from the phone');
    });
});
