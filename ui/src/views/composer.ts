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
 *
 * Files arrive three ways, and all three end in the same `attach` event:
 *
 * - the paperclip, which is the one a reader looks for;
 * - **paste**, which is how a screenshot gets into a chat and is the reason
 *   the clipboard is read for files before it is read for text;
 * - drop, anywhere on the composer.
 *
 * Nothing is read here: a `File` is passed along as it is, and the upload
 * happens in `state/uploads.ts` where it can report progress.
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

            .attach {
                width: 40px;
                height: 40px;
                border-radius: 50%;
                color: var(--text-dim);
                display: grid;
                place-items: center;
                flex: 0 0 auto;
                font-size: 1.2em;
            }

            .attach:hover {
                background: var(--menu-hover);
                color: var(--text-primary);
            }

            input[type='file'] {
                display: none;
            }

            /* A drop anywhere on the composer counts, so the whole of it says so. */
            :host([dragging]) {
                outline: 2px dashed var(--accent);
                outline-offset: -4px;
            }
        `,
    ];

    @property({ type: String }) placeholder = 'Write a message';

    @property({ type: Boolean }) disabled = false;

    @state() private draft = '';

    @query('textarea') private area!: HTMLTextAreaElement;

    @query('input[type=file]') private picker!: HTMLInputElement;

    /** Put the caret in the box; the chat view calls this when a chat opens. */
    override focus(): void {
        this.area?.focus();
    }

    override render() {
        return html`<form
            @submit=${this.#onSubmit}
            @dragover=${this.#onDragOver}
            @dragleave=${this.#onDragLeave}
            @drop=${this.#onDrop}
        >
            <label class="sr-only" for="draft">Message</label>
            <input type="file" multiple @change=${this.#onPicked} />
            <button class="attach" type="button" ?disabled=${this.disabled} title="Attach a file" @click=${this.#pick}>
                <span aria-hidden="true">\u{1f4ce}</span><span class="sr-only">Attach a file</span>
            </button>
            <textarea
                id="draft"
                rows="1"
                placeholder=${this.placeholder}
                ?disabled=${this.disabled}
                .value=${this.draft}
                @input=${this.#onInput}
                @keydown=${this.#onKeydown}
                @paste=${this.#onPaste}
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

    // -- files ---------------------------------------------------------

    #pick() {
        this.picker?.click();
    }

    #onPicked(e: Event) {
        const input = e.target as HTMLInputElement;
        this.#attach(input.files);
        // Cleared, or picking the same file twice in a row fires no `change`.
        input.value = '';
    }

    /**
     * A paste that carries files is an attachment, and only then.
     *
     * Checked before the text, because a copied *file* puts both a file and
     * its name on the clipboard: reading the text first pastes "screenshot.png"
     * into the message and loses the picture. `preventDefault` stops the name
     * arriving as well.
     */
    #onPaste(e: ClipboardEvent) {
        const data = e.clipboardData;
        if (!data) return;
        const files = [...data.files];
        if (!files.length) return;
        e.preventDefault();
        this.#attach(files);
    }

    #onDragOver(e: DragEvent) {
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        this.toggleAttribute('dragging', true);
    }

    #onDragLeave() {
        this.toggleAttribute('dragging', false);
    }

    #onDrop(e: DragEvent) {
        this.toggleAttribute('dragging', false);
        const files = e.dataTransfer?.files;
        if (!files?.length) return;
        e.preventDefault();
        this.#attach(files);
    }

    #attach(files: FileList | File[] | null) {
        const list = [...(files ?? [])];
        if (!list.length || this.disabled) return;
        this.dispatchEvent(new CustomEvent('attach', { detail: { files: list }, bubbles: true, composed: true }));
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-composer': AimComposer;
    }
}
