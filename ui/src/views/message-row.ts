import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Message } from '../protocol/model.js';
import { messageAttachments, messageBody } from '../protocol/model.js';
import { clock, hueOf } from './format.js';
import { sharedStyles } from './shared-styles.js';

/**
 * One message. Bubble layout follows the Qt client's `ChatBubble.qml`: own
 * messages right and in `--bubble-out`, others left and in `--bubble-in`, the
 * stamp and the delivery tick inside the bubble's bottom corner.
 *
 * Every state the backend can report is drawn, because each of them has been a
 * real bug somewhere: an edit, a retraction, a reply, a failed send, reactions,
 * an attachment, and the OMEMO marker.
 */
@customElement('aim-message-row')
export class AimMessageRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                padding: 2px var(--gutter);
            }

            .row {
                display: flex;
                justify-content: flex-start;
            }

            .row--own {
                justify-content: flex-end;
            }

            .bubble {
                max-width: min(72ch, 78%);
                padding: 7px 10px 5px;
                border-radius: var(--radius-bubble);
                background: var(--bubble-in);
                box-shadow: var(--shadow-raised);
                overflow-wrap: anywhere;
            }

            .row--own .bubble {
                background: var(--bubble-out);
            }

            .nick {
                font-size: var(--font-size-small);
                font-weight: 600;
                color: hsl(var(--hue) 55% 42%);
                margin-bottom: 2px;
            }

            .body {
                white-space: pre-wrap;
            }

            /* Tacky keeps a quoted line's "> " marker, so quoting is a colour. */
            .quote {
                color: var(--quote);
            }

            .retracted {
                font-style: italic;
                color: var(--text-dim);
            }

            .reply {
                border-left: 3px solid var(--accent);
                padding-left: 8px;
                margin-bottom: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .meta {
                display: flex;
                align-items: center;
                gap: 5px;
                justify-content: flex-end;
                margin-top: 2px;
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
            }

            .tick--read {
                color: var(--positive);
            }

            .failed {
                color: var(--negative);
            }

            .reactions {
                display: flex;
                flex-wrap: wrap;
                gap: 4px;
                margin-top: 4px;
            }

            .reaction {
                padding: 1px 6px;
                border-radius: 10px;
                background: var(--field);
                border: var(--hairline-width) solid var(--hairline);
                font-size: var(--font-size-small);
            }

            .reaction--mine {
                border-color: var(--accent);
            }

            .attachment {
                display: flex;
                gap: 8px;
                align-items: center;
                margin-top: 4px;
                padding: 6px 8px;
                border-radius: var(--radius-control);
                background: var(--field);
                font-size: var(--font-size-small);
            }

            .attachment a {
                color: var(--accent-deep);
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    /** True in a groupchat, where the sender's nickname is worth a line. */
    @property({ type: Boolean }) showNick = false;

    override render() {
        const m = this.message;
        // An element in the DOM before its row has been handed over draws
        // nothing rather than throwing: lit renders once on connection, and a
        // row that crashes there takes the whole list's update with it.
        if (!m) return nothing;
        const own = m.is_outgoing;
        return html`<div class="row ${own ? 'row--own' : ''}">
            <div class="bubble">
                ${this.showNick && !own && m.nick
                    ? html`<div class="nick" style="--hue:${hueOf(m.nick)}">${m.nick}</div>`
                    : nothing}
                ${m.reply_to_ts ? html`<div class="reply">in reply to ${clock(m.reply_to_ts)}</div>` : nothing}
                ${m.retracted
                    ? html`<div class="body retracted">This message was retracted.</div>`
                    : html`<div class="body">${lines(messageBody(m))}</div>`}
                ${messageAttachments(m).map(
                    (a) => html`<div class="attachment">
                        <span aria-hidden="true">${a.type === 'image' ? '\u{1f5bc}' : '\u{1f4ce}'}</span>
                        <a href=${a.url} target="_blank" rel="noreferrer">${a.name || a.url}</a>
                        <span class="dim">${size(a.size)}</span>
                    </div>`,
                )}
                ${this.#reactions()}
                <div class="meta">
                    ${m.encryption === 'omemo' ? html`<span title="Encrypted with OMEMO">\u{1f512}</span>` : nothing}
                    ${m.edited ? html`<span title="Edited">edited</span>` : nothing}
                    <span>${clock(m.newtimestamp || m.timestamp)}</span>
                    ${own ? this.#status() : nothing}
                </div>
            </div>
        </div>`;
    }

    #reactions() {
        const entries = Object.entries(this.message?.reactions ?? {});
        if (!entries.length) return nothing;
        return html`<div class="reactions">
            ${entries.map(
                ([emoji, r]) => html`<span
                    class="reaction ${r.mine ? 'reaction--mine' : ''}"
                    title=${r.reactors.join(', ')}
                    >${emoji} ${r.reactors.length}</span
                >`,
            )}
        </div>`;
    }

    /**
     * The delivery tick, by the same rule as the Qt client's `fmtStatus`.
     *
     * `server_status` answers one question -- does the server have this exact
     * message? -- and the vocabulary is the four values `message.tcl` lists:
     *
     * | `""`        | the server has it: incoming, MAM, carbon, or a confirmed send |
     * | `pending`   | ours, sent, not yet confirmed |
     * | `uploading` | ours, attachment PUT in flight |
     * | `failed`    | ours, did not reach the server |
     *
     * So the **empty** string is the success case, and anything else that is
     * not `failed` is still in flight. Reading it the other way round -- as a
     * list of good values with everything else meaning "sending" -- put a
     * "Sending" ellipsis under every confirmed message and every carbon, for
     * ever, because none of them ever carries a value at all.
     *
     * `remote_status` is the peer's own receipt (`delivered`) or display
     * marker (`read`) and outranks the server's, being the later fact. Those
     * two are its only values; there is no `received`.
     */
    #status() {
        const m = this.message;
        if (!m) return nothing;
        const server = m.server_status ?? '';
        const remote = m.remote_status ?? '';
        if (server === 'failed') {
            return html`<span class="failed" title=${m.fail_reason ?? 'Not sent'}>!</span>`;
        }
        if (server !== '') {
            return html`<span title=${server === 'uploading' ? 'Uploading' : 'Sending'}>···</span>`;
        }
        if (remote === 'read') return html`<span class="tick--read" title="Read">✓✓</span>`;
        if (remote === 'delivered') return html`<span title="Delivered">✓✓</span>`;
        return html`<span title="Sent">✓</span>`;
    }
}

/** Colour a quoted line without parsing markup: the marker is already there. */
function lines(body: string) {
    return body
        .split('\n')
        .map((line, i) =>
            line.startsWith('>')
                ? html`${i ? html`<br />` : nothing}<span class="quote">${line}</span>`
                : html`${i ? html`<br />` : nothing}${line}`,
        );
}

function size(bytes: number): string {
    if (!bytes) return '';
    const units = ['B', 'kB', 'MB', 'GB'];
    let n = bytes;
    let u = 0;
    while (n >= 1024 && u < units.length - 1) {
        n /= 1024;
        u++;
    }
    return `${n < 10 && u ? n.toFixed(1) : Math.round(n)} ${units[u]}`;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-row': AimMessageRow;
    }
}
