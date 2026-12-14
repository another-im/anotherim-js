import { describe, expect, it } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { ChatHistory } from '../src/state/history.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The owner's acceptance case for libtacky's history/0 (catch-up round
 * 2026-12-13): a fresh device shows a chat's OMEMO messages as "cannot be
 * decrypted" rows and a day's run of them; the user's old device comes
 * online and the two verify each other; libtacky fills what it could not
 * read from that device (history.tcl `Keep`). The store changes with no
 * row event: each placeholder is deleted and the real message stored under
 * a new id, at the holder's stamp; a run is counted down or deleted. Each
 * chat is told `message <CatchupDone> -jid CHAT -count N` (no
 * `<CatchupStarted>` before it), then `history <Received>`. The open
 * window has to show the real rows in the placeholders' place, live.
 */

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
        id: `m${ts}`,
        timestamp: ts,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'omemo',
        content: { type: 'text', body: `m${ts}` },
        ...over,
    };
}

/** One live message this device could not read (`unreadable` crypto/not_for_us). */
const placeholder = (ts: number): Message =>
    row(ts, { id: `p${ts}`, unreadable: 'crypto', content: { type: 'text', body: 'This message cannot be decrypted' } });

/** A day's run of unreadable messages (`unreadable: run`). */
const run = (ts: number, count: number): Message =>
    row(ts, { id: `r${ts}`, unreadable: 'run', content: { type: 'unreadable', count, crypto: count, not_for_us: 0 } as never });

/** The message a placeholder stood for, as the other device handed it over: a new id, its holder's stamp. */
const kept = (ts: number): Message => row(ts, { id: `k${ts}`, transferred_from: 4242, content: { type: 'text', body: `real ${ts}` } } as never);

const json = (rows: Message[]) => rows as unknown as JsonValue;
const keys = (h: ChatHistory) => h.state.messages.map((m) => m.id);
const stale = (h: ChatHistory) => h.state.messages.filter((m) => m.unreadable);

async function opened(first: Message[]) {
    const { transport, backend } = await fakeBackend();
    const history = new ChatHistory(backend, new TackyApi(backend));
    const done = history.open(ACC, CHAT, false);
    transport.answer('message', 'history', json(first));
    await done;
    transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: first.at(-1)!.timestamp });
    return { transport, history };
}

/** What `Keep` tells for one chat: its <CatchupDone> with the count kept, then <Received>. */
function filled(transport: Awaited<ReturnType<typeof fakeBackend>>['transport'], count: number) {
    transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count });
    transport.event('history', 'Received', { acc: ACC, chats: [CHAT], count, device: 4242, jid: ACC });
}

