import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { resourceOf } from '../state/secret-chats.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';
import { icon } from './icon.js';
import { startWith } from './secret-chat-flow.js';
import './sheet.js';

/**
 * "Start secret chat with…": the picker for a contact with several devices
 * online (GROUPCALLS.md §4.5). One row per full JID, the resource in bold
 * because it is what tells them apart; picking one is `otr start` and the
 * sheet closes. With one resource the flow never opens this.
 */
@customElement('aim-secret-chat-start')
export class AimSecretChatStart extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            ul {
                list-style: none;
                margin: 0;
                padding: 0;
            }

            li + li {
                border-top: var(--hairline-width) solid var(--hairline);
            }

            button.resource {
                display: flex;
                align-items: center;
                gap: 10px;
                width: 100%;
                padding: 10px 6px;
                text-align: left;
                border-radius: var(--radius-control);
            }

            button.resource:hover {
                background: var(--menu-hover);
            }

            .resource strong {
                display: block;
                font-weight: 600;
            }

            .resource small {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The contact's bare JID. */
    @property({ type: String }) jid = '';

    /** Their online full JIDs, as `otr resources` listed them. */
    @property({ attribute: false }) resources: string[] = [];

    override render() {
        return html`<aim-sheet heading=${t('Start secret chat')}>
            <p class="caption">
                ${t('A secret chat is with one device, not with an account. {jid} is online on several; pick the one to talk to.', { jid: this.jid })}
            </p>
            <ul>
                ${this.resources.map(
                    (full) => html`<li>
                        <button class="resource" @click=${() => this.#pick(full)}>
                            ${icon('lock', 18)}
                            <span>
                                <strong>${resourceOf(full) || full}</strong>
                                <small>${full}</small>
                            </span>
                        </button>
                    </li>`,
                )}
            </ul>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
        </aim-sheet>`;
    }

    #pick(full: string) {
        void startWith(this.store, this.acc, full);
        this.#close();
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('secret-chat-start', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const jid = String(props.jid ?? '');
    const resources = Array.isArray(props.resources) ? props.resources.map(String) : [];
    return html`<aim-secret-chat-start .store=${store} .acc=${acc} .jid=${jid} .resources=${resources}></aim-secret-chat-start>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-secret-chat-start': AimSecretChatStart;
    }
}
