import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { AppState, Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { menuItems } from './menus.js';
import { startSecretChat } from './secret-chat-flow.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './avatar.js';
import './sheet.js';

/** What the two of you share, as the roster has it (`ContactDetailsPage.qml` `sharingNote`). */
export function sharingNote(subscription = '', ask = ''): string {
    if (subscription === 'both') return t("You can each see the other's status.");
    if (subscription === 'to') return t('You see their status. They cannot see yours.');
    if (subscription === 'from') return t('They see your status. You cannot see theirs.');
    if (ask === 'subscribe') return t('Waiting for them to approve your request.');
    return t("Neither of you can see the other's status.");
}

/**
 * One contact: `ContactDetailsPage.qml`. Who the roster says they are, what
 * the two of you share, and what we make of each of their OMEMO devices --
 * with this device's own fingerprint beside them, since verifying runs both
 * ways and the key they will read back belongs on the same screen.
 *
 * Trust is written the moment it is picked (the trust list's business), and
 * nothing else here is editable, so there is nothing to save. Blind trust is
 * absent on purpose: it is the account's setting, not one conversation's.
 */
@customElement('aim-contact-details')
export class AimContactDetails extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            .top {
                display: flex;
                justify-content: center;
                margin-bottom: 14px;
                --size: 112px;
            }

            .fact {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }

            .fact > span {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .fact > strong {
                display: block;
                font-weight: normal;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .unset {
                color: var(--text-dim);
            }

            .caption {
                margin: 0;
            }

            .request {
                justify-self: start;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @state() private snapshot!: AppState;

    @state() private ownFingerprint = '';

    #unsubscribe: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.snapshot = this.store.state;
        this.#unsubscribe = [
            this.store.subscribe((s) => (this.snapshot = s)),
            // Our own key arrives only once the account has connected, and a
            // reconnect may have minted a new one.
            this.store.onConnected((acc) => acc === this.acc && void this.#readOwn()),
        ];
        void this.#readOwn();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const fn of this.#unsubscribe) fn();
        this.#unsubscribe = [];
    }

    async #readOwn() {
        try {
            this.ownFingerprint = (await this.store.api.omemoOwnFingerprint(this.acc)) ?? '';
        } catch {
            // No key yet is what the caption below says; nothing to add.
        }
    }

    override render() {
        const s = this.snapshot;
        // The chat list's record is the roster's; the roster itself stands in
        // for a contact the list has not drawn yet.
        const entry = s.chats.find((c) => c.jid === this.jid);
        const item = s.roster.find((r) => r.jid === this.jid);
        const name = entry?.name || item?.name || '';
        const subscription = entry?.subscription ?? item?.subscription ?? '';
        const ask = entry?.ask ?? item?.ask ?? '';
        const rostered = entry ? entry.source === 'roster' : !!item;
        // Their presence is what lets messages through where the server
        // refuses strangers (docs/discovery.md); asking is the one thing to
        // do here until they answer.
        const canAsk = subscription !== 'to' && subscription !== 'both' && ask !== 'subscribe';
        return html`<aim-sheet heading=${t('Contact details')}>
            <div class="top"><aim-avatar .acc=${this.acc} .jid=${this.jid} .name=${name || this.jid}></aim-avatar></div>

            <section class="card">
                <div class="fact">
                    <span>${t('XMPP address')}</span>
                    <strong class="jid">${this.jid}</strong>
                </div>
                <div class="fact">
                    <span>${t('Name')}</span>
                    <strong class="name ${name ? '' : 'unset'}">${name || t('Not set')}</strong>
                </div>
                <div class="rule"></div>
                <div class="fact">
                    <strong class="standing">${rostered ? t('In your contacts') : t('Not in your contacts')}</strong>
                    <p class="caption sharing">
                        ${rostered
                            ? sharingNote(subscription, ask)
                            : t('You have a conversation with them but have never added them.')}
                    </p>
                </div>
                ${canAsk
                    ? html`<button
                          class="btn request"
                          @click=${() => chatActions(this.store).addContact(this.acc, this.jid, name)}
                      >
                          ${rostered ? t('Ask to see their status') : t('Send contact request')}
                      </button>`
                    : nothing}
                <button class="btn btn--quiet secret-chat" @click=${() => void startSecretChat(this.store, this.acc, this.jid)}>
                    Start secret chat
                </button>
            </section>

            ${this.#actions()}

            <section class="card">
                <h3>${t('Their devices')}</h3>
                <p class="caption">${t('Compare a key with them over another channel before trusting it.')}</p>
                <aim-trust-list .store=${this.store} .acc=${this.acc} .jid=${this.jid}></aim-trust-list>
            </section>

            <section class="card">
                <h3>${t('This device')}</h3>
                ${this.ownFingerprint
                    ? html`<aim-fingerprint .value=${this.ownFingerprint}></aim-fingerprint>`
                    : html`<p class="caption">${t('This device gets its key once the account has connected.')}</p>`}
            </section>
        </aim-sheet>`;
    }

    /** What features offer to do with this contact (`contribute('contact-details', …)`): "Send money…", say. */
    #actions() {
        const items = menuItems('contact-details', { acc: this.acc, jid: this.jid }, this.store);
        if (!items.length) return nothing;
        return html`<section class="card actions">
            ${items.map(
                (i) => html`<button class="btn btn--quiet action" ?disabled=${i.disabled} @click=${() => i.run()}>${i.label}</button>`,
            )}
        </section>`;
    }
}

registerSheet('contact-details', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-contact-details .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-contact-details>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-contact-details': AimContactDetails;
    }
}
