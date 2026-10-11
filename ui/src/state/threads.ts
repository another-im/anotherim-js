import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import { sameChat, type ChatEntry, type Message, type ThreadRow } from '../protocol/model.js';
import { ChatHistory } from './history.js';
import { chatScreen } from './chat-screen.js';
import type { ReplyTarget } from './drafts.js';
import { label } from './drafts.js';
import type { Store } from './store.js';
import { t } from '../i18n/index.js';

/**
 * XEP-0201 threads (THREADS.md §4): the open chat's list of threads, and the
 * one pane a thread is read and written in.
 *
 * The timeline (`store.history`) pages the chat without its threads' rows;
 * this keeps what it needs about them: `message threads`, asked for when a
 * chat opens and again whenever a `<New>` lands in a thread of that chat --
 * a root's count moved -- so a root row can say "3 replies in thread". The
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

type Listener = () => void;

export class Threads {
    #store: Store;
    #backend: Backend;
    #listeners = new Set<Listener>();
    /** The open chat's threads, newest activity first. */
    #list: ThreadRow[] = [];
    #refreshing = false;
    #again = false;
    #pane: ThreadPane | null = null;
    #text = '';
    #reply: ReplyTarget | null = null;
    readonly history: ChatHistory;

    constructor(store: Store) {
        this.#store = store;
        this.#backend = store.backend;
        this.history = new ChatHistory(store.backend, store.api);
        this.history.subscribe(() => this.#notify());
        // A message into a thread of the open chat moves a count on the
        // timeline; the list is asked for again.
        this.#backend.on('message', 'New', (args) => this.#onNew(args));
        // The list follows the open chat; the pane closes with the chat it
        // was of, since it is a window on that chat.
        let lastChat = store.state.openChat;
        store.subscribe((s) => {
            if (s.openChat === lastChat) return;
            lastChat = s.openChat;
            if (this.#pane && this.#pane.jid !== s.openChat) this.close();
            void this.refresh();
        });
        store.onConnected(() => void this.refresh());
        void this.refresh();
    }

    subscribe(fn: Listener): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** The open chat's threads, as last listed. */
    get list(): ThreadRow[] {
        return this.#list;
    }

    get pane(): ThreadPane | null {
        return this.#pane;
    }

    /** What the pane's composer holds. */
    get text(): string {
        return this.#text;
    }

    get reply(): ReplyTarget | null {
        return this.#reply;
    }

    /**
     * How many messages the thread opened from `m` holds: the thread whose id
     * is one of the row's own ids (THREADS.md §2), else 0.
     */
    countFor(m: Message): number {
        if (!this.#list.length) return 0;
        for (const id of [m.server_id, m.origin_id, m.own_id]) {
            if (!id) continue;
            const t = this.#list.find((x) => x.thread === id);
            if (t) return t.count;
        }
        return 0;
    }

    /** Ask `message threads` for the open chat; one request out at a time. */
    async refresh(): Promise<void> {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || !jid) {
            if (this.#list.length) {
                this.#list = [];
                this.#notify();
            }
            return;
        }
        if (this.#refreshing) {
            this.#again = true;
            return;
        }
        this.#refreshing = true;
        try {
            const rows = await this.#store.api.messageThreads(acc, jid);
            this.#list = Array.isArray(rows) ? rows : [];
        } catch (err) {
            console.warn('anotherim: message threads failed:', err instanceof Error ? err.message : String(err));
        } finally {
            this.#refreshing = false;
        }
        this.#notify();
        if (this.#again) {
            this.#again = false;
            void this.refresh();
        }
    }

    /**
     * Open the thread the message at `ts` roots -- asking tacky which that
     * is -- with the message as the pane's root. A message with no id yet
     * cannot anchor one, and says so.
     */
    async open(m: Message): Promise<void> {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || !jid || !m.timestamp) return;
        let id: { thread: string; parent: string };
        try {
            id = await this.#store.api.messageThreadId(acc, jid, m.timestamp);
        } catch (err) {
            this.#store.ui.toast(err instanceof Error ? err.message : t('Could not open the thread'));
            return;
        }
        if (!id?.thread) {
            this.#store.ui.toast(t('This message has no id yet, so it cannot open a thread.'));
            return;
        }
        this.openPane(id.thread, id.parent ?? '', m);
    }

    /** Open a pane on a thread by id, with what is known of its root. */
    openPane(thread: string, parent: string, root: Message | null): void {
        const { activeAccount: acc, openChat: jid, chats, connState } = this.#store.state;
        if (!acc || !jid || !thread) return;
        const chat: ChatEntry | undefined = chats.find((c) => sameChat(c, acc, jid));
        const groupchat = chat?.groupchat ?? false;
        if (this.#pane?.thread !== thread || this.#pane.jid !== jid) {
            this.#text = '';
            this.#reply = null;
        }
        this.#pane = { acc, jid, groupchat, thread, parent, root };
        void this.history.open(acc, jid, groupchat, connState[acc] === 'connected', thread);
        this.#notify();
    }

    close(): void {
        if (!this.#pane) return;
        this.#pane = null;
        this.#text = '';
        this.#reply = null;
        this.history.close();
        this.#notify();
    }

    setText(text: string): void {
        if (text === this.#text) return;
        this.#text = text;
        this.#notify();
    }

    /** Answer one of the thread's own rows rather than the root. */
    replyTo(m: Message): void {
        this.#reply = { ts: m.timestamp, body: label(m), outgoing: m.is_outgoing, author: m.from_jid ?? '' };
        this.#notify();
    }

    cancelReply(): void {
        if (!this.#reply) return;
        this.#reply = null;
        this.#notify();
    }

    /** Send the pane's words into its thread. */
    send(): void {
        const pane = this.#pane;
        const body = this.#text.trim();
        if (!pane || !body) return;
        this.#store.api
            .messageSend(pane.acc, pane.jid, body, {
                thread: pane.thread,
                thread_parent: pane.parent,
                ...(this.#reply ? { reply_to_ts: this.#reply.ts } : {}),
            })
            // The row arrives as `message <New>`; a refusal is only logged.
            .catch((err: unknown) => console.warn('anotherim: message.send did not finish:', err instanceof Error ? err.message : String(err)));
        this.#text = '';
        this.#reply = null;
        this.#notify();
    }

    /**
     * The pane is being read: its newest row is on screen, so libtacky reads
     * the chat up to it while the chat is shown (`chats view`).
     */
    markRead(): void {
        const pane = this.pane;
        const ts = this.history.state.messages.at(-1)?.timestamp ?? 0;
        if (pane && ts > 0) chatScreen(this.#store).view(pane.acc, pane.jid, ts);
    }

    #onNew(args: Record<string, JsonValue>): void {
        const { activeAccount: acc, openChat: jid } = this.#store.state;
        if (!acc || String(args.acc ?? '') !== acc || String(args.jid ?? '') !== jid) return;
        const m = args.message as unknown as Message | undefined;
        if (m?.thread) void this.refresh();
    }

    #notify(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

/** The store's one `Threads`. */
export function threads(store: Store): Threads {
    return store.feature('threads', (s) => new Threads(s));
}
