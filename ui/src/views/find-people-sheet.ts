import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { displayFormCache } from '../state/forms.js';
import { gatewayIcon, isLocked, networkName, type Gateway } from '../state/gateways.js';
import { LINK_NODE, PeopleSearch, gatewayWay, type PeopleState, type PersonHit } from '../state/people.js';
import type { AimDataForm } from './data-form.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './data-form.js';
import './gateway-lookup-sheet.js';
import './sheet.js';

/**
 * "Find people": `FindPeopleSheet.qml`, opened from Contacts and from the
 * account menu's More (the user, 2026-10-19: "we should also add command to
 * discover people in jabber", and "there should be possibility to add for
 * example telegram contact if the transport supports needed XEP"). Two
 * sentences say what it is for; then the directory's own search form
 * (XEP-0055, whatever fields the service asks) and the people it answers
 * with -- or, where the domain lists no directory (another.im has none),
 * one dim line saying so, and the other ways in lead: each gateway the
 * domain lists, an invitation to hand over in person, and Transports.
 *
 * A gateway row has its network's icon and is worded by what the gateway
 * offers (`gatewayWay`), in the verbs Transports uses: its own search,
 * "Find people on Telegram…"; a lookup (XEP-0100 jabber:iq:gateway), "Add a
 * contact on Telegram…", which opens the lookup sheet -- or, while the
 * gateway is offline to us (a Telegram account not linked yet), "Link your
 * Telegram account first" and its Link… command; commands alone (the
 * command sheet); or none of these, "Reached by address" and nothing to
 * press. A Matrix gateway that advertises none of these is a lookup too,
 * "Add a contact on Matrix…": the client translates a Matrix ID itself
 * (`translatesLocally`), a person to chat with or a room to join. The row
 * used to offer New chat…, which only asked the server to resolve the ID
 * and failed -- the user, 2026-10-19: "in find people there is a button
 * Matrix [New chat], and [New chat] goes into normal xmpp chat open - whats
 * the logic". Unlock sits beside a row whose status says it is locked.
 *
 * Picking a person opens the chat and asks for their presence, which is what
 * starting a conversation with a stranger is here (docs/discovery.md).
 */
