import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { JsonValue } from '../protocol/frames.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { gateways, matrixResolution, networkName, startResolved, translatesLocally } from '../state/gateways.js';
import { reason } from '../state/reason.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './sheet.js';

/**
 * "Add a contact on Telegram…": a name looked up through a gateway (XEP-0100
 * jabber:iq:gateway, #6), from a Find people or Transports row (the user,
 * 2026-10-19: "there should be possibility to add for example telegram
 * contact if the transport supports needed XEP"). The gateway says what to
 * type: `gateway prompt` gives the field's label ("Telegram username") and
 * its own explanation, shown under the heading as it came; until it answers,
 * or where it gives none, the field is "Name on Telegram". `gateway
 * translate` turns what was typed into the JID to chat with, and the sheet
 * shows it as a row with two plain actions: Open chat, and Add to my
 * contacts (a roster item named as typed, then the chat) -- both through
 * `startResolved`, the path a resolved address takes in New chat. The
 * gateway's refusal (nobody by that name, not linked, locked) is shown as it
 * came.
 *
 * A Matrix gateway that does not translate (ejabberd's mod_matrix_gw
 * advertises no jabber:iq:gateway) is looked up here all the same, with
 * nothing asked of it: one line says what to type, the field is "Matrix
 * ID", and `matrixResolution` makes `@alice:matrix.org` the person
 * `alice%matrix.org@<gateway>` (Open chat, Add to my contacts) and
 * `#room:matrix.org` the room `#room%matrix.org@<gateway>` (Join room, a
 * MUC join). Anything else is refused in one line. Before, the Matrix row
 * led to New chat, which asked the server and failed -- the user,
 * 2026-10-19: "in find people there is a button Matrix [New chat], and [New
 * chat] goes into normal xmpp chat open - whats the logic".
 *
 * Sheet kind `gateway-lookup` `{acc, jid, name?, kind?}`: the gateway's JID,
 * its name (for the heading where its kind names no network) and its kind.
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

            .actions,
            .found-actions {
                display: flex;
                justify-content: flex-end;
                width: 100%;
                gap: 8px;
            }

            .found {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 6px 0;
            }

            .found-actions {
                flex-wrap: wrap;
                margin-bottom: 4px;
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
    @state() private found: { address: string; jid: string; room?: boolean } | null = null;

    #gen = 0;
    #asked = 0;

    /** The client translates this gateway's addresses itself (a Matrix gateway with no XEP-0100). */
    get #local(): boolean {
        const g = gateways(this.store).find(this.acc, this.jid);
        return translatesLocally({ kind: this.kind, features: g?.features ?? [] });
    }

    override connectedCallback() {
        super.connectedCallback();
        const gen = ++this.#gen;
        if (this.#local) {
            this.prompt = t('Matrix ID');
            this.desc = t('Type a Matrix ID: @name:matrix.org for a person, #room:matrix.org for a room.');
            return;
        }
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
        // The network the kind names; the gateway's own name where it names none.
        const network = this.kind ? networkName(this.kind) : this.name || networkName('');
        return html`<aim-sheet heading=${t('Add a contact on {network}', { network })}>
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
                ? html`<div class="found">
                          <aim-avatar .acc=${this.acc} .jid=${this.found.jid} .name=${this.found.address}></aim-avatar>
                          <span class="two">
                              <span class="l1">${this.found.address}</span>
                              <span class="l2">${this.found.jid}</span>
                          </span>
                      </div>
                      <div class="found-actions">
                          ${this.found.room
                              ? html`<button type="button" class="btn join-room" @click=${() => this.#start(false)}>
                                    ${icon('login')} ${t('Join room')}
                                </button>`
                              : html`<button type="button" class="btn btn--quiet open-chat" @click=${() => this.#start(false)}>${t('Open chat')}</button>
                                    <button type="button" class="btn add-contact" @click=${() => this.#start(true)}>
                                        ${icon('personAdd')} ${t('Add to my contacts')}
                                    </button>`}
                      </div>`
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
        this.error = '';
        this.found = null;
        if (this.#local) {
            // Translated here: nothing to ask the gateway.
            const r = matrixResolution(this.jid, address);
            if (r) this.found = { address, jid: r.jid, ...(r.room ? { room: true } : {}) };
            else this.error = t('That is not a Matrix ID.');
            return;
        }
        this.busy = true;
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

    /** The JID found is a chat to open; with `add`, first a contact named as typed. A room is joined. */
    #start(add: boolean) {
        const f = this.found;
        if (!f) return;
        const r = { kind: this.kind, jid: f.jid, gateway: this.jid, label: f.address, ok: true, error: '', ...(f.room ? { room: true } : {}) };
        void startResolved(this.store, this.acc, r, { name: f.address, add }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.done();
    }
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
