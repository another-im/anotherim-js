import { registerPaymentLookup } from '../state/payment-rows.js';
import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { errorText } from '../state/observable.js';
import { onStoreOpen } from '../state/store.js';
import {
    countdown,
    payable,
    payments,
    secondsUntil,
    type PaymentNotice,
    type PaymentOption,
    type PaymentRequired,
    type PaymentsController,
} from '../state/payments.js';
import { formatAmount, formatLtc, formatSats, wallet, type WalletController } from '../state/wallet.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './qr-code.js';
import './sheet.js';

/*
 * A `<Required>` for the active account opens the sheet by itself, whatever
 * the refused stanza was: a message's row also gets its chip (message-row),
 * a join or an IQ has nothing else to hang the invoice on. A receipt, and a
 * proof from a contact, are a toast; the chat page draws them as a notice
 * line too (`<aim-payment-notice>`). Registered once the store is open: the
 * controller lives from then on, and `payment list` re-reads on connect.
 */
onStoreOpen((store) => {
    const p = payments(store);
    p.onRequired((row) => {
        if (row.acc !== store.state.activeAccount) return;
        store.ui.open('payment', { acc: row.acc, session: row.session });
    });
    p.onNotice((n) => {
        const text = noticeText(n);
        if (text) store.ui.toast(text);
    });
});

/** "Money arrived: 0.5 LTC from pavel@…", "Receipt: paid" -- the line of a notice. */
export function noticeText(n: PaymentNotice): string {
    // The party as a phrase of its own ("from pavel@…"), so a sentence can take it or not.
    const who = n.jid ? (n.direction === 'in' ? t('from {jid}', { jid: n.jid }) : t('to {jid}', { jid: n.jid })) : '';
    const amount = n.amount ? (n.currency === 'BTC' ? formatSats(n.amount) : n.currency === 'LTC' ? formatLtc(n.amount) : String(n.amount)) : '';
    switch (n.type) {
        case 'incoming':
            if (n.state === 'settled') {
                if (amount && who) return t('Money arrived: {amount} {who}', { amount, who });
                if (amount) return t('Money arrived: {amount}', { amount });
                return who ? t('Money arrived: {who}', { who }) : t('Money arrived');
            }
            if (n.state === 'pending') {
                if (amount && who) return t('A payment {who} is on its way: {amount}', { amount, who });
                if (amount) return t('A payment is on its way: {amount}', { amount });
                return who ? t('A payment {who} is on its way', { who }) : t('A payment is on its way');
            }
            if (n.state === 'failed') return who ? t('A payment {who} failed', { who }) : t('A payment failed');
            return who ? t('A payment {who} could not be verified yet', { who }) : t('A payment could not be verified yet');
        case 'receipt': {
            const state = n.state === 'settled' || n.state === '1' || n.state === 'true' ? t('paid') : n.state;
            const line = who ? t('Receipt {who}: {state}', { who, state }) : t('Receipt: {state}', { state });
            return `${line}${n.reference ? ` (${n.reference})` : ''}`;
        }
        case 'paid':
            return t('Paid; sending again');
        default:
            return '';
    }
}

/** What the option's URI says about the beneficiary, never its label. */
export function optionBeneficiary(o: PaymentOption): string {
    switch (o.kind) {
        case 'onchain':
        case 'mweb':
        case 'lightning_address':
            return o.address ?? '';
        case 'bolt11':
            return o.payee ?? '';
        case 'lnurl':
            return o.domain ?? o.url ?? '';
        default:
            return o.uri;
    }
}

/** The option's amount in its currency, or '' when the URI names none. */
export function optionAmount(o: PaymentOption): string {
    if (o.kind === 'bolt11' && o.amount_msat) return formatAmount('lightning', o.amount_msat);
    if ((o.kind === 'onchain' || o.kind === 'mweb') && o.amount) return formatLtc(o.amount);
    return '';
}

