import type { Args, EventFrame, InboundFrame, JsonValue, OutboundFrame } from './frames.js';
import { isError, isEvent, isResult } from './frames.js';
import { normJid } from './jid.js';
import { maskCodes, maskCodesIn } from '../log-mask.js';
import type { Transport, TransportFiles } from './transport.js';

/** A broadcast handler. `module` and `name` are the frame's, unbracketed. */
export type EventHandler = (args: Record<string, JsonValue>, module: string, name: string) => void;

/**
 * Whether libtacky's main tier is open, as far as the page knows
 * (`Backend.setMainTier`): `open`, `closed` (`storage close_main`: every
 * account's client rebuilt with the call tier's modules alone), or
 * `unsure` (a close is on its way, or the page has just come back to
 * sight and has not read the store's status since).
 */
export type MainTier = 'open' | 'unsure' | 'closed';

/**
 * Called with the message of a backend error that says the store was
 * written by a newer libtacky (its NEWER refusal), wherever the
 * request came from: the app shows its own page for it (boot.ts), never an
 * empty list. Set once at boot.
 */
let newerStoreHook: ((message: string) => void) | undefined;
export function onNewerStore(fn: ((message: string) => void) | undefined): void {
    newerStoreHook = fn;
}

/** What a request rejects with, so a caller can tell the module apart. */
export class BackendError extends Error {
    constructor(
        readonly module: string,
        readonly method: string,
        message: string,
        /** libtacky's own code, its words joined by spaces (`ErrorDetail.code`, 1.5.0); '' when there was none. */
        readonly code = '',
        /** The stanza error's defined condition (`ErrorDetail.condition`), `unknown` when it named none; '' when no stanza error is behind it. */
        readonly condition = '',
        /** That stanza error's type (`auth`, `cancel`, `continue`, `modify`, `wait`). */
        readonly type = '',
        /** What the server, room or service wrote with it (`ErrorDetail.text`): see `said`. */
        text = '',
    ) {
        // Shown, logged and copied: no backup code in it. Nor, for the log's sake, the service's words, which libtacky's may repeat.
        const whole = maskCodes(message);
        const said = maskCodes(text);
        super(`${module}.${method}: ${withoutWords(whole, said)}`);
        this.name = 'BackendError';
        this.#whole = `${module}.${method}: ${whole}`;
        this.#said = said;
    }

    // Private, so that an error printed whole does not print them.
    #whole: string;
    #said: string;

    /** `message` with the service's words left in it: to be read, never logged. */
    get whole(): string {
        return this.#whole;
    }

    /** The service's own words for the refusal, a stranger's, as they came: shown through `reason()`, never logged; '' for none. */
    get said(): string {
        return this.#said;
    }
}

/** libtacky's cap on `ErrorDetail.text`: words that long may go on in its message. */
const SAID_MAX = 500;

/** `message` with the service's words in it put as "…"; a bare condition is no words. */
function withoutWords(message: string, said: string): string {
    if (!said.trim() || /^[a-z]+(-[a-z]+)*$/.test(said)) return message;
    const at = message.indexOf(said);
    if (at < 0) return message;
    if (said.length < SAID_MAX) return message.split(said).join('…');
    return `${message.slice(0, at)}…${/ \([a-z]+(?:-[a-z]+)*\)$/.exec(message.slice(at + said.length))?.[0] ?? ''}`;
}

/**
 * What a request rejects with when no reply came within its limit: the
 * backend said nothing, which is not a refusal. A caller that sends a
 * request libtacky answers only when it fails (a notify in its schema, sent
 * with a token to hear a synchronous refusal: the guest's `account enable`)
 * tells it apart from a refusal by this class.
 */
export class BackendTimeout extends BackendError {}

/** What goes out by itself, asked for an account that waits for its route (`Backend.OUTWARD`): nothing was sent. */
export class RouteWaits extends BackendError {
    static readonly TEXT = 'the account waits for its route';
}

