import { keyOf } from '../protocol/message-key.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { CallLog, Message } from '../protocol/model.js';
import { messageCall } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { callSpan, clock } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { bubbleStyles } from './bubble-styles.js';
import { icon } from './icon.js';

/** How long a touch has to rest on the bubble to count as a long press (message-row.ts's). */
const LONG_PRESS_MS = 500;

/** Movement beyond this is a gesture, not a press that wobbled. */
const SLOP_PX = 8;

/**
 * A call that ended, as a bubble on the side of whoever placed it.
 *
 * Telegram's call entries (the user, 2026-10-12: "Calls should be displayed
 * like this"): our call on the right in our own bubble, theirs on the left
 * in theirs, a bold title ("Outgoing call", "Missed video call"), under it
 * an arrow -- up and out for ours, down and in for theirs, green when the
 * call happened and red when it did not -- with the time and how long it
 * lasted, and at the right the telephone (the camera for a video call) in
 * the accent, which rings the contact back the same way.
 *
 * The backend records the call as an ordinary message with `content.type` of
 * `call`, so this is handed the whole {@link Message} and reads what it needs
 * with {@link messageCall}. `is_outgoing` is false on every such row; the
 * content's own `direction` is the one that means something, and it picks
 * the side.
 *
 * A right-click or a long press asks for the message menu (`message-menu`)
 * as a bubble does; there is no reply swipe, no reaction and no selection
 * for a call. In a room (`room`; libtacky logs no call into one today) the
 * row stays the centred line it was, with nobody to ring back.
 */
