import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { captchas, type Captchas } from '../state/captcha.js';
import { sharedStyles } from './shared-styles.js';

/**
 * A CAPTCHA from someone we are not joining (state/captcha.ts, `known` 0):
 * no dialog thrown at us, only this quiet notice floating at the top, in the
 * style of the backend's (backend-notice.ts) but grey. A click opens the
 * dialog, with its word of caution and Cancel focused; the × cancels the
 * challenge unanswered. Several waiting: the newest, with how many. Nothing
 * while its dialog is up, and nothing in a window beside the main one, which
 * opens no dialog either (`prompts`).
 */
@customElement('aim-captcha-notice')
export class AimCaptchaNotice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                top: 10px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 44;
                width: min(420px, calc(100% - 24px));
            }

            :host([hidden]) {
                display: none;
            }

            .bubble {
                display: flex;
                align-items: center;
                gap: 4px;
                border-radius: var(--radius-control);
                background: var(--surface);
                border: 1px solid var(--text-dim);
                box-shadow: var(--shadow-raised);
                font-size: 13px;
                color: var(--text-primary);
            }

            .open {
                flex: 1;
                min-width: 0;
                padding: 10px 12px;
                text-align: start;
                overflow-wrap: anywhere;
            }

            .open small {
                color: var(--text-dim);
            }

            .dismiss {
                flex: none;
                padding: 10px 12px;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #ctl: Captchas | null = null;
    #offs: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#ctl = captchas(this.store);
        const bump = () => this.rev++;
        this.#offs = [this.#ctl.subscribe(bump), this.store.ui.subscribe(bump)];
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#offs) off();
        this.#offs = [];
    }

    /** The newest unasked challenge whose dialog is not up, and how many wait. */
    #waiting() {
        const ctl = this.#ctl;
        if (!ctl?.prompts) return { c: undefined, n: 0 };
        const rows = ctl.unasked();
        const c = rows.at(-1);
        if (c && this.store.ui.isModal('captcha', { acc: c.acc, key: c.key })) return { c: undefined, n: 0 };
        return { c, n: rows.length };
    }

    override willUpdate() {
        this.hidden = !this.#waiting().c;
    }

    override render() {
        const { c, n } = this.#waiting();
        if (!c) return nothing;
        return html`<div class="bubble" role="status">
            <button type="button" class="open" @click=${() => this.#ctl?.show(c.acc, c.key)}>
                ${t('Verification request from {jid}', { jid: c.from })}${n > 1 ? html` <small>(${n})</small>` : nothing}
            </button>
            <button type="button" class="dismiss" title=${t('Dismiss')} aria-label=${t('Dismiss')} @click=${() => this.#ctl?.cancel(c.acc, c.key)}>×</button>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-captcha-notice': AimCaptchaNotice;
    }
}
