// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { captionKey, eventKey, keyArgs, keyOf, keyStamp, replyArgs, replyKey, threadRootKey } from '../src/protocol/message-key.js';
import type { Message } from '../src/protocol/model.js';
import { eventIds, giveIds, idsToStamps, mockId } from '../src/protocol/mock/ids.js';
import { ChatHistory } from '../src/state/history.js';
import { pinKey, pins } from '../src/state/pins.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * libtacky 1.2 names a message by its `id`, which never changes while the
 * row lives; the stamp is when it was said and the order, and moves. The app
 * keys every row and every per-message map by the id (`message-key.ts`), and
 * names a row to a method by `-id`, the stamp only for a row with none.
 */

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';

function row(ts: number, id: string | undefined, over: Partial<Message> = {}): Message {
    return {
        ...(id ? { id } : {}),
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `m${ts}` },
        ...over,
    };
}

const json = (rows: Message[]) => rows as unknown as JsonValue;

async function opened(first: Message[]) {
    const { transport, backend } = await fakeBackend();
    const history = new ChatHistory(backend, new TackyApi(backend));
    const done = history.open(ACC, CHAT, false);
    transport.answer('message', 'history', json(first));
    await done;
    return { transport, backend, history };
}

const rows = (h: ChatHistory) => h.state.messages.map((m) => `${m.id ?? '-'}@${m.timestamp}`);

describe('a message key', () => {
    it('is the id, else the stamp marked as one; nothing for neither', () => {
        expect(keyOf({ id: 'Ab-_9', timestamp: 5 })).toBe('Ab-_9');
        expect(keyOf({ timestamp: 5 })).toBe('@5');
        expect(keyOf({ id: '', timestamp: 5 })).toBe('@5');
        expect(keyOf({ timestamp: 0 })).toBe('');
        expect(keyOf(null)).toBe('');
        expect(keyStamp('@5')).toBe(5);
        expect(keyStamp('Ab-_9')).toBe(0);
    });

    it('names a row to a method by -id, under the method’s own name for it, never by -timestamp (libtacky 1.3.0)', () => {
        expect(keyArgs('Ab')).toEqual({ id: 'Ab' });
        expect(keyArgs('Ab', 'message_id')).toEqual({ message_id: 'Ab' });
        expect(keyArgs('@5')).toEqual({ id: '@5' });
        expect(keyArgs('@5', 'message_id')).toEqual({ message_id: '@5' });
        expect(replyArgs('Ab')).toEqual({ reply_to_id: 'Ab' });
        expect(replyArgs('@5')).toEqual({ reply_to_id: '@5' });
        expect(replyArgs('')).toEqual({});
        expect(replyArgs(undefined)).toEqual({});
    });

    it('is read from an event by its id (or message_id), else its stamp', () => {
        expect(eventKey({ id: 'Ab', timestamp: 5 })).toBe('Ab');
        expect(eventKey({ timestamp: 5 })).toBe('@5');
        expect(eventKey({ message_id: 'Ab', id: 'stanza-1', timestamp: 5 }, 'message_id')).toBe('Ab');
        expect(eventKey({ id: 'stanza-1', timestamp: 5 }, 'message_id')).toBe('@5');
        expect(eventKey({})).toBe('');
    });

    it('of what a row points at: its reply, its thread’s root, its caption', () => {
        expect(replyKey({ reply_to_id: 'R', reply_to_ts: 4 })).toBe('R');
        expect(replyKey({ reply_to_ts: 4 })).toBe('@4');
        expect(replyKey({ reply_to_ts: 0 })).toBe('');
        expect(threadRootKey({ thread_root_id: 'T', thread_root_ts: 3 })).toBe('T');
        expect(threadRootKey({})).toBe('');
        expect(captionKey({ caption_id: 'C', caption_ts: 2 })).toBe('C');
        expect(captionKey({ caption_ts: 2 })).toBe('@2');
    });
});

