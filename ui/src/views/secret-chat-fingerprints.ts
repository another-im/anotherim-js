import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { errorText } from '../state/observable.js';
import { fingerprintGroups, resourceOf, secretChats } from '../state/secret-chats.js';
import type { Store } from '../state/store.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { t } from '../i18n/index.js';
import './sheet.js';

/**
 * Both OTR fingerprints, theirs and ours, in the five groups of eight they
 * are read out in (GROUPCALLS.md §4.5), and the manual "I have verified"
 * switch for when the two of you compared them over another channel --
 * `otr verify -value 1|0`. SMP success flips the same switch on the module's
 * side; here it only reflects it. A tap on a key copies it spaced.
 */
@customElement('aim-secret-chat-fingerprints')
export class AimSecretChatFingerprints extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .key {
                display: block;
                width: 100%;
                text-align: left;
                padding: 6px 0;
                border-radius: var(--radius-control);
            }

            .key:hover .groups {
                color: var(--accent-deep);
            }

            .groups {
                display: flex;
                flex-wrap: wrap;
                gap: 4px 12px;
                font-family: var(--font-mono);
                font-size: var(--font-size);
                color: var(--text-primary);
            }

            .groups span {
                white-space: nowrap;
            }

            .check {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-top: 6px;
            }

            .pending {
                color: var(--text-dim);
                margin: 0;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The peer's full JID. */
    @property({ type: String }) jid = '';

    @state() private error = '';
    @state() private tick = 0;

    #off: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.store ? secretChats(this.store).subscribe(() => this.tick++) : undefined;
        }
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    override render() {
        const sc = secretChats(this.store);
        const who = resourceOf(this.jid) || this.jid;
        const s = sc.stateOf(this.acc, this.jid);
        const own = sc.ownFingerprint(this.acc);
        const verified = s.trust === 'verified';
        return html`<aim-sheet heading=${t('Fingerprints')}>
            <section class="card">
                <h3>${who}</h3>
                ${s.fingerprint
                    ? html`${this.#key(s.fingerprint, 'theirs')}
                          <label class="check">
                              <input
                                  type="checkbox"
                                  class="verified"
                                  .checked=${verified}
                                  @change=${(e: Event) => this.#verify((e.target as HTMLInputElement).checked)}
                              />
                              <span>${t('I have verified this fingerprint')}</span>
                          </label>
                          <p class="caption">
                              ${t('Compare it with what they see on their side, over a call or in person. Verifying through a question does this for you.')}
                          </p>`
                    : html`<p class="pending">${t('Their fingerprint arrives once the secret chat is established.')}</p>`}
            </section>
            <section class="card">
                <h3>${t('This device')}</h3>
                ${own
                    ? this.#key(own, 'ours')
                    : html`<p class="pending">${t('This device gets its key once the account has connected.')}</p>`}
            </section>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" class="btn" @click=${this.#close}>${t('Close')}</button>
        </aim-sheet>`;
    }

    #key(hex: string, whose: string) {
        const groups = fingerprintGroups(hex);
        return html`<button class="key ${whose}" type="button" title=${t('Copy the fingerprint')} @click=${() => this.#copy(hex)}>
            <span class="groups">${groups.map((g) => html`<span>${g}</span>`)}</span>
        </button>`;
    }

    #copy(hex: string) {
        void this.store.ui.copy(fingerprintGroups(hex).join(' '), t('Fingerprint copied'));
    }

    #verify(on: boolean) {
        this.error = '';
        secretChats(this.store)
            .verify(this.acc, this.jid, on)
            .catch((err: unknown) => (this.error = errorText(err)));
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('secret-chat-fingerprints', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    const jid = String(props.jid ?? '');
    return html`<aim-secret-chat-fingerprints .store=${store} .acc=${acc} .jid=${jid}></aim-secret-chat-fingerprints>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-secret-chat-fingerprints': AimSecretChatFingerprints;
    }
}
