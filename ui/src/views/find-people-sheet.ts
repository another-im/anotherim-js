import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import { chatActions } from '../state/chat-actions.js';
import { displayFormCache } from '../state/forms.js';
import { gatewayIcon, isLocked, networkName, offersLookup, type Gateway } from '../state/gateways.js';
import { PeopleSearch, type PeopleState, type PersonHit, searchable } from '../state/people.js';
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
 * "Find people": `FindPeopleSheet.qml`. The directory's own search form
 * (XEP-0055, whatever fields the service asks), the people it answers with,
 * and the other ways in beside it -- an invitation to hand over in person,
 * and each gateway the domain lists, with its network's icon, the name its
 * disco identity gives and its presence status text under it. A gateway
 * that translates names into addresses (jabber:iq:gateway) opens the lookup
 * sheet; one with commands (Telegram) opens the command sheet, and shows
 * "Unlock" while its status says it is locked; one without (Matrix, SIP)
 * opens New chat set to that network, since it is reached by typing an
 * address.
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
        return html`<aim-sheet heading=${t('Find people')}>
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
            ${s.servicesKnown && !dirs.length
                ? html`<p class="caption no-directory">
                      ${t('This service has no directory. Ask for an invitation, or type an address under New chat.')}
                  </p>`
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

            <div class="rule"></div>
            <ul class="rows">
                <li>
                    <button class="pick invite" @click=${() => this.#elsewhere('invite', {})}>
                        ${icon('qrCode')}
                        <span class="two"><span class="l1">${t('Invite someone in person…')}</span></span>
                    </button>
                </li>
                ${search.gateways.map((g) => this.#gateway(g))}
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
     * One gateway row. The title is the identity's name, or the network's
     * when the service gave none; the subtitle its presence status text, else
     * its JID. Where it leads depends on what it offers: commands, or an
     * address to type.
     */
    #gateway(g: Gateway) {
        const network = networkName(g.kind);
        const title = g.name && g.name !== network ? t('{name} ({network})…', { name: g.name, network }) : t('{network}…', { network });
        const locked = isLocked(g.status);
        return html`<li class=${locked ? 'with-side' : ''}>
            <button
                class="pick gateway"
                data-kind=${g.kind}
                data-jid=${g.jid}
                aria-current=${g.jid === this.people.service ? 'true' : 'false'}
                @click=${() => this.#openGateway(g)}
            >
                ${icon(gatewayIcon(g.kind))}
                <span class="two">
                    <span class="l1">${title}</span>
                    <span class="l2 status">${g.status || g.jid}</span>
                </span>
            </button>
            ${locked
                ? html`<button
                      class="btn btn--quiet side unlock"
                      title=${t('Unlock your {network} session', { network })}
                      @click=${() => this.#elsewhere('adhoc', { jid: g.jid, name: g.name || network, node: 'unlock' })}
                  >
                      ${t('Unlock')}
                  </button>`
                : nothing}
        </li>`;
    }

    /**
     * Where a gateway row leads: its own search when it answers XEP-0055
     * (the people behind it are found there, by whatever that network goes
     * by), else the lookup when it translates names into addresses and the
     * account is linked to it (jabber:iq:gateway, #6), else its commands,
     * else New chat, where an address typed is resolved by the server.
     */
    #openGateway(g: Gateway) {
        if (searchable(g)) {
            this.#search?.selectService(g.jid);
            this.renderRoot.querySelector<HTMLElement>('aim-sheet')?.scrollTo?.({ top: 0 });
            return;
        }
        const name = g.name || networkName(g.kind);
        if (offersLookup(g)) this.#elsewhere('gateway-lookup', { jid: g.jid, name, kind: g.kind });
        else if (g.commands) this.#elsewhere('adhoc', { jid: g.jid, name });
        else this.#elsewhere('new-chat', {});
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

registerSheet('find-people', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-find-people-sheet .store=${store} .acc=${acc} .service=${String(props.service ?? '')}></aim-find-people-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-find-people-sheet': AimFindPeopleSheet;
    }
}
