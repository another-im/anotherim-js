import type { Backend } from '../protocol/backend.js';
import { errorCondition, notSaved, reason, refusedAs } from './reason.js';
import type { JsonValue } from '../protocol/frames.js';
import type { TackyApi } from '../protocol/api.js';
import { isDark, messageAttachments, roomOf, unlistedSender } from '../protocol/model.js';
import { isWebxdc } from '../protocol/webxdc.js';
import type { GotoResult, Message, Poll, TextRange } from '../protocol/model.js';
import type { MessageOwnReadReply } from '../protocol/generated/api.js';
import { eventKey, keyOf, keyStamp, threadRootKey, type MsgKey } from '../protocol/message-key.js';
import { t } from '../i18n/index.js';
import { learnLimit } from './long-message.js';
import { wireStr } from '../protocol/coerce.js';
import { isGuestAccount } from './guest-link.js';
import { notePhase } from '../long-tasks.js';

/**
 * The open chat's window of history: the web twin of the Qt client's
 * `ChatModel`, and the frames are its frames.
 *
 * The window grows both ways, 50 rows a page, one request per direction in
 * flight, each tagged `<chat>/<dir>` so a switch can `message cancel` it. A
 * direction that failed stays quiet until `retry` -- the view asks on every
 * scroll, and an unreachable archive would otherwise cost a request per
 * pixel -- and `conn <State> connected` is that retry, never a reload: a
 * reload empties the window the reader is reading.
 *
 * `atTail` is the claim that the window holds the chat's newest row. Live
 * `<New>` rows are only inserted while it holds and no catch-up is running;
 * otherwise inserting one would move the "new" cursor past an unfetched run
 * and leave a gap for ever. They are in the store, and the forward paging or
 * the catch-up reconcile fetches them.
 *
 * Rows are kept oldest first, as the views draw them (Qt keeps them newest
 * first for its bottom-to-top list; the order is the only difference), and
 * named by their key (`message-key.ts`, libtacky's id): a row whose stamp
 * moves keeps its place in every map and only moves in the order.
 */

export type HistoryDir = 'init' | 'old' | 'new' | 'catchup' | 'fresh' | 'goto' | 'trust' | 'fill' | 'below' | 'gap' | 'apps';

export const PAGE = 50;

const DIRS: HistoryDir[] = ['init', 'old', 'new', 'goto', 'catchup', 'fresh', 'trust', 'fill', 'below', 'gap', 'apps'];

/** How many archive pages `#gapLanded` reads into one gap at most; the reader's own paging goes on from there. */
const GAP_PAGES = 4;

/** How long after an app's update outside a catch-up its lines are looked for, one look for a burst; and how many a look takes past the rows held. */
const APPS_MS = 1500;
const APPS_MORE = 200;


/**
 * The window's bound (`trim`): past TRIM_AT rows, those more than
 * KEEP_AROUND beyond the ones on screen go, either way, and paging brings
 * them back. Without it a long read back through a chat keeps every page it
 * passes, each row drawn with its pictures, and an iPhone's tab, which shares
 * one memory budget with the backend's worker, is killed for it.
 */
export const TRIM_AT = 4 * PAGE;
export const KEEP_AROUND = PAGE;

/** A row tinted after a jump lands on it, for as long as `ChatPage.qml`'s fade. */
export const HIGHLIGHT_MS = 1600;

/**
 * The scope of a threads view's General (state/room-threads.ts): the chat's
 * messages in no XEP-0201 thread, strictly. No thread id is ever this (XML
 * carries no NUL).
 */
export const GENERAL_SCOPE = '\u0000general';

export interface HistoryState {
    acc: string;
    chat: string;
    groupchat: boolean;
    /**
     * The XEP-0201 scope this window pages (THREADS.md §3): `""` the chat's
     * timeline without its threads' rows, an id one thread, null every row
     * of the chat, threads and all ("Threads" off). Every page is asked
     * for in it, a live row from another scope is not this window's, and a
     * tail in another scope leaves this window's own where it was.
     * `GENERAL_SCOPE` the chat's messages in no thread at all (the threads
     * view's General, state/room-threads.ts): asked for with `general`, and
     * a rootless thread's rows are not its own.
     */
    thread: string | null;
    messages: Message[];
    atTail: boolean;
    /** A catch-up bracket for this chat is open. */
    catchupBusy: boolean;
    /**
     * The chat is being read again after its `<CatchupDone>` (`#reconcile`):
     * until that page lands the window may still lack what the walk filled.
     */
    settling: boolean;
    /** An `init` or `old` page is out: what the "older" pill spins for. */
    loadingOlder: boolean;
    /** Why an `init` or `old` page failed, for the pill; "" otherwise. */
    loadError: string;
    /**
     * A page failed while the account was not connected: the network is
     * what it waits for, so no error is shown (the pill says Offline) and
     * the next connect asks again (`retry`).
     */
    offlineWait: boolean;
    /** The account's session is up; a page asked offline is buffered, not moving. */
    online: boolean;
    /** An older page came back empty: the archive is dry for now. */
    olderExhausted: boolean;
    /** The row a jump landed on (its key), tinted until the fade; '' for none. */
    highlight: MsgKey;
    /** The search hit whose matched characters are marked (its key), and where. */
    marks: { key: MsgKey; ranges: TextRange[] };
}

export interface HistoryHooks {
    /** A jump whose messages the device could not store, in words: it lands nowhere, and nothing else says why. */
    onNotSaved?: (text: string) => void;
    /** The rows changed (any change): the store mirrors them into `AppState`. */
    onMessages?: (messages: Message[]) => void;
    /** Rows that are new to the window, for the thumbnails they imply. */
    onInserted?: (rows: Message[]) => void;
    /** Rows `trim` let go, for the files they held (the window already without them). */
    onDropped?: (rows: Message[]) => void;
    /**
     * Whether tacky keeps a message's earlier forms (`preserve_history`, on
     * unless told otherwise): a `<Retracted>` then leaves the row with a
     * history, which the event does not carry.
     */
    preserving?: () => boolean;
    /**
     * Whether the chat is an OTR secret chat, whose window shows OTR's rows
     * alone: a row of any other encryption a store filed under its
     * full JID -- the contact's archived OMEMO, from an older version -- is
     * left out. libtacky neither stores nor serves one; this keeps the window
     * right whatever the backend hands it.
     */
    offRecord?: (acc: string, chat: string) => boolean;
    /**
     * The chat's own window (not a thread pane's): it asks the read point
     * with its first page, and a first page a hole in the store cut short
     * comes with the store's rows below it (`#belowFirstPage`).
     */
    readPoint?: boolean;
}

type Listener = (s: HistoryState) => void;

const EMPTY: HistoryState = {
    acc: '',
    chat: '',
    groupchat: false,
    thread: '',
    messages: [],
    atTail: true,
    catchupBusy: false,
    settling: false,
    loadingOlder: false,
    loadError: '',
    offlineWait: false,
    online: false,
    olderExhausted: false,
    highlight: '',
    marks: { key: '', ranges: [] },
};

export class ChatHistory {
    #api: TackyApi;
    #hooks: HistoryHooks;
    #state: HistoryState = EMPTY;
    #listeners = new Set<Listener>();
    #anchored = new Set<(key: MsgKey) => void>();
    #jumping = new Set<() => void>();
    /** Directions with a request out, and the generation that request carries. */
    #inflight = new Map<HistoryDir, number>();
    #gen = 0;
    #failed = new Set<HistoryDir>();
    #tailTs = 0;
    /**
     * The newest row the window holds that the store vouches for: from a
     * page, or live with no catch-up bracket open. A reconcile pages from
     * here, not from a row that landed live mid-sync above the sync's rows.
     */
    #synced = 0;
    /**
     * Who stopped this room's last encrypted send, from `omemo
     * <MembersUnreachable>`, kept for the `<Status>` that fails the row
     * right after it (tacky tells who, then fails the row with `encrypt`).
     */
    #unreachable: string[] | null = null;
    /**
     * Ticks a catch-up moved, by row: applied in one redraw when it is done
     * rather than one per event. Only the peer's receipts wait; a
     * server's word on our own send is shown at once.
     */
    #heldTicks = new Map<MsgKey, string>();
    /** This chat's own `<CatchupDone>` came since the last bracket opened (see `#onMessage`). */
    #chatDone = false;
    /**
     * The catch-up brackets open now, every chat's (`acc\njid`, the
     * account's walk with an empty jid), so a chat opened while one runs
     * knows its window may span stretches the walk has yet to fill
     * (HANDBOOK, `history`) -- not only one opened before the bracket did.
     */
    #brackets = new Set<string>();
    /** A `<CatchupDone>` for this chat asked for it to be read again (`settling`). */
    #afterCatchup = false;
    /**
     * What the catch-ups behind the newest page read again (`#refresh`)
     * stored for this chat: the page must hold that many rows the window
     * lacks before the rows it holds below the page may stay (`#swapIn`).
     */
    #freshStored = 0;
    /**
     * Unreadable rows (`Message.unreadable`) that landed live while the
     * newest page was read again: the only ones `#swapIn` keeps above that
     * page. Any other one there is a placeholder or a run the store let go
     * -- its message handed over by our other device under its own stamp
     * (history/0), a little older than the placeholder's.
     */
    #liveUnreadable = new Set<MsgKey>();
    /**
     * A stretch the window spans without its rows (`reachBack`): the store's
     * rows at and below `lo` drawn under rows from `hi` up, a hole in the
     * store between them that the archive is asked for (`#gapLanded`).
     */
    #gap: { lo: MsgKey; hi: MsgKey; loTs: number; hiTs: number; pages: number } | null = null;
    /** The read point asked with the first page (`readPoint`), and its stamp once in (0 not yet, -1 none). */
    #readAsk: { acc: string; chat: string; reply: Promise<MessageOwnReadReply>; ts: number } | null = null;
    /** A re-read of the window's sender flags, waiting for the trust events of one decision to land. */
    #trustSoon: ReturnType<typeof setTimeout> | undefined;
    #appsSoon: ReturnType<typeof setTimeout> | undefined;
    /** An app of this chat was told an update inside a catch-up: its lines are read at the end (`#onApp`). */
    #appsDue = false;
    #fade: ReturnType<typeof setTimeout> | undefined;

