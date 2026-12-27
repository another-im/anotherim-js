import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { t } from '../i18n/index.js';
import { fieldVar, type DataForm, type FormField } from '../protocol/model.js';
import { sharedStyles } from './shared-styles.js';
import { fieldTrue } from '../protocol/coerce.js';

/**
 * An XEP-0004 data form: one control per field, picked by the field's type.
 *
 * Two sources, deliberately:
 *
 * - the **control set and its markup** follow Converse's `src/templates/form_*.js`
 *   -- a label, a description as small print, the required flag on the control
 *   itself, a fieldset per checkbox, and the XEP-0221 media field drawn as an
 *   image above its answer box;
 * - the **type-to-control mapping** is the Qt client's `DataForm.qml`, because
 *   that is what our backend's `form_field` rows mean:
 *
 *       fixed        -> the server's prose (its label and every value), no control
 *       boolean      -> a tick, which carries its own label
 *       text-multi   -> a block, one value per line
 *       jid-multi    -> a block too, one address per line
 *       list-single  -> a choice
 *       list-multi   -> ticks, one per option
 *       text-private -> a password line
 *       anything     -> a line
 *
 * An unknown type is a line rather than an error: a form is the server's
 * questions, and refusing to draw one we do not recognise would lock the user
 * out of a server we could otherwise register with.
 *
 * A `type=result` form, or one handed over with `readonly`, is the server's
 * answer rather than its questions: every field is drawn as its label and
 * values, and a result table (`reported` + `items`, XEP-0004 §3.4) as a
 * table. Nothing in it can be typed into.
 *
 * The component holds the answers and reports them; it never sends anything.
 * `submit` carries `{values: Record<string, string[]>}`, which is what the
 * backend's form methods take.
 */
