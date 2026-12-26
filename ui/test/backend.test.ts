import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Backend, BackendError, onNewerStore } from '../src/protocol/backend.js';
import { parseInbound } from '../src/protocol/frames.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';

/** A transport under the test's control: nothing is answered unless it says so. */
class FakeTransport implements Transport {
    sent: OutboundFrame[] = [];
    #onFrame: ((f: InboundFrame) => void) | null = null;
    #onClosed: ((reason: string) => void) | null = null;

    async start(onFrame: (f: InboundFrame) => void, onClosed?: (reason: string) => void) {
        this.#onFrame = onFrame;
        this.#onClosed = onClosed ?? null;
    }

    /** The backend went away, as a worker's `fatal` after `ready` says. */
    close(reason: string) {
        this.#onClosed?.(reason);
    }

    send(frame: OutboundFrame) {
        this.sent.push(frame);
    }

    async stop() {
        this.#onFrame = null;
    }

    /** Play a frame back at the Backend, as a real backend would. */
    deliver(frame: InboundFrame) {
        this.#onFrame?.(frame);
    }

    /** The token of the nth request sent. */
    token(n = 0): number {
        return this.sent[n]?.[3] as number;
    }
}

async function started() {
    const transport = new FakeTransport();
    const backend = new Backend(transport, { timeoutMs: 0 });
    await backend.start();
    return { transport, backend };
}

