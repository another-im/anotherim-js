import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { DiscoInfo, DiscoItem } from '../../protocol/generated/api.js';
import { COMMANDS_NS, gatewayIcon, gateways, isGateway, networkName, serviceOf, type Gateway, type Service } from '../../state/gateways.js';
import { unregister } from '../../state/gateway-register.js';
import { LINK_NODE, UNLINK_NODE, needsLink } from '../../state/gateways.js';
import { listCommands, type AdhocItem } from '../../state/adhoc.js';
import type { JsonValue } from '../../protocol/frames.js';
import { errorText } from '../../state/observable.js';
import { reason } from '../../state/reason.js';
import { modules } from '../../build-config.js';
import { sharedStyles } from '../shared-styles.js';
import { actionRow, card, chevron, noteRow, settingsStyles } from '../settings-rows.js';
import { telegramHandler } from '../../state/telegram-handler.js';
import { telegramLinked } from '../../state/telegram-linked.js';
import { telegramLinksRow } from '../telegram-links-row.js';
import { searchField, searchFieldStyles } from '../list-row.js';
import { icon } from '../icon.js';
import { registerDialog } from './registry.js';
import { t } from '../../i18n/index.js';
import '../command-sheet.js';
import './gateway-register.js';
import { sheetBack } from '../sheet.js';

/** One entity on the way down: the JID, the node, and the name its parent listed it by. */
export interface DiscoPlace {
    jid: string;
    node: string;
    name: string;
}

/** An identity as libtacky gives it (`DiscoInfo.identities`), in words: "category/type", and the name when there is one. */
export function identityText(id: Record<string, unknown>): { kind: string; name: string } {
    return { kind: `${String(id.category ?? '')}/${String(id.type ?? '')}`, name: String(id.name ?? '') };
}

/**
 * What an identity (XEP-0030's registry of categories and types) is, in
 * words a person reads: "Chat server" for server/im, "Matrix transport" for
 * gateway/matrix; '' for one we have no words for, which then shows as it is.
 */
export function identityWords(category: string, type: string): string {
    switch (category) {
        case 'server':
            return type === 'im' ? t('Chat server') : '';
        case 'pubsub':
            return type === 'pep' ? t('Personal publishing') : type === 'service' ? t('Publishing service') : '';
        case 'conference':
            return t('Group chats');
        case 'proxy':
            return type === 'bytestreams' ? t('File transfer proxy') : '';
        case 'store':
            return type === 'file' ? t('File upload') : '';
        case 'gateway':
            return t('{network} transport', { network: networkName(type) });
        case 'directory':
            return type === 'user' ? t('People directory') : type === 'chatroom' ? t('Chatroom directory') : '';
        case 'client':
            return t('Chat app');
        case 'account':
            return t('Account');
        default:
            return '';
    }
}

/** What a service the domain lists is, by the first of its identities we have words for, else (`raw`) its first one as it is. */
export function serviceWords(s: Service, raw = true): string {
    const ids = s.identities.length ? s.identities : [{ category: s.category, type: s.type, name: s.name }];
    for (const id of ids) {
        const words = identityWords(id.category, id.type);
        if (words) return words;
    }
    const first = ids[0];
    return raw && first && (first.category || first.type) ? `${first.category}/${first.type}` : '';
}

/**
 * The entity's identities in one short line: each in words with the name
 * it gives itself after a dot ("Chat server · ejabberd"), the raw
 * category/type where we have no words. Connection info says the rest.
 */
export function identityLine(identities: ReadonlyArray<Record<string, unknown>>): string {
    return identities
        .map((id) => {
            const { kind, name } = identityText(id);
            const words = identityWords(String(id.category ?? ''), String(id.type ?? ''));
            if (!words) return name ? `${name} (${kind})` : kind;
            return name && !words.toLowerCase().includes(name.toLowerCase()) ? `${words} · ${name}` : words;
        })
        .join(', ');
}

