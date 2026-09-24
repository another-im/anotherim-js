import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { formatLocale, t, tn } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { errorText } from '../state/observable.js';
import {
    formatLtc,
    formatSats,
    ltcDecimal,
    parseLtc,
    parseSats,
    wallet,
    wireAmount,
    type EstimateResult,
    type Fees,
    type LnResolved,
    type Validated,
    type WalletController,
} from '../state/wallet.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './sheet.js';

type Step = 'input' | 'form' | 'review' | 'sending' | 'done';
type Speed = 'fast' | 'normal' | 'slow';

/** What the result screen shows and copies. */
export interface SendOutcome {
    kind: 'onchain' | 'mweb' | 'lightning';
    /** The txid, or the preimage for Lightning. */
    proof: string;
    amountText: string;
    feeText: string;
}

/**
 * "Send": `WalletSendSheet.qml`'s twin (WALLET.md §5). One paste field;
 * `wallet validate` says what it is and the form adapts -- an address or
 * BIP21 URI (the amount prefilled and locked when the URI has one), an MWEB
 * address ("private send"), a BOLT11 (its description, amount and expiry
 * decoded by the engine), a Lightning Address or LNURL (resolved for the
 * domain, the description and the sats range). On-chain sends pick a fee
 * from `fees` and see the `estimate`.
 *
 * Review shows the amount, the fee, the total and the beneficiary **as
 * parsed from the URI** -- never the label someone attached to it -- and
 * only then Send calls `send` / `mwebSend` / `lnPay`, which the controller
 * marks `confirmed: 1`. The result carries the txid or preimage with Copy.
 */
