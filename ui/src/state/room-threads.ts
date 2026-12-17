import type { JsonValue } from '../protocol/frames.js';
import type { ThreadSend } from '../protocol/api.js';
import { sameChat, type ChatEntry, type Message, type ThreadRow } from '../protocol/model.js';
import { modules } from '../build-config.js';
import { GENERAL_SCOPE } from './history.js';
import { localJson, localSetJson } from './local.js';
import { ROOM_VIEW_KEY } from './local-keys.js';
import { isPm } from './muc-pm.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { threadList } from './thread-list.js';

/*
 * A room's threads view: a group chat whose messages carry XEP-0201 threads
 * read as a list of its threads (and General, the messages in no thread),
 * one of them open at a time, as a MUX room lists its channels. The open
 * one is the chat's own timeline window in that scope (the store's
 * `timelineScope`, history.ts `GENERAL_SCOPE`), so the feed, the composer
 * and the read marking are the chat's as ever: a send goes into the thread
 * (`sendThread`), a read is of that thread alone (`readScope`, `message
 * mark_own_read` `thread`/`general`).
 *
 * The Timeline is every room's default; the one room that opens on its
 * threads by itself is one that says it is threaded (ChatEntry `threaded`,
 * from its own disco#info). Whatever the user picks for a room (account and
 * room) is kept on this device and wins. Nothing here knows any gateway.
 */

export type RoomView = 'threads' | 'timeline';

/** A thread with fewer messages than this in the last 30 days (ThreadRow `recent`) folds under "Other". */
export const OTHER_RECENT_MIN = 2;

/** How long a burst of `<New>` in the open room waits before its list is asked for again. */
export const REFRESH_DEBOUNCE_MS = 250;

/** The list as drawn: General first, the active threads newest first, the quiet ones under "Other". */
export interface ThreadShelves {
    general: ThreadRow;
    main: ThreadRow[];
    other: ThreadRow[];
}

/** General's row when the room has no message outside a thread yet. */
function emptyGeneral(): ThreadRow {
    return { thread: '', parent: '', count: 0, first_ts: 0, last_ts: 0, root_ts: 0, title: '' };
}

/**
 * The list `message threads` (with `general`) answered, as drawn: General
 * never folds; a thread with fewer than `min` recent messages goes under
 * "Other" unless it has unread ones; a row without `recent` (an older
 * libtacky) stays up.
 */
export function shelveThreads(list: readonly ThreadRow[], min = OTHER_RECENT_MIN): ThreadShelves {
    const general = list.find((r) => r.thread === '') ?? emptyGeneral();
    const threads = list.filter((r) => r.thread !== '').sort((a, b) => b.last_ts - a.last_ts);
    const quiet = (r: ThreadRow) => r.recent !== undefined && Number(r.recent) < min && !(Number(r.unread ?? 0) > 0);
    return { general, main: threads.filter((r) => !quiet(r)), other: threads.filter(quiet) };
}

/** What a thread's row is called: its title, else its newest message's words, else "Thread". */
export function threadTitle(row: ThreadRow, fallback: string, words: (m: Message) => string): string {
    const title = (row.title ?? '').trim();
    if (title) return title;
    const last = row.last ? words(row.last).split('\n')[0]!.trim() : '';
    return last || fallback;
}

