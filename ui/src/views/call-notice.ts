import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { sharedStyles } from './shared-styles.js';

/**
 * Why a call from this chat never started: `ChatPage.qml`'s `callNotice`,
 * the banner with the negative border at the top of the page.
 *
 * A call refused before it had a sid has no card to report on, so the chat
 * it was started from says so instead -- only that chat, which keeps a
 * second view of the same account from piping up too. The text comes from
 * `noticeFor(state.callNotices, acc, jid)`; the store takes it down after
 * six seconds by itself, and a tap takes it down sooner (`dismiss-call-notice`,
 * which the shell hands to `store.dismissCallNotice`).
 *
 * Draws nothing while `text` is empty, so it can sit in the chat page
 * unconditionally.
 */
@customElement('aim-call-notice')
export class AimCallNotice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            :host([hidden]),
            :host(:not([text])),
            :host([text='']) {
                display: none;
            }

            button {
                display: block;
                width: min(420px, calc(100% - 24px));
                margin: 10px auto;
                padding: 10px 12px;
                border: 1px solid var(--negative);
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-primary);
                font-size: var(--font-size-small);
                text-align: center;
                box-shadow: var(--shadow-raised);
            }
        `,
    ];

    /** Reflected, so the host takes no room while there is nothing to say. */
    @property({ reflect: true }) text = '';
    @property() acc = '';
    @property() jid = '';

    override render() {
        if (!this.text) return nothing;
        return html`<button role="status" title=${t('Dismiss')} @click=${this.#dismiss}>${this.text}</button>`;
    }

    #dismiss() {
        this.dispatchEvent(
            new CustomEvent('dismiss-call-notice', {
                detail: { acc: this.acc, jid: this.jid },
                bubbles: true,
                composed: true,
            }),
        );
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-call-notice': AimCallNotice;
    }
}