@customElement('aim-call-log-row')
export class AimCallLogRow extends LitElement {
    static override styles = [
        sharedStyles,
        // The message bubble's own geometry, colours and time line
        // (bubble-styles.ts): side, gutters, radius, padding, width and the
        // meta line are a message's, so a call sits in the feed as one (the
        // user, 2026-10-23: "loook at call items: they look inconssistent.
        // use standart items").
        bubbleStyles,
        css`
            .bubble {
                -webkit-user-select: none;
                user-select: none;
            }

            /* The words, then the glyph that rings back, centred beside them. */
            .call {
                display: flex;
                align-items: center;
                gap: 8px;
            }

            .text {
                min-width: 0;
            }

            .title {
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            /* One line, cut short when the bubble is narrower than it (a
               phone under a large interface scale): it ran under the button. */
            .meta {
                white-space: nowrap;
                min-width: 0;
            }

            .when {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .arrow {
                display: inline-flex;
            }

            /* The call happened: green. It did not: red. */
            .arrow--ok {
                color: var(--positive);
            }

            .arrow--bad {
                color: var(--negative);
            }

            /* On our own accent-filled bubble the palette's green and red are
               lifted toward its white words, so they still read on it. */
            .row--own .arrow--ok {
                color: color-mix(in srgb, var(--positive) 70%, var(--bubble-out-text));
            }

            .row--own .arrow--bad {
                color: color-mix(in srgb, var(--negative) 70%, var(--bubble-out-text));
            }

            /* A little into the bubble's padding above and below, so the
               bubble is no taller than its two lines need; not past its
               content's right edge, where it poked out of the bubble's
               box (the UI audit of 2026-10-27, C5). */
            .back {
                flex: 0 0 auto;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 36px;
                height: 36px;
                margin: -4px 0;
                padding: 0;
                border: 0;
                border-radius: 50%;
                background: none;
                color: var(--accent);
                cursor: pointer;
            }

            .back:hover:not(:disabled) {
                background: var(--menu-hover);
            }

            .row--own .back:hover:not(:disabled) {
                background: rgb(0 0 0 / 10%);
            }

            .back:disabled {
                opacity: 0.5;
                cursor: default;
            }

            /* A room: the centred line of before. */
            .line {
                display: flex;
                justify-content: center;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px 10px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .line--bad,
            .line--bad .glyph {
                color: var(--negative);
            }

            .line .when {
                font-size: var(--font-size-tiny);
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    /** Whom the glyph rings: the chat this row sits in, '' when it cannot take a call. */
    @property() jid = '';

    /** True while a call with this contact is already up, when a second one would be refused. */
    @property({ type: Boolean }) busy = false;

    /** The chat draws pictures beside its bubbles: an empty gutter on this one's side keeps it in line with them. */
    @property({ type: Boolean }) gutter = false;

    /** The row sits in a room: the centred line, not a bubble. */
    @property({ type: Boolean }) room = false;

    #press: ReturnType<typeof setTimeout> | undefined;
    #from: { x: number; y: number } | null = null;
    /** A finger is down: the engine's own contextmenu is not the menu. */
    #touching = false;

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#cancelPress();
    }

    override render() {
        const m = this.message;
        const call = m ? messageCall(m) : null;
        // The same rule as the bubble: a row not yet handed its message draws
        // nothing rather than throwing, since a crash here takes the list.
        if (!m || !call) return nothing;
        if (this.room) return this.#line(call, m.timestamp);
        const own = call.direction === 'out';
        const tone = callTone(call);
        // The pictures' column on the bubble's own side, kept empty: a
        // message's row has it on both sides, ours too, so this lines up.
        const gutter = this.gutter ? html`<span class="gutter"></span>` : nothing;
        return html`<div class="row ${own ? 'row--own' : ''}">
            ${own ? nothing : gutter}
            <div
                class="bubble"
                @contextmenu=${this.#onContextMenu}
                @pointerdown=${this.#onPointerDown}
                @pointermove=${this.#onPointerMove}
                @pointerup=${this.#cancelPress}
                @pointercancel=${this.#cancelPress}
            >
                <div class="call">
                    <div class="text">
                        <div class="title" title=${callReasonTip(call) || nothing}>${callTitle(call)}</div>
                        <div class="meta">
                            <span class="arrow arrow--${tone}" aria-hidden="true">${icon(own ? 'callMade' : 'callReceived', 14)}</span>
                            <span class="when">${callDetail(call, m.timestamp)}</span>
                        </div>
                    </div>
                    ${this.jid
                        ? html`<button
                              class="back"
                              title=${call.video ? t('Video call') : t('Audio call')}
                              aria-label=${call.video ? t('Video call') : t('Audio call')}
                              ?disabled=${this.busy}
                              @click=${() => this.#again(call)}
                          >
                              ${icon(call.video ? 'videoCam' : 'call', 24)}
                          </button>`
                        : nothing}
                </div>
            </div>
            ${own ? gutter : nothing}
        </div>`;
    }

    /** The room's line: what every row was before the bubbles. */
    #line(call: CallLog, ts: number) {
        return html`<div class="line ${callTone(call) === 'bad' ? 'line--bad' : ''}">
            <span class="glyph" aria-hidden="true">${icon(call.video ? 'videoCam' : 'call', 18)}</span>
            <span class="what" title=${callReasonTip(call) || nothing}>${callTitle(call)}</span>
            <span class="when">${callDetail(call, ts)}</span>
        </div>`;
    }

    /**
     * The same `start-call` the header's buttons send, so the shell needs no
     * second path: it names the contact and asks for video if that is what
     * the logged call was.
     */
    #again(call: CallLog) {
        this.dispatchEvent(
            new CustomEvent('start-call', {
                detail: { jid: this.jid, video: call.video },
                bubbles: true,
                composed: true,
            }),
        );
    }

    #menu(x: number, y: number, long: boolean) {
        if (!this.message) return;
        this.dispatchEvent(
            new CustomEvent('message-menu', {
                detail: { key: keyOf(this.message), x, y, long },
                bubbles: true,
                composed: true,
            }),
        );
    }

    #onContextMenu = (e: MouseEvent) => {
        e.preventDefault();
        if (this.#touching) return;
        this.#menu(e.clientX, e.clientY, false);
    };

    /** A touch that rests is a long press, and opens the menu where it rests. */
    #onPointerDown = (e: PointerEvent) => {
        if (e.pointerType !== 'touch') return;
        if ((e.target as Element | null)?.closest?.('.back')) return;
        this.#cancelPress();
        this.#touching = true;
        const { clientX: x, clientY: y } = e;
        this.#from = { x, y };
        this.#press = setTimeout(() => {
            this.#press = undefined;
            this.#menu(x, y, true);
        }, LONG_PRESS_MS);
    };

    #onPointerMove = (e: PointerEvent) => {
        const from = this.#from;
        if (!from || !this.#press) return;
        if (Math.abs(e.clientX - from.x) > SLOP_PX || Math.abs(e.clientY - from.y) > SLOP_PX) this.#cancelPress();
    };

    #cancelPress = () => {
        if (this.#press) clearTimeout(this.#press);
        this.#press = undefined;
        this.#from = null;
        // The engine's contextmenu for the same touch comes after the finger lifts.
        if (this.#touching) setTimeout(() => (this.#touching = false), 0);
    };
}

/** Whether the call happened (`ok`, a green arrow), did not (`bad`, red), or this client cannot say (`dim`). */
export type CallTone = 'ok' | 'bad' | 'dim';

export function callTone(call: CallLog): CallTone {
    switch (call.state) {
        case 'ended':
        case 'other_device':
            return 'ok';
        case 'missed':
        case 'unanswered':
        case 'declined':
        case 'failed':
            return 'bad';
        default:
            return 'dim';
    }
}

/**
 * A call bubble's title, Telegram's words: which way a call that connected
 * went, else what became of it -- missed (theirs, nobody here answered),
 * cancelled (ours, they never answered), declined (by either side), failed.
 */
export function callTitle(call: CallLog): string {
    const v = call.video;
    switch (call.state) {
        case 'ended':
            if (call.direction === 'out') return v ? t('Outgoing video call') : t('Outgoing call');
            return v ? t('Incoming video call') : t('Incoming call');
        case 'missed':
            return v ? t('Missed video call') : t('Missed call');
        case 'unanswered':
            return v ? t('Cancelled video call') : t('Cancelled call');
        case 'declined':
            // Turned away on another device of ours (libtacky 1.3.0-rc2).
            if (call.direction === 'in' && call.reason === 'other_device') return t('Declined on another device');
            return v ? t('Declined video call') : t('Declined call');
        case 'failed':
            return v ? t('Failed video call') : t('Failed call');
        case 'other_device':
            return t('Answered on another device');
        default:
            // A state this client predates: the backend's reason, or the fact.
            return call.reason || t('Call ended');
    }
}

/** The backend's reason as a tooltip; not the `other_device` the title already says. */
function callReasonTip(call: CallLog): string {
    return call.reason === 'other_device' ? '' : call.reason;
}

/** The line under the title: the time the call ended, and how long it lasted when it connected. */
export function callDetail(call: CallLog, ts: number): string {
    const time = clock(ts);
    const length = call.state === 'ended' ? callSpan(call.duration_ms) : '';
    return length ? t('{time}, {length}', { time, length }) : time;
}

/** The entry as text, for Copy: the title over the line under it, as the bubble has them. */
export function callText(call: CallLog, ts: number): string {
    return `${callTitle(call)}\n${callDetail(call, ts)}`;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-log-row': AimCallLogRow;
    }
}
