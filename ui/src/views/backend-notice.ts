import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { backendNotices, type BackendNotices } from '../state/notices.js';
import { sharedStyles } from './shared-styles.js';

/**
 * What the backend reported with nothing to answer (`error <Background>`,
 * `<MethodError>`): `BackendNotice.qml`, floating over the top of the page
 * rather than taking a strip of it, since it is momentary. A tap dismisses
 * it; it goes by itself after six seconds.
 */
@customElement('aim-backend-notice')
export class AimBackendNotice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                position: fixed;
                top: 10px;
                left: 50%;
                transform: translateX(-50%);
                z-index: 45;
                width: min(420px, calc(100vw - 24px));
            }

            button {
                display: block;
                width: 100%;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                background: var(--surface);
                border: 1px solid var(--negative);
                box-shadow: var(--shadow-raised);
                font-size: 13px;
                text-align: center;
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #notices: BackendNotices | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#notices = backendNotices(this.store);
        this.#off = this.#notices.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override willUpdate() {
        this.hidden = !this.#notices?.message;
    }

    override render() {
        const message = this.#notices?.message ?? '';
        if (!message) return nothing;
        return html`<button type="button" role="alert" title=${t('Dismiss')} @click=${() => this.#notices?.dismiss()}>
            ${message}
        </button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-backend-notice': AimBackendNotice;
    }
}
