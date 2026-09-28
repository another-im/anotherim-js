import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Store } from '../state/store.js';
import { errorText } from '../state/observable.js';
import { formatLtc, formatSats, parseLtc, parseSats, wallet, wireAmount, type WalletController, type WalletTx } from '../state/wallet.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './qr-code.js';
import './sheet.js';

export type ReceiveKind = 'onchain' | 'mweb' | 'lightning';

/**
 * "Receive": `WalletReceiveSheet.qml`'s twin (WALLET.md §5). A kind toggle
 * -- Litecoin, Litecoin private (MWEB) when it is on, Lightning when a
 * backend is set -- an optional amount and label, and the code: the BIP21
 * URI from `wallet receive` (or `mwebReceive`), or a BOLT11 from `lnInvoice`
 * (Lightning needs the amount). The address or invoice text sits under the
 * code with Copy.
 *
 * It watches the wallet's events for its own address or payment hash: a
 * `<Tx>` inbound to the address, or `<LnPaid>` with the invoice's hash, turns
 * the sheet into its "Received" state.
 */
@customElement('aim-wallet-receive')
export class AimWalletReceive extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 420px;
            }

            .kinds {
                display: flex;
                gap: 6px;
                margin-bottom: 12px;
            }

            .kinds button {
                flex: 1;
                padding: 8px 6px;
                border-radius: var(--radius-control);
                border: 1px solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
            }

            .kinds button[aria-pressed='true'] {
                border-color: var(--accent);
                border-width: 2px;
                padding: 7px 5px;
                font-weight: 600;
            }

            .qr {
                width: 236px;
                height: 236px;
                margin: 0 auto 10px;
                padding: 8px;
                border-radius: var(--radius-control);
                background: #ffffff;
                display: grid;
                place-items: center;
                color: #555;
            }

            aim-qr-code {
                width: 220px;
                height: 220px;
            }

            .text {
                font-size: var(--font-size-small);
                font-family: var(--font-mono, monospace);
                overflow-wrap: anywhere;
                margin: 0 0 8px;
            }

            .received {
                display: grid;
                gap: 8px;
                padding: 14px;
                border-radius: var(--radius-control);
                background: var(--field);
                border: 1px solid var(--positive);
                text-align: center;
            }

            .received strong {
                font-size: var(--font-size-large);
                color: var(--positive);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** The kind to start on. */
    @property({ type: String }) kind: ReceiveKind = 'onchain';

    @state() private amount = '';
    @state() private label = '';
    @state() private address = '';
    @state() private uri = '';
    @state() private busy = false;
    @state() private error = '';
    @state() private received: WalletTx | { amount: number; kind: 'lightning' } | null = null;
    @state() private rev = 0;

    #wallet!: WalletController;
    #paymentHash = '';
    #off: Array<() => void> = [];
    #gen = 0;

    override connectedCallback() {
        super.connectedCallback();
        this.#wallet = wallet(this.store);
        this.#off = [this.#wallet.subscribe(() => this.rev++), this.#wallet.onEvent(this.#onWalletEvent)];
        void this.#make();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    /** What the amount field's text is worth in the kind's unit, or null when it does not parse. */
    #amount(): bigint | null {
        const t = this.amount.trim();
        if (!t) return null;
        return this.kind === 'lightning' ? parseSats(t) : parseLtc(t);
    }

    #pick(kind: ReceiveKind) {
        if (kind === this.kind) return;
        this.kind = kind;
        this.received = null;
        void this.#make();
    }

    /** Ask for the code; a change of kind or amount while one is in flight drops the older answer. */
    async #make() {
        const gen = ++this.#gen;
        this.busy = true;
        this.error = '';
        this.address = '';
        this.uri = '';
        this.#paymentHash = '';
        const amount = this.#amount();
        if (this.amount.trim() && amount === null) {
            this.busy = false;
            this.error = this.kind === 'lightning' ? t('Whole sats, please.') : t('An LTC amount with up to eight decimals, please.');
            return;
        }
        try {
            if (this.kind === 'lightning') {
                if (amount === null || amount === 0n) {
                    this.busy = false;
                    this.error = t('A Lightning invoice needs an amount.');
                    return;
                }
                const inv = await this.#wallet.lnInvoice({ amount_msat: wireAmount(amount), memo: this.label.trim() || undefined });
                if (gen !== this.#gen) return;
                this.address = inv.bolt11;
                this.uri = `lightning:${inv.bolt11}`;
                this.#paymentHash = inv.payment_hash;
            } else if (this.kind === 'mweb') {
                const r = await this.#wallet.mwebReceive(amount === null ? undefined : wireAmount(amount));
                if (gen !== this.#gen) return;
                this.address = r.address;
                this.uri = r.uri || `litecoin:${r.address}`;
            } else {
                const r = await this.#wallet.receive({
                    kind: 'onchain',
                    amount: amount === null ? undefined : wireAmount(amount),
                    label: this.label.trim() || undefined,
                });
                if (gen !== this.#gen) return;
                this.address = r.address;
                this.uri = r.uri || `litecoin:${r.address}`;
            }
        } catch (err) {
            if (gen !== this.#gen) return;
            this.error = errorText(err);
        }
        this.busy = false;
    }

    #onWalletEvent = (name: string, args: Record<string, JsonValue>) => {
        if (this.received) return;
        if (name === 'Tx') {
            const tx = args.tx as unknown as WalletTx | undefined;
            if (tx && tx.direction === 'in' && this.address && (tx.addresses ?? []).includes(this.address)) this.received = tx;
        } else if (name === 'LnPaid') {
            if (this.#paymentHash && String(args.payment_hash ?? '') === this.#paymentHash) {
                this.received = { amount: Number(args.amount_msat ?? 0), kind: 'lightning' };
            }
        }
    };

    override render() {
        const w = this.#wallet;
        const kinds: Array<[ReceiveKind, string]> = [['onchain', 'Litecoin']];
        if (w.mwebOn) kinds.push(['mweb', t('Litecoin private')]);
        if (w.lnBackend) kinds.push(['lightning', 'Lightning']);
        const r = this.received;
        return html`<aim-sheet heading=${t('Receive')}>
            ${kinds.length > 1
                ? html`<div class="kinds" role="group" aria-label=${t('Kind')}>
                      ${kinds.map(
                          ([k, label]) => html`<button type="button" data-kind=${k} aria-pressed=${this.kind === k ? 'true' : 'false'} @click=${() => this.#pick(k)}>
                              ${label}
                          </button>`,
                      )}
                  </div>`
                : nothing}
            ${r
                ? html`<div class="received" role="status">
                      <strong>${t('Received')}</strong>
                      <span>${r.kind === 'lightning' ? formatSats(r.amount) : formatLtc(r.amount)}</span>
                  </div>`
                : html`<form class="fields" @submit=${(e: Event) => (e.preventDefault(), void this.#make())}>
                          <div class="row-inline">
                              <div class="field">
                                  <label class="top" for="receive-amount">${this.kind === 'lightning' ? t('Amount (sats)') : t('Amount (LTC)')}</label>
                                  <input
                                      id="receive-amount"
                                      type="text"
                                      inputmode="decimal"
                                      autocomplete="off"
                                      placeholder=${this.kind === 'lightning' ? '1200' : t('optional')}
                                      .value=${this.amount}
                                      @input=${(e: Event) => (this.amount = (e.target as HTMLInputElement).value)}
                                      @change=${() => void this.#make()}
                                  />
                              </div>
                              ${this.kind === 'mweb'
                                  ? nothing
                                  : html`<div class="field">
                                        <label class="top" for="receive-label">${this.kind === 'lightning' ? t('Memo') : t('Label')}</label>
                                        <input
                                            id="receive-label"
                                            type="text"
                                            autocomplete="off"
                                            placeholder=${t('optional')}
                                            .value=${this.label}
                                            @input=${(e: Event) => (this.label = (e.target as HTMLInputElement).value)}
                                            @change=${() => void this.#make()}
                                        />
                                    </div>`}
                          </div>
                      </form>
                      <div class="qr">
                          ${this.uri ? html`<aim-qr-code .value=${this.kind === 'lightning' ? this.uri.toUpperCase() : this.uri}></aim-qr-code>` : this.busy ? t('Making a code…') : nothing}
                      </div>
                      ${this.address ? html`<p class="text address">${this.address}</p>` : nothing}
                      ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
                      ${this.kind === 'mweb' ? html`<p class="caption">${t('A stealth address: safe to publish and reuse.')}</p>` : nothing}`}
            <button slot="actions" class="btn btn--quiet fresh" ?disabled=${this.busy} @click=${this.#fresh}>${t('New address')}</button>
            <button slot="actions" class="btn copy" ?disabled=${!this.address} @click=${() => void this.store.ui.copy(this.address, t('Address copied'))}>
                ${t('Copy')}
            </button>
        </aim-sheet>`;
    }

    /** The next unused address (`fresh`), or another invoice. */
    #fresh = async () => {
        this.received = null;
        if (this.kind !== 'onchain') return this.#make();
        const gen = ++this.#gen;
        this.busy = true;
        this.error = '';
        const amount = this.#amount();
        try {
            const r = await this.#wallet.receive({
                kind: 'onchain',
                amount: amount === null ? undefined : wireAmount(amount),
                label: this.label.trim() || undefined,
                fresh: true,
            });
            if (gen !== this.#gen) return;
            this.address = r.address;
            this.uri = r.uri || `litecoin:${r.address}`;
        } catch (err) {
            if (gen !== this.#gen) return;
            this.error = errorText(err);
        }
        this.busy = false;
    };
}

registerSheet(
    'wallet-receive',
    (props, { store }) => html`<aim-wallet-receive .store=${store} .kind=${String(props.kind ?? 'onchain') as ReceiveKind}></aim-wallet-receive>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-wallet-receive': AimWalletReceive;
    }
}