describe('the history window keyed by id', () => {
    it('keeps two rows of one stamp apart, and patches each by its id', async () => {
        const { transport, history } = await opened([row(100, 'a'), row(100, 'b'), row(200, 'c')]);
        expect(rows(history)).toEqual(['a@100', 'b@100', 'c@200']);
        transport.event('message', 'Reactions', { acc: ACC, jid: CHAT, timestamp: 100, id: 'b', reactions: { '👍': { reactors: [CHAT], mine: false } } });
        expect(history.state.messages[0]!.reactions).toEqual({});
        expect(Object.keys(history.state.messages[1]!.reactions)).toEqual(['👍']);
        transport.event('message', 'Retracted', { acc: ACC, jid: CHAT, timestamp: 100, id: 'a' });
        expect(history.state.messages.map((m) => m.retracted)).toEqual([true, false, false]);
    });

    it('follows a confirmed send of ours to the server’s stamp with no re-keying: what comes after still finds it', async () => {
        const { transport, history } = await opened([row(100, 'own', { is_outgoing: true, server_status: 'pending' }), row(200, 'c')]);
        transport.event('message', 'Confirmed', { acc: ACC, jid: CHAT, timestamp: 100, newtimestamp: 250, id: 'own', server_status: '' });
        expect(rows(history)).toEqual(['c@200', 'own@250']);
        expect(history.state.messages[1]!.server_status).toBe('');
        // The peer's receipt names the row by its id, at its new stamp.
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 250, id: 'own', remote_status: 'read' });
        expect(history.state.messages[1]!.remote_status).toBe('read');
        // A page that brings it again lands on the same row, not a second one.
        history.loadOlder();
        transport.answer('message', 'history', json([row(250, 'own', { is_outgoing: true, remote_status: 'read' })]));
        await flush();
        expect(rows(history)).toEqual(['c@200', 'own@250']);
    });

    it('moves a row told <Removed> then <New> under the same id, one row in its new place', async () => {
        const { transport, history } = await opened([row(100, 'run', { unreadable: 'run' }), row(200, 'c')]);
        transport.event('message', 'Removed', { acc: ACC, jid: CHAT, timestamp: 100, id: 'run' });
        expect(rows(history)).toEqual(['c@200']);
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 300, message: row(300, 'run', { unreadable: 'run' }) as unknown as JsonValue });
        expect(rows(history)).toEqual(['c@200', 'run@300']);
    });

    it('moves a row whose page brings it at another stamp, rather than keeping it twice', async () => {
        const { transport, history } = await opened([row(100, 'x'), row(200, 'c')]);
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 300, message: row(300, 'x', { edited: true }) as unknown as JsonValue });
        expect(rows(history)).toEqual(['c@200', 'x@300']);
    });

    it('drops an expired row by its message_id, beside the stanza id the event also names', async () => {
        const { transport, history } = await opened([row(100, 'a', { server_id: 'S1' }), row(100, 'b'), row(200, 'c', { server_id: 'S3' })]);
        transport.event('message', 'Expired', { acc: ACC, jid: CHAT, timestamp: 100, message_id: 'b', id: 'S9' });
        expect(rows(history)).toEqual(['a@100', 'c@200']);
        transport.event('message', 'Expired', { acc: ACC, jid: CHAT, id: 'S3' });
        expect(rows(history)).toEqual(['a@100']);
    });

    it('finds the row an event names by its stamp alone, when the event carries no id', async () => {
        const { transport, history } = await opened([row(100, 'a'), row(200, 'b')]);
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, server_status: 'failed' });
        expect(history.state.messages[1]!.server_status).toBe('failed');
        transport.event('message', 'Removed', { acc: ACC, jid: CHAT, timestamp: 100 });
        expect(rows(history)).toEqual(['b@200']);
    });

    it('lights up and marks a row by its key', async () => {
        const { history } = await opened([row(100, 'a'), row(200, 'b')]);
        history.flash('b');
        expect(history.state.highlight).toBe('b');
        history.flash('nope');
        expect(history.state.highlight).toBe('b');
        history.highlightMatches('a', [{ offset: 0, length: 1 }]);
        expect(history.state.marks).toEqual({ key: 'a', ranges: [{ offset: 0, length: 1 }] });
        history.highlightMatches('a', []);
        expect(history.state.marks).toEqual({ key: '', ranges: [] });
    });
});

