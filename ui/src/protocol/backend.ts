import type { Args, EventFrame, InboundFrame, JsonValue, OutboundFrame } from './frames.js';
import { isError, isEvent, isResult } from './frames.js';
import { normJid } from './jid.js';
import type { Transport, TransportFiles } from './transport.js';

/** A broadcast handler. `module` and `name` are the frame's, unbracketed. */
export type EventHandler = (args: Record<string, JsonValue>, module: string, name: string) => void;

/** What a request rejects with, so a caller can tell the module apart. */
export class BackendError extends Error {
    constructor(
        readonly module: string,
        readonly method: string,
        message: string,
    ) {
        super(`${module}.${method}: ${message}`);
        this.name = 'BackendError';
    }
}

interface Pending {
    module: string;
    method: string;
    resolve: (value: JsonValue) => void;
    reject: (reason: Error) => void;
    timer: ReturnType<typeof setTimeout> | undefined;
}

/**
 * The client half of the JSON protocol: turns `request()` into a token and a
 * promise, routes `result`/`error` back to it, and fans `event` frames out to
 * subscribers.
 *
 * **Every request token must get a reply** (libtacky's docs/using.md, "Requests, replies, events"). The backend is
 * required to answer even a method it does not implement, but a browser tab is
 * not a Qt process and must not hang on a backend that breaks that rule, so a
 * request also carries a timeout. A timeout is a bug in the backend and says
 * so, rather than being retried quietly.
 */
export class Backend {
    /** Milliseconds a request waits before it is declared unanswered. */
    static readonly DEFAULT_TIMEOUT_MS = 30_000;

    /**
     * Requests that answer when the transfer they start ends, which for an
     * attachment is minutes rather than seconds: the backend bounds them
     * itself (its stall watch, the caller's `timeout_ms`, `http cancel`), so
     * the page's clock does not. A sticker pack made or grown from files
     * answers once libtacky has uploaded every picture (XEP-0363, each
     * bounded as `message send_file`'s upload is): a pack of many pictures
     * took longer than 30 s and was given up on mid-upload (#39). A
     * Telegram secret chat's file is `file download`ed through its gateway
     * (state/attachments.ts). libtacky's storage migrations answer when
     * the migration ends, every store file written out again, which for a
     * few hundred MB of history is well past 30 s; the migration is
     * crash-safe meanwhile, and a decrypt given up on still finished,
     * after the page had put the person's choice back (the audit of
     * 2026-11-02, P1).
     */
    static readonly UNTIMED: ReadonlySet<string> = new Set([
        'storage.decrypt',
        'storage.encrypt',
        'storage.split',
        'storage.set_device_key',
        'http.upload',
        'http.download',
        'file.download',
        'stickers.create_pack',
        'stickers.add',
        'stickers.add_files',
    ]);

    /**
     * How long an archive page may take: libtacky gives the server 60 s for
     * one MAM page and may ask again from another cursor before it answers,
     * so the default 30 s gave up on a slow archive that was still coming
     * (the chat's history then never filled in). A call cancelled meanwhile
     * is answered `cancelled` by `message cancel`.
     */
    static readonly ARCHIVE_TIMEOUT_MS = 180_000;
    static readonly ARCHIVE: ReadonlySet<string> = new Set([
        'message.history',
        'message.goto',
        'message.goto_reply',
        'message.search',
    ]);

    #transport: Transport;
    #pending = new Map<number, Pending>();
    #handlers = new Set<{ module: string | null; name: string | null; fn: EventHandler }>();
    #nextToken = 1;
    #started = false;
    #timeoutMs: number;
    /** The transport's start has resolved: notifies go straight out. */
    #ready = false;
    /** `stop()` ran: a notify after it throws, as it always has. */
    #stopped = false;
    /** Notifies said before the transport was up, sent in order once it is. */
    #early: Array<{ key: string; frame: OutboundFrame }> = [];
    #closed: string | null = null;
    #closedHandlers = new Set<(reason: string) => void>();
    /**
     * Each account's spelling as `account list` answered it, by its
     * normalised form (`normJid`). See `#spell`.
     */
    #accounts = new Map<string, string>();

    /**
     * `firstToken`: where this page's request tokens start, 1 unless it is
     * one of the desktop app's windows beside the main one, whose replies
     * the shell tells apart by the block their tokens are in
     * (state/windows.ts).
     */
    constructor(transport: Transport, options: { timeoutMs?: number; firstToken?: number } = {}) {
        this.#transport = transport;
        this.#timeoutMs = options.timeoutMs ?? Backend.DEFAULT_TIMEOUT_MS;
        this.#nextToken = options.firstToken ?? 1;
    }

    /** Whether the backend uploads a file from a path itself (`Transport.hostUploads`). */
    get hostUploads(): boolean {
        return this.#transport.hostUploads === true;
    }

