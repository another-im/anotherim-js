import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../../i18n/index.js';
import type { Store } from '../../state/store.js';
import { gateways, networkName } from '../../state/gateways.js';
import { endLinkSession, linkSession, linkSheetOpen, waitingStage, type GatewayRegistration, type RegistrationState } from '../../state/gateway-register.js';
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
 * QR code to scan) goes again by itself. Cancel ends a login half way, so
 * the next Link starts at the gateway's first form again (#63; there is no
 * Back). Linked: a line saying so and Close; the gateway's row moves with
 * its registration.
 */
@customElement('aim-gateway-register')
export class AimGatewayRegister extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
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

    @state() private reg!: RegistrationState;

    @state() private incomplete = false;

    #ctl: GatewayRegistration | undefined;
    #display = displayFormCache();
    #unsubscribe: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        // The sheet's registration, not the element's: drawn again (the
        // overlays rebuilt), the element goes on with the one under way
        // rather than asking the gateway afresh, which starts its login over
        // and voids the code the user went to read (state/gateway-register.ts
        // `linkSession`). The gateway's row reads no registration meanwhile (#71).
        this.#ctl = linkSession(this.store, this.acc, this.jid, this.name);
        this.reg = this.#ctl.state;
        this.#unsubscribe = this.#ctl.subscribe((s) => (this.reg = s));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#unsubscribe?.();
        this.#unsubscribe = undefined;
        // Closed (Cancel, Esc, the back gesture, linked): the registration
        // ends. Taken out while its sheet stays open: only redrawn.
        if (!linkSheetOpen(this.store, this.acc, this.jid)) endLinkSession(this.store, this.acc, this.jid);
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
        return html`<aim-sheet data-sheet="gateway-register" heading=${t('Link {network}', { network })}>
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
            ${r.phase === 'failed'
                ? html`<button slot="actions" class="btn btn--quiet again" @click=${() => this.#ctl?.start()}>${t('Start over')}</button>`
                : nothing}
            ${showForm && !waiting
                ? html`<button slot="actions" class="btn next" ?disabled=${r.phase === 'sending'} @click=${() => this.#next()}>${t('Next')}</button>`
                : nothing}
        </aim-sheet>`;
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

registerDialog('gateway-register', { surfaces: ['modal'], width: '420px' }, (props, { store }) => {
    const jid = String(props.jid ?? '');
    const acc = String(props.acc ?? store.state.activeAccount);
    const g = gateways(store).find(acc, jid);
    return html`<aim-gateway-register
        .store=${store}
        .acc=${acc}
        .jid=${jid}
        .name=${String(props.name ?? '') || (g ? g.name || networkName(g.kind) : '')}
    ></aim-gateway-register>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-gateway-register': AimGatewayRegister;
    }
}
