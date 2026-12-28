import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { TackyApi } from '../src/protocol/api.js';
import type { JsonValue } from '../src/protocol/frames.js';
import { messageBody, type Message } from '../src/protocol/model.js';
import { ChatHistory, HIGHLIGHT_MS, historyErrorText } from '../src/state/history.js';
import { markGuestAccount } from '../src/state/guest-link.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const CHAT = 'pavel@another.im';

function row(ts: number, over: Partial<Message> = {}): Message {
    return {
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

async function opened(groupchat = false, first: Message[] = [row(100), row(200), row(300)]) {
    const { transport, backend } = await fakeBackend();
    const history = new ChatHistory(backend, new TackyApi(backend));
    const done = history.open(ACC, CHAT, groupchat);
    transport.answer('message', 'history', json(first));
    await done;
    return { transport, history };
}

const ts = (h: ChatHistory) => h.state.messages.map((m) => m.timestamp);

describe('ChatHistory paging', () => {
    it("puts an app's line of an old update where its stamp says, and leaves one from before the window to its page", async () => {
        const { transport, history } = await opened();
        const line = (at: number) => transport.event('message', 'New', { acc: ACC, jid: CHAT, message: row(at, { id: `i${at}`, from_jid: '', content: { type: 'webxdc_info', app_id: 'a', body: 'Due', href: '' } }) as unknown as JsonValue });
        line(250);
        line(50);
        await flush();
        expect(ts(history)).toEqual([100, 200, 250, 300]);
    });

    describe("an app's lines an archive brought, which no event tells", () => {
        const said = (at: number) => row(at, { id: `i${at}`, from_jid: '', content: { type: 'webxdc_info', app_id: 'a', body: 'Due', href: '' } });
        const app = (at: number) => row(at, { id: `x${at}`, thread: 'a', content: { type: 'media', attachments: [{ url: 'https://up.example/a.xdc', name: 'a.xdc', mime: 'application/webxdc+zip' }] } as unknown as Message['content'] });
        const updated = (transport: Awaited<ReturnType<typeof opened>>['transport'], over: Record<string, JsonValue> = {}) => transport.event('webxdc', 'Update', { acc: ACC, jid: CHAT, app_id: 'a', serial: 1, ...over });

        it('come in once the catch-up is over, though it stored no message here, and nothing else moves', async () => {
            const { transport, history } = await opened();
            transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300 });
            transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
            updated(transport);
            updated(transport, { serial: 2 });
            await flush();
            expect(transport.calls('message', 'history')).toHaveLength(1);
            transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 0 });
            await flush();
            expect(transport.calls('message', 'history')).toHaveLength(2);
            expect(transport.calls('message', 'history')[1]![0]).toMatchObject({ after: 99, thread: '', tag: `${CHAT}/apps` });
            transport.answer('message', 'history', json([row(100), said(150), row(200), row(300), said(350)]));
            await flush();
            expect(ts(history)).toEqual([100, 150, 200, 300, 350]);
            // The next catch-up, with no update in it, asks nothing.
            transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
            transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 0 });
            await flush();
            expect(transport.calls('message', 'history').filter(([a]) => String((a as { tag: string }).tag).endsWith('/apps'))).toHaveLength(1);
        });

        it('come in soon after an update outside a catch-up, once for a burst; another chat’s update asks nothing', async () => {
            vi.useFakeTimers();
            onTestFinished(() => void vi.useRealTimers());
            const { transport, history } = await opened();
            updated(transport, { jid: 'mira@example.org' });
            await vi.advanceTimersByTimeAsync(5000);
            expect(transport.calls('message', 'history')).toHaveLength(1);
            for (let i = 0; i < 5; i++) updated(transport, { serial: i });
            await vi.advanceTimersByTimeAsync(5000);
            expect(transport.calls('message', 'history')).toHaveLength(2);
            transport.answer('message', 'history', json([said(120)]));
            await vi.advanceTimersByTimeAsync(0);
            expect(ts(history)).toEqual([100, 120, 200, 300]);
        });

        it('come in when paging back brings the app itself, whose updates were read before it', async () => {
            vi.useFakeTimers();
            onTestFinished(() => void vi.useRealTimers());
            const { transport, history } = await opened();
            history.loadOlder();
            transport.answer('message', 'history', json([app(50)]));
            await vi.advanceTimersByTimeAsync(5000);
            expect(transport.calls('message', 'history')).toHaveLength(3);
            transport.answer('message', 'history', json([app(50), row(100), said(150), row(200), row(300)]));
            await vi.advanceTimersByTimeAsync(0);
            expect(ts(history)).toEqual([50, 100, 150, 200, 300]);
        });

        it('go with the app deleted: <Deleted> names more than was asked for', async () => {
            const { transport, history } = await opened(false, [app(100), said(150), row(200)]);
            transport.event('message', 'Deleted', { acc: ACC, jid: CHAT, ids: ['x100', 'i150'] });
            await flush();
            expect(ts(history)).toEqual([200]);
        });
    });

    it('opens on the newest page, tagged <chat>/init, and pulls the connection state', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, CHAT, false);
        expect(transport.calls('message', 'history')[0]![0]).toEqual({
            acc: ACC,
            chat: CHAT,
            limit: 50,
            tag: `${CHAT}/init`,
            // The XEP-0201 scope: the timeline, without its threads' rows.
            thread: '',
        });
        expect(transport.calls('conn', 'pull')[0]![0]).toEqual({ acc: ACC, event: 'State' });
        expect(history.state.loadingOlder).toBe(true);
        transport.answer('message', 'history', json([row(200), row(100)]));
        await done;
        expect(ts(history)).toEqual([100, 200]);
        expect(history.state.atTail).toBe(true);
        expect(history.state.loadingOlder).toBe(false);
    });

    it('pages older with before:<oldest> and newer with after:<newest>, one request per direction', async () => {
        const { transport, history } = await opened();
        history.loadOlder();
        history.loadOlder();
        expect(transport.calls('message', 'history')).toHaveLength(2);
        expect(transport.calls('message', 'history')[1]![0]).toMatchObject({ before: 100, tag: `${CHAT}/old`, limit: 50 });
        transport.answer('message', 'history', json([row(50), row(60)]));
        await flush();
        expect(ts(history)).toEqual([50, 60, 100, 200, 300]);
        // At the tail there is nothing newer to page for.
        history.loadNewer();
        expect(transport.calls('message', 'history')).toHaveLength(2);
    });

    it('latches an older page that came back empty as the archive running dry', async () => {
        const { transport, history } = await opened();
        history.loadOlder();
        transport.answer('message', 'history', []);
        await flush();
        expect(history.state.olderExhausted).toBe(true);
    });

    it('keeps a failed direction quiet until Retry, and retries it on connected without a reload', async () => {
        const { transport, history } = await opened();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        history.loadOlder();
        transport.fail('message', 'history', 'item-not-found');
        await flush();
        expect(history.state.loadError).toContain('Not found');
        history.loadOlder();
        expect(transport.calls('message', 'history')).toHaveLength(2);
        transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(history.state.online).toBe(true);
        const again = transport.calls('message', 'history');
        expect(again).toHaveLength(3);
        expect(again[2]![0]).toMatchObject({ before: 100, tag: `${CHAT}/old` });
        // The rows stay: a retry is not a reload.
        expect(ts(history)).toEqual([100, 200, 300]);
        transport.answer('message', 'history', json([row(10)]));
        await flush();
        expect(history.state.loadError).toBe('');
    });

    it.each([
        ['You do not have access to that archive', undefined],
        ['Архив закрыт', { condition: 'forbidden', type: 'auth' }],
    ] as const)('a room that refuses a guest its archive opens empty at the tail, no error, and its live rows come (anotherim-js#202; %s)', async (words, detail) => {
        const ROOM = 'lobby@mux.another.im?join';
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        markGuestAccount(ACC, true);
        onTestFinished(() => markGuestAccount(ACC, false));
        const done = history.open(ACC, ROOM, true, true);
        transport.fail('message', 'history', words, detail && { ...detail });
        await done;
        expect(history.state).toMatchObject({ loadError: '', offlineWait: false, loadingOlder: false, atTail: true, olderExhausted: true, messages: [] });
        expect(history.inflight('init')).toBe(false);
        // Nothing asked again: not on Retry, not on a reconnect.
        history.retry();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('message', 'history')).toHaveLength(1);
        transport.event('message', 'New', { acc: ACC, jid: ROOM, timestamp: 400, message: row(400) as unknown as JsonValue });
        expect(ts(history)).toEqual([400]);
    });

    it('a room that refuses a member its archive still says so, as does a person\u2019s chat', async () => {
        const ROOM = 'lobby@mux.another.im?join';
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, ROOM, true, true);
        transport.fail('message', 'history', 'You do not have access to that archive');
        await done;
        expect(history.state.loadError).toBe('You do not have access to that archive');
        expect(history.state.olderExhausted).toBe(false);
    });

    it.each([
        ['remote-server-timeout', 'The server did not send the history'],
        ['service-unavailable', 'This server keeps no message history'],
        ['feature-not-implemented', 'This server keeps no message history'],
        ['forbidden', 'You have no access to this history'],
    ])('says why by the condition, whatever the words: %s', async (condition, said) => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, CHAT, false, true);
        transport.fail('message', 'history', 'Архив недоступен', { condition, type: 'cancel' });
        await done;
        expect(historyErrorText(history.state.loadError)).toBe(said);
    });

    it('a page and a jump the device could not store say so (libtacky 1.5)', async () => {
        const { transport, backend } = await fakeBackend();
        const told: string[] = [];
        const history = new ChatHistory(backend, new TackyApi(backend), { onNotSaved: (x) => told.push(x) });
        const done = history.open(ACC, CHAT, false, true);
        transport.fail('message', 'history', 'The messages could not be saved on this device');
        await done;
        expect(historyErrorText(history.state.loadError)).toBe('The messages could not be saved on this device');
        history.gotoTimestamp(100, 'remote');
        transport.fail('message', 'goto', 'The messages could not be saved on this device');
        await flush();
        expect(told).toEqual(['The messages could not be saved on this device']);
        // Another failure of a jump is not that one: it lands nowhere, as before.
        history.gotoTimestamp(100, 'remote');
        transport.fail('message', 'goto', 'nope');
        await flush();
        expect(told).toHaveLength(1);
    });

    it('a person\u2019s chat whose archive refuses us still says so', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, CHAT, false, true);
        transport.fail('message', 'history', 'You do not have access to that archive');
        await done;
        expect(history.state.loadError).toBe('You do not have access to that archive');
    });

    it('offline, a page that failed waits for the network with no error, and is asked again on connected', async () => {
        const { transport, history } = await opened();
        transport.event('conn', 'State', { acc: ACC, state: 'offline' });
        history.loadOlder();
        transport.fail('message', 'history', 'the account is not connected');
        await flush();
        expect(history.state).toMatchObject({ loadError: '', offlineWait: true, olderExhausted: false, loadingOlder: false });
        // Scrolling up again asks nothing more while it waits.
        history.loadOlder();
        expect(transport.calls('message', 'history')).toHaveLength(2);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        const again = transport.calls('message', 'history');
        expect(again).toHaveLength(3);
        expect(again[2]![0]).toMatchObject({ before: 100, tag: `${CHAT}/old` });
        expect(history.state.offlineWait).toBe(false);
        transport.answer('message', 'history', json([row(10)]));
        await flush();
        expect(ts(history)).toEqual([10, 100, 200, 300]);
    });

    it('cancels what is out for a chat when another one opens, and drops the late reply', async () => {
        const { transport, history } = await opened();
        history.loadOlder();
        const late = transport.calls('message', 'history')[1]![1]!;
        void history.open(ACC, 'mira@example.org', false);
        expect(transport.calls('message', 'cancel')).toEqual([[{ acc: ACC, tag: `${CHAT}/old` }, undefined]]);
        transport.deliver(['result', late, json([row(1)])]);
        await flush();
        expect(history.state.chat).toBe('mira@example.org');
        expect(history.state.messages).toEqual([]);
    });
});