describe('Backend', () => {
    // Review 2026-09-29, M8: a backend that died after ready used to leave
    // every request to its 30 s timeout while the page showed it as up.
    it('fails every waiting request at once when the backend goes away, and every later one, and says why once', async () => {
        const { transport, backend } = await started();
        const waiting = backend.request('storage', 'export', {});
        const heard: string[] = [];
        backend.onClosed((r) => heard.push(r));
        transport.close('framing lost: bad length header');
        await expect(waiting).rejects.toThrow('storage.export: the backend stopped: framing lost: bad length header');
        expect(backend.pendingCount).toBe(0);
        expect(backend.closedReason).toBe('framing lost: bad length header');
        await expect(backend.request('roster', 'get')).rejects.toThrow('the backend stopped');
        transport.close('again');
        expect(heard).toEqual(['framing lost: bad length header']);
    });

    it('takes the embedding\'s backend Dead as the backend going away, and still delivers the event', async () => {
        const { transport, backend } = await started();
        const waiting = backend.request('account', 'list');
        const events: string[] = [];
        backend.on('backend', null, (_a, _m, name) => events.push(name));
        transport.deliver(['event', 'backend', 'Dead', { error: 'no store' }]);
        await expect(waiting).rejects.toThrow('the backend stopped: no store');
        expect(events).toEqual(['Dead']);
        expect(backend.closedReason).toBe('no store');
    });

    it('sends a request as [module, method, args, token] and resolves its reply', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('account', 'list', {});
        expect(transport.sent[0]?.slice(0, 3)).toEqual(['account', 'list', {}]);
        transport.deliver(['result', transport.token(), ['a@b']]);
        await expect(promise).resolves.toEqual(['a@b']);
    });

    it('sends a notify with no token, so nothing is ever awaited', async () => {
        const { transport, backend } = await started();
        backend.notify('account', 'enable', { acc: 'a@b' });
        expect(transport.sent[0]).toEqual(['account', 'enable', { acc: 'a@b' }]);
        expect(transport.sent[0]).toHaveLength(3);
    });

    it('queues a notify said before start, coalesces the network words, and sends them in order once up', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport);
        // An offline start after an unlock, then the shell's resume: neither throws.
        expect(() => backend.notify('conn', 'set_online', { online: 0 })).not.toThrow();
        backend.notify('conn', 'network_changed', {});
        backend.notify('conn', 'set_active', { active: 1 });
        backend.notify('account', 'enable', { acc: 'a@b' });
        backend.notify('conn', 'set_active', { active: 0 });
        backend.notify('conn', 'set_online', { online: 1 });
        expect(transport.sent).toEqual([]);
        expect(backend.queuedCount).toBe(4);
        await backend.start();
        expect(transport.sent).toEqual([
            ['conn', 'network_changed', {}],
            ['account', 'enable', { acc: 'a@b' }],
            ['conn', 'set_active', { active: 0 }],
            ['conn', 'set_online', { online: 1 }],
        ]);
        expect(backend.queuedCount).toBe(0);
        backend.notify('conn', 'set_online', { online: 0 });
        expect(transport.sent.at(-1)).toEqual(['conn', 'set_online', { online: 0 }]);
    });

    it('keeps notifies said while the transport comes up behind the queued ones', async () => {
        let up!: () => void;
        const transport = new FakeTransport();
        const start = transport.start.bind(transport);
        transport.start = async (f, c) => {
            await start(f, c);
            await new Promise<void>((r) => (up = r));
        };
        const backend = new Backend(transport);
        backend.notify('conn', 'set_online', { online: 0 });
        const started = backend.start();
        await Promise.resolve();
        backend.notify('conn', 'set_active', { active: 1 });
        expect(transport.sent).toEqual([]);
        up();
        await started;
        expect(transport.sent).toEqual([
            ['conn', 'set_online', { online: 0 }],
            ['conn', 'set_active', { active: 1 }],
        ]);
    });

    it('still refuses a notify after stop, and drops what waited', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport);
        await backend.start();
        await backend.stop();
        expect(() => backend.notify('conn', 'set_active', { active: 1 })).toThrow(BackendError);
        expect(transport.sent).toEqual([]);
    });

    it('gives every request a distinct token', async () => {
        const { transport, backend } = await started();
        void backend.request('a', 'x');
        void backend.request('b', 'y');
        expect(transport.token(0)).not.toBe(transport.token(1));
    });

    it('rejects with a BackendError naming the module and method', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('muc', 'join', {});
        transport.deliver(['error', transport.token(), 'not implemented']);
        await expect(promise).rejects.toBeInstanceOf(BackendError);
        await expect(promise).rejects.toThrow('muc.join: not implemented');
    });

    it("gives the refusal a stanza error's condition and type (libtacky 1.5.0)", async () => {
        const { transport, backend } = await started();
        const promise = backend.request('muc', 'invite', {});
        transport.deliver(['error', transport.token(), 'Здесь нельзя', { condition: 'forbidden', type: 'auth' }]);
        await expect(promise).rejects.toMatchObject({ code: '', condition: 'forbidden', type: 'auth' });
    });

    it('takes a client built without the module for no closed tier: no opening would bring it', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('ox', 'status', { acc: 'a@x' });
        transport.deliver(['error', transport.token(), "ox status: this account's client is built without the ox module", { code: 'TACKY TIER full ox' }]);
        await expect(promise).rejects.toMatchObject({ code: 'TACKY TIER full ox' });
        expect(backend.mainTier).toBe('open');
    });

    it("gives the refusal libtacky's own code", async () => {
        const { transport, backend } = await started();
        const promise = backend.request('ox', 'restore', {});
        transport.deliver(['error', transport.token(), 'no key backup on the server', { code: 'OX NO_BACKUP' }]);
        await expect(promise).rejects.toMatchObject({ code: 'OX NO_BACKUP', message: 'ox.restore: no key backup on the server' });
    });

    it('tells the newer-store hook of a store a newer libtacky wrote, and still rejects (#162)', async () => {
        const seen: string[] = [];
        onNewerStore((m) => seen.push(m));
        try {
            const { transport, backend } = await started();
            const promise = backend.request('storage', 'unlock', {});
            const why = 'cannot open /d/accounts.db: the store was written by a newer libtacky (1.4); this build (1.3 line) does not read it. It is left as it was: open it with that version again';
            transport.deliver(['error', transport.token(), why]);
            await expect(promise).rejects.toBeInstanceOf(BackendError);
            const other = backend.request('chatlist', 'get', {});
            transport.deliver(['error', transport.token(1), 'no query solution']);
            await expect(other).rejects.toThrow('no query solution');
            expect(seen).toEqual([why]);
        } finally {
            onNewerStore(undefined);
        }
    });

    it('routes replies that arrive out of order to the right caller', async () => {
        const { transport, backend } = await started();
        const first = backend.request('a', 'x');
        const second = backend.request('b', 'y');
        transport.deliver(['result', transport.token(1), 'second']);
        transport.deliver(['result', transport.token(0), 'first']);
        await expect(first).resolves.toBe('first');
        await expect(second).resolves.toBe('second');
    });

    it('drops a duplicate reply instead of resolving twice', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { transport, backend } = await started();
        const promise = backend.request('a', 'x');
        transport.deliver(['result', transport.token(), 1]);
        transport.deliver(['result', transport.token(), 2]);
        await expect(promise).resolves.toBe(1);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('times out a request the backend never answers, rather than hanging', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const promise = backend.request('storage', 'status');
        vi.advanceTimersByTime(101);
        await expect(promise).rejects.toThrow(/must answer every token/);
        vi.useRealTimers();
    });

    it('logs a reply that came after its timeout by token, kind and request alone, never its content (AUD-J B-2)', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const promise = backend.request('roster', 'get', { acc: 'ann@another.im' });
            vi.advanceTimersByTime(101);
            await expect(promise).rejects.toThrow(/no reply/);
            const token = transport.token(0);
            transport.deliver(['result', token, [{ body: 'the secret plan is at 9', from: 'bob@example.org', name: 'Bob' }]]);
            transport.deliver(['error', 999_999, 'bob@example.org is not in the roster']);
            const lines = warn.mock.calls.map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
            expect(lines).toEqual([
                `anotherim: reply for unknown token ${token} (result to roster.get, after its timeout)`,
                'anotherim: reply for unknown token 999999 (error)',
            ]);
            for (const line of lines) expect(line).not.toMatch(/secret|bob@|Bob/);
        } finally {
            warn.mockRestore();
            vi.useRealTimers();
        }
    });

    it('leaves an upload or a download to the backend, which bounds the transfer itself', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const up = backend.request('http', 'upload', { id: 'u', url: 'https://x/', path: '/p' });
        const down = backend.request('http', 'download', { id: 'd', url: 'https://x/' });
        vi.advanceTimersByTime(60_000);
        transport.deliver(['result', transport.token(0), { status: 201 }]);
        transport.deliver(['error', transport.token(1), 'stalled']);
        await expect(up).resolves.toEqual({ status: 201 });
        await expect(down).rejects.toThrow('http.download: stalled');
        vi.useRealTimers();
    });

    it('leaves a sticker pack made or grown from files to the backend, which uploads every picture first (#39)', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const made = backend.request('stickers', 'create_pack', { acc: 'a', name: 'n', files: [] });
        const added = backend.request('stickers', 'add', { acc: 'a', path: '/p', pack_id: 'x' });
        const many = backend.request('stickers', 'add_files', { acc: 'a', paths: ['/p', '/q'], pack_id: 'x' });
        vi.advanceTimersByTime(10 * 60_000);
        transport.deliver(['result', transport.token(0), 'pack-id']);
        transport.deliver(['result', transport.token(1), 'sticker-id']);
        transport.deliver(['result', transport.token(2), { ids: ['s', 't'], pack_id: 'y' }]);
        await expect(made).resolves.toBe('pack-id');
        await expect(added).resolves.toBe('sticker-id');
        await expect(many).resolves.toEqual({ ids: ['s', 't'], pack_id: 'y' });
        // Any other stickers call keeps the page's clock.
        const packs = backend.request('stickers', 'packs', { acc: 'a' });
        vi.advanceTimersByTime(101);
        await expect(packs).rejects.toThrow(/must answer every token/);
        vi.useRealTimers();
    });

    it('waits longer for an archive page than the backend waits for the server', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 100 });
        await backend.start();
        const calls = [
            backend.request('message', 'history', { acc: 'a', chat: 'b' }),
            backend.request('message', 'goto', { acc: 'a', chat: 'b' }),
            backend.request('message', 'goto_reply', { acc: 'a', chat: 'b' }),
            backend.request('message', 'search', { acc: 'a', chat: 'b' }),
        ];
        // libtacky gives the server 60 s for a page and may ask again from
        // another cursor: a slow archive is answered, not lost.
        vi.advanceTimersByTime(90_000);
        calls.forEach((_, i) => transport.deliver(['result', transport.token(i), []]));
        for (const c of calls) await expect(c).resolves.toEqual([]);
        const late = backend.request('message', 'history', { acc: 'a', chat: 'b' });
        vi.advanceTimersByTime(Backend.ARCHIVE_TIMEOUT_MS + 1);
        await expect(late).rejects.toThrow(/must answer every token/);
        vi.useRealTimers();
    });

    // The audit of 2026-11-02, P1: a migration answers when every store file is written out again.
    it('waits for a storage migration as long as it runs, for an open up to its bound, and times out the rest', async () => {
        vi.useFakeTimers();
        const transport = new FakeTransport();
        const backend = new Backend(transport);
        await backend.start();
        const migrations = ['decrypt', 'encrypt', 'split', 'set_device_key'].map((m) => backend.request('storage', m, {}));
        const unlock = backend.request('storage', 'unlock', {});
        const opening = backend.request('storage', 'status', {}, { opening: true });
        const fails = (p: Promise<unknown>) => p.then(() => '', (err: unknown) => String(err));
        // Read for the main tier (Store.checkMainTier), or any other word:
        // the usual 30 s, whose failure is what that path acts on.
        const status = fails(backend.request('storage', 'status', {}));
        const info = fails(backend.request('storage', 'info', {}));
        vi.advanceTimersByTime(Backend.DEFAULT_TIMEOUT_MS + 1);
        expect(await status).toMatch(/must answer every token/);
        expect(await info).toMatch(/must answer every token/);
        // Minutes on (the store's first open after an update), the open
        // and the migrations are still waited for, and answered.
        vi.advanceTimersByTime(10 * 60_000);
        expect(backend.pendingCount).toBe(6);
        transport.deliver(['result', transport.token(4), true]);
        await expect(unlock).resolves.toBe(true);
        // A backend that never answers the open ends in an error after all.
        const late = fails(opening);
        vi.advanceTimersByTime(Backend.OPEN_TIMEOUT_MS);
        expect(await late).toMatch(/must answer every token/);
        // A migration is bounded by libtacky alone.
        expect(backend.pendingCount).toBe(4);
        migrations.forEach((_, i) => transport.deliver(['result', transport.token(i), null]));
        for (const c of migrations) await expect(c).resolves.toBeNull();
        vi.useRealTimers();
    });

    it('fans an event out to matching subscribers only', async () => {
        const { transport, backend } = await started();
        const all: string[] = [];
        const conn: string[] = [];
        const states: string[] = [];
        backend.on(null, null, (_a, m, n) => all.push(`${m}/${n}`));
        backend.on('conn', null, (_a, m, n) => conn.push(`${m}/${n}`));
        backend.on('conn', 'State', (a) => states.push(String(a.state)));
        transport.deliver(['event', 'conn', 'State', { state: 'connected' }]);
        transport.deliver(['event', 'message', 'New', {}]);
        expect(all).toEqual(['conn/State', 'message/New']);
        expect(conn).toEqual(['conn/State']);
        expect(states).toEqual(['connected']);
    });

    it('keeps delivering after one subscriber throws', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { transport, backend } = await started();
        const seen: string[] = [];
        backend.on(null, null, () => {
            throw new Error('boom');
        });
        backend.on(null, null, () => seen.push('ok'));
        transport.deliver(['event', 'conn', 'State', {}]);
        expect(seen).toEqual(['ok']);
        expect(error).toHaveBeenCalled();
        error.mockRestore();
    });

    it('unsubscribes', async () => {
        const { transport, backend } = await started();
        const seen: string[] = [];
        const off = backend.on('conn', 'State', () => seen.push('x'));
        off();
        transport.deliver(['event', 'conn', 'State', {}]);
        expect(seen).toEqual([]);
    });

    it('rejects everything still pending when it stops', async () => {
        const { transport, backend } = await started();
        const promise = backend.request('a', 'x');
        expect(backend.pendingCount).toBe(1);
        await backend.stop();
        await expect(promise).rejects.toThrow(/stopped before it replied/);
        expect(transport.sent).toHaveLength(1);
    });
});

