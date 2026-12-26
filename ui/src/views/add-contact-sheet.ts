import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { RosterItem } from '../protocol/model.js';
import { startResolved, gatewayIcon } from '../state/gateways.js';
import { identifyAddress, isRoom, vetContact } from '../state/identify.js';
import { ContactAdder, reachWords, shownCandidates, type AddContactState, type Candidate } from '../state/add-contact.js';
import { mailChats, parseMailInvite } from '../state/chatmail.js';
import { registerDialog } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import { checkingButton, checkingStyles, hitStyles, pickRow } from './list-row.js';
import './sheet.js';
import './sheets/disco-browser.js';
import { asciiDomain, domainOf, spelledJid } from '../protocol/jid.js';

/**
 * "Add contact", from the Contacts window (contacts-sheet.ts): one field,
 * "Address, @username or phone number" ("Address" where the server has no gateway), with a line under it saying what
 * the server reaches (its own addresses, and the networks its gateways
 * reach, each once linked), and what the text
 * resolves to as it is typed, a row each with Add (state/add-contact.ts).
 * Linking a transport is not done here: it is
 * Service discovery's, its Gateways to external networks
 * (sheets/disco-browser.ts); an @name nothing reached while a gateway that
 * looks names up is not linked says so, with the way there.
 */