describe('ChatHistory live events', () => {
    it('inserts <New> at the tail, lands it during a catch-up too, and never another chat\'s', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: row(400) as unknown as JsonValue });
        expect(ts(history)).toEqual([100, 200, 300, 400]);
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        expect(history.state.catchupBusy).toBe(true);
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 500, message: row(500) as unknown as JsonValue });
        expect(ts(history)).toEqual([100, 200, 300, 400, 500]); // on screen while the bracket is open
        // Another chat's row never lands here.
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '' });
        transport.event('message', 'New', { acc: ACC, jid: 'x@y', timestamp: 600, message: row(600) as unknown as JsonValue });
        expect(ts(history)).toEqual([100, 200, 300, 400, 500]);
    });

    it("lets go of a catch-up bracket its stream's loss left open, for the chat open and any opened after (review FR-JS L1)", async () => {
        const { transport, history } = await opened();
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        expect(history.state.catchupBusy).toBe(true);
        transport.event('conn', 'Disconnected', { acc: ACC });
        expect(history.state.catchupBusy).toBe(false);
        expect(history.state.settling).toBe(false);
        // Another account's drop leaves this one's bracket.
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('conn', 'Disconnected', { acc: 'mira@example.org' });
        expect(history.state.catchupBusy).toBe(true);
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(history.state.catchupBusy).toBe(false);
    });

    it('a drop inside a catch-up draws the ticks held, so the next catch-up puts none of them over newer ones', async () => {
        const { transport, history } = await opened();
        const tick = () => history.state.messages.find((m) => m.timestamp === 200)?.remote_status;
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, remote_status: 'delivered' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(tick()).toBe('delivered');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, remote_status: 'read' });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT });
        expect(tick()).toBe('read');
    });

    it('takes a <New> in a thread with no root here onto the timeline, and leaves one in a rooted thread to its pane', async () => {
        const { transport, history } = await opened(true);
        // Cheogram's reply in a room: a thread of a new id, which no row here is the root of.
        transport.event('message', 'New', {
            acc: ACC,
            jid: CHAT,
            timestamp: 400,
            message: row(400, { thread: '8c1f-uuid', reply_id: 'S-OURS', reply_to_ts: 300 }) as unknown as JsonValue,
        });
        // A reply in a thread opened here, from the row at 300.
        transport.event('message', 'New', {
            acc: ACC,
            jid: CHAT,
            timestamp: 500,
            message: row(500, { thread: 'S-OURS', thread_root_ts: 300 }) as unknown as JsonValue,
        });
        expect(ts(history)).toEqual([100, 200, 300, 400]);
    });

    it('with every row in scope ("Threads" off), pages with no thread argument and takes every <New> and tail', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend));
        const done = history.open(ACC, CHAT, true, false, null);
        expect(transport.calls('message', 'history')[0]![0]).toEqual({ acc: ACC, chat: CHAT, limit: 50, tag: `${CHAT}/init` });
        transport.answer('message', 'history', json([row(100), row(200, { thread: 'S-OURS', thread_root_ts: 100 }), row(300)]));
        await done;
        expect(history.state.thread).toBeNull();
        transport.event('message', 'New', {
            acc: ACC,
            jid: CHAT,
            timestamp: 400,
            message: row(400, { thread: 'S-OURS', thread_root_ts: 100 }) as unknown as JsonValue,
        });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 500, message: row(500) as unknown as JsonValue });
        expect(ts(history)).toEqual([100, 200, 300, 400, 500]);
        history.loadOlder();
        const older = transport.calls('message', 'history')[1]![0]!;
        expect(older).toMatchObject({ before: 100, tag: `${CHAT}/old` });
        expect('thread' in older).toBe(false);
        // A tail in a thread is this window's newest too.
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, thread: 'S-OURS', timestamp: 500 });
        expect(history.state.atTail).toBe(true);
    });

    it('holds the peer\'s ticks through a catch-up and draws them in one go when it is done; a server status is shown at once', async () => {
        const { transport, history } = await opened(false, [row(100, { is_outgoing: true }), row(200, { is_outgoing: true }), row(300)]);
        const redraws = vi.fn();
        history.subscribe(redraws);
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        redraws.mockClear();
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, remote_status: 'delivered' });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, remote_status: 'read' });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, remote_status: 'read' });
        expect(redraws).not.toHaveBeenCalled();
        expect(history.state.messages[0]!.remote_status).toBeUndefined();
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, server_status: '' });
        expect(history.state.messages[1]!.server_status).toBe('');
        redraws.mockClear();
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '' });
        expect(history.state.messages.map((m) => m.remote_status)).toEqual(['read', 'read', undefined]);
        // One redraw for the ticks, one for the bracket closing.
        expect(redraws).toHaveBeenCalledTimes(2);
    });

    it('a row that landed live mid-sync is shown at once, and the reconcile pages from beneath it', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        // Our own send, stored and emitted while the sync runs.
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 500, message: row(500) as unknown as JsonValue });
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 500 });
        expect(ts(history)).toEqual([100, 200, 300, 500]);
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT });
        // Not after 500: what the sync stored sits between 300 and our row.
        expect(transport.calls('message', 'history')[1]![0]).toMatchObject({ after: 300, tag: `${CHAT}/catchup` });
        transport.answer('message', 'history', json([row(400), row(500)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 400, 500]);
        expect(history.state.atTail).toBe(true);
        // With the bracket closed a live row is as good as a page: the next
        // reconcile starts from it.
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 600, message: row(600) as unknown as JsonValue });
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 700 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT });
        expect(transport.calls('message', 'history')[2]![0]).toMatchObject({ after: 600, tag: `${CHAT}/catchup` });
    });

    it('a sync that stored rows older than our own send starts the window over, so the replies show beneath it', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300 });
        // Our send on a link that was silently dead, outside any catch-up.
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 400, message: row(400) as unknown as JsonValue });
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 400 });
        const before = transport.calls('message', 'history').length;
        // The reconnect's sync stores the replies the server held, under
        // their archive stamps, beneath our row, and tells this chat so
        // before the account's close.
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 2 });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 2 });
        const calls = transport.calls('message', 'history');
        expect(calls).toHaveLength(before + 1);
        expect(calls.at(-1)![0]).not.toHaveProperty('after');
        transport.answer('message', 'history', json([row(100), row(200), row(300), row(350), row(380), row(400)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 350, 380, 400]);
        expect(history.state.atTail).toBe(true);
    });

    it('keeps the rows on screen while a sync that stored rows reads the newest page again, then swaps it in', async () => {
        // The user, 2026-10-21: in every chat the stored messages vanished
        // when the catch-up stored something and came back only when the
        // page read after it landed, which is as late as the catch-up's end.
        const { transport, history } = await opened(false, [row(100), row(200), row(300), row(400)]);
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 400 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 2 });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 2 });
        // Nothing vanishes while the page is out, and no "loading older" spinner.
        expect(ts(history)).toEqual([100, 200, 300, 400]);
        expect(history.state.loadingOlder).toBe(false);
        expect(history.state.atTail).toBe(true);
        const ask = transport.calls('message', 'history').at(-1)![0];
        expect(ask).not.toHaveProperty('after');
        expect(ask).not.toHaveProperty('before');
        // A row that lands live while the page is out stays too.
        transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 600, message: row(600) as unknown as JsonValue });
        expect(ts(history)).toEqual([100, 200, 300, 400, 600]);
        // The newest page has both rows the sync stored, beneath our rows,
        // and starts at a row the window holds: the row below it (100)
        // stays, nothing can sit between it and the page.
        transport.answer('message', 'history', json([row(200), row(300), row(350), row(380), row(400)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 350, 380, 400, 600]);
        expect(history.state.atTail).toBe(true);
        expect(history.state.olderExhausted).toBe(false);
        // The rows that window holds were read from the store: the next
        // reconcile pages from the page's newest, not from the live row.
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 700 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 0 });
        expect(transport.calls('message', 'history').at(-1)![0]).toMatchObject({ after: 400, tag: `${CHAT}/catchup` });
    });

    it("reads the newest page once for a walk that told this chat its rows and then closed with every chat's total", async () => {
        const { transport, history } = await opened(false, [row(100), row(200), row(300)]);
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300 });
        const before = transport.calls('message', 'history').length;
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 2 });
        // The close carries the whole walk's count, other chats' rows with
        // this one's: nothing more for this window to read.
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 40 });
        expect(transport.calls('message', 'history')).toHaveLength(before + 1);
        expect(transport.calls('message', 'cancel')).toHaveLength(0);
        expect(history.state.catchupBusy).toBe(false);
        transport.answer('message', 'history', json([row(100), row(200), row(250), row(300)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 250, 300]);
        // The next walk that tells this chat nothing still reconciles on its close.
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 400 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 0 });
        expect(transport.calls('message', 'history').at(-1)![0]).toMatchObject({ after: 300, tag: `${CHAT}/catchup` });
    });

    it('keeps the window when the page read again after a sync fails, and reads it again on reconnect', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 1 });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 1 });
        const n = transport.calls('message', 'history').length;
        transport.fail('message', 'history', 'storage busy');
        await flush();
        expect(ts(history)).toEqual([100, 200, 300]);
        expect(history.state.loadError).toBe('');
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(transport.calls('message', 'history')).toHaveLength(n + 1);
        transport.answer('message', 'history', json([row(100), row(200), row(250), row(300)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 250, 300]);
    });

    it('a sync that stored nothing leaves the window as it is', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 300 });
        const before = transport.calls('message', 'history').length;
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 0 });
        expect(transport.calls('message', 'history')).toHaveLength(before);
        expect(ts(history)).toEqual([100, 200, 300]);
    });

    it('reconciles after catch-up with a catchup page after the newest row; one that stops short of the tail restarts from the newest page', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 900 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT });
        expect(transport.calls('message', 'history')[1]![0]).toMatchObject({ after: 300, tag: `${CHAT}/catchup` });
        transport.answer('message', 'history', json([row(400)]));
        await flush();
        // Not appended, and the window kept on screen while the newest
        // page is read again.
        expect(ts(history)).toEqual([100, 200, 300]);
        const init = transport.calls('message', 'history')[2]![0];
        expect(init).not.toHaveProperty('after');
        expect(init).not.toHaveProperty('before');
        transport.answer('message', 'history', json([row(300), row(400), row(900)]));
        await flush();
        // The page starts at 300, which the window holds: the rows below it stay.
        expect(ts(history)).toEqual([100, 200, 300, 400, 900]);
        expect(history.state.atTail).toBe(true);
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 1000 });
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT });
        expect(transport.calls('message', 'history')[3]![0]).toMatchObject({ after: 900, tag: `${CHAT}/catchup` });
        transport.answer('message', 'history', json([row(950), row(1000)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 400, 900, 950, 1000]);
    });

    // Review 2026-11-08 J2: a reader paged back hundreds of rows lost them
    // to every reconnect whose catch-up stored a row for any chat.
    async function pagedBack() {
        const page1 = Array.from({ length: 5 }, (_, i) => row(1000 + i * 100));
        const opened_ = await opened(false, page1);
        const { transport, history } = opened_;
        transport.event('message', 'Tail', { acc: ACC, jid: CHAT, timestamp: 1400 });
        history.loadOlder();
        transport.answer('message', 'history', json([row(500), row(600), row(700), row(800), row(900)]));
        await flush();
        history.loadOlder();
        transport.answer('message', 'history', json([]));
        await flush();
        expect(ts(history)).toEqual([500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400]);
        expect(history.state.olderExhausted).toBe(true);
        expect(history.state.atTail).toBe(true);
        return opened_;
    }

    it("leaves a paged-back window alone when the account's catch-up stored rows only for other chats", async () => {
        const { transport, history } = await pagedBack();
        const before = transport.calls('message', 'history').length;
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: 'other@another.im', count: 7 });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 7 });
        // Nothing read again: the tail is where the window ends.
        expect(transport.calls('message', 'history')).toHaveLength(before);
        expect(ts(history)).toEqual([500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400]);
        expect(history.state.olderExhausted).toBe(true);
    });

    it('keeps the rows a reader paged back to when the page read again holds all this chat stored', async () => {
        const { transport, history } = await pagedBack();
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 2 });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: '', count: 9 });
        expect(transport.calls('message', 'history').at(-1)![0]).not.toHaveProperty('before');
        transport.answer('message', 'history', json([row(1100), row(1200), row(1300), row(1350), row(1400), row(1500)]));
        await flush();
        expect(ts(history)).toEqual([500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1350, 1400, 1500]);
        expect(history.state.olderExhausted).toBe(true);
        expect(history.state.atTail).toBe(true);
    });

    it('drops the rows below the page read again when a stored row may sit beneath it', async () => {
        const { transport, history } = await pagedBack();
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        // Three stored, two on the page: the third is older than the page.
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 3 });
        transport.answer('message', 'history', json([row(1100), row(1200), row(1300), row(1350), row(1400), row(1500)]));
        await flush();
        expect(ts(history)).toEqual([1100, 1200, 1300, 1350, 1400, 1500]);
        expect(history.state.olderExhausted).toBe(false);
    });

    it('drops the rows below the page read again when the page does not reach them', async () => {
        const { transport, history } = await pagedBack();
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: CHAT });
        transport.event('message', 'CatchupDone', { acc: ACC, jid: CHAT, count: 2 });
        transport.answer('message', 'history', json([row(1450), row(1500)]));
        await flush();
        expect(ts(history)).toEqual([1450, 1500]);
        expect(history.state.olderExhausted).toBe(false);
    });

    it('ignores the account-wide bracket in a room', async () => {
        const { transport, history } = await opened(true);
        transport.event('message', 'CatchupStarted', { acc: ACC, jid: '' });
        expect(history.state.catchupBusy).toBe(false);
    });

    it('merges a <Status> field that is present even when empty, and re-keys on <Confirmed>', async () => {
        const { transport, history } = await opened(false, [row(100, { is_outgoing: true, server_status: 'pending', fail_reason: 'x' }), row(200)]);
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, fail_reason: '' });
        expect(history.state.messages[0]!.fail_reason).toBe('');
        expect(history.state.messages[0]!.server_status).toBe('pending');
        transport.event('message', 'Confirmed', { acc: ACC, jid: CHAT, timestamp: 100, newtimestamp: 250, server_status: '' });
        expect(ts(history)).toEqual([200, 250]);
        expect(history.state.messages[1]!.server_status).toBe('');
    });

    it("keeps a failure's words from its <Status>, and forgets them when the row goes again", async () => {
        const { transport, history } = await opened(false, [row(100, { is_outgoing: true, server_status: 'uploading' })]);
        transport.event('message', 'Status', {
            acc: ACC,
            jid: CHAT,
            timestamp: 100,
            server_status: 'failed',
            fail_reason: 'upload',
            error: 'file exceeds server limit (11534336 > 10485760)',
        });
        expect(history.state.messages[0]).toMatchObject({ server_status: 'failed', error: 'file exceeds server limit (11534336 > 10485760)' });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, server_status: 'uploading', fail_reason: '' });
        expect(history.state.messages[0]!.server_status).toBe('uploading');
        expect(history.state.messages[0]!.error).toBeUndefined();
    });

    it('fails a room send that could not be encrypted, naming who <MembersUnreachable> said stopped it', async () => {
        const own = (ts: number) => row(ts, { is_outgoing: true, server_status: 'pending', encryption: 'omemo' });
        const { transport, history } = await opened(true, [own(100), own(200)]);
        // tacky tells who first, then fails the row with `encrypt`.
        transport.event('omemo', 'MembersUnreachable', {
            acc: ACC,
            jid: CHAT,
            members: [
                { jid: 'reed@example.net', reason: 'no_devices' },
                { jid: 'lena@example.org', reason: 'downgrade' },
            ],
        });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, server_status: 'failed', fail_reason: 'encrypt' });
        expect(history.state.messages[0]).toMatchObject({
            server_status: 'failed',
            fail_reason: 'encrypt',
            error: 'Could not encrypt for reed@example.net, lena@example.org',
        });
        // Used once: a later failure without its own event is the plain encrypt failure.
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, server_status: 'failed', fail_reason: 'encrypt' });
        expect(history.state.messages[1]).toMatchObject({ server_status: 'failed', fail_reason: 'encrypt' });
        expect(history.state.messages[1]!.error).toBeUndefined();
    });

    it('shows a message OMEMO could not open by the row tacky writes, <DecryptFailed>\'s text as its body', async () => {
        const { transport, history } = await opened();
        const text = '[OMEMO] Message not encrypted for this device';
        transport.event('omemo', 'DecryptFailed', { acc: ACC, jid: CHAT, device: 1234, reason: 'not_for_us', text });
        // The event alone changes nothing: the code word is never shown.
        expect(ts(history)).toEqual([100, 200, 300]);
        transport.event('message', 'New', {
            acc: ACC,
            jid: CHAT,
            message: row(400, { encryption: 'omemo', content: { type: 'text', body: text } }) as unknown as JsonValue,
        });
        expect(ts(history)).toEqual([100, 200, 300, 400]);
        expect(messageBody(history.state.messages[3]!)).toBe(text);
    });

    it('a room send that went to the others fails no row, and its <Status> names whom it left out (issue 12)', async () => {
        const own = (ts: number) => row(ts, { is_outgoing: true, server_status: 'pending', encryption: 'omemo' });
        const { transport, history } = await opened(true, [own(100), own(200)]);
        transport.event('omemo', 'MembersUnreachable', { acc: ACC, jid: CHAT, members: [{ jid: 'reed@example.net', reason: 'no_usable_device' }], sent: true });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, server_status: 'pending', omemo_profiles: ['v2'], omemo_left_out: ['reed@example.net'] });
        expect(history.state.messages[0]).toMatchObject({ server_status: 'pending', omemo_left_out: ['reed@example.net'] });
        // A later failure of another kind is not dressed in those names.
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 200, server_status: 'failed', fail_reason: 'encrypt' });
        expect(history.state.messages[1]!.error).toBeUndefined();
    });

    it('hears <MembersUnreachable> only for its own room', async () => {
        const { transport, history } = await opened(true, [row(100, { is_outgoing: true, server_status: 'pending' })]);
        transport.event('omemo', 'MembersUnreachable', { acc: ACC, jid: 'other@muc.x', members: [{ jid: 'x@y', reason: 'no_devices' }] });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, server_status: 'failed', fail_reason: 'encrypt' });
        expect(history.state.messages[0]!.error).toBeUndefined();
        expect(history.state.messages[0]!.fail_reason).toBe('encrypt');
    });

    it('turns a retracted row into a tombstone and swaps an edited one whole', async () => {
        const { transport, history } = await opened();
        transport.event('message', 'Retracted', { acc: ACC, jid: CHAT, timestamp: 100 });
        expect(history.state.messages[0]!.retracted).toBe(true);
        expect(history.state.messages[0]!.content).toBeUndefined();
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 200, message: row(200, { edited: true }) as unknown as JsonValue });
        expect(history.state.messages[1]!.edited).toBe(true);
    });

    it('drops the old words\' styling and mentions when a caption folds in or changes (fix/captions)', async () => {
        const media = (caption: string, over: Partial<Message> = {}) =>
            row(200, { is_outgoing: true, content: { type: 'media', caption, attachments: [] } as unknown as Message['content'], ...over });
        const old = media('*old* words', {
            styled: [{ type: 'paragraph', text: 'old words' }] as unknown as Message['styled'],
            mentions: [{ begin: 0, end: 3, uri: 'xmpp:x@y' }] as unknown as Message['mentions'],
            caption_ts: 201,
        });
        const { transport, history } = await opened(true, [row(100), old]);
        // The new caption has no directive and no mention: the row says none.
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 200, message: media('new words', { caption_ts: 205 }) as unknown as JsonValue });
        const m = history.state.messages[1]!;
        expect(messageBody(m)).toBe('new words');
        expect(m.styled).toBeUndefined();
        expect(m.mentions).toBeUndefined();
        expect(m.caption_ts).toBe(205);
        // A patch without the words (no content) leaves them alone.
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 100, message: { timestamp: 100, edited: true } as unknown as JsonValue });
        expect(messageBody(history.state.messages[0]!)).toBe('m100');
    });

    it("takes a reply's reply_fallback from the edited row alone, so a quote put first shows (#131)", async () => {
        const reply = (body: string, over: Partial<Message> = {}) =>
            row(200, { reply_id: 'oid-1', reply_to_ts: 100, content: { type: 'text', body }, ...over });
        const { transport, history } = await opened(false, [row(100), reply('> asked\nmine')]);
        // libtacky's correction says its words hold no quote to cut.
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 200, message: reply('> my own line\nmine', { edited: true, reply_fallback: true }) as unknown as JsonValue });
        expect(messageBody(history.state.messages[1]!)).toBe('> my own line\nmine');
        // And one whose quote is unmarked (the field absent) is cut again.
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 200, message: reply('> asked\nmine, edited', { edited: true }) as unknown as JsonValue });
        expect(history.state.messages[1]!.reply_fallback).toBeUndefined();
        expect(messageBody(history.state.messages[1]!)).toBe('mine, edited');
    });
});

