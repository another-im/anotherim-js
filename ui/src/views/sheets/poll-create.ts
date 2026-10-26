import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import { t } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { icon } from '../icon.js';
import { registerSheet } from './registry.js';
import '../sheet.js';
import { errorText } from '../../state/observable.js';

/** Telegram's limits, which urn:tacky:poll:0 takes as its own (content spec §3.2). */
export const POLL_LIMITS = { question: 300, option: 100, min: 2, max: 12 } as const;

/** Whether a poll may be sent as written: a question, and 2 to 12 options with words, all within their lengths. */
export function pollReady(question: string, options: readonly string[]): boolean {
    const q = question.trim();
    const filled = options.map((o) => o.trim()).filter(Boolean);
    return (
        !!q &&
        q.length <= POLL_LIMITS.question &&
        filled.length >= POLL_LIMITS.min &&
        filled.length <= POLL_LIMITS.max &&
        filled.every((o) => o.length <= POLL_LIMITS.option)
    );
}

/**
 * "Poll", from the composer's attach menu (content spec §3.5): a question,
 * two to twelve options, "Several answers", and -- in a gateway's chat only,
 * where Telegram honours it -- "Anonymous". Send is `polls send`; the poll
 * arrives in the chat as its row. No quiz is made here.
 */
@customElement('aim-poll-create')
export class AimPollCreate extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            .option {
                display: flex;
                gap: 6px;
                align-items: center;
                margin-bottom: 8px;
            }

            .option input {
                flex: 1;
                min-width: 0;
            }

            .add-option {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                margin-bottom: 12px;
                color: var(--accent);
                font-weight: 600;
            }

            .tick input {
                margin: 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The chat the poll goes to. */
    @property({ type: String }) jid = '';
    /** A gateway's chat: "Anonymous" is offered, which only a gateway honours. */
    @property({ type: Boolean }) gateway = false;

    @state() private question = '';
    @state() private options: string[] = ['', ''];
    @state() private multiple = false;
    @state() private anonymous = false;
    @state() private error = '';
    @state() private busy = false;

    override render() {
        const ready = pollReady(this.question, this.options) && !this.busy;
        return html`<aim-sheet heading=${t('New poll')}>
            <form id="poll-create" @submit=${this.#send}>
                <label class="field">
                    <span>${t('Question')}</span>
                    <input
                        class="question"
                        type="text"
                        maxlength=${POLL_LIMITS.question}
                        .value=${this.question}
                        placeholder=${t('Ask a question')}
                        @input=${(e: Event) => (this.question = (e.target as HTMLInputElement).value)}
                    />
                </label>
                <span class="caption">${t('Options')}</span>
                ${this.options.map(
                    (o, i) => html`<div class="option">
                        <input
                            type="text"
                            class="option-text"
                            maxlength=${POLL_LIMITS.option}
                            .value=${o}
                            placeholder=${t('Option {n}', { n: i + 1 })}
                            aria-label=${t('Option {n}', { n: i + 1 })}
                            @input=${(e: Event) => this.#setOption(i, (e.target as HTMLInputElement).value)}
                        />
                        ${this.options.length > POLL_LIMITS.min
                            ? html`<button type="button" class="tool remove" title=${t('Remove option')} @click=${() => this.#remove(i)}>${icon('close', 18)}</button>`
                            : nothing}
                    </div>`,
                )}
                ${this.options.length < POLL_LIMITS.max
                    ? html`<button type="button" class="add-option" @click=${this.#add}>${icon('add', 18)}${t('Add an option')}</button>`
                    : nothing}
                <label class="tick">
                    <input type="checkbox" class="multiple" .checked=${this.multiple} @change=${(e: Event) => (this.multiple = (e.target as HTMLInputElement).checked)} />
                    ${t('Several answers')}
                </label>
                ${this.gateway
                    ? html`<label class="tick">
                          <input type="checkbox" class="anonymous" .checked=${this.anonymous} @change=${(e: Event) => (this.anonymous = (e.target as HTMLInputElement).checked)} />
                          ${t('Anonymous')}
                      </label>`
                    : nothing}
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" type="button" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" type="submit" form="poll-create" class="btn send" ?disabled=${!ready}>${t('Send')}</button>
        </aim-sheet>`;
    }

    #setOption(i: number, v: string) {
        this.options = this.options.map((o, k) => (k === i ? v : o));
    }

    #add = () => {
        if (this.options.length < POLL_LIMITS.max) this.options = [...this.options, ''];
        void this.updateComplete.then(() => [...this.renderRoot.querySelectorAll<HTMLInputElement>('.option-text')].at(-1)?.focus());
    };

    #remove(i: number) {
        this.options = this.options.filter((_, k) => k !== i);
    }

    #send = async (e: Event) => {
        e.preventDefault();
        if (!pollReady(this.question, this.options) || this.busy) return;
        this.busy = true;
        this.error = '';
        try {
            await this.store.api.wire.polls.send({
                acc: this.acc,
                jid: this.jid,
                question: this.question.trim(),
                options: this.options.map((o) => o.trim()).filter(Boolean),
                multiple: this.multiple ? 1 : 0,
                ...(this.gateway && this.anonymous ? { anonymous: 1 } : {}),
            });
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

registerSheet('poll-create', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-poll-create .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')} ?gateway=${!!props.gateway}></aim-poll-create>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-poll-create': AimPollCreate;
    }
}
