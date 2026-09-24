import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { GatewayResolution } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { AddressResolver, networkName, resolutionText, startResolved, type ResolveState } from '../state/gateways.js';
import { reason } from '../state/reason.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './sheet.js';

/** What the address field asks for, per network: the words and an example. */
const FIELDS: Record<string, { label: string; placeholder: string; hint: string; inputmode: string }> = {
    '': {
        label: t('Address'),
        placeholder: t('someone@example.com, @alice:matrix.org or +372…'),
        hint: '',
        inputmode: 'email',
    },
    matrix: {
        label: t('Matrix address'),
        placeholder: t('@alice:matrix.org or #room:matrix.org'),
        hint: t('A user is @name:server; a room is #alias:server.'),
        inputmode: 'text',
    },
    sip: {
        label: t('Phone number'),
        placeholder: '+372 5550 0001',
        hint: t('With the country code. The call and the chat go by telephone through this server.'),
        inputmode: 'tel',
    },
};

/**
 * "New chat": `NewChatSheet.qml`, the Tk GUI's newchatdialog down to its
 * "Add to my contacts" tick. Adding is offered rather than assumed -- a
 * one-off reply to a stranger should not put them in the roster -- but it is
 * on by default, which is what starting a chat usually means.
 *
 * The address is whatever the user has: a JID, a Matrix `@user:server` or
 * `#room:server`, a phone number. tacky's `gateway resolve` says what it is
 * and which of the server's gateways carries it, as the user types (debounced)
 * and on submit, and the words go under the field -- "Alice on Matrix via
 * matrix.example" or "No Matrix gateway on this server". Starting acts on the
 * kind (`startResolved`): a roster item for XMPP, Telegram and SIP, `matrix
 * chat` or `matrix join` for Matrix.
 *
 * Opened from a gateway row in Find people with `network` set, the field
 * asks for that network's kind of address.
 */
@customElement('aim-new-chat-sheet')
export class AimNewChatSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
            }

            .resolution {
                display: flex;
                align-items: center;
                gap: 6px;
                min-height: 1.4em;
                margin: -6px 0 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .resolution .icon {
                flex: none;
            }

            .resolution.bad {
                color: var(--negative);
            }

            .hint {
                display: block;
                margin: -6px 0 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** `matrix` or `sip` when opened for one network; '' takes anything. */
    @property({ type: String }) network = '';

    @state() private address = '';
    @state() private name = '';
    @state() private add = true;
    @state() private resolving!: ResolveState;
    @state() private error = '';
    @state() private starting = false;

    #resolver: AddressResolver | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#resolver = new AddressResolver(this.store, this.acc);
        this.resolving = this.#resolver.state;
        this.#resolver.subscribe((s) => (this.resolving = s));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#resolver?.dispose();
    }

    /** The resolver, for tests. */
    get resolver(): AddressResolver | undefined {
        return this.#resolver;
    }

    override render() {
        const field = FIELDS[this.network] ?? FIELDS['']!;
        const r = this.resolving.resolution;
        const ok = !!r?.ok && !this.starting;
        const heading = this.network ? t('New {network} chat', { network: networkName(this.network) }) : t('New chat');
        const isMatrix = (r?.kind ?? this.network) === 'matrix';
        return html`<aim-sheet heading=${heading}>
            <form id="new-chat" @submit=${this.#submit}>
                <label class="field">
                    <span>${field.label}</span>
                    <input
                        id="new-chat-jid"
                        type="text"
                        inputmode=${field.inputmode}
                        autofocus
                        autocomplete="off"
                        autocapitalize="off"
                        spellcheck="false"
                        placeholder=${field.placeholder}
                        .value=${this.address}
                        @input=${this.#typed}
                    />
                </label>
                ${this.#resolution()}
                ${field.hint && !r ? html`<span class="hint">${field.hint}</span>` : nothing}
                <label class="field">
                    <span>${t('Name (optional)')}</span>
                    <input
                        id="new-chat-name"
                        type="text"
                        placeholder=${t('what to call them')}
                        .value=${this.name}
                        @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                    />
                </label>
                ${isMatrix
                    ? nothing
                    : html`<label class="tick">
                          <input
                              id="new-chat-add"
                              type="checkbox"
                              .checked=${this.add}
                              @change=${(e: Event) => (this.add = (e.target as HTMLInputElement).checked)}
                          />
                          ${t('Add to my contacts')}
                      </label>`}
            </form>
            ${this.error ? html`<p class="error">${this.error}</p>` : nothing}
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Cancel')}</button>
            <button slot="actions" class="btn start" form="new-chat" type="submit" ?disabled=${!ok}>${t('Start chat')}</button>
        </aim-sheet>`;
    }

    /** What the address is, under the field; the network's icon beside it when it is a gateway's. */
    #resolution() {
        const { resolution: r, busy, error, address } = this.resolving;
        if (!address) return nothing;
        if (r) {
            const text = resolutionText(r);
            const kind = r.kind;
            const glyph = kind === 'telegram' || kind === 'matrix' || kind === 'sip' ? icon(kind, 16) : nothing;
            return html`<p class="resolution ${r.ok ? '' : 'bad'}" data-kind=${kind}>${glyph}<span>${text}</span></p>`;
        }
        if (busy) return html`<p class="resolution">${t('Looking up…')}</p>`;
        if (error) return html`<p class="resolution bad">${error}</p>`;
        return html`<p class="resolution">${t('Type an address: someone@server, @user:server, #room:server or a phone number.')}</p>`;
    }

    #typed = (e: Event) => {
        this.address = (e.target as HTMLInputElement).value;
        this.error = '';
        this.#resolver?.set(this.address);
    };

    #submit = (e: Event) => {
        e.preventDefault();
        if (this.starting || !this.#resolver) return;
        const ready = this.#resolver.ready();
        if (ready) {
            this.#start(ready);
            return;
        }
        this.starting = true;
        void this.#resolver.resolve().then(
            (r) => {
                this.starting = false;
                if (r?.ok) this.#start(r);
            },
            () => (this.starting = false),
        );
    };

    /**
     * Start with a resolution that stands. A Matrix chat waits for the
     * gateway's JID before it can open; the rest open at once.
     */
    #start(r: GatewayResolution) {
        if (!r.ok) return;
        const o = { name: this.name, add: this.add };
        if (r.kind === 'matrix') {
            this.starting = true;
            startResolved(this.store, this.acc, this.address, r, o)
                .then(
                    () => this.#close(),
                    (err: unknown) => (this.error = reason(err)),
                )
                .finally(() => (this.starting = false));
            return;
        }
        void startResolved(this.store, this.acc, this.address, r, o).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.#close();
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

registerSheet('new-chat', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-new-chat-sheet .store=${store} .acc=${acc} .network=${String(props.network ?? '')}></aim-new-chat-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-new-chat-sheet': AimNewChatSheet;
    }
}