describe('ChatHistory jumps', () => {
    it('jumps to a reply target with gotoReply, replaces the window when the anchor is not on it, and highlights it', async () => {
        vi.useFakeTimers();
        try {
            const { transport, history } = await opened(false, [row(100), row(200, { reply_id: 'oid-1', reply_to: 'x@y' })]);
            const seen: string[] = [];
            history.onAnchored((t) => seen.push(t));
            history.gotoReply('@200');
            expect(transport.calls('message', 'goto_reply')[0]![0]).toEqual({
                acc: ACC,
                chat: CHAT,
                reply_id: 'oid-1',
                reply_to: 'x@y',
                limit: 50,
                tag: `${CHAT}/goto`,
                thread: '',
            });
            // The anchor is a stamp; the row at it is named by its id.
            transport.answer('message', 'goto_reply', { anchor: 20, messages: json([row(10, { id: 'r10' }), row(20, { id: 'r20' }), row(30, { id: 'r30' })]) });
            await vi.advanceTimersByTimeAsync(0);
            expect(ts(history)).toEqual([10, 20, 30]);
            expect(history.state.atTail).toBe(false);
            expect(history.state.highlight).toBe('r20');
            expect(seen).toEqual(['r20']);
            vi.advanceTimersByTime(HIGHLIGHT_MS);
            expect(history.state.highlight).toBe('');
            // Off the tail, live rows wait for the forward paging.
            transport.event('message', 'New', { acc: ACC, jid: CHAT, timestamp: 999, message: row(999) as unknown as JsonValue });
            expect(ts(history)).toEqual([10, 20, 30]);
            history.loadNewer();
            expect(transport.calls('message', 'history').at(-1)![0]).toMatchObject({ after: 30, tag: `${CHAT}/new` });
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the window when the anchor is already on it, and a row that answers nothing goes nowhere', async () => {
        const { transport, history } = await opened();
        history.gotoTimestamp(200);
        expect(transport.calls('message', 'goto')[0]![0]).toEqual({
            acc: ACC,
            chat: CHAT,
            date: 200,
            limit: 50,
            tag: `${CHAT}/goto`,
            source: 'local',
            thread: '',
        });
        transport.answer('message', 'goto', { anchor: 200, messages: json([row(200)]) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300]);
        expect(history.state.atTail).toBe(true);
        history.gotoReply('@300');
        expect(transport.calls('message', 'goto_reply')).toHaveLength(0);
    });

    it('says a jump that failed landed nowhere, so a view waiting on it lets go (review FR-JS L2)', async () => {
        const { transport, history } = await opened();
        const landed: string[] = [];
        history.onAnchored((k) => landed.push(k));
        history.gotoTimestamp(250, 'local', false);
        transport.fail('message', 'goto', 'busy');
        await flush();
        expect(landed).toEqual(['']);
        expect(ts(history)).toEqual([100, 200, 300]);
        expect(history.state.highlight).toBe('');
    });

    it('reads the newest page again for a tap on the open chat, the window kept until it lands', async () => {
        const { transport, history } = await opened();
        const before = transport.calls('message', 'history').length;
        history.reread();
        expect(ts(history)).toEqual([100, 200, 300]);
        expect(transport.calls('message', 'history')).toHaveLength(before + 1);
        transport.answer('message', 'history', json([row(100), row(200), row(300), row(400)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 400]);
        // off the tail, the view's own go-to-newest does it
        history.gotoTimestamp(100, 'local', false);
        transport.answer('message', 'goto', { anchor: 100, messages: json([row(100)]), more_after: true } as unknown as JsonValue);
        await flush();
        const n = transport.calls('message', 'history').length;
        if (!history.state.atTail) {
            history.reread();
            expect(transport.calls('message', 'history')).toHaveLength(n);
        }
    });

    it('goes back to the newest page from a jump', async () => {
        const { transport, history } = await opened();
        history.resetToBottom();
        expect(history.state.messages).toEqual([]);
        expect(transport.calls('message', 'history').at(-1)![0]).toMatchObject({ tag: `${CHAT}/init` });
    });
});

/*
 * Message.untrusted_sender is read by libtacky when it serves a row, so a
 * trust decision changes it: the window reads its rows again after
 * `omemo <TrustList>` / `<TrustChanged>` for the chat and takes the flag.
 */
describe('ChatHistory and untrusted_sender', () => {
    const sealed = (ts: number, over: Partial<Message> = {}) => row(ts, { encryption: 'omemo', sender_fp: 'aa', ...over });

    it('reads the window again from its oldest sealed row after <TrustChanged>, and takes the flag both ways', async () => {
        const { transport, history } = await opened(false, [row(100), sealed(200, { untrusted_sender: true }), sealed(300)]);
        transport.event('omemo', 'TrustChanged', { acc: ACC, jid: CHAT, device: 7, state: 'trusted' });
        // The <TrustList> that follows the same decision is gathered into one read.
        transport.event('omemo', 'TrustList', { acc: ACC, jid: CHAT, trustList: [] });
        await flush();
        const reads = transport.calls('message', 'history');
        expect(reads).toHaveLength(2);
        expect(reads[1]![0]).toEqual({ acc: ACC, chat: CHAT, after: 199, limit: 2, tag: `${CHAT}/trust`, thread: '' });
        transport.answer('message', 'history', json([sealed(200), sealed(300, { untrusted_sender: true })]));
        await flush();
        expect(history.state.messages.map((m) => m.untrusted_sender === true)).toEqual([false, false, true]);
        expect('untrusted_sender' in history.state.messages[1]!).toBe(false);
    });

    it("follows a room's list, our own account's and blind trust, and nobody else's", async () => {
        const { transport } = await opened(true, [sealed(100)]);
        transport.event('omemo', 'TrustList', { acc: ACC, jid: 'mira@example.org', trustList: [] });
        transport.event('omemo', 'TrustList', { acc: 'other@example.org', jid: CHAT, trustList: [] });
        await flush();
        expect(transport.calls('message', 'history')).toHaveLength(1);
        transport.event('omemo', 'TrustList', { acc: ACC, jid: CHAT, trustList: [] });
        await flush();
        expect(transport.calls('message', 'history')).toHaveLength(2);
        transport.answer('message', 'history', json([sealed(100)]));
        transport.event('omemo', 'TrustList', { acc: ACC, jid: ACC, trustList: [] });
        await flush();
        expect(transport.calls('message', 'history')).toHaveLength(3);
        transport.answer('message', 'history', json([sealed(100)]));
        transport.event('omemo', 'BlindTrust', { acc: ACC, value: 0 });
        await flush();
        expect(transport.calls('message', 'history')).toHaveLength(4);
    });

    it('reads a Delta Chat window again once its contact was written to, verified or had a key taken, while a signed row is marked (libtacky 1.5)', async () => {
        const mail = (ts: number, over: Partial<Message> = {}) => row(ts, { encryption: 'openpgp', sender_fp: 'pgp:AA', ...over });
        const { transport, history } = await opened(false, [mail(100, { untrusted_sender: true }), mail(200, { sender_fp: '', untrusted_sender: true })]);
        const reads = () => transport.calls('message', 'history').length;
        // Another chat's line, and theirs here, change nothing.
        transport.event('message', 'Status', { acc: ACC, jid: 'mira@example.org', timestamp: 5, server_status: '' });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, message: mail(300) as unknown as JsonValue });
        await flush();
        expect(reads()).toBe(1);
        const mine = mail(400, { is_outgoing: true, server_status: 'pending' });
        transport.event('message', 'New', { acc: ACC, jid: CHAT, message: mine as unknown as JsonValue });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 400, server_status: '' });
        await flush();
        expect(reads()).toBe(2);
        transport.answer('message', 'history', json([mail(100), mail(200, { sender_fp: '', untrusted_sender: true }), mail(300), mine]));
        await flush();
        expect(history.state.messages.map((m) => m.untrusted_sender === true)).toEqual([false, true, false, false]);
        // Only an unsigned one is marked now, and stays so: nothing more is asked.
        transport.event('chatmail', 'Verified', { acc: ACC, jid: CHAT, fpr: 'AA' });
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 400, server_status: '' });
        await flush();
        expect(reads()).toBe(2);
    });

    it('asks nothing for a window without a sealed row', async () => {
        const { transport } = await opened();
        transport.event('omemo', 'TrustChanged', { acc: ACC, jid: CHAT, device: 7, state: 'untrusted' });
        await flush();
        expect(transport.calls('message', 'history')).toHaveLength(1);
    });

    it('drops the flag from a row re-sent without it', async () => {
        const { transport, history } = await opened(false, [sealed(100, { untrusted_sender: true })]);
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 100, message: sealed(100) as unknown as JsonValue });
        expect(history.state.messages[0]!.untrusted_sender).toBeUndefined();
    });

    it('takes the reason (`unlisted`) with the flag, by a patch, an <Edited> and a read again, and lets it go the same ways', async () => {
        const { transport, backend } = await fakeBackend();
        const inserted = vi.fn();
        const history = new ChatHistory(backend, new TackyApi(backend), { onInserted: (rows) => inserted(rows.map((m) => m.timestamp)) });
        const done = history.open(ACC, CHAT, false);
        transport.answer('message', 'history', json([sealed(100), sealed(200)]));
        await done;
        inserted.mockClear();
        const marks = () => history.state.messages.map((m) => [m.untrusted_sender, m.untrusted_reason]);
        const none = [undefined, undefined];
        const unlisted = { untrusted_sender: true, untrusted_reason: 'unlisted' };
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, ...unlisted });
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 200, message: sealed(200, unlisted) as unknown as JsonValue });
        expect(marks()).toEqual([[true, 'unlisted'], [true, 'unlisted']]);
        expect(inserted).not.toHaveBeenCalled();
        // On the list again: the usual rules, and its files are judged as a new row's.
        transport.event('message', 'Status', { acc: ACC, jid: CHAT, timestamp: 100, untrusted_sender: false, untrusted_reason: '' });
        expect(marks()).toEqual([none, [true, 'unlisted']]);
        expect(inserted.mock.calls).toEqual([[[100]]]);
        // The reason alone goes: the key is one nobody decided about.
        transport.event('omemo', 'TrustList', { acc: ACC, jid: CHAT, trustList: [] });
        await flush();
        transport.answer('message', 'history', json([sealed(100, unlisted), sealed(200, { untrusted_sender: true })]));
        await flush();
        expect(marks()).toEqual([[true, 'unlisted'], [true, undefined]]);
        expect(inserted.mock.calls).toEqual([[[100]], [[200]]]);
        transport.event('message', 'Edited', { acc: ACC, jid: CHAT, timestamp: 100, message: sealed(100) as unknown as JsonValue });
        expect(marks()).toEqual([none, [true, undefined]]);
        expect(inserted.mock.calls.at(-1)).toEqual([[100]]);
    });
});

