import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../state/store.js';
import { CONVERSATIONS_ACCEPT, conversationsImport, type ConversationsImportControl } from '../state/conversations-import.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';

/**
 * "Import from Conversations": the sign-in card's screen for a backup
 * Android's Conversations (or Monocles, Cheogram, blabber.im) made of one
 * account -- its `.ceb` file and the account's password, which is what
 * Conversations sealed it with. Picking the file shows what it is (the app,
 * the account, when) before the password is asked for; an account here that
 * has an OMEMO key of its own is not overwritten unless the user ticks the
 * box the refusal brings up. The import is `state/conversations-import.ts`'s.
 *
 * Fires `conversations-imported` `{ acc: string }`, bubbling and composed,
 * once the account is in.
 */
@customElement('aim-signin-conversations')
export class AimSignInConversations extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: block;
            }

            .caption,
            .what,
            .note {
                line-height: 1.4;
            }

            .what {
                font-weight: 600;
            }

            .note {
                color: var(--text-dim);
                font-size: 13px;
            }

            input[type='file'] {
                width: 100%;
                font: inherit;
                color: var(--text-primary);
            }

            label.check {
                display: flex;
                gap: 8px;
                align-items: flex-start;
                line-height: 1.4;
            }

            .importing {
                display: flex;
                flex-direction: column;
                gap: 10px;
                padding: 8px 0;
            }

            .importing progress {
                width: 100%;
                height: 8px;
                accent-color: var(--accent);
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

    @property({ attribute: false }) store: Store | null = null;

    @state() private password = '';
    @state() private replaceOmemo = false;
    @state() private problem = '';
    @state() private rev = 0;

    #control: ConversationsImportControl | null = null;
    #off: (() => void) | undefined;

    override willUpdate() {
        if (this.store && !this.#control) {
            this.#control = conversationsImport(this.store);
            this.#off = this.#control.subscribe(() => this.rev++);
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
        void this.#control?.reset();
        this.#control = null;
    }

    override render() {
        const c = this.#control;
        if (c && !c.available) {
            return html`<p class="caption">${t('Importing a backup is not available in this build.')}</p>`;
        }
        if (c?.importing) return this.#importingScreen(c);
        const info = c?.info ?? null;
        const busy = c?.busy ?? false;
        const error = this.problem || c?.error || '';
        const ready = !!info && !!this.password && !busy;
        return html`<p class="caption">
                ${t('A Conversations backup (.ceb, also from Monocles or Cheogram) and that account’s password.')}
            </p>
            <form @submit=${this.#onImport}>
                <div class="field">
                    <label class="top" for="ceb-file">${t('Backup file')}</label>
                    <input
                        id="ceb-file"
                        type="file"
                        accept=${CONVERSATIONS_ACCEPT}
                        ?disabled=${busy}
                        @change=${(e: Event) => {
                            this.problem = '';
                            this.replaceOmemo = false;
                            void c?.pick((e.target as HTMLInputElement).files?.[0] ?? null);
                        }}
                    />
                </div>
                ${info
                    ? html`<p class="what">
                              ${t('{app} backup of {account}, made {date}', {
                                  app: info.app,
                                  account: info.jid,
                                  date: new Date(info.created * 1000).toLocaleDateString(),
                              })}
                          </p>
                          ${info.exists
                              ? html`<p class="note">${t('This account is here already: the backup’s messages are added to the ones it has.')}</p>`
                              : nothing}`
                    : nothing}
                <div class="field">
                    <label class="top" for="ceb-password">${t('Account password')}</label>
                    <input
                        id="ceb-password"
                        type="password"
                        autocomplete="off"
                        .value=${this.password}
                        @input=${(e: Event) => {
                            this.password = (e.target as HTMLInputElement).value;
                            this.problem = '';
                        }}
                    />
                </div>
                ${c?.omemoConflict
                    ? html`<label class="check">
                          <input
                              type="checkbox"
                              class="replace-omemo"
                              .checked=${this.replaceOmemo}
                              @change=${(e: Event) => (this.replaceOmemo = (e.target as HTMLInputElement).checked)}
                          />
                          <span>${t('Replace this account’s encryption key here with the one from the backup')}</span>
                      </label>`
                    : nothing}
                <p class="note">
                    ${t('Your encryption key comes along. Stop using this account in Conversations afterwards.')}
                </p>
                ${error ? html`<p class="error" role="alert">${error}</p>` : nothing}
                <button class="btn go ceb-go" type="submit" ?disabled=${!ready}>
                    ${busy && info ? t('Importing…') : t('Import')}
                </button>
            </form>`;
    }

    /**
     * The import under way: the phase in words, a bar, and how far --
     * "N of M messages" while the messages go in, a percentage before.
     * Nothing to press: libtacky cannot stop an import half way cleanly.
     */
    #importingScreen(c: ConversationsImportControl) {
        const p = c.progress;
        const phase = p ? phaseWords(p.phase) : t('Opening the backup…');
        const known = !!p && p.total > 0;
        const count =
            p && known
                ? p.phase === 'messages'
                    ? t('{done} of {total} messages', { done: p.done.toLocaleString(), total: p.total.toLocaleString() })
                    : t('{percent}%', { percent: Math.floor((p.done * 100) / p.total) })
                : '';
        return html`<div class="importing" role="status" aria-live="polite">
            <p class="what phase">${phase}</p>
            ${known ? html`<progress class="bar" max=${p!.total} .value=${p!.done}></progress>` : html`<progress class="bar"></progress>`}
            ${count ? html`<p class="count">${count}</p>` : nothing}
            <p class="note">${t('This can take a few minutes. Keep the app open.')}</p>
        </div>`;
    }

    #onImport = async (e: Event) => {
        e.preventDefault();
        const c = this.#control;
        if (!c || c.busy) return;
        if (!c.info || !this.password) {
            // The button is disabled for this, but Enter in the field is not.
            this.problem = !c.info ? t('Choose the backup file first.') : t('Enter the account’s password.');
            return;
        }
        const result = await c.import(this.password, this.replaceOmemo);
        if (!result) return;
        this.password = '';
        this.dispatchEvent(
            new CustomEvent('conversations-imported', {
                detail: { acc: result.acc },
                bubbles: true,
                composed: true,
            }),
        );
    };
}

/** A phase of libtacky's import in words. */
function phaseWords(phase: string): string {
    switch (phase) {
        case 'decrypt':
            return t('Opening the backup…');
        case 'read':
            return t('Reading the backup…');
        case 'omemo':
            return t('Checking the encryption keys…');
        case 'accounts':
            return t('Setting up the account…');
        case 'messages':
            return t('Adding messages…');
        case 'finishing':
            return t('Finishing…');
        default:
            return t('Importing…');
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-signin-conversations': AimSignInConversations;
    }
}
