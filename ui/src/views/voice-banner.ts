import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { groupCalls, voiceOf } from '../state/group-calls.js';
import { t } from '../i18n/index.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';

/**
 * "Voice · N · Join" (GROUPCALLS.md §2.4): above the composer of a text
 * channel or room whose voice session is live and we are not in. A voice
 * channel has the panel at the top instead, so this draws nothing there;
 * nothing either once we are in, or when nobody is.
 *
 * Reflects `live` so the host takes no room while there is nothing to say.
 */
@customElement('aim-voice-banner')
export class AimVoiceBanner extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            :host(:not([live])) {
                display: none;
            }

            .bar {
                display: flex;
                align-items: center;
                gap: 8px;
                width: min(520px, calc(100% - 24px));
                margin: 0 auto 8px;
                padding: 7px 8px 7px 12px;
                border: 1px solid var(--accent);
                border-radius: var(--radius-control);
                background: var(--surface);
                color: var(--text-primary);
                font-size: var(--font-size-small);
                box-shadow: var(--shadow-raised);
            }

            .bar svg {
                flex: 0 0 auto;
                color: var(--accent);
            }

            .text {
                flex: 1;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .join {
                flex: 0 0 auto;
                padding: 4px 12px;
            }

            .error {
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;
    @property() acc = '';
    @property({ attribute: false }) chat: ChatEntry | null = null;
    @property({ type: Boolean, reflect: true }) live = false;

    @state() private tick = 0;

    #off: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.store ? groupCalls(this.store).subscribe(() => this.tick++) : undefined;
        }
        const c = this.store && this.chat ? groupCalls(this.store).get(this.acc, this.chat.jid) : undefined;
        this.live = !!this.chat && this.chat.groupchat && voiceOf(this.chat).kind !== 'voice' && (c?.state === 'available' || !!c?.error);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const store = this.store;
        const chat = this.chat;
        if (!store || !chat || !this.live) return nothing;
        const c = groupCalls(store).get(this.acc, chat.jid);
        if (!c) return nothing;
        if (c.state !== 'available') {
            return html`<div class="bar" role="alert">${icon('volumeUp', 16)}<span class="text error">${c.error}</span></div>`;
        }
        return html`<div class="bar" role="status">
            ${icon('volumeUp', 16)}
            <span class="text">${t('Voice · {n}', { n: c.participants })}${c.error ? html` · <span class="error">${c.error}</span>` : nothing}</span>
            <button class="btn join" @click=${() => void groupCalls(store).join(this.acc, chat.jid)}>${t('Join')}</button>
        </div>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-voice-banner': AimVoiceBanner;
    }
}