interface Pending {
    module: string;
    method: string;
    resolve: (value: JsonValue) => void;
    reject: (reason: Error) => void;
    timer: ReturnType<typeof setTimeout> | undefined;
    /** The frame as sent, kept for a request that needs the main tier: one libtacky refuses as closed is sent again once it opens (`#onFrame`). */
    frame?: OutboundFrame;
    /** How many times libtacky refused it as closed (`Backend.TIER_RETRIES` at most). */
    refused?: number;
    /** Told of the answer as its frame comes (`taken`). */
    heard: Array<(value: JsonValue) => void>;
}

/** A shared answer as one of its askers gets it: a caller may sort or fill in what it was given. */
function ownCopy<T>(v: T): T {
    return v !== null && typeof v === 'object' ? structuredClone(v) : v;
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
     * can take longer than 30 s and must not be given up on mid-upload. A
     * Telegram secret chat's file is `file download`ed through its gateway
     * (state/attachments.ts), and a file it holds written out for Save
     * (`file export`) is as large as it is. libtacky's storage migrations answer when
     * the migration ends, every store file written out again, which for a
     * few hundred MB of history is well past 30 s; the migration is
     * crash-safe meanwhile, and a decrypt given up on would still finish
     * after the page had put the person's choice back.
     */
    static readonly UNTIMED: ReadonlySet<string> = new Set([
        'storage.decrypt',
        'storage.encrypt',
        'storage.split',
        'storage.set_device_key',
        'http.upload',
        'http.download',
        'file.download',
        'file.export',
        // A tray's file going up ahead of Send (state/staging.ts): bounded
        // by the upload's own stall watch and its `file cancel`.
        'message.upload_file',
        'file.upload',
        'stickers.create_pack',
        'stickers.add',
        'stickers.add_files',
        // A Conversations backup's import answers when it is over, years
        // of history being minutes: libtacky runs it as a job and tells
        // its progress meanwhile (`account <ConversationsImportProgress>`).
        'account.import_conversations_backup',
        // A whole installation written or read: the bigger it is, the longer.
        'storage.export',
        'storage.import',
    ]);

    /**
     * What goes out for an account without its session: the transfers, a
     * second sign-in on a stream of its own, and the enable that opens the
     * first. For an account that waits for its route (state/route-hold.ts)
     * none of them leaves the page. The rest needs the session, which such an
     * account has not, or reads the store. A method new to libtacky is put
     * here or among those (test/route-outward.test.ts fails until it is).
     */
    static readonly OUTWARD: ReadonlySet<string> = new Set([
        'account.enable',
        'account.connect',
        'account.link_device',
        'account.check_password',
        'account.oauth_begin',
        'account.oauth_finish',
        'http.download',
        'http.upload',
        'http.request',
        'file.download',
        'file.upload',
        'message.upload_file',
        // The file of the message, where this device has it not, is fetched
        // from its address first: a forward's, a sticker's, and that of a
        // failed one sent again (libtacky's RowFiles, in a Delta Chat chat).
        'message.forward',
        'message.resend',
        'message.retry',
        'message.retry_upload',
        'stickers.send',
        'linkmeta.preview',
        'stickers.add',
        'stickers.fetch_pack',
        'stickers.import_pack',
        'stickers.catalogue',
    ]);

    /** Whether an account waits for its route: RouteHold's word (`waits`), a promise until it was read. None before there is one. */
    routeGate: ((acc: string) => boolean | Promise<boolean>) | null = null;

    /** A notify of the person's own was kept back for its route: what is to say so, since a notify has no reply. */
    onKeptBack: ((module: string, method: string) => void) | null = null;

    /** The gate's answer for this call: false to go on. */
    #gated(module: string, method: string, args: Args): boolean | Promise<boolean> {
        const acc = args.acc;
        if (!this.routeGate || typeof acc !== 'string' || !acc || !Backend.OUTWARD.has(`${module}.${method}`)) return false;
        return this.routeGate(this.#spell(acc));
    }

    /**
     * How long the store's open may take: libtacky opens every account's
     * store, and after an update rebuilds its indexes (a full read of the
     * messages each), before `storage unlock` or the first `storage status`
     * answers. On a big store that is minutes; given up after 30 s, the
     * start said "storage.status did not answer" and a device key's unlock
     * "This device could not open the store" over a store about to open.
     * Bounded all the same: a backend alive but silent still ends in that
     * error.
     */
    static readonly OPEN_TIMEOUT_MS = 30 * 60_000;

    /**
     * The words that open the store, given `OPEN_TIMEOUT_MS`. `storage
     * status` only when asked for the open (`request`'s `opening`:
     * `Store.begin`, `#recheckStorage`): read for the main tier
     * (`Store.checkMainTier`) it keeps the 30 s whose failure that path
     * acts on.
     */
    static readonly OPENING: ReadonlySet<string> = new Set(['storage.unlock']);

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

    /**
     * How long an upload's slot may take: in a room that has not said yet
     * whether it is encrypted libtacky holds the answer for up to 30 s
     * (1.5), and asks the server for the slot after that.
     */
    static readonly SLOT_TIMEOUT_MS = 90_000;

    /**
     * The modules of an account's client, libtacky's full tier
     * (client.tcl `mods`; `gateway` is search's words),
     * and those its call tier keeps (`CALL_MODULES`). While the main tier
     * is closed -- the phone locked, the Mac asleep: `storage close_main`
     * rebuilds every account's client with the call tier's modules alone --
     * a word for an account's client module the call tier lacks has nobody
     * to take it, and libtacky refuses it (`chats hide` as the page goes out
     * of sight behind the lock, `chats show` and `avatar visible` as it comes
     * back before its reload). Here is the one place that holds such words
     * back while the tier is not known to be open (`setMainTier`): a notify
     * waits and goes out once it opens, the latest of each alike word kept
     * (`chats show` then `hide` then `show` sends `hide`, `show`), so the
     * chat on screen is shown again and the faces on screen asked for; a
     * request waits while the page is unsure and fails at once, saying so,
     * while the tier is closed. What does not name an account (`storage`,
     * `conn`, `account`, `setting`, ...) and the call tier's own modules go
     * as ever.
     */
    static readonly CLIENT_MODULES: ReadonlySet<string> = new Set(
        (
            'pubsub caps pte_seal bob message mam roster bookmarks presence avatar sync shared cleanup muc vcard ' +
            'nick mood activity status tune geoloc chats chatlist author extdisco calls groupcall omemo file ibb jinglefile notify chatsync privacy omemolink history verify blocking clients push ' +
            'search adhoc disco captcha serverinfo mucsub mux muxvoice ephemeral polls webxdc mtprotoapps ' +
            'stickers spaces otr mtproto matrix matrixrtc microblog linkmeta meetings gateway ox chatmail'
        ).split(' '),
    );
    static readonly CALL_TIER: ReadonlySet<string> = new Set(['caps', 'presence', 'extdisco', 'calls', 'push', 'disco', 'mam']);
    /** How many notifies held for the main tier are kept at most; the oldest go first. */
    static readonly HELD_MAX = 256;

    /** Whether `module` with `args` needs the main tier: an account's client module the call tier lacks. */
    static needsMain(module: string, args: Args): boolean {
        return typeof args.acc === 'string' && args.acc !== '' && Backend.CLIENT_MODULES.has(module) && !Backend.CALL_TIER.has(module);
    }

    /**
     * Reads libtacky answers in their own turn from what it holds (each a
     * `tackymethod` that returns, never one that asks the server): the same
     * one asked again while it is out is not sent again, it takes the first
     * one's answer. That is as fresh as an answer of its own: replies and
     * events come in the backend's order, so what the page has heard of by
     * the second ask happened before the answer still to come. Anything else
     * the page sends may change what they read, so an ask after it goes out
     * (`#sharing`). At a start or an unlock a dozen views read one room at once.
     */
    static readonly SHARED: ReadonlySet<string> = new Set([
        ...['people', 'my_nick', 'my_role', 'my_affiliation', 'room_info', 'is_joined', 'get_subject'].map((m) => `muc.${m}`),
        ...['room_status', 'trust_list', 'blind_trust', 'own_fingerprint', 'device_id'].map((m) => `omemo.${m}`),
        ...['account.list', 'bookmarks.get', 'chatlist.get', 'roster.get', 'calls.list', 'presence.own', 'sync.list', 'setting.privacy_status', 'setting.get_many', 'setting.get'],
    ]);
    /** What may go out between a shared read and its second ask: it changes nothing they read. */
    static readonly HARMLESS: ReadonlySet<string> = new Set(['avatar.visible', 'color.batch', 'storage.status', 'library.version', 'log.write']);

    #transport: Transport;
    /** The shared reads out now, by their words. */
    #sharing = new Map<string, Promise<unknown>>();
    #pending = new Map<number, Pending>();
    /** The request a promise was given for, and whether it is a later asker's own copy (`taken`). */
    #asked = new WeakMap<Promise<unknown>, { token: number; copy: boolean }>();
    /** The requests that timed out, token to `module.method`, for the line a late reply gets; the newest TIMED_OUT_KEPT. */
    #timedOut = new Map<number, string>();
    static readonly TIMED_OUT_KEPT = 256;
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
    /** The main tier as the page knows it (`setMainTier`). */
    #tier: MainTier = 'open';
    /** Notifies held for the main tier, by their words (module, method, args), in the order last said. */
    #held = new Map<string, OutboundFrame>();
    /** Requests held while unsure, by token, sent once the tier opens. */
    #deferred = new Map<number, OutboundFrame>();
    /** Told when libtacky refused a request because its main tier is closed (`onTierRefused`). */
    #refusedHandlers = new Set<() => void>();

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

    /** `Transport.stageWaitMs`. */
    get stageWaitMs(): number {
        return this.#transport.stageWaitMs ?? 3000;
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

    /** `stop()` ran: nothing more will be answered. */
    get stopped(): boolean {
        return this.#stopped;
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
     * A backend that died after `ready` is not just a log line, with every
     * request sitting out its 30 s timeout while the page shows the backend
     * as up: what is waiting fails at once, anything
     * asked later fails at once, and the subscribers (the backend notice)
     * are told.
     */
    #close(reason: string): void {
        if (this.#closed !== null) return;
        this.#closed = maskCodes(reason) || 'the backend stopped';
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
        this.#held.clear();
        this.#deferred.clear();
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

    /** The main tier as the page knows it. */
    get mainTier(): MainTier {
        return this.#tier;
    }

    /**
     * What the page now knows of the main tier (see `CLIENT_MODULES`):
     * the store's status read (`call` and `locked` closed, anything else
     * open), the shell's word that a close is coming or the page's return
     * to sight (unsure), libtacky's `storage <Locked> -reason main` (closed,
     * heard here). Open: what was held goes out, in order. Closed: the
     * requests held fail; the notifies wait on.
     */
    setMainTier(tier: MainTier): void {
        if (tier === this.#tier) return;
        this.#tier = tier;
        if (tier === 'closed') {
            for (const token of this.#deferred.keys()) {
                const p = this.#pending.get(token);
                if (!p) continue;
                this.#pending.delete(token);
                if (p.timer !== undefined) clearTimeout(p.timer);
                p.reject(new BackendError(p.module, p.method, Backend.TIER_CLOSED));
            }
            this.#deferred.clear();
            return;
        }
        if (tier !== 'open' || this.#stopped) return;
        const held = [...this.#held.values()];
        this.#held.clear();
        for (const frame of held) this.#out(frame);
        const deferred = [...this.#deferred];
        this.#deferred.clear();
        for (const [token, frame] of deferred) if (this.#pending.has(token)) this.#transport.send(frame);
    }

    /**
     * Be told when libtacky refused a request because its main tier is
     * closed while the page took it to be open (the phone unlocked in an
     * open chat, the page's words out before the store's status was read
     * again): the request waits for the tier now (`setMainTier` unsure), and
     * the store reads the status again (`Store.checkMainTier`).
     *
     * @returns an unsubscribe function.
     */
    onTierRefused(fn: () => void): () => void {
        this.#refusedHandlers.add(fn);
        return () => this.#refusedHandlers.delete(fn);
    }

    /** Whether a refusal is for want of the main tier: by libtacky's code where it brought one, never by a server's refusal (`condition`), else by the words, its own (client.tcl) or this page's (`TIER_CLOSED`). */
    static tierRefusal(why: unknown, code: unknown = '', condition: unknown = ''): boolean {
        // {TACKY TIER call MODULE}; `TACKY TIER full` is a client built without the module, which no opening brings.
        if (typeof code === 'string' && code) return /^TACKY TIER call\b/.test(code);
        return !condition && typeof why === 'string' && why.includes('the main tier is closed');
    }

    /** How many times one request is said again after libtacky refused it as closed: a status that reads open while the clients are not rebuilt yet must not send it round for ever. */
    static readonly TIER_RETRIES = 3;

    /** What a request for the main tier fails with while it is closed. */
    static readonly TIER_CLOSED = 'the main tier is closed (storage `call`): this account has no such module until it opens';

    /** A notify's frame out now, or queued behind the transport's start. */
    #out(frame: OutboundFrame): void {
        if (!this.#ready) {
            const key = `${frame[0]}.${frame[1]}`;
            if (Backend.COALESCED.has(key)) this.#early = this.#early.filter((e) => e.key !== key);
            this.#early.push({ key, frame });
            return;
        }
        this.#transport.send(frame);
    }

    /**
     * Send a request and wait for its one reply.
     *
     * @param args the argument object; the backend prefixes each key with `-`.
     *   The account key is **`acc`**, never `jid` (libtacky's docs/using.md).
     * @param opts `opening`: asked for the store's open, given
     *   `OPEN_TIMEOUT_MS` (see `OPENING`).
     */
    request<T = JsonValue>(module: string, method: string, args: Args = {}, opts: { opening?: boolean } = {}): Promise<T> {
        if (!this.#started) {
            return Promise.reject(new BackendError(module, method, 'backend not started'));
        }
        if (this.#closed !== null) {
            return Promise.reject(new BackendError(module, method, `the backend stopped: ${this.#closed}`));
        }
        const waits = this.#gated(module, method, args);
        if (waits === true) return Promise.reject(new RouteWaits(module, method, RouteWaits.TEXT));
        if (waits !== false) {
            return waits.then((w) => {
                if (w) throw new RouteWaits(module, method, RouteWaits.TEXT);
                return this.#send<T>(module, method, args, opts);
            });
        }
        return this.#send<T>(module, method, args, opts);
    }

    #send<T>(module: string, method: string, args: Args, opts: { opening?: boolean }): Promise<T> {
        const name = `${module}.${method}`;
        if (!Backend.SHARED.has(name) || this.#tier !== 'open') {
            this.#between(name);
            return this.#ask<T>(module, method, args, opts);
        }
        const key = JSON.stringify([name, this.#spellArgs(args), !!opts.opening]);
        const out = this.#sharing.get(key) as Promise<T> | undefined;
        // Its own copy: a caller may sort or fill in what it was given.
        if (out) {
            const mine = out.then(ownCopy);
            const first = this.#asked.get(out);
            if (first) this.#asked.set(mine, { token: first.token, copy: true });
            return mine;
        }
        // Over the moment its answer is read, not a microtask later: an event of the same run is newer than it.
        const asked = this.#ask<T>(module, method, args, opts, () => {
            if (this.#sharing.get(key) === asked) this.#sharing.delete(key);
        });
        this.#sharing.set(key, asked);
        return asked;
    }

    /** A word of `name` goes out: no read asked before it answers one asked after it. */
    #between(name: string): void {
        if (this.#sharing.size && !Backend.SHARED.has(name) && !Backend.HARMLESS.has(name)) this.#sharing.clear();
    }

    #ask<T>(module: string, method: string, args: Args, opts: { opening?: boolean }, over?: () => void): Promise<T> {
        const gated = this.#tier !== 'open' && Backend.needsMain(module, args);
        if (gated && this.#tier === 'closed') {
            return Promise.reject(new BackendError(module, method, Backend.TIER_CLOSED));
        }
        const token = this.#nextToken++;
        const name = `${module}.${method}`;
        const opening = opts.opening || Backend.OPENING.has(name);
        const limit = Backend.UNTIMED.has(name)
            ? 0
            : opening && this.#timeoutMs > 0
              ? Math.max(this.#timeoutMs, Backend.OPEN_TIMEOUT_MS)
              : Backend.ARCHIVE.has(name) && this.#timeoutMs > 0
                ? Math.max(this.#timeoutMs, Backend.ARCHIVE_TIMEOUT_MS)
                : name === 'message.upload_slot' && this.#timeoutMs > 0
                  ? Math.max(this.#timeoutMs, Backend.SLOT_TIMEOUT_MS)
                  : this.#timeoutMs;
        const heard: Pending['heard'] = [];
        const asked = new Promise<T>((resolve, reject) => {
            const timer =
                limit > 0
                    ? setTimeout(() => {
                          this.#pending.delete(token);
                          this.#timedOut.set(token, name);
                          if (this.#timedOut.size > Backend.TIMED_OUT_KEPT) {
                              const oldest = this.#timedOut.keys().next().value;
                              if (oldest !== undefined) this.#timedOut.delete(oldest);
                          }
                          over?.();
                          reject(
                              new BackendTimeout(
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
                resolve: (value: JsonValue) => {
                    over?.();
                    for (const take of heard) take(value);
                    (resolve as (value: JsonValue) => void)(value);
                },
                reject: (err) => {
                    over?.();
                    reject(err);
                },
                timer,
                heard,
            });
            const frame: OutboundFrame = [module, method, this.#spellArgs(args), token];
            if (Backend.needsMain(module, args)) this.#pending.get(token)!.frame = frame;
            if (gated) this.#deferred.set(token, frame);
            else this.#transport.send(frame);
        });
        this.#asked.set(asked, { token, copy: false });
        return asked;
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
        const waits = this.#gated(module, method, args);
        if (waits !== false) {
            void Promise.resolve(waits).then((w) => {
                if (w) {
                    console.warn(`anotherim: ${module}.${method} not sent: ${RouteWaits.TEXT}`);
                    this.onKeptBack?.(module, method);
                }
                else if (!this.#stopped) this.#tell(module, method, args);
            });
            return;
        }
        this.#tell(module, method, args);
    }

    #tell(module: string, method: string, args: Args): void {
        this.#between(`${module}.${method}`);
        const frame: OutboundFrame = [module, method, this.#spellArgs(args)];
        if (this.#tier !== 'open' && Backend.needsMain(module, args)) {
            this.#hold(frame);
            return;
        }
        this.#out(frame);
    }

    /** A notify held for the main tier: the latest of alike words, at most `HELD_MAX`. */
    #hold(frame: OutboundFrame): void {
        const key = JSON.stringify(frame);
        this.#held.delete(key);
        this.#held.set(key, frame);
        if (this.#held.size > Backend.HELD_MAX) this.#held.delete(this.#held.keys().next().value!);
    }

    /** How many notifies wait for the main tier to open. Used by the tests. */
    get heldCount(): number {
        return this.#held.size;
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

    /**
     * `take` gets the answer `asked` stands for as its frame comes, before
     * any frame after it: for a state read whole that events then keep
     * current. The frames of a run (tauri-transport.ts takeRun) are handed
     * over in one task and a promise goes on after all of them, so an answer
     * taken there lands on top of the newer events. `asked` is what a
     * request gave, itself: of one made from it, or of a request that has not
     * gone out yet, the answer is taken as the promise goes on.
     * Settles as `asked` does, and fails if `take` threw.
     */
    taken<T>(asked: Promise<T>, take: (value: T) => void): Promise<void> {
        const of = this.#asked.get(asked);
        const pending = of && this.#pending.get(of.token);
        if (!of || !pending) return asked.then(take);
        let failed: { err: unknown } | null = null;
        pending.heard.push((v) => {
            try {
                take((of.copy ? ownCopy(v) : v) as T);
            } catch (err) {
                failed = { err };
            }
        });
        return asked.then(() => {
            if (failed) throw failed.err;
        });
    }

    /** How many requests are still waiting. Used by the tests and the debug pane. */
    get pendingCount(): number {
        return this.#pending.size;
    }

    #onFrame(frame: InboundFrame): void {
        if (isEvent(frame)) {
            // The tier closed: before the subscribers, whose reload may let
            // a word or two out first.
            if (frame[1] === 'storage' && (frame[2] === 'Locked' || frame[2] === '<Locked>') && frame[3]?.reason === 'main') this.setMainTier('closed');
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
            // A reply to a token we never sent, a second reply to one we
            // did, or one that came after its request timed out: dropped
            // rather than guessed. Its token, kind and request alone go to
            // the console, which the shells keep in a log file made to be
            // shared: never the reply, which carries names and bodies.
            const asked = this.#timedOut.get(token);
            this.#timedOut.delete(token);
            console.warn(`anotherim: reply for unknown token ${token} (${frame[0]}${asked ? ` to ${asked}, after its timeout` : ''})`);
            return;
        }
        // libtacky's main tier closed under a request the page sent while it
        // took the tier to be open (the phone unlocked in an open chat, the
        // relock's reopen not done yet): not an error to show, but a word to
        // say again once the tier is open -- the open chat's history, its
        // calls, its blocked state would come back empty, with Retry the
        // only way out. It waits as a request asked
        // while unsure does, and the store reads the status again.
        // Refused while the tier is already known closed: no open to wait
        // for here, so it fails at once with the tier's words rather than
        // by its timer, or never for one with none (RV18 L3).
        if (isError(frame) && Backend.tierRefusal(frame[2], frame[3]?.code, frame[3]?.condition) && this.#tier === 'closed') {
            this.#pending.delete(token);
            if (pending.timer !== undefined) clearTimeout(pending.timer);
            pending.reject(new BackendError(pending.module, pending.method, Backend.TIER_CLOSED));
            return;
        }
        if (isError(frame) && pending.frame && Backend.tierRefusal(frame[2], frame[3]?.code, frame[3]?.condition) && !this.#stopped && (pending.refused ?? 0) < Backend.TIER_RETRIES) {
            pending.refused = (pending.refused ?? 0) + 1;
            this.#deferred.set(token, pending.frame);
            if (this.#tier === 'open') this.setMainTier('unsure');
            for (const fn of [...this.#refusedHandlers]) {
                try {
                    fn();
                } catch (err) {
                    console.error('anotherim: a tier-refused handler threw', err);
                }
            }
            return;
        }
        this.#pending.delete(token);
        if (pending.timer !== undefined) clearTimeout(pending.timer);
        if (isError(frame)) {
            if (typeof frame[2] === 'string' && frame[2].includes('written by a newer libtacky')) newerStoreHook?.(frame[2]);
            const said = (k: string): string => (typeof frame[3]?.[k] === 'string' ? (frame[3][k] as string) : '');
            pending.reject(new BackendError(pending.module, pending.method, frame[2], said('code'), said('condition'), said('type'), said('text')));
        } else {
            if (pending.module === 'account' && pending.method === 'list' && Array.isArray(frame[2])) {
                for (const acc of frame[2]) if (typeof acc === 'string') this.#learn(acc);
            }
            pending.resolve(frame[2]);
        }
    }

    /*
     * An account's address has one spelling in the app: the one `account
     * list` answers, which every account map, list row and key is by. An
     * older libtacky kept an account as it was first typed
     * (`Ann@example.org`) but stamped its events, once bound, with the
     * server's lower-case JID, and refused a method called with any other
     * spelling than the stored one; a newer one normalises every bare JID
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
        // Shown and logged: no backup code in it.
        const args = this.#spellArgs(module === 'error' || module === 'backend' ? maskCodesIn(frame[3]) : frame[3]);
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
