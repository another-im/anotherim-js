import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../../i18n/index.js';
import type { Store } from '../../state/store.js';
import { gateways, networkName } from '../../state/gateways.js';
import { GatewayRegistration, waitingStage, type RegistrationState } from '../../state/gateway-register.js';
import { displayFormCache, formComplete } from '../../state/forms.js';
import type { AimDataForm } from '../data-form.js';
import { registerDialog } from './registry.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import '../data-form.js';
import '../sheet.js';

/**
 * Link… on a gateway that registers (Service discovery's Gateways to
 * external networks, Add contact's way to link Telegram): XEP-0077
 * registration with it, the standard way XEP-0100 4.1 links an account
 * (state/gateway-register.ts). The gateway's form, drawn as any data form
 * (its images inline: a QR code), Next to send it; a gateway that needs
 * more (a login code, a password) answers with the next form, its words
 * on the last answer above it ("wrong code"); a stage only waited on (a
 * QR code to scan) goes again by itself. Linked: a line saying so and
 * Close; the gateway's row moves with its registration.
 */
@customElement('aim-gateway-register')
export class AimGatewayRegister extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 420px;
            }

            .instructions {
                margin: 0 0 10px;
            }

            .note {
                margin: 0 0 8px;
            }

            .note--error {
                color: var(--negative);
            }

            .busy {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** The gateway. */
    @property({ type: String }) jid = '';

    @property({ type: String }) name = '';

    /** The sheet's id, for Esc and the Android back gesture (`Ui.onBack`). */
    @property({ type: Number }) sheetId = 0;

    @state() private reg!: RegistrationState;

    @state() private incomplete = false;

    #ctl: GatewayRegistration | undefined;
    #display = displayFormCache();
    #offBack: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#ctl = new GatewayRegistration(this.store.backend, this.acc, this.jid, () =>
            gateways(this.store).setRegistered(this.acc, this.jid, true),
        );
        this.reg = this.#ctl.state;
        this.#ctl.subscribe((s) => (this.reg = s));
        this.#ctl.start();
        // Esc and the Android back gesture go back to the choice of method
        // from a later stage before they close the sheet (#55).
        if (this.sheetId) this.#offBack = this.store.ui.onBack(this.sheetId, () => this.#back());
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offBack?.();
        this.#ctl?.dispose();
    }

    /** The controller, for tests. */
    get registration(): GatewayRegistration | undefined {
        return this.#ctl;
    }

    override render() {
        const r = this.reg;
        const network = this.name || this.jid;
        const { form, media } = this.#display(r.form, r.media);
        const showForm = !!form && (r.phase === 'form' || r.phase === 'sending');
        const waiting = waitingStage(r.form);
        const over = r.phase === 'done' || r.phase === 'already' || r.phase === 'failed';
        return html`<aim-sheet heading=${t('Link {network}', { network })}>
            ${showForm && r.instructions && r.instructions.trim() !== (form?.instructions ?? '').trim()
                ? html`<p class="instructions caption">${r.instructions}</p>`
                : nothing}
            ${r.error && r.phase !== 'failed' ? html`<p class="note note--error refused">${r.error}</p>` : nothing}
            ${showForm
                ? html`<aim-data-form
                      bare
                      ?readonly=${r.phase === 'sending' && !waiting}
                      .form=${form}
                      .media=${media}
                      @submit-form=${() => this.#next()}
                      @incomplete=${() => (this.incomplete = true)}
                  ></aim-data-form>`
                : nothing}
            ${r.phase === 'asking' ? html`<p class="busy">${t('Asking {service}…', { service: this.jid })}</p>` : nothing}
            ${r.phase === 'sending' && !waiting ? html`<p class="busy">${t('Working…')}</p>` : nothing}
            ${r.phase === 'done' ? html`<p class="note linked">${t('{network} is linked.', { network })}</p>` : nothing}
            ${r.phase === 'already'
                ? html`<p class="note linked">${r.instructions || t('{network} is linked already.', { network })}</p>`
                : nothing}
            ${r.phase === 'failed' ? html`<p class="error failed">${r.error}</p>` : nothing}
            ${this.incomplete ? html`<p class="error">${t('Fill in the required fields first.')}</p>` : nothing}

            <button slot="actions" class="btn btn--quiet dismiss" @click=${this.#close}>${over ? t('Close') : t('Cancel')}</button>
            <span slot="actions" class="spacer"></span>
            ${this.#ctl?.canGoBack
                ? html`<button slot="actions" class="btn btn--quiet back" @click=${() => this.#back()}>${t('Back')}</button>`
                : nothing}
            ${r.phase === 'failed'
                ? html`<button slot="actions" class="btn btn--quiet again" @click=${() => this.#ctl?.start()}>${t('Start over')}</button>`
                : nothing}
            ${showForm && !waiting
                ? html`<button slot="actions" class="btn next" ?disabled=${r.phase === 'sending'} @click=${() => this.#next()}>${t('Next')}</button>`
                : nothing}
        </aim-sheet>`;
    }

    /** Back to the choice of method; false when there is none to go back to. */
    #back(): boolean {
        this.incomplete = false;
        return this.#ctl?.back() ?? false;
    }

    #next() {
        const r = this.reg;
        if (r.phase !== 'form') return;
        const answers = this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers ?? {};
        if (r.form && !formComplete(r.form, answers)) {
            this.incomplete = true;
            return;
        }
        this.incomplete = false;
        this.#ctl?.submit(answers);
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerDialog('gateway-register', { surfaces: ['modal'], width: '420px' }, (props, { store, id }) => {
    const jid = String(props.jid ?? '');
    const acc = String(props.acc ?? store.state.activeAccount);
    const g = gateways(store).find(acc, jid);
    return html`<aim-gateway-register
        .store=${store}
        .acc=${acc}
        .jid=${jid}
        .name=${String(props.name ?? '') || (g ? g.name || networkName(g.kind) : '')}
        .sheetId=${id}
    ></aim-gateway-register>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-gateway-register': AimGatewayRegister;
    }
}
