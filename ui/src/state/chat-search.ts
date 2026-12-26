import type { Message, SearchPage, TextRange } from '../protocol/model.js';
import { keyOf } from '../protocol/message-key.js';
import type { Store } from './store.js';
import { wireBool } from '../protocol/coerce.js';
import { Stateful } from './observable.js';
import { notSaved, reason } from './reason.js';

/**
 * Finding a message in the open chat, one hit at a time in the feed itself:
 * `ChatPage.qml`'s search bar over `SearchModel`.
 *
 * Hits come newest first, 30 a page. "Older" walks down that list and pages
 * for more past its end; "newer" walks back. Each step highlights the
 * matched characters on the target and jumps the window to it with a
 * `local` goto -- the target is in the store by definition, and a remote one
 * would put an archive fetch in front of every keypress.
 *
 * The "Server" leg asks the archive too, where `mam fulltext_supported` says
 * it can; off by default, since the store already holds every OMEMO message,
 * which the server has only as ciphertext. Only a first page may be `both`:
 * tacky skips its remote half the moment a cursor is passed. With the
 * account not connected the search is the store's alone and the toggle is
 * not shown: the archive's half would wait for the network.
 */

export const SEARCH_PAGE = 30;
export const DEBOUNCE_MS = 250;

let tagSeq = 0;

export interface SearchState {
    open: boolean;
    query: string;
    /** Whether searches also ask the archive. */
    server: boolean;
    /** Whether the archive can search at all, so the toggle is shown. */
    remoteAvailable: boolean;
    /** Whether the chat's account is connected; the toggle is shown only then. */
    online: boolean;
    hits: Message[];
    /** The hit the feed is showing; -1 before the first lands. */
    hitIndex: number;
    complete: boolean;
    searching: boolean;
    /** A search has been run for the current query. */
    searched: boolean;
    failed: boolean;
    /** Bumped by every `open`, so a bar already up takes the caret again. */
    focus: number;
}

const CLOSED: SearchState = {
    open: false,
    query: '',
    server: false,
    remoteAvailable: false,
    online: false,
    hits: [],
    hitIndex: -1,
    complete: false,
    searching: false,
    searched: false,
    failed: false,
    focus: 0,
};

export class ChatSearch extends Stateful<SearchState> {
    #store: Store;
    /** Unique per page: tacky keys cancellation by tag alone. */
    #tag = `another_js/search/${++tagSeq}`;
    #gen = 0;
    /** The `fulltext_supported` read out, so a closed bar ignores its answer. */
    #capsGen = 0;
    #cursor = 0;
    /** The query the rows answer, which paging repeats. */
    #matched = '';
    /** A step is waiting for the page that will hold its hit. */
    #pending = false;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #chat = '';

    constructor(store: Store) {
        super(CLOSED);
        this.#store = store;
        this.#chat = store.state.openChat;
        store.subscribe((s) => {
            if (s.openChat !== this.#chat) {
                this.#chat = s.openChat;
                this.close();
                return;
            }
            if (!this.state.open) return;
            const online = this.#online();
            if (online === this.state.online) return;
            this.patch({ online });
            // An answer asked while offline may have timed out unanswered.
            if (online && !this.state.remoteAvailable) this.#askRemote();
        });
    }

