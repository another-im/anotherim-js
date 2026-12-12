import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { ownVerify, type OwnVerify } from '../state/own-verify.js';
import { shortJid } from './format.js';
import { sharedStyles } from './shared-styles.js';
import { shield } from './shield.js';
import { icon } from './icon.js';

/**
 * Another device of the account is online and still undecided here
 * (`state/own-verify.ts`, libtacky's `verify <Undecided>`): a slim bar
 * under the chat list's header, a row of its own as the connection notice
 * is (connection-notice.ts), so it covers no control. The amber shield,
 * the line, Verify and ✕, which puts it away until that device comes
 * online again. With more than one account, the account's name follows the
 * line. Nothing while there is no device to remind of.
 */
@customElement('aim-verify-reminder')
export class AimVerifyReminder extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                flex: none;
            }

            :host([hidden]) {
                display: none;
            }

            .bubble {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 6px 6px var(--list-gutter, 12px);
                background: color-mix(in srgb, var(--warning) 12%, var(--surface));
                border-bottom: var(--hairline-width) solid var(--hairline);
                border-inline-start: 3px solid var(--warning);
                font-size: var(--font-size-small);
                color: var(--text-primary);
            }

            .glyph {
                display: inline-flex;
                flex: none;
                color: var(--warning);
            }

            .words {
                display: flex;
                flex-direction: column;
                flex: 1 1 auto;
                min-width: 0;
            }

            .line {
                font-weight: 600;
            }

            .account {
                color: var(--text-dim);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            button.verify {
                flex: none;
                padding: 4px 10px;
                border-radius: var(--radius-card);
                border: 1px solid var(--accent);
                color: var(--accent);
                background: transparent;
                font-size: 12px;
                cursor: pointer;
            }

            button.verify:hover {
                background: var(--menu-hover);
            }

            button.dismiss {
                display: grid;
                place-items: center;
                flex: none;
                width: 28px;
                height: 28px;
                border-radius: 50%;
                color: var(--text-dim);
            }

            button.dismiss:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #verify: OwnVerify | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#verify = ownVerify(this.store);
        this.#off = this.#verify.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate() {
        this.hidden = !this.#verify?.accounts.length;
    }

    override render() {
        void this.rev;
        const v = this.#verify;
        const acc = v?.accounts[0];
        if (!v || !acc) return nothing;
        const n = v.devices(acc).length;
        const named = (this.store.state?.accounts.length ?? 0) > 1;
        return html`<div class="bubble" role="status" aria-live="polite">
            <span class="glyph" aria-hidden="true">${shield('unchecked', 'solid', 18)}</span>
            <span class="words">
                <span class="line">
                    ${n === 1 ? t('Unconfirmed device on your account') : tn('{n} unconfirmed device on your account', '{n} unconfirmed devices on your account', n)}
                </span>
                ${named ? html`<span class="account">${shortJid(acc)}</span>` : nothing}
            </span>
            <button type="button" class="verify" @click=${() => v.verify(acc)}>${t('Verify')}</button>
            <button type="button" class="dismiss" title=${t('Dismiss')} @click=${() => v.dismiss(acc)}>
                ${icon('close', 16)}<span class="sr-only">${t('Dismiss')}</span>
            </button>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-verify-reminder': AimVerifyReminder;
    }
}
