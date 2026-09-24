import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { shortJid } from '../format.js';
import { registerSheet } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "Forward to": the account's chats, minus the one the message is in --
 * `ForwardSheet.qml`. Picking one is the whole of it: tacky forwards from its
 * own row (a `<forwarded>` wrapper with a fallback body, or a native forward on
 * a Telegram account), and the copy arrives in the target as a `<New>`.
 */
@customElement('aim-forward-sheet')
export class AimForwardSheet extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            li button {
                display: flex;
                align-items: center;
                gap: 10px;
                width: 100%;
                padding: 10px 8px;
                border-radius: var(--radius-control);
                text-align: left;
            }

            li button:hover,
            li button:focus-visible {
                background: var(--menu-hover);
            }

            .name {
                flex: 1;
                min-width: 0;
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .glyph {
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) chat = '';
    @property({ type: Number }) timestamp = 0;
    @property({ attribute: false }) close: () => void = () => {};

    override render() {
        const targets = this.store.state.chats.filter((c) => c.jid !== this.chat);
        return html`<aim-sheet heading=${t('Forward to')} style="--sheet-width: 380px">
            ${targets.length
                ? html`<ul>
                      ${targets.map(
                          (c) => html`<li>
                              <button @click=${() => this.#pick(c.jid)}>
                                  <span class="glyph">${icon(c.groupchat ? 'group' : 'send', 18)}</span>
                                  <span class="name">${c.name || shortJid(c.jid)}</span>
                              </button>
                          </li>`,
                      )}
                  </ul>`
                : html`<p class="dim">${t('No other chats yet.')}</p>`}
            <button slot="actions" class="btn btn--quiet" @click=${this.close}>${t('Cancel')}</button>
        </aim-sheet>`;
    }

    #pick(to: string) {
        this.store.api.messageForward(this.acc, this.chat, this.timestamp, to);
        this.close();
    }
}

registerSheet(
    'forward',
    (props, { store, close }) => html`<aim-forward-sheet
        .store=${store}
        .acc=${String(props.acc ?? '')}
        .chat=${String(props.chat ?? '')}
        .timestamp=${Number(props.timestamp ?? 0)}
        .close=${close}
    ></aim-forward-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-forward-sheet': AimForwardSheet;
    }
}