describe('the calls that name a row', () => {
    it('go by -id, -message_id or -reply_to_id', async () => {
        const { transport, backend } = await fakeBackend();
        const api = new TackyApi(backend);
        api.messageEdit(ACC, CHAT, 'r1', 'new words');
        api.messageRetract(ACC, CHAT, 'r1');
        void api.messageReact(ACC, CHAT, 'r1', '👍');
        api.messageForward(ACC, CHAT, 'r1', 'mira@another.im');
        api.chatView(ACC, CHAT, 'r1');
        void api.messageSend(ACC, CHAT, 'yes', { replyTo: 'r1' });
        void api.messageReaders(ACC, CHAT, 'r1');
        void api.messageReaders(ACC, CHAT);
        await flush();
        expect(transport.calls('message', 'edit')[0]![0]).toEqual({ acc: ACC, chat: CHAT, id: 'r1', body: 'new words' });
        expect(transport.calls('message', 'retract')[0]![0]).toEqual({ acc: ACC, chat: CHAT, id: 'r1' });
        expect(transport.calls('message', 'react')[0]![0]).toEqual({ acc: ACC, chat: CHAT, id: 'r1', emoji: '👍' });
        expect(transport.calls('message', 'forward')[0]![0]).toEqual({ acc: ACC, chat: CHAT, id: 'r1', to: 'mira@another.im' });
        expect(transport.calls('chats', 'view')[0]![0]).toEqual({ acc: ACC, jid: CHAT, id: 'r1' });
        expect(transport.calls('message', 'send')[0]![0]).toEqual({ acc: ACC, chat: CHAT, body: 'yes', reply_to_id: 'r1' });
        expect(transport.calls('message', 'readers').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT, id: 'r1' }, { acc: ACC, chat: CHAT }]);
    });
});

describe("the mock's sends by -reply_to_id (R8 review C-L4)", () => {
    it('store the reply on the row it names, stamp and id, so the quote is drawn', () => {
        const history: Record<string, Message[]> = { [CHAT]: [row(100, undefined)] };
        giveIds(history);
        for (const method of ['send', 'send_file', 'send_album']) {
            const args: Record<string, JsonValue> = { acc: ACC, chat: CHAT, body: 'yes', reply_to_id: mockId(100) };
            idsToStamps('message', method, args, history);
            expect(args).toMatchObject({ reply_to_ts: 100 });
            expect(args.reply_to_id).toBeUndefined();
        }
        const sticker: Record<string, JsonValue> = { acc: ACC, jid: CHAT, reply_to_id: mockId(100) };
        idsToStamps('stickers', 'send', sticker, history);
        expect(sticker.reply_to_ts).toBe(100);
        // The stored reply then carries the target's id beside its stamp.
        history[CHAT]!.push(row(200, undefined, { reply_to_ts: 100 }));
        giveIds(history);
        expect(history[CHAT]![1]).toMatchObject({ reply_to_ts: 100, reply_to_id: mockId(100) });
    });
});

describe('pins by the row’s own id', () => {
    it('name a pin’s row by message_id, else its stamp, and pin and unpin by key', async () => {
        const { transport, backend } = await fakeBackend();
        // The stored pins (sync `pins/<chat>`), each looked up here by its ids (`message goto_reply`).
        const stored = [
            { id: 'stanza-1', at: 1 },
            { id: 'stanza-2', at: 2 },
            { id: 'stanza-3', at: 3 },
        ];
        transport.auto.set('sync.list', () => ({ entries: [{ ns: 'shared', key: `pins/${CHAT}`, exists: true, value: JSON.stringify(stored), ts: 1 }], more: false, last: '' }));
        const found: Record<string, JsonValue> = {
            'stanza-1': { anchor: 100, messages: [{ id: 'r100', timestamp: 100 }], bounded_before: true, bounded_after: true },
            'stanza-2': { anchor: 200, messages: [{ timestamp: 200 }], bounded_before: true, bounded_after: true },
        };
        transport.auto.set('message.goto_reply', (a) => found[String(a.reply_id)] ?? { anchor: '', messages: [], bounded_before: true, bounded_after: true });
        transport.auto.set('sync.set', (a) => ({ ns: 'shared', key: String(a.key), exists: true, value: String(a.value), ts: 5 }));
        const store = new Store(backend);
        const p = pins(store);
        expect(p.list(ACC, CHAT)).toEqual([]);
        await waitFor(() => p.list(ACC, CHAT).length === 3);
        expect(p.list(ACC, CHAT).map(pinKey)).toEqual(['r100', '@200', '']);
        expect(p.isPinned(ACC, CHAT, 'r100')).toBe(true);
        expect(p.isPinned(ACC, CHAT, '@100')).toBe(false);
        expect(p.isPinned(ACC, CHAT, '@200')).toBe(true);
        await p.unpin(ACC, CHAT, 'r100');
        const wrote = transport.calls('sync', 'set')[0]![0];
        expect(wrote).toMatchObject({ acc: ACC, ns: 'shared', key: `msgpin/${CHAT}/stanza-1`, value: '{"off":true}' });
        expect(p.isPinned(ACC, CHAT, 'r100')).toBe(false);
    });
});

