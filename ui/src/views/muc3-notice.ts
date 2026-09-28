import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { muc3Channels } from '../state/muc3-channel.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { t } from '../i18n/index.js';
import { SEMI_NOTICE } from './muc3-details.js';

/**
 * What a channel says at the top of its chat page (MUC3.md §3): the standing
 * line of a semi-anonymous channel -- "Not encrypted: this channel hides
 * members' addresses", there for as long as the chat is open, because the
 * padlock a 1:1 has is not offered here and the reader should know why -- and
 * the §7.3 events, each a line that stays a few seconds and is never a
 * message row.
 *
 * Draws nothing for a chat that is not a channel, so the page can keep it
 * unconditionally, as it keeps the call notice.
 */
@customElement('aim-muc3-notice')
export class AimMuc3Notice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            :host(:not([kind='muc3'])) {
                display: none;
            }

            .line {
                display: flex;
                align-items: center;
                gap: 8px;
                width: min(520px, calc(100% - 24px));
                margin: 8px auto 0;
                padding: 7px 12px;
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-primary);
                font-size: var(--font-size-small);
                box-shadow: var(--shadow-raised);
            }

            .line svg {
                flex: 0 0 auto;
            }

            .line span {
                flex: 1;
                min-width: 0;
            }

            .semi {
                border: 1px solid var(--warning);
            }

            .semi svg {
                color: var(--warning);
            }

            .event {
                border: 1px solid var(--hairline);
                color: var(--text-dim);
                text-align: center;
                justify-content: center;
                cursor: pointer;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;

    @property() acc = '';

    @property({ attribute: false }) chat: ChatEntry | null = null;

    /** Reflected, so the host takes no room for anything but a channel. */
    @property({ reflect: true }) kind = '';

    @state() private tick = 0;

    #off: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('chat')) this.kind = this.chat?.kind ?? '';
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.store ? muc3Channels(this.store).subscribe(() => this.tick++) : undefined;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || chat.kind !== 'muc3') return nothing;
        const channels = muc3Channels(store);
        const info = channels.infoFor(this.acc, chat.jid);
        const notice = channels.noticeFor(this.acc, chat.jid);
        return html`${info?.anonymity === 'semi'
            ? html`<p class="line semi" role="note">${icon('lockOpen', 16)}<span>${SEMI_NOTICE}</span></p>`
            : nothing}
        ${notice
            ? html`<button class="line event" role="status" title=${t('Dismiss')} @click=${() => channels.dismiss(this.acc, chat.jid)}>
                  <span>${notice.text}</span>
              </button>`
            : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-muc3-notice': AimMuc3Notice;
    }
}