describe('an open chat filled by our other device (history/0)', () => {
    it('replaces the placeholders and the run in place, in order, live', async () => {
        const { transport, history } = await opened([row(100), placeholder(200), row(300), run(500, 2), placeholder(600)]);
        const before = transport.calls('message', 'history').length;
        filled(transport, 4);
        // The newest page read again, the old rows on screen until it lands.
        const asked = transport.calls('message', 'history');
        expect(asked).toHaveLength(before + 1);
        expect(asked.at(-1)![0]).toMatchObject({ tag: `${CHAT}/fresh` });
        expect(keys(history)).toEqual(['m100', 'p200', 'm300', 'r500', 'p600']);
        expect(history.state.settling).toBe(true);
        // The store now: each placeholder's message at its holder's stamp
        // (a few µs off the placeholder's), the run's two in its place.
        transport.answer('message', 'history', json([row(100), kept(201), row(300), kept(450), kept(480), kept(599)]));
        await flush();
        expect(keys(history)).toEqual(['m100', 'k201', 'm300', 'k450', 'k480', 'k599']);
        expect(stale(history)).toEqual([]);
        expect(history.state).toMatchObject({ atTail: true, settling: false, catchupBusy: false });
    });

    it('drops the newest placeholder when its message came under an earlier stamp than it', async () => {
        // The newest row on screen is the placeholder; the holder stamped
        // the message a little earlier. Nothing newer than the page read
        // again may keep a row the store no longer has.
        const { transport, history } = await opened([row(100), placeholder(600)]);
        filled(transport, 1);
        transport.answer('message', 'history', json([row(100), kept(598)]));
        await flush();
        expect(keys(history)).toEqual(['m100', 'k598']);
    });

    it('drops a run that was the newest row once every message it counted is in', async () => {
        const { transport, history } = await opened([row(100), run(510, 2)]);
        filled(transport, 2);
        transport.answer('message', 'history', json([row(100), kept(490), kept(500)]));
        await flush();
        expect(keys(history)).toEqual(['m100', 'k490', 'k500']);
    });

    it('keeps a row that landed live while the page was out', async () => {
        const { transport, history } = await opened([row(100), placeholder(200)]);
        filled(transport, 1);
        // Our own send and a new placeholder, live, before the page lands.
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 700, message: row(700, { is_outgoing: true }) as unknown as JsonValue });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 800, message: placeholder(800) as unknown as JsonValue });
        transport.answer('message', 'history', json([row(100), kept(199)]));
        await flush();
        expect(keys(history)).toEqual(['m100', 'k199', 'm700', 'p800']);
    });

    it('a window paged back off the tail reads its own span again', async () => {
        // Jumped back (a search hit): the window holds old rows, not the tail.
        const { transport, history } = await opened([row(9000)]);
        history.gotoTimestamp(200);
        transport.answer('message', 'goto', { anchor: 200, messages: json([row(100), placeholder(200), run(300, 3), row(400)]) } as never);
        await flush();
        expect(history.state.atTail).toBe(false);
        const before = transport.calls('message', 'history').length;
        filled(transport, 4);
        const asked = transport.calls('message', 'history');
        expect(asked).toHaveLength(before + 1);
        // From the window's oldest row up, enough for every row it holds and every row kept.
        expect(asked.at(-1)![0]).toMatchObject({ after: 99, limit: 8 });
        expect(asked.at(-1)![0]).not.toHaveProperty('before');
        transport.answer('message', 'history', json([row(100), kept(199), kept(250), kept(280), kept(290), row(400), row(500), row(600)]));
        await flush();
        // The window's span, filled; nothing past its newest row taken, and still off the tail.
        expect(keys(history)).toEqual(['m100', 'k199', 'k250', 'k280', 'k290', 'm400']);
        expect(history.state.atTail).toBe(false);
    });

    it('a window off the tail whose oldest row gave way pages older again', async () => {
        const { transport, history } = await opened([row(9000)]);
        history.gotoTimestamp(200);
        transport.answer('message', 'goto', { anchor: 200, messages: json([placeholder(100), row(200)]) } as never);
        await flush();
        history.loadOlder();
        transport.answer('message', 'history', []);
        await flush();
        expect(history.state.olderExhausted).toBe(true);
        filled(transport, 1);
        // The message came a little below the window's oldest stamp.
        transport.answer('message', 'history', json([row(200)]));
        await flush();
        expect(keys(history)).toEqual(['m200']);
        expect(history.state.olderExhausted).toBe(false);
    });

    it('a window off the tail with nothing unreadable reads nothing again', async () => {
        const { transport, history } = await opened([row(9000)]);
        history.gotoTimestamp(200);
        transport.answer('message', 'goto', { anchor: 200, messages: json([row(100), row(200), row(400)]) } as never);
        await flush();
        const before = transport.calls('message', 'history').length;
        filled(transport, 4);
        expect(transport.calls('message', 'history')).toHaveLength(before);
    });

    it('two fills before the page lands count together: a window paged back does not keep a placeholder below the page', async () => {
        const { transport, history } = await opened([placeholder(10), row(20), row(30), placeholder(40), row(50)]);
        // Two pages of the other device's answer, one <CatchupDone> each,
        // the second before the first's read landed (it is cancelled).
        filled(transport, 1);
        filled(transport, 1);
        // The newest page starts at a row the window holds; one of the two
        // kept lies below it.
        transport.answer('message', 'history', json([row(20), row(30), kept(39), row(50)]));
        await flush();
        expect(keys(history)).toEqual(['m20', 'm30', 'k39', 'm50']);
    });

    it('a chat closed during the fill and opened again shows the real rows', async () => {
        const { transport, history } = await opened([row(100), placeholder(200)]);
        history.open(ACC, 'other@another.im', false);
        transport.answer('message', 'history', json([row(50, { id: 'o50' })]));
        await flush();
        const before = transport.calls('message', 'history').length;
        filled(transport, 1);
        // Not this window's chat: nothing read for it.
        expect(transport.calls('message', 'history')).toHaveLength(before);
        const back = history.open(ACC, CHAT, false);
        transport.answer('message', 'history', json([row(100), kept(199)]));
        await back;
        expect(keys(history)).toEqual(['m100', 'k199']);
    });
});
