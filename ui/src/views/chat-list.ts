import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { messagePreview, type ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { byPin, chatActions, roomStatusLine } from '../state/chat-actions.js';
import { accountsState, stateText, stateTone } from '../state/accounts.js';
import { voiceOf, voiceRowText } from '../state/group-calls.js';
import { shortJid, stamp } from './format.js';
import { t } from '../i18n/index.js';
import { isSecretChat, resourceOf, rowTone } from '../state/secret-chats.js';
import { isSelfChat } from '../state/self-chat.js';
import { blocking } from '../state/blocking.js';
import { drafts } from '../state/drafts.js';
import { isMuted } from '../state/mute.js';
import { mutedMark } from './quiet-actions.js';
import { icon } from './icon.js';
import { openMenu } from './menus.js';
import { chatRowStyles } from './chat-row-styles.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './requests-card.js';
import './message-hits.js';
import './chat-picker.js';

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
        chatRowStyles,
        css`
            :host {
                position: relative;
                display: flex;
                flex-direction: column;
                width: var(--list-width);
                flex: 0 0 auto;
                background: var(--surface);
                border-right: var(--hairline-width) solid var(--hairline);
                min-height: 0;
            }

            header {
                padding: 8px var(--list-gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            /* The account being shown, with its connection as a dot
               (ConversationsPage.qml's header badge), "Chats" beside it,
               and the compose button at the far end. */
            .title {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 8px;
            }

            .badge-btn {
                position: relative;
                display: grid;
                place-items: center;
                width: 36px;
                height: 36px;
                border-radius: 50%;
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
                font-size: 17px;
                line-height: 1.2;
            }

            .heading span {
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                line-height: 1.3;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* The search box: one slim pill with the glass leading the text. */
            .search-box {
                display: flex;
                align-items: center;
                gap: 8px;
                height: 32px;
                padding: 0 10px;
                border-radius: 16px;
                background: var(--field);
                color: var(--text-dim);
            }

            .search-box:focus-within {
                box-shadow: 0 0 0 2px var(--accent);
            }

            .search {
                flex: 1;
                min-width: 0;
                padding: 0;
                border: 0;
                background: transparent;
                color: var(--text-primary);
                font: inherit;
                outline: none;
            }

            .search::-webkit-search-cancel-button {
                cursor: pointer;
            }

            /* One scroller for the requests, the rows and the message hits,
               so one flick carries them all (ConversationsPage.qml's
               header and footer). */
            .scroll {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                overflow-x: hidden;
                padding: 4px 0;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            /* The rows themselves are chat-row-styles.ts, shared with the
               message hits under them; the open chat's tint is this list's
               alone. */
            li[aria-current='true'] button.row,
            li[aria-current='true'] button.row:hover {
                background: var(--selection);
            }

            .empty {
                padding: 24px var(--list-gutter);
                color: var(--text-dim);
                text-align: center;
            }

            /* New chat as a floating button where the list is the whole
               screen (the shell's one-pane width), over the scroller's
               corner; the header's pencil does the same on a desk. */
            .fab {
                display: none;
                position: absolute;
                right: 16px;
                bottom: 16px;
                width: 52px;
                height: 52px;
                border-radius: 50%;
                background: var(--accent);
                color: var(--text-on-accent);
                box-shadow: var(--shadow-sheet);
                place-items: center;
                z-index: 2;
            }

            .fab:hover {
                background: var(--accent-deep);
            }

            @media (max-width: 720px) {
                .fab {
                    display: grid;
                }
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
        // The block list is loaded once the list draws for an account (NOTIFY.md §4).
        if ((changed.has('store') || changed.has('acc')) && this.store && this.acc) blocking(this.store).ensure(this.acc);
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
     * "Chats", the account, its badge, and the pencil that starts a chat. On
     * a phone, where the rail may be out of view, the dot is the only
     * standing sign of a dropped connection; a click opens the account's
     * menu, as the rail's badge does.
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
                <span class="sr-only">${t('Accounts')}</span>
            </button>
            <span class="heading"><strong>${t('Chats')}</strong><span>${acc}</span></span>
            <button class="icon-btn compose" title=${t('New chat')} @click=${this.#newChat}>
                ${icon('edit')}<span class="sr-only">${t('New chat')}</span>
            </button>
        </div>`;
    }

    /**
     * New chat: the picker in its new-chat mode (`chat-picker.ts`), the same
     * sheet the app menu's "New chat…" opens; a shell without a store hears
     * `new-chat` instead.
     */
    #newChat = () => {
        if (this.store) this.store.ui.open('new-chat', { acc: this.acc });
        else this.dispatchEvent(new CustomEvent('new-chat', { detail: { acc: this.acc }, bubbles: true, composed: true }));
    };

    override render() {
        const rows = this.#filtered();
        return html`
            <header>
                ${this.acc ? this.#title() : nothing}
                <label class="sr-only" for="chat-filter">${t('Filter conversations')}</label>
                <div class="search-box">
                    ${icon('search', 18)}
                    <input
                        id="chat-filter"
                        class="search"
                        type="search"
                        placeholder=${t('Search')}
                        .value=${this.filter}
                        @input=${(e: Event) => this.#setFilter((e.target as HTMLInputElement).value)}
                        @keydown=${this.#filterKey}
                    />
                </div>
            </header>
            <div class="scroll">
                ${this.store ? html`<aim-requests-card .store=${this.store} .acc=${this.acc}></aim-requests-card>` : nothing}
                ${rows.length
                    ? html`${this.store && this.filter ? html`<div class="section">${t('Chats')}</div>` : nothing}
                          <ul>
                              ${rows.map((c) => this.#row(c))}
                          </ul>`
                    : this.store && this.filter
                      ? nothing
                      : html`<p class="empty">${this.chats.length ? t('Nothing matches.') : t('No conversations yet.')}</p>`}
                ${this.store
                    ? html`<aim-message-hits
                          .store=${this.store}
                          .acc=${this.acc}
                          .query=${this.filter}
                          .chatMatches=${rows.length}
                      ></aim-message-hits>`
                    : nothing}
            </div>
            ${this.acc
                ? html`<button class="fab" title=${t('New chat')} @click=${this.#newChat}>
                      ${icon('edit', 24)}<span class="sr-only">${t('New chat')}</span>
                  </button>`
                : nothing}
        `;
    }

    #row(c: ChatEntry) {
        const self = isSelfChat(c, this.acc);
        const name = self ? t('Saved messages') : c.name || shortJid(c.jid);
        const preview = c.last_message ? messagePreview(c.last_message, c.groupchat) : '';
        // A draft outranks the last message in the preview (NOTIFY.md §3): the
        // local words first, else what another device published.
        const draftText = this.store ? drafts(this.store).get(this.acc, c.jid).text || c.draft || '' : c.draft || '';
        const draft = draftText && c.jid !== this.selected ? draftText.split('\n')[0] : '';
        const blocked = this.store && !c.groupchat ? blocking(this.store).isBlocked(this.acc, c.jid) : false;
        const muted = isMuted(c);
        const tone = isSecretChat(c) ? `name--${rowTone(c)}` : c.groupchat && c.room_state ? `name--${c.room_state}` : '';
        // "N in voice" with the speaker, or a quiet voice channel's kind (GROUPCALLS.md §2.4).
        const voice = c.groupchat ? voiceRowText(voiceOf(c).count, voiceOf(c).kind) : '';
        return html`<li aria-current=${c.jid === this.selected ? 'true' : 'false'}>
            <button
                class="row"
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
                <aim-avatar .acc=${this.acc} .jid=${c.jid} .name=${name} ?room=${c.groupchat} .mark=${self ? 'bookmark' : ''}></aim-avatar>
                <span class="who">
                    <span class="line">
                        <span class="title">
                            <span class="name ${tone}">${name}</span>
                            ${c.kind === 'muc3' ? html`<span class="kind" title=${t('Channel')}>${icon('group', 11)}${t('Channel')}</span>` : nothing}
                            ${isSecretChat(c) ? html`<span class="kind kind--secret" title=${t('Secret chat')}>${icon('lock', 11)}${t('Secret')}</span>` : nothing}
                            ${blocked ? html`<span class="kind kind--blocked" title=${t('Blocked')}>${icon('block', 11)}${t('Blocked')}</span>` : nothing}
                        </span>
                        <span class="when">${stamp(c.last_activity)}</span>
                    </span>
                    <span class="line">
                        <span class="preview">
                            ${draft
                                ? html`<span class="draft">${t('Draft:')}</span> ${draft}`
                                : html`${voice ? html`<span class="voice">${icon('volumeUp', 12)}${voice}</span>` : nothing}${voice && preview ? ' · ' : ''}${voice && !preview ? '' : preview || (isSecretChat(c) ? resourceOf(c.jid) : c.jid)}`}
                        </span>
                        <span class="marks">
                            ${mutedMark(c)}
                            ${c.pinned ? html`<span class="pin" title=${t('Pinned')}>${icon('pushPin', 14)}</span>` : nothing}
                            ${c.unread
                                ? html`<span class="badge ${c.unread_mentions ? 'badge--mention' : ''} ${muted ? 'badge--muted' : ''}"
                                      >${c.unread > 99 ? '99+' : c.unread}</span
                                  >`
                                : nothing}
                        </span>
                    </span>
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
