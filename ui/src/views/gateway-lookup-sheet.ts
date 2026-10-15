import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { networkName, startResolved } from '../state/gateways.js';
import { reason } from '../state/reason.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './sheet.js';

/**
 * Look someone up through a gateway (XEP-0100 jabber:iq:gateway, #6). The
 * gateway says what to type (`gateway prompt`: "Telegram username", with
 * its own explanation under the heading) and translates it into the JID to
 * chat with (`gateway translate`); the sheet then offers that JID as Find
 * people offers a hit -- a row that opens the chat, with the "Add to my
 * contacts" tick New chat has -- through `startResolved`, the same path a
 * resolved address takes. The gateway's refusal (nobody by that name, not
 * linked, locked) is shown as it came.
 *
 * Sheet kind `gateway-lookup` `{acc, jid, name?, kind?}`: the gateway's JID,
 * its name for the heading (the network's when blank) and its kind.
 */
@customElement('aim-gateway-lookup-sheet')
export class AimGatewayLookupSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 420px;
            }

            .rows {
                margin: 8px 0 4px;
            }

            .actions {
                display: flex;
                justify-content: flex-end;
                width: 100%;
                gap: 8px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The gateway's JID. */
    @property({ type: String }) jid = '';
    /** The gateway's name, for the heading. */
    @property({ type: String }) name = '';
    /** The gateway's kind (`telegram`). */
    @property({ type: String }) kind = '';
    @property({ attribute: false }) done: () => void = () => undefined;

    /** What the gateway asks for, and its explanation; blank until it answers, or where it gave none. */
    @state() private prompt = '';
    @state() private desc = '';
    @state() private text = '';
    @state() private busy = false;
    @state() private error = '';
    /** The gateway's answer for the text looked up. */
    @state() private found: { address: string; jid: string } | null = null;
    @state() private add = true;

    #gen = 0;
    #asked = 0;

    override connectedCallback() {
        super.connectedCallback();
        const gen = ++this.#gen;
        this.store.backend.request<Record<string, JsonValue>>('gateway', 'prompt', { acc: this.acc, jid: this.jid }).then(
            (v) => {
                if (gen !== this.#gen) return;
                this.prompt = String(v?.prompt ?? '');
                this.desc = String(v?.desc ?? '');
            },
            (err: unknown) => {
                if (gen === this.#gen) this.error = reason(err);
            },
        );
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#gen++;
        this.#asked++;
    }

    override render() {
        const network = networkName(this.kind);
        return html`<aim-sheet heading=${t('Look up on {network}', { network: this.name || network })}>
            ${this.desc ? html`<p class="caption desc">${this.desc}</p>` : nothing}
            <form class="field" @submit=${this.#submit}>
                <label class="top prompt" for="lookup-address">${this.prompt || t('Name on {network}', { network })}</label>
                <span class="row-inline">
                    <input
                        id="lookup-address"
                        type="text"
                        autocomplete="off"
                        spellcheck="false"
                        .value=${this.text}
                        ?disabled=${this.busy}
                        @input=${(e: Event) => (this.text = (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn look-up" type="submit" ?disabled=${this.busy || !this.text.trim()}>
                        ${this.busy ? t('Looking up…') : t('Look up')}
                    </button>
                </span>
            </form>
            ${this.error ? html`<p class="error" role="alert">${this.error}</p>` : nothing}
            ${this.found
                ? html`<ul class="rows">
                          <li>
                              <button class="pick found" @click=${this.#start}>
                                  <aim-avatar .acc=${this.acc} .jid=${this.found.jid} .name=${this.found.address}></aim-avatar>
                                  <span class="two">
                                      <span class="l1">${this.found.address}</span>
                                      <span class="l2">${this.found.jid}</span>
                                  </span>
                                  ${icon('personAdd')}
                              </button>
                          </li>
                      </ul>
                      <label class="tick">
                          <input
                              id="lookup-add"
                              type="checkbox"
                              .checked=${this.add}
                              @change=${(e: Event) => (this.add = (e.target as HTMLInputElement).checked)}
                          />
                          ${t('Add to my contacts')}
                      </label>`
                : nothing}
            <div class="actions" slot="actions">
                <button type="button" class="btn btn--quiet cancel" @click=${() => this.done()}>${t('Cancel')}</button>
            </div>
        </aim-sheet>`;
    }

    /** Ask the gateway for the JID of what was typed. One at a time; the newest answer counts. */
    #submit = (e: Event) => {
        e.preventDefault();
        const address = this.text.trim();
        if (!address || this.busy) return;
        const asked = ++this.#asked;
        this.busy = true;
        this.error = '';
        this.found = null;
        this.store.backend.request<JsonValue>('gateway', 'translate', { acc: this.acc, jid: this.jid, address }).then(
            (v) => {
                if (asked !== this.#asked) return;
                this.busy = false;
                const jid = String(v ?? '');
                if (jid) this.found = { address, jid };
                else this.error = t('That address leads nowhere.');
            },
            (err: unknown) => {
                if (asked !== this.#asked) return;
                this.busy = false;
                this.error = reason(err);
            },
        );
    };

    /** The JID found is a chat to open, and a contact named as typed when the tick says so. */
    #start = () => {
        const f = this.found;
        if (!f) return;
        const r = { kind: this.kind, jid: f.jid, gateway: this.jid, label: f.address, ok: true, error: '' };
        void startResolved(this.store, this.acc, r, { name: f.address, add: this.add }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.done();
    };
}

registerSheet(
    'gateway-lookup',
    (props, { store, close }) =>
        html`<aim-gateway-lookup-sheet
            .store=${store}
            .acc=${String(props.acc ?? store.state.activeAccount)}
            .jid=${String(props.jid ?? '')}
            .name=${String(props.name ?? '')}
            .kind=${String(props.kind ?? '')}
            .done=${close}
        ></aim-gateway-lookup-sheet>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-gateway-lookup-sheet': AimGatewayLookupSheet;
    }
}
