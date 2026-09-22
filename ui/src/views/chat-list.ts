import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { messagePreview, type ChatEntry } from '../protocol/model.js';
import { shortJid, stamp } from './format.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';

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

            .search {
                width: 100%;
                padding: 8px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
                overflow-y: auto;
                flex: 1;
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

    @state() private filter = '';

    override render() {
        const rows = this.#filtered();
        return html`
            <header>
                <label class="sr-only" for="chat-filter">Filter conversations</label>
                <input
                    id="chat-filter"
                    class="search"
                    type="search"
                    placeholder="Search conversations"
                    .value=${this.filter}
                    @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                />
            </header>
            ${rows.length
                ? html`<ul>
                      ${rows.map((c) => this.#row(c))}
                  </ul>`
                : html`<p class="empty">${this.chats.length ? 'Nothing matches.' : 'No conversations yet.'}</p>`}
        `;
    }

    #row(c: ChatEntry) {
        const name = c.name || shortJid(c.jid);
        const preview = c.last_message ? messagePreview(c.last_message, c.groupchat) : '';
        return html`<li aria-current=${c.jid === this.selected ? 'true' : 'false'}>
            <button
                @click=${() => this.#open(c.jid)}
                @contextmenu=${(e: MouseEvent) => {
                    e.preventDefault();
                    this.dispatchEvent(
                        new CustomEvent('row-menu', {
                            detail: { jid: c.jid, x: e.clientX, y: e.clientY },
                            bubbles: true,
                            composed: true,
                        }),
                    );
                }}
            >
                <aim-avatar .acc=${this.acc} .jid=${c.jid} .name=${name} ?room=${c.groupchat}></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="preview">${preview || c.jid}</span>
                </span>
                <span class="side">
                    <span class="when">${stamp(c.last_activity)}</span>
                    ${c.unread
                        ? html`<span class="badge ${c.unread_mentions ? 'badge--mention' : ''}"
                              >${c.unread > 99 ? '99+' : c.unread}</span
                          >`
                        : nothing}
                </span>
            </button>
        </li>`;
    }

    #filtered(): ChatEntry[] {
        const q = this.filter.trim().toLowerCase();
        if (!q) return this.chats;
        return this.chats.filter(
            (c) => (c.name ?? '').toLowerCase().includes(q) || c.jid.toLowerCase().includes(q),
        );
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