@customElement('aim-find-people-sheet')
export class AimFindPeopleSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            .search-row {
                display: flex;
                align-items: center;
                justify-content: flex-end;
                gap: 10px;
                margin-bottom: 8px;
            }

            .busy {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .results {
                max-height: 300px;
                overflow-y: auto;
                margin-bottom: 6px;
            }

            .rows .icon {
                color: var(--text-dim);
            }

            .rows li.with-side {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .rows li.with-side > .pick {
                flex: 1;
                min-width: 0;
            }

            .rows .side {
                flex: none;
            }

            /* A gateway reached by address only: laid out as a row, nothing to press. */
            .rows .pick.inert {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 6px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    /** A service to search first (a gateway from Transports), instead of the first directory. */
    @property({ type: String }) service = '';

    @state() private people!: PeopleState;

    #search: PeopleSearch | undefined;
    #display = displayFormCache();

    override connectedCallback() {
        super.connectedCallback();
        this.#search = new PeopleSearch(this.store, this.acc);
        this.people = this.#search.state;
        this.#search.subscribe((s) => (this.people = s));
        if (this.service) this.#search.selectService(this.service);
        this.#search.refreshServices();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#search?.dispose();
    }

    override render() {
        const s = this.people;
        const search = this.#search!;
        const dirs = search.directories;
        const { form, media } = this.#display(s.form);
        // Without a directory the other ways in lead; with one, they follow the search.
        const none = s.servicesKnown && !dirs.length;
        return html`<aim-sheet heading=${t('Find people')}>
            <p class="caption intro">
                ${t('Find someone by name in this server\'s people directory, when it has one, or on the networks it reaches. Or hand someone an invitation in person.')}
            </p>
            ${none
                ? html`<p class="caption no-directory">${t('{domain} has no people directory.', { domain: domainOf(this.acc) })}</p>`
                : nothing}
            ${dirs.length > 1
                ? html`<label class="field">
                      <span>${t('Directory')}</span>
                      <select
                          id="directory"
                          @change=${(e: Event) => search.selectService((e.target as HTMLSelectElement).value)}
                      >
                          ${dirs.map((d) => html`<option value=${d.jid} ?selected=${d.jid === s.service}>${d.name || d.jid}</option>`)}
                      </select>
                  </label>`
                : nothing}
            ${form
                ? html`<aim-data-form
                          bare
                          .form=${form}
                          .media=${media}
                          @submit-form=${(e: CustomEvent<{ values: Record<string, string[]> }>) =>
                              search.search(e.detail.values)}
                      ></aim-data-form>
                      <div class="search-row">
                          ${s.busy ? html`<span class="busy">${t('Searching…')}</span>` : nothing}
                          <button class="btn search" ?disabled=${s.busy} @click=${this.#submit}>${t('Search')}</button>
                      </div>`
                : s.service && s.busy
                  ? html`<p class="caption">${t('Asking {service}…', { service: s.service })}</p>`
                  : nothing}
            ${s.error ? html`<p class="error">${s.error}</p>` : nothing}
            ${s.searched && !s.results.length
                ? html`<p class="caption no-results">
                      ${t('Nobody by that name is listed. They may be unlisted: ask them for an invitation.')}
                  </p>`
                : nothing}
            ${s.results.length
                ? html`<ul class="rows results">
                      ${s.results.map((p) => this.#person(p))}
                  </ul>`
                : nothing}

            ${none ? nothing : html`<div class="rule"></div>`}
            <ul class="rows ways">
                ${search.gateways.map((g) => this.#gateway(g))}
                <li>
                    <button class="pick invite" @click=${() => this.#elsewhere('invite', {})}>
                        ${icon('qrCode')}
                        <span class="two"><span class="l1">${t('Invite someone in person…')}</span></span>
                    </button>
                </li>
                <li>
                    <button class="pick transports" @click=${() => this.#elsewhere('transports', {})}>
                        ${icon('openInNew')}
                        <span class="two">
                            <span class="l1">${t('Transports…')}</span>
                            <span class="l2">${t('Every network this server reaches, and what each lists')}</span>
                        </span>
                    </button>
                </li>
            </ul>
        </aim-sheet>`;
    }

    #person(p: PersonHit) {
        const title = p.name || p.jid;
        return html`<li>
            <button class="pick person" @click=${() => this.#startChat(p)}>
                <aim-avatar .acc=${this.acc} .jid=${p.jid} .name=${title}></aim-avatar>
                <span class="two">
                    <span class="l1">${title}</span>
                    ${p.name ? html`<span class="l2">${p.jid}</span>` : nothing}
                </span>
                ${icon('personAdd')}
            </button>
        </li>`;
    }

    /**
     * One gateway row, worded by what it offers (`gatewayWay`): its search
     * ("Find people on Telegram…") or its lookup ("Add a contact on
     * Telegram…") with its presence status text under it, else its JID; the
     * lookup while not linked, with "Link your Telegram account first" and a
     * Link… beside it; its commands under its name; or, with none of these,
     * "Reached by address" on a row that is not a button: nothing here can
     * act on it. Unlock sits beside any of them while its status says it is
     * locked.
     */
    #gateway(g: Gateway) {
        const network = networkName(g.kind);
        const way = gatewayWay(g);
        const named = g.name && g.name !== network ? t('{name} ({network})…', { name: g.name, network }) : t('{network}…', { network });
        const title =
            way === 'search'
                ? t('Find people on {network}…', { network })
                : way === 'lookup' || way === 'link'
                  ? t('Add a contact on {network}…', { network })
                  : named;
        const sub =
            way === 'link'
                ? t('Link your {network} account first', { network })
                : way === 'address'
                  ? t('Reached by address')
                  : g.status || g.jid;
        const locked = isLocked(g.status);
        const name = g.name || network;
        const side = locked
            ? html`<button
                  class="btn btn--quiet side unlock"
                  title=${t('Unlock your {network} session', { network })}
                  @click=${() => this.#elsewhere('adhoc', { jid: g.jid, name, node: 'unlock' })}
              >
                  ${t('Unlock')}
              </button>`
            : way === 'link'
              ? html`<button class="btn side link" @click=${() => this.#elsewhere('adhoc', { jid: g.jid, name, node: LINK_NODE })}>
                    ${t('Link…')}
                </button>`
              : nothing;
        const body = html`${icon(gatewayIcon(g.kind))}
            <span class="two">
                <span class="l1">${title}</span>
                <span class="l2 status">${sub}</span>
            </span>`;
        if (way === 'address' && !locked) {
            return html`<li>
                <div class="pick gateway inert" data-kind=${g.kind} data-jid=${g.jid} data-way=${way}>${body}</div>
            </li>`;
        }
        return html`<li class=${side === nothing ? '' : 'with-side'}>
            <button
                class="pick gateway"
                data-kind=${g.kind}
                data-jid=${g.jid}
                data-way=${way}
                aria-current=${g.jid === this.people.service ? 'true' : 'false'}
                @click=${() => this.#openGateway(g)}
            >
                ${body}
            </button>
            ${side}
        </li>`;
    }

    /**
     * Where a gateway row leads: its own search when it answers XEP-0055
     * (the people behind it are found there, by whatever that network goes
     * by), else the lookup when it translates names into addresses and the
     * account is linked to it (jabber:iq:gateway, #6) or the client
     * translates its addresses (Matrix), else its Link… while it translates
     * but is offline to us, else its commands, else nowhere.
     */
    #openGateway(g: Gateway) {
        const name = g.name || networkName(g.kind);
        switch (gatewayWay(g)) {
            case 'search':
                this.#search?.selectService(g.jid);
                this.renderRoot.querySelector<HTMLElement>('aim-sheet')?.scrollTo?.({ top: 0 });
                return;
            case 'lookup':
                return this.#elsewhere('gateway-lookup', { jid: g.jid, name, kind: g.kind });
            case 'link':
                return this.#elsewhere('adhoc', { jid: g.jid, name, node: LINK_NODE });
            case 'commands':
                return this.#elsewhere('adhoc', { jid: g.jid, name });
            default:
                return;
        }
    }

    #submit = () => {
        const form = this.renderRoot.querySelector<AimDataForm>('aim-data-form');
        this.#search?.search(form?.answers ?? {});
    };

    /** A hit is a chat to open and a presence to ask for. */
    #startChat(p: PersonHit) {
        chatActions(this.store).addContact(this.acc, p.jid, p.name);
        void this.store.openChat(p.jid, this.acc);
        this.#close();
    }

    /** The other ways in replace this sheet rather than stack on it, as in Qt. */
    #elsewhere(kind: string, props: Record<string, unknown>) {
        this.#close();
        this.store.ui.open(kind, { acc: this.acc, ...props });
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/** The account's own server, for the line that says it has no directory. */
function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

registerSheet('find-people', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-find-people-sheet .store=${store} .acc=${acc} .service=${String(props.service ?? '')}></aim-find-people-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-find-people-sheet': AimFindPeopleSheet;
    }
}