describe('parseInbound', () => {
    it('accepts the three frame shapes', () => {
        expect(parseInbound('["result",1,{"a":2}]')).toEqual(['result', 1, { a: 2 }]);
        expect(parseInbound('["error",1,"why"]')).toEqual(['error', 1, 'why']);
        expect(parseInbound('["event","conn","State",{}]')).toEqual(['event', 'conn', 'State', {}]);
    });

    it("accepts an error with its detail (libtacky 1.5.0's ErrorDetail)", () => {
        expect(parseInbound('["error",1,"why",{"code":"OX NO_BACKUP"}]')).toEqual(['error', 1, 'why', { code: 'OX NO_BACKUP' }]);
        expect(() => parseInbound('["result",1,2,{}]')).toThrow(TypeError);
        expect(() => parseInbound('["error",1,"why",null]')).toThrow(TypeError);
    });

    it.each([
        ['not an array', '{"a":1}'],
        ['unknown kind', '["hello",1,2]'],
        ['short result', '["result",1]'],
        ['non-numeric token', '["result","x",1]'],
        ['non-string error message', '["error",1,7]'],
        ['short event', '["event","conn","State"]'],
    ])('refuses %s', (_name, text) => {
        expect(() => parseInbound(text)).toThrow(TypeError);
    });
});

