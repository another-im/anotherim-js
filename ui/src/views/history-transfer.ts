import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import { type Store } from '../state/store.js';
import { historyTransfer, transferFailure, type HistoryTransfer, type TransferView } from '../state/history-transfer.js';
import { resourceOf } from '../state/secret-chat.js';
import { registerDialogMeta } from '../state/dialogs.js';
import { icon } from './icon.js';
import { sharedStyles } from './shared-styles.js';
import './sheet.js';
import './fingerprint.js';

/* Drawn by the shell, as the emoji verification is; a popup always. */
registerDialogMeta('history-transfer', { surfaces: ['modal'] });

/**
 * The encrypted history handed from one of the account's devices to
 * another (`state/history-transfer.ts`), one sheet on both devices:
 *
 *  - `pick`, on the device that wants the history: the account's other
 *    devices that are online, one to ask;
 *  - `asking`: waiting for that device to answer;
 *  - `compare`, on both: which device, the seven emoji both screens show,
 *    "They don't match" (the transfer is cancelled) and "They match";
 *  - `working`: waiting for the other screen, then how far it is;
 *  - `done`: how many messages came, or went; `failed`: why.
 *
 * Closing it while the transfer works only hides it (the transfer goes on
 * and the sheet comes back with its end, or from "Import encrypted
 * history"); before that it cancels, and it puts an ended one away.
 */
@customElement('aim-history-transfer')
export class AimHistoryTransfer extends LitElement {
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

            .dim {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .devices {
                display: grid;
                gap: 6px;
                margin: 0 0 12px;
                padding: 0;
                list-style: none;
            }

            .devices .btn {
                display: flex;
                gap: 10px;
                align-items: center;
                width: 100%;
                text-align: start;
            }

            .devices .name {
                overflow-wrap: anywhere;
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

            .keys {
                margin: 0 0 12px;
            }

            .keys .keys-lead {
                margin: 0;
            }

            .keys .key-name {
                margin: 8px 0 2px;
            }

            progress {
                width: 100%;
                margin: 0 0 12px;
            }

            .done .glyph {
                color: var(--positive);
            }

            .failed .glyph {
                color: var(--negative);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @state() private rev = 0;

    #transfer: HistoryTransfer | null = null;
    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#transfer = historyTransfer(this.store);
        this.#off = this.#transfer.subscribe(() => this.rev++);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        void this.rev;
        const v = this.#transfer?.view;
        if (!v || v.hidden) return nothing;
        return html`<aim-sheet
            class="history-transfer"
            data-sheet="history-transfer"
            data-stage=${v.stage}
            data-role=${v.role}
            heading=${this.#heading(v)}
            @close=${() => (v.stage === 'working' ? this.#transfer?.hide() : this.#transfer?.cancel())}
        >
            ${this.#body(v)}
        </aim-sheet>`;
    }

    #heading(v: TransferView): string {
        if (v.stage === 'done') return v.role === 'receiver' ? t('History imported') : t('History sent');
        if (v.stage === 'failed') return t('History not transferred');
        return v.role === 'receiver' ? t('Import encrypted history') : t('Send encrypted history?');
    }

    /** The other device as a person knows it: its resource, the session's name. */
    #deviceName(v: TransferView): string {
        return v.label || resourceOf(v.jid) || v.jid;
    }

