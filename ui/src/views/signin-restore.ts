import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { RESTORE_ACCEPT } from '../state/backup.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';

/**
 * "Restore a backup": the sign-in card's screen for a backup made on
 * another device (`.aimbak` and its passphrase) or a portable XEP-0227
 * document and a passphrase to lock this device's storage with. What was the
 * welcome screen's restore panel until 2026-10-12; the restore itself is
 * still the shell's (`state/backup.ts`).
 *
 * Fires `restore-backup` `{ file: File, passphrase: string }`, bubbling and
 * composed; `busy` and `error` are the owner's report back.
 */
@customElement('aim-signin-restore')
export class AimSignInRestore extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: block;
            }

            .caption {
                line-height: 1.4;
            }

            input[type='file'] {
                width: 100%;
                font: inherit;
                color: var(--text-primary);
            }

            .go {
                width: 100%;
                min-height: 44px;
                border-radius: var(--radius-card);
                font-size: 15px;
                font-weight: 700;
            }
        `,
    ];

    /** What the last restore was refused for, in the backend's words; set by the owner. */
    @property({ type: String }) error = '';
    /** True while a restore is running: the button says so and does not fire twice. */
    @property({ type: Boolean }) busy = false;

    @state() private backupFile: File | null = null;
    @state() private passphrase = '';
    @state() private problem = '';

    override render() {
        const ready = !!this.backupFile && !!this.passphrase && !this.busy;
        const error = this.problem || this.error;
        return html`<p class="caption">
                ${t(
                    "A backup made by this application on another device (.aimbak) and the passphrase it was sealed with, or a portable XMPP document (.xml, XEP-0227) from this or other software and a passphrase to lock this device's storage with.",
                )}
            </p>
            <form @submit=${this.#onRestore}>
                <div class="field">
                    <label class="top" for="backup-file">${t('Backup file')}</label>
                    <input
                        id="backup-file"
                        type="file"
                        accept=${RESTORE_ACCEPT}
                        @change=${(e: Event) => {
                            this.backupFile = (e.target as HTMLInputElement).files?.[0] ?? null;
                            this.#clear();
                        }}
                    />
                </div>
                <div class="field">
                    <label class="top" for="backup-passphrase">${t('Passphrase')}</label>
                    <input
                        id="backup-passphrase"
                        type="password"
                        autocomplete="off"
                        .value=${this.passphrase}
                        @input=${(e: Event) => {
                            this.passphrase = (e.target as HTMLInputElement).value;
                            this.#clear();
                        }}
                    />
                </div>
                ${error ? html`<p class="error" role="alert">${error}</p>` : nothing}
                <button class="btn go restore-go" type="submit" ?disabled=${!ready}>
                    ${this.busy ? t('Restoring…') : t('Restore')}
                </button>
            </form>`;
    }

    #clear() {
        this.problem = '';
        this.error = '';
    }

    #onRestore = (e: Event) => {
        e.preventDefault();
        if (this.busy) return;
        if (!this.backupFile || !this.passphrase) {
            // The button is disabled for this, but Enter in the field is not.
            this.problem = !this.backupFile
                ? t('Choose the backup file first.')
                : t('A passphrase is needed: the one the backup was sealed with, or one to lock this device with.');
            return;
        }
        this.dispatchEvent(
            new CustomEvent('restore-backup', {
                detail: { file: this.backupFile, passphrase: this.passphrase },
                bubbles: true,
                composed: true,
            }),
        );
    };
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-signin-restore': AimSignInRestore;
    }
}
