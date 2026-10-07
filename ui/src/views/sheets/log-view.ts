import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import type { LogTail } from '../../protocol/generated/api.js';
import type { Store } from '../../state/store.js';
import { saveCancelled } from '../../protocol/transport.js';
import { androidShell } from '../../state/android-shell.js';
import { sharedStyles } from '../shared-styles.js';
import { registerSheet } from './registry.js';
import { t } from '../../i18n/index.js';
import '../sheet.js';

/**
 * "View log…" (Preferences → Diagnostics): the end of the backend's log file
 * (`log read`), newest at the bottom and scrolled there. On Android the file
 * is in the app's private storage, so this sheet is the only way to it.
 *
 * One `<pre>` holds the text: thousands of lines as a single text node lay
 * out at once, where a node per line would not.
 *
 * Copy takes what is shown. Save, where the shell has a save of its own
 * that lands somewhere the user can reach (the desktop's save dialog,
 * starting in the downloads folder; not Android, whose `file_save` writes
 * into the app's private storage), reads again with the backend's widest line bound, so the file is up
 * to the last 2 MiB of the log rather than the screenful. On Android "Open
 * as text file" reads the same and hands it to the shell (`openLog`), which
 * writes it to a file and opens it in a text viewer, or shares it where
 * nothing views text.
 */

/** How many lines `log read` may answer at most, for Save. */
export const SAVE_LINES = 100000;

/** `another-im-log-20261001-153012.txt`, in local time. */
export function logFileName(now = new Date()): string {
    const p = (n: number) => String(n).padStart(2, '0');
    const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
    const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
    return `another-im-log-${day}-${time}.txt`;
}

@customElement('aim-log-view')
export class AimLogView extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            .note {
                margin: 0 0 8px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .path {
                font-family: var(--font-mono, monospace);
                overflow-wrap: anywhere;
            }

            pre {
                height: 60vh;
                min-height: 160px;
                margin: 0;
                padding: 10px;
                overflow: auto;
                border-radius: var(--radius-control);
                background: var(--field);
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                white-space: pre-wrap;
                overflow-wrap: anywhere;
                user-select: text;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** null while the first read is out. */
    @state() private tail: LogTail | null = null;
    @state() private failed = false;
    @state() private busy = false;

    @query('pre') private pre?: HTMLPreElement;

    override connectedCallback() {
        super.connectedCallback();
        void this.refresh();
    }

    /** Read the log again; the newest line is scrolled into view. */
    async refresh(): Promise<void> {
        this.busy = true;
        try {
            this.tail = await this.store.api.logRead();
            this.failed = false;
        } catch {
            this.failed = true;
        } finally {
            this.busy = false;
        }
    }

    override updated(changed: Map<string, unknown>) {
        if (changed.has('tail') && this.pre) this.pre.scrollTop = this.pre.scrollHeight;
    }

    /** Where Save goes: the desktop shell's save dialog, nowhere else. */
    get #canSave(): boolean {
        return !androidShell() && !!this.store.backend.files?.save;
    }

    /** The Android shell's `openLog`, or null where there is none. */
    get #openLog(): ((text: string, shareTitle: string) => string) | null {
        const shell = androidShell();
        return shell && typeof shell.openLog === 'function' ? shell.openLog.bind(shell) : null;
    }

    async #openAsText() {
        const open = this.#openLog;
        if (!open) return;
        let answer: string;
        try {
            const full = await this.store.api.logRead(SAVE_LINES);
            answer = open(full.text ? `${full.text}\n` : '', t('Share log'));
        } catch {
            answer = 'error';
        }
        if (answer !== 'view' && answer !== 'share') this.store.ui.toast(t('Could not open the log.'), 5000);
    }

    async #save() {
        const save = this.store.backend.files?.save;
        if (!save) return;
        try {
            const full = await this.store.api.logRead(SAVE_LINES);
            const where = await save(logFileName(), new TextEncoder().encode(full.text ? `${full.text}\n` : ''));
            this.store.ui.toast(t('Saved to {path}.', { path: where }), 5000);
        } catch (err) {
            // The reader closed the dialog: nothing to say.
            if (saveCancelled(err)) return;
            this.store.ui.toast(t('Could not save the file.'), 5000);
        }
    }

    #body() {
        if (this.failed) return html`<p class="dim failed">${t('Could not read the log.')}</p>`;
        if (this.tail === null) return html`<p class="dim">${t('Reading…')}</p>`;
        if (!this.tail.path)
            return html`<p class="dim none">
                ${t('There is no log file yet. Turn on “Write a log file”, do the thing that goes wrong, then look here.')}
            </p>`;
        if (!this.tail.text) return html`<p class="dim empty">${t('The log is empty.')}</p>`;
        return html`<pre>${this.tail.text}</pre>`;
    }

    override render() {
        const text = this.tail?.text ?? '';
        return html`<aim-sheet heading=${t('Log')} style="--sheet-width: 960px">
            <p class="note">${t('The log holds who you talk to, and can hold what you said. Only send it to someone you trust.')}</p>
            ${this.tail?.path
                ? html`<p class="note">
                      ${this.tail.truncated ? html`${t('The newest lines; older ones are left out.')} ` : nothing}
                      <span class="path">${this.tail.path}</span>
                  </p>`
                : nothing}
            ${androidShell() && !this.#openLog && text
                ? html`<p class="note android">${t('On Android the log can only be copied from here: paste it into your report.')}</p>`
                : nothing}
            ${this.#body()}
            <button slot="actions" class="btn refresh" ?disabled=${this.busy} @click=${() => void this.refresh()}>
                ${t('Refresh')}
            </button>
            ${text
                ? html`<button slot="actions" class="btn copy" @click=${() => void this.store.ui.copy(text)}>
                      ${t('Copy all')}
                  </button>`
                : nothing}
            ${text && this.#openLog
                ? html`<button slot="actions" class="btn open-text" @click=${() => void this.#openAsText()}>
                      ${t('Open as text file')}
                  </button>`
                : nothing}
            ${text && this.#canSave
                ? html`<button slot="actions" class="btn save" @click=${() => void this.#save()}>${t('Save…')}</button>`
                : nothing}
        </aim-sheet>`;
    }
}

registerSheet('log-view', (_props, { store }) => html`<aim-log-view .store=${store}></aim-log-view>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-log-view': AimLogView;
    }
}
