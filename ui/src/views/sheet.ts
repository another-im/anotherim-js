import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';

/**
 * The frame every sheet is drawn in: a card over a scrim on a desktop, the
 * whole window at phone width -- `SheetDialog.qml` and `FullScreenSheet.qml`
 * as one element, since CSS can tell the two apart and QML could not.
 *
 * Content goes in the default slot, buttons in `slot="actions"`. `close` is
 * fired by the close button, a click on the scrim and Esc; the owner decides
 * what closing means (`<aim-overlays>` pops the sheet).
 */
@customElement('aim-sheet')
export class AimSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                inset: 0;
                z-index: 20;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 24px;
                background: rgb(0 0 0 / 32%);
            }

            .card {
                display: flex;
                flex-direction: column;
                width: 100%;
                max-width: var(--sheet-width, 480px);
                /* --sheet-height gives a list a fixed card (the chat picker's 80%). */
                height: var(--sheet-height, auto);
                max-height: 100%;
                background: var(--surface);
                border-radius: 14px;
                box-shadow: var(--shadow-sheet);
                overflow: hidden;
            }

            header {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 12px 12px 12px var(--gutter);
                border-bottom: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            h2 {
                flex: 1;
                min-width: 0;
                margin: 0;
                font-size: var(--font-size-large);
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .x {
                display: grid;
                place-items: center;
                width: 32px;
                height: 32px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            .x:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            /* --sheet-body lets a page of cards sit on the window colour. */
            .body {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                padding: var(--pad, var(--gutter));
                background: var(--sheet-body, transparent);
            }

            .actions {
                display: flex;
                flex-wrap: wrap;
                justify-content: flex-end;
                gap: 8px;
                padding: 10px var(--gutter);
                border-top: var(--hairline-width) solid var(--hairline);
                flex: 0 0 auto;
            }

            .actions:not(.has) {
                display: none;
            }

            @media (max-width: 720px) {
                :host {
                    padding: 0;
                }

                .card {
                    max-width: none;
                    height: 100%;
                    border-radius: 0;
                }
            }
        `,
    ];

    @property({ type: String }) heading = '';

    /** Hide the close button, for a sheet that must be answered (the PIN gate). */
    @property({ type: Boolean }) sticky = false;

    /** Draw the close button before the title, as a full-height picker does. */
    @property({ type: Boolean, attribute: 'close-first' }) closeFirst = false;

    #hasActions = false;

    override connectedCallback() {
        super.connectedCallback();
        this.addEventListener('keydown', this.#onKey);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.removeEventListener('keydown', this.#onKey);
    }

    override firstUpdated() {
        // Focus the first field, else the card, so Esc and Tab land here.
        queueMicrotask(() => {
            const first = this.querySelector<HTMLElement>('[autofocus]');
            if (first) first.focus();
            else this.renderRoot.querySelector<HTMLElement>('.card')?.focus();
        });
    }

    override render() {
        return html`<div
            class="card"
            role="dialog"
            aria-modal="true"
            aria-label=${this.heading}
            tabindex="-1"
            @click=${(e: Event) => e.stopPropagation()}
        >
            <header>
                ${this.closeFirst ? this.#x() : nothing}
                <h2>${this.heading}</h2>
                <slot name="header"></slot>
                ${this.closeFirst ? nothing : this.#x()}
            </header>
            <div class="body"><slot></slot></div>
            <div class="actions ${this.#hasActions ? 'has' : ''}">
                <slot name="actions" @slotchange=${this.#slotChange}></slot>
            </div>
        </div>`;
    }

    #x() {
        if (this.sticky) return nothing;
        return html`<button class="x" title=${t('Close')} @click=${this.#close}>
            ${icon('close')}<span class="sr-only">${t('Close')}</span>
        </button>`;
    }

    override updated() {
        // The scrim is the host, and only a click that started on it missed
        // the card. Asked of the path rather than left to the card's
        // stopPropagation: a click on slotted content reaches the host by
        // the light tree too, where the card is not on the way.
        this.onclick = this.sticky ? null : (e) => e.composedPath()[0] === this && this.#close();
    }

    #slotChange(e: Event) {
        const has = (e.target as HTMLSlotElement).assignedElements().length > 0;
        if (has !== this.#hasActions) {
            this.#hasActions = has;
            this.requestUpdate();
        }
    }

    #onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !this.sticky) {
            e.stopPropagation();
            this.#close();
        }
    };

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-sheet': AimSheet;
    }
}
