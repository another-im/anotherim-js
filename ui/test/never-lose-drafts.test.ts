// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import type { Message } from '../src/protocol/model.js';
import { Drafts, dropEdit } from '../src/state/drafts.js';
import { attachDraftSync, BAR_DRAFTS, DRAFT_SYNC_MS, EDIT_DRAFTS } from '../src/state/draft-sync.js';
import { flush, type FakeTransport } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The owner's rule (2026-12-16): the composer never throws a draft away
 * for good. A tester was correcting a message, pressed Down meaning a new
 * line, and the words were gone: Down on the last line of an edit put the
 * message back and the field got the parked draft instead. Each way the
 * field's words could be lost is pinned here: the keys, starting another
 * edit or a reply, a correction that did not go, a restart, a retracted
 * target, an app putting words in.
 */

const ANN = 'ann@another.im';
const REED = 'reed@example.net';

const own = (id: string, body: string) =>
    ({ id, is_outgoing: true, from_jid: ANN, timestamp: 1, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body } }) as unknown as Message;
const theirs = { id: 'p1', is_outgoing: false, from_jid: REED, timestamp: 2, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, content: { type: 'text', body: 'hi' } } as unknown as Message;

async function synced() {
    const seeded = await seededStore({ [ANN]: [chatRow({ jid: REED })] });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const d = new Drafts(seeded.store);
    const sync = attachDraftSync(seeded.store, d);
    return { ...seeded, d, sync };
}

/** The last value written to the installation's edit drafts, parsed; null for none. */
function editsWritten(transport: FakeTransport): Record<string, unknown> | null {
    const set = transport.calls('setting', 'set').filter(([a]) => a.key === EDIT_DRAFTS).at(-1);
    if (!set) return null;
    const v = String(set[0].value);
    return v ? (JSON.parse(v) as Record<string, unknown>) : {};
}

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

function key(target: Element, k: string) {
    const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, composed: true });
    target.dispatchEvent(e);
    return e;
}

describe('Down in an edit', () => {
    it('never puts the message back, on the last line or a single line: the words stay', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        document.body.appendChild(el);
        el.editing = true;
        el.banner = { title: 'Editing message', body: '', cancel: 'Cancel edit' };
        el.value = 'my corrected words';
        await el.updateComplete;
        const area = el.shadowRoot!.querySelector('textarea')!;
        let cancelled = 0;
        el.addEventListener('cancel-banner', () => cancelled++);
        area.setSelectionRange(area.value.length, area.value.length);
        for (let i = 0; i < 3; i++) expect(key(area, 'ArrowDown').defaultPrevented).toBe(false);
        expect(cancelled).toBe(0);
        expect(area.value).toBe('my corrected words');
    });
});

describe('starting something else during an edit', () => {
    it('keeps the edited words as an edit draft when a reply starts, and gives them back on editing the message again', async () => {
        const { d } = await synced();
        d.setText(ANN, REED, 'half a thought');
        d.edit(ANN, REED, own('m1', 'helo'));
        d.setText(ANN, REED, 'hello, fixed');
        d.replyTo(ANN, REED, theirs);
        expect(d.get(ANN, REED)).toMatchObject({ editing: '', text: 'half a thought' });
        d.edit(ANN, REED, own('m1', 'helo'));
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'hello, fixed' });
    });

    it('keeps the first edit’s words when another message is edited, and the parked draft through both', async () => {
        const { d } = await synced();
        d.setText(ANN, REED, 'half a thought');
        d.edit(ANN, REED, own('m1', 'one'));
        d.setText(ANN, REED, 'one, fixed');
        d.edit(ANN, REED, own('m2', 'two'));
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm2', text: 'two' });
        d.edit(ANN, REED, own('m1', 'one'));
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'one, fixed' });
        d.cancelEdit(ANN, REED);
        expect(d.get(ANN, REED)).toMatchObject({ editing: '', text: 'half a thought' });
    });

    it('keeps the words when the message being edited is picked for an edit again', async () => {
        const { d } = await synced();
        d.edit(ANN, REED, own('m1', 'helo'));
        d.setText(ANN, REED, 'hello, fixed');
        d.edit(ANN, REED, own('m1', 'helo'));
        expect(d.get(ANN, REED).text).toBe('hello, fixed');
    });
});

