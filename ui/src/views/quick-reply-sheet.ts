import { mailChats } from '../state/chatmail.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { drafts } from '../state/drafts.js';
import { errorText } from '../state/observable.js';
import { askOfflineSend } from '../state/offline-send.js';
import { QUICK_LABEL_MAX, QUICK_MAX, addLabel, quickChat, quickReplies } from '../state/quick-replies.js';
import type { Store } from '../state/store.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { contribute } from './menus.js';
import { sharedStyles } from './shared-styles.js';
import { registerDialog } from './sheets/registry.js';
import './sheet.js';

/**
 * "Quick replies" in the composer's attach menu (XEP-0439, the sending
 * side; state/quick-replies.ts): the composer's words go out with up to
 * eight reply chips, each label the words sent back, and up to eight
 * buttons, whose presses come back to us as `message <ActionSelected>`.
 * The words are the draft's: typed here they stay in the composer, and a
 * send empties both.
 */
@customElement('aim-quick-reply-sheet')
export class AimQuickReplySheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            textarea {
                width: 100%;
                min-height: 64px;
                max-height: 160px;
                resize: vertical;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
                box-sizing: border-box;
            }

            textarea:focus-visible {
                border-color: var(--accent);
                outline: none;
            }

            .list {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin: 0 0 8px;
                padding: 0;
                list-style: none;
            }

            .list:empty {
                display: none;
            }

            .item {
                display: inline-flex;
                align-items: center;
                gap: 2px;
                max-width: 100%;
                min-width: 0;
                padding: 2px 2px 2px 10px;
                border: var(--hairline-width) solid var(--hairline);
                background: var(--field);
                font-size: var(--font-size-small);
            }

            .responses .item {
                border-radius: 999px;
            }

            .actions .item {
                border-radius: var(--radius-control);
                font-weight: 600;
            }

            .item .label {
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .item button {
                display: inline-flex;
                flex: none;
                padding: 3px;
                border-radius: 999px;
                color: var(--text-dim);
            }

            .item button:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            .row-inline {
                margin-bottom: 12px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @property({ type: String }) jid = '';

    @state() private responses: string[] = [];
    @state() private actions: string[] = [];
    @state() private newResponse = '';
    @state() private newAction = '';
    @state() private error = '';
    @state() private busy = false;
    #unsub: (() => void) | null = null;

    override connectedCallback() {
        super.connectedCallback();
        // The words are the draft's, so another device's (or the composer's) change shows here.
        this.#unsub = drafts(this.store).subscribe(() => this.requestUpdate());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsub?.();
        this.#unsub = null;
    }

    get #text(): string {
        return drafts(this.store).get(this.acc, this.jid).text;
    }

    override render() {
        const offers = this.responses.length + this.actions.length > 0 || !!this.newResponse.trim() || !!this.newAction.trim();
        const can = !!this.#text.trim() && offers && !this.busy;
        return html`<aim-sheet data-sheet="quick-reply" heading=${t('Quick replies')}>
            <form id="quick-reply" @submit=${this.#send}>
                <label class="field">
                    <span>${t('Message')}</span>
                    <textarea
                        class="text"
                        rows="3"
                        .value=${this.#text}
                        @input=${(e: Event) => drafts(this.store).setText(this.acc, this.jid, (e.target as HTMLTextAreaElement).value)}
                    ></textarea>
                </label>
                ${this.#part('responses', t('Replies'), t('Add a reply'), this.responses, this.newResponse)}
                ${this.#part('actions', t('Buttons'), t('Add a button'), this.actions, this.newAction)}
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" type="button" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" type="button" class="btn send" ?disabled=${!can} @click=${this.#send}>${t('Send')}</button>
        </aim-sheet>`;
    }

    #part(which: 'responses' | 'actions', heading: string, placeholder: string, list: readonly string[], typed: string) {
        const full = list.length >= QUICK_MAX;
        return html`<div class="field ${which}">
            <span>${heading}</span>
            <ul class="list">
                ${list.map(
                    (l, i) => html`<li class="item">
                        <span class="label" title=${l}>${l}</span>
                        <button type="button" class="remove" aria-label=${t('Remove {name}', { name: l })} @click=${() => this.#remove(which, i)}>
                            ${icon('close', 14)}
                        </button>
                    </li>`,
                )}
            </ul>
            <div class="row-inline">
                <input
                    type="text"
                    class="new"
                    maxlength=${QUICK_LABEL_MAX}
                    placeholder=${placeholder}
                    aria-label=${placeholder}
                    ?disabled=${full}
                    .value=${typed}
                    @input=${(e: Event) => this.#typed(which, (e.target as HTMLInputElement).value)}
                    @keydown=${(e: KeyboardEvent) => {
                        if (e.key !== 'Enter' || e.isComposing) return;
                        e.preventDefault();
                        this.#add(which);
                    }}
                />
                <button type="button" class="btn btn--quiet add" aria-label=${placeholder} ?disabled=${full || !typed.trim()} @click=${() => this.#add(which)}>
                    ${t('Add')}
                </button>
            </div>
        </div>`;
    }

    #typed(which: 'responses' | 'actions', v: string) {
        if (which === 'responses') this.newResponse = v;
        else this.newAction = v;
    }

    #add(which: 'responses' | 'actions') {
        if (which === 'responses') {
            this.responses = addLabel(this.responses, this.newResponse);
            this.newResponse = '';
        } else {
            this.actions = addLabel(this.actions, this.newAction);
            this.newAction = '';
        }
    }

    #remove(which: 'responses' | 'actions', i: number) {
        if (which === 'responses') this.responses = this.responses.filter((_, j) => j !== i);
        else this.actions = this.actions.filter((_, j) => j !== i);
    }

    #send = async (e: Event) => {
        e.preventDefault();
        // A label typed and not added yet goes too: Send means what is on the screen.
        if (this.newResponse.trim()) this.#add('responses');
        if (this.newAction.trim()) this.#add('actions');
        const text = this.#text.trim();
        if (!text || (!this.responses.length && !this.actions.length) || this.busy) return;
        // Offline, asked first as every other send is (state/offline-send.ts).
        this.busy = true;
        if (!(await askOfflineSend(this.store, this.acc))) {
            this.busy = false;
            return;
        }
        this.error = '';
        try {
            await quickReplies(this.store).send(this.acc, this.jid, text, this.responses, this.actions);
            this.#close();
        } catch (err) {
            this.error = errorText(err);
        } finally {
            this.busy = false;
        }
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

// The attach menu's entry, after Location and Contact.
contribute('attach', 300, ({ acc, chat }, store) => [
    quickReplies(store).canSend &&
        quickChat(chat) &&
        !mailChats(store).carries(acc, chat.jid) && {
            label: t('Quick replies'),
            icon: 'chatBubble',
            run: () => store.ui.open('quick-reply', { acc, jid: chat.jid }),
        },
]);

registerDialog('quick-reply', { surfaces: ['modal'], width: '420px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-quick-reply-sheet .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-quick-reply-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-quick-reply-sheet': AimQuickReplySheet;
    }
}
