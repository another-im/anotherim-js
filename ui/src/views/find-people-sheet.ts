import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { GatewayResolution } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import { listCommands } from '../state/adhoc.js';
import {
    gatewayIcon,
    isLocked,
    localResolution,
    matrixResolution,
    networkName,
    offersLookup,
    startResolved,
    translatesLocally,
    type Gateway,
    type Service,
} from '../state/gateways.js';
import { LINK_NODE, PeopleFinder, needsLink, searchable, type PeopleState, type PersonHit } from '../state/people.js';
import { modules } from '../edition.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './avatar.js';
import './sheet.js';

/**
 * "Find people", from Contacts and from the account menu's More: one field
 * ("Name, address or @username") and a Search, and what each way of
 * finding someone answers, a section each. The user, 2026-10-21: "we
 * should think how to unite the Find people and Transports.. because we can
 * find people using XMPP XEPs and can (try) to find people in transports..
 * for example convert @username in tg to jid", and "Find people should be
 * light and easy, if telegram transport (tackygram) is not connected - we
 * should display 'Link Telegram account' button which starts binding
 * process. Matrix - I guess we are live with mod_matrix_gw, so we can just
 * convert matrix addr to jid and open a chat." So Transports went into it:
 *
 *   an XMPP address typed is a row at once, Open chat and Add;
 *   "On another.im": the home server's people directory (XEP-0055), the
 *   text in its name field, where the server has one;
 *   then each network the server reaches (Telegram, Matrix, the telephone,
 *   the rest as listed): while the account is not linked to it, one button,
 *   "Link Telegram account", which runs the gateway's own `register`
 *   command in the command sheet over this one (QR or phone, whatever the
 *   gateway asks) -- and once its presence says linked, the text is asked
 *   again; while linked, what the gateway translated the text into
 *   (XEP-0100 jabber:iq:gateway, an @username into a JID) and whom its own
 *   search found; a Matrix ID is translated here, as mod_matrix_gw writes
 *   its addresses (`matrixResolution`), with nothing asked of anyone. Each
 *   section that has nothing to show says in one line what it takes.
 *
 * The rest of what Transports had sits behind each network's "…": its
 * commands (Unlock, Lock, Unlink) and Look inside, Service discovery on the
 * gateway (what it lists: the Telegram gateway, your chats). docs/discovery.md.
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

            form.find {
                margin-bottom: 6px;
            }

            .section {
                margin-top: 14px;
            }

            .head {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 32px;
            }

            .head .icon {
                flex: none;
                color: var(--text-dim);
            }

            .head h3 {
                flex: 1;
                min-width: 0;
                margin: 0;
                font-size: var(--font-size-small);
                font-weight: 700;
                color: var(--text-dim);
                text-transform: uppercase;
                letter-spacing: 0.04em;
            }

            .head .more {
                flex: none;
            }

            .caption,
            .error {
                margin: 2px 0 0;
            }

            .hit {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 0;
            }

            .hit .btn {
                flex: none;
            }

            .link {
                margin-top: 4px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private people!: PeopleState;

    /** The text in the field: an address in it is a row at once, before any Search. */
    @state() private text = '';

    #finder: PeopleFinder | undefined;

    override connectedCallback() {
        super.connectedCallback();
        this.#finder = new PeopleFinder(this.store, this.acc);
        this.people = this.#finder.state;
        this.#finder.subscribe((s) => (this.people = s));
        this.#finder.refreshServices();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#finder?.dispose();
    }

    override render() {
        const finder = this.#finder!;
        const text = this.text.trim();
        const direct = localResolution(text);
        const dirs = finder.directories;
        const nets = modules.transports ? finder.gateways : [];
        return html`<aim-sheet heading=${t('Find people')}>
            <form class="find row-inline" @submit=${this.#submit}>
                <input
                    id="find-text"
                    type="search"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder=${t('Name, address or @username')}
                    aria-label=${t('Name, address or @username')}
                    .value=${this.text}
                    @input=${(e: Event) => (this.text = (e.target as HTMLInputElement).value)}
                />
                <button class="btn search" type="submit" ?disabled=${!text}>${t('Search')}</button>
            </form>
            ${direct ? html`<ul class="rows direct">${this.#hit(direct)}</ul>` : nothing}
            ${dirs.map((d) => this.#directory(d, dirs.length > 1))}
            ${nets.map((g) => this.#network(g, text))}
            ${this.people.servicesKnown && !dirs.length && !nets.length && !direct
                ? html`<p class="caption none">${t('Type someone\'s address, such as name@server.')}</p>`
                : nothing}
        </aim-sheet>`;
    }

    /** The home server's directory: "On another.im", or its own name where there are several. */
    #directory(d: Service, several: boolean) {
        const title = several ? d.name || d.jid : t('On {domain}', { domain: domainOf(this.acc) });
        return html`<section class="section directory" data-kind="directory" data-jid=${d.jid}>
            <div class="head">${icon('search', 18)}<h3>${title}</h3></div>
            ${this.#found(d.jid, t('People who chose to be listed.'))}
        </section>`;
    }

    /**
     * One network: its icon and name, "…" for its commands; then Link (not
     * linked), or Unlock (locked) over what it found, or a Matrix ID
     * translated here, or one line saying what it takes.
     */
    #network(g: Gateway, text: string) {
        const network = networkName(g.kind);
        const title = g.name && g.name !== network ? t('{name} ({network})', { name: g.name, network }) : network;
        let body;
        if (needsLink(g)) {
            body = html`<button class="btn link" @click=${() => this.#command(g, LINK_NODE)}>
                ${t('Link {network} account', { network })}
            </button>`;
        } else if (translatesLocally(g)) {
            const r = matrixResolution(g.jid, text);
            body = r ? html`<ul class="rows">${this.#hit({ ...r, label: text })}</ul>` : html`<p class="caption hint">${hintFor(g)}</p>`;
        } else {
            body = html`${isLocked(g.status)
                ? html`<button class="btn link unlock" @click=${() => this.#command(g, 'unlock')}>
                      ${t('Unlock your {network} session', { network })}
                  </button>`
                : nothing}
            ${this.#found(g.jid, hintFor(g))}`;
        }
        return html`<section class="section network" data-kind=${g.kind} data-jid=${g.jid}>
            <div class="head">
                ${icon(gatewayIcon(g.kind), 18)}
                <h3>${title}</h3>
                <button
                    class="tool more"
                    title=${t('More')}
                    aria-label=${t('{network}: more', { network: title })}
                    @click=${(e: MouseEvent) => void this.#more(g, title, e)}
                >
                    ${icon('moreHoriz', 18)}
                </button>
            </div>
            ${body}
        </section>`;
    }

    /** What a service found for the text searched, or why not, or what it takes. */
    #found(jid: string, hint: string) {
        const s = this.#finder!.section(jid);
        if (!s) return html`<p class="caption hint">${hint}</p>`;
        if (s.busy) return html`<p class="caption busy">${t('Searching…')}</p>`;
        if (s.hits.length) return html`<ul class="rows">${s.hits.map((p) => this.#hit(hitResolution(p)))}</ul>`;
        if (s.error) return html`<p class="error">${s.error}</p>`;
        return html`<p class="caption nobody">${t('Nobody found.')}</p>`;
    }

    /** Someone found: Open chat and Add; a room, Join room. */
    #hit(r: GatewayResolution) {
        const title = r.label || r.jid;
        return html`<li class="hit" data-jid=${r.jid}>
            <aim-avatar .acc=${this.acc} .jid=${r.jid} .name=${title}></aim-avatar>
            <span class="two">
                <span class="l1">${title}</span>
                ${title !== r.jid ? html`<span class="l2">${r.jid}</span>` : nothing}
            </span>
            ${r.room
                ? html`<button class="btn join-room" @click=${() => this.#start(r, false)}>${t('Join room')}</button>`
                : html`<button class="btn btn--quiet open-chat" @click=${() => this.#start(r, false)}>${t('Open chat')}</button>
                      <button class="btn add" @click=${() => this.#start(r, true)}>${t('Add')}</button>`}
        </li>`;
    }

    #submit = (e: Event) => {
        e.preventDefault();
        this.#finder?.search(this.text);
    };

    /** A chat to open; with `add`, a contact first. A room is joined. */
    #start(r: GatewayResolution, add: boolean) {
        void startResolved(this.store, this.acc, r, { name: r.label !== r.jid ? r.label : '', add }).catch(() => {
            // The chat is open; a roster refusal shows up on its row.
        });
        this.#close();
    }

    /** One of the gateway's commands, in the command sheet over this one, so its answer lands back here. */
    #command(g: Gateway, node: string) {
        this.store.ui.open('adhoc', { acc: this.acc, jid: g.jid, name: g.name || networkName(g.kind), node });
    }

    /** The network's "…": its commands as it names them, then Look inside (Service discovery on it). */
    async #more(g: Gateway, title: string, e: MouseEvent) {
        const at = { x: e.clientX, y: e.clientY };
        const commands = g.commands ? await listCommands(this.store.backend, this.acc, g.jid).catch(() => []) : [];
        this.store.ui.menu({
            ...at,
            title,
            items: [
                ...commands.map((c) => ({
                    label: c.name,
                    icon: commandIcon(c.node),
                    danger: c.node === 'unregister',
                    run: () => this.#command(g, c.node),
                })),
                {
                    label: t('Look inside…'),
                    icon: 'search',
                    separator: true,
                    run: () => this.store.ui.open('disco', { acc: this.acc, jid: g.jid }),
                },
            ],
        });
    }

    #close() {
        this.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true }));
    }
}

/** The icon of a gateway command in its "…" menu, by what it does. */
function commandIcon(node: string): 'link' | 'lockOpen' | 'lock' | 'logout' | 'wrench' {
    switch (node) {
        case LINK_NODE:
            return 'link';
        case 'unlock':
            return 'lockOpen';
        case 'lock':
            return 'lock';
        case 'unregister':
            return 'logout';
        default:
            return 'wrench';
    }
}

/** A directory's or a gateway's hit as a resolution: named as found, or as typed. */
function hitResolution(p: PersonHit): GatewayResolution {
    return { kind: 'xmpp', jid: p.jid, gateway: '', label: p.name || p.jid, ok: true, error: '' };
}

/** The one line a network's section says when it has nothing to show: what to type, or that nothing here reaches it. */
function hintFor(g: Gateway): string {
    if (!offersLookup(g) && !searchable(g) && !translatesLocally(g) && !needsLink(g)) return t('Reached by address at {jid}.', { jid: g.jid });
    switch (g.kind) {
        case 'telegram':
            return t('Type an @username.');
        case 'matrix':
            return t('Type a Matrix ID, such as @name:matrix.org.');
        case 'sip':
            return t('Type a phone number.');
        default:
            return t('Type their name on {network}.', { network: networkName(g.kind) });
    }
}

/** The account's own server, for "On another.im". */
function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

registerSheet('find-people', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-find-people-sheet .store=${store} .acc=${acc}></aim-find-people-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-find-people-sheet': AimFindPeopleSheet;
    }
}
