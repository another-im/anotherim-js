import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { isPm } from '../state/muc-pm.js';
import { mailChats } from '../state/chatmail.js';
import { openPgp } from '../state/openpgp.js';
import { personNameOf } from '../state/person-name.js';
import type { Store } from '../state/store.js';
import { gateStyles, registerComposerGate } from './composer-gates.js';
import { sharedStyles } from './shared-styles.js';

/*
 * A chat OpenPGP or Delta Chat seals that cannot be written to now, in the
 * composer's place: one line why and the way on, never one that sends in the
 * clear.
 */

registerComposerGate(({ store, acc, chat }) => {
    if (isPm(chat)) return null;
    const mail = mailChats(store);
    const pgp = openPgp(store);
    if (mail.carries(acc, chat.jid)) {
        if (!pgp.switchesKnown(acc)) return null;
        if (!mail.on(acc)) {
            return html`<aim-sealed-gate why="chatmail-off" .store=${store} .acc=${acc} .jid=${chat.jid} ?can=${pgp.built('chatmail')}></aim-sealed-gate>`;
        }
        // No key and no exchange under way: an invite is the only way on.
        const c = chat.groupchat ? null : mail.contact(acc, chat.jid);
        const j = mail.joining(acc, chat.jid);
        if (c && !c.fpr && (!j || j.step === 'failed')) return html`<aim-sealed-gate why="no-key" .store=${store} .acc=${acc} .jid=${chat.jid} can></aim-sealed-gate>`;
        return null;
    }
    if (!chat.groupchat && pgp.chosenOff(acc, chat.jid)) return html`<aim-sealed-gate why="openpgp-off" .store=${store} .acc=${acc} .jid=${chat.jid} can></aim-sealed-gate>`;
    return null;
});

@customElement('aim-sealed-gate')
export class AimSealedGate extends LitElement {
    static override styles = [
        sharedStyles,
        gateStyles,
        css`
            :host {
                flex-wrap: wrap;
            }

            .why {
                flex: 1;
                min-width: 10em;
                overflow-wrap: anywhere;
            }

            /* Both answers on one line, under the words where they do not fit beside them. */
            .ways {
                display: flex;
                gap: 8px;
                margin-inline-start: auto;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @property({ type: String, reflect: true }) why: 'chatmail-off' | 'openpgp-off' | 'no-key' = 'no-key';

    /** Whether there is a way on here: a build without the module has none. */
    @property({ type: Boolean }) can = false;

    override render() {
        const name = personNameOf(this.store, this.acc, this.jid);
        const words =
            this.why === 'chatmail-off'
                ? t('You can read this chat. To write, turn Delta Chat on.')
                : this.why === 'openpgp-off'
                  ? t('This chat uses OpenPGP, which is off.')
                  : t('Exchange invites with {name} to write here.', { name });
        return html`<span class="why" role="status">${words}</span>${this.can ? html`<span class="ways">${this.#ways()}</span>` : nothing}`;
    }

    #ways() {
        if (this.why === 'no-key') {
            return html`<button type="button" class="btn invite" @click=${() => this.store.ui.open('invite', { acc: this.acc, network: 'chatmail' })}>${t('Invite')}</button>`;
        }
        const module = this.why === 'chatmail-off' ? 'chatmail' : 'openpgp';
        return html`${module === 'openpgp'
                ? html`<button type="button" class="btn btn--quiet other" @click=${() => void openPgp(this.store).setChat(this.acc, this.jid, false)}>${t("Don't use it here")}</button>`
                : nothing}
            ${openPgp(this.store).built(module) ? html`<button
                type="button"
                class="btn turn-on"
                @click=${() => {
                    openPgp(this.store).setOn(this.acc, module, true);
                    this.store.ui.open('encryption-info', { acc: this.acc, jid: this.acc, setup: true });
                }}
            >
                ${t('Turn on')}
            </button>` : nothing}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-sealed-gate': AimSealedGate;
    }
}