/**
 * "Payment required": `PaymentSheet.qml`'s twin (WALLET.md §5). The
 * service's text, the invoice's purpose and description, the expiry counting
 * down, and the options as cards in the service's order -- label, the amount
 * and beneficiary parsed from the URI, a QR of the `qr` text or the URI, and
 * *Pay with wallet* when the wallet is ready and the kind is one it pays,
 * else *Open* (the page's external handler, `window.open`) and *I have paid…*
 * for a reference typed in, which goes back as `payment retry` with
 * `proof_type reference`.
 *
 * After `pay` the sheet says "Paid, retrying"; a `payment-pending` refusal
 * lands as another `<Required>` for the session with its wait, and Retry is
 * offered once the countdown is out; a receipt drops the row and the sheet
 * closes on it.
 */
@customElement('aim-payment-sheet')
export class AimPaymentSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 460px;
            }

            .lead {
                margin: 0 0 8px;
            }

            .purpose {
                margin: 0 0 4px;
                font-weight: 600;
            }

            .expires {
                margin: 0 0 12px;
                font-size: var(--font-size-small);
                color: var(--text-dim);
            }

            .expires.soon {
                color: var(--negative);
            }

            .option {
                display: grid;
                grid-template-columns: 1fr auto;
                gap: 8px 12px;
                padding: 12px;
                margin-bottom: 10px;
                border-radius: var(--radius-control);
                border: var(--hairline-width) solid var(--hairline);
                background: var(--background);
            }

            .option .label {
                font-weight: 600;
            }

            .option .amount {
                font-size: var(--font-size-large);
            }

            .option .to {
                display: block;
                min-width: 0;
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow-wrap: anywhere;
            }

            .option .qr {
                grid-row: 1 / span 3;
                width: 96px;
                height: 96px;
                padding: 4px;
                background: #ffffff;
                border-radius: var(--radius-control);
            }

            .option aim-qr-code {
                width: 88px;
                height: 88px;
            }

            .option .acts {
                grid-column: 1 / -1;
                display: flex;
                flex-wrap: wrap;
                gap: 8px;
            }

            .state {
                margin: 0 0 12px;
                padding: 10px 12px;
                border-radius: var(--radius-control);
                background: var(--field);
            }

            .state.pending {
                border: 1px solid var(--warning);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @property({ type: String }) session = '';

    @state() private rev = 0;
    @state() private busy = false;
    @state() private error = '';
    /** Seconds of the retry-after wait still to run. */
    @state() private wait = 0;
    @state() private now = Date.now();

    #payments!: PaymentsController;
    #wallet!: WalletController;
    #off: Array<() => void> = [];
    #tick: ReturnType<typeof setInterval> | undefined;
    #waitStarted = 0;

    override connectedCallback() {
        super.connectedCallback();
        this.#payments = payments(this.store);
        this.#wallet = wallet(this.store);
        const bump = () => this.rev++;
        this.#off = [this.#payments.subscribe(bump), this.#wallet.subscribe(bump)];
        this.#tick = setInterval(() => {
            this.now = Date.now();
            const row = this.#row;
            if (row?.retryAfter) this.wait = Math.max(0, row.retryAfter - Math.floor((Date.now() - this.#waitStarted) / 1000));
        }, 1000);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
        clearInterval(this.#tick);
    }

    get #row(): PaymentRequired | undefined {
        return this.#payments.find(this.session);
    }

    override willUpdate() {
        const row = this.#row;
        // A row that came back with a wait starts its countdown from when it was seen.
        if (row?.retryAfter && this.#waitStarted !== row.received) {
            this.#waitStarted = row.received;
            this.wait = row.retryAfter;
        }
    }

    override render() {
        const row = this.#row;
        if (!row) {
            return html`<aim-sheet heading=${t('Payment required')}>
                <p class="caption settled" role="status">${t('This request is settled or was dismissed.')}</p>
                <button slot="actions" class="btn" @click=${this.#close}>${t('Done')}</button>
            </aim-sheet>`;
        }
        const left = secondsUntil(row.expires, this.now);
        const pending = row.reason === 'payment-pending';
        return html`<aim-sheet heading=${row.kind === 'iq-request' ? t('Invoice') : t('Payment required')}>
            ${row.text ? html`<p class="lead text">${row.text}</p>` : nothing}
            ${row.purpose ? html`<p class="purpose">${row.purpose}</p>` : nothing}
            ${row.description ? html`<p class="caption description">${row.description}</p>` : nothing}
            ${left >= 0
                ? html`<p class="expires ${left < 120 ? 'soon' : ''}">${left === 0 ? t('Expired') : t('Expires in {time}', { time: countdown(left) })}</p>`
                : nothing}
            ${row.paid && !pending ? html`<p class="state paid" role="status">${t('Paid, retrying…')}</p>` : nothing}
            ${pending
                ? html`<p class="state pending" role="status">
                      ${row.text || t('The service has not seen the payment yet.')}
                      ${this.wait > 0 ? html`<br />${t('Try again in {time}.', { time: countdown(this.wait) })}` : nothing}
                  </p>`
                : nothing}
            ${row.options.map((o, i) => this.#option(row, o, i))}
            ${row.options.length ? nothing : html`<p class="caption">${t('The service offered no way to pay.')}</p>`}
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            ${pending && row.paid
                ? html`<button slot="actions" class="btn retry" ?disabled=${this.busy || this.wait > 0} @click=${() => this.#retryPaid(row)}>${t('Retry')}</button>`
                : nothing}
            <button slot="actions" class="btn btn--quiet dismiss" ?disabled=${this.busy} @click=${() => this.#dismiss(row)}>${t('Dismiss')}</button>
        </aim-sheet>`;
    }

    #option(row: PaymentRequired, o: PaymentOption, i: number) {
        const canPay = payable(o) && this.#wallet.state === 'ready' && !(o.kind === 'bolt11' && o.expired);
        const needsLn = o.kind === 'bolt11' || o.kind === 'lightning_address' || o.kind === 'lnurl';
        const lnMissing = needsLn && !this.#wallet.lnBackend;
        const amount = optionAmount(o);
        return html`<div class="option" data-index=${i} data-kind=${o.kind}>
            <span class="label">${o.label || o.kind}</span>
            <div class="qr"><aim-qr-code .value=${o.qr || o.uri}></aim-qr-code></div>
            ${amount ? html`<span class="amount">${amount}</span>` : html`<span class="amount dim">${t('Any amount')}</span>`}
            <span class="to">${optionBeneficiary(o)}</span>
            <div class="acts">
                ${canPay && !lnMissing
                    ? html`<button class="btn pay" ?disabled=${this.busy || !!row.paid} @click=${() => this.#pay(row, o)}>${t('Pay with wallet')}</button>`
                    : nothing}
                ${lnMissing && canPay ? html`<span class="caption">${t('Needs a Lightning backend in the wallet.')}</span>` : nothing}
                ${!payable(o)
                    ? html`<button class="btn btn--quiet open" @click=${() => window.open(o.uri, '_blank', 'noopener')}>${t('Open')}</button>`
                    : nothing}
                <button class="btn btn--quiet paid-elsewhere" ?disabled=${this.busy} @click=${() => this.#havePaid(row, o)}>${t('I have paid…')}</button>
                <button class="btn btn--quiet copy" @click=${() => void this.store.ui.copy(o.uri, t('Copied'))}>${t('Copy')}</button>
            </div>
        </div>`;
    }

    async #pay(row: PaymentRequired, o: PaymentOption) {
        const beneficiary = optionBeneficiary(o);
        const amount = optionAmount(o);
        let amountMsat: number | undefined;
        if ((o.kind === 'lightning_address' || o.kind === 'lnurl') && !o.amount_msat) {
            const typed = await this.store.ui.prompt({
                title: t('How much?'),
                text: t('This method names no amount. Enter the sats to send to {beneficiary}.', { beneficiary }),
                label: t('Amount (sats)'),
                confirm: t('Next'),
            });
            if (typed === null) return;
            const sats = Number(typed.replace(/\s+/g, ''));
            if (!Number.isInteger(sats) || sats <= 0) {
                this.error = t('Whole sats, please.');
                return;
            }
            amountMsat = sats * 1000;
        }
        // The Review of §0 rule 1: the amount and the beneficiary from the URI.
        const ok = await this.store.ui.confirm({
            title: t('Pay with the wallet?'),
            text: t('{amount} to {beneficiary}. A payment cannot be taken back.', {
                amount: amount || (amountMsat ? formatSats(amountMsat) : t('The amount the request names')),
                beneficiary,
            }),
            confirm: t('Pay'),
        });
        if (!ok) return;
        this.busy = true;
        this.error = '';
        try {
            await this.#payments.pay(row.acc, row.session, o.uri, amountMsat !== undefined ? { amount_msat: amountMsat } : {});
        } catch (err) {
            this.error = errorText(err);
        }
        this.busy = false;
    }

    async #havePaid(row: PaymentRequired, o: PaymentOption) {
        const kind = o.proof || 'reference';
        const ref = await this.store.ui.prompt({
            title: t('I have paid'),
            text: t('Enter the {kind} the service will recognise for this payment.', { kind }),
            label: kind === 'preimage' ? t('Preimage') : kind === 'txid' ? t('Transaction id') : t('Reference'),
            confirm: t('Send proof'),
        });
        if (ref === null || !ref.trim()) return;
        this.busy = true;
        this.error = '';
        try {
            await this.#payments.retry(row.acc, row.session, 'reference', ref.trim());
        } catch (err) {
            this.error = errorText(err);
        }
        this.busy = false;
    }

    async #retryPaid(row: PaymentRequired) {
        if (!row.paid) return;
        this.busy = true;
        this.error = '';
        try {
            await this.#payments.retry(row.acc, row.session, row.paid.proof_type, row.paid.proof);
        } catch (err) {
            this.error = errorText(err);
        }
        this.busy = false;
    }

    async #dismiss(row: PaymentRequired) {
        this.busy = true;
        try {
            await this.#payments.dismiss(row.acc, row.session);
        } catch (err) {
            this.error = errorText(err);
            this.busy = false;
            return;
        }
        this.busy = false;
        this.#close();
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('payment', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-payment-sheet .store=${store} .acc=${acc} .session=${String(props.session ?? '')}></aim-payment-sheet>`;
});

/**
 * What the chat page says about money: a contact's proof that arrived and
 * was checked against the wallet (`<Incoming>`), and a receipt for what we
 * paid (`<Receipt>`), each a centred line over the feed like the call and
 * channel notices, never a bubble (WALLET.md §4.6 decision). A tap takes a
 * line down. Draws nothing for a chat with none, so the page keeps it
 * unconditionally.
 */
@customElement('aim-payment-notice')
export class AimPaymentNotice extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: block;
            }

            :host(:not([has])) {
                display: none;
            }

            .line {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 8px;
                width: min(520px, calc(100% - 24px));
                margin: 8px auto 0;
                padding: 7px 12px;
                border-radius: var(--radius-control);
                border: 1px solid var(--hairline);
                background: var(--surface);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
                box-shadow: var(--shadow-raised);
            }

            .line.settled {
                border-color: var(--positive);
                color: var(--text-primary);
            }

            .line span {
                flex: 1;
                min-width: 0;
            }
        `,
    ];

    @property({ attribute: false }) store: Store | null = null;

    @property() acc = '';

    @property({ attribute: false }) chat: ChatEntry | null = null;

    /** Reflected, so the host takes no room when there is nothing to say. */
    @property({ type: Boolean, reflect: true }) has = false;

    @state() private rev = 0;

    #off: (() => void) | undefined;

    override willUpdate(changed: Map<string, unknown>) {
        if (changed.has('store')) {
            this.#off?.();
            this.#off = this.store ? payments(this.store).subscribe(() => this.rev++) : undefined;
        }
        this.has = this.#notices().length > 0;
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
        this.#off = undefined;
    }

    #notices(): PaymentNotice[] {
        if (!this.store || !this.chat) return [];
        return payments(this.store).noticesFor(this.acc, this.chat.jid);
    }

    override render() {
        const list = this.#notices();
        if (!list.length || !this.store) return nothing;
        const p = payments(this.store);
        return html`${list.map(
            (n) => html`<button class="line ${n.state === 'settled' ? 'settled' : ''}" role="status" title=${t('Dismiss')} @click=${() => p.dismissNotice(n)}>
                <span>${noticeText(n)}</span>
            </button>`,
        )}`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-payment-sheet': AimPaymentSheet;
        'aim-payment-notice': AimPaymentNotice;
    }
}

// The chat page finds a "payment required" row's request through this, so it carries no wallet code of its own.
registerPaymentLookup((store, acc, chat, ids) => payments(store).forMessage(acc, chat, ids));
