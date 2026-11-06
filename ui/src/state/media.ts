import type { Backend } from '../protocol/backend.js';
import { keyOf } from '../protocol/message-key.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Attachment, MediaCounts, MediaKind, Message } from '../protocol/model.js';
import { attachmentMediaKind, extractLinks, messageAttachments, messageBody } from '../protocol/model.js';
import { monthKey, monthLabel } from '../views/format.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * The media browser's state (MEDIA.md §5.1): one chat's attachments and
 * links, a tab at a time, newest first, paged back from the last row, and
 * grouped by month for the view.
 *
 * The rows come from `message media`, which the store answers from its
 * `media` column (§3); what a row *shows* is this browser's own business,
 * as it is for a bubble: the sender's inline thumbnail, else the bytes the
 * page fetched (`state/attachments.ts`), under the same autofetch policy.
 */

/**
 * The browser's tabs: Photos and Videos apart (the user, 2026-10-22: "we
 * need to separate videos and photos in media gallery"), then files,
 * voice and links.
 */
export type MediaTab = 'photo' | 'video' | 'file' | 'audio' | 'link';

export const MEDIA_TABS: readonly MediaTab[] = ['photo', 'video', 'file', 'audio', 'link'];

/** The `kind` a tab's page asks `message media` for, and its count in `media_counts`. */
export function tabKind(tab: MediaTab): MediaKind {
    return tab === 'photo' ? 'image' : tab;
}

/** A tab named as an older caller may name it: `media` (pictures and videos together, before the split) opens Photos. */
export function asTab(tab: string): MediaTab {
    return (MEDIA_TABS as readonly string[]).includes(tab) ? (tab as MediaTab) : 'photo';
}

/** One cell or row: an attachment of a message, or one link out of its body. */
export interface MediaItem {
    /** Unique within the list: the message's key, the chat and the index in the message. */
    key: string;
    /** The message's stamp, microseconds. */
    ts: number;
    /** The chat the message is in; the account-wide list needs it. */
    chat: string;
    message: Message;
    kind: MediaKind;
    /** The attachment, or null for a link. */
    attachment: Attachment | null;
    /** The link, or '' for an attachment. */
    link: string;
}

export interface MediaSection {
    /** `2026-09` */
    key: string;
    /** `September 2026`, in the active language. */
    label: string;
    items: MediaItem[];
}

export interface MediaListState {
    tab: MediaTab;
    items: MediaItem[];
    /** A page is out. */
    loading: boolean;
    /** The first page of this tab has arrived (or failed). */
    loaded: boolean;
    failed: boolean;
    /** No more pages behind these. */
    complete: boolean;
}

/** One page, as MEDIA.md §5.1 sizes it. */
export const PAGE = 60;

/** The kinds a tab's page is made of; the request itself asks for the tab's kind. */
function itemKinds(tab: MediaTab): ReadonlySet<MediaKind> {
    return new Set<MediaKind>([tabKind(tab)]);
}

/**
 * The items one page of rows contributes to a tab, in the rows' order.
 * A message with three pictures is three cells; a body with two addresses
 * is two rows. Kinds a tab does not show are skipped -- `message media
 * -kind file` answers the whole row, and its picture belongs to Photos.
 */
export function itemsOf(rows: ReadonlyArray<Message & { chat_jid?: string }>, tab: MediaTab, chat: string): MediaItem[] {
    const wanted = itemKinds(tab);
    const out: MediaItem[] = [];
    for (const m of rows) {
        const at = m.chat_jid ?? m.jid ?? chat;
        const attachments = messageAttachments(m);
        attachments.forEach((a, i) => {
            const kind = attachmentMediaKind(a);
            if (!wanted.has(kind) || !a.url) return;
            out.push({ key: `${keyOf(m)}:${at}:${i}`, ts: m.timestamp, chat: at, message: m, kind, attachment: a, link: '' });
        });
        if (wanted.has('link')) {
            extractLinks(messageBody(m), attachments).forEach((link, i) => {
                out.push({ key: `${keyOf(m)}:${at}:l${i}`, ts: m.timestamp, chat: at, message: m, kind: 'link', attachment: null, link });
            });
        }
    }
    return out;
}

/** Items in month sections, newest month first, keeping the items' own order. */
export function groupByMonth(items: readonly MediaItem[]): MediaSection[] {
    const out: MediaSection[] = [];
    let last: MediaSection | null = null;
    for (const item of items) {
        const key = monthKey(item.ts);
        if (!last || last.key !== key) {
            last = { key, label: monthLabel(item.ts), items: [] };
            out.push(last);
        }
        last.items.push(item);
    }
    return out;
}