@customElement('aim-wallet-send')
export class AimWalletSend extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 460px;
            }

            textarea {
                width: 100%;
                min-height: 64px;
                padding: 9px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background: var(--field);
                color: var(--text-primary);
                font: inherit;
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                resize: vertical;
            }

            .kind {
                display: inline-block;
                margin: 0 0 10px;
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

            .speeds {
                display: flex;
                gap: 6px;
                margin-bottom: 12px;
            }

            .speeds button {
                flex: 1;
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 2px;
                padding: 8px 6px;
                border-radius: var(--radius-control);
                border: 1px solid var(--hairline);
                background: var(--surface);
                color: var(--text-primary);
            }

            .speeds button[aria-pressed='true'] {
                border-color: var(--accent);
                border-width: 2px;
                padding: 7px 5px;
                font-weight: 600;
            }

            .speeds small {
                color: var(--text-dim);
                font-weight: normal;
            }

            .proof {
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                overflow-wrap: anywhere;
                padding: 10px;
                border-radius: var(--radius-control);
                background: var(--field);
                margin: 0 0 10px;
            }

            .done {
                margin: 0 0 10px;
                font-size: var(--font-size-large);
                font-weight: 600;
                color: var(--positive);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    /** Text to start from (a URI handed to the sheet, say). */
    @property({ type: String }) text = '';

    @state() private step: Step = 'input';
    @state() private parsed: Validated | null = null;
    @state() private amount = '';
    @state() private comment = '';
    @state() private memo = '';
    @state() private speed: Speed = 'normal';
    @state() private fees: Fees | null = null;
    @state() private estimate: EstimateResult | null = null;
    @state() private resolved: LnResolved | null = null;
    @state() private busy = false;
    @state() private error = '';
    @state() private outcome: SendOutcome | null = null;
    @state() private rev = 0;

    #wallet!: WalletController;
    #off: (() => void) | undefined;
    #gen = 0;

    override connectedCallback() {
        super.connectedCallback();
        this.#wallet = wallet(this.store);
        this.#off = this.#wallet.subscribe(() => this.rev++);
        if (this.text) void this.#validate();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    // -- steps -----------------------------------------------------------

    /** `validate`, then the resolve or fee reads the kind needs; the amount is prefilled from the URI. */
    async #validate() {
        const text = this.text.trim();
        if (!text) return;
        const gen = ++this.#gen;
        this.busy = true;
        this.error = '';
        try {
            const v = await this.#wallet.validate(text);
            if (gen !== this.#gen) return;
            this.parsed = v;
            this.resolved = null;
            this.estimate = null;
            this.fees = null;
            if (v.kind === 'unknown') {
                this.error = t('Not a Litecoin address, a payment URI, a Lightning invoice or a Lightning Address.');
                this.busy = false;
                return;
            }
            if (v.kind === 'bolt11' && v.expired) {
                this.error = t('This invoice has expired.');
            }
            this.amount = this.#prefilled(v);
            this.step = 'form';
            if (v.kind === 'onchain') {
                this.fees = await this.#wallet.fees().catch(() => null);
                if (gen !== this.#gen) return;
                await this.#estimate(gen);
            } else if (v.kind === 'lightning_address' || v.kind === 'lnurl') {
                const target = v.kind === 'lnurl' ? (v.url ?? text) : (v.address ?? text);
                this.resolved = await this.#wallet.lnResolve(target);
            }
        } catch (err) {
            if (gen !== this.#gen) return;
            this.error = errorText(err);
        }
        if (gen === this.#gen) this.busy = false;
    }

    #prefilled(v: Validated): string {
        if ((v.kind === 'onchain' || v.kind === 'mweb') && v.amount) return ltcDecimal(v.amount).replace(/ /g, '');
        if (v.kind === 'bolt11' && v.amount_msat) return String(Math.floor(v.amount_msat / 1000));
        return '';
    }

    /** Whether the URI fixed the amount (then the field is locked). */
    get #locked(): boolean {
        const v = this.parsed;
        if (!v) return false;
        if ((v.kind === 'onchain' || v.kind === 'mweb') && v.amount) return true;
        return v.kind === 'bolt11' && !!v.amount_msat;
    }

    get #lightning(): boolean {
        const k = this.parsed?.kind;
        return k === 'bolt11' || k === 'lightning_address' || k === 'lnurl';
    }

    /** The typed or prefilled amount in the kind's unit (litoshi or msat), or null. */
    #amountValue(): bigint | null {
        const v = this.parsed;
        if (!v) return null;
        if (this.#locked) return BigInt((v.kind === 'bolt11' ? v.amount_msat : v.amount) ?? 0);
        const typed = this.amount.trim();
        if (!typed) return null;
        return this.#lightning ? parseSats(typed) : parseLtc(typed);
    }

    #feeRate(): number | undefined {
        if (!this.fees) return undefined;
        return this.fees[this.speed];
    }

    async #estimate(gen = this.#gen) {
        const v = this.parsed;
        const amount = this.#amountValue();
        if (!v || v.kind !== 'onchain' || amount === null || amount <= 0n) {
            this.estimate = null;
            return;
        }
        try {
            const e = await this.#wallet.estimate({ address: v.address ?? '', amount: wireAmount(amount), fee_rate: this.#feeRate() });
            if (gen === this.#gen) this.estimate = e;
        } catch (err) {
            if (gen === this.#gen) this.error = errorText(err);
        }
    }

    #pickSpeed(s: Speed) {
        this.speed = s;
        void this.#estimate();
    }

    /** What stops Review, or ''. */
    #problem(): string {
        const v = this.parsed;
        if (!v) return t('Paste something first.');
        const amount = this.#amountValue();
        if (amount === null) return this.#lightning ? t('Whole sats, please.') : t('An LTC amount with up to eight decimals, please.');
        if (amount <= 0n) return t('The amount must be more than zero.');
        if (v.kind === 'bolt11' && v.expired) return t('This invoice has expired.');
        if (this.resolved) {
            if (this.resolved.min_msat && amount < BigInt(this.resolved.min_msat)) return t('At least {amount}.', { amount: formatSats(this.resolved.min_msat) });
            if (this.resolved.max_msat && amount > BigInt(this.resolved.max_msat)) return t('At most {amount}.', { amount: formatSats(this.resolved.max_msat) });
        }
        if (this.#lightning && !this.#wallet.lnBackend) return t('No Lightning backend is set up in the wallet settings.');
        return '';
    }

    #review = (e?: Event) => {
        e?.preventDefault();
        const problem = this.#problem();
        if (problem) {
            this.error = problem;
            return;
        }
        this.error = '';
        this.step = 'review';
    };

    #send = async () => {
        const v = this.parsed;
        const amount = this.#amountValue();
        if (!v || amount === null) return;
        this.step = 'sending';
        this.error = '';
        try {
            if (v.kind === 'onchain') {
                const r = await this.#wallet.send({
                    address: v.uri || v.address || '',
                    amount: this.#locked ? undefined : wireAmount(amount),
                    fee_rate: this.#feeRate(),
                    memo: this.memo.trim() || undefined,
                });
                this.outcome = { kind: 'onchain', proof: r.txid, amountText: formatLtc(r.amount ?? amount), feeText: formatLtc(r.fee ?? 0) };
            } else if (v.kind === 'mweb') {
                const r = await this.#wallet.mwebSend({ address: v.address ?? '', amount: wireAmount(amount), fee_rate: this.#feeRate() });
                this.outcome = { kind: 'mweb', proof: r.txid, amountText: formatLtc(amount), feeText: formatLtc(r.fee ?? 0) };
            } else if (v.kind === 'bolt11') {
                const r = await this.#wallet.lnPay({ invoice: v.bolt11 ?? '', amount_msat: this.#locked ? undefined : wireAmount(amount) });
                this.outcome = { kind: 'lightning', proof: r.preimage, amountText: formatSats(r.amount_msat ?? amount), feeText: formatSats(r.fee_msat ?? 0) };
            } else {
                const r = await this.#wallet.lnPay({
                    address: v.kind === 'lnurl' ? (v.url ?? '') : (v.address ?? ''),
                    amount_msat: wireAmount(amount),
                    comment: this.comment.trim() || undefined,
                });
                this.outcome = { kind: 'lightning', proof: r.preimage, amountText: formatSats(r.amount_msat ?? amount), feeText: formatSats(r.fee_msat ?? 0) };
            }
            this.step = 'done';
        } catch (err) {
            this.error = errorText(err);
            this.step = 'review';
        }
    };

    #reset() {
        this.#gen++;
        this.step = 'input';
        this.text = '';
        this.parsed = null;
        this.amount = '';
        this.comment = '';
        this.memo = '';
        this.estimate = null;
        this.fees = null;
        this.resolved = null;
        this.error = '';
        this.outcome = null;
        this.busy = false;
    }

    // -- render ----------------------------------------------------------

    override render() {
        switch (this.step) {
            case 'input':
                return this.#input();
            case 'form':
                return this.#form();
            case 'review':
            case 'sending':
                return this.#reviewScreen();
            case 'done':
                return this.#doneScreen();
        }
    }

    #input() {
        return html`<aim-sheet heading=${t('Send')}>
            <form @submit=${(e: Event) => (e.preventDefault(), void this.#validate())}>
                <div class="field">
                    <label class="top" for="send-text">${t('Address, payment link or invoice')}</label>
                    <textarea
                        id="send-text"
                        autofocus
                        autocomplete="off"
                        spellcheck="false"
                        placeholder="ltc1q…, litecoin:…, lnbc…, name@domain"
                        .value=${this.text}
                        @input=${(e: Event) => (this.text = (e.target as HTMLTextAreaElement).value)}
                    ></textarea>
                </div>
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" class="btn next" ?disabled=${this.busy || !this.text.trim()} @click=${() => void this.#validate()}>
                ${t('Next')}
            </button>
        </aim-sheet>`;
    }

    #kindLabel(v: Validated): string {
        switch (v.kind) {
            case 'onchain':
                return 'Litecoin';
            case 'mweb':
                return t('Litecoin · private send');
            case 'bolt11':
                return t('Lightning invoice');
            case 'lightning_address':
                return t('Lightning Address');
            case 'lnurl':
                return 'LNURL';
            default:
                return '';
        }
    }

    /** Who gets the money, from the parsed fields only. */
    #beneficiary(v: Validated): string {
        switch (v.kind) {
            case 'onchain':
            case 'mweb':
                return v.address ?? '';
            case 'bolt11':
                return v.payee ?? '';
            case 'lightning_address':
                return v.address ?? '';
            case 'lnurl':
                return this.resolved?.domain ?? v.url ?? '';
            default:
                return '';
        }
    }

    #form() {
        const v = this.parsed!;
        const lightning = this.#lightning;
        const facts: TemplateResult[] = [];
        if (v.kind === 'bolt11') {
            if (v.description) facts.push(html`<dt>${t('For')}</dt><dd class="description">${v.description}</dd>`);
            facts.push(html`<dt>${t('To')}</dt><dd class="payee">${v.payee ?? ''}</dd>`);
            if (v.expires) facts.push(html`<dt>${t('Expires')}</dt><dd>${v.expired ? t('expired') : new Date(v.expires * 1000).toLocaleString(formatLocale())}</dd>`);
        } else if (this.resolved) {
            facts.push(html`<dt>${t('Domain')}</dt><dd class="domain">${this.resolved.domain}</dd>`);
            if (this.resolved.description) facts.push(html`<dt>${t('Says')}</dt><dd class="description">${this.resolved.description}</dd>`);
            facts.push(html`<dt>${t('Range')}</dt><dd>${formatSats(this.resolved.min_msat)} – ${formatSats(this.resolved.max_msat)}</dd>`);
        } else if (v.kind === 'onchain' && v.label) {
            facts.push(html`<dt>${t('Label')}</dt><dd class="label">${v.label}</dd>`);
        }
        return html`<aim-sheet heading=${t('Send')}>
            <span class="chip kind">${this.#kindLabel(v)}</span>
            <dl class="facts">
                <dt>${t('To')}</dt>
                <dd class="beneficiary">${this.#beneficiary(v)}</dd>
                ${facts}
            </dl>
            <form @submit=${this.#review}>
                <div class="field">
                    <label class="top" for="send-amount">${lightning ? t('Amount (sats)') : t('Amount (LTC)')}</label>
                    <input
                        id="send-amount"
                        type="text"
                        inputmode="decimal"
                        autocomplete="off"
                        ?readonly=${this.#locked}
                        .value=${this.amount}
                        @input=${(e: Event) => {
                            this.amount = (e.target as HTMLInputElement).value;
                            this.error = '';
                        }}
                        @change=${() => void this.#estimate()}
                    />
                    ${this.#locked ? html`<span class="caption">${t('Fixed by the request.')}</span>` : nothing}
                </div>
                ${v.kind === 'onchain' ? this.#feeChoice() : nothing}
                ${v.kind === 'onchain'
                    ? html`<div class="field">
                          <label class="top" for="send-memo">${t('Memo (kept on this device)')}</label>
                          <input id="send-memo" type="text" autocomplete="off" .value=${this.memo} @input=${(e: Event) => (this.memo = (e.target as HTMLInputElement).value)} />
                      </div>`
                    : nothing}
                ${this.resolved && this.resolved.comment_allowed > 0
                    ? html`<div class="field">
                          <label class="top" for="send-comment">${tn('Comment (up to {n} character)', 'Comment (up to {n} characters)', this.resolved.comment_allowed)}</label>
                          <input
                              id="send-comment"
                              type="text"
                              autocomplete="off"
                              maxlength=${this.resolved.comment_allowed}
                              .value=${this.comment}
                              @input=${(e: Event) => (this.comment = (e.target as HTMLInputElement).value)}
                          />
                      </div>`
                    : nothing}
                ${v.kind === 'mweb' ? html`<p class="caption">${t('A private send: the amount and the parties are not on the public chain.')}</p>` : nothing}
                ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            </form>
            <button slot="actions" class="btn btn--quiet back" @click=${() => this.#reset()}>${t('Back')}</button>
            <button slot="actions" class="btn review" ?disabled=${this.busy} @click=${this.#review}>${t('Review')}</button>
        </aim-sheet>`;
    }

    #feeChoice() {
        const f = this.fees;
        const speeds: Array<[Speed, string]> = [
            ['fast', t('Fast')],
            ['normal', t('Normal')],
            ['slow', t('Slow')],
        ];
        return html`<div class="field">
            <span>${t('Fee')}</span>
            <div class="speeds" role="group" aria-label=${t('Fee')}>
                ${speeds.map(
                    ([s, label]) => html`<button type="button" data-speed=${s} aria-pressed=${this.speed === s ? 'true' : 'false'} @click=${() => this.#pickSpeed(s)}>
                        <span>${label}</span>
                        ${f ? html`<small>${f[s]} lit/vB</small>` : nothing}
                    </button>`,
                )}
            </div>
            ${this.estimate
                ? html`<span class="caption estimate">${t('Fee {fee} for {vsize} vbytes.', { fee: formatLtc(this.estimate.fee), vsize: this.estimate.vsize })}</span>`
                : nothing}
        </div>`;
    }

    #reviewScreen() {
        const v = this.parsed!;
        const amount = this.#amountValue() ?? 0n;
        const lightning = this.#lightning;
        const fee = lightning ? null : v.kind === 'onchain' ? (this.estimate?.fee ?? null) : null;
        const total = fee === null ? null : amount + BigInt(fee);
        const sending = this.step === 'sending';
        return html`<aim-sheet heading=${t('Review')} ?sticky=${sending}>
            <dl class="facts">
                <dt>${t('Amount')}</dt>
                <dd class="strong amount">${lightning ? formatSats(amount) : formatLtc(amount)}</dd>
                <dt>${t('Fee')}</dt>
                <dd class="fee">${fee === null ? (lightning ? t('Set by the route') : t('Set by the engine')) : formatLtc(fee)}</dd>
                ${total !== null
                    ? html`<dt>${t('Total')}</dt>
                          <dd class="total">${formatLtc(total)}</dd>`
                    : nothing}
                <dt>${t('To')}</dt>
                <dd class="beneficiary">${this.#beneficiary(v)}</dd>
                ${v.kind === 'bolt11' && v.description ? html`<dt>${t('For')}</dt><dd>${v.description}</dd>` : nothing}
                ${this.comment.trim() ? html`<dt>${t('Comment')}</dt><dd>${this.comment.trim()}</dd>` : nothing}
            </dl>
            <p class="caption">${t('Check the address: a payment cannot be taken back.')}</p>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            <button slot="actions" class="btn btn--quiet back" ?disabled=${sending} @click=${() => (this.step = 'form')}>${t('Back')}</button>
            <button slot="actions" class="btn confirm" ?disabled=${sending} @click=${this.#send}>${sending ? t('Sending…') : t('Send')}</button>
        </aim-sheet>`;
    }

    #doneScreen() {
        const o = this.outcome!;
        const what = o.kind === 'lightning' ? t('Preimage') : t('Transaction');
        return html`<aim-sheet heading=${t('Sent')}>
            <p class="done" role="status">${t('{amount} sent', { amount: o.amountText })}</p>
            <dl class="facts">
                <dt>${t('Fee')}</dt>
                <dd>${o.feeText}</dd>
                <dt>${what}</dt>
                <dd class="proof">${o.proof}</dd>
            </dl>
            <button slot="actions" class="btn btn--quiet copy" @click=${() => void this.store.ui.copy(o.proof, o.kind === 'lightning' ? t('Preimage copied') : t('Transaction copied'))}>${t('Copy')}</button>
            <button slot="actions" class="btn done-close" @click=${() => this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }))}>
                ${t('Done')}
            </button>
        </aim-sheet>`;
    }
}

registerSheet('wallet-send', (props, { store }) => html`<aim-wallet-send .store=${store} .text=${String(props.text ?? '')}></aim-wallet-send>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-wallet-send': AimWalletSend;
    }
}