async function waitFor(ok: () => boolean): Promise<void> {
    for (let i = 0; i < 50 && !ok(); i++) await flush();
}

describe('the mock’s ids', () => {
    const history = (): Record<string, Message[]> => ({
        [CHAT]: [row(100, undefined), row(200, undefined, { reply_to_ts: 100, caption_ts: 201 }), row(300, undefined, { thread_root_ts: 100 })],
    });

    it('gives every row one, and the pointers at other rows theirs', () => {
        const h = history();
        giveIds(h);
        const [a, b, c] = h[CHAT]!;
        expect(a!.id).toBe(mockId(100));
        expect(b).toMatchObject({ id: mockId(200), reply_to_id: mockId(100), caption_id: mockId(201) });
        expect(c).toMatchObject({ thread_root_id: mockId(100) });
        // A row keeps its id whatever happens to its stamp.
        a!.timestamp = 150;
        giveIds(h);
        expect(a!.id).toBe(mockId(100));
    });

    it('turns a method’s id back into the stamp, refuses one that names no row or another row than the stamp', () => {
        const h = history();
        giveIds(h);
        const edit: Record<string, JsonValue> = { acc: ACC, chat: CHAT, id: mockId(200), body: 'x' };
        idsToStamps('message', 'edit', edit, h);
        expect(edit).toEqual({ acc: ACC, chat: CHAT, timestamp: 200, body: 'x' });
        const pick: Record<string, JsonValue> = { acc: ACC, chat: CHAT, message_id: mockId(300), id: '55:Tm8' };
        idsToStamps('message', 'select_action', pick, h);
        expect(pick).toEqual({ acc: ACC, chat: CHAT, timestamp: 300, id: '55:Tm8' });
        const send: Record<string, JsonValue> = { acc: ACC, chat: CHAT, body: 'yes', reply_to_id: mockId(100) };
        idsToStamps('message', 'send', send, h);
        expect(send).toEqual({ acc: ACC, chat: CHAT, body: 'yes', reply_to_ts: 100 });
        const pin: Record<string, JsonValue> = { acc: ACC, jid: CHAT, id: mockId(100) };
        idsToStamps('chats', 'pin_shared', pin, h);
        expect(pin).toEqual({ acc: ACC, jid: CHAT, timestamp: 100 });
        // `message retry`'s old -id was the stamp.
        const retry: Record<string, JsonValue> = { acc: ACC, chat: CHAT, id: '300' };
        idsToStamps('message', 'retry', retry, h);
        expect(retry).toEqual({ acc: ACC, chat: CHAT, timestamp: 300 });
        expect(() => idsToStamps('message', 'edit', { acc: ACC, chat: CHAT, id: 'nope' }, h)).toThrow('no message with id nope');
        expect(() => idsToStamps('message', 'edit', { acc: ACC, chat: CHAT, id: mockId(100), timestamp: 200 }, h)).toThrow('-timestamp was removed');
        expect(() => idsToStamps('message', 'mark_displayed', { acc: ACC, chat: CHAT, timestamp: 200 }, h)).toThrow('-timestamp was removed');
        expect(() => idsToStamps('groupcall', 'join', { acc: ACC, chat: CHAT, timestamp: 200 }, h)).toThrow('name the message by -message_id');
    });

    it('puts the row’s id on an event that names it by stamp', () => {
        const h = history();
        giveIds(h);
        const status: Record<string, JsonValue> = { acc: ACC, jid: CHAT, timestamp: 200, server_status: '' };
        eventIds('message', 'Status', status, h);
        expect(status.id).toBe(mockId(200));
        const confirmed: Record<string, JsonValue> = { acc: ACC, jid: CHAT, timestamp: 1, newtimestamp: 300 };
        eventIds('message', 'Confirmed', confirmed, h);
        expect(confirmed.id).toBe(mockId(300));
        const expired: Record<string, JsonValue> = { acc: ACC, jid: CHAT, timestamp: 100, id: 'S1' };
        eventIds('message', 'Expired', expired, h);
        expect(expired).toMatchObject({ id: 'S1', message_id: mockId(100) });
        const gone: Record<string, JsonValue> = { acc: ACC, jid: CHAT, timestamp: 999 };
        eventIds('message', 'Removed', gone, h);
        expect(gone.id).toBeUndefined();
    });
});