    constructor(backend: Backend, api: TackyApi, hooks: HistoryHooks = {}) {
        this.#api = api;
        this.#hooks = hooks;
        backend.on('conn', null, (args, _m, name) => this.#onConn(name, args));
        backend.on('message', null, (args, _m, name) => this.#onMessage(name, args));
        backend.on('polls', 'Updated', (args) => this.#onPoll(args));
        backend.on('webxdc', 'Update', (args) => this.#onApp(args));
        backend.on('omemo', 'MembersUnreachable', (args) => this.#onUnreachable(args));
        backend.on('omemo', 'TrustList', (args) => this.#onTrust(args, true));
        backend.on('omemo', 'TrustChanged', (args) => this.#onTrust(args, true));
        backend.on('omemo', 'BlindTrust', (args) => this.#onTrust(args, false));
        // A contact's first key is known as theirs once they were written to, and a scanned or accepted one at once; no event says it of the rows (libtacky 1.5).
        backend.on('chatmail', 'Verified', (args) => this.#onMailKnown(args));
        backend.on('ox', 'TrustList', (args) => this.#onMailKnown(args));
        const wrote = (args: Record<string, JsonValue>) => wireStr(args.chat ?? args.jid) === this.#state.chat && this.#onMailKnown(args);
        backend.on('message', 'New', (args) => (args.message as { is_outgoing?: boolean } | undefined)?.is_outgoing && wrote(args));
        backend.on('message', 'Status', wrote);
    }

    get state(): HistoryState {
        return this.#state;
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /**
     * Hear a jump set off, before the window moves: a reply's quote, a
     * search hit, a pin, the media browser -- whoever asked. Not the
     * reader's place put back (`flash` false), which is no jump.
     */
    onJump(fn: () => void): () => void {
        this.#jumping.add(fn);
        return () => this.#jumping.delete(fn);
    }

    /** Hear where a jump landed (the row's key, '' nowhere), so the view can scroll to it. */
    onAnchored(fn: (key: MsgKey) => void): () => void {
        this.#anchored.add(fn);
        return () => this.#anchored.delete(fn);
    }

    /**
     * Show a chat from its newest page, as `ChatModel::reload` does: what was
     * out for the previous one is cancelled, and everything learnt about it
     * -- the tail, the failures -- goes with it.
     *
     * Resolves when the first page has landed (or failed).
     */
    open(acc: string, chat: string, groupchat: boolean, online = false, thread: string | null = ''): Promise<void> {
        this.#cancelAll();
        clearTimeout(this.#fade);
        clearTimeout(this.#trustSoon);
        this.#trustSoon = undefined;
        this.#appsLater(false);
        this.#failed.clear();
        this.#tailTs = 0;
        this.#synced = 0;
        this.#unreachable = null;
        this.#heldTicks.clear();
        this.#chatDone = false;
        this.#freshStored = 0;
        this.#liveUnreadable.clear();
        this.#afterCatchup = false;
        const catchupBusy = !!acc && !!chat && (this.#brackets.has(`${acc}\n${chat}`) || (!groupchat && this.#brackets.has(`${acc}\n`)));
        this.#patch({ ...EMPTY, acc, chat, groupchat, online, thread, catchupBusy }, true);
        if (!acc || !chat) return Promise.resolve();
        // Re-fires `conn <State>`, so a window opened after the account came
        // up still learns it is online.
        this.#api.connPull(acc, 'State');
        // And where the chat's newest row is, so a window brought back to it
        // by a jump (a reply's quote and back) knows it holds the
        // tail and takes live rows again; otherwise only the next message's
        // <Tail> would say so, and that message would be dropped.
        this.#api.messagePullTail(acc, chat);
        // The read point, asked ahead of the first page so its answer comes
        // first: a first page a hole cut short takes the store's rows down
        // from it before it is drawn (`#issue`).
        this.#readAsk = null;
        if (this.#hooks.readPoint && (thread === '' || thread === null)) {
            const ask = { acc, chat, reply: this.#api.messageOwnRead(acc, chat), ts: 0 };
            this.#readAsk = ask;
            ask.reply.then(
                (r) => {
                    const ts = Number(r?.timestamp ?? 0);
                    ask.ts = Number.isFinite(ts) && ts > 0 ? ts : -1;
                },
                () => {
                    ask.ts = -1;
                },
            );
        }
        return this.#issue('init');
    }

    close(): void {
        void this.open('', '', false);
    }

    /** Page back from the oldest row, unless that direction failed or is out. */
    loadOlder(): void {
        // The store's rows below are on their way (`reachBack`): a page back
        // now would ask the archive across the hole for them.
        if (!this.#state.messages.length || this.#failed.has('old') || this.#inflight.has('below')) return;
        void this.#issue('old');
    }

    /**
     * Draw the store's rows at and below `ts` -- a stamp the store holds,
     * the chat's read point -- under the window at once, when the window
     * stops above it. libtacky's store may hold a hole between them (a
     * reconnect's, above what was the chat's newest row then): its newest
     * page ends at the hole, and a page back from it asks the archive, the
     * rows below the hole -- the history the reader had read -- waiting on
     * the answer, an archive across a slow link or a session coming up
     * (the owner's 0.10.1, 2026-12-17). A jump of the store's own (`message
     * goto`, local) is not bounded by the hole above its anchor; what it
     * brings goes under the window, and the archive is asked for the
     * stretch between (`#gapLanded`), its rows put in their place as they
     * come. Nothing below in the store: a page back, as ever.
     */
    reachBack(ts: number): void {
        const { acc, chat, messages } = this.#state;
        if (!acc || !chat || !messages.length || ts <= 0 || messages[0]!.timestamp <= ts || this.#inflight.has('below')) return;
        const gen = this.#start('below');
        this.#api.messageGoto(acc, chat, ts, { limit: PAGE, tag: this.#tag('below'), source: 'local', ...this.#scope() }).then(
            (res) => {
                if (this.#inflight.get('below') !== gen) return;
                this.#finish('below');
                if (!this.#underWindow(res)) this.loadOlder();
            },
            () => {
                if (this.#inflight.get('below') !== gen) return;
                this.#finish('below');
                this.loadOlder();
            },
        );
    }

    /**
     * A local jump's slice (`reachBack`, the first page's own) put under the
     * window: its rows older than the window's oldest, and the archive asked
     * for the stretch between unless the slice met that row. False when it
     * brought nothing below.
     */
    #underWindow(res: GotoResult | undefined): boolean {
        const top = this.#state.messages[0];
        const slice = (Array.isArray(res?.messages) ? res.messages : []).filter((m) => m && m.timestamp);
        const under = top ? slice.filter((m) => m.timestamp < top.timestamp) : [];
        if (!top || !under.length) return false;
        // Met the window's oldest row: one stretch, nothing between.
        const met = slice.some((m) => keyOf(m) === keyOf(top));
        this.#apply(slice.filter((m) => m.timestamp <= top.timestamp));
        if (met) return true;
        const lo = under.reduce((a, b) => (b.timestamp > a.timestamp ? b : a));
        this.#gap = { lo: keyOf(lo), hi: keyOf(top), loTs: lo.timestamp, hiTs: top.timestamp, pages: 0 };
        void this.#issue('gap');
        return true;
    }

    /**
     * The chat's read point (`message own_read`), asked with its first page
     * by the chat's own window (`HistoryHooks.readPoint`), for the view's
     * divider too; null for another chat or none asked.
     */
    readPoint(acc: string, chat: string): Promise<MessageOwnReadReply> | null {
        const r = this.#readAsk;
        return r && r.acc === acc && r.chat === chat ? r.reply : null;
    }

    /**
     * A page of the gap `reachBack` left landed: its rows between the two
     * edges go in their place. A page that did not reach the lower edge
     * asks for the next one down from its oldest row, a few at most; a
     * window that lost either edge meanwhile (trimmed, read again) drops
     * the gap with it.
     */
    #gapLanded(page: Message[]): void {
        const gap = this.#gap;
        if (!gap) return;
        const rows = this.#state.messages;
        if (!rows.some((m) => keyOf(m) === gap.lo) || !rows.some((m) => keyOf(m) === gap.hi)) {
            this.#gap = null;
            return;
        }
        const inside = page.filter((m) => m && m.timestamp > gap.loTs && m.timestamp < gap.hiTs);
        if (inside.length) this.#apply(inside);
        const oldest = page.reduce((n, m) => (m && m.timestamp ? Math.min(n, m.timestamp) : n), Infinity);
        if (!inside.length || oldest <= gap.loTs || ++gap.pages >= GAP_PAGES) {
            this.#gap = null;
            return;
        }
        gap.hiTs = oldest;
        void this.#issue('gap');
    }

    /** Page forward from the newest row; nothing to do while at the tail. */
    loadNewer(): void {
        if (!this.#state.messages.length || this.#failed.has('new') || this.#state.atTail) return;
        void this.#issue('new');
    }

    /** Ask the failed directions again: the pill's Retry and every reconnect. */
    retry(): void {
        const failed = [...this.#failed];
        if (failed.includes('init')) void this.#issue('init');
        if (!this.#state.messages.length) return;
        if (failed.includes('fresh')) this.#refresh();
        if (failed.includes('old')) void this.#issue('old');
        if (failed.includes('new')) void this.#issue('new');
        if (failed.includes('gap') && this.#gap) void this.#issue('gap');
    }

    /**
     * Read the newest page again with the window left on screen, and swap
     * it in when it lands (`#landed`): what a catch-up stored may sit
     * beneath rows already shown, or past a gap above them. Emptying the
     * window first, as a jump back to the bottom does, would blank the open
     * chat until the page came back -- under a catch-up, as late as its end.
     */
    #refresh(stored = 0): void {
        // Added up: a read cancelled here never landed, so what the
        // catch-up before this one stored is still to be found.
        this.#freshStored += stored;
        this.#liveUnreadable.clear();
        for (const dir of ['init', 'old', 'new', 'catchup', 'fresh'] as const) this.#cancel(dir);
        this.#syncLoading();
        void this.#issue('fresh');
    }

    /**
     * Read the open chat's newest page again, the window left on screen
     * until it lands: a notice's tap on the chat already open, whose window
     * a paused page may have held since before what was stored meanwhile
     * (a push run's catch-up, the messages after the resume). A window off
     * the tail goes back to it by itself (the view's `onReopened`).
     */
    reread(): void {
        if (!this.#state.acc || !this.#state.chat || !this.#state.atTail || !this.#state.messages.length) return;
        this.#refresh();
    }

    /** Back to the newest page, after a jump left the tail behind. */
    resetToBottom(): void {
        this.#cancelAll();
        this.#synced = 0;
        this.#patch({ messages: [], atTail: false, olderExhausted: false }, true);
        void this.#issue('init');
    }

    /** Land on a message by its stamp -- a search hit, which the store has. */
    gotoTimestamp(ts: number, source: 'local' | 'remote' = 'local', flash = true): void {
        const scope = this.#scope();
        this.#goto(
            (tag) => this.#api.messageGoto(this.#state.acc, this.#state.chat, ts, { limit: PAGE, tag, source, ...scope }),
            flash,
        );
    }

    /** Land on the message a row answers; a row with no `reply_id` goes nowhere. */
    gotoReply(key: MsgKey): void {
        const m = this.#state.messages.find((x) => keyOf(x) === key);
        if (!m) return;
        if (!m.reply_id) {
            this.#announce('');
            return;
        }
        const replyId = m.reply_id;
        // goto_reply takes no `general`: General's jump goes by the timeline's scope.
        const scope = this.#state.thread === GENERAL_SCOPE ? { thread: '' } : this.#scope();
        this.#goto((tag) =>
            this.#api.messageGotoReply(this.#state.acc, this.#state.chat, {
                reply_id: replyId,
                reply_to: m.reply_to ?? '',
                limit: PAGE,
                tag,
                ...scope,
            }),
        );
    }

    /**
     * Land on a message by its archive id (a room's stanza-id), which a link
     * into the chat names: from the store, else asked of the archive once
     * (`message fetch`). Whether it was found; the window stays as it is
     * where it was not.
     */
    gotoId(id: string): Promise<boolean> {
        const { acc, chat } = this.#state;
        const scope = this.#state.thread === GENERAL_SCOPE ? { thread: '' } : this.#scope();
        return new Promise((resolve) => {
            this.#goto((tag) => {
                const look = () => this.#api.messageGotoReply(acc, chat, { reply_id: id, limit: PAGE, tag, ...scope });
                const found = look().then(async (r) => {
                    if (Number(r?.anchor)) return r;
                    return Number(await this.#api.wire.message.fetch({ acc, jid: chat, id }).catch(() => 0)) ? look() : r;
                });
                found.then((r) => resolve(!!Number(r?.anchor)), () => resolve(false));
                return found;
            });
            if (!acc || !chat) resolve(false);
        });
    }

    /**
     * Light up a row held now for a moment, as a jump does, without moving
     * the window: the reply target Ctrl+Up picked. The page scrolls to it.
     */
    flash(key: MsgKey): void {
        if (!key || !this.#state.messages.some((m) => keyOf(m) === key)) return;
        clearTimeout(this.#fade);
        this.#patch({ highlight: key });
        this.#fade = setTimeout(() => this.#patch({ highlight: '' }), HIGHLIGHT_MS);
    }

    /** Mark one message's matched characters (a search hit, by its key); empty clears. */
    highlightMatches(key: MsgKey, ranges: TextRange[]): void {
        this.#patch({ marks: ranges.length && key ? { key, ranges } : { key: '', ranges: [] } });
    }

    /**
     * Bound the window to the rows on screen, `first` to `last` (keys), and
     * KEEP_AROUND each side, once it holds more than TRIM_AT (see there).
     * The older side dropped is no longer the archive's end, the newer side
     * no longer the tail: paging either way reads them again, and a live
     * row waits for that paging, as on any window off the tail. Not while a
     * page is out that the dropped side's edge was its cursor for (it would
     * land past a hole), nor while a jump, a first page or a reread is out;
     * the row a jump lit up and the search hit marked stay, and with them
     * every row between them and the screen.
     */
    trim(first: MsgKey, last: MsgKey): void {
        const rows = this.#state.messages;
        if (rows.length <= TRIM_AT) return;
        if ((['init', 'goto', 'fresh', 'catchup', 'fill', 'below', 'gap'] as const).some((d) => this.#inflight.has(d))) return;
        const at = (key: MsgKey) => (key ? rows.findIndex((m) => keyOf(m) === key) : -1);
        const i = at(first);
        const j = at(last);
        if (i < 0 || j < i) return;
        let from = this.#inflight.has('old') ? 0 : Math.max(0, i - KEEP_AROUND);
        let to = this.#inflight.has('new') ? rows.length : Math.min(rows.length, j + 1 + KEEP_AROUND);
        for (const key of [this.#state.highlight, this.#state.marks.key]) {
            const k = at(key);
            if (k < 0) continue;
            from = Math.min(from, k);
            to = Math.max(to, k + 1);
        }
        if (from === 0 && to === rows.length) return;
        const dropped = [...rows.slice(0, from), ...rows.slice(to)];
        const part: Partial<HistoryState> = { messages: rows.slice(from, to) };
        if (from > 0) part.olderExhausted = false;
        if (to < rows.length) part.atTail = false;
        this.#patch(part, true);
        this.#hooks.onDropped?.(dropped);
    }

    /** Whether a direction has a request out (for tests and the pill). */
    inflight(dir: HistoryDir): boolean {
        return this.#inflight.has(dir);
    }

    // -- requests --------------------------------------------------------

    #tag(dir: HistoryDir): string {
        return `${this.#state.chat}/${dir}`;
    }

    async #issue(dir: Exclude<HistoryDir, 'goto'>): Promise<void> {
        const { acc, chat, messages } = this.#state;
        if (!acc || !chat || this.#inflight.has(dir)) return;
        this.#clearFailure(dir);
        // Named whenever threads are drawn apart from the timeline, so a page
        // is one or the other (THREADS.md §3); left out, every row.
        const opts: { limit: number; tag: string; thread?: string; general?: boolean; before?: number; after?: number } = {
            limit: PAGE,
            tag: this.#tag(dir),
            ...this.#scope(),
        };
        if (dir === 'old') opts.before = messages[0]?.timestamp ?? 0;
        if (dir === 'new') opts.after = messages[messages.length - 1]?.timestamp ?? 0;
        if (dir === 'catchup') opts.after = this.#synced;
        if (dir === 'gap') {
            if (!this.#gap) return;
            opts.before = this.#gap.hiTs;
        }
        const gen = this.#start(dir);
        let page: Message[];
        try {
            page = await this.#api.messageHistory(acc, chat, opts);
        } catch (err) {
            if (this.#inflight.get(dir) !== gen) return;
            // A room that refuses a guest its archive (MUX, mux-0 guests:
            // `auth` <forbidden/>) has no history for it, and asking again
            // changes nothing: the window opens empty, at the tail, and its
            // live rows come as ever (anotherim-js#202). libtacky answers so
            // only when the store has no row for the page either. A member
            // refused is told so, as ever.
            if (this.#state.groupchat && (dir === 'init' || dir === 'old') && isGuestAccount(this.#state.acc) && archiveRefused(err)) {
                this.#finish(dir);
                this.#landed(dir, []);
                this.#patch({ olderExhausted: true });
                return;
            }
            this.#fail(dir, err);
            return;
        }
        if (this.#inflight.get(dir) !== gen) return; // cancelled, or another chat
        const rows = Array.isArray(page) ? page : [];
        const readTs = this.#readAsk?.ts ?? 0;
        const short = dir === 'init' && readTs > 0 && rows.length > 0 && rows.length < opts.limit && rows.every((m) => !m?.timestamp || m.timestamp > readTs);
        const below = short ? await this.#belowFirstPage(readTs) : undefined;
        if (this.#inflight.get(dir) !== gen) return;
        this.#finish(dir);
        this.#landed(dir, rows);
        if (below) this.#underWindow(below);
    }

    /**
     * A first page shorter than asked whose oldest row is newer than the
     * read point (asked ahead of it, so in by then): libtacky's store ended
     * it at a hole (`get latest`), and the rows the reader had read lie
     * below it. The store's own around the read point, read before the page
     * is drawn, one local round trip, so the chat is never drawn as its new
     * rows alone over "Loading". A read point not in yet is the view's to
     * use (`reachBack`).
     */
    async #belowFirstPage(readTs: number): Promise<GotoResult | undefined> {
        const { acc, chat } = this.#state;
        try {
            return await this.#api.messageGoto(acc, chat, readTs, { limit: PAGE, tag: this.#tag('init'), source: 'local', ...this.#scope() });
        } catch {
            return undefined;
        }
    }

    /** `flash` false lands without the tint: the reader put back where they were (state/chat-viewport.ts), not a jump. */
    #goto(ask: (tag: string) => Promise<GotoResult>, flash = true): void {
        const { acc, chat } = this.#state;
        if (!acc || !chat) return;
        if (flash) for (const fn of [...this.#jumping]) fn();
        // A jump made straight after a switch races that chat's opening page;
        // the jump is the newer instruction, so every other direction yields.
        this.#cancelAll();
        const gen = this.#start('goto');
        ask(this.#tag('goto')).then(
            (res) => {
                if (this.#inflight.get('goto') !== gen) return;
                this.#finish('goto');
                // The anchor is a stamp (a moment, `goto -date` too): the
                // row the slice holds at it is the one landed on.
                const anchor = Number(res?.anchor) || 0;
                const slice = Array.isArray(res?.messages) ? res.messages : [];
                notePhase(`history goto ${slice.length}`);
                const at = anchor ? keyOf(slice.find((m) => m && m.timestamp === anchor) ?? { timestamp: anchor }) : '';
                if (at && !this.#state.messages.some((m) => keyOf(m) === at)) {
                    // A goto slice may not reach the tail, so it is not
                    // claimed -- unless it holds the newest row <Tail> named:
                    // the reader's place put back after a quote's jump is
                    // mostly at the bottom, and a window there that does
                    // not claim the tail drops every live row.
                    this.#synced = 0;
                    this.#patch({ messages: [], atTail: false, olderExhausted: false }, true);
                    this.#apply(slice);
                    if (this.#reachesTail()) this.#patch({ atTail: true });
                }
                this.#announce(at, flash);
            },
            (err: unknown) => {
                if (this.#inflight.get('goto') !== gen) return;
                this.#finish('goto');
                console.warn('anotherim: jump failed:', err instanceof Error ? err.message : String(err));
                if (notSaved(err)) this.#hooks.onNotSaved?.(reason(err));
                // Landed nowhere, as a jump with no target: a view waiting on
                // it (the reader's place put back after the lock) lets go and
                // keeps the window as it is, at its newest rows.
                this.#announce('', false);
            },
        );
    }

    #landed(dir: HistoryDir, page: Message[]): void {
        notePhase(`history ${dir} ${page.length}`);
        const before = this.#state.messages.length;
        if (dir === 'catchup') {
            // A reconcile page that stops short of the tail has a hole after
            // it; appending it would walk the reader into old history without
            // going live. The window is at the tail and may hold rows that
            // landed live above that hole, so it reads the newest page again.
            const newest = page.reduce((n, m) => Math.max(n, m.timestamp), 0);
            if (page.length && newest !== this.#tailTs) {
                this.#refresh();
                return;
            }
        }
        if (dir === 'fresh') {
            this.#swapIn(page);
            return;
        }
        if (dir === 'gap') {
            this.#gapLanded(page);
            return;
        }
        this.#apply(page, true);
        // The app itself, read after its updates: their lines are rows only now, among those held, and no event says so.
        if (dir === 'old' && page.some((m) => messageAttachments(m).some((a) => isWebxdc(m, a)))) this.#appsLater();
        const added = this.#state.messages.length - before;
        if (dir === 'init') this.#patch({ atTail: true, olderExhausted: false });
        if (dir === 'old' && added === 0) this.#patch({ olderExhausted: true });
        // Paged down to the newest row <Tail> named, or to nothing newer at
        // all: the window is at the tail. An empty page is the end whether a
        // <Tail> was heard or not (none comes for a chat nobody wrote in since
        // it opened, or for a timeline whose newest row is in a thread), and
        // libtacky answers it before any row stored later is told as <New>.
        if (dir === 'new' && !this.#state.atTail && (this.#reachesTail() || (page.length === 0 && this.#state.messages.length > 0))) {
            this.#patch({ atTail: true });
        }
    }

    /** The window holds the newest row the last <Tail> named. */
    #reachesTail(): boolean {
        return this.#tailTs > 0 && this.#newest() >= this.#tailTs;
    }

    #announce(anchor: MsgKey, flash = true): void {
        if (anchor && flash) {
            clearTimeout(this.#fade);
            this.#patch({ highlight: anchor });
            this.#fade = setTimeout(() => this.#patch({ highlight: '' }), HIGHLIGHT_MS);
        }
        for (const fn of [...this.#anchored]) fn(anchor);
    }

    #start(dir: HistoryDir): number {
        const gen = ++this.#gen;
        this.#inflight.set(dir, gen);
        this.#syncLoading();
        return gen;
    }

    #finish(dir: HistoryDir): void {
        this.#inflight.delete(dir);
        this.#clearFailure(dir);
        if (!this.#rereading()) this.#afterCatchup = false;
        this.#syncLoading();
    }

    /**
     * An errored page is as gone as a lost one. The direction is marked
     * failed -- not "loaded nothing", which would tell the view the archive
     * ran dry -- and only the backward ones say why on the pill.
     */
    #fail(dir: HistoryDir, err: unknown): void {
        this.#inflight.delete(dir);
        this.#failed.add(dir);
        const why = archiveWhy(err);
        console.warn(`anotherim: chat history (${dir}) failed:`, why);
        // A failed `fresh` leaves the window as it was, rows and all; the
        // next connect asks again (`retry`).
        if (dir === 'init' || dir === 'old') {
            // Offline, a page the store could not fill waits for the
            // network rather than failing (libtacky answers at once with
            // the network down, or after its wait for a session).
            if (!this.#state.online) this.#patch({ offlineWait: true });
            else this.#patch({ loadError: why || t('Could not load') });
        }
        if (!this.#rereading()) this.#afterCatchup = false;
        this.#syncLoading();
    }

    #clearFailure(dir: HistoryDir): void {
        if (this.#failed.delete(dir) && this.#failed.size === 0 && (this.#state.loadError || this.#state.offlineWait)) {
            this.#patch({ loadError: '', offlineWait: false });
        }
    }

    /** Only a request the backend actually has is worth a `cancel`. */
    #cancel(dir: HistoryDir): void {
        const { acc } = this.#state;
        if (acc && this.#inflight.has(dir)) this.#api.messageCancel(acc, this.#tag(dir));
        this.#inflight.delete(dir);
        this.#clearFailure(dir);
    }

    #cancelAll(): void {
        for (const dir of DIRS) this.#cancel(dir);
        this.#gap = null;
        this.#syncLoading();
    }

    #syncLoading(): void {
        const loadingOlder = this.#inflight.has('init') || this.#inflight.has('old');
        if (loadingOlder !== this.#state.loadingOlder) this.#patch({ loadingOlder });
        const settling = this.#afterCatchup && this.#rereading();
        if (settling !== this.#state.settling) this.#patch({ settling });
    }

    /** A read of the window again after a catch-up (`#reconcile`) is out. */
    #rereading(): boolean {
        return this.#inflight.has('fresh') || this.#inflight.has('catchup') || this.#inflight.has('init') || this.#inflight.has('fill');
    }

    // -- events ----------------------------------------------------------

    #onConn(name: string, args: Record<string, JsonValue>): void {
        // A session gone takes its brackets with it; the next one opens its own.
        const down = name === 'State' ? wireStr(args.state) !== 'connected' : name === 'Disconnected' || name === 'ConnError' || name === 'AuthError';
        if (down) for (const k of [...this.#brackets]) if (k.startsWith(`${wireStr(args.acc)}\n`)) this.#brackets.delete(k);
        if (wireStr(args.acc) !== this.#state.acc || !this.#state.acc) return;
        // Nor does a bracket the drop left open hold this chat's reading
        // back: libtacky settles it only on the next stream, and the reader
        // reads on meanwhile, offline (review FR-JS L1).
        if (down) {
            this.#afterCatchup = false;
            this.#chatDone = false;
            // Drawn now: kept till the next one's end, they would go over newer ticks.
            this.#releaseTicks();
            if (this.#state.catchupBusy || this.#state.settling) this.#patch({ catchupBusy: false, settling: false });
        }
        if (name === 'State') {
            const up = wireStr(args.state) === 'connected';
            if (up !== this.#state.online) this.#patch({ online: up });
            if (up) this.retry();
        } else if (name === 'Disconnected' || name === 'ConnError' || name === 'AuthError') {
            if (this.#state.online) this.#patch({ online: false });
        }
    }

    /**
     * `polls <Updated>`: the whole poll as it now stands (a vote, a close, the
     * creator's answer), redrawn in place on its row, found by its stamp.
     * libtacky sends the row's `message <Edited>` too, which redraws it
     * whole; this one comes first, so a vote's bars move without waiting.
     */
    #onPoll(args: Record<string, JsonValue>): void {
        const { acc, chat } = this.#state;
        if (!acc || wireStr(args.acc) !== acc || wireStr(args.jid) !== chat) return;
        const ts = num(args.timestamp);
        const poll = args.poll as unknown as Poll | undefined;
        if (!ts || !poll || typeof poll !== 'object') return;
        const at = this.#state.messages.findIndex((m) => m.timestamp === ts && m.content?.type === 'poll');
        if (at < 0) return;
        const row = this.#state.messages[at]!;
        const messages = this.#state.messages.slice();
        messages[at] = { ...row, content: { ...row.content!, poll } };
        this.#patch({ messages }, true);
    }

    #onMessage(name: string, args: Record<string, JsonValue>): void {
        if (name === 'CatchupStarted') this.#brackets.add(`${wireStr(args.acc)}\n${wireStr(args.jid)}`);
        else if (name === 'CatchupDone') this.#brackets.delete(`${wireStr(args.acc)}\n${wireStr(args.jid)}`);
        const { acc, chat } = this.#state;
        if (!acc || wireStr(args.acc) !== acc) return;
        const jid = wireStr(args.jid);

        // The brackets have their own jid rule, so they come before the
        // own-chat filter that would drop the account-wide (empty) one.
        if (name === 'CatchupStarted') {
            if (!this.#mine(jid)) return;
            this.#chatDone = false;
            this.#patch({ catchupBusy: true });
            return;
        }
        if (name === 'CatchupDone') {
            if (!this.#mine(jid)) return;
            this.#releaseTicks();
            if (this.#appsDue) void this.#readApps();
            // The account's walk tells each chat it stored rows for, then
            // closes with the total of them all. Once this chat has been
            // told and reconciled, the close is no news to it: reading the
            // newest page again for the total -- other chats' rows -- cost
            // a second page and a second swap (and a `message cancel` of
            // the first) on libtacky's thread during every catch-up.
            if (jid === '' && this.#chatDone) {
                this.#chatDone = false;
                if (this.#state.catchupBusy) this.#patch({ catchupBusy: false });
                return;
            }
            if (jid !== '') this.#chatDone = true;
            // The close's count is every chat's. libtacky tells each chat
            // it stored rows for before it (message.tcl SettleCatchup, the
            // peek's and a short run's alike), so one never told stored
            // none here: taking the total for this chat's would read the
            // newest page again for other chats' rows, and swap a window
            // paged back for hundreds of rows down to that page.
            this.#reconcile(jid === '' ? 0 : num(args.count));
            // Read again (or not) and the bracket closed, in one redraw:
            // the view reads the chat only once the page asked here is in.
            this.#afterCatchup = this.#rereading();
            const settling = this.#afterCatchup;
            if (this.#state.catchupBusy || settling !== this.#state.settling) this.#patch({ catchupBusy: false, settling });
            return;
        }

        if (jid !== chat) return;
        const ts = num(args.timestamp);
        const key = this.#rowKey(args);
        switch (name) {
            case 'New': {
                // A message OMEMO could not open arrives here too: tacky writes
                // the row itself with omemo <DecryptFailed>'s `text` as its
                // body (the event's `reason` is a code word, not for the
                // reader), so the placeholder is an ordinary row to this window.
                const m = args.message as unknown as Message | undefined;
                // A row of another scope is not this window's (the threads
                // controller hears it for the count it moves).
                if (m && !this.#inScope(m)) return;
                // Off the tail it would advance the "new" cursor past an
                // unfetched run; dropped, it is durable in the store and
                // paged in. An open catch-up bracket is no reason to drop:
                // the row is shown at once -- our own send most of all --
                // and
                // `#reconcile` fills in beneath it, since a row that lands
                // during a bracket does not move `#synced`.
                if (!this.#state.atTail) return;
                if (m && !this.#runFits(m)) return;
                // An app's line comes with its update's stamp, an archive's too: one from before
                // this window is its page's to bring, or what lies between would never be asked for.
                if (m?.content?.type === 'webxdc_info' && !this.#state.olderExhausted && m.timestamp < (this.#state.messages[0]?.timestamp ?? 0)) return;
                if (m?.unreadable && this.#inflight.has('fresh')) this.#liveUnreadable.add(keyOf(m));
                if (m) this.#apply([m], !this.#state.catchupBusy);
                return;
            }
            case 'Edited': {
                // An edit re-sends the whole row; the upsert redraws it.
                const m = args.message as unknown as Message | undefined;
                if (m && !this.#inScope(m)) {
                    // A row this window drew that the edit takes into another
                    // scope -- a reply OMEMO opened only now, its thread sealed
                    // with the words (sealedOpened) -- goes from here, as a
                    // page read again would leave it out; the threads
                    // controller counts it under its root (issue #171).
                    const gone = keyOf(m);
                    const messages = this.#state.messages.filter((x) => x.timestamp !== m.timestamp && keyOf(x) !== gone);
                    if (messages.length !== this.#state.messages.length) this.#patch({ messages }, true);
                    return;
                }
                if (m && !this.#runFits(m)) return;
                if (m) this.#apply([m], !this.#state.catchupBusy);
                return;
            }
            case 'Removed': {
                // A day's unreadable run moved to a newer stamp (its <New>,
                // under the same id, comes next), or a placeholder folded
                // into that run: the row goes, with no tombstone.
                const messages = this.#state.messages.filter((m) => keyOf(m) !== key);
                if (messages.length !== this.#state.messages.length) this.#patch({ messages }, true);
                return;
            }
            case 'Deleted': {
                // Rows deleted from this device (`message delete`): the ids
                // named and the captions folded into them go at once, the
                // rows around them staying where they are on screen.
                const ids = new Set(Array.isArray(args.ids) ? args.ids.map((v) => wireStr(v)) : []);
                const messages = this.#state.messages.filter((m) => !(m.id && ids.has(m.id)));
                if (messages.length !== this.#state.messages.length) this.#patch({ messages }, true);
                return;
            }
            case 'Cleared': {
                // The chat's history cleared on this device (`message
                // clear_history`, a secret chat's own): every row leaves it.
                if (this.#state.messages.length) this.#patch({ messages: [] }, true);
                return;
            }
            case 'Expired': {
                // A disappearing message's time is up (XEP-0466): the row is
                // gone from the store, on every device, so here too, as for
                // <Removed>: by the row's key (`message_id`, else its stamp),
                // or by its stanza id (`id`: `server_id`, else `own_id`).
                const gone = this.#rowKey(args, 'message_id');
                const id = wireStr(args.id);
                const messages = this.#state.messages.filter(
                    (m) => !((gone && keyOf(m) === gone) || (id && (m.server_id === id || m.own_id === id || m.origin_id === id))),
                );
                if (messages.length !== this.#state.messages.length) this.#patch({ messages }, true);
                return;
            }
            case 'Status': {
                // Every key the event carries wins, **including an empty one**:
                // `server_status: ""` is the server confirming it has the
                // message, and `fail_reason: ""` a failure taken back.
                const { acc: _a, jid: _j, timestamp: _t, id: _i, ...fields } = args;
                const patch = fields as Partial<Message>;
                const keys = Object.keys(patch);
                if (this.#state.catchupBusy && keys.length === 1 && keys[0] === 'remote_status') {
                    this.#heldTicks.set(key, wireStr(patch.remote_status));
                    return;
                }
                // A room send that failed closed: the row says who it could
                // not be encrypted to, which the event before it named.
                const who = this.#unreachable;
                if (patch.server_status === 'failed' && patch.fail_reason === 'encrypt' && who) {
                    this.#unreachable = null;
                    if (!patch.error) patch.error = t('Could not encrypt for {members}', { members: who.join(', ') });
                }
                // Over the server's limit: what it takes, for the next long send (state/long-message.ts).
                if (patch.fail_reason === 'too-large') learnLimit(this.#state.acc, patch.error);
                // A row going again (a retry) forgets the words it failed with.
                if (patch.server_status !== undefined && patch.server_status !== 'failed' && !('error' in patch)) {
                    this.#patchRow(key, (m) => {
                        const { error: _e, ...rest } = m;
                        return { ...rest, ...patch };
                    });
                    return;
                }
                // The device it came from is on the sender's list again, or no longer (`untrusted_reason`).
                const was = 'untrusted_sender' in patch ? this.#state.messages.find((m) => keyOf(m) === key) : undefined;
                this.#patchRow(key, (m) => (was ? withSenderFlag({ ...m, ...patch }, patch) : { ...m, ...patch }));
                const row = was && this.#state.messages.find((m) => keyOf(m) === key);
                if (row && confirmedNow(was, row)) this.#hooks.onInserted?.([row]);
                return;
            }
            case 'Reactions':
                this.#patchRow(key, (m) => ({ ...m, reactions: args.reactions as unknown as Message['reactions'] }));
                return;
            case 'Confirmed':
                this.#confirmed(key, num(args.newtimestamp), wireStr(args.server_status), wireStr(args.server_id));
                return;
            case 'Retracted':
                // A tombstone: kept for paging and anchoring, its payload gone
                // -- to its history while tacky keeps one (`preserve_history`,
                // on by default), which the event does not say.
                // A room moderator's (XEP-0425) says who and why: kept on
                // the row, as libtacky stores them.
                this.#patchRow(key, (m) => ({
                    ...m,
                    retracted: true,
                    content: undefined,
                    ...((this.#hooks.preserving?.() ?? true) ? { has_history: true } : {}),
                    ...(wireStr(args.moderated_by) ? { moderated_by: wireStr(args.moderated_by) } : {}),
                    ...(wireStr(args.reason) ? { retract_reason: wireStr(args.reason) } : {}),
                }));
                return;
            case 'Tail':
                // The event names the scope of the chat's newest message: a
                // tail in another scope leaves this window's own newest where
                // it was, so the last in-scope tail stands. An older backend
                // sends no scope, and every tail counts, as before.
                if (args.thread !== undefined && this.#state.thread !== null && wireStr(args.thread) !== this.#wireThread()) return;
                this.#tailTs = ts;
                if (!this.#state.atTail && this.#state.messages.length && this.#newest() === ts) {
                    this.#patch({ atTail: true });
                }
                return;
            default:
                return;
        }
    }

    /**
     * The key of the row an event names: its id; an event with none names
     * it by stamp, and the row held at that stamp is the one meant.
     */
    #rowKey(args: Record<string, JsonValue>, name: 'id' | 'message_id' = 'id'): MsgKey {
        const k = eventKey(args, name);
        const ts = keyStamp(k);
        if (!ts) return k;
        const row = this.#state.messages.find((m) => m.timestamp === ts);
        return row ? keyOf(row) : k;
    }

    /**
     * A day's run of unreadable messages comes as `<New>`/`<Edited>` whenever
     * a catch-up or a page back counts more into it, wherever it sits. Only
     * one inside the window -- between its oldest and newest rows, or newer
     * than all of them while the window holds the tail -- is drawn: one above
     * the oldest row would become the cursor of the next older page and skip
     * every row between. One already shown is always updated. Every other
     * row passes.
     */
    #runFits(m: Message): boolean {
        if (m.unreadable !== 'run' && m.content?.type !== 'unreadable') return true;
        const rows = this.#state.messages;
        if (rows.some((x) => keyOf(x) === keyOf(m))) return true;
        if (!rows.length) return this.#state.atTail;
        if (m.timestamp < rows[0]!.timestamp) return false;
        return m.timestamp <= this.#newest() || this.#state.atTail;
    }

    /**
     * A row belongs in this window when its thread is the window's; absent
     * reads as the timeline. A row in a thread with no root here (no
     * `thread_root_ts`) is the timeline's as well, as tacky pages it: there
     * is no row on the timeline to open its thread from, and Cheogram's
     * replies in a room, each in a thread of a new id, were shown in the
     * chat list and nowhere in the chat.
     */
    #inScope(m: Message): boolean {
        if (this.#state.thread === null) return true;
        const thread = m.thread ?? '';
        if (this.#state.thread === GENERAL_SCOPE) return !thread;
        if (thread === this.#state.thread) return true;
        return this.#state.thread === '' && !threadRootKey(m);
    }

    /** The `thread` argument a request of this window carries: none for every row. */
    #scope(): { thread?: string; general?: boolean } {
        if (this.#state.thread === GENERAL_SCOPE) return { general: true };
        return this.#state.thread === null ? {} : { thread: this.#state.thread };
    }

    /** The thread a `<Tail>` names for this window's scope: General's newest is in no thread. */
    #wireThread(): string | null {
        return this.#state.thread === GENERAL_SCOPE ? '' : this.#state.thread;
    }

    /** `omemo <MembersUnreachable>` for this room: the members none of whose devices a send that failed could reach. */
    #onUnreachable(args: Record<string, JsonValue>): void {
        const { acc, chat, groupchat } = this.#state;
        if (!acc || !groupchat || wireStr(args.acc) !== acc || wireStr(args.jid) !== chat) return;
        // A send that went to the others (`sent`) fails no
        // row: its row names whom it left out (Message.omemo_left_out).
        if (args.sent === true) return;
        const members = Array.isArray(args.members) ? args.members : [];
        const jids = members
            .map((m) => (m && typeof m === 'object' && !Array.isArray(m) ? wireStr(m.jid) : ''))
            .filter((j) => j !== '');
        this.#unreachable = jids.length ? jids : null;
    }

    /**
     * A trust decision moves `untrusted_sender`, which libtacky reads when
     * it serves a row (`omemo <TrustList>` and `<TrustChanged>` for this
     * chat -- a room's list holds its members' devices and comes again on
     * any member's change -- or for our own account, whose other devices
     * write rows here too; `<BlindTrust>`, account-wide, decides for the
     * undecided). The rows on screen are read again rather than worked out
     * here: which device a send would reach is libtacky's rule (blind
     * trust, a verified device ending it for that JID, a room's rows
     * naming an occupant), and a copy of it would drift. One decision
     * brings a <TrustChanged> and one or more <TrustList>s, so they are
     * gathered into one read.
     */
    #onTrust(args: Record<string, JsonValue>, named: boolean): void {
        const { acc, chat } = this.#state;
        if (!acc || wireStr(args.acc) !== acc) return;
        if (named && wireStr(args.jid) !== chat && wireStr(args.jid) !== acc) return;
        if (this.#trustSoon !== undefined) return;
        this.#trustSoon = setTimeout(() => {
            this.#trustSoon = undefined;
            void this.#rereadTrust();
        }, 0);
    }

    /**
     * An app's update (`webxdc <Update>`): what it says (`webxdc_info`) is a
     * row, told as `<New>` where it came live and not where an archive
     * brought it, which nothing says of it. So the window looks for such
     * rows once the catch-up is done, else soon.
     */
    #onApp(args: Record<string, JsonValue>): void {
        const { acc, chat } = this.#state;
        if (!acc || !chat || wireStr(args.acc) !== acc || roomOf(wireStr(args.jid)) !== roomOf(chat)) return;
        if (this.#state.catchupBusy) this.#appsDue = true;
        else this.#appsLater();
    }

    /** Look for the apps' lines soon, once for a burst; `false`: not any more. */
    #appsLater(look = true): void {
        if (look && this.#appsSoon !== undefined) return;
        clearTimeout(this.#appsSoon);
        this.#appsSoon = undefined;
        this.#appsDue = false;
        if (look)
            this.#appsSoon = setTimeout(() => {
                this.#appsSoon = undefined;
                void this.#readApps();
            }, APPS_MS);
    }

    /**
     * The store's rows from the oldest one held, for the apps' lines
     * (`webxdc_info`) among them the window lacks: those alone are put in,
     * nothing else moves. A failed read leaves the window as it is.
     */
    async #readApps(): Promise<void> {
        this.#appsDue = false;
        const { acc, chat, messages, thread } = this.#state;
        // An app's lines are in no thread.
        if (!acc || !chat || !messages.length || (thread && thread !== GENERAL_SCOPE)) return;
        this.#cancel('apps');
        const gen = this.#start('apps');
        const limit = messages.length + APPS_MORE;
        let page: Message[];
        try {
            page = await this.#api.messageHistory(acc, chat, { after: messages[0]!.timestamp - 1, limit, tag: this.#tag('apps'), ...this.#scope() });
        } catch {
            if (this.#inflight.get('apps') === gen) this.#inflight.delete('apps');
            return;
        }
        if (this.#inflight.get('apps') !== gen) return;
        this.#inflight.delete('apps');
        const held = this.#state.messages;
        if (!held.length || !Array.isArray(page)) return;
        const lo = held[0]!.timestamp;
        const hi = this.#state.atTail ? Infinity : this.#newest();
        const have = new Set(held.map((m) => keyOf(m)));
        let rows = held;
        for (const m of page) {
            if (m?.content?.type !== 'webxdc_info' || have.has(keyOf(m)) || m.timestamp < lo || m.timestamp > hi) continue;
            rows = insert(rows, m);
        }
        if (rows !== held) this.#patch({ messages: rows }, true);
    }

    /** The flags read again where a Delta Chat row here has one: an account's other chats, and one with nothing marked, ask nothing. */
    #onMailKnown(args: Record<string, JsonValue>): void {
        if (this.#state.messages.some((m) => m.encryption === 'openpgp' && !!m.sender_fp && m.untrusted_sender === true)) this.#onTrust(args, false);
    }

    /**
     * Read the window again from its oldest OMEMO or OpenPGP row that names a sending
     * key, and take each row's `untrusted_sender` and its reason as they now are --
     * those alone: the rest of a row has its own events. Nothing is asked for a
     * window with no such row; a read still out is cancelled for the newer
     * one, and a failed one leaves the marks as they were.
     */
    async #rereadTrust(): Promise<void> {
        const { acc, chat, messages } = this.#state;
        const first = messages.findIndex((m) => (m.encryption === 'omemo' || m.encryption === 'openpgp') && !!m.sender_fp);
        if (!acc || !chat || first < 0) return;
        this.#cancel('trust');
        const gen = this.#start('trust');
        let page: Message[];
        try {
            page = await this.#api.messageHistory(acc, chat, {
                after: messages[first]!.timestamp - 1,
                limit: messages.length - first,
                tag: this.#tag('trust'),
                ...this.#scope(),
            });
        } catch {
            if (this.#inflight.get('trust') === gen) this.#inflight.delete('trust');
            return;
        }
        if (this.#inflight.get('trust') !== gen) return;
        this.#inflight.delete('trust');
        const now = new Map((Array.isArray(page) ? page : []).map((m) => [keyOf(m), m]));
        const cleared: Message[] = [];
        let changed = false;
        const rows = this.#state.messages.map((m) => {
            const served = now.get(keyOf(m));
            const row = served ? withSenderFlag(m, served) : m;
            if (row === m) return m;
            changed = true;
            if (confirmedNow(m, row)) cleared.push(row);
            return row;
        });
        if (changed) this.#patch({ messages: rows }, true);
        if (cleared.length) this.#hooks.onInserted?.(cleared);
    }

    /** Ours when it names this chat, or it is the account-wide one and this is a 1:1. */
    #mine(jid: string): boolean {
        return jid === this.#state.chat || (jid === '' && !this.#state.groupchat);
    }

    /**
     * Catch-up stores without `<New>`, so a window at the tail checks itself
     * against the pushed tail from the newest row the store vouched for
     * (`#synced`): a row that landed live mid-sync sits above whatever the
     * sync brought in, and is not where the gap ends. A window off the tail
     * pages forward into the freshly synced store; only the rows it holds
     * that this device could not read are read again (`#rereadSpan`).
     */
    #reconcile(stored = 0): void {
        if (!this.#state.atTail) {
            if (stored > 0) void this.#rereadSpan(stored);
            return;
        }
        // What the sync stored carries the archive's stamps, which may be
        // older than a row already on screen -- our own send while the link
        // was silently dead, stamped by this device's clock, above the
        // replies the server held meanwhile. A read after `#synced` would
        // never reach them, so a sync that stored
        // anything reads the newest page again -- with the rows left on
        // screen until it lands.
        if (stored > 0 && this.#state.messages.length) {
            this.#refresh(stored);
            return;
        }
        if (this.#inflight.has('new') || this.#inflight.has('catchup') || this.#inflight.has('fresh')) return;
        if (!this.#state.messages.length || !this.#synced) {
            void this.#issue('init'); // upserts over rows that landed live
            return;
        }
        if (this.#tailTs && this.#synced === this.#tailTs) return;
        void this.#issue('catchup');
    }

    /**
     * A window off the tail that holds rows this device could not read,
     * after a catch-up stored rows in its chat -- our other device's
     * messages in their place (history/0): its own span is read again, from
     * its oldest row, and takes the window's place there. A placeholder
     * gives way to a row under a new id and stamp, a run is counted down or
     * gone, and no row event says so; forward paging starts past the
     * window and would never reach them.
     */
    async #rereadSpan(stored: number): Promise<void> {
        const { acc, chat, messages } = this.#state;
        if (!acc || !chat || !messages.length || !messages.some((m) => m.unreadable && m.unreadable !== 'matrix_key')) return;
        const lo = messages[0]!.timestamp;
        const hi = this.#newest();
        const limit = messages.length + stored;
        this.#cancel('fill');
        const gen = this.#start('fill');
        let page: Message[];
        try {
            page = await this.#api.messageHistory(acc, chat, { after: lo - 1, limit, tag: this.#tag('fill'), ...this.#scope() });
        } catch {
            if (this.#inflight.get('fill') !== gen) return;
            this.#inflight.delete('fill');
            this.#syncLoading();
            return;
        }
        if (this.#inflight.get('fill') !== gen) return;
        this.#finish('fill');
        const rows = (Array.isArray(page) ? page : []).filter((m) => m && m.timestamp).sort((a, b) => a.timestamp - b.timestamp);
        if (!rows.length) return;
        // A full page may stop short of the window's newest row: what lies past it stays.
        const end = rows.length >= limit ? Math.min(hi, rows[rows.length - 1]!.timestamp) : hi;
        const was = this.#state.messages;
        const shown = new Map(was.map((m) => [keyOf(m), m]));
        const fresh: Message[] = [];
        const again: Message[] = [];
        const span = rows
            .filter((m) => m.timestamp <= end)
            .map((m) => {
                const old = shown.get(keyOf(m));
                if (!old) {
                    fresh.push(m);
                    return m;
                }
                if (confirmedNow(old, m)) again.push(m);
                return decryptedInPlace(withSenderFlag(merged(old, m), m), m);
            });
        const next = [...was.filter((m) => m.timestamp < lo), ...span, ...was.filter((m) => m.timestamp > end)];
        // An oldest row that gave way may have its message just below the
        // window, under the holder's stamp: an older page asks again.
        this.#patch({ messages: next, ...(was[0]?.unreadable ? { olderExhausted: false } : {}) }, true);
        if (fresh.length || again.length) this.#hooks.onInserted?.([...fresh, ...again]);
    }

    /**
     * The server acknowledged a pending send. It keeps its key (its id);
     * when the server stored it under a new stamp the row takes that stamp,
     * for its clock and its place in the order, and moves there. A room's
     * copy brings the row's stanza-id (`server_id`, libtacky 1.3.0-rc7, told
     * again when the ack confirmed the row first): what a reply and a thread
     * name the row by, so a thread opened under our own room message finds
     * its root here (`threads.ts` summaryFor, issue #171) without the chat
     * being read again.
     */
    #confirmed(key: MsgKey, moved: number, serverStatus: string, serverId: string): void {
        const row = this.#state.messages.find((m) => keyOf(m) === key);
        if (!row) return;
        const sid = serverId ? { server_id: serverId } : {};
        if (!moved || moved === row.timestamp) {
            this.#patchRow(key, (m) => ({ ...m, server_status: serverStatus, ...sid }));
            return;
        }
        const rest = this.#state.messages.filter((m) => m !== row);
        this.#patch({ messages: insert(rest, { ...row, timestamp: moved, server_status: serverStatus, ...sid }) }, true);
    }

    // -- the rows --------------------------------------------------------

    /** Upsert a batch: a row already shown is merged in place, a new one sorted in. */
    /**
     * `vouched`: the rows came from the store (a page), or landed live with
     * no catch-up bracket open, when the store is in step with the archive;
     * either moves `#synced`. A live row during a bracket is neither.
     */
    #apply(batch: Message[], vouched = true): void {
        let messages = this.#state.messages;
        const fresh: Message[] = [];
        for (const m of batch) {
            if (!m || !m.timestamp) continue;
            const at = messages.findIndex((x) => keyOf(x) === keyOf(m));
            if (at >= 0) {
                // A file announced before its source (an
                // attachment with url '') whose source came: fetched under
                // the policy as a new row's is (`onInserted`).
                if (sourceCame(messages[at]!, m) || confirmedNow(messages[at]!, m)) fresh.push(m);
                // A whole row: one served without `untrusted_sender` no longer has it.
                messages = insert(messages, decryptedInPlace(withSenderFlag(merged(messages[at]!, m), m), m));
            } else {
                messages = insert(messages, m);
                fresh.push(m);
                if (vouched) this.#synced = Math.max(this.#synced, m.timestamp);
            }
        }
        if (messages === this.#state.messages) return;
        this.#patch({ messages }, true);
        if (fresh.length) this.#hooks.onInserted?.(fresh);
    }

    /**
     * The newest page read again (`#refresh`) takes the window's place in one
     * redraw. A row newer than the page stays: it landed live while the page
     * was out. The rows older than the page stay when the page starts at a
     * row the window holds and brought every row the catch-up stored for
     * this chat: nothing new can sit among them, so a reader paged back
     * keeps what they read. Otherwise they go, as a
     * row the page no longer reaches may have a gap after it, or a stored
     * row beneath it; paging back brings them again. An empty page (a store
     * with nothing, which a window with rows contradicts) leaves the window
     * alone.
     */
    #swapIn(page: Message[]): void {
        const rows = page.filter((m) => m && m.timestamp).sort((a, b) => a.timestamp - b.timestamp);
        if (!rows.length) return;
        const top = rows[rows.length - 1]!.timestamp;
        const was = this.#state.messages;
        const shown = new Map(was.map((m) => [keyOf(m), m]));
        const inPage = new Set(rows.map((m) => keyOf(m)));
        const fresh: Message[] = [];
        const again: Message[] = [];
        const messages = rows.map((m) => {
            const old = shown.get(keyOf(m));
            if (!old) {
                fresh.push(m);
                return m;
            }
            // As `#apply` merges: a row served without `untrusted_sender` no longer has it.
            if (confirmedNow(old, m)) again.push(m);
            return decryptedInPlace(withSenderFlag(merged(old, m), m), m);
        });
        for (const m of was) if (m.timestamp > top && !inPage.has(keyOf(m)) && (!isDark(m) || this.#liveUnreadable.has(keyOf(m)))) messages.push(m);
        this.#liveUnreadable.clear();
        const joint = was.findIndex((m) => keyOf(m) === keyOf(rows[0]!));
        const keep = joint > 0 && fresh.length >= this.#freshStored;
        this.#freshStored = 0;
        if (keep) messages.unshift(...was.slice(0, joint).filter((m) => !inPage.has(keyOf(m))));
        this.#synced = top;
        const dropped = !keep && was.length > 0 && was[0]!.timestamp < rows[0]!.timestamp;
        this.#patch({ messages, atTail: true, ...(dropped ? { olderExhausted: false } : {}) }, true);
        if (fresh.length || again.length) this.#hooks.onInserted?.([...fresh, ...again]);
    }

    /** The ticks held through a catch-up, in one redraw. */
    #releaseTicks(): void {
        if (!this.#heldTicks.size) return;
        const held = this.#heldTicks;
        this.#heldTicks = new Map();
        let changed = false;
        const messages = this.#state.messages.map((m) => {
            const remote = held.get(keyOf(m));
            if (remote === undefined || m.remote_status === remote) return m;
            changed = true;
            return { ...m, remote_status: remote } as Message;
        });
        if (changed) this.#patch({ messages }, true);
    }

    #patchRow(key: MsgKey, fn: (m: Message) => Message): void {
        if (!key) return;
        const at = this.#state.messages.findIndex((m) => keyOf(m) === key);
        if (at < 0) return;
        this.#patch({ messages: this.#state.messages.with(at, fn(this.#state.messages[at]!)) }, true);
    }

    #newest(): number {
        return this.#state.messages[this.#state.messages.length - 1]?.timestamp ?? 0;
    }

    #patch(part: Partial<HistoryState>, rows = false): void {
        this.#state = { ...this.#state, ...part };
        if (rows && this.#state.chat && this.#hooks.offRecord?.(this.#state.acc, this.#state.chat)) {
            const only = this.#state.messages.filter((m) => m.encryption === 'otr');
            if (only.length !== this.#state.messages.length) this.#state = { ...this.#state, messages: only };
        }
        if (rows) this.#hooks.onMessages?.(this.#state.messages);
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/**
 * Put a message into an ascending list by timestamp, replacing the row of
 * its key already there. The replacement is the point: a `<New>` and a page
 * of history are two reports of the same row, and they race. A row whose
 * stamp moved (a confirmed send of ours) moves to its new place.
 */
export function insert(messages: Message[], m: Message): Message[] {
    const k = keyOf(m);
    const at = messages.findIndex((x) => keyOf(x) === k);
    if (at >= 0) {
        if (messages[at]!.timestamp === m.timestamp) return messages.with(at, m);
        messages = messages.toSpliced(at, 1);
    }
    // Nearly always the newest, so scan from the end.
    let i = messages.length;
    while (i > 0 && (messages[i - 1] as Message).timestamp > m.timestamp) i--;
    return [...messages.slice(0, i), m, ...messages.slice(i)];
}

/** A row with `untrusted_sender` set, or without the key at all, as libtacky serves it. */
/** Whether `next` brings a url to an attachment `was` held without one (its XEP-0447 source arrived). */
export function sourceCame(was: Message, next: Message): boolean {
    const before = was.content?.attachments ?? [];
    const after = next.content?.attachments ?? [];
    return after.some((a, i) => !!a.url && before[i] !== undefined && !before[i]!.url);
}

/** Whether the row's device is named by the sender's list now and was not before: its files are judged as a new row's (`onInserted`). */
function confirmedNow(was: Message, now: Message): boolean {
    return unlistedSender(was) && !unlistedSender(now);
}

/**
 * The keys libtacky derives from a row's words (its body, a file's caption)
 * and leaves out when the words have none: styling, mentions, hidden
 * links and spoilers, link previews, the caption's own row, and whether a
 * reply's words hold no quote for the page to cut (`reply_fallback`, which
 * a correction decides anew).
 */
const WORDS_KEYS = ['styled', 'mentions', 'spans', 'link_metadata', 'caption_ts', 'caption_id', 'reply_fallback'] as const;

/**
 * A row shown merged with a newer report of it. A whole row (one with its
 * `content`) takes the words' keys from the new report alone: a caption
 * folded in or edited, or a text edited, without styling or mentions must
 * not keep the old words' tree, which `#body` draws in place of the text
 * (the old caption under the new picture).
 */
function merged(was: Message, next: Message): Message {
    const m = { ...was, ...next };
    if (!next.content) return m;
    for (const k of WORDS_KEYS) if (!(k in next)) delete m[k];
    // Unread again (libtacky 1.4) is said on the whole row while it holds:
    // the row served without it has been read.
    if (!('unread_again' in next)) delete m.unread_again;
    // XEP-0439 buttons, absent when none: a correction that takes them
    // away (a bot's keyboard gone, a gateway's Retry answered) takes them
    // from the row drawn too.
    if (!('actions' in next)) delete m.actions;
    if (!('responses' in next)) delete m.responses;
    return m;
}

function withSenderFlag(m: Message, served: Pick<Message, 'untrusted_sender' | 'untrusted_reason'>): Message {
    const { untrusted_sender: flag, untrusted_reason: why, ...rest } = m;
    if (served.untrusted_sender !== true) return flag === undefined && why === undefined ? m : rest;
    if (flag === true && (why ?? '') === (served.untrusted_reason ?? '')) return m;
    return { ...rest, untrusted_sender: true, ...(served.untrusted_reason ? { untrusted_reason: served.untrusted_reason } : {}) };
}

/**
 * A Matrix placeholder (`unreadable: matrix_key`) that libtacky decrypted in
 * place once its room key came: the whole row is served again without
 * `unreadable`, so the merged row loses it too and is drawn as the message.
 */
function decryptedInPlace(row: Message, served: Message): Message {
    if (row.unreadable !== 'matrix_key' || 'unreadable' in served) return row;
    const { unreadable: _gone, ...rest } = row;
    return rest;
}

function num(v: JsonValue | undefined): number {
    return typeof v === 'number' ? v : Number(v ?? 0);
}

/** libtacky's words for an archive that refused us (`ArchiveErrorText` of `forbidden`, message.tcl). */
export const ARCHIVE_FORBIDDEN = 'You do not have access to that archive';

/** Whether a page failed because the archive refused us (`forbidden`), not because it could not be read. */
export function archiveRefused(err: unknown): boolean {
    return refusedAs(err, { conditions: ['forbidden'], text: new RegExp(`^\\s*${ARCHIVE_FORBIDDEN}\\s*$`) });
}

/** libtacky's words for the condition an archive refused with (`ArchiveErrorText`), which the pill says in the reader's language. */
const ARCHIVE_SAID: Record<string, string> = {
    'remote-server-timeout': 'The message archive did not respond',
    'service-unavailable': 'This server keeps no message archive',
    'feature-not-implemented': 'This server keeps no message archive',
    forbidden: ARCHIVE_FORBIDDEN,
};

/** Why a page failed, as `loadError` keeps it for `historyErrorText`: by the condition where the error named one (1.5.0), else its text. */
function archiveWhy(err: unknown): string {
    return ARCHIVE_SAID[errorCondition(err)] ?? reason(err);
}

/**
 * The words on the history pill (`loadError`, drawn by chat-view.ts) in
 * the interface's language at the time it is drawn: libtacky answers a failed archive read in English, one
 * of the few texts of its `ArchiveErrorText` (message.tcl), and each is
 * said here through the catalogues. Any other refusal keeps the
 * backend's words (error-words.test.ts); none at all is "Could not load".
 */
export function historyErrorText(why: string): string {
    switch (why.trim()) {
        case 'The message archive did not respond':
            return t('The server did not send the history');
        case 'This server keeps no message archive':
            return t('This server keeps no message history');
        case ARCHIVE_FORBIDDEN:
            return t('You have no access to this history');
        case "Couldn't reach the message archive":
            return t('Could not get the history from the server');
        default:
            // Never the backend's word that its main tier is closed: a
            // page's own, not the person's business,
            // and a request that met it waits for the tier now
            // (Backend.onTierRefused); should one still end so, it is a
            // load that failed.
            return why && !why.includes('the main tier is closed') ? why : t('Could not load');
    }
}
