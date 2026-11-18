import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { Batcher } from './batch.js';
import type { Drafts } from './drafts.js';
import type { Store } from './store.js';

/**
 * The PEP half of drafts (NOTIFY.md §3). `Drafts` holds what the field
 * shows; this publishes it through tacky (`chats draft`) after
 * `DRAFT_SYNC_MS` without a keystroke, at once when the chat is left, the
 * window loses focus or the page is hidden, never more often than that per
 * chat and only when the words changed since the last publish; an emptied
 * field publishes the retraction the same way. A draft from another device
 * (`chats <Draft>`, or the row's `draft` field) is applied when the field
 * for that chat is not the one being typed in -- the chat is not open, or
 * the last local edit is older than `DRAFT_SYNC_MS` -- and the incoming
 * stamp is newer than that edit; otherwise the local words win and go out
 * on the next quiet moment. The list's rows are read the same way whenever
 * the list changes (`store.state.chats`: a load, a reload): at a start they
 * are the only way the draft left in a chat at the last run reaches the
 * field, and they carry what another device published while this one was
 * away. A row's empty field is never applied - a retraction arrives as its
 * own `<Draft>` - so it cannot blank words typed since the list was asked
 * for. Sending retracts the draft in tacky itself, so a send only resets
 * what this remembers as published. During an edit the draft is the words
 * the edit displaced (`Drafts.words`), not the edited ones, which are
 * never published; another device's draft heard then goes to them.
 */
export const DRAFT_SYNC_MS = 3000;

export class DraftSync {
    #store: Store;
    #drafts: Drafts;
    #timers = new Map<string, ReturnType<typeof setTimeout>>();
    #published = new Map<string, string>();
    #lastEdit = new Map<string, number>();
    #applying = false;
    #openChat = '';
    #seenList: readonly ChatEntry[] | undefined;