/** What `message media` answered: a list of rows, or an object holding one. */
function rowsOf(r: unknown): Array<Message & { chat_jid?: string }> {
    if (Array.isArray(r)) return r as Array<Message & { chat_jid?: string }>;
    if (r && typeof r === 'object' && Array.isArray((r as { messages?: unknown }).messages)) {
        return (r as { messages: Array<Message & { chat_jid?: string }> }).messages;
    }
    return [];
}

/**
 * One chat's media, a tab at a time. `MessageSearch`'s shape: a generation
 * counter drops a late answer after a tab switch, and each page appends.
 */
export class MediaList {
    #backend: Backend;
    #acc: string;
    #chat: string;
    #gen = 0;
    /** The oldest row's stamp, to page back from; 0 before the first page. */
    #cursor = 0;
    #state: MediaListState = { tab: 'photo', items: [], loading: false, loaded: false, failed: false, complete: false };
    #listeners = new Set<(s: MediaListState) => void>();

    constructor(backend: Backend, acc: string, chat: string) {
        this.#backend = backend;
        this.#acc = acc;
        this.#chat = chat;
    }

    get state(): MediaListState {
        return this.#state;
    }

    get acc(): string {
        return this.#acc;
    }

    /** The chat, as the sheet was opened on it ('' for the account). */
    get chat(): string {
        return this.#chat;
    }

    subscribe(fn: (s: MediaListState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Show a tab: its first page goes out, and the old tab's rows go. */
    pick(tab: MediaTab): void {
        this.#gen++;
        this.#cursor = 0;
        this.#patch({ tab, items: [], loading: false, loaded: false, failed: false, complete: false });
        this.#issue();
    }

    /** The next page, where there is one and nothing is out. */
    loadMore(): void {
        const s = this.#state;
        if (s.loading || s.complete || !s.loaded) return;
        this.#issue();
    }

    /** Ask again after a failure, from the top. */
    retry(): void {
        this.pick(this.#state.tab);
    }

    /** Stop listening for whatever is out. */
    dispose(): void {
        this.#gen++;
        this.#listeners.clear();
    }

    #issue(): void {
        const gen = ++this.#gen;
        const { tab } = this.#state;
        const args: Record<string, JsonValue> = { acc: this.#acc, chat: this.#chat, kind: tabKind(tab), limit: PAGE };
        if (this.#cursor) args.before = this.#cursor;
        this.#patch({ loading: true, failed: false });
        this.#backend
            .request<JsonValue>('message', 'media', args)
            .then((r) => {
                if (gen !== this.#gen) return;
                const rows = rowsOf(r);
                const last = rows[rows.length - 1];
                if (last) this.#cursor = last.timestamp;
                const items = [...this.#state.items, ...itemsOf(rows, tab, this.#chat)];
                this.#patch({ items, loading: false, loaded: true, complete: rows.length < PAGE });
            })
            .catch(() => {
                if (gen !== this.#gen) return;
                this.#patch({ loading: false, loaded: true, failed: true, complete: true });
            });
    }

    #patch(part: Partial<MediaListState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/**
 * `message media_counts` per chat, asked once and kept, for the details
 * pages' media rows and the browser's tab labels. A
 * count is a hint: a message that arrives after it is not counted until
 * the next `refresh`.
 */
export class MediaCountsCache extends Observable {
    #store: Store;
    #counts = new Map<string, MediaCounts>();
    #asked = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /** The counts if they have arrived; asks for them the first time. */
    get(acc: string, chat: string): MediaCounts | undefined {
        const key = `${acc}\u0000${chat}`;
        const have = this.#counts.get(key);
        if (!have && !this.#asked.has(key)) {
            this.#asked.add(key);
            this.#store.backend
                .request<MediaCounts>('message', 'media_counts', { acc, chat })
                .then((r) => {
                    this.#counts.set(key, r && typeof r === 'object' ? r : {});
                    this.changed();
                })
                .catch(() => this.#asked.delete(key));
        }
        return have;
    }

    /** Ask again next time. */
    refresh(acc: string, chat: string): void {
        const key = `${acc}\u0000${chat}`;
        this.#counts.delete(key);
        this.#asked.delete(key);
        this.changed();
    }
}

export function mediaCounts(store: Store): MediaCountsCache {
    return store.feature('media-counts', (s) => new MediaCountsCache(s));
}

