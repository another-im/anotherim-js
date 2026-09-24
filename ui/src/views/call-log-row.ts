import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { CallLog, Message } from '../protocol/model.js';
import { messageCall } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { callLength, clock } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';

/**
 * A call that ended, as a line in the history rather than a bubble.
 *
 * Dino draws these centred and full-width, the way a day separator is, and
 * this follows it: a call is an event in the conversation, not something one
 * side said to the other, so it belongs to neither side. The row is a
 * telephone (a camera for a video call), one line of text, the time in the
 * same dim style the bubbles stamp themselves with, and a way to ring back.
 *
 * The backend records the call as an ordinary message with `content.type` of
 * `call`, so this is handed the whole {@link Message} and reads what it needs
 * with {@link messageCall}. `is_outgoing` is false on every such row; the
 * content's own `direction` is the one that means something.
 */
@customElement('aim-call-log-row')
export class AimCallLogRow extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                padding: 4px var(--gutter);
            }

            .row {
                display: flex;
                justify-content: center;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px 10px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .glyph {
                font-size: 1.1em;
            }

            .what {
                color: var(--text-dim);
            }

            /* A missed call is the one state worth catching the eye with. */
            .row--missed .what,
            .row--missed .glyph {
                color: var(--negative);
            }

            .when {
                font-size: var(--font-size-tiny);
            }

            .again {
                color: var(--accent-deep);
                text-decoration: underline;
                font-size: var(--font-size-small);
            }

            .again:disabled {
                opacity: 0.5;
                cursor: default;
                text-decoration: none;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;

    /** Whom "Call again" rings: the chat this row sits in. */
    @property() jid = '';

    /** True while a call with this contact is already up, when a second one would be refused. */
    @property({ type: Boolean }) busy = false;

    override render() {
        const m = this.message;
        const call = m ? messageCall(m) : null;
        // The same rule as the bubble: a row not yet handed its message draws
        // nothing rather than throwing, since a crash here takes the list.
        if (!m || !call) return nothing;
        const glyph = icon(call.video ? 'videoCam' : 'call', 18);
        return html`<div class="row ${call.state === 'missed' ? 'row--missed' : ''}">
            <span class="glyph" aria-hidden="true">${glyph}</span>
            <span class="what" title=${call.reason || nothing}>${callLogText(call)}</span>
            <span class="when">${clock(m.timestamp)}</span>
            ${this.jid
                ? html`<button class="again" ?disabled=${this.busy} @click=${() => this.#again(call)}>
                      ${t('Call again')}
                  </button>`
                : nothing}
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
}

/**
 * The one line a logged call gets. The duration goes only on a call that
 * connected; every other state is a reason it did not.
 */
export function callLogText(call: CallLog): string {
    switch (call.state) {
        case 'ended':
            return `${call.direction === 'out' ? t('Outgoing call') : t('Incoming call')} · ${callLength(call.duration_ms)}`;
        case 'missed':
            return t('Missed call');
        case 'unanswered':
            return t('No answer');
        case 'declined':
            return call.direction === 'out' ? t('Call declined by contact') : t('Call declined');
        case 'failed':
            return t('Call failed');
        case 'other_device':
            return t('Answered on another device');
        default:
            // A state this client predates: the backend's reason, or the fact.
            return call.reason || t('Call ended');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-log-row': AimCallLogRow;
    }
}
