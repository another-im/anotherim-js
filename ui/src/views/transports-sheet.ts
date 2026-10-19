import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { DiscoItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { gatewayIcon, isLocked, networkName, offersLookup, translates, translatesLocally, type Service } from '../state/gateways.js';
import { searchable } from '../state/people.js';
import { Transports, linkKind, linkState, notableFeatures, type ServerCard, type TransportCard, type TransportsState } from '../state/transports.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './sheet.js';

/**
 * "Transports": the other networks this server reaches, one card each, and
 * how to find people on them. The user, 2026-10-19: "Please add few
 * information for that window because now it's not obvious what it is ...
 * also same for transports", so two sentences under the heading say what
 * the screen is.
 *
 * The server comes first -- what it is and what it speaks -- with "Look
 * inside..." to Service discovery on the domain, where its commands now
 * live ("Server commands should run into service discovery"). Then the
 * people row: "Find people on <domain>..." when a service of the domain
 * that is not a gateway answers jabber:iq:search (a vjud), else one dim
 * line saying the server has no people directory.
 *
 * Then every gateway the domain lists: the network's icon and disco name,
 * its presence status as the subtitle, the account's link state where the
 * presence can tell, and its actions in this order -- its ad-hoc commands
 * (Link, Unlock, Lock, Unlink on the Telegram gateway); "Add a contact on
 * <network>..." when it translates names (XEP-0100 jabber:iq:gateway, the
 * gateway-lookup sheet: "there should be possibility to add for example
 * telegram contact if the transport supports needed XEP"), shown disabled
 * with "Link your account first." while the gateway is offline to us;
 * "Find people on <network>..." when it answers jabber:iq:search. A Matrix
 * gateway that advertises none of these (ejabberd's mod_matrix_gw) gets
 * "Add a contact on Matrix..." all the same: the client translates a Matrix
 * ID itself (`translatesLocally`), whatever the gateway's presence says. A
 * gateway that offers nothing we can act on gets no button at all -- "in
 * transports in matrix there is button Start chat which opens just normal
 * start chat", and then "[New chat] goes into normal xmpp chat open - whats
 * the logic" -- only a dim line saying it does not tell how to find people
 * on it. Folded under "Browse" is what it lists as disco#items --
 * the Telegram gateway lists your chats -- each to open as a chat or add as
 * a contact.
 *
 * Reached from Find people and from the account's settings.
 */
@customElement('aim-transports-sheet')
export class AimTransportsSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            /* The box is the fixed <aim-sheet> inside, not this element. */
            :host {
                display: contents;
                --sheet-width: 480px;
            }

            .card {
                display: grid;
                gap: 8px;
            }

            .head {
                display: flex;
                align-items: center;
                gap: 10px;
            }

            .head .icon {
                flex: none;
                color: var(--accent);
            }

            .head .two {
                flex: 1;
            }

            .head .l1 {
                font-weight: 600;
            }

            .chip {
                flex: none;
            }

            .chip.locked {
                color: var(--accent-deep);
            }

            .actions {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
            }

            .facts {
                margin: 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .browse {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 4px 0;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .browse[aria-expanded='true'] .icon {
                transform: rotate(180deg);
            }

            .items {
                max-height: 240px;
                overflow-y: auto;
            }

            .items li {
                display: flex;
                align-items: center;
                gap: 6px;
            }

            .items li .two {
                flex: 1;
                min-width: 0;
                padding: 6px 0;
            }

            .intro {
                margin: 0 0 4px;
            }

            .busy {
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private transports!: TransportsState;

    #transports: Transports | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#transports = new Transports(this.store, this.acc);
        this.transports = this.#transports.state;
        this.#transports.subscribe((s) => (this.transports = s));
        this.#transports.refresh();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#transports?.dispose();
    }

    /** The controller, for tests. */
    get controller(): Transports | undefined {
        return this.#transports;
    }

    override render() {
        const st = this.transports;
        return html`<aim-sheet heading=${t('Transports')}>
            <p class="caption intro">
                ${t('The other networks this server can reach, such as Telegram, Matrix or the telephone. Each card says how your account is linked to that network and how to find people on it.')}
            </p>
            ${this.#server(st.server)}
            ${st.known ? this.#people(st.server.jid, st.directories, st.cards.length > 0) : nothing}
            ${st.cards.map((c) => this.#gateway(c))}
            ${st.known && !st.cards.length
                ? html`<p class="caption none">${t('This server reaches no other network. Anyone with an XMPP address is one New chat away.')}</p>`
                : nothing}
            ${st.error ? html`<p class="error">${st.error}</p>` : nothing}
            <button slot="actions" class="btn btn--quiet" @click=${this.#close}>${t('Close')}</button>
        </aim-sheet>`;
    }

    #server(s: ServerCard) {
        const what = s.identities.map((i) => i.name || `${i.category}/${i.type}`).filter(Boolean);
        const notable = notableFeatures(s.features);
        return html`<section class="card server" data-jid=${s.jid}>
            <div class="head">
                ${icon('lock')}
                <span class="two">
                    <span class="l1">${t('This server')}</span>
                    <span class="l2">${s.jid}</span>
                </span>
            </div>
            ${what.length ? html`<p class="facts identities">${what.join(', ')}</p>` : nothing}
            ${notable.length
                ? html`<p class="facts features">${notable.join(' · ')}${s.features.length > notable.length ? ` · ${tn('{n} feature in all', '{n} features in all', s.features.length)}` : ''}</p>`
                : s.features.length
                  ? html`<p class="facts features">${tn('{n} feature', '{n} features', s.features.length)}</p>`
                  : nothing}
            ${s.busy && !s.features.length ? html`<p class="busy">${t('Asking {service}…', { service: s.jid })}</p>` : nothing}
            ${s.error ? html`<p class="error">${s.error}</p>` : nothing}
            <div class="actions">
                <button class="btn btn--quiet look-inside" @click=${() => this.#elsewhere('disco', { jid: s.jid })}>
                    ${icon('search', 18)} ${t('Look inside…')}
                </button>
            </div>
        </section>`;
    }

    /**
     * Finding people on this server: its people directories (a service that
     * answers jabber:iq:search and is not a gateway), or one line saying it
     * has none and where people are found instead.
     */
    #people(domain: string, directories: Service[], gateways: boolean) {
        if (!directories.length) {
            return html`<p class="caption people none-directory">
                ${gateways
                    ? t('This server has no people directory: people on the networks below are found on their cards, or by typing an address in New chat.')
                    : t('This server has no people directory: type an address in New chat.')}
            </p>`;
        }
        return html`<section class="card people">
            <div class="actions">
                ${directories.map(
                    (d) => html`<button class="btn find-people" data-jid=${d.jid} @click=${() => this.#elsewhere('find-people', { service: d.jid })}>
                        ${icon('search', 18)}
                        ${t('Find people on {network}…', { network: directories.length === 1 ? domain : d.name || d.jid })}
                    </button>`,
                )}
            </div>
        </section>`;
    }

    #gateway(c: TransportCard) {
        const network = networkName(c.kind);
        const link = linkState(c);
        return html`<section class="card gateway" data-jid=${c.jid} data-kind=${c.kind}>
            <div class="head">
                ${icon(gatewayIcon(c.kind), 24)}
                <span class="two">
                    <span class="l1">${c.name && c.name !== network ? t('{name} ({network})', { name: c.name, network }) : network}</span>
                    <span class="l2 status">${c.status || c.jid}</span>
                </span>
                ${link ? html`<span class="chip link ${isLocked(c.status) ? 'locked' : ''}">${link}</span>` : nothing}
            </div>
            <div class="actions">${this.#actions(c)}</div>
            ${this.#notes(c)}
            <button
                class="browse"
                aria-expanded=${c.browsing ? 'true' : 'false'}
                @click=${() => this.#transports?.browse(c.jid)}
            >
                ${icon('keyboardArrowDown', 16)} ${c.kind === 'telegram' ? t('Browse your chats') : t('Browse')}
            </button>
            ${c.browsing ? this.#items(c) : nothing}
        </section>`;
    }

    /**
     * A gateway's verbs, in this order: its commands; Add a contact on it
     * when it translates names (XEP-0100), disabled while it is offline to
     * us, or the client's own Matrix ID lookup (`translatesLocally`); Find
     * people on it when it answers XEP-0055. A gateway with none of these
     * has no button: its dim line says why.
     */
    #actions(c: TransportCard) {
        const network = networkName(c.kind);
        const lookup = translates(c) || translatesLocally(c)
            ? html`<button
                  class="btn lookup"
                  ?disabled=${!offersLookup(c)}
                  @click=${() => this.#elsewhere('gateway-lookup', { jid: c.jid, name: c.name || network, kind: c.kind })}
              >
                  ${icon('personAdd', 18)} ${t('Add a contact on {network}…', { network })}
              </button>`
            : nothing;
        const search = searchable(c)
            ? html`<button class="btn ${translates(c) ? 'btn--quiet' : ''} find-people" @click=${() => this.#elsewhere('find-people', { service: c.jid })}>
                  ${t('Find people on {network}…', { network })}
              </button>`
            : nothing;
        if (!c.commands) return html`${lookup}${search}`;
        const linked = linkKind(c) === 'linked' || linkKind(c) === 'locked';
        const commands =
            c.actions === null
                ? html`<span class="busy">${t('Asking {service}…', { service: c.jid })}</span>`
                : !c.actions.length
                  ? html`<button class="btn btn--quiet commands" @click=${() => this.#elsewhere('adhoc', { jid: c.jid, name: c.name || network })}>
                        ${t('Commands…')}
                    </button>`
                  : c.actions.map(
                        (a) => html`<button
                            class="btn ${(a.node === 'register' && !linked) || (a.node === 'unlock' && isLocked(c.status)) ? '' : 'btn--quiet'} command"
                            data-node=${a.node}
                            @click=${() => this.#elsewhere('adhoc', { jid: c.jid, name: c.name || network, node: a.node })}
                        >
                            ${shortName(a.node, a.name)}
                        </button>`,
                    );
        return html`${commands}${lookup}${search}`;
    }

    /** The dim line under a gateway's actions: why Add a contact waits, or how a gateway with no way to find people is reached. */
    #notes(c: TransportCard) {
        if (translates(c) && !offersLookup(c)) {
            const linkable = linkKind(c) === 'unlinked' || !!c.actions?.some((a) => a.node === 'register');
            return html`<p class="facts lookup-hint">${linkable ? t('Link your account first.') : t('The gateway is offline.')}</p>`;
        }
        if (unreachable(c)) {
            return html`<p class="facts how">
                ${t("This gateway does not say how to find people on it. If you know someone's address at {jid}, type it in New chat.", { jid: c.jid })}
            </p>`;
        }
        return nothing;
    }

    #items(c: TransportCard) {
        if (c.itemsBusy && c.items === null) return html`<p class="busy">${t('Asking {service}…', { service: c.jid })}</p>`;
        if (c.itemsError) return html`<p class="error">${c.itemsError}</p>`;
        if (!c.items?.length) {
            return html`<p class="caption no-items">
                ${c.kind === 'telegram' && linkKind(c) !== 'linked' && linkKind(c) !== 'locked'
                    ? t('Nothing listed: link your account first.')
                    : c.kind === 'telegram' && isLocked(c.status)
                      ? t('Nothing listed while the session is locked.')
                      : c.itemsCondition
                        ? t('Nothing listed ({condition}).', { condition: c.itemsCondition })
                        : t('Nothing listed.')}
            </p>`;
        }
        return html`<ul class="rows items">
            ${c.items.map((it) => this.#item(it))}
        </ul>`;
    }

    #item(it: DiscoItem) {
        return html`<li data-jid=${it.jid}>
            <span class="two">
                <span class="l1">${it.name || it.jid}</span>
                ${it.name ? html`<span class="l2">${it.jid}</span>` : nothing}
            </span>
            <button class="btn btn--quiet add" title=${t('Add to my contacts')} @click=${() => this.#transports?.addItem(it)}>
                ${icon('personAdd', 18)}
            </button>
            <button class="btn btn--quiet open" @click=${() => this.#open(it)}>${t('Open')}</button>
        </li>`;
    }

    #open(it: DiscoItem) {
        void this.#transports?.openItem(it);
        this.#close();
    }

    /** Another sheet replaces this one rather than stacking on it. */
    #elsewhere(kind: string, props: Record<string, unknown>) {
        this.#close();
        this.store.ui.open(kind, { acc: this.acc, ...props });
    }

    #close = () => {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    };
}

/** A gateway with no commands, no lookup and no search: reached only by an address someone already has. */
function unreachable(c: TransportCard): boolean {
    return !c.commands && !translates(c) && !translatesLocally(c) && !searchable(c);
}

/** The button word for a gateway command: the node's verb where we know it, else its name. */
export function shortName(node: string, name: string): string {
    switch (node) {
        case 'register':
            return t('Link…');
        case 'unlock':
            return t('Unlock…');
        case 'lock':
            return t('Lock');
        case 'unregister':
            return t('Unlink');
        default:
            return name || node;
    }
}

registerSheet('transports', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-transports-sheet .store=${store} .acc=${acc}></aim-transports-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-transports-sheet': AimTransportsSheet;
    }
}
