import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { QueuedFile } from '../state/drafts.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';

/** The strip over the field: what is being answered, or that an edit is up. */
export interface ComposerBanner {
    title: string;
    /** One line of the target; empty for an edit, whose words are in the field. */
    body: string;
    /** What the cancel button says to a screen reader. */
    cancel: string;
}

/** The padlock beside the field, once the chat's OMEMO switch is known. */
export interface ComposerLock {
    on: boolean;
}

/**
 * The message input. Enter sends, Shift+Enter breaks a line, and the box grows
 * with the text up to a cap -- the same bargain every chat client makes and the
 * one Converse's `message-form` makes too.
 *
 * It sends a `compose` event and clears; it never talks to the backend, so a
 * send that fails is reported on the message row where the failure is, not
 * here where the text is already gone.
 *
 * The draft itself lives with the chat (`state/drafts.ts`), so `value` seeds
 * the field and `draft-input` reports every change back -- seeded rather than
 * bound, as `ChatPage.qml` does it, so typing never fights a binding. Over the
 * field sit the reply-or-edit banner and the tray of queued files; beside it,
 * for a 1:1, the OMEMO padlock (tap toggles, right-click or long press asks
 * for its menu).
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

            .banner {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 0 0 8px;
                margin-bottom: 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .banner .bar {
                width: 3px;
                align-self: stretch;
                border-radius: 1.5px;
                background: var(--accent);
                flex: 0 0 auto;
            }

            .banner .text {
                flex: 1;
                min-width: 0;
                display: block;
            }

            .banner strong,
            .banner span {
                display: block;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .banner strong {
                color: var(--accent-deep);
                font-size: var(--font-size-small);
            }

            .banner span {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .x {
                width: 28px;
                height: 28px;
                border-radius: 50%;
                display: grid;
                place-items: center;
                color: var(--text-dim);
                flex: 0 0 auto;
            }

            .x:hover {
                background: var(--menu-hover);
            }

            /* Not an album: tacky attaches one file to a message, so three here are three rows. */
            .tray {
                display: flex;
                gap: 8px;
                overflow-x: auto;
                padding-bottom: 8px;
                margin-bottom: 8px;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .tile {
                position: relative;
                width: 68px;
                height: 68px;
                flex: 0 0 auto;
                border-radius: var(--radius-control);
                background: var(--field);
                overflow: hidden;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 2px;
                padding: 4px;
                color: var(--text-dim);
            }

            .tile img {
                display: block;
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                object-fit: cover;
            }

            .tile .name {
                display: block;
                width: 100%;
                font-size: var(--font-size-tiny);
                text-align: center;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }

            .tile .x {
                position: absolute;
                top: 2px;
                right: 2px;
                width: 22px;
                height: 22px;
                background: var(--surface);
                box-shadow: var(--shadow-raised);
            }

            .lock {
                width: 32px;
                height: 40px;
                display: grid;
                place-items: center;
                flex: 0 0 auto;
                border-radius: var(--radius-control);
            }

            .lock:hover {
                background: var(--menu-hover);
            }

            /* Open is the setting that gives something up, so it wears the warning. */
            .lock--off {
                color: var(--warning);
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

    /** The chat's draft, which seeds the field whenever it changes from outside. */
    @property({ type: String }) value = '';

    @property({ attribute: false }) banner: ComposerBanner | null = null;

    /** An edit is up: the tray does not go with it, so only words can send. */
    @property({ type: Boolean }) editing = false;

    /** Files waiting to go with the next send. */
    @property({ attribute: false }) tray: QueuedFile[] = [];

    /** The OMEMO padlock, or null where there is none to draw (a room, or not known yet). */
    @property({ attribute: false }) lock: ComposerLock | null = null;

    @state() private draft = '';

    #pressTimer: ReturnType<typeof setTimeout> | undefined;

    @query('textarea') private area!: HTMLTextAreaElement;

    @query('input[type=file]') private picker!: HTMLInputElement;

    /** Put the caret in the box; the chat view calls this when a chat opens. */
    override focus(): void {
        this.area?.focus();
    }

    override willUpdate(changed: PropertyValues<this>) {
        if (changed.has('value') && this.value !== this.draft) {
            this.draft = this.value;
            // The height follows the new text once it is in the box.
            this.updateComplete.then(() => this.#fit());
        }
    }

    override render() {
        const canSend = !!this.draft.trim() || (this.tray.length > 0 && !this.editing);
        return html`${this.#banner()} ${this.#tray()}
            <form
            @submit=${this.#onSubmit}
            @dragover=${this.#onDragOver}
            @dragleave=${this.#onDragLeave}
            @drop=${this.#onDrop}
        >
            <label class="sr-only" for="draft">Message</label>
            <input type="file" multiple @change=${this.#onPicked} />
            ${this.lock ? this.#lock(this.lock) : nothing}
            <button class="attach" type="button" ?disabled=${this.disabled} title="Attach a file" @click=${this.#pick}>
                ${icon('attachFile')}<span class="sr-only">Attach a file</span>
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
            <button class="send" type="submit" ?disabled=${this.disabled || !canSend} title="Send">
                ${icon('send')}<span class="sr-only">Send</span>
            </button>
        </form>`;
    }

    #banner() {
        const b = this.banner;
        if (!b) return nothing;
        return html`<div class="banner" role="status">
            <span class="bar"></span>
            <span class="text">
                <strong>${b.title}</strong>
                ${b.body ? html`<span>${b.body}</span>` : nothing}
            </span>
            <button class="x" type="button" title=${b.cancel} @click=${() => this.#fire('cancel-banner', {})}>
                ${icon('close', 16)}<span class="sr-only">${b.cancel}</span>
            </button>
        </div>`;
    }

    #tray() {
        if (!this.tray.length) return nothing;
        return html`<div class="tray">
            ${this.tray.map(
                (f) => html`<div class="tile" title=${f.name}>
                    ${f.preview
                        ? html`<img src=${f.preview} alt=${f.name} />`
                        : html`${icon('attachFile', 20)}<span class="name">${f.name}</span>`}
                    <button
                        class="x"
                        type="button"
                        title=${`Remove ${f.name}`}
                        @click=${() => this.#fire('unattach', { id: f.id })}
                    >
                        ${icon('close', 14)}<span class="sr-only">Remove ${f.name}</span>
                    </button>
                </div>`,
            )}
        </div>`;
    }

    /** Beside the box, because it says how what is typed will go out. */
    #lock(lock: ComposerLock) {
        const title = lock.on ? 'Encrypted with OMEMO; tap to send in the clear' : 'Not encrypted; tap to encrypt';
        return html`<button
            class="lock ${lock.on ? '' : 'lock--off'}"
            type="button"
            title=${title}
            aria-pressed=${lock.on ? 'true' : 'false'}
            @click=${() => this.#fire('toggle-lock', {})}
            @contextmenu=${(e: MouseEvent) => {
                e.preventDefault();
                this.#fire('lock-menu', { x: e.clientX, y: e.clientY });
            }}
            @pointerdown=${(e: PointerEvent) => {
                if (e.pointerType !== 'touch') return;
                const { clientX: x, clientY: y } = e;
                clearTimeout(this.#pressTimer);
                this.#pressTimer = setTimeout(() => this.#fire('lock-menu', { x, y }), 500);
            }}
            @pointerup=${() => clearTimeout(this.#pressTimer)}
            @pointercancel=${() => clearTimeout(this.#pressTimer)}
        >
            ${icon(lock.on ? 'lock' : 'lockOpen')}<span class="sr-only">${title}</span>
        </button>`;
    }

    #onInput(e: Event) {
        const el = e.target as HTMLTextAreaElement;
        this.draft = el.value;
        this.#fit();
        this.#fire('draft-input', { text: el.value });
    }

    /** Measure from scratch: shrinking needs the height released first. */
    #fit() {
        const el = this.area;
        if (!el) return;
        el.style.height = 'auto';
        if (el.value) el.style.height = `${el.scrollHeight}px`;
    }

    #fire(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }

    #onKeydown(e: KeyboardEvent) {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        this.#send();
    }

    #onSubmit(e: Event) {
        e.preventDefault();
        this.#send();
    }

    #send() {
        const body = this.draft.trim();
        if (!body && (!this.tray.length || this.editing)) return;
        this.draft = '';
        if (this.area) this.area.style.height = 'auto';
        this.#fire('compose', { body });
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
