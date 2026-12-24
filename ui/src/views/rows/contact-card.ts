import { LitElement, css, html, nothing } from 'lit';
import { keyOf } from '../../protocol/message-key.js';
import { customElement, property } from 'lit/decorators.js';
import type { Message } from '../../protocol/model.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { icon } from '../icon.js';
import { cardEvent, cardStyles } from './card-styles.js';
import '../avatar.js';
import { shownJid } from '../../protocol/jid.js';

/**
 * A shared contact (https://ns.another.im/contact/0, libtacky's content `contact`): the
 * picture when the card names a JID, the name the sender gave it, the JID
 * and the phones. Message opens the chat with the JID; Add contact opens
 * the Add contact sheet with the JID (or, for phones alone, the first
 * phone, which a gateway may reach) typed in. Nothing is added without the
 * reader's tap: the name is only the sender's word.
 */
@customElement('aim-contact-card')
export class AimContactCard extends LitElement {
    static override styles = [
        sharedStyles,
        cardStyles,
        css`
            aim-avatar {
                flex: none;
                --size: 40px;
            }

            .tel {
                align-self: flex-start;
                padding: 0;
                color: var(--accent);
                font-size: var(--font-size-small);
                cursor: pointer;
            }

            .tel:hover {
                text-decoration: underline;
            }
        `,
    ];

    @property({ attribute: false }) message: Message | null = null;
    /** The account, for the picture. */
    @property() acc = '';
    /** The JID is in the roster already: no Add contact. */
    @property({ type: Boolean }) known = false;

    override render() {
        const m = this.message;
        const c = m?.content;
        if (!m || c?.type !== 'contact') return nothing;
        const jid = (c.jid ?? '').trim();
        const tel = (c.tel ?? []).map((x) => String(x).trim()).filter(Boolean);
        const name = (c.name ?? '').trim() || shownJid(jid) || tel[0] || t('Contact');
        const own = !!jid && jid === this.acc;
        const add = jid || tel[0] || '';
        return html`<div class="card">
                ${jid ? html`<aim-avatar .acc=${this.acc} .jid=${jid} .name=${name}></aim-avatar>` : html`<span class="glyph">${icon('contactCard', 22)}</span>`}
                <div class="what">
                    <span class="title">${name}</span>
                    ${jid && shownJid(jid) !== name ? html`<span class="line jid">${shownJid(jid)}</span>` : nothing}
                    ${tel.map(
                        (n) =>
                            html`<button class="tel" type="button" title=${t('Copy')} @click=${() => cardEvent(this, keyOf(m), { action: 'copy', text: n })}>${n}</button>`,
                    )}
                </div>
            </div>
            ${!own && (jid || add)
                ? html`<div class="actions">
                      ${jid
                          ? html`<button class="act message" type="button" @click=${() => cardEvent(this, keyOf(m), { action: 'open-chat', jid, name: (c.name ?? '').trim() })}>
                                ${icon('chatBubble', 14)}${t('Message')}
                            </button>`
                          : nothing}
                      ${add && !this.known
                          ? html`<button class="act add" type="button" @click=${() => cardEvent(this, keyOf(m), { action: 'add-contact', text: add, name: (c.name ?? '').trim() })}>
                                ${icon('personAdd', 14)}${t('Add contact')}
                            </button>`
                          : nothing}
                  </div>`
                : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-contact-card': AimContactCard;
    }
}
