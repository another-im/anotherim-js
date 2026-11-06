import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { MessageRevision } from '../../protocol/generated/api.js';
import type { Store } from '../../state/store.js';
import { clock, dayLabel } from '../format.js';
import { sharedStyles } from '../shared-styles.js';
import { registerDialog } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/*
 * "Edit history": every form of one message tacky kept (`message
 * revisions`), oldest first -- what it said at first, each edit, and its
 * retraction, which reads as one more edit to "Message retracted". A message
 * is never deleted (the user, 2026-10-25: "Any retracting is just editing to
 * 'Message retracted', but we keeping its history and can view if we
 * wish"), so every edit and retraction since tacky 1.1.3 is here; one made
 * by an older build may have kept nothing.
 */

/** What a kept form is called in the list. */
export function revisionLabel(r: Pick<MessageRevision, 'kind'>, first: boolean, disappeared = false): string {
    if (r.kind === 'retract') return disappeared ? t('Disappeared') : t('Retracted');
    if (r.kind === 'original' || first) return t('Original');
    return t('Edited');
}

/** The form's words: its text, else the names of its files; a retraction's line. */
export function revisionText(r: Pick<MessageRevision, 'kind' | 'body' | 'attachments'>, disappeared = false): string {
    if (r.kind === 'retract') return disappeared ? t('Message disappeared') : t('Message retracted');
    if (r.body) return r.body;
    return (r.attachments ?? []).map((a) => String((a as { name?: unknown }).name ?? '')).filter(Boolean).join(', ');
}

@customElement('aim-message-history')
export class AimMessageHistory extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            ol {
                margin: 0;
                padding: 0;
                list-style: none;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }

            .head {
                display: flex;
                justify-content: space-between;
                gap: 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                margin-bottom: 4px;
            }

            .text {
                padding: 8px 10px;
                border-radius: var(--radius-control);
                background: var(--field);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
            }

            .retract .text {
                color: var(--text-dim);
                font-style: italic;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) chat = '';
    /** The message's key (`message-key.ts`). */
    @property({ type: String }) messageKey = '';
    /** The row ended by its timer (XEP-0466, a secret chat's): its end reads as disappeared. */
    @property({ type: Boolean }) disappeared = false;

    /** null while the read is out. */
    @state() private revisions: MessageRevision[] | null = null;

    override connectedCallback() {
        super.connectedCallback();
        this.store.api.messageRevisions(this.acc, this.chat, this.messageKey).then(
            (list) => (this.revisions = Array.isArray(list) ? list : []),
            () => (this.revisions = []),
        );
    }

    override render() {
        const list = this.revisions;
        return html`<aim-sheet data-sheet="message-history" heading=${t('Edit history')}>
            ${list === null
                ? html`<p class="dim">${t('Reading…')}</p>`
                : list.length
                  ? html`<ol>
                        ${list.map(
                            (r, i) =>
                                html`<li class=${r.kind}>
                                    <div class="head">
                                        <span>${revisionLabel(r, i === 0, this.disappeared)}</span>
                                        <span>${dayLabel(r.timestamp)}, ${clock(r.timestamp)}</span>
                                    </div>
                                    <div class="text">${revisionText(r, this.disappeared)}</div>
                                </li>`,
                        )}
                    </ol>`
                  : html`<p class="dim">${t('No earlier versions of this message were kept.')}</p>`}
        </aim-sheet>`;
    }
}

registerDialog(
    'message-history',
    { surfaces: ['modal'] },
    (props, { store }) => html`<aim-message-history
        .store=${store}
        .acc=${String(props.acc ?? '')}
        .chat=${String(props.chat ?? '')}
        .messageKey=${String(props.messageKey ?? '')}
        .disappeared=${props.disappeared === true}
    ></aim-message-history>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-history': AimMessageHistory;
    }
}
