import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { errorText } from '../state/observable.js';
import { payments, type PaymentOption, type PaymentRequired, type PaymentsController } from '../state/payments.js';
import { formatLtc, formatSats, parseLtc, parseSats, wallet, walletOffered, wireAmount, type WalletController } from '../state/wallet.js';
import { contribute } from './menus.js';
import { optionBeneficiary } from './payment-sheet.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';

type Currency = 'LTC' | 'BTC';
type Step = 'amount' | 'review' | 'sending' | 'done';

/** "Send money…" on a 1:1's row and header, and on the contact's details. */
function sendMoneyItem(acc: string, jid: string, store: Store) {
    return {
        label: t('Send money…'),
        icon: 'send',
        run: () => store.ui.open('send-money', { acc, jid }),
    };
}

contribute('chat-row', 450, ({ acc, chat }, store) => [!chat.groupchat && walletOffered(store) && sendMoneyItem(acc, chat.jid, store)]);
contribute('chat-header', 450, ({ acc, chat }, store) => [!chat.groupchat && walletOffered(store) && sendMoneyItem(acc, chat.jid, store)]);
contribute('contact-details', 100, ({ acc, jid }, store) => [walletOffered(store) && sendMoneyItem(acc, jid, store)]);

/** The first of the peer's options that takes this currency, in the order they offered them. */
export function optionFor(options: PaymentOption[], currency: Currency): PaymentOption | undefined {
    const ltc = (o: PaymentOption) => o.kind === 'onchain' || o.kind === 'mweb';
    const btc = (o: PaymentOption) => o.kind === 'bolt11' || o.kind === 'lightning_address' || o.kind === 'lnurl';
    return options.find(currency === 'LTC' ? ltc : btc);
}

/**
 * "Send money" to a contact: `SendMoneySheet.qml`'s twin (WALLET.md §5).
 * Amount, currency (LTC; BTC too when the wallet has a Lightning backend)
 * and a memo, then a Review that names the method the peer offered -- their
 * published methods (`payment methods`, PEP) when they have one of the
 * currency, else an invoice asked for now (`payment requestInvoice` with
 * `service transfer`) -- and Send.
 *
 * Send is `payment send` (the whole flow in the backend: invoice, pay,
 * proof message) when the Review stood on the PEP item, and `payment pay`
 * of the invoice already requested when it stood on that, so no second
 * invoice is minted. Both carry `confirmed: 1`. Greyed with the reason when
 * the peer offers nothing this currency can reach.
 */
