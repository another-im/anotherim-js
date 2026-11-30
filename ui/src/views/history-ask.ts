import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { historyDeviceName, historySync, shortFingerprint, type HistorySync } from '../state/history-sync.js';
import { registerDialogMeta } from '../state/dialogs.js';
import { sharedStyles } from './shared-styles.js';
import { chosenAccountLabel } from '../state/account-color.js';
import './sheet.js';

/* Drawn by the shell, as the new-device question is; a popup always. */
registerDialogMeta('history-ask', { surfaces: ['modal'] });

/**
 * The question on the device that is asked (`state/history-sync.ts`): a
 * verified device of the account wants to fetch this one's encrypted
 * history. Which device (its name and the start of its key), with more
 * than one account which account's it is, and Don't
 * allow / Allow; Allow puts the device's own unlock up first. Closing the
 * sheet decides nothing. One device at a time, the next one after.
 */
@customElement('aim-history-ask')
export class AimHistoryAsk extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
            }

            .device {
                display: flex;
                gap: 10px;
                align-items: baseline;
                flex-wrap: wrap;
            }

            .fp {
                color: var(--text-dim);
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
            }

            .note {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .notice {
                color: var(--negative);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #sync: HistorySync | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#sync = historySync(this.store);
        this.#off = this.#sync.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        void this.rev;
        const s = this.#sync;
        const q = s?.pending;
        if (!s || !q) return nothing;
        const fp = shortFingerprint(q.fingerprint);
        const more = s.waiting - 1;
        return html`<aim-sheet data-sheet="history-ask" heading=${t('Allow this device to fetch encrypted history?')} @close=${() => s.later()}>
            <p class="device">
                <strong class="name">${historyDeviceName(q.label, q.device)}</strong>
                ${fp ? html`<span class="fp">${fp}</span>` : nothing}
            </p>
            ${this.#account(q.acc)}
            ${s.notice ? html`<p class="notice">${s.notice}</p>` : nothing}
            ${more > 0 ? html`<p class="note more">${tn('{n} more device waiting', '{n} more devices waiting', more)}</p>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet deny" ?disabled=${s.checking} @click=${() => s.deny()}>
                ${t("Don't allow")}
            </button>
            <button slot="actions" type="button" class="btn allow" ?disabled=${s.checking} @click=${() => void s.allow()}>
                ${t('Allow')}
            </button>
        </aim-sheet>`;
    }

    /** Whose history: the account, said where there is more than one (its name for it, and its address). */
    #account(acc: string) {
        if ((this.store.state?.accounts.length ?? 0) < 2) return nothing;
        const name = chosenAccountLabel(this.store, acc);
        return html`<p class="note account">${t('Account: {account}', { account: name ? `${name} · ${acc}` : acc })}</p>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-history-ask': AimHistoryAsk;
    }
}
