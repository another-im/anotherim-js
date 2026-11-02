import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { sharedStyles } from '../shared-styles.js';
import { registerDialog } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "Select text": a message's words in a block of their own, picked out whole
 * as it opens, for the platform's own selection handles (the user,
 * 2026-10-23: "we need a possibility to hold among the text (or just 'select
 * text' menu item) that will help to copy selected text in android"). On a
 * touch screen the bubble's long press opens the message's menu
 * (drag-select.ts), so the finger cannot pick words there. Copy takes the
 * words picked inside the block (the last pick there, should the tap on it
 * have ended the selection), or the whole text when none are.
 */
@customElement('aim-message-text')
export class AimMessageText extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .note {
                margin: 0 0 8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .text {
                margin: 0;
                padding: 10px;
                border-radius: var(--radius-control);
                background: var(--field);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
                -webkit-user-select: text;
                -webkit-touch-callout: default;
                cursor: text;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) text = '';

    override firstUpdated() {
        // Picked whole, so the handles are there at once to be narrowed.
        const block = this.renderRoot.querySelector('.text');
        if (!block) return;
        try {
            const range = document.createRange();
            range.selectNodeContents(block);
            const sel = this.#selection();
            sel?.removeAllRanges();
            sel?.addRange(range);
        } catch {
            // An engine that will not select inside a shadow root: the block stays selectable by hand.
        }
    }

    /** The selection, as the shadow root sees it where the engine offers one (Chromium). */
    #selection(): Selection | null {
        try {
            const root = this.renderRoot as ShadowRoot & { getSelection?: () => Selection | null };
            return root.getSelection?.() ?? window.getSelection();
        } catch {
            return null;
        }
    }

    /**
     * The last pick made inside the block, kept from `selectionchange`: on
     * Android the tap on Copy ends the selection before the click, and a
     * pick the engine cannot show from here would be lost the same way.
     */
    #kept = '';

    override connectedCallback() {
        super.connectedCallback();
        document.addEventListener('selectionchange', this.#onSelectionChange);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        document.removeEventListener('selectionchange', this.#onSelectionChange);
    }

    #onSelectionChange = () => {
        const now = this.#inBlock();
        if (now === null) return;
        // A pick narrowed or moved inside the block is kept; a tap inside it
        // that collapsed the pick gives it up; one elsewhere leaves it be.
        this.#kept = now;
    };

    /**
     * The selection inside the block now: its words, "" for a collapsed one
     * there, null when it is not in the block (or cannot be read). The
     * shadow root's own view first (Chromium), then the document's composed
     * ranges (WebKit, which retargets a shadow pick to the host), then the
     * document's plain one.
     */
    #inBlock(): string | null {
        const block = this.renderRoot.querySelector('.text');
        if (!block) return null;
        const inside = (n: Node) => n === block || block.contains(n);
        const root = this.renderRoot as ShadowRoot & { getSelection?: () => Selection | null };
        try {
            const own = root.getSelection?.();
            if (own && own.rangeCount) {
                const r = own.getRangeAt(0);
                if (inside(r.startContainer) && inside(r.endContainer)) return r.collapsed ? '' : r.toString();
            }
        } catch {
            // No view of the shadow root's own.
        }
        const doc = document.getSelection();
        if (!doc || !doc.rangeCount) return null;
        try {
            const composed = (doc as Selection & { getComposedRanges?: (...a: unknown[]) => StaticRange[] }).getComposedRanges;
            if (typeof composed === 'function') {
                let ranges: StaticRange[] = [];
                try {
                    ranges = composed.call(doc, { shadowRoots: [root] });
                } catch {
                    ranges = composed.call(doc, root);
                }
                const sr = ranges[0];
                if (sr && inside(sr.startContainer) && inside(sr.endContainer)) {
                    if (sr.collapsed) return '';
                    const r = document.createRange();
                    r.setStart(sr.startContainer, sr.startOffset);
                    r.setEnd(sr.endContainer, sr.endOffset);
                    return r.toString();
                }
            }
        } catch {
            // Fall back to the plain range.
        }
        try {
            const r = doc.getRangeAt(0);
            if (inside(r.startContainer) && inside(r.endContainer)) return r.collapsed ? '' : r.toString();
        } catch {
            // Nothing readable.
        }
        return null;
    }

    /** The words picked inside the block: the pick now, else the last one kept; "" for none. */
    picked(): string {
        return this.#inBlock() || this.#kept;
    }

    /** Copy's press does not take the focus, so the pick it is to copy survives the tap. */
    #keep = (e: Event) => e.preventDefault();

    override render() {
        return html`<aim-sheet data-sheet="message-text" heading=${t('Select text')}>
            <p class="note">${t('Pick the words to copy, or copy it all.')}</p>
            <div class="text" data-text-select>${this.text}</div>
            <button
                slot="actions"
                class="btn"
                @pointerdown=${this.#keep}
                @mousedown=${this.#keep}
                @click=${() => void this.store.ui.copy(this.picked() || this.text)}
            >
                ${t('Copy')}
            </button>
        </aim-sheet>`;
    }
}

registerDialog('message-text', { surfaces: ['modal'] }, (props, { store }) => html`<aim-message-text .store=${store} .text=${String(props.text ?? '')}></aim-message-text>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-text': AimMessageText;
    }
}
