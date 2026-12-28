import type { Backend } from '../protocol/backend.js';
import { keyOf } from '../protocol/message-key.js';
import { sameJid } from '../protocol/jid.js';
import type { JsonValue } from '../protocol/frames.js';
import { sameChat, type ChatEntry, type Message, type ThreadRow } from '../protocol/model.js';
import type { Mention } from '../protocol/generated/api.js';
import { fitMentions } from './mentions.js';
import { ChatHistory } from './history.js';
import { chatScreen } from './chat-screen.js';
import type { LongWay, QueuedFile, ReplyTarget } from './drafts.js';
import { asPicked, drafts, dropQueued, label, queueFiles, replaceQueued, sendQueued } from './drafts.js';
import { learnedLimit, longThreshold, partLimit, partMentions, splitMessage, textFile, textFileCaption, type Part } from './long-message.js';
import { fileWords } from './file-words.js';
import { heldBack } from './mux-rights.js';
import type { Store } from './store.js';
import { preservesHistory, THREAD_AUTO_OPEN, USE_THREADS } from './preferences.js';
import { Soon, threadList } from './thread-list.js';
import { t } from '../i18n/index.js';
import { errorText, Observable } from './observable.js';

/**
 * XEP-0201 threads (THREADS.md §4): the open chat's list of threads, and the
 * one pane a thread is read and written in -- while "Threads" is on
 * (Preferences, `use_threads`; off by default, and then every message is on
 * the timeline and there is no list, no pane and no footer).
 *
 * The timeline (`store.history`) pages the chat without its threads' rows;
 * this keeps what it needs about them: `message threads`, asked for when a
 * chat opens, again whenever a `<New>` lands in a thread of that chat --
 * a root's count moved -- and when a catch-up stored rows in it (its
 * `<CatchupDone>`, since a catch-up tells no `<New>`), so a root row can
 * draw its footer: "3 replies",
 * who replied, "Last reply 2 hours ago". The count and the last reply's
 * stamp are the list's; who replied it does not say, so for each thread
 * whose root is in the timeline's window one page of the thread's newest
 * rows is read (`REPLIERS_PAGE`), again only when the list says the thread
 * moved, and a live reply puts its author in front at once. The
 * pane is a second `ChatHistory`, scoped on the thread, with a composer state
 * of its own: what is typed into a thread is not the chat's draft, and a
 * reply picked inside it names one of its own rows. Sending puts the words
 * in the thread (with the parent the thread branched from); tacky makes them
 * a reply to the root unless a target was picked (THREADS.md §2).
 */

export interface ThreadPane {
    acc: string;
    jid: string;
    groupchat: boolean;
    thread: string;
    parent: string;
    /** The message the thread was opened from, when stored; null for a rootless thread. */
    root: Message | null;
}

/** What a root row's footer says about the thread opened under it. */
export interface ThreadSummary {
    thread: string;
    count: number;
    /** The newest reply's stamp. */
    lastTs: number;
    /** Who replied, newest first, distinct, at most `REPLIERS_MAX`: a row's `from_jid`, our account for our own. */
    repliers: string[];
}

/** The faces a footer shows. */
export const REPLIERS_MAX = 3;

/** How long "Reply in thread" on a room send of ours waits for the room's stanza-id (its reflection) before it says there is none. */
export const STANZA_WAIT_MS = 15_000;

/** How many of a thread's newest rows are read for who replied. */
export const REPLIERS_PAGE = 20;

/** Which thread. */
type ThreadPlace = Pick<ThreadPane, 'acc' | 'jid' | 'thread'>;

