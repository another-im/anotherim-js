import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import type { ChatEntry, Message, Transfer } from '../protocol/model.js';
import type { Call } from '../state/calls.js';
import type { PendingUpload } from '../state/uploads.js';
import { asDate, shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './call-card.js';
import './call-log-row.js';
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

    /** The account the chat belongs to. */
    @property({ type: String }) acc = '';

    @property({ attribute: false }) messages: Message[] = [];

    /** What has happened to each attachment, keyed by its url. */
    @property({ attribute: false }) transfers: Record<string, Transfer> = {};

    /** Files going up in this chat, drawn after the history they will join. */
    @property({ attribute: false }) uploads: PendingUpload[] = [];

    /** The call with this chat's contact, if there is one; drawn under the header. */
    @property({ attribute: false }) call: Call | null = null;

    /** Whether a video call may be offered: only where the page owns the media. */
    @property({ type: Boolean }) videoCalls = false;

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
                <aim-avatar .acc=${this.acc} .jid=${this.chat.jid} .name=${name} ?room=${this.chat.groupchat}></aim-avatar>
                <span class="who">
                    <div class="name">${name}</div>
                    <div class="subject">${this.chat.jid}</div>
                </span>
                ${this.#callButtons()}
                <button class="icon" title="Conversation details" @click=${this.#details}>
                    ${icon('moreHoriz')}<span class="sr-only">Details</span>
                </button>
            </header>
            ${this.call
                ? html`<aim-call-card
                      .acc=${this.acc}
                      .peer=${this.call.peer}
                      .callState=${this.call.state}
                      .direction=${this.call.direction}
                      ?muted=${this.call.muted}
                      ?video=${this.call.video}
                      ?cameraOff=${this.call.cameraOff}
                      .remoteStream=${this.call.remoteStream}
                      .localStream=${this.call.localStream}
                      .startedAt=${this.call.startedAt}
                      .endedReason=${this.call.endedReason}
                      .warning=${this.call.warning}
                      .encryption=${this.call.encryption}
                      .trust=${this.call.trust}
                      @call-action=${(e: CustomEvent<{ action: string }>) => this.#callAction(e, e.detail.action)}
                      @dismiss-call=${(e: Event) => this.#callAction(e, 'dismiss')}
                  ></aim-call-card>`
                : nothing}
            <div class="scroll">${this.#body()}</div>
            <aim-composer
                .placeholder=${`Message ${name}`}
                @compose=${(e: CustomEvent<{ body: string }>) => this.#send(e.detail.body)}
                @attach=${(e: CustomEvent<{ files: File[] }>) => this.#attach(e.detail.files)}
            ></aim-composer>
        `;
    }

    #body() {
        const uploading = this.uploads.filter((u) => u.chat === this.chat?.jid);
        if (!this.messages.length && !uploading.length) {
            return html`<p class="blank">No messages here yet.</p>`;
        }
        const out = [];
        let lastDay = '';
        for (const m of this.messages) {
            const day = asDate(m.timestamp).toDateString();
            if (day !== lastDay) {
                lastDay = day;
                out.push(html`<div class="daybreak"><span>${dayLabel(m.timestamp)}</span></div>`);
            }
            // A call that ended is an event in the conversation, not a thing
            // one side said: it gets a centred line like the day heading
            // above, not a bubble, and none of a bubble's trimmings. No jid
            // in a room, where there is nobody to ring back.
            if (m.content?.type === 'call') {
                out.push(
                    html`<aim-call-log-row
                        .message=${m}
                        .jid=${this.chat?.groupchat ? '' : (this.chat?.jid ?? '')}
                        ?busy=${this.#busy()}
                    ></aim-call-log-row>`,
                );
                continue;
            }
            out.push(
                html`<aim-message-row
                    .message=${m}
                    .transfers=${this.transfers}
                    ?showNick=${this.chat?.groupchat ?? false}
                ></aim-message-row>`,
            );
        }
        // Last, and always: an upload has no timestamp to sort by yet, and it
        // is by definition the newest thing in the chat.
        for (const u of uploading) {
            out.push(html`<aim-message-row .upload=${u}></aim-message-row>`);
        }
        return out;
    }

    #send(body: string) {
        this.dispatchEvent(new CustomEvent('send-message', { detail: { body }, bubbles: true, composed: true }));
    }

    #attach(files: File[]) {
        this.dispatchEvent(new CustomEvent('send-file', { detail: { files }, bubbles: true, composed: true }));
    }

    #details(e: Event) {
        const r = (e.currentTarget as Element).getBoundingClientRect();
        this.dispatchEvent(
            new CustomEvent('show-details', {
                detail: { x: r.right - 200, y: r.bottom + 4 },
                bubbles: true,
                composed: true,
            }),
        );
    }

    /**
     * Call buttons, for a contact only: a room has no one to ring. Disabled
     * while a call with this contact is up, since the backend would refuse a
     * second one anyway. Video only where the engine can do it.
     */
    #callButtons() {
        if (!this.chat || this.chat.groupchat) return nothing;
        const busy = this.#busy();
        return html`<button class="icon" title="Call" ?disabled=${busy} @click=${() => this.#startCall(false)}>
                ${icon('call')}<span class="sr-only">Call</span>
            </button>
            ${this.videoCalls
                ? html`<button class="icon" title="Video call" ?disabled=${busy} @click=${() => this.#startCall(true)}>
                      ${icon('videoCam')}<span class="sr-only">Video call</span>
                  </button>`
                : nothing}`;
    }

    /** Whether a call with this contact is up, so that offering another would be refused. */
    #busy(): boolean {
        return this.call !== null && this.call.state !== 'ended' && this.call.state !== 'failed';
    }

    #startCall(video: boolean) {
        if (!this.chat) return;
        this.dispatchEvent(
            new CustomEvent('start-call', { detail: { jid: this.chat.jid, video }, bubbles: true, composed: true }),
        );
    }

    /**
     * The card's event again, with the sid on it. The card's own is stopped
     * first: it is composed, so it would otherwise reach the shell as well and
     * be taken for a second press.
     */
    #callAction(e: Event, action: string) {
        e.stopPropagation();
        if (!this.call) return;
        this.dispatchEvent(
            new CustomEvent('call-action', {
                detail: { sid: this.call.sid, action },
                bubbles: true,
                composed: true,
            }),
        );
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