function viewKey(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

/** Whether the chat row is a room (not a room's private chat). */
function isRoom(chat: ChatEntry | undefined): chat is ChatEntry {
    return !!chat && !!chat.groupchat && !isPm(chat);
}

export class RoomThreads extends Observable {
    #store: Store;
    /** The open room's threads, and whose they are. */
    #list: ThreadRow[] = [];
    #listFor = '';
    /** The list is the light one: whether the room has threads, not what its threads view draws. */
    #light = false;
    #refreshing = false;
    #again = false;
    #soon: ReturnType<typeof setTimeout> | undefined;
    /** The thread picked in each room ('' General), this session. */
    #picked = new Map<string, string>();
    /** The rooms whose list a phone shows again (its back), the thread still open behind it. */
    #listUp = new Set<string>();
    /** The rooms whose "Other" is unfolded. */
    #otherOpen = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('message', 'Threads', (args) => this.#onThreads(args));
        store.backend.on('message', 'New', (args) => this.#onNew(args));
        let lastChat = `${store.state.activeAccount}\n${store.state.openChat}`;
        let lastThreaded = this.#openEntry()?.threaded === true;
        store.subscribe((s) => {
            const now = `${s.activeAccount}\n${s.openChat}`;
            const threaded = this.#openEntry()?.threaded === true;
            if (now !== lastChat) {
                lastChat = now;
                lastThreaded = threaded;
                void this.refresh();
                return;
            }
            // The room said it is threaded only now (its disco#info came after it opened).
            if (threaded !== lastThreaded) {
                lastThreaded = threaded;
                this.#dropLight();
                this.changed();
                this.#store.rescope();
                void this.refresh();
            }
        });
        store.onConnected(() => void this.refresh());
        void this.refresh();
    }

    #openEntry(): ChatEntry | undefined {
        const { activeAccount: acc, openChat: jid, chats } = this.#store.state;
        return acc && jid ? chats.find((c) => sameChat(c, acc, jid)) : undefined;
    }

    #entry(acc: string, jid: string): ChatEntry | undefined {
        return this.#store.state.chats.find((c) => sameChat(c, acc, jid));
    }

    /** What the user chose for the room on this device, if anything. */
    chosen(acc: string, jid: string): RoomView | undefined {
        const all = localJson(ROOM_VIEW_KEY);
        if (!all || typeof all !== 'object' || Array.isArray(all)) return undefined;
        const v = (all as Record<string, unknown>)[viewKey(acc, jid)];
        return v === 'threads' || v === 'timeline' ? v : undefined;
    }

    /** How the room is read: the user's choice, else Threads for a room that says it is threaded, else the Timeline. */
    mode(acc: string, jid: string): RoomView {
        return this.chosen(acc, jid) ?? (this.#entry(acc, jid)?.threaded === true ? 'threads' : 'timeline');
    }

    /** The room is read as its threads now. */
    active(acc: string, jid: string): boolean {
        return modules.threads && isRoom(this.#entry(acc, jid)) && this.mode(acc, jid) === 'threads';
    }

    /**
     * Whether the room offers the switch: a room that is threaded, has a
     * thread among its messages, or is read as threads already.
     */
    offered(acc: string, jid: string): boolean {
        const chat = this.#entry(acc, jid);
        if (!modules.threads || !isRoom(chat)) return false;
        if (chat.threaded === true || this.active(acc, jid)) return true;
        return this.#listFor === viewKey(acc, jid) && this.#list.some((r) => r.thread !== '');
    }

    /** Read the room as `view` from now on (kept on this device). */
    setMode(acc: string, jid: string, view: RoomView): void {
        const all = localJson(ROOM_VIEW_KEY);
        const map = all && typeof all === 'object' && !Array.isArray(all) ? { ...(all as Record<string, unknown>) } : {};
        map[viewKey(acc, jid)] = view;
        localSetJson(ROOM_VIEW_KEY, map);
        this.#dropLight();
        this.changed();
        this.#store.rescope();
        void this.refresh();
    }

    /** The open room's list, as last asked for; empty for another chat. */
    list(acc: string, jid: string): ThreadRow[] {
        return this.#listFor === viewKey(acc, jid) ? this.#list : [];
    }

    shelves(acc: string, jid: string): ThreadShelves {
        return shelveThreads(this.list(acc, jid));
    }

    /**
     * The thread open in the room ('' General): the one picked, else General
     * when it has messages or the list is not in yet, else the newest thread.
     */
    current(acc: string, jid: string): string {
        const k = viewKey(acc, jid);
        const picked = this.#picked.get(k);
        if (picked !== undefined) return picked;
        if (this.#listFor !== k) return '';
        const general = this.#list.find((r) => r.thread === '');
        if (general && general.count > 0) return '';
        const { main, other } = shelveThreads(this.#list);
        return main[0]?.thread ?? other[0]?.thread ?? '';
    }

    /** The open thread's row, if listed. */
    currentRow(acc: string, jid: string): ThreadRow | undefined {
        const cur = this.current(acc, jid);
        return this.list(acc, jid).find((r) => r.thread === cur);
    }

    /** Open a thread of the room ('' General). */
    pick(acc: string, jid: string, thread: string): void {
        const k = viewKey(acc, jid);
        const same = this.#picked.get(k) === thread;
        this.#picked.set(k, thread);
        this.#listUp.delete(k);
        this.changed();
        if (!same) this.#store.rescope();
    }

    /** A phone's back from a thread: its list again, the thread left open behind it. */
    showList(acc: string, jid: string): void {
        this.#listUp.add(viewKey(acc, jid));
        this.changed();
    }

    /** On a phone, whether the list is what the room shows (nothing picked yet, or back from one). */
    listShown(acc: string, jid: string): boolean {
        const k = viewKey(acc, jid);
        return this.#listUp.has(k) || !this.#picked.has(k);
    }

    otherOpen(acc: string, jid: string): boolean {
        return this.#otherOpen.has(viewKey(acc, jid));
    }

    toggleOther(acc: string, jid: string): void {
        const k = viewKey(acc, jid);
        if (!this.#otherOpen.delete(k)) this.#otherOpen.add(k);
        this.changed();
    }

    /** The timeline scope the store pages the room in; undefined when the room is not read as threads. */
    scope(acc: string, jid: string): string | undefined {
        if (!this.active(acc, jid)) return undefined;
        const cur = this.current(acc, jid);
        return cur === '' ? GENERAL_SCOPE : cur;
    }

    /** What a send from the room's composer carries: the open thread, none for General. */
    sendThread(acc: string, jid: string): ThreadSend {
        if (!this.active(acc, jid)) return {};
        const cur = this.current(acc, jid);
        if (!cur) return {};
        const parent = this.list(acc, jid).find((r) => r.thread === cur)?.parent ?? '';
        return { thread: cur, ...(parent ? { threadParent: parent } : {}) };
    }

    /** What reading the room reads: the open thread alone, or General; null when it is a timeline. */
    readScope(acc: string, jid: string): { thread: string } | { general: true } | null {
        if (!this.active(acc, jid)) return null;
        const cur = this.current(acc, jid);
        return cur ? { thread: cur } : { general: true };
    }

    /** A light list has no General to choose by (`current`): none until the whole one is in. */
    #dropLight(): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!this.#light || !this.active(acc, jid)) return;
        this.#list = [];
        this.#listFor = '';
        this.#light = false;
    }

    /**
     * Ask `message threads` for the open room; one request out at a time.
     * A room read as a timeline asks only whether it has threads
     * (`offered`), with the timeline's own list (thread-list.ts).
     */
    async refresh(): Promise<void> {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        const k = viewKey(acc, jid);
        if (!modules.threads || !acc || !jid || !isRoom(this.#entry(acc, jid))) {
            if (this.#list.length || this.#listFor) {
                this.#list = [];
                this.#listFor = '';
                this.changed();
            }
            return;
        }
        if (this.#refreshing) {
            if (this.active(acc, jid) || !threadList(this.#store).waiting(acc, jid)) this.#again = true;
            return;
        }
        this.#refreshing = true;
        const before = this.scope(acc, jid);
        try {
            const whole = this.active(acc, jid);
            const rows = whole ? await this.#store.api.messageThreads(acc, jid, { general: true }) : await threadList(this.#store).ask(acc, jid);
            const s = this.#store.state;
            // A light list for a room turned to its threads meanwhile is no list for it (`setMode` asked again).
            if (rows && s.activeAccount === acc && s.openChat === jid && (whole || !this.active(acc, jid))) {
                this.#light = !whole;
                this.#list = Array.isArray(rows) ? rows : [];
                this.#listFor = k;
            }
        } catch (err) {
            console.warn('anotherim: message threads failed:', err instanceof Error ? err.message : String(err));
        } finally {
            this.#refreshing = false;
        }
        this.changed();
        // The list decides the thread open by itself (General empty: the newest thread).
        if (this.scope(acc, jid) !== before) this.#store.rescope();
        if (this.#again) {
            this.#again = false;
            void this.refresh();
        }
    }

    #onThreads(args: Record<string, JsonValue>): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || String(args.acc ?? '') !== acc || String(args.jid ?? '') !== jid) return;
        void this.refresh();
    }

    /** A message on the open room's timeline moves General, which `<Threads>` does not tell: asked again after a burst. */
    #onNew(args: Record<string, JsonValue>): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || String(args.acc ?? '') !== acc || String(args.jid ?? '') !== jid) return;
        if (!isRoom(this.#entry(acc, jid))) return;
        clearTimeout(this.#soon);
        this.#soon = setTimeout(() => void this.refresh(), REFRESH_DEBOUNCE_MS);
    }
}

/** The store's one `RoomThreads`. */
export function roomThreads(store: Store): RoomThreads {
    return store.feature('room-threads', (s) => new RoomThreads(s));
}
