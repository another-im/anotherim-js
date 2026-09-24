import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import type { BackupFormat } from '../protocol/model.js';
import { backupControl, defaultBackupName, type BackupControl } from '../state/backup.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';
import './sheet.js';

/**
 * "Back up…" from Preferences: the install as one XEP-0227 document, either
 * sealed under a passphrase of its own (`.aimbak`) -- asked for twice,
 * because a backup whose passphrase was mistyped is a file nothing will ever
 * open -- or plain (`.xml`), for any XEP-0227 importer, which needs no
 * passphrase and is only as private as the file, so the sheet says so and
 * offers to leave the passwords out.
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

            fieldset.format {
                border: 0;
                padding: 0;
                margin: 0;
            }

            .choice {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 4px 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private passphrase = '';
    @state() private confirmation = '';
    @state() private format: BackupFormat = 'sealed';
    @state() private passwords = true;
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
        const plain = this.format === 'plain';
        const mismatch = !plain && this.confirmation !== '' && this.confirmation !== this.passphrase;
        const passphraseOk = plain || (this.passphrase !== '' && this.confirmation === this.passphrase);
        const ok = passphraseOk && !b.busy && b.available;
        const pick = (format: BackupFormat) => () => {
            if (!b.busy) this.format = format;
        };
        return html`<aim-sheet heading=${t('Back up')}>
            <form id="backup" @submit=${this.#run}>
                <fieldset class="field format">
                    <legend class="top">${t('What to write')}</legend>
                    <label class="choice">
                        <input
                            id="backup-sealed"
                            type="radio"
                            name="format"
                            .checked=${!plain}
                            ?disabled=${b.busy}
                            @change=${pick('sealed')}
                        />
                        ${t('Encrypted backup (.aimbak)')}
                    </label>
                    <label class="choice">
                        <input
                            id="backup-plain"
                            type="radio"
                            name="format"
                            .checked=${plain}
                            ?disabled=${b.busy}
                            @change=${pick('plain')}
                        />
                        ${t('Portable document (.xml), for other XMPP software')}
                    </label>
                </fieldset>
                ${plain
                    ? html`<label class="choice passwords">
                              <input
                                  id="backup-passwords"
                                  type="checkbox"
                                  .checked=${this.passwords}
                                  ?disabled=${b.busy}
                                  @change=${(e: Event) => (this.passwords = (e.target as HTMLInputElement).checked)}
                              />
                              ${t('Include account passwords')}
                          </label>
                          <p class="caption">
                              ${t(
                                  'Your accounts and messages as a portable XMPP document (XEP-0227) that other XMPP software can import. It is not encrypted: anyone who gets the file can read everything in it, including your passwords unless they are left out.',
                              )}
                          </p>`
                    : html`<p class="caption">
                          ${t(
                              'Your accounts and messages on this device, in one encrypted file. It opens only with the passphrase set here, on this device or another; there is no way to recover it if the passphrase is lost.',
                          )}
                      </p>`}
                ${b.available ? nothing : html`<p class="error" role="alert">${t('Backups are not available in this build.')}</p>`}
                ${plain
                    ? nothing
                    : html`<div class="field">
                              <label class="top" for="backup-passphrase">${t('Passphrase')}</label>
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
                              <label class="top" for="backup-confirm">${t('Repeat the passphrase')}</label>
                              <input
                                  id="backup-confirm"
                                  type="password"
                                  autocomplete="new-password"
                                  .value=${this.confirmation}
                                  ?disabled=${b.busy}
                                  aria-invalid=${mismatch ? 'true' : 'false'}
                                  @input=${(e: Event) => (this.confirmation = (e.target as HTMLInputElement).value)}
                              />
                          </div>`}
                ${mismatch ? html`<p class="caption mismatch">${t('The two do not match yet.')}</p>` : nothing}
                ${b.error ? html`<p class="error" role="alert">${b.error}</p>` : nothing}
                ${b.busy
                    ? html`<p class="caption progress" role="status">${t('Writing {file}…', { file: defaultBackupName(new Date(), this.format) })}</p>`
                    : nothing}
            </form>
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn export" form="backup" type="submit" ?disabled=${!ok}>${t('Back up')}</button>
        </aim-sheet>`;
    }

    #summary() {
        const b = this.#backup!;
        const r = b.result!;
        const where = b.savedTo ? t('Saved to {path}.', { path: b.savedTo }) : t('Saved to your downloads.');
        return html`<aim-sheet heading=${t('Backed up')}>
            <p class="result" role="status">
                <strong>${b.savedAs || defaultBackupName(new Date(), this.format)}</strong>, ${sizeText(r.bytes)}. ${where}
                ${r.accounts.length
                    ? html`<ul class="accounts">
                          ${r.accounts.map((a) => html`<li>${a}</li>`)}
                      </ul>`
                    : html`<span class="caption">${t('No account is in it.')}</span>`}
            </p>
            <button slot="actions" class="btn" @click=${this.#close}>${t('Done')}</button>
        </aim-sheet>`;
    }

    #run = async (e: Event) => {
        e.preventDefault();
        const b = this.#backup!;
        const plain = this.format === 'plain';
        if (b.busy || (!plain && (!this.passphrase || this.passphrase !== this.confirmation))) return;
        const summary = await b.exportBackup(plain ? '' : this.passphrase, { format: this.format, passwords: this.passwords });
        if (summary) this.done = true;
    };

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/** Bytes for a human: the unit that keeps the number short. */
export function sizeText(bytes: number): string {
    if (bytes < 1024) return t('{n} B', { n: bytes });
    if (bytes < 1024 * 1024) return t('{n} KB', { n: Math.round(bytes / 1024) });
    return t('{n} MB', { n: (bytes / (1024 * 1024)).toFixed(1) });
}

registerSheet('backup', (_props, { store }) => html`<aim-backup-sheet .store=${store}></aim-backup-sheet>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-backup-sheet': AimBackupSheet;
    }
}
