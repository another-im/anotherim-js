import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { messageBody } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { MessageSearch, searchSnippet, type SearchHit, type SearchState } from '../state/message-search.js';
import { shortJid, stamp } from './format.js';
import { sharedStyles } from './shared-styles.js';

/** Long enough that a burst of typing is one search (`MessageHits.qml`). */
const DEBOUNCE_MS = 150;

/**
 * The message half of the list's search: `MessageHits.qml`, at the foot of
 * the conversation list so one scroll carries both halves.
 *
 * A hit is a pointer to a message, not chat content: clicking it opens the
 * chat. The jump to the message itself belongs to the chat page (see
 * `open`), which is where the Qt client does it too.
 */
@customElement('aim-message-hits')
export class AimMessageHits extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            /* Rows of the list's own scroller, and nothing at all while
               there is nothing to show. */
            :host {
                display: contents;
            }

            .section {
                padding: 10px var(--gutter) 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            button.hit {
                display: flex;
                flex-direction: column;
                gap: 2px;
                width: 100%;
                padding: 8px var(--gutter);
                text-align: left;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            button.hit:hover {
                background: var(--menu-hover);
            }

            .top {
                display: flex;
                gap: 6px;
                align-items: baseline;
                width: 100%;
                min-width: 0;
            }

            .who {
                flex: 0 1 auto;
                max-width: 50%;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .chat {
                flex: 1 1 auto;
                min-width: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .when {
                flex: 0 0 auto;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            .snippet {
                display: block;
                width: 100%;
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .snippet b {
                color: var(--accent-deep);
            }

            .status {
                padding: 14px var(--gutter);
                color: var(--text-dim);
                text-align: center;
                font-size: var(--font-size-small);
            }

            .more {
                display: flex;
                justify-content: center;
                padding: 10px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) query = '';

    /** How many chats the same query matched by name, which words the empty answer. */
    @property({ type: Number }) chatMatches = 0;

    @state() private result!: SearchState;

    #search: MessageSearch | undefined;
    #unsubscribe: (() => void) | undefined;
    #timer: ReturnType<typeof setTimeout> | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#search = new MessageSearch(this.store.backend);
        this.result = this.#search.state;
        this.#unsubscribe = this.#search.subscribe((s) => (this.result = s));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        clearTimeout(this.#timer);
        this.#search?.cancel();
        this.#unsubscribe?.();
    }

    /** The controller, for tests. */
    get search(): MessageSearch | undefined {
        return this.#search;
    }

    override willUpdate(changed: Map<string, unknown>) {
        if (!changed.has('query') && !changed.has('acc')) return;
        clearTimeout(this.#timer);
        const q = this.query.trim();
        // Emptying the box ends the search rather than searching for nothing.
        if (!q) {
            this.#search?.clear();
            return;
        }
        this.#timer = setTimeout(() => this.#search?.search(this.acc, q), DEBOUNCE_MS);
    }

    override render() {
        const r = this.result;
        if (!this.query.trim()) return nothing;
        return html`
            ${r.hits.length ? html`<div class="section">Messages</div>` : nothing}
            ${r.hits.map((h) => this.#hit(h))}
            ${!r.hits.length && this.#status(r) ? html`<p class="status">${this.#status(r)}</p>` : nothing}
            ${r.hits.length && !r.complete
                ? html`<div class="more">
                      <button class="btn btn--quiet load-more" ?disabled=${r.searching} @click=${() => this.#search?.loadMore()}>
                          ${r.searching ? 'Searching…' : 'Load more'}
                      </button>
                  </div>`
                : nothing}
        `;
    }

    /** One line for every state the rows cannot show, silent before the first search. */
    #status(r: SearchState): string {
        if (r.searching) return 'Searching messages…';
        if (r.failed) return 'The message search failed.';
        if (r.searched) return this.chatMatches > 0 ? 'No messages match.' : `Nothing matches “${this.query.trim()}”.`;
        return '';
    }

    #hit(h: SearchHit) {
        const runs = searchSnippet(messageBody(h), h.content?.matches ?? []);
        return html`<button class="hit" @click=${() => void this.#open(h)}>
            <span class="top">
                <span class="who">${this.#author(h)}</span>
                <span class="chat">${this.#chatLabel(h.chat_jid)}</span>
                <span class="when">${stamp(h.timestamp)}</span>
            </span>
            <span class="snippet">${runs.map((r) => (r.bold ? html`<b>${r.text}</b>` : r.text))}</span>
        </button>`;
    }

    /**
     * Who said it. "You" for our own; a room's occupant by the nick after the
     * slash; a 1:1 peer by the chat's own name. Qt asks `author get` per
     * result chat for the resolver's names; this makes do with what the row
     * and the list already know.
     */
    #author(h: SearchHit): string {
        if (h.is_outgoing || h.from_jid === this.acc) return 'You';
        const from = h.from_jid ?? '';
        const slash = from.indexOf('/');
        const chat = this.#chat(h.chat_jid);
        if (slash >= 0 || chat?.groupchat) return h.nick || from.slice(slash + 1) || from;
        return chat?.name || h.nick || from || h.chat_jid;
    }

    /** The list's name for the chat a hit came from; the rest show as their JID. */
    #chatLabel(jid: string): string {
        return this.#chat(jid)?.name || shortJid(jid) || jid;
    }

    /** The list row a hit's chat is: the same JID, or the room's `?join` form of it. */
    #chat(jid: string) {
        const chats = this.store.state.chats;
        return chats.find((c) => c.jid === jid) ?? chats.find((c) => c.jid === `${jid}?join`);
    }

    /**
     * Open the hit's chat. Jumping to the message inside it, with the matched
     * characters marked, is the chat page's (`ChatPage.qml` `jumpTo`), which
     * is handed nothing from here yet.
     */
    /**
     * Open the hit's chat and land on the message with its match marked, as
     * `ChatPage.jumpTo` does for a hit from the list: the same two calls the
     * in-chat search makes (state/chat-search.ts), once the chat's first page
     * is in so the jump replaces it rather than racing it.
     */
    async #open(h: SearchHit) {
        await this.store.openChat(this.#chat(h.chat_jid)?.jid ?? h.chat_jid);
        this.store.history.highlightMatches(h.timestamp, h.content?.matches ?? []);
        this.store.history.gotoTimestamp(h.timestamp, 'local');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-hits': AimMessageHits;
    }
}