@customElement('aim-add-contact-sheet')
export class AimAddContactSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        hitStyles,
        checkingStyles,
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

            .hit .net {
                flex: none;
                color: var(--text-dim);
            }

        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** Words typed in already: a shared contact's JID or phone (views/rows/contact-card.ts). */
    @property({ type: String }) text = '';

    /** The name a shared contact came with, theirs to change before the add (issue #261); '' offers none. */
    @property({ type: String }) name = '';

    /** What the field holds, as typed. */
    @state() private typed = '';

    /** Whether the name's field is there: it stays while the name is cleared. */
    @state() private offered = false;

    @state() private adding!: AddContactState;

    /** An optional line sent with the request (RFC 6121 <status/>), shown on their side. */
    @state() private note = '';

    /** The address whose Add is being checked (state/identify.ts): its button says so, every Add waits. */
    @state() private checking = '';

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
        this.offered = !!this.name;
        // The roster may land or move while the sheet is up.
        this.#offStore = this.store.subscribe(() => this.requestUpdate());
        if (this.acc && this.acc !== this.store.state.activeAccount) {
            void this.store.api.rosterGet(this.acc).then(
                (r) => (this.otherRoster = r),
                () => {
                    // No roster read: every address offers Add.
                },
            );
        }
    }

    /**
     * A contact already: the address the text reached is in the
     * account's roster -- a typed address, or one a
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
        const reach = reachWords(domainOf(this.acc), this.#adder!.gateways, a.prompts).join(' · ');
        // A username or a number is a gateway's to find.
        const what = this.#adder!.gateways.length ? t('Address, @username or phone number') : t('Address');
        const shown = shownCandidates(a.candidates);
        const reached = shown.some((c) => c.state === 'ready');
        return html`<aim-sheet data-sheet="add-contact" heading=${t('Add contact')}>
            <form class="add-form" @submit=${this.#submit}>
                <input
                    id="add-text"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${what}
                    aria-label=${what}
                    .value=${this.text}
                    @input=${(e: Event) => {
                        this.typed = (e.target as HTMLInputElement).value;
                        this.#adder?.set(parseMailInvite(this.typed) ? '' : this.typed);
                    }}
                />
                ${this.offered
                    ? html`<input
                          id="add-name"
                          type="text"
                          autocomplete="off"
                          placeholder=${t('Name')}
                          aria-label=${t('Name')}
                          .value=${this.name}
                          @input=${(e: Event) => (this.name = (e.target as HTMLInputElement).value)}
                      />`
                    : nothing}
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
            ${this.#invite()}
            ${shown.length ? html`<ul class="rows hits">${shown.map((c) => this.#row(c))}</ul>` : nothing}
            ${a.unlinked.length && !reached
                ? html`<p class="caption unlinked">
                      ${t('Link {network} under Service discovery to add its contacts.', { network: a.unlinked.join(', ') })}
                      <button type="button" class="btn btn--quiet open-networks" @click=${this.#networks}>${t('Service discovery')}</button>
                  </p>`
                : a.unreachable
                  ? html`<p class="caption unreachable">${t('This server cannot reach that address.')}</p>`
                  : nothing}
        </aim-sheet>`;
    }

    /** A Delta Chat invite pasted here, while the account has Delta Chat on: on to the sheet that uses it. */
    #invite() {
        const text = this.typed.trim();
        const inv = text && mailChats(this.store).on(this.acc) ? parseMailInvite(text) : null;
        if (!inv) return nothing;
        return html`<ul class="rows hits">
            ${pickRow({
                cls: 'hit mail-invite',
                title: inv.group || inv.name || inv.addr,
                sub: inv.addr,
                trailing: html`<button type="button" class="btn add" @click=${() => {
                    this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
                    this.store.ui.open('invite', { acc: this.acc, uri: text });
                }}>${t('Add')}</button>`,
            })}
        </ul>`;
    }

    /** One way the text is reached: its address and Add, the gateway being asked, or why not. */
    #row(c: Candidate) {
        // Several gateways may answer: each row names its network.
        const via = (words: string) => (c.network ? `${c.network} · ${words}` : words);
        const net = c.kind === 'xmpp' ? nothing : html`<span class="net" title=${c.kind}>${icon(gatewayIcon(c.kind), 18)}</span>`;
        if (c.state === 'busy') {
            return pickRow({ cls: 'hit busy', data: { kind: c.kind }, lead: net, title: c.label, sub: via(t('Looking up…')) });
        }
        if (c.state === 'error' || !c.resolution) {
            return pickRow({ cls: 'hit failed', data: { kind: c.kind }, lead: net, title: c.label, sub: via(c.error), subCls: 'error' });
        }
        const r = c.resolution;
        const contact = r.room ? undefined : this.#known(r.jid);
        const known = !!contact;
        // A contact already: by the name they have in the contact list.
        const name = contact?.name || c.label;
        const checking = this.checking === r.jid;
        return pickRow({
            cls: `hit ${known ? 'known' : ''}`,
            data: { kind: c.kind, jid: r.jid },
            avatar: { acc: this.acc, jid: r.jid, name },
            title: name,
            sub: known ? via(t('In your contacts')) : c.warning ? c.warning : c.label !== r.jid ? via(spelledJid(r.jid)) : asciiDomain(r.jid) || undefined,
            subCls: !known && c.warning ? 'error' : undefined,
            trailing: html`${net}
                ${r.room
                    ? html`<button class="btn join-room" @click=${() => this.#add(c)}>${t('Join room')}</button>`
                    : known
                      ? html`<button class="btn message" @click=${() => this.#open(c)}>${t('Message')}</button>`
                      : checkingButton({ cls: 'add', label: t('Add'), checking, disabled: !!this.checking, onClick: () => void this.#add(c) })}`,
        });
    }

    /** Service discovery at its gateways, over this sheet: once the gateway is linked there, the text is asked again here. */
    #networks = () => {
        this.store.ui.open('disco', { acc: this.acc, section: 'gateways' });
    };

    /** Enter adds the address the text is, else the one a gateway gave for it, or opens its chat when it is a contact already. */
    #submit = (e: Event) => {
        e.preventDefault();
        const ready = shownCandidates(this.adding.candidates).filter((c) => c.state === 'ready');
        if (ready.length !== 1 && ready[0]?.kind !== 'xmpp') return;
        const c = ready[0]!;
        if (c.resolution && !c.resolution.room && this.#known(c.resolution.jid)) this.#open(c);
        else void this.#add(c);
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

    /**
     * Into the roster, and the chat opened: a gateway's contact named as
     * typed where that is a name (`@name`, `@user:server`, `name@host`; its
     * JID there is the gateway's spelling), not a number; a Matrix room is joined. The address is asked about first
     * (state/identify.ts) with the button saying so, the sheet open meanwhile:
     * a room is offered to join, one that cannot be a contact says why and
     * the sheet stays, one whose server does not answer asks Add anyway.
     */
    async #add(c: Candidate) {
        const r = c.resolution;
        if (!r || this.checking) return;
        const name = this.name.trim() || (c.network && c.label.includes('@') ? c.label : '');
        let jid = r.jid;
        if (!r.room) {
            this.checking = r.jid;
            let id;
            try {
                id = await identifyAddress(this.store, this.acc, r.jid);
            } finally {
                this.checking = '';
            }
            const go = await vetContact(this.store, this.acc, id);
            // A room was offered to join instead: done here either way.
            if (isRoom(id)) this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
            if (!go) return;
            jid = id.jid || r.jid;
        }
        void startResolved(this.store, this.acc, { ...r, jid }, { name, add: true, status: this.note, vetted: true }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

registerDialog('add-contact', { surfaces: ['modal'], width: '440px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-add-contact-sheet .store=${store} .acc=${acc} .text=${String(props.text ?? '')} .name=${String(props.name ?? '')}></aim-add-contact-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-add-contact-sheet': AimAddContactSheet;
    }
}
