import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from '../i18n/index.js';
import type { JsonValue } from '../protocol/frames.js';
import type { Store } from '../state/store.js';
import { listCommands } from '../state/adhoc.js';
import { gatewayIcon, gateways, isLocked, networkName, type Gateway } from '../state/gateways.js';
import { LINK_NODE, UNLINK_NODE, needsLink } from '../state/people.js';
import { registerSheet } from './sheets/registry.js';
import { sharedStyles } from './shared-styles.js';
import { formStyles } from './form-styles.js';
import { icon } from './icon.js';
import './command-sheet.js';
import './sheets/disco-browser.js';
import './sheet.js';

/** How a transport stands with this account, for its row. */
export type NetworkStanding = 'unlinked' | 'linked' | 'server';

/**
 * Whether the account is linked to the gateway: one that links (it has
 * commands) is `unlinked` while it is offline to us (`needsLink`, as
 * tackygram is until a Telegram account is linked) and `linked` after; one
 * with no commands needs no linking -- mod_matrix_gw, the telephone -- and
 * is reached `server`, through the account's own server.
 */
export function standing(g: Gateway): NetworkStanding {
    if (!g.commands) return 'server';
    return needsLink(g) ? 'unlinked' : 'linked';
}

/**
 * "External networks", from the account menu's More: one row per transport
 * the server's disco lists, with the network's icon and name, how it stands
 * ("Not linked" with Link…, which runs the gateway's own `register` command
 * in the command sheet over this one; "Linked", or the gateway's own status
 * text, with Unlink…, its `unregister`; "Through your server" for one that
 * needs no linking), and the gateway's other commands behind the row's "…",
 * with Look inside (Service discovery on the gateway) last. The user,
 * 2026-10-21, on where linking a Telegram account goes: an item under
 * More, beside Connection info, XML console and Service discovery.
 */
@customElement('aim-networks-sheet')
export class AimNetworksSheet extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        css`
            :host {
                display: contents;
                --sheet-width: 440px;
            }

            .network {
                display: flex;
                align-items: center;
                gap: 10px;
                padding: 8px 0;
            }

            .network > .icon {
                flex: none;
                color: var(--text-dim);
            }

            .network .btn,
            .network .more {
                flex: none;
            }

            .network .l2.tone-good {
                color: var(--positive, var(--text-dim));
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;

    @property({ type: String }) acc = '';

    @state() private rev = 0;

    /** The services have been heard once, so an empty list means none. */
    @state() private known = false;

    #off: (() => void) | undefined;

    override connectedCallback() {
        super.connectedCallback();
        const g = gateways(this.store);
        this.known = g.list(this.acc).length > 0;
        this.#off = g.subscribe(() => this.rev++);
        this.store.backend
            .request<JsonValue>('search', 'services', { acc: this.acc, refresh: 1 })
            .then((v) => g.apply(this.acc, Array.isArray(v) ? v : []))
            .catch(() => {
                // A domain that will not say lists nothing.
            })
            .finally(() => (this.known = true));
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    override render() {
        void this.rev;
        const list = gateways(this.store).list(this.acc);
        return html`<aim-sheet heading=${t('External networks')}>
            ${list.length
                ? html`<p class="caption intro">${t('The networks {domain} reaches. Link an account to chat with its people from here.', { domain: domainOf(this.acc) })}</p>
                      <ul class="rows networks">${list.map((g) => this.#row(g))}</ul>`
                : html`<p class="caption ${this.known ? 'none' : 'busy'}">${this.known ? t('This server reaches no other networks.') : t('Searching…')}</p>`}
        </aim-sheet>`;
    }

    #row(g: Gateway) {
        const network = networkName(g.kind);
        const title = g.name && g.name !== network ? t('{name} ({network})', { name: g.name, network }) : network;
        const s = standing(g);
        const line = s === 'unlinked' ? t('Not linked') : s === 'server' ? t('Through your server') : linkedLine(g);
        const tone = s === 'linked' && !isLocked(g.status) ? 'tone-good' : '';
        return html`<li class="network" data-kind=${g.kind} data-jid=${g.jid} data-standing=${s}>
            <span class="icon">${icon(gatewayIcon(g.kind), 22)}</span>
            <span class="two">
                <span class="l1">${title}</span>
                <span class="l2 standing ${tone}">${line}</span>
            </span>
            ${s === 'unlinked' ? html`<button class="btn link" @click=${() => this.#command(g, LINK_NODE)}>${t('Link…')}</button>` : nothing}
            ${s === 'linked'
                ? html`<button class="btn btn--quiet unlink" @click=${() => this.#command(g, UNLINK_NODE)}>${t('Unlink…')}</button>`
                : nothing}
            <button
                class="tool more"
                title=${t('More')}
                aria-label=${t('{network}: more', { network: title })}
                @click=${(e: MouseEvent) => void this.#more(g, title, e)}
            >
                ${icon('moreHoriz', 18)}
            </button>
        </li>`;
    }

    /** One of the gateway's commands, in the command sheet over this one. */
    #command(g: Gateway, node: string) {
        this.store.ui.open('adhoc', { acc: this.acc, jid: g.jid, name: g.name || networkName(g.kind), node });
    }

    /** The row's "…": the gateway's other commands as it names them, then Look inside (Service discovery on it). */
    async #more(g: Gateway, title: string, e: MouseEvent) {
        const at = { x: e.clientX, y: e.clientY };
        const commands = g.commands ? await listCommands(this.store.backend, this.acc, g.jid).catch(() => []) : [];
        this.store.ui.menu({
            ...at,
            title,
            items: [
                ...commands
                    .filter((c) => c.node !== LINK_NODE && c.node !== UNLINK_NODE)
                    .map((c) => ({ label: c.name, icon: commandIcon(c.node), run: () => this.#command(g, c.node) })),
                {
                    label: t('Look inside…'),
                    icon: 'search' as const,
                    separator: commands.length > 0,
                    run: () => this.store.ui.open('disco', { acc: this.acc, jid: g.jid }),
                },
            ],
        });
    }
}

/** A linked gateway's line: its own status text where it says more than "linked". */
function linkedLine(g: Gateway): string {
    const status = g.status.trim();
    return status && !/^linked$/i.test(status) ? status : t('Linked');
}

/** The icon of a gateway command in a row's "…", by what it does. */
function commandIcon(node: string): 'lockOpen' | 'lock' | 'wrench' {
    switch (node) {
        case 'unlock':
            return 'lockOpen';
        case 'lock':
            return 'lock';
        default:
            return 'wrench';
    }
}

function domainOf(acc: string): string {
    const at = acc.indexOf('@');
    return at < 0 ? acc : acc.slice(at + 1);
}

registerSheet('networks', (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-networks-sheet .store=${store} .acc=${acc}></aim-networks-sheet>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-networks-sheet': AimNetworksSheet;
    }
}