export class Threads extends Observable {
    #store: Store;
    #backend: Backend;
    /** The open chat's threads, newest activity first. */
    #list: ThreadRow[] = [];
    /** The list in is the whole one, with the roots' words (or the whole one could not be read). */
    #whole = false;
    #refreshing = false;
    #again = false;
    #pane: ThreadPane | null = null;
    /** Who replied, by thread, and the thread's `last_ts` when that was read. */
    #repliers = new Map<string, { last: number; jids: string[] }>();
    #asking = new Set<string>();
    /**
     * The words typed into each thread's field, by `acc\njid\nthread`
     * (`#draftKey`): every thread keeps its own until sent, across the pane
     * closing and another thread opening, and none is ever another's or the
     * chat's (the owner, 2026-12-05: the field of a thread just opened held
     * words he had not typed there). The chat's are in state/drafts.ts.
     */
    #texts = new Map<string, string>();
    #reply: ReplyTarget | null = null;
    /** Files picked, pasted or dropped into the pane's composer, going up already (state/staging.ts). */
    #tray: QueuedFile[] = [];
    #seq = 0;
    #target: 'thread' | 'chat' = 'thread';
    /** The target goes to the thread once the chat's field is empty (`chatFieldEmpty`). */
    #later = false;
    #sends = 0;
    readonly history: ChatHistory;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#backend = store.backend;
        // Its rows' pictures load as the timeline's do: our own always, the others' under the policy.
        this.history = new ChatHistory(store.backend, store.api, {
            preserving: () => preservesHistory(store.settings),
            ...store.sideHistoryHooks(() => this.history.state.messages),
        });
        this.history.subscribe(() => this.changed());
        fileWords(store).takeThreads((k) => this.#giveBack({ acc: k.acc, jid: k.jid, thread: k.thread ?? '' }, k.text, k.reply ?? null));
        // A message into a thread of the open chat moves a count on the
        // timeline; the list is asked for again.
        this.#backend.on('message', 'New', (args) => this.#onNew(args));
        // A row OMEMO opened only once its key came (sealedOpened) is told
        // as <Edited>, and its thread with it, sealed with the words: a
        // count moved as for a <New> (issue #171).
        this.#backend.on('message', 'Edited', (args) => this.#onEdited(args));
        // A catch-up stores what it walks without a `<New>` (message.tcl
        // CatchupPage), so a reply it files into a thread moves no count
        // here; its `<CatchupDone>` names each chat it stored rows in, with
        // how many, and the open chat's asks for the list again.
        this.#backend.on('message', 'CatchupDone', (args) => this.#onCatchupDone(args));
        // The list follows the open chat; the pane closes with the chat it
        // was of, since it is a window on that chat.
        // The same room on another account ("Send as") is another chat.
        let lastChat = store.state.openChat;
        let lastAcc = store.state.activeAccount;
        store.subscribe((s) => {
            if (s.openChat === lastChat && s.activeAccount === lastAcc) return;
            lastChat = s.openChat;
            lastAcc = s.activeAccount;
            if (this.#pane && (this.#pane.jid !== s.openChat || this.#pane.acc !== s.activeAccount)) this.close();
            this.#repliers.clear();
            // Not the last chat's while this one's is on its way.
            this.#list = [];
            this.#whole = false;
            void this.refresh();
        });
        // A page of the timeline may bring a root in whose repliers are unread.
        store.history.subscribe(() => this.#askRepliers());
        // "Threads" turned: off, the pane closes and the list goes; on,
        // the list is asked for.
        store.settings.subscribe((key) => {
            if (key !== USE_THREADS) return;
            if (!this.enabled) this.close();
            this.#repliers.clear();
            void this.refresh();
        });
        store.onConnected(() => void this.refresh());
        void this.refresh();
    }

    /** "Threads" is on: threads are drawn apart from the timeline. */
    get enabled(): boolean {
        return this.#store.settings.get(USE_THREADS, '0') === '1';
    }

    /**
     * The open chat is a room read as its threads (state/room-threads.ts):
     * its threads are its list there, so no footer, pane or "Reply in
     * thread" of this older way is offered in it.
     */
    roomView(): boolean {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        return !!this.#store.peekFeature<{ active(acc: string, jid: string): boolean }>('room-threads')?.active(acc, jid);
    }

    /** The open chat's threads, as last listed. */
    get list(): ThreadRow[] {
        return this.#list;
    }

    /** Whether `list` is the whole one a list of the threads draws (`showList`), not the footers' light one. */
    get whole(): boolean {
        return this.#whole;
    }

    get pane(): ThreadPane | null {
        return this.#pane;
    }

    /**
     * Where the words go on a wide window, whose one composer under the chat
     * and the thread serves both (chat-view.ts): the thread while its pane
     * is open, unless the reader switched it back to the chat (the target
     * chip's cross, Escape on an empty field, a reply or an edit begun on
     * the timeline). A click in the pane or a reply picked in it switches
     * it to the thread again.
     */
    get target(): 'thread' | 'chat' {
        return this.#pane ? this.#target : 'chat';
    }

    setTarget(target: 'thread' | 'chat'): void {
        this.#later = false;
        if (target === this.#target) return;
        this.#target = target;
        this.changed();
    }

    /**
     * A pane opened by itself (`#autoOpen`) while the chat's field held
     * words: the target stays the chat's, and goes to the thread once that
     * field is empty (`chatFieldEmpty`), so nothing typed goes elsewhere.
     */
    chatFieldEmpty(): void {
        if (this.#later && this.#pane) this.setTarget('thread');
    }

    /** A pane opened by itself while the chat's field held words: the thread is offered, not yet the target. */
    get offered(): boolean {
        return this.#later && !!this.#pane && this.#target === 'chat';
    }

    /** How many times the pane's words or files were sent from here: its feed goes down to them. */
    get sends(): number {
        return this.#sends;
    }

    /** What the pane's composer holds: the open thread's own words. */
    get text(): string {
        const k = this.#draftKey();
        return (k && this.#texts.get(k)) || '';
    }

    /** The open thread's key among the drafts; '' with no pane. */
    #draftKey(pane: ThreadPlace | null = this.#pane): string {
        return pane ? `${pane.acc}\n${pane.jid}\n${pane.thread}` : '';
    }

    /** The open thread's words gone (sent). */
    #clearText(pane: ThreadPane | null = this.#pane): void {
        const k = this.#draftKey(pane);
        if (k) this.#texts.delete(k);
        if (pane) fileWords(this.#store).threadSays(pane.acc, pane.jid, pane.thread, '');
    }

    get reply(): ReplyTarget | null {
        return this.#reply;
    }

    /** The files over the pane's composer. */
    get tray(): readonly QueuedFile[] {
        return this.#tray;
    }

    /**
     * Files into the pane's tray (its paperclip, a paste, a drop), put up at
     * once as the chat's composer's are (`queueFiles`, `Store.stageFile`):
     * Send sends them into the thread.
     */
    attach(files: Iterable<File>): void {
        const pane = this.#pane;
        if (!pane || heldBack(this.#store, pane.acc, pane.jid, 'attach')) return;
        const add = queueFiles(files, () => `tq-${++this.#seq}`);
        if (!add.length) return;
        this.#tray = [...this.#tray, ...add];
        for (const q of add) this.#store.stageFile(pane.acc, pane.jid, q.id, q.file);
        this.changed();
    }

    /** Another file in a tile's place (the picture edited, state/picture-edit.ts): whether the tray has the tile. */
    replace(id: string, file: File): boolean {
        const pane = this.#pane;
        const tray = pane && replaceQueued(this.#tray, id, file, () => `tq-${++this.#seq}`);
        if (!pane || !tray) return false;
        const was = this.#tray.find((q) => q.id === id)!;
        this.#tray = tray;
        dropQueued(this.#store, was);
        this.#store.stageFile(pane.acc, pane.jid, tray.find((q) => q.file === file)!.id, file);
        this.changed();
        return true;
    }

    /** A tile's cross. */
    unattach(id: string): void {
        const gone = this.#tray.find((q) => q.id === id);
        if (!gone) return;
        dropQueued(this.#store, gone);
        this.#tray = this.#tray.filter((q) => q !== gone);
        this.changed();
    }

    /** A failed tile's retry. */
    restage(id: string): void {
        if (this.#tray.some((q) => q.id === id)) this.#store.restageFile(id);
    }

    /** The tray emptied, its uploads stopped: the pane closed, or opened on another thread. */
    #dropTray(): void {
        for (const q of this.#tray) dropQueued(this.#store, q);
        this.#tray = [];
    }

    /**
     * How many messages the thread opened from `m` holds: the thread whose id
     * is one of the row's own ids (THREADS.md §2), else 0.
     */
    countFor(m: Message): number {
        return this.#rowOf(m)?.count ?? 0;
    }

    /** What the footer under `m` says, or null when it roots no thread (or threads are off). */
    summaryFor(m: Message): ThreadSummary | null {
        const row = this.#rowOf(m);
        if (!row || row.count <= 0) return null;
        return { thread: row.thread, count: row.count, lastTs: row.last_ts, repliers: this.#repliers.get(row.thread)?.jids ?? [] };
    }

    #rowOf(m: Message): ThreadRow | undefined {
        if (!this.#list.length || !this.enabled || this.roomView()) return undefined;
        for (const id of [m.server_id, m.origin_id, m.own_id]) {
            if (!id) continue;
            const t = this.#list.find((x) => x.thread === id);
            if (t) return t;
        }
        return undefined;
    }

    /**
     * Read who replied in each listed thread whose root is in the timeline's
     * window, unless what was read is as new as the list's `last_ts`. One
     * request per thread, one out at a time per thread.
     */
    #askRepliers(): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || !jid || !this.enabled || !this.#list.length) return;
        // By the ids a thread is named by, as `#rowOf`: the light list has no root rows.
        const shown = new Set(this.#store.history.state.messages.flatMap((m) => [m.server_id, m.origin_id, m.own_id]).filter(Boolean));
        for (const row of this.#list) {
            if (!shown.has(row.thread) || this.#asking.has(row.thread)) continue;
            const have = this.#repliers.get(row.thread);
            if (have && have.last >= row.last_ts) continue;
            void this.#readRepliers(acc, jid, row);
        }
    }

    async #readRepliers(acc: string, jid: string, row: ThreadRow): Promise<void> {
        this.#asking.add(row.thread);
        let rows: Message[] = [];
        try {
            const page = await this.#store.api.messageHistory(acc, jid, { thread: row.thread, limit: REPLIERS_PAGE });
            rows = Array.isArray(page) ? page : [];
        } catch (err) {
            // Kept as read, faceless: asked again only when the thread moves.
            console.warn('anotherim: message history (thread repliers) failed:', err instanceof Error ? err.message : String(err));
        } finally {
            this.#asking.delete(row.thread);
        }
        const s = this.#store.state;
        if (s.activeAccount !== acc || s.openChat !== jid) return;
        const jids: string[] = [];
        for (let i = rows.length - 1; i >= 0 && jids.length < REPLIERS_MAX; i--) {
            const who = replier(rows[i]!, acc);
            if (who && !jids.includes(who)) jids.push(who);
        }
        this.#repliers.set(row.thread, { last: row.last_ts, jids });
        this.changed();
    }

    /** How many lists of the threads are on screen: they draw the roots' words (`showList`). */
    #lists = 0;
    #soon = new Soon(() => void this.refresh());

    /** A list of the threads is on screen until the answer is called: the list is asked for whole. */
    showList(): () => void {
        this.#lists++;
        void this.refresh();
        let up = true;
        return () => {
            if (up) this.#lists--;
            up = false;
        };
    }

    /** Asked again after a burst: each message into a thread moves the list. */
    #refreshSoon(): void {
        this.#soon.poke();
    }

    /** Ask `message threads` for the open chat; one request out at a time. */
    async refresh(): Promise<void> {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || !jid || !this.enabled) {
            if (this.#list.length) {
                this.#list = [];
                this.changed();
            }
            return;
        }
        if (this.#refreshing) {
            if (this.#lists || !threadList(this.#store).waiting(acc, jid)) this.#again = true;
            return;
        }
        this.#refreshing = true;
        const whole = this.#lists > 0;
        try {
            const rows = whole ? await this.#store.api.messageThreads(acc, jid) : await threadList(this.#store).ask(acc, jid);
            const s = this.#store.state;
            // Another chat's by now: that one's own request is waiting (`#again`).
            if (rows && s.activeAccount === acc && s.openChat === jid) {
                this.#list = Array.isArray(rows) ? rows : [];
                this.#whole = whole;
            }
        } catch (err) {
            console.warn('anotherim: message threads failed:', err instanceof Error ? err.message : String(err));
            // The light rows are drawn as they are ("Thread <id>") rather than nothing.
            if (whole) this.#whole = true;
        } finally {
            this.#refreshing = false;
        }
        this.changed();
        this.#askRepliers();
        if (this.#again) {
            this.#again = false;
            void this.refresh();
        }
    }

    /**
     * Open the thread the message roots -- asking tacky which that is --
     * with the message as the pane's root. A message with no stanza id yet
     * cannot anchor one, and says so.
     */
    async open(m: Message): Promise<void> {
        const { activeAccount: acc, openChat: jid, chats } = this.#store.state;
        if (!acc || !jid || !keyOf(m)) return;
        // A room names a thread by the room's stanza-id alone. A send of ours
        // may be <Confirmed> first by the stream's ack, with none, and only
        // then by the room's reflection, with it (libtacky TellServerId):
        // asked in between, tacky answers "". Such a row is waited for, its
        // <Confirmed> with the stanza-id listened for from now, so one that
        // lands while the first answer is on its way is not missed.
        const room = chats.find((c) => sameChat(c, acc, jid))?.groupchat ?? false;
        const now = this.#store.history.state.messages.find((x) => keyOf(x) === keyOf(m)) ?? m;
        const stanza = room && now.is_outgoing && !now.server_id && now.server_status !== 'failed' ? this.#stanzaId(acc, jid, now) : null;
        let id: { thread: string; parent: string };
        try {
            id = await this.#store.api.messageThreadId(acc, jid, keyOf(m));
            const at = !id?.thread && stanza ? await stanza.got : 0;
            // Asked again under the row's key now (a row keyed by its stamp follows its move).
            if (at) id = await this.#store.api.messageThreadId(acc, jid, keyOf({ ...now, timestamp: at }));
        } catch (err) {
            this.#store.ui.toast(errorText(err) || t('Could not open the thread'));
            return;
        } finally {
            stanza?.stop();
        }
        // Another chat opened while the id was waited for: this one's thread does not go over it.
        const s = this.#store.state;
        if (s.activeAccount !== acc || s.openChat !== jid) return;
        if (!id?.thread) {
            this.#store.ui.toast(t('Wait until the message is sent, then open a thread.'));
            return;
        }
        this.openPane(id.thread, id.parent ?? '', m);
    }

    /**
     * Whether a room send of ours (`m`, confirmed or not yet) gets its
     * stanza-id: the <Confirmed> that carries one, followed across a first
     * <Confirmed> that moved its stamp. `got` is the row's stamp then, 0 once
     * STANZA_WAIT_MS pass without it.
     */
    #stanzaId(acc: string, jid: string, m: Message): { got: Promise<number>; stop: () => void } {
        let ts = m.timestamp;
        let done: (at: number) => void = () => undefined;
        const got = new Promise<number>((resolve) => (done = resolve));
        const off = this.#store.backend.on('message', 'Confirmed', (a) => {
            if (!sameJid(String(a.acc ?? ''), acc) || !sameJid(String(a.jid ?? ''), jid)) return;
            if (Number(a.timestamp) !== ts && Number(a.newtimestamp) !== ts && !(m.id && a.id === m.id)) return;
            if (Number(a.newtimestamp)) ts = Number(a.newtimestamp);
            if (typeof a.server_id === 'string' && a.server_id) stop(ts);
        });
        const timer = setTimeout(() => stop(0), STANZA_WAIT_MS);
        const stop = (at: number) => {
            off();
            clearTimeout(timer);
            done(at);
        };
        return { got, stop: () => stop(0) };
    }

    /** Open a pane on a thread by id, with what is known of its root. */
    openPane(thread: string, parent: string, root: Message | null): void {
        const { activeAccount: acc, openChat: jid, chats, connState } = this.#store.state;
        if (!acc || !jid || !thread) return;
        const chat: ChatEntry | undefined = chats.find((c) => sameChat(c, acc, jid));
        const groupchat = chat?.groupchat ?? false;
        if (this.#pane?.thread !== thread || this.#pane.jid !== jid || this.#pane.acc !== acc) {
            // Another thread: its own words (`text`), not the last one's reply or files.
            this.#reply = null;
            this.#dropTray();
        }
        this.#pane = { acc, jid, groupchat, thread, parent, root };
        this.#target = 'thread';
        this.#later = false;
        void this.history.open(acc, jid, groupchat, connState[acc] === 'connected', thread);
        this.changed();
    }

    close(): void {
        if (!this.#pane) return;
        // The thread's words stay its own (`#texts`) for when it opens again.
        this.#pane = null;
        this.#reply = null;
        this.#dropTray();
        this.history.close();
        this.changed();
    }

    /**
     * The pane's words as typed. Nobody is told: they are on screen in the
     * pane's field already, and telling them would redraw the pane and the
     * whole chat beside it, every row of its feed, at each key.
     */
    setText(text: string): void {
        const k = this.#draftKey();
        if (!k) return;
        if (text) this.#texts.set(k, text);
        else this.#texts.delete(k);
        const { acc, jid, thread } = this.#pane!;
        fileWords(this.#store).threadSays(acc, jid, thread, text);
    }

    /** Answer one of the thread's own rows rather than the root. */
    replyTo(m: Message): void {
        this.#reply = { key: keyOf(m), body: label(m), outgoing: m.is_outgoing, author: m.from_jid ?? '' };
        this.#target = 'thread';
        this.#later = false;
        this.changed();
    }

    cancelReply(): void {
        if (!this.#reply) return;
        this.#reply = null;
        this.changed();
    }

    /**
     * Send the pane's words into its thread; with files in its tray, the
     * files as the chat's composer sends them (`sendQueued`: one a file, two
     * or more an album), the words their caption, into the thread and as a
     * reply to the root (or to the row picked), as a text in a thread is.
     * `words`: the body as the composer sends it (drafts.ts `send`); `long`:
     * how long ones go, as the reader chose; `original`: the pictures go as files.
     */
    send(mentions: Mention[] = [], words?: string, long?: LongWay, original = false): void {
        const pane = this.#pane;
        let body = words ?? this.text.trim();
        if (!pane || this.#store.refuseGone(pane.acc, pane.jid)) return;
        const tray = this.#tray;
        const reply = this.#reply;
        if ((tray.length || long === 'file') && heldBack(this.#store, pane.acc, pane.jid, 'attach')) return;
        const files = asPicked(tray, tray.map((q) => q.file), original);
        // Long words (state/long-message.ts), as the chat's composer sends them (Drafts.send).
        let parts: Part[] = [];
        let sent: { file: File; text: string } | null = null;
        if (long === 'file' && body) {
            sent = { file: textFile(body), text: body };
            files.push(sent.file);
            body = textFileCaption(body);
            mentions = [];
        } else if (long === 'split' && body) {
            parts = splitMessage(body, partLimit(longThreshold(learnedLimit(pane.acc))));
            body = '';
        }
        if (!files.length && !parts.length && !body) return;
        this.#sends++;
        if (files.length) {
            const replyTo = reply?.key ?? (pane.root ? keyOf(pane.root) : '');
            // The open chat is the pane's (it closes with it): the store sends there.
            sendQueued(this.#store, tray, files, body, replyTo, fitMentions(body, mentions), {
                thread: pane.thread,
                ...(pane.parent ? { threadParent: pane.parent } : {}),
            });
            this.#tray = [];
        } else if (body) {
            this.#say(pane, body, mentions, reply);
        }
        parts.forEach((p, i) => this.#say(pane, p.text, partMentions(mentions, p), i || files.length ? null : reply));
        this.#clearText(pane);
        this.#reply = null;
        // As the chat's (Drafts.send).
        if (sent) fileWords(this.#store).keep(sent.file, { acc: pane.acc, jid: pane.jid, thread: pane.thread, text: sent.text, reply: files.length === 1 ? reply : null });
        this.changed();
    }

    /** Words alone into the thread. */
    #say(pane: ThreadPane, body: string, mentions: Mention[], reply: ReplyTarget | null): void {
        const fit = fitMentions(body, mentions);
        this.#store.api
            .messageSend(pane.acc, pane.jid, body, {
                thread: pane.thread,
                thread_parent: pane.parent,
                ...(reply ? { replyTo: reply.key } : {}),
                ...(fit.length ? { mentions: fit } : {}),
            })
            // The row arrives as `message <New>`; a refusal is only logged.
            .catch((err: unknown) => console.warn('anotherim: message.send did not finish:', err instanceof Error ? err.message : String(err)));
    }

    /** Words whose file was taken away unsent, back in their thread's field, before any typed since. */
    #giveBack(at: ThreadPlace, words: string, reply: ReplyTarget | null): void {
        const k = this.#draftKey(at);
        const typed = this.#texts.get(k) ?? '';
        this.#texts.set(k, typed.trim() ? `${words}\n${typed}` : words);
        if (this.#draftKey() === k) this.#reply ??= reply;
        this.changed();
    }

    /**
     * The pane is being read: its newest row is on screen, so libtacky reads
     * the chat up to it while the chat is shown (`chats view`).
     */
    markRead(): void {
        const pane = this.pane;
        const ms = this.history.state.messages;
        const newest = ms[ms.length - 1];
        if (pane && newest) chatScreen(this.#store).view(pane.acc, pane.jid, newest);
    }

    /**
     * The open chat's catch-up stored rows: the list is asked for again, and
     * `#askRepliers` reads who replied in each thread whose `last_ts` it
     * moved -- the roots a reply was filed under, not the whole chat. The
     * account walk's close (an empty jid) counts every chat's rows; the
     * chats it stored rows in were each told before it.
     */
    #onCatchupDone(args: Record<string, JsonValue>): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || !jid || !this.enabled) return;
        if (String(args.acc ?? '') !== acc || String(args.jid ?? '') !== jid) return;
        if (!(Number(args.count ?? 0) > 0)) return;
        this.#refreshSoon();
    }

    /**
     * "Automatically open threads on reply" (`thread_auto_open`, off by
     * default): a live reply from someone else in the chat on screen, in a
     * thread rooted at our own message or answering one of ours, opens that
     * thread in the pane -- only while no pane is up, so a thread being
     * read, or written in, is never taken away, and never during a
     * catch-up or a page being read back.
     */
    #autoOpen(m: Message): void {
        if (this.#pane || m.is_outgoing || m.retracted || !m.thread) return;
        if (this.#store.settings.get(THREAD_AUTO_OPEN, '0') !== '1') return;
        const timeline = this.#store.history.state;
        if (timeline.catchupBusy || timeline.loadingOlder) return;
        const byId = (id: string | undefined) =>
            id ? timeline.messages.find((x) => x.server_id === id || x.origin_id === id || x.own_id === id || x.id === id) : undefined;
        const root = byId(m.thread);
        if (!ours(root) && !ours(byId(m.reply_id))) return;
        this.openPane(m.thread, m.thread_parent ?? '', root ?? null);
        // Not under the reader typing in the chat: the words stay the chat's.
        if (drafts(this.#store).get(this.#store.state.activeAccount, this.#store.state.openChat).text.trim()) {
            this.#target = 'chat';
            this.#later = true;
            this.changed();
        }
    }

    #onEdited(args: Record<string, JsonValue>): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || String(args.acc ?? '') !== acc || String(args.jid ?? '') !== jid) return;
        const m = args.message as unknown as Message | undefined;
        if (!m?.thread || !this.enabled) return;
        this.#refreshSoon();
    }

    #onNew(args: Record<string, JsonValue>): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || String(args.acc ?? '') !== acc || String(args.jid ?? '') !== jid) return;
        const m = args.message as unknown as Message | undefined;
        if (!m?.thread || !this.enabled) return;
        // An archive's tombstone (a retracted <New>) moves no replier; the count comes with the list.
        if (m.retracted) {
            this.#refreshSoon();
            return;
        }
        this.#autoOpen(m);
        // Its author is the newest replier now; the count comes with the list.
        const have = this.#repliers.get(m.thread);
        const who = replier(m, acc);
        if (have && who) {
            const jids = [who, ...have.jids.filter((j) => j !== who)].slice(0, REPLIERS_MAX);
            this.#repliers.set(m.thread, { last: Math.max(have.last, m.timestamp), jids });
        }
        this.#refreshSoon();
    }

}

/** Whether a row is one of ours. */
function ours(m: Message | undefined): boolean {
    return !!m && !!m.is_outgoing;
}

/** Who wrote a row, as a footer's face names them: the sender's JID (a room's occupant JID), our account for our own. */
function replier(m: Message, acc: string): string {
    return m.from_jid || (m.is_outgoing ? acc : m.nick || '');
}

/** The store's one `Threads`. */
export function threads(store: Store): Threads {
    return store.feature('threads', (s) => new Threads(s));
}
