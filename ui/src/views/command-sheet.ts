import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { AdhocCommand, FINAL, actionLabel, type AdhocState } from '../state/adhoc.js';
import { conditionWords } from '../state/reason.js';
import { gatewayChats } from '../state/gateway-chat.js';
import { LINK_NODE, UNLINK_NODE } from '../state/gateways.js';
import { displayFormCache, formComplete, readOnlyForm } from '../state/forms.js';
import type { AimDataForm } from './data-form.js';
import { gateways } from '../state/gateways.js';
import { behindGate } from './settings-lock.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import './data-form.js';
import './sheet.js';
import { shownJid } from '../protocol/jid.js';

/**
 * One service's XEP-0050 commands: `CommandSheet.qml`. The list while none
 * runs; then each stage as the service sends it -- its form (the same data
 * form as a sign-up, XEP-0231 images inline), its notes coloured by type,
 * and one button per action it allows, the default one highlighted.
 *
 * A stage without actions of its own runs (Run, then done); a completed
 * stage's form, and any `type=result` form, is drawn read-only, with a result
 * table where the service sent one. Once a command has completed, was
 * cancelled or failed, "Back to the list" starts over. A Cancel while the
 * service has not answered yet is sent as soon as it has.
 *
 * Opened with `node`, it goes straight into that command -- at `target`
 * when the list that offered it named the command's own JID, and headed by
 * `commandName`, its name (Service discovery opens it so). While a command runs
 * the heading is the command's name, when known. Closing the sheet cancels a
 * session still executing.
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
            }

            .note {
                margin: 0 0 8px;
            }

            .note--error {
                color: var(--negative);
            }

            .note--warn {
                color: var(--accent);
            }

            .busy {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                text-align: center;
            }

            .spacer {
                flex: 1;
            }

            .condition {
                color: var(--text-dim);
                font-size: var(--font-size-small);
                font-family: var(--font-mono, monospace);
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

    /** The JID that command runs at, when its list named one; the service's otherwise. */
    @property({ type: String }) target = '';

    /** That command's name, for the heading. */
    @property({ type: String }) commandName = '';

    @state() private command!: AdhocState;

    @state() private incomplete = false;

    #adhoc: AdhocCommand | undefined;
    #display = displayFormCache();

    override connectedCallback() {
        super.connectedCallback();
        this.#adhoc = new AdhocCommand(this.store.backend, this.acc, this.jid);
        this.command = this.#adhoc.state;
        this.#adhoc.subscribe((s) => {
            const ended = s.status === 'completed' && this.command.status !== 'completed';
            this.command = s;
            // A gateway that does not register (XEP-0077) is linked and unlinked by these.
            if (ended && (s.node === LINK_NODE || s.node === UNLINK_NODE) && !s.notes.some((n) => n.type === 'error')) {
                void gatewayChats(this.store).linked(this.acc, s.commands.find((c) => c.node === s.node)?.jid || this.target || this.jid, s.node === LINK_NODE);
            }
        });
        if (this.node) this.#adhoc.start(this.node, this.target);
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
        const over = FINAL.has(c.status);
        const readonly = !executing || readOnlyForm(c.form);
        const heading = (running && (c.commands.find((x) => x.node === c.node)?.name || (c.node === this.node ? this.commandName : ''))) || this.name || shownJid(this.jid);
        return html`<aim-sheet data-sheet="adhoc" heading=${heading}>
            ${running
                ? html`${form
                      ? html`<aim-data-form
                            bare
                            ?readonly=${readonly}
                            .form=${form}
                            .media=${media}
                            @submit-form=${() => executing && c.defaultAction && this.#act(c.defaultAction)}
                            @incomplete=${() => (this.incomplete = true)}
                        ></aim-data-form>`
                      : nothing}
                  ${c.notes.map((n) => html`<p class="note note--${n.type}">${n.body}</p>`)}
                  ${c.status === 'canceled' && !c.notes.length ? html`<p class="note caption">${t('Cancelled.')}</p>` : nothing}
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
            ${c.error
                ? html`<p class="error">
                      ${c.error}${c.condition && !c.error.includes(c.condition) && c.condition !== 'undefined-condition' && !conditionWords(c.condition)
                          ? html` <span class="condition">(${c.condition})</span>`
                          : nothing}
                  </p>`
                : nothing}
            ${this.incomplete ? html`<p class="error">${t('Fill in the required fields first.')}</p>` : nothing}

            <button
                slot="actions"
                class="btn btn--quiet dismiss"
                @click=${() => (executing ? this.#adhoc?.cancel() : this.#close())}
            >
                ${executing ? t('Cancel') : t('Close')}
            </button>
            <span slot="actions" class="spacer"></span>
            ${over
                ? html`<button slot="actions" class="btn btn--quiet back" @click=${this.#back}>${t('Back to the list')}</button>`
                : nothing}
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

    /** Start over at the list, fetching it when the sheet opened straight into a command. */
    #back = () => {
        this.incomplete = false;
        this.#adhoc?.reset();
        if (!this.command.commands.length) this.#adhoc?.listCommands();
    };

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/**
 * Whether a command is a server's own, a user's password or a session among
 * what they change (XEP-0133), whoever lists it: any address with no local
 * part, and our own accounts'. A bot's or a contact's is a chat's, and a
 * gateway's links a network; never one that is an account's own server.
 */
export function serverCommand(props: Record<string, unknown>, store: Store): boolean {
    const acc = String(props.acc ?? store.state.activeAccount);
    const mine = store.state.accounts.map((a) => a.toLowerCase());
    return [props.jid, props.target].some((v) => {
        const jid = String(v ?? '').split('/')[0]!.toLowerCase();
        if (!jid) return false;
        if (mine.includes(jid) || mine.some((a) => a.split('@')[1] === jid)) return true;
        return !jid.includes('@') && !gateways(store).find(acc, jid);
    });
}

registerDialog('adhoc', { surfaces: ['modal'], width: '420px' }, behindGate((props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-command-sheet
        .store=${store}
        .acc=${acc}
        .jid=${String(props.jid ?? '')}
        .name=${String(props.name ?? '')}
        .node=${String(props.node ?? '')}
        .target=${String(props.target ?? '')}
        .commandName=${String(props.commandName ?? '')}
    ></aim-command-sheet>`;
}, () => t('Commands'), serverCommand));

declare global {
    interface HTMLElementTagNameMap {
        'aim-command-sheet': AimCommandSheet;
    }
}
