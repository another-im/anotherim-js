import type { Backend } from '../protocol/backend.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Message } from '../protocol/model.js';

/** A hit: the message whole, and the chat it came from. */
export type SearchHit = Message & { chat_jid: string };

export interface SearchState {
    hits: SearchHit[];
    /** A page is out. */
    searching: boolean;
    /** A first page has gone out for the query now showing. */
    searched: boolean;
    failed: boolean;
    /** No more pages behind these. */
    complete: boolean;
}

/** One page: smaller than a history window, since hits are scanned, not read. */
const PAGE = 30;

let seq = 0;

/**
 * The account-wide half of the list's search box: `SearchModel.cpp` with no
 * chat named, which makes it local-only -- MAM queries one archive, so a
 * remote search needs a chat to ask about.
 *
 * Each instance has its own `tag`, because tacky keys cancellation by tag
 * alone and two views searching one account must not cancel each other.
 * Every new search cancels the one before it, as Qt's does, whether or not
 * one is out.
 */
export class MessageSearch {
    readonly tag = `anotherim/search/${++seq}`;
    #backend: Backend;
    #acc = '';
    #query = '';
    #cursor = 0;
    #cursorChat = '';
    /** Bumped by every page and every cancel, so a late answer is dropped. */
    #gen = 0;
    #state: SearchState = { hits: [], searching: false, searched: false, failed: false, complete: false };
    #listeners = new Set<(s: SearchState) => void>();

    constructor(backend: Backend) {
        this.#backend = backend;
    }

    get state(): SearchState {
        return this.#state;
    }

    subscribe(fn: (s: SearchState) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Search anew; an empty query clears instead of searching for nothing. */
    search(acc: string, query: string): void {
        if (!acc || !query) {
            this.clear();
            return;
        }
        // Another account's search is that account's to cancel, as
        // `SearchModel::setAccount` does before this one's own cancel.
        if (this.#acc && this.#acc !== acc) this.cancel();
        this.#acc = acc;
        this.cancel();
        this.#query = query;
        this.#cursor = 0;
        this.#cursorChat = '';
        this.#patch({ searched: true, failed: false, complete: false });
        this.#issue(false);
    }

    /** The next page, where there is one and nothing is out. */
    loadMore(): void {
        const s = this.#state;
        if (s.searching || s.complete || !this.#cursor || !this.#query) return;
        this.#issue(true);
    }

    /** Drop whatever is out (`message cancel`), keeping the rows. */
    cancel(): void {
        if (this.#acc) this.#backend.notify('message', 'cancel', { acc: this.#acc, tag: this.tag });
        this.#gen++;
        if (this.#state.searching) this.#patch({ searching: false });
    }

    clear(): void {
        this.cancel();
        this.#query = '';
        this.#cursor = 0;
        this.#cursorChat = '';
        this.#patch({ hits: [], searched: false, failed: false, complete: false });
    }

    #issue(append: boolean): void {
        const gen = ++this.#gen;
        const args: Record<string, JsonValue> = {
            acc: this.#acc,
            query: this.#query,
            limit: PAGE,
            tag: this.tag,
            source: 'local',
        };
        if (append) {
            args.before = this.#cursor;
            if (this.#cursorChat) args.before_chat_jid = this.#cursorChat;
        }
        this.#patch({ searching: true });
        this.#backend
            .request<Record<string, JsonValue>>('message', 'search', args)
            .then((r) => {
                if (gen === this.#gen) this.#apply(r ?? {}, append);
            })
            .catch(() => {
                // A bad account, or a request abandoned after its minute:
                // left unhandled either would leave the view spinning.
                if (gen === this.#gen) this.#fail(append);
            });
    }

    #apply(r: Record<string, JsonValue>, append: boolean): void {
        // `error` sits outside the declared schema and arrives as the string
        // "1" as often as a bool.
        if (r.error === true || r.error === '1' || r.error === 1) {
            this.#fail(append);
            return;
        }
        const page = (Array.isArray(r.messages) ? r.messages : []) as unknown as SearchHit[];
        this.#cursor = Number(r.last ?? 0) || 0;
        this.#cursorChat = typeof r.last_chat_jid === 'string' ? r.last_chat_jid : '';
        this.#patch({
            hits: append ? [...this.#state.hits, ...page] : page,
            searching: false,
            failed: false,
            complete: r.complete === true || r.complete === '1' || r.complete === 1 || this.#cursor === 0,
        });
    }

    /** A failed first page shows nothing rather than the last query's rows. */
    #fail(append: boolean): void {
        this.#patch({
            hits: append ? this.#state.hits : [],
            searching: false,
            failed: true,
            complete: true,
        });
    }

    #patch(part: Partial<SearchState>): void {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) fn(this.#state);
    }
}

/** A run of a snippet, bold where the query matched. */
export interface SnippetRun {
    text: string;
    bold: boolean;
}

/**
 * `searchSnippet` in `MessageMarkup.cpp`: the body on one line, with the
 * matched ranges -- in code points, as the backend counts them -- marked.
 *
 * Ranges that touch or overlap become one run, a run of whitespace becomes
 * one space, and the mark never covers the gap at either end of a match.
 * Runs rather than markup, so nothing of the message is ever parsed as HTML.
 */
export function searchSnippet(body: string, ranges: ReadonlyArray<{ offset: number; length: number }> = []): SnippetRun[] {
    const cps = [...body];
    const n = cps.length;
    const matched = new Array<boolean>(n).fill(false);
    for (const r of ranges) {
        const from = Math.max(0, Math.min(n, r.offset | 0));
        const to = Math.max(from, Math.min(n, from + (r.length | 0)));
        for (let i = from; i < to; i++) matched[i] = true;
    }
    const runs: SnippetRun[] = [];
    const put = (text: string, bold: boolean) => {
        const last = runs.at(-1);
        if (last && last.bold === bold) last.text += text;
        else runs.push({ text, bold });
    };
    let held = false;
    let drawn = false;
    for (let i = 0; i < n; i++) {
        const c = cps[i]!;
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
            held = true;
            continue;
        }
        // The held space goes inside the run only when both sides are matched.
        if (held && drawn) put(' ', matched[i]! && runs.at(-1)?.bold === true);
        held = false;
        put(c, matched[i]!);
        drawn = true;
    }
    return runs;
}
