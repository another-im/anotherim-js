import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Attachment, Message, Transfer } from '../protocol/model.js';
import { messageAttachments, messageBody } from '../protocol/model.js';
import type { PendingUpload } from '../state/uploads.js';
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

            .attachment .grow {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            /*
             * Sized so the bubble does not jump when the picture arrives: a
             * placeholder of the same width is drawn while it is on its way.
             */
            .shot {
                display: block;
                margin-top: 4px;
                border-radius: var(--radius-control);
                width: min(320px, 100%);
                max-height: 320px;
                /* contain, not cover: a XEP-0264 thumbnail stands for the
                   whole picture, and cropping it would show a different image
                   than the one that eventually lands in its place. */
                object-fit: contain;
                object-position: left center;
                background: var(--field);
                cursor: zoom-in;
            }

            .shot--waiting {
                width: 220px;
                height: 140px;
                background: var(--field);
                border-radius: var(--radius-control);
                margin-top: 4px;
                display: grid;
                place-items: center;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                gap: 4px;
                text-align: center;
                padding: 8px;
            }

            .shot--sending {
                opacity: 0.55;
            }

            progress {
                width: 100%;
                height: 4px;
                margin-top: 4px;
                display: block;
            }

            .link {
                color: var(--accent-deep);
                text-decoration: underline;
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    /** True in a groupchat, where the sender's nickname is worth a line. */
    @property({ type: Boolean }) showNick = false;

    /** What has happened to each attachment, keyed by the url the row quotes. */
    @property({ attribute: false }) transfers: Record<string, Transfer> = {};

    /**
     * A file on its way up, drawn instead of a message.
     *
     * The page does its own uploading, so between the reader choosing a file
     * and the backend storing a row there is nothing in the history to draw --
     * and that gap is the whole upload. This is what fills it, in the same
     * bubble so that the message replacing it does not move anything.
     */
    @property({ attribute: false }) upload: PendingUpload | null = null;

    override render() {
        if (this.upload) return this.#uploading(this.upload);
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
                ${messageAttachments(m).map((a) => this.#attachment(a))}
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

    /**
     * One attachment, drawn from what the page has of it rather than from the
     * url it was given.
     *
     * The url is deliberately *not* put in an `<img src>` or an `<a href>`. An
     * encrypted share is an `aesgcm://` address no browser can follow, and a
     * plain one fetched by the markup would bypass the autofetch policy
     * entirely -- the policy exists because a fetch is an outbound request to
     * a host the sender chose, and putting the address in the DOM is the same
     * request with nobody deciding to make it. So every byte here comes
     * through `state/attachments.ts`, and what is bound is an object URL.
     */
    #attachment(a: Attachment) {
        const t = this.transfers[a.url];
        if (a.type === 'image') return this.#picture(a, t);
        return html`<div class="attachment">
            <span aria-hidden="true">\u{1f4ce}</span>
            <span class="grow">${a.name || a.url}</span>
            <span class="dim">${size(a.size)}</span>
            ${t?.state === 'done'
                ? html`<a class="link" href=${t.src} download=${a.name || 'file'}>Save</a>`
                : t?.state === 'active'
                  ? html`<span class="dim">${percent(t)}</span>`
                  : html`<button class="link" @click=${() => this.#load(a)}>
                        ${t?.state === 'failed' ? 'Retry' : 'Download'}
                    </button>`}
        </div>`;
    }

    /**
     * A picture, in whichever of the three forms we have of it.
     *
     * The order matters. The fetched copy wins when there is one; otherwise
     * the XEP-0264 thumbnail the *message itself* carried is drawn, which is
     * the whole reason that envelope is worth having -- there is a picture
     * before any request exists, so an image from someone outside the roster
     * is not a grey box, and nothing has told the sender's host we are here.
     * Only with neither is there a placeholder.
     *
     * The box is reserved from whichever size we know, so the bubble does not
     * jump when a later, larger copy lands in it.
     */
    #picture(a: Attachment, t: Transfer | undefined) {
        const ratio = aspect(t?.width || a.thumb_width, t?.height || a.thumb_height);
        const shown = t?.state === 'done' ? t.src : a.thumb;
        if (shown) {
            return html`<img
                class="shot"
                src=${shown}
                alt=${a.name || 'Attached image'}
                style=${ratio}
                decoding="async"
                loading="lazy"
                title=${t?.state === 'done' ? 'Open' : a.name || 'Attached image'}
                @click=${() => this.#open(a, t)}
            />
            ${t?.state === 'active'
                ? html`<progress .value=${t.loaded} .max=${t.total || 1}></progress>`
                : nothing}`;
        }
        if (t?.state === 'active') {
            return html`<div class="shot--waiting" style=${ratio}>
                <span>${a.name || 'Image'}</span>
                <progress .value=${t.loaded} .max=${t.total || 1}></progress>
            </div>`;
        }
        // `idle` and `failed` read the same to a reader: nothing is here yet
        // and a tap will get it. Only the words differ.
        return html`<button class="shot--waiting" style=${ratio} @click=${() => this.#load(a)}>
            <span aria-hidden="true">\u{1f5bc}</span>
            <span>${t?.state === 'failed' ? (t.error || 'Could not fetch it') : a.name || 'Image'}</span>
            <span class="dim">${size(a.size)}</span>
            <span class="link">${t?.state === 'failed' ? 'Try again' : 'Tap to load'}</span>
        </button>`;
    }

    /**
     * A tap on a picture.
     *
     * Not `window.open(t.src)`: that url is the *scaled* copy a row holds, and
     * opening it would quietly show a 320-pixel version of the photograph
     * someone asked to see. The shell re-derives the original instead, from
     * bytes already in the cache.
     */
    #open(a: Attachment, t: Transfer | undefined) {
        if (t?.state !== 'done') {
            this.#load(a);
            return;
        }
        this.dispatchEvent(
            new CustomEvent('open-attachment', {
                detail: { url: a.url, mime: a.mime },
                bubbles: true,
                composed: true,
            }),
        );
    }

    /** A pending upload, in the bubble the real message will take over. */
    #uploading(u: PendingUpload) {
        return html`<div class="row row--own">
            <div class="bubble">
                ${u.preview
                    ? html`<img class="shot shot--sending" src=${u.preview} alt=${u.name} />`
                    : html`<div class="attachment">
                          <span aria-hidden="true">\u{1f4ce}</span>
                          <span class="grow">${u.name}</span>
                          <span class="dim">${size(u.size)}</span>
                      </div>`}
                ${u.error
                    ? html`<div class="body failed">${u.error}</div>`
                    : html`<progress .value=${u.loaded} .max=${u.total || 1}></progress>`}
                <div class="meta">
                    <span>${u.error ? 'Not sent' : `Uploading ${percent(u)}`}</span>
                    <button class="link" @click=${() => this.#cancelUpload(u)}>
                        ${u.error ? 'Dismiss' : 'Cancel'}
                    </button>
                </div>
            </div>
        </div>`;
    }

    #load(a: Attachment) {
        this.dispatchEvent(
            new CustomEvent('load-attachment', {
                detail: { url: a.url, mime: a.mime },
                bubbles: true,
                composed: true,
            }),
        );
    }

    #cancelUpload(u: PendingUpload) {
        this.dispatchEvent(
            new CustomEvent('cancel-upload', { detail: { id: u.id }, bubbles: true, composed: true }),
        );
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

/**
 * An `aspect-ratio` for the box a picture will fill, or nothing when no size
 * is known. It is what stops the bubble jumping: a row that reserves the
 * right shape before the image arrives never reflows around it.
 */
function aspect(width: number, height: number): string {
    if (!width || !height) return '';
    return `aspect-ratio: ${width} / ${height}`;
}

/** How far along, for a bar that has no total yet to sit beside. */
function percent(t: { loaded: number; total: number }): string {
    if (!t.total) return '';
    return `${Math.min(100, Math.round((t.loaded / t.total) * 100))}%`;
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
