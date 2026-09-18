import { LitElement, css, html } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import type { ChatEntry, Message } from '../protocol/model.js';
import { asDate, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import './avatar.js';
import './composer.js';
import './message-row.js';

/**
 * One conversation: a header, the messages, the composer.
 *
 * Scroll behaviour is the part worth care. The view sticks to the bottom only
 * while the reader is already there, so a message arriving while they are
 * reading history does not yank the viewport; that check has to happen
 * *before* the DOM updates, which is what `willUpdate` is for.
 */
@customElement('aim-chat-view')
export class AimChatView extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: flex;
                flex-direction: column;
                flex: 1;
                min-width: 0;
                min-height: 0;
                background:
                    linear-gradient(var(--background), var(--background2));
            }

            header {
                display: flex;
                gap: 10px;
                align-items: center;
                padding: 8px var(--gutter);
                background: var(--surface);
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .who {
                flex: 1;
                min-width: 0;
            }

            .name {
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .subject {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .scroll {
                flex: 1;
                overflow-y: auto;
                padding: 10px 0;
                min-height: 0;
            }

            .daybreak {
                display: flex;
                justify-content: center;
                margin: 10px 0 6px;
            }

            .daybreak span {
                padding: 2px 10px;
                border-radius: 10px;
                background: var(--surface);
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                box-shadow: var(--shadow-raised);
            }

            .blank {
                display: grid;
                place-items: center;
                flex: 1;
                color: var(--text-dim);
                padding: var(--gutter);
                text-align: center;
            }

            .icon {
                width: 34px;
                height: 34px;
                border-radius: var(--radius-control);
            }

            .icon:hover {
                background: var(--menu-hover);
            }
        `,
    ];

    @property({ attribute: false }) chat: ChatEntry | null = null;

    @property({ attribute: false }) messages: Message[] = [];

    @query('.scroll') private scroller?: HTMLElement;

    /** Whether the reader was at the bottom when this update began. */
    #wasAtBottom = true;

    /** The chat the last render drew, so a switch can jump rather than glide. */
    #drawnJid = '';

    override willUpdate() {
        const el = this.scroller;
        this.#wasAtBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    }

    override updated() {
        const el = this.scroller;
        if (!el) return;
        const switched = this.chat?.jid !== this.#drawnJid;
        this.#drawnJid = this.chat?.jid ?? '';
        if (switched) {
            el.scrollTop = el.scrollHeight;
        } else if (this.#wasAtBottom) {
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
        }
    }

    override render() {
        if (!this.chat) {
            return html`<div class="blank"><p>Pick a conversation to start reading.</p></div>`;
        }
        const name = this.chat.name || shortJid(this.chat.jid);
        return html`
            <header>
                <aim-avatar .jid=${this.chat.jid} .name=${name} ?room=${this.chat.groupchat}></aim-avatar>
                <span class="who">
                    <div class="name">${name}</div>
                    <div class="subject">${this.chat.jid}</div>
                </span>
                <button class="icon" title="Conversation details" @click=${this.#details}>
                    <span aria-hidden="true">ℹ</span><span class="sr-only">Details</span>
                </button>
            </header>
            <div class="scroll">${this.#body()}</div>
            <aim-composer
                .placeholder=${`Message ${name}`}
                @compose=${(e: CustomEvent<{ body: string }>) => this.#send(e.detail.body)}
            ></aim-composer>
        `;
    }

    #body() {
        if (!this.messages.length) return html`<p class="blank">No messages here yet.</p>`;
        const out = [];
        let lastDay = '';
        for (const m of this.messages) {
            const day = asDate(m.timestamp).toDateString();
            if (day !== lastDay) {
                lastDay = day;
                out.push(html`<div class="daybreak"><span>${dayLabel(m.timestamp)}</span></div>`);
            }
            out.push(
                html`<aim-message-row .message=${m} ?showNick=${this.chat?.groupchat ?? false}></aim-message-row>`,
            );
        }
        return out;
    }

    #send(body: string) {
        this.dispatchEvent(new CustomEvent('send-message', { detail: { body }, bubbles: true, composed: true }));
    }

    #details() {
        this.dispatchEvent(new CustomEvent('show-details', { bubbles: true, composed: true }));
    }
}

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

function dayLabel(ts: number): string {
    const d = asDate(ts);
    const then = d.toDateString();
    const now = new Date();
    if (then === now.toDateString()) return 'Today';
    now.setDate(now.getDate() - 1);
    if (then === now.toDateString()) return 'Yesterday';
    return dayFormat.format(d);
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-chat-view': AimChatView;
    }
}