    #online(): boolean {
        const { activeAccount: acc, connState } = this.#store.state;
        return !!acc && connState[acc] === 'connected';
    }

    /** Open the bar on the open chat and ask whether its archive can search. */
    open(): void {
        const { activeAccount: acc, openChat: chat } = this.#store.state;
        if (!acc || !chat) return;
        const focus = this.state.focus + 1;
        if (this.state.open) {
            this.patch({ focus });
            return;
        }
        this.patch({ ...CLOSED, open: true, server: this.state.server, online: this.#online(), focus });
        this.#askRemote();
    }

    /** Ask whether the chat's archive can search, for the toggle. */
    #askRemote(): void {
        const { activeAccount: acc, openChat: chat } = this.#store.state;
        if (!acc || !chat) return;
        const asked = ++this.#capsGen;
        this.#store.api.mamFulltextSupported(acc, chat).then(
            (yes) => {
                if (asked === this.#capsGen && this.state.open) this.patch({ remoteAvailable: !!yes });
            },
            () => undefined,
        );
    }

    /** Close the bar; true when there was one to close (Esc's answer). */
    close(): boolean {
        if (!this.state.open) return false;
        ++this.#capsGen;
        this.#drop();
        this.patch({ ...CLOSED, server: this.state.server, focus: this.state.focus });
        return true;
    }

    /** What is typed: searched after a pause, and an empty box drops the hits. */
    setQuery(query: string): void {
        this.patch({ query });
        clearTimeout(this.#timer);
        if (!query) {
            this.#drop();
            this.patch({ hits: [], hitIndex: -1, searched: false, complete: false, failed: false });
            return;
        }
        this.#timer = setTimeout(() => this.run(), DEBOUNCE_MS);
    }

    toggleServer(): void {
        this.patch({ server: !this.state.server });
        if (this.state.query) this.run();
    }

    /** Search now, for the query in the box; the first hit to land is shown. */
    run(): void {
        clearTimeout(this.#timer);
        this.#timer = undefined;
        const q = this.state.query;
        if (!q) return;
        this.#cancel();
        this.#matched = q;
        this.#cursor = 0;
        this.#pending = true;
        this.patch({ hitIndex: -1, searched: true, complete: false, failed: false });
        this.#issue(false);
    }

    /** One further from the tail: down the list, paging past its end. */
    older(): void {
        const s = this.state;
        if (s.hitIndex + 1 < s.hits.length) {
            this.#show(s.hitIndex + 1);
            return;
        }
        if (!s.complete && !s.searching && this.#cursor) {
            this.#pending = true;
            this.#issue(true);
        }
    }

    newer(): void {
        if (this.state.hitIndex > 0) this.#show(this.state.hitIndex - 1);
    }

    /**
     * Enter in the box: older, Shift+Enter newer. Pressed before the pause
     * has elapsed, or on a query nothing has answered yet, it searches
     * instead, so a press is never swallowed (`stepFromKey`).
     */
    step(shift: boolean): void {
        if (this.#timer !== undefined || (this.state.query && !this.state.searched)) {
            this.run();
        } else if (shift) this.newer();
        else this.older();
    }

    get hasOlder(): boolean {
        const s = this.state;
        return s.hitIndex + 1 < s.hits.length || !s.complete;
    }

    get hasNewer(): boolean {
        return this.state.hitIndex > 0;
    }

    // -- the requests ----------------------------------------------------

    #issue(append: boolean): void {
        const { activeAccount: acc, openChat: chat } = this.#store.state;
        if (!acc || !chat) return;
        const remote = !append && this.state.server && this.state.remoteAvailable && this.#online();
        const gen = ++this.#gen;
        this.patch({ searching: true });
        this.#store.api
            .messageSearch(acc, {
                chat,
                query: this.#matched,
                limit: SEARCH_PAGE,
                tag: this.#tag,
                source: remote ? 'both' : 'local',
                ...(append ? { before: this.#cursor } : {}),
            })
            .then(
                (page) => {
                    if (gen === this.#gen) this.#landed(page, append);
                },
                (err: unknown) => {
                    if (gen !== this.#gen) return;
                    this.#failed(append);
                    if (notSaved(err)) this.#store.ui.toast(reason(err), 5000);
                },
            );
    }

    /** A page that came back; a search that failed rejects instead (`#failed`). */
    #landed(page: SearchPage, append: boolean): void {
        const rows = page?.messages ?? [];
        const hits = append ? [...this.state.hits, ...rows] : rows;
        this.#cursor = Number(page?.last) || 0;
        this.patch({
            hits,
            searching: false,
            failed: false,
            complete: wireBool(page?.complete) || this.#cursor === 0,
        });
        // Whatever was waiting for a hit to exist takes the next one along.
        if (this.#pending && hits.length > this.state.hitIndex + 1) {
            this.#pending = false;
            this.#show(this.state.hitIndex + 1);
        }
    }

    #failed(append: boolean): void {
        this.#pending = false;
        this.patch({
            searching: false,
            failed: true,
            complete: true,
            ...(append ? {} : { hits: [] }),
        });
    }

    #show(i: number): void {
        const hit = this.state.hits[i];
        if (!hit) return;
        this.patch({ hitIndex: i });
        const matches: TextRange[] = hit.content?.matches ?? [];
        this.#store.history.highlightMatches(keyOf(hit), matches);
        this.#store.history.gotoTimestamp(hit.timestamp, 'local');
    }

    #cancel(): void {
        const acc = this.#store.state.activeAccount;
        if (this.state.searching && acc) this.#store.api.messageCancel(acc, this.#tag);
        ++this.#gen;
        if (this.state.searching) this.patch({ searching: false });
    }

    /** The hits and the marks they put on the feed go together. */
    #drop(): void {
        clearTimeout(this.#timer);
        this.#timer = undefined;
        this.#pending = false;
        this.#cancel();
        this.#store.history.highlightMatches('', []);
    }

}

/** The store's one `ChatSearch`. */
export function chatSearch(store: Store): ChatSearch {
    return store.feature('chat-search', (s) => new ChatSearch(s));
}
