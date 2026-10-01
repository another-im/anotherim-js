import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { QueuedFile } from '../state/drafts.js';
import { sharedStyles } from './shared-styles.js';
import { icon } from './icon.js';
import { VoiceRecorder } from '../state/voice-recorder.js';
import { t } from '../i18n/index.js';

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

            /* border-box, and #fit() measures the same way whether the box
               is empty or not: the box once grew 2px on the first keystroke,
               because the empty box was its min-height while a typed line
               was scrollHeight (padding, no border) plus the border. One
               empty line is the 40px of the buttons beside it: 8 + 22 + 8
               and the hairline each side. The line-height comes after
               font: inherit, which resets it, so it is in force (set
               before the shorthand, as it was, it was overridden by the
               body's 1.45 and the field stood 42px). 22px is the body's own
               rhythm at 15.33px (theme.css), so a draft reads as the
               bubbles do. */
            textarea {
                flex: 1;
                box-sizing: border-box;
                min-height: 40px;
                max-height: 40vh;
                padding: 8px 12px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-card);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                line-height: 22px;
                resize: none;
                overflow-y: auto;
            }

            textarea[hidden] {
                display: none;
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

            /* The voice note: the mic in place of Send, and the bar that
               replaces the text box while it records. */
            .mic {
                position: relative;
                width: 40px;
                height: 40px;
                border-radius: 50%;
                background: var(--accent);
                color: var(--text-on-accent);
                display: grid;
                place-items: center;
                flex: 0 0 auto;
                touch-action: none;
            }

            .mic--on {
                background: var(--negative);
            }

            .mic .ring {
                position: absolute;
                inset: -4px;
                border-radius: 50%;
                border: 3px solid var(--negative);
                opacity: 0.5;
                transform: scale(var(--level, 1));
                pointer-events: none;
            }

            .recording {
                flex: 1;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 9px 14px;
                border-radius: var(--radius-card);
                background: var(--field);
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .recording .dot {
                width: 10px;
                height: 10px;
                border-radius: 50%;
                background: var(--negative);
                flex: 0 0 auto;
            }

            .recording .time {
                color: var(--text-primary);
                font-variant-numeric: tabular-nums;
            }

            .recording .hint {
                flex: 1;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }

            .voice-error {
                margin: 0 var(--gutter) 6px;
                color: var(--negative);
                font-size: var(--font-size-small);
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

    @property({ type: String }) placeholder = t('Write a message');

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

    /** Offer the mic when there is nothing to send and a recorder exists. */
    @property({ type: Boolean }) voice = false;

    /**
     * Where to ask for the clipboard's picture when a paste arrives with
     * neither files nor text: the desktop shell reads its clipboard itself,
     * since WebKitGTK hands a copied screenshot over as nothing at all.
     * A browser has no such source and leaves this null.
     */
    @property({ attribute: false }) clipboardImage: (() => Promise<Uint8Array | null>) | null = null;

    @state() private rec: { since: number; level: number; locked: boolean } | null = null;

    @state() private voiceError = '';

    #recorder: VoiceRecorder | null = null;
    #tick: ReturnType<typeof setInterval> | undefined;
    #pressedAt = 0;

    @state() private draft = '';

    #pressTimer: ReturnType<typeof setTimeout> | undefined;

    @query('textarea') private area!: HTMLTextAreaElement;

    @query('input[type=file]') private picker!: HTMLInputElement;

    /** Put the caret in the box; the chat view calls this when a chat opens. */
    override focus(): void {
        this.area?.focus();
    }

    /**
     * A tap on one of the buttons round the field must not take the focus
     * from it. A phone's keyboard follows the focus, so Send, a plain
     * `<button>`, closed it with every message (the user, on Android:
     * "keyboard is closed when message sent"): the tap focused the button,
     * the field blurred and the keyboard went with it -- and with nothing
     * left to send the mic then took Send's place, so the focus fell off
     * the page altogether. The focus moves in `pointerdown`'s default
     * action (`mousedown`'s in an engine that still derives one), and
     * cancelling it leaves the caret where it is; the click comes all the
     * same. The same for the paperclip, the padlock, the mic and the
     * crosses on the banner and the tray, each a tap mid-sentence.
     */
    #keepCaret = (e: Event) => {
        e.preventDefault();
    };

    /**
     * What in the composer holds the focus -- the field, a button reached
     * by Tab, or nothing -- from `focusin` and `focusout` on the form, so a
     * submit knows where it came from without reading the shadow root's
     * `activeElement` (a walk from the document's that a test engine trips
     * on once a focused menu entry has been removed).
     */
    #focused: Element | null = null;

    #onFocusIn = (e: FocusEvent) => {
        this.#focused = e.target as Element;
    };

    #onFocusOut = () => {
        this.#focused = null;
    };

    /**
     * Words in the box and the caret in it: an answer is being written, so
     * the chat view keeps the feed on the newest row (its "following").
     */
    get typing(): boolean {
        const el = this.area;
        return !!el && el.value !== '' && this.shadowRoot?.activeElement === el;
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
        const mic = this.voice && !this.editing && !canSend && !this.disabled;
        return html`${this.#banner()} ${this.#tray()}
            ${this.voiceError ? html`<p class="voice-error" role="alert">${this.voiceError}</p>` : nothing}
            <form
            @submit=${this.#onSubmit}
            @focusin=${this.#onFocusIn}
            @focusout=${this.#onFocusOut}
            @dragover=${this.#onDragOver}
            @dragleave=${this.#onDragLeave}
            @drop=${this.#onDrop}
        >
            <label class="sr-only" for="draft">${t('Message')}</label>
            <input type="file" multiple @change=${this.#onPicked} />
            ${this.lock ? this.#lock(this.lock) : nothing}
            <button
                class="attach"
                type="button"
                ?disabled=${this.disabled}
                title=${t('Attach a file')}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${this.#pick}
            >
                ${icon('attachFile')}<span class="sr-only">${t('Attach a file')}</span>
            </button>
            ${this.rec ? this.#recordingBar(this.rec) : nothing}
            <textarea
                ?hidden=${!!this.rec}
                id="draft"
                rows="1"
                placeholder=${this.placeholder}
                ?disabled=${this.disabled}
                .value=${this.draft}
                @input=${this.#onInput}
                @keydown=${this.#onKeydown}
                @paste=${this.#onPaste}
            ></textarea>
            ${mic || this.rec
                ? this.#micButton()
                : html`<button
                      class="send"
                      type="submit"
                      ?disabled=${this.disabled || !canSend}
                      title=${t('Send')}
                      @pointerdown=${this.#keepCaret}
                      @mousedown=${this.#keepCaret}
                  >
                      ${icon('send')}<span class="sr-only">${t('Send')}</span>
                  </button>`}
        </form>`;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#recorder?.cancel();
        clearInterval(this.#tick);
    }

    #recordingBar(r: { since: number; locked: boolean }) {
        const secs = Math.floor((Date.now() - r.since) / 1000);
        return html`<div class="recording" role="status">
            <span class="dot"></span>
            <span class="time">${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}</span>
            <span class="hint">${r.locked ? t('Recording') : t('Release to send, slide away to cancel')}</span>
            ${r.locked
                ? html`<button class="btn btn--quiet" type="button" @click=${() => this.#stopVoice(false)}>${t('Cancel')}</button>`
                : nothing}
        </div>`;
    }

    /**
     * Hold to record, release to send, slide off (or Esc) to cancel -- the
     * mic of `ChatPage.qml`. A tap too short to be a note locks the
     * recording instead, for a mouse or a keyboard, and the same button then
     * sends it.
     */
    #micButton() {
        const on = !!this.rec;
        const level = this.rec ? 1 + this.rec.level * 0.35 : 1;
        return html`<button
            class="mic ${on ? 'mic--on' : ''}"
            type="button"
            title=${on ? (this.rec?.locked ? t('Send the voice note') : t('Recording')) : t('Hold to record a voice note')}
            @pointerdown=${this.#micDown}
            @mousedown=${this.#keepCaret}
            @pointerup=${this.#micUp}
            @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Escape' && this.rec) {
                    e.stopPropagation();
                    void this.#stopVoice(false);
                }
            }}
            @click=${(e: MouseEvent) => {
                // A keyboard press (detail 0) toggles: start locked, then send.
                if (e.detail !== 0) return;
                if (this.rec) void this.#stopVoice(true);
                else void this.#startVoice(true);
            }}
        >
            ${on ? html`<span class="ring" style="--level:${level}"></span>` : nothing}
            ${icon(on && this.rec?.locked ? 'send' : 'mic')}<span class="sr-only">${t('Voice note')}</span>
        </button>`;
    }

    #micDown = (e: PointerEvent) => {
        // The press records; the caret stays in the field it was in.
        this.#keepCaret(e);
        if (e.button !== 0) return;
        if (this.rec?.locked) return;
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        this.#pressedAt = Date.now();
        void this.#startVoice(false);
    };

    #micUp = (e: PointerEvent) => {
        const held = Date.now() - this.#pressedAt;
        this.#pressedAt = 0;
        if (!this.rec) return;
        // Released away from the button: the slide that cancels. The pointer
        // is captured, so this is where it ended, not where it left.
        const r = (e.currentTarget as Element).getBoundingClientRect();
        const off = e.clientX < r.left - 24 || e.clientX > r.right + 24 || e.clientY < r.top - 24 || e.clientY > r.bottom + 24;
        if (off && !this.rec.locked) {
            void this.#stopVoice(false);
            return;
        }
        if (this.rec.locked) {
            void this.#stopVoice(true);
            return;
        }
        if (held < 400) {
            this.rec = { ...this.rec, locked: true };
            return;
        }
        void this.#stopVoice(true);
    };

    async #startVoice(locked: boolean) {
        this.voiceError = '';
        const recorder = new VoiceRecorder();
        this.#recorder = recorder;
        recorder.onLevel = (level) => {
            if (this.rec) this.rec = { ...this.rec, level };
        };
        this.rec = { since: Date.now(), level: 0, locked };
        this.#tick = setInterval(() => this.requestUpdate(), 500);
        try {
            await recorder.start();
        } catch (err) {
            this.voiceError = err instanceof Error ? err.message : String(err);
            this.#reset();
        }
    }

    async #stopVoice(send: boolean) {
        const recorder = this.#recorder;
        if (!recorder) return;
        if (!send) {
            recorder.cancel();
            this.#reset();
            return;
        }
        const note = await recorder.stop();
        this.#reset();
        if (note) this.#fire('voice-note', note);
    }

    #reset() {
        clearInterval(this.#tick);
        this.#recorder = null;
        this.rec = null;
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
            <button
                class="x"
                type="button"
                title=${b.cancel}
                @pointerdown=${this.#keepCaret}
                @mousedown=${this.#keepCaret}
                @click=${() => this.#fire('cancel-banner', {})}
            >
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
                        title=${t('Remove {name}', { name: f.name })}
                        @pointerdown=${this.#keepCaret}
                        @mousedown=${this.#keepCaret}
                        @click=${() => this.#fire('unattach', { id: f.id })}
                    >
                        ${icon('close', 14)}<span class="sr-only">${t('Remove {name}', { name: f.name })}</span>
                    </button>
                </div>`,
            )}
        </div>`;
    }

    /** Beside the box, because it says how what is typed will go out. */
    #lock(lock: ComposerLock) {
        const title = lock.on ? t('Encrypted with OMEMO; tap to send in the clear') : t('Not encrypted; tap to encrypt');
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
            @mousedown=${this.#keepCaret}
            @pointerdown=${(e: PointerEvent) => {
                this.#keepCaret(e);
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

    /**
     * Measure from scratch: shrinking needs the height released first. The
     * height set is the content plus the border (scrollHeight leaves the
     * border out), and the same rule holds for an empty box, so the box
     * does not move when the first character lands in it.
     */
    #fit() {
        const el = this.area;
        if (!el) return;
        el.style.height = 'auto';
        const border = el.offsetHeight - el.clientHeight;
        el.style.height = `${el.scrollHeight + border}px`;
    }

    #fire(name: string, detail: unknown) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }

    /**
     * Enter sends. The arrow keys have a second job, the way other clients
     * give it to them (`ChatPage.qml` `typedUp`, `typedDown`, `typedEscape`):
     * Up in an empty field asks to pick up our newest message to correct it
     * -- with words in the field it moves the caret as ever; Down on the last
     * line of an edit puts the message back, higher up it walks the lines
     * first, so a long correction is not lost to a key meant to move within
     * it; Escape drops the edit or the reply outright. The field keeps a key
     * the page had no use for: `edit-newest` is cancelable, and only a
     * listener that took it stops the caret moving.
     */
    #onKeydown(e: KeyboardEvent) {
        if (e.isComposing) return;
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            this.#send();
            return;
        }
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key === 'ArrowUp' && !this.editing && this.draft === '') {
            const asked = new CustomEvent('edit-newest', { bubbles: true, composed: true, cancelable: true });
            this.dispatchEvent(asked);
            if (asked.defaultPrevented) e.preventDefault();
        } else if (e.key === 'ArrowDown' && this.editing && this.#caretOnLastLine()) {
            e.preventDefault();
            this.#fire('cancel-banner', {});
        } else if (e.key === 'Escape' && this.banner) {
            // Taken here, so the window's Escape (selection mode) stays out of it.
            e.preventDefault();
            e.stopPropagation();
            this.#fire('cancel-banner', {});
        } else if (e.key === 'Escape' && this.tray.length) {
            // The next layer down: a pasted picture that was not meant goes
            // with one key, not a hunt for the cross on its tile.
            e.preventDefault();
            e.stopPropagation();
            for (const f of this.tray) this.#fire('unattach', { id: f.id });
        }
    }

    /**
     * Whether the caret sits on the bottom line, the one Down has nowhere to
     * go from. Lines as typed: a wrapped line's visual rows cannot be read
     * off a textarea, and a correction long enough to wrap is a rare thing
     * to be walking with Down.
     */
    #caretOnLastLine(): boolean {
        const el = this.area;
        if (!el) return true;
        return !el.value.slice(el.selectionEnd ?? el.value.length).includes('\n');
    }

    #onSubmit(e: Event) {
        e.preventDefault();
        this.#send();
        // Submitted from the button itself -- reached by Tab, or in an
        // engine that focused it despite the cancelled press -- the caret
        // goes back to the field, the way Enter leaves it there. Only from
        // within: a focus that was never here is not pulled in, since on a
        // phone that pops the keyboard up uninvited.
        if (this.#focused && this.#focused !== this.area) this.area?.focus();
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
        const files = pastedFiles(data);
        if (!files.length) {
            // Nothing the page can see. With no text either, the default
            // paste would do nothing, so nothing is lost by asking the host
            // whether a picture sits on its clipboard (WebKitGTK gives a
            // copied screenshot to the page as an empty paste).
            if (this.clipboardImage && !data.types.includes('text/plain')) void this.#pasteFromHost();
            return;
        }
        e.preventDefault();
        this.#attach(files);
    }

    async #pasteFromHost(): Promise<void> {
        let png: Uint8Array | null = null;
        try {
            png = await this.clipboardImage!();
        } catch (err) {
            console.warn('anotherim: the host clipboard could not be read', err);
        }
        if (!png?.byteLength) return;
        this.#attach([named(new File([png as BlobPart], '', { type: 'image/png' }), 0)]);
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

/**
 * The files on a paste. `clipboardData.files` is what a copied file gives;
 * a copied *picture* -- a screenshot, an image from a browser or an editor
 * -- arrives as an item of kind `file` with no entry in `files` on WebKit
 * (the desktop shell's WebKitGTK and Safari), so the items are walked too,
 * and each one that is a file is taken. An unnamed image gets a name from
 * its type, so the tray and the upload have one.
 */
export function pastedFiles(data: DataTransfer): File[] {
    const out: File[] = [];
    const seen = new Set<File>();
    for (const f of data.files ?? []) {
        out.push(f);
        seen.add(f);
    }
    for (const item of data.items ?? []) {
        if (item.kind !== 'file') continue;
        const f = item.getAsFile();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        out.push(f);
    }
    return out.map((f, i) => (f.name ? f : named(f, i)));
}

function named(f: File, i: number): File {
    const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    return new File([f], `paste-${stamp}${i ? `-${i + 1}` : ''}.${ext}`, { type: f.type });
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-composer': AimComposer;
    }
}