describe('ChatHistory reachBack (the store\'s rows under a first page a hole cut short)', () => {
    it('draws the local rows around the stamp under the window and asks the archive for the stretch between', async () => {
        const { transport, history } = await opened(false, [row(900), row(1000)]);
        history.reachBack(300);
        // A page back waits for them: it would ask the archive across the hole.
        history.loadOlder();
        expect(transport.calls('message', 'history')).toHaveLength(1);
        expect(transport.calls('message', 'goto')[0]![0]).toMatchObject({ date: 300, source: 'local', tag: `${CHAT}/below` });
        expect(history.state.loadingOlder).toBe(false);
        transport.answer('message', 'goto', { anchor: 300, messages: json([row(100), row(200), row(300)]) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 900, 1000]);
        expect(history.state.atTail).toBe(true);
        // The gap, from its upper edge down, no pill for it.
        expect(transport.calls('message', 'history')[1]![0]).toMatchObject({ before: 900, tag: `${CHAT}/gap` });
        expect(history.state.loadingOlder).toBe(false);
        transport.answer('message', 'history', json([row(200), row(300), row(500), row(700)]));
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 500, 700, 900, 1000]);
        // It reached the lower edge: no more asked.
        expect(transport.calls('message', 'history')).toHaveLength(2);
    });

    it('asks for no gap when the local rows meet the window, and pages back when the store has none below', async () => {
        const { transport, history } = await opened(false, [row(300), row(400)]);
        history.reachBack(250);
        transport.answer('message', 'goto', { anchor: 200, messages: json([row(100), row(200), row(300)]) });
        await flush();
        expect(ts(history)).toEqual([100, 200, 300, 400]);
        expect(transport.calls('message', 'history')).toHaveLength(1);

        const b = await opened(false, [row(300), row(400)]);
        b.history.reachBack(250);
        b.transport.answer('message', 'goto', { anchor: 300, messages: json([row(300), row(400)]) });
        await flush();
        expect(b.transport.calls('message', 'history')[1]![0]).toMatchObject({ before: 300, tag: `${CHAT}/old` });
    });

    it('drops the gap when the window lost an edge, and pages down it again on a retry after a failure', async () => {
        const { transport, history } = await opened(false, [row(900), row(1000)]);
        history.reachBack(300);
        transport.answer('message', 'goto', { anchor: 300, messages: json([row(200), row(300)]) });
        await flush();
        transport.fail('message', 'history', 'offline');
        await flush();
        expect(history.state.loadError).toBe('');
        history.retry();
        expect(transport.calls('message', 'history')).toHaveLength(3);
        expect(transport.calls('message', 'history')[2]![0]).toMatchObject({ before: 900, tag: `${CHAT}/gap` });
        // Jumped away meanwhile: the window is another, the gap with it.
        history.gotoTimestamp(5000);
        transport.answer('message', 'goto', { anchor: 5000, messages: json([row(5000)]) });
        await flush();
        transport.answer('message', 'history', json([row(500)]));
        await flush();
        expect(ts(history)).toEqual([5000]);
    });
});