describe('cancelling an edit', () => {
    it('asks "Discard changes?" when the words were changed, and a No keeps the edit', async () => {
        const { store, d } = await synced();
        store.feature('drafts', () => d);
        d.setText(ANN, REED, 'half a thought');
        d.edit(ANN, REED, own('m1', 'helo'));
        d.setText(ANN, REED, 'hello, fixed');
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        expect(await dropEdit(store, ANN, REED)).toBe(false);
        expect(ask.mock.calls[0]![0]).toMatchObject({ title: 'Discard changes?', confirm: 'Discard' });
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'hello, fixed' });
        expect(await dropEdit(store, ANN, REED)).toBe(true);
        expect(d.get(ANN, REED)).toMatchObject({ editing: '', text: 'half a thought' });
    });

    it('asks nothing for an edit left as it was', async () => {
        const { store, d } = await synced();
        store.feature('drafts', () => d);
        d.edit(ANN, REED, own('m1', 'helo'));
        const ask = vi.spyOn(store.ui, 'confirm');
        expect(await dropEdit(store, ANN, REED)).toBe(true);
        expect(ask).not.toHaveBeenCalled();
        expect(d.get(ANN, REED).editing).toBe('');
    });
});

describe('a correction that did not go', () => {
    it('comes back into the field as the edit it was, the parked draft still parked', async () => {
        const { store, d } = await synced();
        vi.spyOn(store.api, 'messageEdit').mockRejectedValue(new Error('offline'));
        vi.spyOn(store.ui, 'toast').mockImplementation(() => {});
        d.setText(ANN, REED, 'half a thought');
        d.edit(ANN, REED, own('m1', 'helo'));
        d.setText(ANN, REED, 'hello, fixed');
        d.send(ANN, REED);
        await flush();
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'hello, fixed' });
        d.cancelEdit(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('half a thought');
    });
});

describe('a reply across a lock (the page is loaded again)', () => {
    const k = `${ANN}\u001f${REED}`;
    const bars = (transport: FakeTransport) => transport.calls('setting', 'set').filter(([a]) => a.key === BAR_DRAFTS).map(([a]) => (a.value ? (JSON.parse(String(a.value)) as unknown) : {}));
    const reply = { key: 'p1', body: 'hi', outgoing: false, author: REED, ids: ['sid-1'] };

    it('is kept on this device, and gone once sent or cancelled', async () => {
        const { transport, d } = await synced();
        transport.answerSettings();
        await flush();
        d.replyTo(ANN, REED, { ...theirs, server_id: 'sid-1' } as Message);
        await flush();
        expect(bars(transport).at(-1)).toEqual({ [k]: { reply } });
        d.cancelReply(ANN, REED);
        await flush();
        expect(bars(transport).at(-1)).toEqual({});
    });

    it('comes back with the words, unless its message is gone', async () => {
        for (const [messages, back] of [
            [[{ ...theirs, id: 'p1', timestamp: 2 }], reply],
            [[{ ...theirs, id: 'p1', timestamp: 2, retracted: true }], null],
            [[], null],
        ] as const) {
            const { transport, d } = await synced();
            transport.answerSettings((key) => (key === BAR_DRAFTS ? JSON.stringify({ [k]: { reply } }) : ''));
            await flush();
            expect(transport.calls('message', 'goto_reply').at(-1)![0]).toMatchObject({ acc: ANN, chat: REED, reply_id: 'sid-1' });
            transport.answer('message', 'goto_reply', { anchor: messages.length ? 2 : 0, messages } as never);
            await flush();
            expect(d.get(ANN, REED).reply).toEqual(back);
            vi.useRealTimers();
        }
    });

    it('a waiting forward comes back too, without the picture that was the page’s own', async () => {
        const { transport, d } = await synced();
        transport.answerSettings();
        await flush();
        d.forward(ANN, REED, 'mole@example.net', ['m7'], { author: 'Mole', body: 'Photo', kind: 'image', thumb: 'blob:x' } as never);
        await flush();
        const kept = (bars(transport).at(-1) as Record<string, unknown>)[k];
        expect(kept).toMatchObject({ forward: { chat: 'mole@example.net', keys: ['m7'], thumb: '' } });
        const next = await synced();
        next.transport.answerSettings((key) => (key === BAR_DRAFTS ? JSON.stringify({ [k]: kept }) : ''));
        await flush();
        expect(next.d.get(ANN, REED).forward).toMatchObject({ chat: 'mole@example.net', keys: ['m7'] });
    });

    it('a removed account leaves none of its words in the settings', async () => {
        const { transport } = await synced();
        const other = { key: 'p2', text: 'theirs', orig: 'x' };
        transport.answerSettings((key) => (key === EDIT_DRAFTS ? JSON.stringify({ [k]: other, ['work@x.example\u001fa']: other }) : ''));
        await flush();
        transport.event('account', 'Removed', { acc: ANN });
        await flush();
        transport.answerSettings((key) => (key === EDIT_DRAFTS ? JSON.stringify({ [k]: other, ['work@x.example\u001fa']: other }) : ''));
        await flush();
        expect(editsWritten(transport)).toEqual({ ['work@x.example\u001fa']: other });
    });
});

