import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import { onStoreOpen, type Store } from '../state/store.js';
import { matrixChats, sasCancelText, type MatrixChats, type MatrixSasView } from '../state/matrix.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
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
 *    Ignore (a request expires by itself in ten minutes, so Ignore sends
 *    nothing), as the new-device prompt asks;
 *  - ours `requested`, then `ready` and `started` either way: waiting for
 *    the other side, Cancel;
 *  - `keys`: the seven emoji with their names, in the order both screens
 *    show them, the three numbers under them for an app that shows those,
 *    "They don't match" (cancelled m.mismatched_sas) and "They match";
 *    after "They match", and at `mac`, waiting for their answer;
 *  - `done`: verified, Done; `cancelled`: why, by the cancel code, Close.
 *
 * Closing it otherwise cancels a verification under way (Element's ✕ does),
 * ignores a request, and puts an ended one away.
 */
@customElement('aim-matrix-sas')
export class AimMatrixSas extends LitElement {
    static override styles = [
        sharedStyles,
        css`
            :host {
                display: contents;
            }

            p {
                margin: 0 0 12px;
            }

            .lead {
                display: flex;
                gap: 10px;
                align-items: flex-start;
            }

            .lead .glyph {
                flex: none;
                color: var(--accent);
            }

            .device {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            /*
             * Seven emoji in one row where they fit, else wrapped between
             * emoji, never inside a name ("Strawberry", not "Strawberr y"):
             * each takes its name's width.
             */
            .emoji {
                display: flex;
                flex-wrap: wrap;
                justify-content: center;
                gap: 10px 8px;
                margin: 4px 0 14px;
                padding: 0;
                list-style: none;
            }

            .emoji li {
                display: grid;
                justify-items: center;
                gap: 4px;
                flex: 0 0 auto;
                min-width: 48px;
                max-width: 100%;
                text-align: center;
            }

            .emoji .glyph {
                font-size: 34px;
                line-height: 1.1;
            }

            .emoji .name {
                font-size: var(--font-size-tiny);
                color: var(--text-dim);
                /* Whole words; a name wider than the whole row (a long translation) breaks only then. */
                word-break: normal;
                overflow-wrap: break-word;
            }

            .decimal {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-variant-numeric: tabular-nums;
            }

            .waiting {
                color: var(--text-dim);
            }

            .done .glyph {
                color: var(--positive);
            }

            .cancelled .glyph {
                color: var(--negative);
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

    /** ✕, Esc or a click outside: cancel what is under way, ignore a request, put an ended one away. */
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
        return html`<aim-sheet class="matrix-sas" data-sheet="matrix-sas" data-stage=${s.stage} heading=${this.#heading(s, name)} @close=${() => this.#close(s)}>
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
                    return html`<p class="lead">
                            <span class="glyph">${icon('shieldQuestion', 20)}</span>
                            <span>${t('{name} wants to verify with you', { name })}</span>
                        </p>
                        ${device}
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
                    <ul class="emoji" aria-label=${t('Emoji to compare')}>
                        ${s.emoji.map((e) => html`<li><span class="glyph" aria-hidden="true">${e.emoji}</span><span class="name">${e.name}</span></li>`)}
                    </ul>
                    ${s.decimal.length ? html`<p class="decimal">${t('Or compare these numbers: {numbers}', { numbers: s.decimal.join(' ') })}</p>` : nothing}
                    <button slot="actions" type="button" class="btn btn--danger mismatch" @click=${() => void chats.answer(s.txn, 'mismatch')}>
                        ${t("They don't match")}
                    </button>
                    <button slot="actions" type="button" class="btn match" @click=${() => void chats.answer(s.txn, 'match')}>${t('They match')}</button>`;
            case 'mac':
                return this.#waiting(s, t('Waiting for {name} to confirm…', { name }), device);
            case 'done':
                return html`<p class="lead done">
                        <span class="glyph">${icon('shieldCheck', 20)}</span>
                        <span>${t("{name}'s device is verified. Their messages show the verified shield from now on.", { name })}</span>
                    </p>
                    <button slot="actions" type="button" class="btn finish" @click=${() => chats.dismiss(s.txn)}>${t('Done')}</button>`;
            case 'cancelled':
            default:
                return html`<p class="lead cancelled">
                        <span class="glyph">${icon('shieldCross', 20)}</span>
                        <span class="why">${sasCancelText(s.reason)}</span>
                    </p>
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
