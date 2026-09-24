import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { AdhocCommand, actionLabel, type AdhocState } from '../state/adhoc.js';
import { displayFormCache, formComplete } from '../state/forms.js';
import type { AimDataForm } from './data-form.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './data-form.js';
import './sheet.js';

/**
 * One service's XEP-0050 commands: `CommandSheet.qml`. The list while none
 * runs; then each stage as the service sends it -- its form (the same data
 * form as a sign-up, XEP-0231 images inline), its notes coloured by type,
 * and one button per action it allows, the default one highlighted.
 *
 * Opened with `node`, it goes straight into that command. Closing the sheet
 * cancels a session still executing.
 */
@customElement('aim-command-sheet')
export class AimCommandSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 420px;
            }

            .note {
                margin: 0 0 8px;
            }

            .note--error {
                color: var(--negative);
            }

            .note--warn {
                color: var(--accent-deep);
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

    /** The service: a gateway, usually. */
    @property({ type: String }) jid = '';

    @property({ type: String }) name = '';

    /** A command to go straight into, rather than the list. */
    @property({ type: String }) node = '';

    @state() private command!: AdhocState;

    @state() private incomplete = false;

    #adhoc: AdhocCommand | undefined;
    #display = displayFormCache();

    override connectedCallback() {
        super.connectedCallback();
        this.#adhoc = new AdhocCommand(this.store.backend, this.acc, this.jid);
        this.command = this.#adhoc.state;
        this.#adhoc.subscribe((s) => (this.command = s));
        if (this.node) this.#adhoc.start(this.node);
        else this.#adhoc.listCommands();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#adhoc?.dispose();
    }

    /** The controller, for tests. */
    get adhoc(): AdhocCommand | undefined {
        return this.#adhoc;
    }

    override render() {
        const c = this.command;
        const running = c.node !== '';
        const { form, media } = this.#display(c.form, c.media);
        const executing = c.status === 'executing';
        return html`<aim-sheet heading=${this.name || this.jid}>
            ${running
                ? html`${form
                      ? html`<aim-data-form
                            bare
                            .form=${form}
                            .media=${media}
                            @submit-form=${() => c.defaultAction && this.#act(c.defaultAction)}
                        ></aim-data-form>`
                      : nothing}
                  ${c.notes.map((n) => html`<p class="note note--${n.type}">${n.body}</p>`)}
                  ${c.busy ? html`<p class="busy">${t('Working…')}</p>` : nothing}`
                : html`${!c.commands.length && !c.busy
                          ? html`<p class="caption nothing">${t('This service offers nothing to do.')}</p>`
                          : nothing}
                      ${c.busy && !c.commands.length ? html`<p class="busy">${t('Asking {service}…', { service: this.jid })}</p>` : nothing}
                      <ul class="rows">
                          ${c.commands.map(
                              (cmd) => html`<li>
                                  <button class="pick command" @click=${() => this.#adhoc?.start(cmd.node)}>
                                      <span class="two"><span class="l1">${cmd.name}</span></span>
                                  </button>
                              </li>`,
                          )}
                      </ul>`}
            ${c.error ? html`<p class="error">${c.error}</p>` : nothing}
            ${this.incomplete ? html`<p class="error">${t('Fill in the required fields first.')}</p>` : nothing}

            <button
                slot="actions"
                class="btn btn--quiet dismiss"
                @click=${() => (executing ? this.#adhoc?.cancel() : this.#close())}
            >
                ${executing ? t('Cancel') : t('Close')}
            </button>
            <span slot="actions" class="spacer"></span>
            ${executing
                ? c.actions.map(
                      (a) => html`<button
                          slot="actions"
                          class="btn ${a === c.defaultAction ? '' : 'btn--quiet'} action"
                          data-action=${a}
                          ?disabled=${c.busy}
                          @click=${() => this.#act(a)}
                      >
                          ${actionLabel(a)}
                      </button>`,
                  )
                : nothing}
        </aim-sheet>`;
    }

    /**
     * One action, with the form's answers. Going back never needs them
     * filled; going forward does, as `CommandSheet.qml` only enables the
     * button once the form is complete.
     */
    #act(action: string) {
        const answers = this.renderRoot.querySelector<AimDataForm>('aim-data-form')?.answers ?? {};
        const c = this.command;
        if (action !== 'prev' && c.form && !formComplete(c.form, answers)) {
            this.incomplete = true;
            return;
        }
        this.incomplete = false;
        this.#adhoc?.act(action, answers);
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

registerSheet('adhoc', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-command-sheet
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .name=${String(props.name ?? '')}
        .node=${String(props.node ?? '')}
    ></aim-command-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-command-sheet': AimCommandSheet;
    }
}