/*
 * The main tier (an Android log of 2026-11-08/09: `chats hide`, `chats
 * show` and `avatar visible` reached the call tier's clients as the phone
 * locked and came back): the words for an account's client module the call
 * tier lacks wait while the tier is not known to be open.
 */
describe('Backend and the main tier', () => {
    const ACC = { acc: 'ann@another.im' };
    const sentWords = (t: FakeTransport) => t.sent.map((f) => `${f[0]} ${f[1]}`);

    it('holds the main tier’s notifies while it is closed and sends the latest of each once it opens', async () => {
        const { transport, backend } = await started();
        backend.setMainTier('closed');
        backend.notify('chats', 'show', { ...ACC, jid: 'a@x' });
        backend.notify('avatar', 'visible', { ...ACC, jid: 'a@x' });
        backend.notify('chats', 'hide', { ...ACC, jid: 'a@x' });
        backend.notify('chats', 'show', { ...ACC, jid: 'a@x' });
        backend.notify('avatar', 'visible', { ...ACC, jid: 'a@x' });
        // The call tier's own modules, and words naming no account, go as ever.
        backend.notify('calls', 'accept', { ...ACC, sid: 's1' });
        backend.notify('conn', 'set_active', { active: true });
        backend.notify('conn', 'suspend', ACC);
        expect(sentWords(transport)).toEqual(['calls accept', 'conn set_active', 'conn suspend']);
        expect(backend.heldCount).toBe(3);
        backend.setMainTier('open');
        expect(sentWords(transport).slice(3)).toEqual(['chats hide', 'chats show', 'avatar visible']);
        expect(backend.heldCount).toBe(0);
        backend.setMainTier('open');
        expect(transport.sent).toHaveLength(6);
    });

    it('fails a request for the main tier at once while it is closed, and lets the call tier’s through', async () => {
        const { transport, backend } = await started();
        backend.setMainTier('closed');
        await expect(backend.request('chats', 'pinned_messages', { ...ACC, jid: 'a@x' })).rejects.toThrow('chats.pinned_messages: the main tier is closed');
        void backend.request('storage', 'status');
        void backend.request('calls', 'list', ACC);
        expect(sentWords(transport)).toEqual(['storage status', 'calls list']);
    });

    it('defers a request while unsure: sent once the tier opens, failed if it turns out closed', async () => {
        const { transport, backend } = await started();
        backend.setMainTier('unsure');
        const first = backend.request('roster', 'get', ACC);
        expect(transport.sent).toHaveLength(0);
        backend.setMainTier('open');
        expect(sentWords(transport)).toEqual(['roster get']);
        transport.deliver(['result', transport.token(0), []]);
        await expect(first).resolves.toEqual([]);
        backend.setMainTier('unsure');
        const second = backend.request('message', 'history', { ...ACC, jid: 'a@x' });
        backend.setMainTier('closed');
        await expect(second).rejects.toThrow('the main tier is closed');
        backend.setMainTier('open');
        expect(transport.sent).toHaveLength(1);
        expect(backend.pendingCount).toBe(0);
    });

    // The user, 2026-11-20 (Android, the phone unlocked in an open chat): a
    // banner "the main tier is closed (storage `call`): this accoun…" with
    // Retry, "No messages here yet." over a chat with messages. A request
    // libtacky refused for want of its main tier is not an error to show:
    // it waits for the tier and goes again once it is open.
    it.each([
        ['by its words', "message history: the main tier is closed (storage `call`): this account's client has no message module until it opens", undefined],
        ['by its code', 'основной уровень закрыт', { code: 'TACKY TIER call message' }],
    ] as const)('says a request libtacky refused as closed again once the tier opens, and tells who listens (%s)', async (_how, words, detail) => {
        const { transport, backend } = await started();
        let told = 0;
        backend.onTierRefused(() => told++);
        const history = backend.request('message', 'history', { ...ACC, jid: 'a@x' });
        expect(sentWords(transport)).toEqual(['message history']);
        transport.deliver(detail ? ['error', transport.token(0), words, { ...detail }] : ['error', transport.token(0), words]);
        await Promise.resolve();
        expect(told).toBe(1);
        expect(backend.mainTier).toBe('unsure');
        expect(backend.pendingCount).toBe(1);
        // Nothing more goes while unsure; a new word for the tier waits too.
        const roster = backend.request('roster', 'get', ACC);
        expect(sentWords(transport)).toEqual(['message history']);
        backend.setMainTier('open');
        expect(sentWords(transport)).toEqual(['message history', 'message history', 'roster get']);
        transport.deliver(['result', transport.token(1), [{ id: 1 }]]);
        transport.deliver(['result', transport.token(2), []]);
        await expect(history).resolves.toEqual([{ id: 1 }]);
        await expect(roster).resolves.toEqual([]);
    });

    it('fails a request refused as closed past TIER_RETRIES, and never one the call tier has or names no account', async () => {
        const { transport, backend } = await started();
        const why = 'chats list: the main tier is closed (storage `call`): this account\'s client has no chats module until it opens';
        const list = backend.request('chats', 'list', ACC);
        for (let i = 0; i < Backend.TIER_RETRIES; i++) {
            transport.deliver(['error', transport.token(i), why]);
            backend.setMainTier('open');
        }
        transport.deliver(['error', transport.token(Backend.TIER_RETRIES), why]);
        await expect(list).rejects.toThrow('the main tier is closed');
        // A word with no account (the storage module's) is answered as it comes.
        const status = backend.request('storage', 'status');
        transport.deliver(['error', transport.token(Backend.TIER_RETRIES + 1), 'the main tier is closed']);
        await expect(status).rejects.toThrow('the main tier is closed');
    });

    it('fails at once a request libtacky refused as closed while the tier is known closed, rather than by its timer or never (RV18 L3)', async () => {
        const { transport, backend } = await started();
        const history = backend.request('message', 'history', { ...ACC, jid: 'a@x' });
        let failed: unknown = null;
        history.catch((e: unknown) => (failed = e));
        backend.setMainTier('closed');
        transport.deliver(['error', transport.token(0), "message history: the main tier is closed (storage `call`): this account's client has no message module until it opens"]);
        await Promise.resolve();
        await Promise.resolve();
        expect(String(failed)).toContain(Backend.TIER_CLOSED);
        expect(backend.pendingCount).toBe(0);
        backend.setMainTier('open');
        expect(transport.sent).toHaveLength(1);
    });

    it('closes on libtacky’s `storage <Locked> -reason main`, before the subscribers hear it, and not on another lock', async () => {
        const { transport, backend } = await started();
        transport.deliver(['event', 'storage', 'Locked', { reason: 'manual' }]);
        expect(backend.mainTier).toBe('open');
        backend.on('storage', '<Locked>', () => backend.notify('chats', 'hide', { ...ACC, jid: 'a@x' }));
        transport.deliver(['event', 'storage', '<Locked>', { reason: 'main' }]);
        expect(backend.mainTier).toBe('closed');
        expect(transport.sent).toHaveLength(0);
    });

    it('holds a notify said before the start behind it too, and keeps HELD_MAX at most', async () => {
        const transport = new FakeTransport();
        const backend = new Backend(transport, { timeoutMs: 0 });
        backend.setMainTier('unsure');
        backend.notify('chats', 'show', { ...ACC, jid: 'a@x' });
        await backend.start();
        expect(transport.sent).toHaveLength(0);
        for (let i = 0; i < Backend.HELD_MAX + 5; i++) backend.notify('avatar', 'visible', { ...ACC, jid: `p${i}@x` });
        expect(backend.heldCount).toBe(Backend.HELD_MAX);
        backend.setMainTier('open');
        expect(transport.sent[0]).toEqual(['avatar', 'visible', { ...ACC, jid: 'p5@x' }]);
    });

    it('names the modules libtacky’s client and its call tier have (the pinned submodule’s client.tcl)', () => {
        // xmpp/client/ since 1.5-rc3, xmpp/modules/ before (client/ then had another client.tcl).
        const at = ['modules', 'client'].map((d) => new URL(`../../libtacky/tacky/xmpp/${d}/client.tcl`, import.meta.url)).find((u) => existsSync(u))!;
        const tcl = readFileSync(at, 'utf8');
        // `matrixgateway`, since 1.5-rc3, is libtacky's own: it has nothing on the wire.
        const mods = /set mods \{([^}]*)\}/.exec(tcl)![1]!.split(/\s+/).filter((m) => m && m !== 'matrixgateway');
        const call = /typevariable CALL_MODULES \{([^}]*)\}/.exec(tcl)![1]!.split(/\s+/).filter(Boolean);
        expect([...Backend.CLIENT_MODULES].filter((m) => m !== 'gateway').sort()).toEqual([...mods].sort());
        expect([...Backend.CALL_TIER].sort()).toEqual([...call].sort());
    });
});