@customElement('aim-data-form')
export class AimDataForm extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            .field {
                margin-bottom: 14px;
            }

            label.top {
                display: block;
                margin-bottom: 4px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .req {
                color: var(--negative);
                margin-left: 2px;
            }

            .desc {
                display: block;
                color: var(--text-dim);
                font-size: var(--font-size-tiny);
                font-weight: normal;
            }

            .prose {
                margin: 0 0 14px;
                color: var(--text-primary);
            }

            input[type='text'],
            input[type='password'],
            input[type='email'],
            select,
            textarea {
                width: 100%;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            /* Room for the chevron shared-styles.ts draws. */
            select {
                padding-right: 30px;
            }

            input:focus-visible,
            select:focus-visible,
            textarea:focus-visible {
                border-color: var(--accent);
            }

            textarea {
                min-height: 5em;
                resize: vertical;
            }

            .tick {
                display: flex;
                gap: 8px;
                align-items: flex-start;
            }

            /* A boolean's fieldset is only its grouping: no frame of the
               browser's around one tick. */
            fieldset.field.tick {
                min-width: 0;
                margin-inline: 0;
                padding: 0;
                border: 0;
            }

            .tick input {
                margin-top: 3px;
            }

            .media {
                display: block;
                max-width: 100%;
                margin-bottom: 6px;
                border-radius: var(--radius-control);
                background: var(--surface);
            }

            /*
             * A gateway's login QR code (a fixed field's image): centred and
             * drawn as big as the sheet allows, at least 240 px (less only on
             * a narrower screen), its modules kept square and sharp, on white
             * in both themes so the code's own quiet zone stays light.
             */
            .media.code {
                box-sizing: border-box;
                width: min(100%, 320px);
                min-width: min(100%, 240px);
                height: auto;
                aspect-ratio: 1;
                object-fit: contain;
                margin: 4px auto 10px;
                padding: 8px;
                background: #fff;
                image-rendering: pixelated;
            }

            .ticks {
                display: grid;
                gap: 6px;
                margin: 0;
                padding: 0;
                border: 0;
            }

            .ticks .tick {
                margin: 0;
                padding: 0;
                border: 0;
            }

            .values {
                margin: 0;
                white-space: pre-wrap;
                overflow-wrap: anywhere;
            }

            .values.unset {
                color: var(--text-dim);
            }

            .table-wrap {
                overflow-x: auto;
                margin-bottom: 14px;
            }

            table.result {
                width: 100%;
                border-collapse: collapse;
                font-size: var(--font-size-small);
            }

            table.result th,
            table.result td {
                padding: 6px 8px;
                text-align: left;
                vertical-align: top;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            table.result th {
                color: var(--text-dim);
                font-weight: 600;
            }

            .actions {
                display: flex;
                gap: 8px;
                justify-content: flex-end;
                margin-top: 18px;
            }

            .title {
                margin: 0 0 4px;
                font-size: var(--font-size-large);
            }

            .problem {
                margin: 4px 0 0;
                color: var(--negative);
                font-size: var(--font-size-small);
            }

            .note {
                margin: 4px 0 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .fallback {
                overflow-wrap: anywhere;
            }

            .fallback a {
                color: var(--accent);
            }

            .instructions {
                margin: 0 0 16px;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) form: DataForm | null = null;

    /** Text on the confirming button; the caller names what it does. */
    @property({ type: String }) submitLabel = t('Submit');

    @property({ type: Boolean }) busy = false;

    /**
     * Leave out Cancel and the submit button, for a caller that draws its
     * own -- an ad-hoc command stage has as many buttons as it has actions,
     * the sign-up its Create account under the repeated password. Enter in a
     * field still submits, and so does `submit()`; `complete` and the
     * `answers-change` event let the caller's button wait for the required
     * fields.
     */
    @property({ type: Boolean }) bare = false;

    /**
     * Draw the answers rather than ask for them: a completed stage's form,
     * which the service has already taken. A `type=result` form is read-only
     * whatever this says.
     */
    @property({ type: Boolean }) readonly = false;

    /**
     * CAPTCHA pictures as data URLs, keyed by the field's `var` (what
     * `register <MediaReady>` names) or by its media `cid`.
     */
    @property({ attribute: false }) media: Record<string, string> = {};

    /** What is wrong with an answer, by the field's `var`: said under its box. */
    @property({ attribute: false }) problems: Record<string, string> = {};

    /** What to know of a field that is no fault of the answer's, by its `var`: said under its box, where no problem is. */
    @property({ attribute: false }) notes: Record<string, string> = {};

    /** Fields whose answer is given and not to be changed, by `var`. */
    @property({ attribute: false }) locked: readonly string[] = [];

    /** Answers, keyed by the field's `var`, always as a list as XEP-0004 has them. */
    @state() private values: Record<string, string[]> = {};

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('form')) this.values = seed(this.form);
    }

    /** The current answers. Exposed so a caller can validate before submitting. A text of several lines goes as it was typed, a list of addresses without its blank lines. */
    get answers(): Record<string, string[]> {
        const out = { ...this.values };
        for (const f of this.form?.fields ?? []) {
            const v = out[fieldVar(f)];
            if (!v) continue;
            const lines = v.map((s) => s.trim());
            if (f.type === 'jid-multi') out[fieldVar(f)] = lines.filter((s) => s !== '');
            else if (f.type === 'text-multi' && lines.every((s) => s === '')) out[fieldVar(f)] = [];
        }
        return out;
    }

    /** Every required field has an answer. */
    get complete(): boolean {
        return !(this.form?.fields ?? []).some((f) => f.required && !answered(f, this.values));
    }

    override updated(changed: Map<string, unknown>) {
        // The answers changed (typed, or seeded from a new form): a caller
        // drawing its own submit button hears of it.
        if (changed.has('values')) this.dispatchEvent(new CustomEvent('answers-change', { detail: { complete: this.complete } }));
    }

    /** The field `reveal` brought into view, till something is typed: its picture, loaded later, pushes it down. */
    #revealed = '';

    /** Bring a field into view, its picture and words with it; `focus`: the caret too. */
    reveal(name: string, focus = false): void {
        const box = this.renderRoot.querySelector<HTMLElement>(`#${CSS.escape(`f-${name}`)}`);
        if (!box) return;
        this.#revealed = name;
        if (focus) box.focus({ preventScroll: true });
        box.closest('.field')?.scrollIntoView?.({ block: 'nearest' });
    }

    /** Submit as the button would: `incomplete` with what is missing, else `submit-form`. */
    submit(): void {
        if (this.isReadOnly) return;
        const missing = (this.form?.fields ?? []).filter((f) => f.required && !answered(f, this.values));
        if (missing.length) {
            this.dispatchEvent(new CustomEvent('incomplete', { detail: { fields: missing }, bubbles: true }));
            return;
        }
        this.dispatchEvent(new CustomEvent('submit-form', { detail: { values: this.answers }, bubbles: true }));
    }

    /** Nothing here takes typing: a result, or a form already answered. */
    get isReadOnly(): boolean {
        return this.readonly || this.form?.type === 'result';
    }

    override render() {
        if (!this.form) return nothing;
        // The CAPTCHA's words and address for a client that shows no picture (XEP-0158 §4): not beside the picture.
        const pictured = this.form.fields.some((f) => this.#picture(f));
        const fields = this.form.fields.filter((f) => f.type !== 'hidden' && !(pictured && FALLBACKS.includes(fieldVar(f))));
        return html`
            <form @submit=${this.#onSubmit} novalidate>
                ${this.form.title ? html`<h2 class="title">${this.form.title}</h2>` : nothing}
                ${this.form.instructions ? html`<p class="instructions">${this.form.instructions}</p>` : nothing}
                ${this.form.reported?.length ? this.#table(this.form.reported, this.form.items ?? []) : nothing}
                ${
                    // By name: the fallback fields go as the picture comes, and the box being typed in stays the same one.
                    repeat(
                        fields,
                        (f, i) => (fields.findIndex((x) => fieldVar(x) === fieldVar(f)) === i && fieldVar(f)) || i,
                        (f) => (this.isReadOnly ? this.#answer(f) : this.#field(f)),
                    )
                }
                ${this.bare || this.isReadOnly
                    ? html`<button type="submit" hidden ?disabled=${this.isReadOnly}></button>`
                    : html`<div class="actions">
                          <button type="button" class="btn btn--quiet" @click=${this.#onCancel}>${t('Cancel')}</button>
                          <button type="submit" class="btn" ?disabled=${this.busy}>${this.submitLabel}</button>
                      </div>`}
            </form>
        `;
    }

    /** The picture a field asks about, once it is here. */
    #picture(f: FormField): string | undefined {
        return f.media ? (this.media[fieldVar(f)] ?? this.media[f.media.cid]) : undefined;
    }

    /** A result table: the `reported` columns as the header, an `items` row each. */
    #table(reported: NonNullable<DataForm['reported']>, items: NonNullable<DataForm['items']>) {
        return html`<div class="table-wrap">
            <table class="result">
                <thead>
                    <tr>
                        ${reported.map((c) => html`<th scope="col">${c.label || c.var}</th>`)}
                    </tr>
                </thead>
                <tbody>
                    ${items.map(
                        (row) => html`<tr>
                            ${reported.map((c) => html`<td>${(row.find((cell) => cell.var === c.var)?.values ?? []).join(', ')}</td>`)}
                        </tr>`,
                    )}
                </tbody>
            </table>
        </div>`;
    }

    /** One field of a read-only form: its label and what it holds. */
    #answer(f: FormField) {
        if (control(f.type) === 'prose') return this.#field(f);
        const values = fieldVar(f) ? (this.values[fieldVar(f)] ?? f.value) : f.value;
        // A private value (a password, a two-step password at a gateway's
        // login) stays hidden while the form waits on the server, as it was
        // in its field: dots of one length, which tell nothing of the
        // value's, so a password (Telegram's two-step one) never shows in
        // plain text while the Link sheet sends it.
        const hidden = f.type === 'text-private' && values.some((v) => v !== '');
        const shown = hidden ? PRIVATE_MASK : f.type === 'boolean' ? (fieldTrue(values) ? t('Yes') : t('No')) : this.#named(f, values).join('\n');
        return html`<div class="field answer" data-var=${fieldVar(f)}>
            ${this.#label(f, false)}
            <p class="values ${shown ? '' : 'unset'}">${shown || t('Not set')}</p>
        </div>`;
    }

    /** An option's label for its value, where the field has options. */
    #named(f: FormField, values: string[]): string[] {
        if (!f.options.length) return values;
        return values.map((v) => f.options.find((o) => o.value === v)?.label ?? v);
    }

    #field(f: FormField) {
        // Never drawn, but kept in the answers: a hidden field is the
        // server's own state riding the form (FORM_TYPE, a session id).
        if (f.type === 'hidden') return nothing;
        const page = fieldVar(f) === FALLBACK_URL ? webAddress(f.value[0] ?? '') : '';
        if (page) return html`<p class="prose fallback"><a class="link" href=${page} target="_blank" rel="noopener noreferrer">${page}</a></p>`;
        switch (control(f.type)) {
            case 'prose': {
                // A gateway's login QR code arrives as fixed text with an
                // image beside it (XEP-0231 in an ad-hoc stage). The label
                // and every value are the server's words; all of them show.
                const media = f.media ? this.media[f.media.cid] : undefined;
                return html`<div class="field fixed">
                    ${f.label ? html`<span class="top label">${f.label}${this.#desc(f)}</span>` : nothing}
                    ${media ? html`<img class="media code" src=${media} alt=${f.label || t('Image')} />` : nothing}
                    ${f.value.map((v) => html`<p class="prose">${v}</p>`)}
                    ${!f.label && f.desc ? html`<small class="desc">${f.desc}</small>` : nothing}
                </div>`;
            }
            case 'tick':
                return html`<fieldset class="field tick">
                    <input
                        type="checkbox"
                        id=${id(f)}
                        .checked=${fieldTrue(fieldVar(f) ? this.values[fieldVar(f)] : f.value)}
                        ?required=${f.required}
                        @change=${(e: Event) =>
                            this.#set(f, (e.target as HTMLInputElement).checked ? ['1'] : ['0'])}
                    />
                    <label for=${id(f)}
                        >${f.label}${f.required ? html`<span class="req" title=${t('required')}>*</span>` : nothing}${this.#desc(f)}</label
                    >
                </fieldset>`;
            case 'block':
                return html`<div class="field">
                    ${this.#label(f)}
                    <textarea
                        id=${id(f)}
                        ?required=${f.required}
                        placeholder=${f.type === 'jid-multi' ? t('one address per line') : nothing}
                        .value=${(fieldVar(f) ? (this.values[fieldVar(f)] ?? []) : f.value).join('\n')}
                        @input=${(e: Event) =>
                            this.#set(
                                f,
                                // As typed: cleaned while typing, the box lost its blank lines and the caret its place.
                                (e.target as HTMLTextAreaElement).value.split('\n'),
                            )}
                    ></textarea>
                </div>`;
            case 'ticks': {
                // One tick per option: what the header comment promises, and
                // what a multiple <select> hides behind a modifier key.
                const picked = new Set(fieldVar(f) ? (this.values[fieldVar(f)] ?? []) : f.value);
                return html`<div class="field">
                    ${this.#label(f, false)}
                    <fieldset class="ticks" id=${id(f)}>
                        ${f.options.map(
                            (o, i) => html`<div class="tick">
                                <input
                                    type="checkbox"
                                    id="${id(f)}-${i}"
                                    value=${o.value}
                                    .checked=${picked.has(o.value)}
                                    @change=${(e: Event) => {
                                        const next = new Set(picked);
                                        if ((e.target as HTMLInputElement).checked) next.add(o.value);
                                        else next.delete(o.value);
                                        this.#set(f, f.options.map((x) => x.value).filter((v) => next.has(v)));
                                    }}
                                />
                                <label for="${id(f)}-${i}">${o.label}</label>
                            </div>`,
                        )}
                    </fieldset>
                </div>`;
            }
            case 'choice': {
                const picked = new Set(fieldVar(f) ? (this.values[fieldVar(f)] ?? []) : f.value);
                return html`<div class="field">
                    ${this.#label(f)}
                    <select
                        id=${id(f)}
                        ?required=${f.required}
                        @change=${(e: Event) => this.#set(f, selected(e.target as HTMLSelectElement))}
                    >
                        ${
                            // Nothing picked yet: a blank first entry, so the
                            // select does not show an option the answers lack.
                            picked.size ? nothing : html`<option value="" data-blank selected></option>`
                        }
                        ${f.options.map(
                            (o) => html`<option value=${o.value} ?selected=${picked.has(o.value)}>${o.label}</option>`,
                        )}
                    </select>
                </div>`;
            }
            default: {
                const media = this.#picture(f);
                const problem = this.problems[fieldVar(f)] ?? '';
                const note = problem ? '' : (this.notes[fieldVar(f)] ?? '');
                return html`<div class="field">
                    ${this.#label(f)}
                    ${media ? html`<img class="media" src=${media} alt=${f.label || t('CAPTCHA')} @load=${() => this.#revealed === fieldVar(f) && this.reveal(fieldVar(f))} />` : nothing}
                    <input
                        type=${inputType(f.type)}
                        id=${id(f)}
                        name=${fieldVar(f)}
                        autocomplete=${autocomplete(f)}
                        ?required=${f.required}
                        ?readonly=${this.locked.includes(fieldVar(f))}
                        aria-invalid=${problem ? 'true' : nothing}
                        aria-describedby=${problem ? `${id(f)}-problem` : note ? `${id(f)}-note` : nothing}
                        .value=${(fieldVar(f) ? (this.values[fieldVar(f)] ?? []) : f.value)[0] ?? ''}
                        @input=${(e: Event) => this.#set(f, [(e.target as HTMLInputElement).value])}
                    />
                    ${problem ? html`<p class="problem" id="${id(f)}-problem" role="alert">${problem}</p>` : nothing}
                    ${note ? html`<p class="note" id="${id(f)}-note" role="status">${note}</p>` : nothing}
                </div>`;
            }
        }
    }

    /** The label over a control; `forControl` false when there is no one control to point at. */
    #label(f: FormField, forControl = true) {
        if (!f.label) return nothing;
        return html`<label class="top" for=${forControl ? id(f) : nothing}
            >${f.label}${f.required && !this.isReadOnly ? html`<span class="req" title=${t('required')}>*</span>` : nothing}${this.#desc(
                f,
            )}</label
        >`;
    }

    #desc(f: FormField) {
        return f.desc ? html`<small class="desc">${f.desc}</small>` : nothing;
    }

    #set(f: FormField, value: string[]) {
        const v = fieldVar(f);
        if (!v) return;
        this.#revealed = '';
        this.values = { ...this.values, [v]: value };
    }

    #onSubmit(e: Event) {
        e.preventDefault();
        this.submit();
    }

    #onCancel() {
        this.dispatchEvent(new CustomEvent('cancel-form', { bubbles: true }));
    }
}

/** Which control answers this field. Mirrors `DataForm.qml`'s switch. */
export function control(type: string): 'prose' | 'tick' | 'block' | 'choice' | 'ticks' | 'line' {
    switch (type) {
        case 'fixed':
            return 'prose';
        case 'boolean':
            return 'tick';
        case 'text-multi':
        case 'jid-multi':
            return 'block';
        case 'list-single':
            return 'choice';
        case 'list-multi':
            return 'ticks';
        default:
            return 'line';
    }
}

/** The CAPTCHA's page in the web, and the words before it. */
const FALLBACK_URL = 'captcha-fallback-url';
const FALLBACKS = ['captcha-fallback-text', FALLBACK_URL];

/** ADDRESS when it is a web page's, else ''. */
function webAddress(address: string): string {
    try {
        return /^https?:$/.test(new URL(address).protocol) ? address : '';
    } catch {
        return '';
    }
}

/** What a private answer is drawn as while the form is read-only: a password field's dots, never the value or its length. */
const PRIVATE_MASK = '\u2022'.repeat(8);

function inputType(type: string): string {
    if (type === 'text-private') return 'password';
    if (type === 'jid-single') return 'email';
    return 'text';
}

/**
 * Tell the password manager what a field is. A registration form's password
 * is a new one, not the saved one, which is the difference between a helpful
 * autofill and one that silently fills the wrong value.
 */
function autocomplete(f: FormField): string {
    if (f.type === 'text-private') return 'new-password';
    if (fieldVar(f) === 'username') return 'username';
    if (f.type === 'jid-single') return 'email';
    return 'off';
}

function id(f: FormField): string {
    return `f-${fieldVar(f) || f.label.replace(/\W+/g, '-')}`;
}

function selected(select: HTMLSelectElement): string[] {
    return [...select.selectedOptions].filter((o) => !o.hasAttribute('data-blank')).map((o) => o.value || o.text);
}

function answered(f: FormField, values: Record<string, string[]>): boolean {
    if (!fieldVar(f)) return true;
    const v = values[fieldVar(f)] ?? [];
    if (f.type === 'boolean') return fieldTrue(v);
    return v.some((s) => s.trim() !== '');
}

/** Start from whatever the server pre-filled, so a round trip loses nothing. */
function seed(form: DataForm | null): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const f of form?.fields ?? []) {
        const v = fieldVar(f);
        if (v) out[v] = [...f.value];
    }
    return out;
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-data-form': AimDataForm;
    }
}