    constructor(store: Store, drafts: Drafts) {
        this.#store = store;
        this.#drafts = drafts;
        drafts.onText = (acc, jid, text) => this.#onText(acc, jid, text);
        drafts.onSent = (acc, jid) => this.#onSent(acc, jid);
        const onDraft = (args: Record<string, unknown>) => {
            const acc = str(args.acc);
            const jid = str(args.jid);
            if (acc && jid) this.#heard(acc, jid, str(args.text), str(args.ts));
        };
        for (const name of ['Draft', '<Draft>']) store.backend.on('chats', name, onDraft);
        store.backend.on('chatlist', 'Item', (args) => {
            const acc = str(args.acc);
            const item = args.item as unknown as ChatEntry | undefined;
            if (acc && item && typeof item.jid === 'string' && item.draft !== undefined) {
                this.#heard(acc, item.jid, item.draft ?? '', item.draft_ts ?? '');
            }
        });
        store.subscribe(() => {
            const open = store.state.openChat;
            if (open !== this.#openChat) {
                const prev = this.#openChat;
                this.#openChat = open;
                if (prev) this.flush(store.state.activeAccount, prev);
            }
            this.#seedFromList();
        });
        this.#seedFromList();
        if (typeof window !== 'undefined') {
            window.addEventListener('blur', () => this.flushAll());
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden') this.flushAll();
            });
        }
    }

    #onText(acc: string, jid: string, _text: string): void {
        if (this.#applying) return;
        const k = key(acc, jid);
        this.#lastEdit.set(k, Date.now());
        const old = this.#timers.get(k);
        if (old) clearTimeout(old);
        this.#timers.set(
            k,
            setTimeout(() => this.flush(acc, jid), DRAFT_SYNC_MS),
        );
    }

    #onSent(acc: string, jid: string): void {
        const k = key(acc, jid);
        const t = this.#timers.get(k);
        if (t) clearTimeout(t);
        this.#timers.delete(k);
        this.#published.set(k, '');
    }

    /** Publish the chat's words now, if they differ from what was published. */
    flush(acc: string, jid: string): void {
        const k = key(acc, jid);
        const t = this.#timers.get(k);
        if (t) clearTimeout(t);
        this.#timers.delete(k);
        // During an edit, the words it displaced: the edited ones are no draft.
        const text = this.#drafts.words(acc, jid);
        if (text === (this.#published.get(k) ?? '')) return;
        // A secret chat's (OTR or MTProto) goes to libtacky like any chat's:
        // its `chats draft` saves it on this device and never publishes it
        // (chatsync.tcl, `Secret`), so it outlives a reload or a lock (the
        // user, 2026-11-02: "Keep, local only").
        this.#published.set(k, text);
        try {
            this.#store.api.chatDraft(acc, jid, text);
        } catch {
            // The backend stopped under a pending timer (a lock, a quit, a
            // test's end): nothing was published, so the next flush tries
            // again rather than the timer's throw going uncaught.
            this.#published.delete(k);
        }
    }

    flushAll(): void {
        for (const k of [...this.#timers.keys()]) {
            const [acc, jid] = k.split('\u001f') as [string, string];
            this.flush(acc, jid);
        }
    }

    /** What was last published (or applied) for the chat, for tests and the list. */
    published(acc: string, jid: string): string {
        return this.#published.get(key(acc, jid)) ?? '';
    }

    /** The rows' drafts, once per list the store holds (by identity). */
    #seedFromList(): void {
        const chats = this.#store.state.chats;
        if (chats === this.#seenList) return;
        this.#seenList = chats;
        const front = this.#store.state.activeAccount;
        // Every row's draft, each under its own account, and the views told
        // once at the end.
        this.#drafts.batch(() => {
            for (const c of chats) {
                const acc = chatAcc(c, front);
                if (acc && c.draft) this.#incoming(acc, c.jid, c.draft, c.draft_ts ?? '');
            }
        });
    }

    /**
     * Another device's drafts as they are heard, gathered per chat until
     * the batch runs and only the newest of each applied, all in one
     * `Drafts.batch` (the user, 2026-10-21: "even drafts being synced,
     * however we interested only in last drafts"). Each `<Draft>` and each
     * row carrying one used to be put in the field and the list at once,
     * so a connect's or a catch-up's run of them for one chat -- the
     * `<Draft>` and the row's copy of it, a draft then its retraction --
     * redrew the composer for every one of them in turn. A retraction (no
     * stamp) is as new as anything heard before it.
     */
    #heard(acc: string, jid: string, text: string, ts: string): void {
        const k = key(acc, jid);
        const was = this.#gathered.get(k);
        const stamp = stampMs(ts);
        if (was && stamp && was.stamp > stamp) return;
        this.#gathered.add(k, { acc, jid, text, ts, stamp });
    }

    #gathered = new Batcher<string, { acc: string; jid: string; text: string; ts: string; stamp: number }>((batch) =>
        this.#drafts.batch(() => {
            for (const d of batch.values()) this.#incoming(d.acc, d.jid, d.text, d.ts);
        }),
    );

    /** The newest stamp applied from another device, per chat: an older one heard after it is stale. */
    #applied = new Map<string, number>();

    #incoming(acc: string, jid: string, text: string, ts: string): void {
        const k = key(acc, jid);
        const stamp = stampMs(ts);
        if (stamp && stamp < (this.#applied.get(k) ?? 0)) return;
        if (stamp) this.#applied.set(k, stamp);
        if (text === this.#drafts.words(acc, jid)) {
            this.#published.set(k, text);
            return;
        }
        const edited = this.#lastEdit.get(k) ?? 0;
        if (edited && stamp && stamp <= edited) return;
        const typingHere = acc === this.#store.state.activeAccount && jid === this.#store.state.openChat && Date.now() - edited < DRAFT_SYNC_MS;
        if (typingHere) return;
        const t = this.#timers.get(k);
        if (t) clearTimeout(t);
        this.#timers.delete(k);
        this.#applying = true;
        try {
            this.#drafts.setWords(acc, jid, text, stamp);
        } finally {
            this.#applying = false;
        }
        this.#published.set(k, text);
    }
}

/**
 * An RFC 3339 stamp, or seconds, milliseconds or microseconds since the
 * epoch, as milliseconds; 0 when unreadable. libtacky stamps a draft in
 * microseconds (chatsync.tcl, `clock microseconds`), which read as
 * milliseconds put it some fifty thousand years ahead of every edit typed
 * here, so an older draft from another device always won over newer words.
 */
export function stampMs(ts: string): number {
    if (!ts) return 0;
    if (/^\d+(\.\d+)?$/.test(ts)) {
        const n = Number(ts);
        return n > 1e14 ? n / 1000 : n > 1e12 ? n : n * 1000;
    }
    const at = Date.parse(ts);
    return Number.isNaN(at) ? 0 : at;
}

function key(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

function str(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

const attached = new WeakMap<Drafts, DraftSync>();

export function attachDraftSync(store: Store, drafts: Drafts): DraftSync {
    let sync = attached.get(drafts);
    if (!sync) {
        sync = new DraftSync(store, drafts);
        attached.set(drafts, sync);
    }
    return sync;
}
