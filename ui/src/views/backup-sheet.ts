import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { backupControl, defaultBackupName, type BackupControl } from '../state/backup.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';

/**
 * "Back up…" from Preferences: every store of this install in one `.aimbak`,
 * sealed under a passphrase of its own -- which is asked for twice, because a
 * backup whose passphrase was mistyped is a file nothing will ever open.
 *
 * The file's name is dated (`defaultBackupName`); where it lands is the
 * host's business (`BackupControl.exportBackup`): the desktop shell's
 * downloads folder, a browser's own download. When it is done the sheet says
 * what went in -- the size and the accounts -- since that is the reader's only
 * chance to notice a backup made before an account was added.
 */
@customElement('aim-backup-sheet')
export class AimBackupSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .result {
                margin: 0;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .result ul {
                margin: 6px 0 0;
                padding-left: 18px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private passphrase = '';
    @state() private confirmation = '';
    @state() private rev = 0;
    /** True once an export finished here, so the sheet shows the result instead of the form. */
    @state() private done = false;

    #backup: BackupControl | undefined;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#backup = backupControl(this.store);
        this.#off = this.#backup.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        const b = this.#backup!;
        if (this.done && b.result) return this.#summary();
        const mismatch = this.confirmation !== '' && this.confirmation !== this.passphrase;
        const ok = this.passphrase !== '' && this.confirmation === this.passphrase && !b.busy && b.available;
        return html`<aim-sheet heading="Back up">
            <form id="backup" @submit=${this.#run}>
                <p class="caption">
                    Your accounts and messages on this device, in one encrypted file. It opens only with the passphrase set
                    here, on this device or another; there is no way to recover it if the passphrase is lost.
                </p>
                ${b.available ? nothing : html`<p class="error" role="alert">Backups are not available in this build.</p>`}
                <div class="field">
                    <label class="top" for="backup-passphrase">Passphrase</label>
                    <input
                        id="backup-passphrase"
                        type="password"
                        autocomplete="new-password"
                        .value=${this.passphrase}
                        ?disabled=${b.busy}
                        @input=${(e: Event) => (this.passphrase = (e.target as HTMLInputElement).value)}
                    />
                </div>
                <div class="field">
                    <label class="top" for="backup-confirm">Repeat the passphrase</label>
                    <input
                        id="backup-confirm"
                        type="password"
                        autocomplete="new-password"
                        .value=${this.confirmation}
                        ?disabled=${b.busy}
                        aria-invalid=${mismatch ? 'true' : 'false'}
                        @input=${(e: Event) => (this.confirmation = (e.target as HTMLInputElement).value)}
                    />
                </div>
                ${mismatch ? html`<p class="caption mismatch">The two do not match yet.</p>` : nothing}
                ${b.error ? html`<p class="error" role="alert">${b.error}</p>` : nothing}
                ${b.busy ? html`<p class="caption progress" role="status">Writing ${defaultBackupName()}…</p>` : nothing}
            </form>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>Cancel</button>
            <button slot="actions" class="btn export" form="backup" type="submit" ?disabled=${!ok}>Back up</button>
        </aim-sheet>`;
    }

    #summary() {
        const b = this.#backup!;
        const r = b.result!;
        const where = b.savedTo ? `Saved to ${b.savedTo}.` : 'Saved to your downloads.';
        return html`<aim-sheet heading="Backed up">
            <p class="result" role="status">
                <strong>${defaultBackupName()}</strong>, ${sizeText(r.bytes)}. ${where}
                ${r.accounts.length
                    ? html`<ul class="accounts">
                          ${r.accounts.map((a) => html`<li>${a}</li>`)}
                      </ul>`
                    : html`<span class="caption">No account is in it.</span>`}
            </p>
            <button slot="actions" class="btn" @click=${this.#close}>Done</button>
        </aim-sheet>`;
    }

    #run = async (e: Event) => {
        e.preventDefault();
        const b = this.#backup!;
        if (!this.passphrase || this.passphrase !== this.confirmation || b.busy) return;
        const summary = await b.exportBackup(this.passphrase);
        if (summary) this.done = true;
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/** Bytes for a human: the unit that keeps the number short. */
export function sizeText(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

registerSheet('backup', (_props, { store }) => html`<aim-backup-sheet .store=${store}></aim-backup-sheet>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-backup-sheet': AimBackupSheet;
    }
}