describe('an edit across a restart', () => {
    it('is kept on this device: the target, the edited words and the message’s own', async () => {
        const { transport, d } = await synced();
        transport.answerSettings();
        await flush();
        d.setText(ANN, REED, 'half a thought');
        d.edit(ANN, REED, own('m1', 'helo'));
        d.setText(ANN, REED, 'hello, fixed');
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        await flush();
        expect(editsWritten(transport)).toEqual({ [`${ANN}\u001f${REED}`]: { key: 'm1', text: 'hello, fixed', orig: 'helo' } });
        // Ended: no edit left to keep.
        d.cancelEdit(ANN, REED);
        await vi.advanceTimersByTimeAsync(DRAFT_SYNC_MS + 10);
        await flush();
        expect(editsWritten(transport)).toEqual({});
    });

    it('comes back at the next start, the new-message draft separate', async () => {
        const { transport, d } = await synced();
        transport.answerSettings((k) => (k === EDIT_DRAFTS ? JSON.stringify({ [`${ANN}\u001f${REED}`]: { key: 'm1', text: 'hello, fixed', orig: 'helo' } }) : ''));
        await flush();
        expect(d.get(ANN, REED)).toMatchObject({ editing: 'm1', text: 'hello, fixed', orig: 'helo' });
        d.setWords(ANN, REED, 'half a thought');
        expect(d.get(ANN, REED).text).toBe('hello, fixed');
        d.cancelEdit(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('half a thought');
    });
});

describe('an edit whose message was retracted', () => {
    it('leaves its changed words as a plain draft after the parked one', async () => {
        const { d } = await synced();
        d.setText(ANN, REED, 'half a thought');
        d.edit(ANN, REED, own('m1', 'helo'));
        d.setText(ANN, REED, 'hello, fixed');
        d.editGone(ANN, REED);
        expect(d.get(ANN, REED)).toMatchObject({ editing: '', text: 'half a thought\nhello, fixed' });
    });

    it('drops an unchanged edit, which held only the message’s own words', async () => {
        const { d } = await synced();
        d.edit(ANN, REED, own('m1', 'helo'));
        d.editGone(ANN, REED);
        expect(d.get(ANN, REED)).toMatchObject({ editing: '', text: '' });
    });
});

describe('words put in from outside', () => {
    it('go after the draft, never over it, and into the parked draft during an edit', async () => {
        const { d } = await synced();
        d.setText(ANN, REED, 'half a thought');
        d.addWords(ANN, REED, 'my score');
        expect(d.get(ANN, REED).text).toBe('half a thought\nmy score');
        d.edit(ANN, REED, own('m1', 'helo'));
        d.addWords(ANN, REED, 'again');
        expect(d.get(ANN, REED).text).toBe('helo');
        d.cancelEdit(ANN, REED);
        expect(d.get(ANN, REED).text).toBe('half a thought\nmy score\nagain');
    });
});
