import { keyOf } from '../protocol/message-key.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { messageBody } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { MessageSearch, searchSnippet, type SearchHit, type SearchState } from '../state/message-search.js';
import { chatRowStyles } from './chat-row-styles.js';
import { shortJid, stamp } from './format.js';
import { listRow } from './jid.js';
import { sharedStyles } from './shared-styles.js';
import { t } from '../i18n/index.js';
import './avatar.js';
import { hinted, NO_HINT, strangerHint } from '../state/stranger-name.js';
import { addressStyles, addressTag, strangerGlyph } from './address-tag.js';

/** Long enough that a burst of typing is one search (`MessageHits.qml`). */
const DEBOUNCE_MS = 150;

/**
 * The message half of the list's search: `MessageHits.qml`, at the foot of
 * the conversation list so one scroll carries both halves.
 *
 * A hit is drawn as the chat it came from -- the chat list's own row
 * (chat-row-styles.ts), with the message where the newest-message preview
 * would be and the matched words marked -- so the two halves of the search
 * read as one list rather than a list with a different list under it.
 *
 * A hit is a pointer to a message, not chat content: clicking it opens the
 * chat and jumps to the message (see `open`), as `ChatPage.qml`'s `jumpTo`
 * does for the Qt client.
 */
@customElement('aim-message-hits')
export class AimMessageHits extends LitElement {
    static override styles = [
        sharedStyles,
        chatRowStyles,
        addressStyles,
        css`
            /* Rows of the list's own scroller, and nothing at all while
               there is nothing to show. */
            :host {
                display: contents;
            }

            .status {
                padding: 14px var(--list-gutter);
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
            ${r.hits.length ? html`<div class="section">${t('Messages')}</div>` : nothing}
            ${r.hits.map((h) => this.#hit(h))}
            ${!r.hits.length && this.#status(r) ? html`<p class="status">${this.#status(r)}</p>` : nothing}
            ${r.hits.length && !r.complete
                ? html`<div class="more">
                      <button class="btn btn--quiet load-more" ?disabled=${r.searching} @click=${() => this.#search?.loadMore()}>
                          ${r.searching ? t('Searching…') : t('Load more')}
                      </button>
                  </div>`
                : nothing}
        `;
    }

    /** One line for every state the rows cannot show, silent before the first search. */
    #status(r: SearchState): string {
        if (r.searching) return t('Searching messages…');
        if (r.failed) return t('The message search failed.');
        if (r.searched) {
            return this.chatMatches > 0 ? t('No messages match.') : t('Nothing matches “{query}”.', { query: this.query.trim() });
        }
        return '';
    }

    #hit(h: SearchHit) {
        const runs = searchSnippet(messageBody(h), h.content?.matches ?? []);
        const chat = this.#chat(h.chat_jid);
        const name = this.#chatLabel(h.chat_jid);
        const who = this.#author(h);
        // A stranger's chosen name with their address beside it, as the chat list has it.
        const hint = chat ? strangerHint(this.store, this.acc, chat) : NO_HINT;
        return html`<button class="row hit" @click=${() => void this.#open(h)}>
            <aim-avatar .acc=${this.acc} .jid=${chat?.jid ?? h.chat_jid} .name=${name} ?room=${this.#isRoom(h)}></aim-avatar>
            <span class="who">
                <span class="line">
                    <span class="title">${strangerGlyph(hint)}<span class="name ${hinted(hint) ? 'name--stranger' : ''}">${name}</span>${addressTag(hint.address)}</span>
                    <span class="when">${stamp(h.timestamp)}</span>
                </span>
                <span class="line">
                    <span class="preview"
                        >${who ? `${who}: ` : ''}${runs.map((r) => (r.bold ? html`<b>${r.text}</b>` : r.text))}</span
                    >
                </span>
            </span>
        </button>`;
    }

    /**
     * The chat list's preview rule (`messagePreview`) over a hit: our own
     * messages say "Me:" as the chat list does, a room's the nick after the slash, and a 1:1
     * peer's nothing, since the row is already named after them.
     */
    #author(h: SearchHit): string {
        if (h.is_outgoing || h.from_jid === this.acc) return t('Me');
        if (!this.#isRoom(h)) return '';
        const from = h.from_jid ?? '';
        const slash = from.indexOf('/');
        return h.nick || (slash >= 0 ? from.slice(slash + 1) : '');
    }

    /**
     * A room the list knows is one by its entry; one it does not is one by
     * the `?join` a room's chat JID carries. The sender's resource says
     * nothing: a peer's full JID and an occupant's look the same.
     */
    #isRoom(h: SearchHit): boolean {
        const chat = this.#chat(h.chat_jid);
        return chat ? chat.groupchat : h.chat_jid.endsWith('?join');
    }

    /** The list's name for the chat a hit came from; the rest show as their JID. */
    #chatLabel(jid: string): string {
        return this.#chat(jid)?.name || shortJid(jid) || jid;
    }

    /**
     * The list row a hit's chat is: the same JID, or the room's `?join` form
     * of it, on the account searched -- the list holds every account's rows.
     */
    #chat(jid: string) {
        return listRow(this.store.state.chats, this.acc, jid);
    }

    /**
     * Open the hit's chat and land on the message with its match marked, as
     * `ChatPage.jumpTo` does for a hit from the list: the same two calls the
     * in-chat search makes (state/chat-search.ts), once the chat's first page
     * is in so the jump replaces it rather than racing it.
     */
    async #open(h: SearchHit) {
        await this.store.openChat(this.#chat(h.chat_jid)?.jid ?? h.chat_jid, this.acc || undefined);
        this.store.history.highlightMatches(keyOf(h), h.content?.matches ?? []);
        this.store.history.gotoTimestamp(h.timestamp, 'local');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-hits': AimMessageHits;
    }
}