@customElement('aim-send-money')
export class AimSendMoney extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 420px;
            }

            .currency {
                display: flex;
                gap: 6px;
            }

            .currency button {
                flex: 1;
                padding: 8px 6px;
                border-radius: var(--radius-control);
                border: 1px solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
            }

            .currency button[aria-pressed='true'] {
                border-color: var(--accent);
                border-width: 2px;
                padding: 7px 5px;
                font-weight: 600;
            }

            .facts {
                display: grid;
                grid-template-columns: auto 1fr;
                gap: 6px 14px;
                margin: 0 0 12px;
            }

            .facts dt {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .facts dd {
                margin: 0;
                min-width: 0;
                overflow-wrap: anywhere;
            }

            .facts dd.strong {
                font-weight: 600;
                font-size: var(--font-size-large);
            }

            .method {
                padding: 10px 12px;
                margin: 0 0 12px;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .method .to {
                display: block;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .none {
                margin: 0 0 12px;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                border: 1px solid var(--warning);
            }

            .done {
                margin: 0 0 10px;
                font-size: var(--font-size-large);
                font-weight: 600;
                color: var(--positive);
            }

            .proof {
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) jid = '';

    @state() private step: Step = 'amount';
    @state() private amount = '';
    @state() private currency: Currency = 'LTC';
    @state() private memo = '';
    @state() private busy = false;
    @state() private error = '';
    /** The peer's method the Review stands on, and where it came from. */
    @state() private method: { option: PaymentOption; via: 'pep' | 'invoice'; invoice?: PaymentRequired } | null = null;
    /** Why nothing can be sent, once the Review looked. */
    @state() private reason = '';
    @state() private result: { proof_type: string; proof: string; session: string } | null = null;
    @state() private rev = 0;

    #payments!: PaymentsController;
    #wallet!: WalletController;
    #off: Array<() => void> = [];

    override connectedCallback() {
        super.connectedCallback();
        this.#payments = payments(this.store);
        this.#wallet = wallet(this.store);
        const bump = () => this.rev++;
        this.#off = [this.#payments.subscribe(bump), this.#wallet.subscribe(bump)];
        // Their published methods, read early so the Review has them at hand.
        void this.#payments.methods(this.acc, this.jid).catch(() => undefined);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    #amountValue(): bigint | null {
        const typed = this.amount.trim();
        if (!typed) return null;
        return this.currency === 'BTC' ? parseSats(typed) : parseLtc(typed);
    }

    #amountText(v: bigint): string {
        return this.currency === 'BTC' ? formatSats(v) : formatLtc(v);
    }

    /** Find what the peer offers for this currency: PEP first, else an invoice asked for now. */
    #review = async (e?: Event) => {
        e?.preventDefault();
        const amount = this.#amountValue();
        if (amount === null || amount <= 0n) {
            this.error = this.currency === 'BTC' ? t('Whole sats, please.') : t('An LTC amount with up to eight decimals, please.');
            return;
        }
        this.busy = true;
        this.error = '';
        this.reason = '';
        this.method = null;
        try {
            const published = this.#payments.methodsOf(this.jid) ?? (await this.#payments.methods(this.acc, this.jid).catch(() => ({ options: [], updated: '' })));
            const fromPep = optionFor(published.options, this.currency);
            if (fromPep) {
                this.method = { option: fromPep, via: 'pep' };
            } else {
                try {
                    const invoice = await this.#payments.requestInvoice(this.acc, this.jid, 'transfer', {
                        amount: wireAmount(amount),
                        currency: this.currency,
                        memo: this.memo.trim() || undefined,
                    });
                    const option = optionFor(invoice.options, this.currency);
                    if (option) this.method = { option, via: 'invoice', invoice };
                    else this.reason = t('They offered no way to receive {currency}.', { currency: this.currency });
                } catch (err) {
                    this.reason = t('They have not published a way to be paid, and asking did not work: {error}', { error: errorText(err) });
                }
            }
        } finally {
            this.busy = false;
        }
        this.step = 'review';
    };

    #send = async () => {
        const amount = this.#amountValue();
        const m = this.method;
        if (amount === null || !m) return;
        this.step = 'sending';
        this.error = '';
        try {
            if (m.via === 'invoice' && m.invoice) {
                const r = await this.#payments.pay(this.acc, m.invoice.session, m.option.uri, {
                    ...(this.currency === 'BTC' && !m.option.amount_msat ? { amount_msat: wireAmount(amount) } : {}),
                });
                this.result = { session: m.invoice.session, proof_type: r.proof_type, proof: r.proof };
            } else {
                const r = await this.#payments.send(this.acc, this.jid, wireAmount(amount), this.currency, this.memo.trim());
                this.result = { session: r.session, proof_type: r.proof_type, proof: r.proof };
            }
            this.step = 'done';
        } catch (err) {
            this.error = errorText(err);
            this.step = 'review';
        }
    };

    override render() {
        const name = this.store.state.chats.find((c) => c.jid === this.jid)?.name || this.jid;
        switch (this.step) {
            case 'amount':
                return this.#amountScreen(name);
            case 'review':
            case 'sending':
                return this.#reviewScreen(name);
            case 'done':
                return this.#doneScreen(name);
        }
    }

    #amountScreen(name: string) {
        const w = this.#wallet;
        const ready = w.state === 'ready';
        const btc = !!w.lnBackend;
        return html`<aim-sheet heading=${t('Send money to {name}', { name })}>
            ${ready ? nothing : html`<p class="error" role="alert">${w.state === 'none' ? t('Set up the wallet first.') : t('The wallet is not ready.')}</p>`}
            <form @submit=${this.#review}>
                ${btc
                    ? html`<div class="field">
                          <span>${t('Currency')}</span>
                          <div class="currency" role="group" aria-label=${t('Currency')}>
                              <button type="button" data-currency="LTC" aria-pressed=${this.currency === 'LTC' ? 'true' : 'false'} @click=${() => (this.currency = 'LTC')}>Litecoin</button>
                              <button type="button" data-currency="BTC" aria-pressed=${this.currency === 'BTC' ? 'true' : 'false'} @click=${() => (this.currency = 'BTC')}>Lightning (BTC)</button>
                          </div>
                      </div>`
                    : nothing}
                <div class="field">
                    <label class="top" for="money-amount">${this.currency === 'BTC' ? t('Amount (sats)') : t('Amount (LTC)')}</label>
                    <input
                        id="money-amount"
                        type="text"
                        inputmode="decimal"
                        autocomplete="off"
                        autofocus
                        .value=${this.amount}
                        @input=${(e: Event) => {
                            this.amount = (e.target as HTMLInputElement).value;
                            this.error = '';
                        }}
                    />
                </div>
                <div class="field">
                    <label class="top" for="money-memo">${t('Memo')}</label>
                    <input id="money-memo" type="text" autocomplete="off" placeholder=${t('lunch')} .value=${this.memo} @input=${(e: Event) => (this.memo = (e.target as HTMLInputElement).value)} />
                </div>
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" class="btn review" ?disabled=${!ready || this.busy || !this.amount.trim()} @click=${this.#review}>
                ${this.busy ? t('Asking…') : t('Review')}
            </button>
        </aim-sheet>`;
    }

    #reviewScreen(name: string) {
        const amount = this.#amountValue() ?? 0n;
        const m = this.method;
        const sending = this.step === 'sending';
        return html`<aim-sheet heading=${t('Review')} ?sticky=${sending}>
            <dl class="facts">
                <dt>${t('Amount')}</dt>
                <dd class="strong amount">${this.#amountText(amount)}</dd>
                <dt>${t('To')}</dt>
                <dd class="who">${name}${name !== this.jid ? html` <span class="dim">${this.jid}</span>` : nothing}</dd>
                ${this.memo.trim() ? html`<dt>${t('Memo')}</dt><dd>${this.memo.trim()}</dd>` : nothing}
            </dl>
            ${m
                ? html`<div class="method" data-via=${m.via}>
                      <strong>${m.option.label || m.option.kind}</strong>
                      <span class="to">${optionBeneficiary(m.option)}</span>
                      <span class="caption">${m.via === 'pep' ? t('From their published payment methods.') : t('An invoice they issued just now.')}</span>
                  </div>`
                : html`<p class="none" role="alert">${this.reason || t('They offer no way to receive this.')}</p>`}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" class="btn btn--quiet back" ?disabled=${sending} @click=${() => (this.step = 'amount')}>${t('Back')}</button>
            <button slot="actions" class="btn confirm" ?disabled=${!m || sending} @click=${this.#send}>${sending ? t('Sending…') : t('Send')}</button>
        </aim-sheet>`;
    }

    #doneScreen(name: string) {
        const r = this.result!;
        const amount = this.#amountValue() ?? 0n;
        return html`<aim-sheet heading=${t('Sent')}>
            <p class="done" role="status">${t('{amount} sent to {name}', { amount: this.#amountText(amount), name })}</p>
            <p class="caption">${t('The proof went to them in the chat; their receipt will show there too.')}</p>
            <dl class="facts">
                <dt>${r.proof_type === 'preimage' ? t('Preimage') : t('Transaction')}</dt>
                <dd class="proof">${r.proof}</dd>
            </dl>
            <button slot="actions" class="btn btn--quiet copy" @click=${() => void this.store.ui.copy(r.proof, t('Copied'))}>${t('Copy')}</button>
            <button slot="actions" class="btn done-close" @click=${() => this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }))}>
                ${t('Done')}
            </button>
        </aim-sheet>`;
    }
}

registerSheet('send-money', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-send-money .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-send-money>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-send-money': AimSendMoney;
    }
}
