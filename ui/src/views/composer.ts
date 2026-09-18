import { LitElement, css, html } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { sharedStyles } from './shared-styles.js';

/**
 * The message input. Enter sends, Shift+Enter breaks a line, and the box grows
 * with the text up to a cap -- the same bargain every chat client makes and the
 * one Converse's `message-form` makes too.
 *
 * It sends a `compose` event and clears; it never talks to the backend, so a
 * send that fails is reported on the message row where the failure is, not
 * here where the text is already gone.
 */
@customElement('aim-composer')
export class AimComposer extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
                padding: 8px var(--gutter) 12px;
                background: var(--surface);
                border-top: var(--hairline-width) solid var(--hairline);
            }

            form {
                display: flex;
                gap: 8px;
                align-items: flex-end;
            }

            textarea {
                flex: 1;
                min-height: 40px;
                max-height: 40vh;
                padding: 10px 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: 20px;
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                resize: none;
                overflow-y: auto;
            }

            textarea:focus-visible {
                border-color: var(--accent);
                outline: none;
            }

            .send {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                background: var(--accent);
                color: var(--text-on-accent);
                display: grid;
                place-items: center;
                flex: 0 0 auto;
            }

            .send:hover {
                background: var(--accent-deep);
            }

            .send:disabled {
                opacity: 0.45;
                cursor: default;
            }
        `,
    ];

    @property({ type: String }) placeholder = 'Write a message';

    @property({ type: Boolean }) disabled = false;

    @state() private draft = '';

    @query('textarea') private area!: HTMLTextAreaElement;

    /** Put the caret in the box; the chat view calls this when a chat opens. */
    override focus(): void {
        this.area?.focus();
    }

    override render() {
        return html`<form @submit=${this.#onSubmit}>
            <label class="sr-only" for="draft">Message</label>
            <textarea
                id="draft"
                rows="1"
                placeholder=${this.placeholder}
                ?disabled=${this.disabled}
                .value=${this.draft}
                @input=${this.#onInput}
                @keydown=${this.#onKeydown}
            ></textarea>
            <button class="send" type="submit" ?disabled=${this.disabled || !this.draft.trim()} title="Send">
                <span aria-hidden="true">➤</span><span class="sr-only">Send</span>
            </button>
        </form>`;
    }

    #onInput(e: Event) {
        const el = e.target as HTMLTextAreaElement;
        this.draft = el.value;
        // Measure from scratch: shrinking needs the height released first.
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
    }

    #onKeydown(e: KeyboardEvent) {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        this.#fire();
    }

    #onSubmit(e: Event) {
        e.preventDefault();
        this.#fire();
    }

    #fire() {
        const body = this.draft.trim();
        if (!body) return;
        this.draft = '';
        if (this.area) this.area.style.height = 'auto';
        this.dispatchEvent(new CustomEvent('compose', { detail: { body }, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-composer': AimComposer;
    }
}
