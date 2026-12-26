import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { matrixChats, sasCancelText, type MatrixChats, type MatrixSasView } from '../state/matrix.js';
import { sharedStyles } from './shared-styles.js';
import { sasEmoji, sasLead, sasStyles } from './sas-compare.js';
import './sheet.js';
import { registerDialogMeta } from '../state/dialogs.js';

/*
 * The emoji verification is drawn by the shell, not the overlays, as the
 * new-device question is; a dialog all the same, and a popup always.
 */
registerDialogMeta('matrix-sas', { surfaces: ['modal'] });

// The verifications are heard from the start, so a request asked of us
// before the sheet is drawn is not lost.
onStoreOpen((store) => void matrixChats(store));

/**
 * Matrix's emoji verification (SAS, `m.sas.v1`; matrix-e2ee-design.md §3.4
 * and §5), as Element runs it: one sheet driven by matrix <Sas>, through its
 * stages --
 *
 *  - `requested` asked of us: "{name} wants to verify with you", Accept or
 *    Ignore (which declines: the asker is told, m.user, and stops
 *    waiting), as the new-device prompt asks; only those two answer it --
 *    no ✕, Esc or click outside, so a stray tap as it pops up declines
 *    nothing unseen;
 *  - ours `requested`, then `ready` and `started` either way: waiting for
 *    the other side, Cancel;
 *  - `keys`: the seven emoji with their names, in the order both screens
 *    show them, the three numbers under them for an app that shows those,
 *    "They don't match" (cancelled m.mismatched_sas) and "They match";
 *    after "They match", and at `mac`, waiting for their answer;
 *  - `done`: verified, Done; `cancelled`: why, by the cancel code, Close.
 *
 * Closing it otherwise cancels a verification under way (Element's ✕ does)
 * and puts an ended one away.
 */
@customElement('aim-matrix-sas')
export class AimMatrixSas extends LitElement {
    static override styles = [
        sharedStyles,
        sasStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
            }

            .device {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .decimal {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            .waiting {
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #chats: MatrixChats | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#chats = matrixChats(this.store);
        this.#off = this.#chats.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    #name(s: MatrixSasView): string {
        return this.#chats?.memberName(s.acc, s.mxid) || s.mxid;
    }

    /** ✕, Esc or a click outside: cancel what is under way, put an ended one away (a request asked of us has none of them). */
    #close(s: MatrixSasView) {
        const chats = this.#chats;
        if (!chats) return;
        if (s.stage === 'done' || s.stage === 'cancelled' || (!s.ours && s.stage === 'requested')) {
            chats.dismiss(s.txn);
            return;
        }
        void chats.answer(s.txn, 'cancel');
    }

    override render() {
        void this.rev;
        const s = this.#chats?.sas;
        if (!s) return nothing;
        const name = this.#name(s);
        const asked = !s.ours && s.stage === 'requested';
        return html`<aim-sheet class="matrix-sas" data-sheet="matrix-sas" data-stage=${s.stage} unasked=${s.ours ? '' : s.txn} heading=${this.#heading(s, name)} ?sticky=${asked} @close=${() => this.#close(s)}>
            ${this.#body(s, name)}
        </aim-sheet>`;
    }

    #heading(s: MatrixSasView, name: string): string {
        if (s.stage === 'done') return t('Verified');
        if (s.stage === 'cancelled') return t('Verification cancelled');
        if (!s.ours && s.stage === 'requested') return t('Verification request');
        return t('Verify {name}', { name });
    }

    #body(s: MatrixSasView, name: string) {
        const chats = this.#chats!;
        const device = s.device ? html`<p class="device">${t('Device {id}', { id: s.device })}</p>` : nothing;
        switch (s.stage) {
            case 'requested':
                if (!s.ours) {
                    return html`${sasLead('ask', t('{name} wants to verify with you', { name }))} ${device}
                        <p class="device">${t('You will compare seven emoji with what their app shows.')}</p>
                        <button slot="actions" type="button" class="btn btn--quiet ignore" @click=${() => chats.dismiss(s.txn)}>${t('Ignore')}</button>
                        <button slot="actions" type="button" class="btn accept" @click=${() => void chats.answer(s.txn, 'accept')}>${t('Accept')}</button>`;
                }
                return this.#waiting(s, t('Waiting for {name} to accept…', { name }), device);
            case 'ready':
            case 'started':
                return this.#waiting(s, t('Starting the verification…'), device);
            case 'keys':
                if (s.matched) return this.#waiting(s, t('Waiting for {name} to confirm…', { name }), device);
                return html`<p>${t("Compare these emoji with {name}'s screen: the same, in the same order.", { name })}</p>
                    ${sasEmoji(s.emoji, t('Emoji to compare'))}
                    ${s.decimal.length ? html`<p class="decimal">${t('Or compare these numbers: {numbers}', { numbers: s.decimal.join(' ') })}</p>` : nothing}
                    <button slot="actions" type="button" class="btn btn--danger mismatch" @click=${() => void chats.answer(s.txn, 'mismatch')}>
                        ${t("They don't match")}
                    </button>
                    <button slot="actions" type="button" class="btn match" @click=${() => void chats.answer(s.txn, 'match')}>${t('They match')}</button>`;
            case 'mac':
                return this.#waiting(s, t('Waiting for {name} to confirm…', { name }), device);
            case 'done':
                return html`${sasLead('done', s.mxid === chats.ownMxid(s.acc) ? t('Device verified') : t("{name}'s device is verified. Their messages show the verified shield from now on.", { name }))}
                    <button slot="actions" type="button" class="btn finish" @click=${() => chats.dismiss(s.txn)}>${t('Done')}</button>`;
            case 'cancelled':
            default:
                return html`${sasLead('cancelled', sasCancelText(s.reason), 'why')}
                    <button slot="actions" type="button" class="btn finish" @click=${() => chats.dismiss(s.txn)}>${t('Close')}</button>`;
        }
    }

    #waiting(s: MatrixSasView, words: string, device: unknown) {
        return html`<p class="waiting">${words}</p>
            ${device}
            <button slot="actions" type="button" class="btn btn--quiet cancel" @click=${() => void this.#chats?.answer(s.txn, 'cancel')}>${t('Cancel')}</button>`;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-matrix-sas': AimMatrixSas;
    }
}
