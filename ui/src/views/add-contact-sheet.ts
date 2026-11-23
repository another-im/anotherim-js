import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { RosterItem } from '../protocol/model.js';
import { startResolved, gatewayIcon } from '../state/gateways.js';
import { ContactAdder, reachWords, type AddContactState, type Candidate } from '../state/add-contact.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './sheet.js';
import './sheets/disco-browser.js';
import { shownJid } from '../protocol/jid.js';

/**
 * "Add contact", from the Contacts window (contacts-sheet.ts): one field,
 * "Address, @username or phone number", with a line under it saying what
 * the server reaches (its own addresses, and the networks its gateways
 * reach: Telegram once linked, Matrix, the telephone), and what the text
 * resolves to as it is typed, a row each with Add (state/add-contact.ts).
 * The user, 2026-10-21: "about transports add contacts - we should do it in
 * 'Add new contact' procedure". Linking a transport is not done here: it is
 * Service discovery's, its Gateways to external networks
 * (sheets/disco-browser.ts); a Telegram @username typed while Telegram is
 * not linked says so, with the way there (the user, 2026-10-25: "possibility to add telegram contact by
 * @username should present in 'Add contact'").
 */
@customElement('aim-add-contact-sheet')
export class AimAddContactSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
            }

            .reach {
                margin: 6px 0 0;
            }

            .add-form {
                display: flex;
                flex-direction: column;
                gap: 8px;
            }

            .caption,
            .error {
                margin: 8px 0 0;
            }

            .hit {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 0;
            }

            .hit .btn,
            .hit .net {
                flex: none;
            }

            .hit .net {
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** Words typed in already: a shared contact's JID or phone (views/rows/contact-card.ts). */
    @property({ type: String }) text = '';

    @state() private adding!: AddContactState;

    /** An optional line sent with the request (RFC 6121 <status/>), shown on their side. */
    @state() private note = '';

    /** The account's roster when it is not the one in front (the front's is the store's). */
    @state() private otherRoster: RosterItem[] = [];

    #adder: ContactAdder | undefined;
    #offStore: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#adder = new ContactAdder(this.store, this.acc);
        this.adding = this.#adder.state;
        this.#adder.subscribe((s) => (this.adding = s));
        this.#adder.refreshServices();
        if (this.text) this.#adder.set(this.text);
        // The roster may land or move while the sheet is up.
        this.#offStore = this.store.subscribe(() => this.requestUpdate());
        if (this.acc && this.acc !== this.store.state.activeAccount) {
            void this.store.api.rosterGet(this.acc).then(
                (r) => (this.otherRoster = r),
                () => {
                    // No roster read: every address offers Add, as before.
                },
            );
        }
    }

    /**
     * A contact already (#59): the address the text reached is in the
     * account's roster -- a typed address, or a Telegram @username the
     * gateway translated into one of its contacts' addresses.
     */
    #known(jid: string): RosterItem | undefined {
        const roster = this.acc === this.store.state.activeAccount ? this.store.state.roster : this.otherRoster;
        const bare = jid.toLowerCase();
        return roster.find((r) => r.jid.toLowerCase() === bare);
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#offStore?.();
        this.#adder?.dispose();
    }

    override render() {
        const a = this.adding;
        const reach = reachWords(domainOf(this.acc), this.#adder!.gateways).join(' · ');
        return html`<aim-sheet data-sheet="add-contact" heading=${t('Add contact')}>
            <form class="add-form" @submit=${this.#submit}>
                <input
                    id="add-text"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${t('Address, @username or phone number')}
                    aria-label=${t('Address, @username or phone number')}
                    .value=${this.text}
                    @input=${(e: Event) => this.#adder?.set((e.target as HTMLInputElement).value)}
                />
                <input
                    id="add-note"
                    class="note"
                    type="text"
                    maxlength="200"
                    placeholder=${t('Message (optional)')}
                    aria-label=${t('Message (optional)')}
                    .value=${this.note}
                    @input=${(e: Event) => (this.note = (e.target as HTMLInputElement).value)}
                />
            </form>
            <p class="caption reach">${reach}</p>
            ${a.candidates.length ? html`<ul class="rows hits">${a.candidates.map((c) => this.#row(c))}</ul>` : nothing}
            ${a.telegramUnlinked
                ? html`<p class="caption telegram-unlinked">
                      ${t('Link Telegram under Service discovery to add Telegram contacts.')}
                      <button type="button" class="btn btn--quiet open-networks" @click=${this.#networks}>${t('Service discovery')}</button>
                  </p>`
                : a.unreachable
                  ? html`<p class="caption unreachable">${t('Not something this server can reach.')}</p>`
                  : nothing}
        </aim-sheet>`;
    }

    /** One way the text is reached: its address and Add, the gateway being asked, or why not. */
    #row(c: Candidate) {
        const net = c.kind === 'xmpp' ? nothing : html`<span class="net" title=${c.kind}>${icon(gatewayIcon(c.kind), 18)}</span>`;
        if (c.state === 'busy') {
            return html`<li class="hit busy" data-kind=${c.kind}>${net}<span class="two"><span class="l1">${c.label}</span><span class="l2">${t('Looking up…')}</span></span></li>`;
        }
        if (c.state === 'error' || !c.resolution) {
            return html`<li class="hit failed" data-kind=${c.kind}>${net}<span class="two"><span class="l1">${c.label}</span><span class="l2 error">${c.error}</span></span></li>`;
        }
        const r = c.resolution;
        const contact = r.room ? undefined : this.#known(r.jid);
        const known = !!contact;
        // A contact already: by the name they have in the contact list.
        const name = contact?.name || c.label;
        return html`<li class="hit ${known ? 'known' : ''}" data-kind=${c.kind} data-jid=${r.jid}>
            <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${name}></aim-avatar>
            <span class="two">
                <span class="l1">${name}</span>
                ${known
                    ? html`<span class="l2">${t('In your contacts')}</span>`
                    : c.label !== r.jid
                      ? html`<span class="l2">${shownJid(r.jid)}</span>`
                      : nothing}
            </span>
            ${net}
            ${r.room
                ? html`<button class="btn join-room" @click=${() => this.#add(c)}>${t('Join room')}</button>`
                : known
                  ? html`<button class="btn message" @click=${() => this.#open(c)}>${t('Message')}</button>`
                  : html`<button class="btn add" @click=${() => this.#add(c)}>${t('Add')}</button>`}
        </li>`;
    }

    /** Service discovery at its gateways, over this sheet: once Telegram is linked there, the text is asked again here. */
    #networks = () => {
        this.store.ui.open('disco', { acc: this.acc, section: 'gateways' });
    };

    /** Enter adds the one address the text resolved to, or opens its chat when it is a contact already. */
    #submit = (e: Event) => {
        e.preventDefault();
        const ready = this.adding.candidates.filter((c) => c.state === 'ready');
        if (ready.length !== 1) return;
        const c = ready[0]!;
        if (c.resolution && !c.resolution.room && this.#known(c.resolution.jid)) this.#open(c);
        else this.#add(c);
    };

    /** A contact already: their chat opened, the roster left as it is. */
    #open(c: Candidate) {
        const r = c.resolution;
        if (!r) return;
        void startResolved(this.store, this.acc, r, { add: false }).catch(() => {
            // Nothing to open: the sheet closes all the same.
        });
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }

    /** Into the roster (named as typed for a Telegram @username), and the chat opened; a Matrix room is joined. */
    #add(c: Candidate) {
        const r = c.resolution;
        if (!r) return;
        const name = c.kind === 'telegram' && c.label.startsWith('@') ? c.label : '';
        void startResolved(this.store, this.acc, r, { name, add: true, status: this.note }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/** The account's own server. */
function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

registerDialog('add-contact', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-add-contact-sheet .store=${store} .acc=${acc} .text=${String(props.text ?? '')}></aim-add-contact-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-add-contact-sheet': AimAddContactSheet;
    }
}
