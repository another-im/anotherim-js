import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { sharedStyles } from '../shared-styles.js';
import { registerSheet } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "Select text": a message's words in a block of their own, picked out whole
 * as it opens, for the platform's own selection handles (the user,
 * 2026-10-23: "we need a possibility to hold among the text (or just 'select
 * text' menu item) that will help to copy selected text in android"). On a
 * touch screen the bubble's long press is the selection gesture
 * (drag-select.ts), so the finger cannot pick words there. Copy takes the
 * words picked inside the block, or the whole text when none are.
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

    /** The words picked inside the block, "" when none are (or the pick is elsewhere). */
    picked(): string {
        const block = this.renderRoot.querySelector('.text');
        if (!block) return '';
        // The shadow root's own view first where there is one (Chromium), then the document's.
        const root = this.renderRoot as ShadowRoot & { getSelection?: () => Selection | null };
        for (const get of [() => root.getSelection?.(), () => window.getSelection()]) {
            try {
                const sel = get();
                if (!sel || !sel.rangeCount || sel.isCollapsed) continue;
                const at = sel.getRangeAt(0).commonAncestorContainer;
                if (at === block || block.contains(at)) return sel.toString();
            } catch {
                // No selection to be read this way.
            }
        }
        return '';
    }

    override render() {
        return html`<aim-sheet heading=${t('Select text')}>
            <p class="note">${t('Pick the words to copy, or copy it all.')}</p>
            <div class="text" data-text-select>${this.text}</div>
            <button slot="actions" class="btn" @click=${() => void this.store.ui.copy(this.picked() || this.text)}>${t('Copy')}</button>
        </aim-sheet>`;
    }
}

registerSheet('message-text', (props, { store }) => html`<aim-message-text .store=${store} .text=${String(props.text ?? '')}></aim-message-text>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-message-text': AimMessageText;
    }
}
