import { LitElement, css, html } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { bareJid, plausibleJid } from './jid.js';
import './sheet.js';

/**
 * "New chat": `NewChatSheet.qml`, the Tk GUI's newchatdialog down to its
 * "Add to my contacts" tick. Adding is offered rather than assumed -- a
 * one-off reply to a stranger should not put them in the roster -- but it is
 * on by default, which is what starting a chat usually means.
 *
 * The chat opens either way; the row the roster write produces arrives on its
 * own, carrying the name back.
 */
@customElement('aim-new-chat-sheet')
export class AimNewChatSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private jid = '';
    @state() private name = '';
    @state() private add = true;

    override render() {
        const target = bareJid(this.jid);
        const ok = plausibleJid(target);
        return html`<aim-sheet heading=${t('New chat')}>
            <form id="new-chat" @submit=${this.#submit}>
                <label class="field">
                    <span>${t('Jabber ID')}</span>
                    <input
                        id="new-chat-jid"
                        type="email"
                        autofocus
                        autocomplete="off"
                        placeholder="someone@example.com"
                        .value=${this.jid}
                        @input=${(e: Event) => (this.jid = (e.target as HTMLInputElement).value)}
                    />
                </label>
                <label class="field">
                    <span>${t('Name (optional)')}</span>
                    <input
                        id="new-chat-name"
                        type="text"
                        placeholder=${t('what to call them')}
                        .value=${this.name}
                        @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                    />
                </label>
                <label class="tick">
                    <input
                        id="new-chat-add"
                        type="checkbox"
                        .checked=${this.add}
                        @change=${(e: Event) => (this.add = (e.target as HTMLInputElement).checked)}
                    />
                    ${t('Add to my contacts')}
                </label>
            </form>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn start" form="new-chat" type="submit" ?disabled=${!ok}>${t('Start chat')}</button>
        </aim-sheet>`;
    }

    #submit = (e: Event) => {
        e.preventDefault();
        const jid = bareJid(this.jid);
        if (!plausibleJid(jid)) return;
        if (this.add) chatActions(this.store).addContact(this.acc, jid, this.name.trim());
        void this.store.openChat(jid);
        this.#close();
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('new-chat', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-new-chat-sheet .store=${store} .acc=${acc}></aim-new-chat-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-new-chat-sheet': AimNewChatSheet;
    }
}