    #body(v: TransferView) {
        const tr = this.#transfer!;
        switch (v.stage) {
            case 'pick':
                return this.#pick(v);
            case 'asking':
                return html`<p class="dim waiting">${t('Waiting for {device} to answer…', { device: this.#deviceName(v) })}</p>
                    <button slot="actions" type="button" class="btn btn--quiet cancel" @click=${() => tr.cancel()}>${t('Cancel')}</button>`;
            case 'compare':
                return html`<p class="lead">
                        <span class="glyph">${icon('shieldQuestion', 20)}</span>
                        <span>
                            ${v.role === 'receiver'
                                ? t('Does {device} show the same emoji?', { device: this.#deviceName(v) })
                                : t('{device} asks for your messages. Same emoji there?', { device: this.#deviceName(v) })}
                        </span>
                    </p>
                    <ul class="emoji" role="img" aria-label=${t('Security emoji: {names}', { names: v.sas.map((e) => e.name || e.emoji).join(', ') })}>
                        ${v.sas.map((e) => html`<li><span class="glyph" aria-hidden="true">${e.emoji}</span><span class="name">${e.name}</span></li>`)}
                    </ul>
                    ${this.#keys(v)} ${v.notice ? html`<p class="dim notice" role="status">${v.notice}</p>` : nothing}
                    <button slot="actions" type="button" class="btn btn--danger mismatch" @click=${() => tr.cancel()}>${t("They don't match")}</button>
                    <button slot="actions" type="button" class="btn match" ?disabled=${!v.sas.length} @click=${() => tr.confirm()}>${t('They match')}</button>`;
            case 'working':
                return html`<p class="waiting">${this.#phase(v)}</p>
                    ${v.total > 0 ? html`<progress max=${v.total} .value=${v.done}></progress>` : nothing}
                    <button slot="actions" type="button" class="btn btn--quiet cancel" @click=${() => tr.cancel()}>${t('Cancel')}</button>`;
            case 'done':
                return html`<p class="lead done">
                        <span class="glyph">${icon('shieldCheck', 20)}</span>
                        <span class="summary">
                            ${v.role === 'receiver'
                                ? tn('{n} message was added to your chats.', '{n} messages were added to your chats.', v.count)
                                : tn('{n} message was sent to your other device.', '{n} messages were sent to your other device.', v.count)}
                        </span>
                    </p>
                    <button slot="actions" type="button" class="btn finish" @click=${() => tr.dismiss()}>${t('Done')}</button>`;
            case 'failed':
            default:
                return html`<p class="lead failed">
                        <span class="glyph">${icon('shieldCross', 20)}</span>
                        <span class="why">${transferFailure(v.reason)}</span>
                    </p>
                    <button slot="actions" type="button" class="btn finish" @click=${() => tr.dismiss()}>${t('Close')}</button>`;
        }
    }

    /**
     * Both OMEMO keys in hex under the emoji, for a reader who would rather
     * compare those: each screen shows its own key and the other's, so the
     * two screens show the same pair, crossed.
     */
    #keys(v: TransferView) {
        if (!v.fingerprint) return nothing;
        const ui = this.store.ui ?? null;
        return html`<details class="keys">
            <summary class="dim keys-lead">${t('Keys')}</summary>
            ${v.ownFingerprint
                ? html`<p class="dim key-name">${t('This device')}</p>
                      <aim-fingerprint class="own-key" compact .value=${v.ownFingerprint} .ui=${ui}></aim-fingerprint>`
                : nothing}
            <p class="dim key-name">${t('The other device')}</p>
            <aim-fingerprint class="other-key" compact .value=${v.fingerprint} .ui=${ui}></aim-fingerprint>
        </details>`;
    }

    #pick(v: TransferView) {
        const tr = this.#transfer!;
        const close = html`<button slot="actions" type="button" class="btn btn--quiet cancel" @click=${() => tr.dismiss()}>
            ${t('Close')}
        </button>`;
        if (!v.devices) return html`<p class="dim waiting">${t('Looking for your other devices…')}</p>${close}`;
        if (!v.devices.length) {
            return html`<p class="none">${t('No other device of yours is online.')}</p>
                ${close}`;
        }
        return html`<p class="lead-line">${t('Copy older encrypted messages from:')}</p>
            <ul class="devices">
                ${v.devices.map(
                    (d) =>
                        html`<li>
                            <button type="button" class="btn btn--quiet device" @click=${() => tr.ask(d.jid)}>
                                ${icon(d.form === 'phone' ? 'smartphone' : 'desktop', 18)}
                                <span class="name">${d.label || (d.name ? `${d.name} · ${d.resource}` : d.resource)}</span>
                            </button>
                        </li>`,
                )}
            </ul>
            ${close}`;
    }

    #phase(v: TransferView): string {
        switch (v.phase) {
            case 'export':
                return t('Collecting the messages…');
            case 'upload':
                return t('Uploading…');
            case 'wait':
                return t('Waiting for the other device to finish…');
            case 'download':
                return t('Downloading…');
            case 'import':
                return t('Adding the messages to your chats…');
            default:
                return t('Waiting for the other device to confirm…');
        }
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'aim-history-transfer': AimHistoryTransfer;
    }
}