    /** Whether the backend is the browser build (`Transport.browser`). */
    get browser(): boolean {
        return this.#transport.browser === true;
    }

    /** The transport's file bridge, when it has one (see `TransportFiles`). */
    get files(): TransportFiles | undefined {
        return this.#transport.files;
    }

    async start(): Promise<void> {
        if (this.#started) return;
        this.#started = true;
        this.#stopped = false;
        await this.#transport.start(
            (frame) => this.#onFrame(frame),
            (reason) => this.#close(reason),
        );
        // A stop() while the transport came up leaves nothing to flush.
        if (!this.#started) return;
        this.#ready = true;
        const early = this.#early;
        this.#early = [];
        for (const { frame } of early) this.#transport.send(frame);
    }

    /**
     * Why the backend went away after it started, or null while it is up:
     * the transport's `onClosed`, or the embedding's own `backend Dead`
     * (`embed/tacky.c`, an init that failed after `tacky_create` returned).
     */
    get closedReason(): string | null {
        return this.#closed;
    }

    /**
     * Be told once when the backend goes away (see `closedReason`); every
     * request still waiting has been rejected by then.
     *
     * @returns an unsubscribe function.
     */
    onClosed(fn: (reason: string) => void): () => void {
        this.#closedHandlers.add(fn);
        return () => this.#closedHandlers.delete(fn);
    }

    /*
     * A backend that died after `ready` used to be a log line: every request
     * sat out its 30 s timeout while the page showed the backend as up
     * (review 2026-09-29, M8). Now what is waiting fails at once, anything
     * asked later fails at once, and the subscribers (the backend notice)
     * are told.
     */
    #close(reason: string): void {
        if (this.#closed !== null) return;
        this.#closed = reason || 'the backend stopped';
        this.#rejectAll(`the backend stopped: ${this.#closed}`);
        for (const fn of [...this.#closedHandlers]) {
            try {
                fn(this.#closed);
            } catch (err) {
                console.error('anotherim: a backend-closed handler threw', err);
            }
        }
    }

    async stop(): Promise<void> {
        if (!this.#started) return;
        this.#started = false;
        this.#ready = false;
        this.#stopped = true;
        this.#early = [];
        await this.#transport.stop();
        this.#rejectAll('backend stopped before it replied');
    }

    /** Fail every request still waiting, with `why`. */
    #rejectAll(why: string): void {
        for (const p of this.#pending.values()) {
            if (p.timer !== undefined) clearTimeout(p.timer);
            p.reject(new BackendError(p.module, p.method, why));
        }
        this.#pending.clear();
    }

    /**
     * Send a request and wait for its one reply.
     *
     * @param args the argument object; the backend prefixes each key with `-`.
     *   The account key is **`acc`**, never `jid` (libtacky's docs/using.md).
     */
    request<T = JsonValue>(module: string, method: string, args: Args = {}): Promise<T> {
        if (!this.#started) {
            return Promise.reject(new BackendError(module, method, 'backend not started'));
        }
        if (this.#closed !== null) {
            return Promise.reject(new BackendError(module, method, `the backend stopped: ${this.#closed}`));
        }
        const token = this.#nextToken++;
        const name = `${module}.${method}`;
        const limit = Backend.UNTIMED.has(name)
            ? 0
            : Backend.ARCHIVE.has(name) && this.#timeoutMs > 0
              ? Math.max(this.#timeoutMs, Backend.ARCHIVE_TIMEOUT_MS)
              : this.#timeoutMs;
        return new Promise<T>((resolve, reject) => {
            const timer =
                limit > 0
                    ? setTimeout(() => {
                          this.#pending.delete(token);
                          reject(
                              new BackendError(
                                  module,
                                  method,
                                  `no reply in ${limit}ms -- the backend must answer every token`,
                              ),
                          );
                      }, limit)
                    : undefined;
            this.#pending.set(token, {
                module,
                method,
                resolve: resolve as (value: JsonValue) => void,
                reject,
                timer,
            });
            this.#transport.send([module, method, this.#spellArgs(args), token]);
        });
    }

    /**
     * The notifies where only the latest word counts: one said again before
     * the backend is up replaces the earlier one in the queue.
     */
    static readonly COALESCED: ReadonlySet<string> = new Set(['conn.set_online', 'conn.set_active', 'conn.network_changed']);

    /**
     * Send a notify: no token, and therefore no reply and no error path.
     *
     * Before `start()` has brought the transport up the frame waits and goes
     * out, in order, right after it: the shell and the page's network watch
     * may speak while the page still boots (an offline start after an
     * unlock, a resume under Doze), and that must not fail the boot. A
     * notify in `COALESCED` keeps only its latest word. After `stop()` a
     * notify throws, as it always has.
     */
    notify(module: string, method: string, args: Args = {}): void {
        if (this.#stopped) throw new BackendError(module, method, 'backend not started');
        const frame: OutboundFrame = [module, method, this.#spellArgs(args)];
        if (!this.#ready) {
            const key = `${module}.${method}`;
            if (Backend.COALESCED.has(key)) this.#early = this.#early.filter((e) => e.key !== key);
            this.#early.push({ key, frame });
            return;
        }
        this.#transport.send(frame);
    }

    /** How many notifies wait for the backend to come up. Used by the tests. */
    get queuedCount(): number {
        return this.#early.length;
    }

    /**
     * Subscribe to broadcasts. Pass `module` alone to take all of its events,
     * or neither to take every event (which is how the debug tap works).
     *
     * @returns an unsubscribe function.
     */
    on(module: string | null, name: string | null, fn: EventHandler): () => void {
        const entry = { module, name, fn };
        this.#handlers.add(entry);
        return () => this.#handlers.delete(entry);
    }

    /** The token the last request went out with (0 before any). */
    get lastToken(): number {
        return this.#nextToken - 1;
    }

    /** Whether the request sent with `token` has had no reply yet. */
    waiting(token: number): boolean {
        return this.#pending.has(token);
    }

    /** How many requests are still waiting. Used by the tests and the debug pane. */
    get pendingCount(): number {
        return this.#pending.size;
    }

    #onFrame(frame: InboundFrame): void {
        if (isEvent(frame)) {
            this.#dispatchEvent(frame);
            if (frame[1] === 'backend' && frame[2] === 'Dead') {
                const error = frame[3]?.error;
                this.#close(typeof error === 'string' ? error : '');
            }
            return;
        }
        if (!isResult(frame) && !isError(frame)) return;
        const token = frame[1];
        const pending = this.#pending.get(token);
        if (!pending) {
            // A reply to a token we never sent, or a second reply to one we
            // did. Either is a backend bug; drop it rather than guess.
            console.warn('anotherim: reply for unknown token', token, frame);
            return;
        }
        this.#pending.delete(token);
        if (pending.timer !== undefined) clearTimeout(pending.timer);
        if (isError(frame)) {
            pending.reject(new BackendError(pending.module, pending.method, frame[2]));
        } else {
            if (pending.module === 'account' && pending.method === 'list' && Array.isArray(frame[2])) {
                for (const acc of frame[2]) if (typeof acc === 'string') this.#learn(acc);
            }
            pending.resolve(frame[2]);
        }
    }

    /*
     * An account's address has one spelling in the app: the one `account
     * list` answers, which every account map, list row and key is by. A
     * libtacky before 1.2.0 kept an account as it was first typed
     * (`Ann@example.org`) but stamped its events, once bound, with the
     * server's lower-case JID, and refused a method called with any other
     * spelling than the stored one; from 1.2.0 it normalises every bare JID
     * on entry (RFC 7622) and the two agree. Either way the page never sees
     * the difference: an event's `acc` is turned into the listed spelling
     * and an outgoing `acc` likewise, whatever case it arrived in (a push,
     * a link, a shell's key). An address no list named passes as it is.
     */

    /** Remember `acc` as an account's spelling, unless that account has one already. */
    #learn(acc: string): void {
        const key = normJid(acc);
        if (acc && !this.#accounts.has(key)) this.#accounts.set(key, acc);
    }

    /** The listed spelling of `acc`, or `acc` itself. */
    #spell(acc: string): string {
        return this.#accounts.get(normJid(acc)) ?? acc;
    }

    /** `args` with its `acc` in the listed spelling: the same object when it already is. */
    #spellArgs<T extends Record<string, unknown>>(args: T): T {
        const acc = args.acc;
        if (typeof acc !== 'string' || !this.#accounts.size) return args;
        const spelt = this.#spell(acc);
        return spelt === acc ? args : { ...args, acc: spelt };
    }

    #dispatchEvent(frame: EventFrame): void {
        const [, module, name] = frame;
        const args = this.#spellArgs(frame[3]);
        if (module === 'account' && typeof args.acc === 'string') {
            if (name === 'Added') this.#learn(args.acc);
            else if (name === 'Removed') this.#accounts.delete(normJid(args.acc));
        }
        for (const h of [...this.#handlers]) {
            if (h.module !== null && h.module !== module) continue;
            if (h.name !== null && h.name !== name) continue;
            try {
                h.fn(args, module, name);
            } catch (err) {
                // One bad subscriber must not stop the others, exactly as a
                // Tcl handler error goes to bgerror and delivery carries on.
                console.error('anotherim: event handler threw', module, name, err);
            }
        }
    }
}