describe('ChatHistory: the first page a hole cut short (HistoryHooks.readPoint)', () => {
    it('asks the read point ahead of the page and comes with the store\'s rows below it, one window', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend), { readPoint: true });
        const done = history.open(ACC, CHAT, false);
        expect(transport.calls('message', 'own_read')).toHaveLength(1);
        transport.answer('message', 'own_read', { timestamp: 300, unread: 2 });
        transport.answer('message', 'history', json([row(900), row(1000)]));
        await flush();
        // Still the first page's: nothing drawn yet, and no page back across the hole.
        expect(transport.calls('message', 'goto')[0]![0]).toMatchObject({ date: 300, source: 'local', tag: `${CHAT}/init` });
        expect(history.state.messages).toEqual([]);
        expect(history.state.loadingOlder).toBe(true);
        transport.answer('message', 'goto', { anchor: 300, messages: json([row(200), row(300)]) });
        await done;
        expect(ts(history)).toEqual([200, 300, 900, 1000]);
        expect(history.state.atTail).toBe(true);
        expect(history.state.loadingOlder).toBe(false);
        expect(transport.calls('message', 'history')[1]![0]).toMatchObject({ before: 900, tag: `${CHAT}/gap` });
        expect(history.readPoint(ACC, CHAT)).not.toBeNull();
    });

    it('draws a full first page, or one reaching the read point, as it comes', async () => {
        const { transport, backend } = await fakeBackend();
        const history = new ChatHistory(backend, new TackyApi(backend), { readPoint: true });
        const done = history.open(ACC, CHAT, false);
        transport.answer('message', 'own_read', { timestamp: 100, unread: 1 });
        transport.answer('message', 'history', json([row(100), row(200)]));
        await done;
        expect(ts(history)).toEqual([100, 200]);
        expect(transport.calls('message', 'goto')).toHaveLength(0);
    });
});
