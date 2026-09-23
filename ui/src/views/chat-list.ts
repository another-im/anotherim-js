import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { messagePreview, type ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { byPin, chatActions, roomStatusLine } from '../state/chat-actions.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { shortJid, stamp } from './format.js';
import { icon } from './icon.js';
import { openMenu } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './requests-card.js';
import './message-hits.js';

/** How long a finger has to stay down for the row menu (Qt's press-and-hold). */
const LONG_PRESS_MS = 500;

/**
 * The conversation list: the backend's `chatlist` rows, newest first, with the
 * unread count and a search box over the names.
 *
 * The rows are the backend's order, not ours -- `chatlist <Item>` republishes a
 * whole row whenever anything about it changes, so the list is re-sorted on
 * arrival rather than recomputed from messages. That includes an edit,
 * retraction or delivery mark on the newest message, which the row carries
 * whole as `last_message` and previews under the name; a chat with no history
 * shows its JID there instead.
 *
 * With a `store` it is the whole of `ConversationsPage.qml`'s list: the row
 * menu opens here (with the room's status line, which only the row knows),
 * the order follows the chosen sort, and a room's title is coloured by where
 * its join stands. Without one -- the view tests -- it is only the rows, and
 * a right-click is reported as `row-menu` for the shell to answer.
 */
@customElement('aim-chat-list')
export class AimChatList extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                width: var(--list-width);
                flex: 0 0 auto;
                background: var(--surface);
                border-right: var(--hairline-width) solid var(--hairline);
                min-height: 0;
            }

            header {
                padding: 10px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            /* The account being shown, with its connection as a dot:
               ConversationsPage.qml's header badge. */
            .title {
                display: flex;
                align-items: center;
                gap: 10px;
                margin-bottom: 10px;
            }

            .badge-btn {
                position: relative;
                display: grid;
                place-items: center;
                width: 38px;
                height: 38px;
                border-radius: 8px;
                flex: 0 0 auto;
            }

            .badge-btn:hover {
                background: var(--menu-hover);
            }

            .badge-btn .state {
                position: absolute;
                right: 1px;
                bottom: 1px;
                width: 11px;
                height: 11px;
                border-radius: 50%;
                border: 2px solid var(--surface);
                background: var(--text-dim);
            }

            .state--good {
                background: var(--positive) !important;
            }

            .state--busy {
                background: var(--warning) !important;
            }

            .state--bad {
                background: var(--negative) !important;
            }

            .heading {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            .heading strong {
                font-size: 18px;
                line-height: 1.2;
            }

            .heading span {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .search {
                width: 100%;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            /* One scroller for the requests, the rows and the message hits,
               so one flick carries them all (ConversationsPage.qml's
               header and footer). */
            .scroll {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                overflow-x: hidden;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            .section {
                padding: 10px var(--gutter) 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-weight: 600;
            }

            li button {
                display: flex;
                gap: 10px;
                width: 100%;
                padding: 9px var(--gutter);
                text-align: left;
                align-items: center;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            li button:hover {
                background: var(--menu-hover);
            }

            li[aria-current='true'] button {
                background: var(--selection);
            }

            /* Spans, so they sit inside a <button>; a block of their own is
               what lets the ellipsis below apply at all. */
            .who {
                flex: 1;
                min-width: 0;
                display: flex;
                flex-direction: column;
            }

            .name {
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The Tk list's room-state styling (ConversationsPage.qml
               titleColor): a failed join is an error, a room we were
               dropped from is warned about, one not joined is dimmed, and
               one on its way in is dimmed and italic. */
            .name--error {
                color: var(--negative);
            }

            .name--disconnected {
                color: var(--warning);
            }

            .name--idle,
            .name--joining {
                color: var(--text-dim);
            }

            .name--joining {
                font-style: italic;
            }

            .preview {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .side {
                display: flex;
                flex-direction: column;
                align-items: flex-end;
                gap: 3px;
                flex: 0 0 auto;
            }

            .when {
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
            }

            /* Says why the row sits above chats that spoke more recently. */
            .marks {
                display: flex;
                align-items: center;
                gap: 4px;
                color: var(--text-dim);
            }

            .badge {
                min-width: 18px;
                height: 18px;
                padding: 0 5px;
                border-radius: 9px;
                background: var(--accent);
                color: var(--text-on-accent);
                font-size: var(--font-size-tiny);
                font-weight: 700;
                display: grid;
                place-items: center;
            }

            .badge--mention {
                background: var(--negative);
            }

            .empty {
                padding: 24px var(--gutter);
                color: var(--text-dim);
                text-align: center;
            }
        `,
    ];

    @property({ attribute: false }) chats: ChatEntry[] = [];

    @property({ type: String }) selected = '';

    /** The account the rows belong to, for their pictures. */
    @property({ type: String }) acc = '';

    /** Optional: what the menu, the sort and the cards need. */
    @property({ attribute: false }) store: Store | null = null;

    @state() private filter = '';

    #unsubscribe: (() => void) | undefined;
    #press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | undefined;
    /** Set when a long press opened the menu, so the click that ends it opens no chat. */
    #swallowClick = false;
    #offAccounts: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) {
            this.#unsubscribe?.();
            this.#offAccounts?.();
            this.#unsubscribe = this.store ? chatActions(this.store).subscribe(() => this.requestUpdate()) : undefined;
            // The header's dot follows the account's connection.
            this.#offAccounts = this.store ? accountsState(this.store).subscribe(() => this.requestUpdate()) : undefined;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        this.#offAccounts?.();
        this.#offAccounts = undefined;
        this.#cancelPress();
    }

    /**
     * "Chats", the account, and its badge. On a phone, where the rail may be
     * out of view, the dot is the only standing sign of a dropped connection;
     * a click opens the account's menu, as the rail's badge does.
     */
    #title() {
        const acc = this.acc;
        const a = this.store ? accountsState(this.store) : null;
        const [state, enabled, known] = a ? [a.connState(acc), a.enabled(acc), a.known(acc)] : ['', true, false];
        const tone = stateTone(state, enabled, known);
        const words = stateText(state, enabled, known);
        return html`<div class="title">
            <button
                class="badge-btn"
                title=${`${acc} \u2014 ${words}`}
                @click=${(e: MouseEvent) => {
                    const r = (e.currentTarget as Element).getBoundingClientRect();
                    if (this.store) openMenu(this.store, 'account', { acc }, { x: r.left, y: r.bottom + 4 }, { title: acc, subtitle: words });
                }}
            >
                <aim-avatar style="--size:32px" .acc=${acc} .jid=${acc} .name=${shortJid(acc)}></aim-avatar>
                <span class="state state--${tone}"></span>
                <span class="sr-only">Accounts</span>
            </button>
            <span class="heading"><strong>Chats</strong><span>${acc}</span></span>
        </div>`;
    }

    override render() {
        const rows = this.#filtered();
        return html`
            <header>
                ${this.acc ? this.#title() : nothing}
                <label class="sr-only" for="chat-filter">Filter conversations</label>
                <input
                    id="chat-filter"
                    class="search"
                    type="search"
                    placeholder="Search conversations"
                    .value=${this.filter}
                    @input=${(e: Event) => this.#setFilter((e.target as HTMLInputElement).value)}
                    @keydown=${this.#filterKey}
                />
            </header>
            <div class="scroll">
                ${this.store ? html`<aim-requests-card .store=${this.store} .acc=${this.acc}></aim-requests-card>` : nothing}
                ${rows.length
                    ? html`${this.store && this.filter ? html`<div class="section">Chats</div>` : nothing}
                          <ul>
                              ${rows.map((c) => this.#row(c))}
                          </ul>`
                    : this.store && this.filter
                      ? nothing
                      : html`<p class="empty">${this.chats.length ? 'Nothing matches.' : 'No conversations yet.'}</p>`}
                ${this.store
                    ? html`<aim-message-hits
                          .store=${this.store}
                          .acc=${this.acc}
                          .query=${this.filter}
                          .chatMatches=${rows.length}
                      ></aim-message-hits>`
                    : nothing}
            </div>
        `;
    }

    #row(c: ChatEntry) {
        const name = c.name || shortJid(c.jid);
        const preview = c.last_message ? messagePreview(c.last_message, c.groupchat) : '';
        const tone = c.groupchat && c.room_state ? `name--${c.room_state}` : '';
        return html`<li aria-current=${c.jid === this.selected ? 'true' : 'false'}>
            <button
                @click=${() => {
                    if (this.#swallowClick) {
                        this.#swallowClick = false;
                        return;
                    }
                    this.#open(c.jid);
                }}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    this.#cancelPress();
                    this.#menu(c, e.clientX, e.clientY);
                }}
                @pointerdown=${(e: PointerEvent) => this.#pressStart(c, e)}
                @pointermove=${(e: PointerEvent) => this.#pressMove(e)}
                @pointerup=${() => this.#cancelPress()}
                @pointercancel=${() => this.#cancelPress()}
            >
                <aim-avatar .acc=${this.acc} .jid=${c.jid} .name=${name} ?room=${c.groupchat}></aim-avatar>
                <span class="who">
                    <span class="name ${tone}">${name}</span>
                    <span class="preview">${preview || c.jid}</span>
                </span>
                <span class="side">
                    <span class="marks">
                        ${c.pinned ? html`<span class="pin" title="Pinned">${icon('pushPin', 14)}</span>` : nothing}
                        <span class="when">${stamp(c.last_activity)}</span>
                    </span>
                    ${c.unread
                        ? html`<span class="badge ${c.unread_mentions ? 'badge--mention' : ''}"
                              >${c.unread > 99 ? '99+' : c.unread}</span
                          >`
                        : nothing}
                </span>
            </button>
        </li>`;
    }

    /**
     * With a store the rows are the controller's `visible`, so the keys that
     * step through the list (`state/keys.ts`) walk the same rows; without one
     * the list orders and narrows them itself.
     */
    #filtered(): ChatEntry[] {
        if (this.store) return chatActions(this.store).visible(this.chats);
        const q = this.filter.trim().toLowerCase();
        if (!q) return [...this.chats].sort(byPin);
        return [...this.chats]
            .sort(byPin)
            .filter((c) => (c.name ?? '').toLowerCase().includes(q) || c.jid.toLowerCase().includes(q));
    }

    #setFilter(text: string) {
        this.filter = text;
        if (this.store) chatActions(this.store).setFilter(text);
    }

    /** Esc empties the box before it does anything else (`ConversationsPage.qml`). */
    #filterKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || !this.filter) return;
        e.stopPropagation();
        e.preventDefault();
        this.#setFilter('');
    };

    /** The row menu, `ChatRowMenu.qml`: the room's status under its title. */
    #menu(c: ChatEntry, x: number, y: number) {
        if (!this.store) {
            this.dispatchEvent(
                new CustomEvent('row-menu', { detail: { jid: c.jid, x, y }, bubbles: true, composed: true }),
            );
            return;
        }
        const subtitle = roomStatusLine(c);
        openMenu(
            this.store,
            'chat-row',
            { acc: this.acc, chat: c },
            { x, y },
            { title: c.name || c.jid, ...(subtitle ? { subtitle } : {}) },
        );
    }

    /*
     * Long-press, for touch: a finger has no right button, so holding it on a
     * row is the other way in to the same menu (the Qt row's second
     * TapHandler). Only a touch starts one -- a mouse has its right button --
     * and moving the finger far enough to be a scroll calls it off.
     */
    #pressStart(c: ChatEntry, e: PointerEvent) {
        this.#cancelPress();
        if (e.pointerType !== 'touch') return;
        const { clientX: x, clientY: y } = e;
        const timer = setTimeout(() => {
            this.#press = undefined;
            this.#swallowClick = true;
            this.#menu(c, x, y);
        }, LONG_PRESS_MS);
        this.#press = { timer, x, y };
    }

    #pressMove(e: PointerEvent) {
        const p = this.#press;
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) this.#cancelPress();
    }

    #cancelPress() {
        if (this.#press) clearTimeout(this.#press.timer);
        this.#press = undefined;
    }

    #open(jid: string) {
        this.dispatchEvent(new CustomEvent('open-chat', { detail: { jid }, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-list': AimChatList;
    }
}