/**
 * An item that is a node of the entity itself rather than another entity:
 * the same JID as the level, with a node (ejabberd's API Commands,
 * Announcements, Configuration, Statistics; XEP-0050's commands node).
 * They are the entity's own administration and commands, kept behind
 * Commands -- except on a publishing service, whose nodes are what it
 * holds, and below the entity's root, where the user went looking for them.
 */
export function isOwnNode(item: Pick<DiscoItem, 'jid' | 'node'>, here: DiscoPlace, identities: ReadonlyArray<Record<string, unknown>>): boolean {
    if (!item.node || here.node) return false;
    if (String(item.jid).toLowerCase() !== here.jid.toLowerCase()) return false;
    return !identities.some((id) => String(id.category ?? '') === 'pubsub');
}

/** Lower case with the marks taken off and compatibility forms folded, so "ё" finds "е", "Tõnu" "tonu", "Ｔ" "t". */
export function foldText(text: string): string {
    return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Whether an item's name or address (or any of `more`) holds the filter's words; an empty filter keeps all. */
export function itemMatches(item: Pick<DiscoItem, 'jid' | 'name'>, filter: string, ...more: string[]): boolean {
    const q = foldText(filter.trim());
    if (!q) return true;
    return [item.name ?? '', String(item.jid ?? ''), ...more].some((f) => !!f && foldText(f).includes(q));
}

/** A level lists more items than this before it gets a filter field over them. */
export const FILTER_FROM = 8;

/** How a transport stands with this account, for its row. */
export type NetworkStanding = 'unlinked' | 'linked' | 'server';

/**
 * Whether the account is linked to the gateway. One that registers
 * (jabber:iq:register, XEP-0100 4.1) is `linked` while its registration
 * says <registered/> (XEP-0100 4.2) and `unlinked` while it does not
 * (`needsLink`); one that lists a link command instead (`linkNodes`), by its
 * presence, offline to us until linked. One with neither needs no linking --
 * mod_matrix_gw, the telephone -- and is reached `server`, through the
 * account's own server.
 */
export function standing(g: Gateway): NetworkStanding {
    if (!g.registers && !g.linkNodes?.length) return 'server';
    return needsLink(g) ? 'unlinked' : 'linked';
}

/** A linked gateway's line: its own status text where it says more than "linked". */
function linkedLine(g: Gateway): string {
    const status = g.status.trim();
    return status && !/^linked$/i.test(status) ? status : t('Linked');
}

/** An address to query: a domain, with a local part and a resource or not; no spaces. */
const JID = /^(?:[^@\s/]+@)?[^@\s/.][^@\s/]*(?:\/\S+)?$/;

/**
 * Service discovery (XEP-0030), from the account menu's More: the account's
 * server first, then whatever entry is tapped, a level down at a time, Back
 * going up. Each level is one `disco info` (identities and features) and one
 * `disco items` (libtacky follows a paged listing to its end), both answered
 * for any JID and node.
 *
 * A level reads, top to bottom:
 *
 * The address queried and its node, in fields: the server at first, the
 * item's JID (and node) once one is tapped; Go (or Enter) asks whatever was
 * typed, and a bad address or a query that fails says so in one line, the
 * level shown staying. The identity in one short line ("Chat server ·
 * ejabberd", `identityLine`) with Features (n) beside it, folded. On the
 * server's own level, Gateways to external networks: each gateway
 * (identity category `gateway`, XEP-0100) with its network's icon and how
 * the account stands with it -- Not linked with Link… (XEP-0077
 * registration with it, gateway-register.ts; its `register` command only
 * where it does not register), linked with Unlink… (<remove/>, or its
 * `unregister`), Through your server for one that links neither way --
 * and a chevron in. Then the Services (Items below the server), each by what it
 * is in words ("Group chats", "File upload"; `identityWords`) over its
 * address, a level down each. The entity's own nodes (`isOwnNode`) and its
 * XEP-0050 commands are not listed there: Commands, in the bar at the
 * bottom, opens them as a page of this window (its back arrow, Esc and the
 * Android back gesture return), greyed with the reason when there are none.
 *
 * Over a long list of items (more than FILTER_FROM: a gateway's chats),
 * a filter by name and address, on what is listed (`itemMatches`).
 *
 * Opened with `section: 'gateways'` (Add contact's way to link Telegram),
 * the gateways are scrolled into view once listed.
 */
@customElement('aim-disco-browser')
export class AimDiscoBrowser extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        searchFieldStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-body: var(--background);
            }

            .where {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                margin-bottom: 8px;
            }

            form.where input {
                flex: 1 1 auto;
                min-width: 0;
                padding: 7px 10px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            form.where input.node {
                flex: 0 1 30%;
            }

            .here {
                display: block;
                margin: 0 0 4px;
                overflow-wrap: anywhere;
            }

            .go-error {
                margin: 0 0 8px;
            }

            .identity {
                display: flex;
                flex-wrap: wrap;
                align-items: baseline;
                gap: 2px 10px;
                margin: 0 0 12px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .identity .who {
                overflow-wrap: anywhere;
            }

            .identity .features-toggle {
                padding: 0;
                color: var(--accent);
                font-size: inherit;
            }

            ul.ns {
                margin: -4px 0 12px;
                padding: 0;
                list-style: none;
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
                color: var(--text-dim);
                overflow-wrap: anywhere;
                user-select: text;
                -webkit-user-select: text;
            }

            ul.ns li + li {
                margin-top: 4px;
            }

            .intro {
                margin: 0 0 12px;
            }

            /* The items' filter, over their list: the glass inside, the count and the cross at its end. */
            .filter {
                margin: 0 0 8px;
            }

            .filter input {
                height: 34px;
                padding: 0 10px 0 30px;
                border: var(--hairline-width) solid var(--hairline);
                border-radius: var(--radius-control);
                background-color: var(--field);
                color: var(--text-primary);
                font: inherit;
            }

            .filter.active input {
                padding-right: 112px;
            }

            .filter .count {
                position: absolute;
                right: 36px;
                color: var(--text-dim);
                font-size: var(--font-size-small);
                pointer-events: none;
            }

            .filter .clear {
                position: absolute;
                right: 2px;
                width: 30px;
                height: 30px;
            }

            .row.item .title {
                overflow-wrap: anywhere;
            }

            .row.gateway {
                gap: 8px;
                padding: 0 8px 0 0;
            }

            /* Its name first: the button goes under it where there is no room beside it. */
            .row.gateway {
                flex-wrap: wrap;
            }

            .row.gateway .link,
            .row.gateway .unlink {
                margin-inline-start: auto;
            }

            .row.gateway .look {
                flex: 1 1 9em;
                min-width: 0;
                display: flex;
                align-items: center;
                gap: 12px;
                align-self: stretch;
                padding: 12px 0 12px 16px;
                text-align: left;
                color: inherit;
            }

            .row.gateway .look > .icon {
                flex: none;
                color: var(--text-dim);
            }

            .row.gateway .sub.tone-good {
                color: var(--positive, var(--text-dim));
            }

            .row.gateway .btn {
                flex: none;
            }

            .row.gateway .in {
                flex: none;
                color: var(--text-dim);
            }

            .spacer {
                flex: 1;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** Where the browser starts: the account's server unless told. */
    @property({ type: String }) jid = '';
    /** `gateways`: scroll the gateways into view once they are listed. */
    @property({ type: String }) section = '';
    /** The sheet's id in the stack, under which a step back leaves the Commands page first (`Ui.onBack`). */
    @property({ type: Number }) sheetId = 0;
    /** Beside the chat rather than over it (`ctx.mode` 'attached'): its sheet is drawn inline. */
    @property({ type: Boolean, reflect: true }) inline = false;

    /** The way down; the last is the entity shown. */
    @state() private path: DiscoPlace[] = [];
    @state() private info: DiscoInfo | null = null;
    @state() private items: DiscoItem[] | null = null;
    @state() private failed = '';
    @state() private showFeatures = false;
    /** The words in the items' filter; a new level starts without. */
    @state() private filter = '';
    /** The entity's commands once listed; null while asking, or when it advertises none. */
    @state() private commands: AdhocItem[] | null = null;
    @state() private commandsAsking = false;
    @state() private commandsFailed = '';
    /** The Commands page is up, over the level. */
    @state() private commandsPage = false;
    /** The address and node in the field, to query on Go. */
    @state() private target = '';
    @state() private targetNode = '';
    /** Why the address typed was not shown: not an address, or its query failed. */
    @state() private goError = '';
    @state() private going = false;
    /** The domain's services by lower-cased JID (`search services`), to say what the server's items are. */
    @state() private services = new Map<string, Service>();
    /** The domain's services have been heard once, so no gateway means none. */
    @state() private servicesKnown = false;
    @state() private rev = 0;

    #gen = 0;
    #off: Array<() => void> = [];
    #scrolled = false;

    override connectedCallback() {
        super.connectedCallback();
        const jid = this.jid || this.domain;
        this.path = [{ jid, node: '', name: '' }];
        if (modules.transports) this.#off.push(gateways(this.store).subscribe(() => this.rev++), telegramHandler(this.store).subscribe(() => this.rev++));
        if (this.sheetId) this.#off.push(this.store.ui.onBack(this.sheetId, () => this.#leavePage()));
        void this.#load();
        void this.#loadServices();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        for (const off of this.#off.splice(0)) off();
    }

    /** The account's domain, the level `search services` describes. */
    get domain(): string {
        return this.acc.slice(this.acc.indexOf('@') + 1);
    }

    /** Asked afresh: a gateway linked or unlinked elsewhere shows as it stands now. */
    async #loadServices() {
        try {
            const v = await this.store.backend.request<JsonValue>('search', 'services', { acc: this.acc, refresh: 1 });
            const list = Array.isArray(v) ? v : [];
            const map = new Map<string, Service>();
            for (const s of list.map(serviceOf)) if (s.jid) map.set(s.jid.toLowerCase(), s);
            this.services = map;
            if (modules.transports) gateways(this.store).apply(this.acc, list);
        } catch {
            // Without them the server's items show as the server lists them.
        }
        this.servicesKnown = true;
    }

    /** Where the browser is now, for tests. */
    get here(): DiscoPlace {
        return this.path[this.path.length - 1]!;
    }

    /** The server's own level: where the gateways and the services are. */
    get #top(): boolean {
        const here = this.here;
        return !here.node && here.jid.toLowerCase() === this.domain.toLowerCase();
    }

    /** Show the level at the end of the path, asking it afresh. */
    async #load() {
        const gen = ++this.#gen;
        const { jid, node } = this.here;
        this.#reset();
        const r = await this.#query(jid, node);
        if (gen !== this.#gen) return;
        this.#show(r, gen);
    }

    /** The field shows where the browser is; the level's state starts over. */
    #reset() {
        this.target = this.here.jid;
        this.targetNode = this.here.node;
        this.goError = '';
        this.info = null;
        this.items = null;
        this.failed = '';
        this.showFeatures = false;
        this.filter = '';
        this.commands = null;
        this.commandsAsking = false;
        this.commandsFailed = '';
        this.commandsPage = false;
    }

    /** One `disco info` and one `disco items`; `failed` when neither answered. */
    async #query(jid: string, node: string): Promise<{ info: DiscoInfo; items: DiscoItem[]; failed: string }> {
        const args = node ? { acc: this.acc, jid, node } : { acc: this.acc, jid };
        const [info, items] = await Promise.allSettled([
            this.store.backend.request<DiscoInfo>('disco', 'info', args),
            this.store.backend.request<DiscoItem[]>('disco', 'items', args),
        ]);
        return {
            info: info.status === 'fulfilled' && info.value ? info.value : { identities: [], features: [], forms: [] },
            items: items.status === 'fulfilled' && Array.isArray(items.value) ? items.value : [],
            failed: info.status === 'rejected' && items.status === 'rejected' ? errorText(info.reason) || t('It did not answer.') : '',
        };
    }

    /** A level's answers on screen, then its commands when it advertises them. */
    async #show(r: { info: DiscoInfo; items: DiscoItem[]; failed: string }, gen: number) {
        this.info = r.info;
        this.items = r.items;
        this.failed = r.failed;
        if (!(this.info.features ?? []).includes(COMMANDS_NS)) return;
        this.commandsAsking = true;
        try {
            const commands = await listCommands(this.store.backend, this.acc, this.here.jid);
            if (gen !== this.#gen) return;
            this.commands = commands;
        } catch (err) {
            if (gen !== this.#gen) return;
            this.commandsFailed = errorText(err) || t('It did not answer.');
        }
        this.commandsAsking = false;
    }

    /**
     * Go: the address (and node) typed, asked before anything moves, so a
     * bad one or one that does not answer leaves the level shown and says so
     * in one line. Asked, it is a level down from here, Back returning.
     */
    #go = async (e: Event) => {
        e.preventDefault();
        const jid = this.target.trim();
        const node = this.targetNode.trim();
        if (!JID.test(jid)) {
            this.goError = t('That is not an address.');
            return;
        }
        const gen = ++this.#gen;
        this.goError = '';
        this.going = true;
        const r = await this.#query(jid, node);
        if (gen !== this.#gen) return;
        this.going = false;
        if (r.failed) {
            this.goError = t('{jid} did not answer: {reason}', { jid, reason: r.failed });
            return;
        }
        const here = this.here;
        const place = { jid, node, name: '' };
        this.path = here.jid === jid && here.node === node ? [...this.path.slice(0, -1), place] : [...this.path, place];
        this.#reset();
        void this.#show(r, gen);
    };

    #run(cmd: AdhocItem) {
        const here = this.here;
        this.store.ui.open('adhoc', {
            acc: this.acc,
            jid: here.jid,
            name: here.name || here.jid,
            node: cmd.node,
            target: cmd.jid,
            commandName: cmd.name,
        });
    }

    #open(item: Pick<DiscoItem, 'jid' | 'node' | 'name'>) {
        this.path = [...this.path, { jid: String(item.jid), node: item.node ?? '', name: item.name ?? '' }];
        void this.#load();
    }

    /** Back: off the Commands page first, else a level up. */
    #back() {
        if (this.#leavePage()) return;
        if (this.path.length < 2) return;
        this.path = this.path.slice(0, -1);
        void this.#load();
    }

    /** Esc and the back gesture leave the Commands page before the sheet. */
    #leavePage(): boolean {
        if (!this.commandsPage) return false;
        this.commandsPage = false;
        return true;
    }

    /** The entity's own nodes on this level (`isOwnNode`), shown under Commands. */
    get #nodes(): DiscoItem[] {
        const ids = (this.info?.identities ?? []) as Array<Record<string, unknown>>;
        return (this.items ?? []).filter((i) => isOwnNode(i, this.here, ids));
    }

    /** The gateways the server's level shows, once the domain was heard. */
    get #gateways(): Gateway[] {
        if (!modules.transports || !this.#top || !this.servicesKnown) return [];
        void this.rev;
        return gateways(this.store).list(this.acc);
    }

    /** Why Commands is greyed: '' when it is not. */
    get #noCommands(): string {
        if (this.failed || !this.info) return t('Nothing has answered yet.');
        if (this.#nodes.length) return '';
        const advertised = (this.info.features ?? []).includes(COMMANDS_NS);
        if (!advertised || (this.commands && !this.commands.length)) return t('{jid} offers no commands.', { jid: this.here.jid });
        return '';
    }

    override updated() {
        if (this.section !== 'gateways' || this.#scrolled) return;
        const at = this.renderRoot.querySelector<HTMLElement>('.card.gateways');
        if (!at) return;
        this.#scrolled = true;
        at.scrollIntoView?.({ block: 'start' });
        at.querySelector<HTMLElement>('.row.gateway .btn, .row.gateway .look')?.focus({ preventScroll: true });
    }

    override render() {
        const page = this.commandsPage;
        return html`<aim-sheet data-sheet="disco" ?inline=${this.inline} ?take-focus=${this.inline} heading=${page ? t('Commands') : t('Service discovery')}>
            ${page || this.path.length > 1
                ? sheetBack(() => this.#back())
                : nothing}
            ${page ? this.#commandsPage() : this.#level()}
        </aim-sheet>`;
    }

    #level() {
        const here = this.here;
        const reason = this.#noCommands;
        return html`<p class="caption intro">${t('What your server offers.')}</p>
            <form class="where" @submit=${this.#go}>
                <input
                    class="target"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    aria-label=${t('Address')}
                    .value=${this.target}
                    @input=${(e: Event) => (this.target = (e.target as HTMLInputElement).value)}
                />
                <input
                    class="node"
                    type="text"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder=${t('Node')}
                    aria-label=${t('Node')}
                    .value=${this.targetNode}
                    @input=${(e: Event) => (this.targetNode = (e.target as HTMLInputElement).value)}
                />
                <button type="submit" class="btn go" ?disabled=${this.going || !this.target.trim()}>${t('Go')}</button>
            </form>
            ${this.goError ? html`<p class="error go-error" role="alert">${this.goError}</p>` : nothing}
            ${here.name ? html`<strong class="here">${here.name}</strong>` : nothing} ${this.#identity()}
            <div class="settings">${this.#body()}</div>
            <span slot="actions" class="commands-slot" title=${reason || nothing}>
                <button type="button" class="btn btn--quiet commands-open" ?disabled=${!!reason} @click=${() => (this.commandsPage = true)}>
                    ${t('Commands')}
                </button>
            </span>
            <span slot="actions" class="spacer"></span>`;
    }

    /** The identity in one line, Features (n) beside it, unfolding the namespaces under it. */
    #identity() {
        const info = this.info;
        if (!info || this.failed) return nothing;
        const ids = (info.identities ?? []) as Array<Record<string, unknown>>;
        const features = [...(info.features ?? [])];
        return html`<p class="identity" title=${ids.map((id) => identityText(id).kind).join(', ') || nothing}>
                <span class="who">${ids.length ? identityLine(ids) : t('No identity given.')}</span>
                ${features.length
                    ? html`<button
                          type="button"
                          class="features-toggle"
                          aria-expanded=${this.showFeatures ? 'true' : 'false'}
                          aria-controls="disco-features"
                          @click=${() => (this.showFeatures = !this.showFeatures)}
                      >
                          ${t('Features ({n})', { n: features.length })}
                      </button>`
                    : nothing}
            </p>
            ${this.showFeatures ? html`<ul class="ns" id="disco-features">${features.map((f) => html`<li>${f}</li>`)}</ul>` : nothing}`;
    }

    #body() {
        if (this.failed) return noteRow(this.failed, { cls: 'failed', error: true });
        const items = this.items;
        if (!this.info || !items) return html`<p class="dim loading">${t('Reading…')}</p>`;
        const list = this.#gateways;
        return html`${list.length ? this.#gatewayCard(list) : nothing}${this.#items(items, list)}`;
    }

    /** Gateways to external networks (XEP-0100), each with how the account stands with it. */
    #gatewayCard(list: Gateway[]) {
        return card(
            {
                title: t('Gateways to external networks'),
                desc: t('Link an account on another network to chat with its people from here.'),
                cls: 'gateways',
            },
            list.flatMap((g) => [this.#gateway(g), telegramLinked(this.store).has(this.acc, g.jid) ? telegramLinksRow(this.store) : nothing]),
        );
    }

    #gateway(g: Gateway) {
        const network = networkName(g.kind);
        const title = g.name && g.name !== network ? t('{name} ({network})', { name: g.name, network }) : network;
        const s = standing(g);
        const line = s === 'unlinked' ? t('Not linked') : s === 'server' ? t('Through your server') : linkedLine(g);
        const tone = s === 'linked' ? 'tone-good' : '';
        const look = () => this.#open({ jid: g.jid, node: '', name: g.name || network });
        return html`<div class="row gateway" data-kind=${g.kind} data-jid=${g.jid} data-standing=${s}>
            <button type="button" class="look" @click=${look}>
                <span class="icon">${icon(gatewayIcon(g.kind), 22)}</span>
                <span class="text">
                    <span class="title">${title}</span>
                    <span class="sub standing ${tone}">${line}</span>
                </span>
            </button>
            ${s === 'unlinked' ? html`<button type="button" class="btn link" @click=${() => this.#link(g)}>${t('Link…')}</button>` : nothing}
            ${s === 'linked' ? html`<button type="button" class="btn btn--quiet unlink" @click=${() => void this.#unlink(g)}>${t('Unlink…')}</button>` : nothing}
            <button type="button" class="tool in" title=${t('Look inside')} aria-label=${t('{network}: look inside', { network: title })} @click=${look}>
                ${chevron()}
            </button>
        </div>`;
    }

    /**
     * Link…: registration with the gateway (XEP-0077, XEP-0100 4.1) in its
     * own sheet over this one; a gateway that does not register is linked
     * by its ad-hoc `register` command, the fallback.
     */
    #link(g: Gateway) {
        const name = g.name || networkName(g.kind);
        if (g.registers) this.store.ui.open('gateway-register', { acc: this.acc, jid: g.jid, name });
        else this.store.ui.open('adhoc', { acc: this.acc, jid: g.jid, name, node: LINK_NODE });
    }

    /**
     * Unlink…: asked first, then XEP-0077's <remove/>, after which libtacky
     * takes the gateway and its contacts out of the roster (XEP-0100 4.3);
     * the ad-hoc `unregister` for one that does not register.
     */
    async #unlink(g: Gateway) {
        const name = g.name || networkName(g.kind);
        if (!g.registers) {
            this.store.ui.open('adhoc', { acc: this.acc, jid: g.jid, name, node: UNLINK_NODE });
            return;
        }
        const ok = await this.store.ui.confirm({
            title: t('Unlink {network}?', { network: name }),
            text: t('The gateway forgets your {network} account and its contacts leave your list. Chats stay.', { network: name }),
            confirm: t('Unlink'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        try {
            await unregister(this.store.backend, this.acc, g.jid);
            gateways(this.store).setRegistered(this.acc, g.jid, false);
            telegramLinked(this.store).unlinked(this.acc, g.jid);
        } catch (err) {
            this.store.ui.toast(t('Could not unlink {network}: {reason}', { network: name, reason: reason(err) }), 5000);
        }
    }

    /**
     * A level down each. On the server's own level these are its services
     * (the gateways above them left out), each by what it is in words over
     * its address; deeper, by the name the parent gave. The entity's own
     * nodes are Commands'.
     */
    #items(items: DiscoItem[], gws: Gateway[]) {
        const top = this.#top;
        const ids = (this.info?.identities ?? []) as Array<Record<string, unknown>>;
        const skip = new Set(gws.map((g) => g.jid.toLowerCase()));
        const shown = items.filter((i) => !isOwnNode(i, this.here, ids) && !(top && !i.node && skip.has(String(i.jid).toLowerCase())));
        if (!shown.length && gws.length) return nothing;
        const serviceAt = (item: DiscoItem) => (top && !item.node ? this.services.get(String(item.jid).toLowerCase()) : undefined);
        const filtering = shown.length > FILTER_FROM;
        const q = filtering ? this.filter : '';
        const matched = q.trim()
            ? shown.filter((item) => {
                  const s = serviceAt(item);
                  return itemMatches(item, q, ...(s ? [s.name, serviceWords(s, false)] : []));
              })
            : shown;
        const list = card(
            { title: top ? t('Services') : t('Items'), cls: 'items' },
            matched.length
                ? matched.map((item) => {
                      const jid = String(item.jid);
                      const service = serviceAt(item);
                      if (service) {
                          const words = serviceWords(service, false);
                          const name = item.name || service.name;
                          const title = words || name || jid;
                          const extra = name && !title.toLowerCase().includes(name.toLowerCase()) ? name : '';
                          return actionRow({
                              title,
                              subtitle: [jid, extra].filter(Boolean).join(' · '),
                              cls: `item${isGateway(service) ? ' gateway-item' : ''}`,
                              onClick: () => this.#open(item),
                          });
                      }
                      return actionRow({
                          title: item.name || jid,
                          subtitle: item.name ? (item.node ? `${jid} · ${item.node}` : jid) : item.node || undefined,
                          cls: 'item',
                          onClick: () => this.#open(item),
                      });
                  })
                : [q.trim() ? noteRow(t('Nothing matches.'), { cls: 'no-match' }) : noteRow(t('None.'), { cls: 'no-items' })],
        );
        return filtering ? html`${this.#filterField(matched.length, shown.length)}${list}` : list;
    }

    /**
     * The items' filter: by name and address as it is typed, over what was
     * listed (nothing asked again); "n of total" and a cross while it holds
     * words. Esc empties it first, then is the sheet's.
     */
    #filterField(n: number, total: number) {
        const active = !!this.filter.trim();
        return searchField({
            id: 'disco-filter',
            cls: `filter${active ? ' active' : ''}`,
            value: this.filter,
            label: t('Filter'),
            placeholder: t('Filter by name or address'),
            onInput: (q) => (this.filter = q),
            escClears: true,
            after: this.filter
                ? html`${active ? html`<span class="count" aria-live="polite">${t('{n} of {total}', { n, total })}</span>` : nothing}<button
                          type="button"
                          class="tool clear"
                          title=${t('Clear')}
                          aria-label=${t('Clear')}
                          @click=${(e: Event) => {
                              this.filter = '';
                              ((e.currentTarget as HTMLElement).parentElement?.querySelector('input') as HTMLInputElement | null)?.focus();
                          }}
                      >
                          ${icon('close', 14)}
                      </button>`
                : nothing,
        });
    }

    /**
     * The Commands page: the entity's XEP-0050 commands, each run in the
     * command sheet straight into it, then its own nodes, each a level down.
     */
    #commandsPage() {
        const here = this.here;
        const list = this.commands ?? [];
        const nodes = this.#nodes;
        const advertised = (this.info?.features ?? []).includes(COMMANDS_NS);
        return html`<p class="caption intro where-commands">${here.name ? `${here.name} · ${here.jid}` : here.jid}</p>
            <div class="settings">
                ${advertised
                    ? card({ title: t('Commands'), cls: 'commands' }, [
                          this.commandsAsking ? noteRow(t('Asking…'), { cls: 'commands-asking' }) : nothing,
                          this.commandsFailed
                              ? noteRow(t('Its commands could not be listed: {reason}', { reason: this.commandsFailed }), {
                                    cls: 'commands-failed',
                                    error: true,
                                })
                              : nothing,
                          this.commands && !list.length ? noteRow(t('None.'), { cls: 'no-commands' }) : nothing,
                          ...list.map((cmd) => actionRow({ title: cmd.name, cls: 'command', onClick: () => this.#run(cmd) })),
                      ])
                    : nothing}
                ${nodes.length
                    ? card(
                          { title: t('Nodes'), cls: 'nodes' },
                          nodes.map((item) =>
                              actionRow({
                                  title: item.name || item.node,
                                  subtitle: item.name ? item.node : undefined,
                                  cls: 'node-item',
                                  onClick: () => this.#open(item),
                              }),
                          ),
                      )
                    : nothing}
            </div>`;
    }
}

registerDialog(
    'disco',
    { surfaces: ['modal', 'attached'], width: '640px', columnWidth: 380 },
    (props, { store, id, mode }) =>
        html`<aim-disco-browser
            ?inline=${mode === 'attached'}
            .store=${store}
            .acc=${String(props.acc ?? store.state.activeAccount)}
            .jid=${String(props.jid ?? '')}
            .section=${String(props.section ?? '')}
            .sheetId=${id}
        ></aim-disco-browser>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-disco-browser': AimDiscoBrowser;
    }
}
