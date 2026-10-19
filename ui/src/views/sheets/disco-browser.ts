import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { DiscoInfo, DiscoItem } from '../../protocol/generated/api.js';
import { COMMANDS_NS, networkName, serviceOf, type Service } from '../../state/gateways.js';
import { listCommands, type AdhocItem } from '../../state/adhoc.js';
import type { JsonValue } from '../../protocol/frames.js';
import { errorText } from '../../state/observable.js';
import { sharedStyles } from '../shared-styles.js';
import { actionRow, blockRow, card, infoRow, noteRow, settingsStyles } from '../settings-rows.js';
import { icon } from '../icon.js';
import { registerSheet } from './registry.js';
import { t, tn } from '../../i18n/index.js';
import '../sheet.js';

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
 * words a person reads: "Chat server" for server/im, "Gateway to Matrix" for
 * gateway/matrix; '' for one we have no words for, which then shows as it is.
 */
export function identityWords(category: string, type: string): string {
    switch (category) {
        case 'server':
            return type === 'im' ? t('Chat server') : '';
        case 'pubsub':
            return type === 'pep' ? t('Personal publishing') : type === 'service' ? t('Publishing service') : '';
        case 'conference':
            return t('Chatrooms');
        case 'proxy':
            return type === 'bytestreams' ? t('File transfer proxy') : '';
        case 'store':
            return type === 'file' ? t('File upload') : '';
        case 'gateway':
            // networkName says "Telephone" for sip, which reads oddly after "Gateway to".
            return type === 'sip' ? t('Telephone gateway') : t('Gateway to {network}', { network: networkName(type) });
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

/** What a service the domain lists is, by the first of its identities we have words for, else its first one as it is. */
export function serviceWords(s: Service): string {
    const ids = s.identities.length ? s.identities : [{ category: s.category, type: s.type, name: s.name }];
    for (const id of ids) {
        const words = identityWords(id.category, id.type);
        if (words) return words;
    }
    const first = ids[0];
    return first && (first.category || first.type) ? `${first.category}/${first.type}` : '';
}

/** Commands shown before the rest fold away: the server lists a couple of hundred. */
const COMMANDS_SHOWN = 8;

/**
 * Service discovery (XEP-0030), from the account menu's More: the account's
 * server first, then whatever entry is tapped, a level down at a time, Back
 * going up. Each level is one `disco info` (identities and features) and one
 * `disco items` (libtacky follows a paged listing to its end), both answered
 * for any JID and node.
 *
 * It also holds the ad-hoc commands (XEP-0050) that used to be a menu entry
 * of their own (the user, 2026-10-19: "Server commands should run into
 * service discovery as it does similar or same thing. Please add few
 * information for that window because now it's not obvious what it is."). So
 * the sheet opens with two sentences on what it is, and each level reads:
 *
 * Identity, in words ("Chat server", "Gateway to Matrix"; `identityWords`),
 * the raw category/type beside it and the software's name under it. Items,
 * a level down each; on the server's own level the domain's services as
 * `search services` already knows them, so an entry says what it is
 * ("conference.another.im", "Chatrooms") without a request of its own --
 * deeper levels show the JID and name the parent gave. Commands, when the
 * entity advertises http://jabber.org/protocol/commands: its `adhoc list`
 * by name, the first few with the rest behind "Show all", each opening the
 * command sheet straight into that command. Features last, folded, as the
 * namespaces the entity says it speaks.
 */
@customElement('aim-disco-browser')
export class AimDiscoBrowser extends LitElement {
    static override styles = [
        sharedStyles,
        settingsStyles,
        css`
            :host {
                display: contents;
            }

            aim-sheet {
                --sheet-width: 640px;
                --sheet-body: var(--background);
            }

            .where {
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
                margin-bottom: 12px;
            }

            .where .jid {
                flex: 1 1 auto;
                min-width: 0;
                display: grid;
                overflow-wrap: anywhere;
            }

            .where .node {
                font-size: var(--font-size-small);
                color: var(--text-dim);
                font-family: var(--font-mono, monospace);
            }

            ul.ns {
                margin: 0;
                padding: 0;
                list-style: none;
                font-family: var(--font-mono, monospace);
                font-size: var(--font-size-small);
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

            .row.item .title {
                overflow-wrap: anywhere;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** Where the browser starts: the account's server unless told. */
    @property({ type: String }) jid = '';

    /** The way down; the last is the entity shown. */
    @state() private path: DiscoPlace[] = [];
    @state() private info: DiscoInfo | null = null;
    @state() private items: DiscoItem[] | null = null;
    @state() private failed = '';
    @state() private showFeatures = false;
    /** The entity's commands once listed; null while asking, or when it advertises none. */
    @state() private commands: AdhocItem[] | null = null;
    @state() private commandsAsking = false;
    @state() private commandsFailed = '';
    @state() private showAllCommands = false;
    /** The domain's services by lower-cased JID (`search services`), to say what the server's items are. */
    @state() private services = new Map<string, Service>();

    #gen = 0;

    override connectedCallback() {
        super.connectedCallback();
        const jid = this.jid || this.domain;
        this.path = [{ jid, node: '', name: '' }];
        void this.#load();
        void this.#loadServices();
    }

    /** The account's domain, the level `search services` describes. */
    get domain(): string {
        return this.acc.slice(this.acc.indexOf('@') + 1);
    }

    async #loadServices() {
        try {
            const v = await this.store.backend.request<JsonValue>('search', 'services', { acc: this.acc });
            const map = new Map<string, Service>();
            for (const s of (Array.isArray(v) ? v : []).map(serviceOf)) if (s.jid) map.set(s.jid.toLowerCase(), s);
            this.services = map;
        } catch {
            // Without them the server's items show as the server lists them.
        }
    }

    /** Where the browser is now, for tests. */
    get here(): DiscoPlace {
        return this.path[this.path.length - 1]!;
    }

    async #load() {
        const gen = ++this.#gen;
        const { jid, node } = this.here;
        this.info = null;
        this.items = null;
        this.failed = '';
        this.showFeatures = false;
        this.commands = null;
        this.commandsAsking = false;
        this.commandsFailed = '';
        this.showAllCommands = false;
        const args = node ? { acc: this.acc, jid, node } : { acc: this.acc, jid };
        const [info, items] = await Promise.allSettled([
            this.store.backend.request<DiscoInfo>('disco', 'info', args),
            this.store.backend.request<DiscoItem[]>('disco', 'items', args),
        ]);
        if (gen !== this.#gen) return;
        this.info = info.status === 'fulfilled' && info.value ? info.value : { identities: [], features: [], forms: [] };
        this.items = items.status === 'fulfilled' && Array.isArray(items.value) ? items.value : [];
        if (info.status === 'rejected' && items.status === 'rejected') this.failed = errorText(info.reason) || t('It did not answer.');
        if (!(this.info.features ?? []).includes(COMMANDS_NS)) return;
        this.commandsAsking = true;
        try {
            const commands = await listCommands(this.store.backend, this.acc, jid);
            if (gen !== this.#gen) return;
            this.commands = commands;
        } catch (err) {
            if (gen !== this.#gen) return;
            this.commandsFailed = errorText(err) || t('It did not answer.');
        }
        this.commandsAsking = false;
    }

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

    #open(item: DiscoItem) {
        this.path = [...this.path, { jid: String(item.jid), node: item.node ?? '', name: item.name ?? '' }];
        void this.#load();
    }

    #back() {
        if (this.path.length < 2) return;
        this.path = this.path.slice(0, -1);
        void this.#load();
    }

    override render() {
        const here = this.here;
        return html`<aim-sheet heading=${t('Service discovery')}>
            <p class="caption intro">
                ${t(
                    'Everything your server offers, and the services beside it: chatrooms, file upload, gateways to other networks, and what each one can do for you. Tap an entry to look inside.',
                )}
            </p>
            <div class="where">
                ${this.path.length > 1
                    ? html`<button type="button" class="tool back" title=${t('Back')} @click=${() => this.#back()}>
                          ${icon('arrowBack', 18)}<span class="sr-only">${t('Back')}</span>
                      </button>`
                    : nothing}
                <span class="jid">
                    <strong class="here">${here.name || here.jid}</strong>
                    ${here.name ? html`<span class="node">${here.jid}</span>` : nothing}
                    ${here.node ? html`<span class="node">${here.node}</span>` : nothing}
                </span>
            </div>
            <div class="settings">${this.#body()}</div>
        </aim-sheet>`;
    }

    #body() {
        if (this.failed) return noteRow(this.failed, { cls: 'failed', error: true });
        const info = this.info;
        const items = this.items;
        if (!info || !items) return html`<p class="dim loading">${t('Reading…')}</p>`;
        const features = [...(info.features ?? [])];
        return html`${card({ title: t('Identity'), cls: 'identities' }, [
                ...(info.identities ?? []).map((id) => {
                    const { kind, name } = identityText(id as Record<string, unknown>);
                    const r = id as Record<string, unknown>;
                    const words = identityWords(String(r.category ?? ''), String(r.type ?? ''));
                    return infoRow({
                        label: words || name || kind,
                        subtitle: words && name && name !== words ? name : undefined,
                        value: kind,
                        mono: true,
                        cls: 'identity',
                    });
                }),
                (info.identities ?? []).length ? nothing : noteRow(t('None.'), { cls: 'no-identity' }),
            ])}
            ${this.#items(items)}
            ${features.includes(COMMANDS_NS) ? this.#commands() : nothing}
            ${card({ title: t('Features'), desc: t('What it says it can do, by namespace.'), cls: 'features' }, [
                actionRow({
                    title: tn('{n} feature', '{n} features', features.length),
                    cls: 'features-toggle',
                    expanded: this.showFeatures,
                    controls: 'disco-features',
                    disabled: !features.length,
                    onClick: () => (this.showFeatures = !this.showFeatures),
                }),
                this.showFeatures ? blockRow(html`<ul class="ns" id="disco-features">${features.map((f) => html`<li>${f}</li>`)}</ul>`) : nothing,
            ])}`;
    }

    /** A level down each; on the server's own level, each says what it is, as the domain's services were described. */
    #items(items: DiscoItem[]) {
        const here = this.here;
        const top = !here.node && here.jid.toLowerCase() === this.domain.toLowerCase();
        return card(
            { title: t('Items'), cls: 'items' },
            items.length
                ? items.map((item) => {
                      const jid = String(item.jid);
                      const service = top && !item.node ? this.services.get(jid.toLowerCase()) : undefined;
                      if (service) {
                          const words = serviceWords(service);
                          const name = item.name || service.name;
                          const extra = name && !words.toLowerCase().includes(name.toLowerCase()) ? name : '';
                          return actionRow({
                              title: jid,
                              subtitle: [words, extra].filter(Boolean).join(' · ') || undefined,
                              cls: 'item',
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
                : [noteRow(t('None.'), { cls: 'no-items' })],
        );
    }

    /** The entity's commands, by name; tapping one runs it in the command sheet. */
    #commands() {
        const list = this.commands;
        const long = !!list && list.length > COMMANDS_SHOWN;
        const shown = list ? (long && !this.showAllCommands ? list.slice(0, COMMANDS_SHOWN) : list) : [];
        return card(
            {
                title: t('Commands'),
                desc: list?.length
                    ? tn('{n} command it runs when asked. Tap one to run it.', '{n} commands it runs when asked. Tap one to run it.', list.length)
                    : undefined,
                cls: 'commands',
            },
            [
                this.commandsAsking ? noteRow(t('Asking…'), { cls: 'commands-asking' }) : nothing,
                this.commandsFailed
                    ? noteRow(t('Its commands could not be listed: {reason}', { reason: this.commandsFailed }), { cls: 'commands-failed', error: true })
                    : nothing,
                list && !list.length ? noteRow(t('None.'), { cls: 'no-commands' }) : nothing,
                ...shown.map((cmd) => actionRow({ title: cmd.name, cls: 'command', onClick: () => this.#run(cmd) })),
                long
                    ? actionRow({
                          title: this.showAllCommands ? t('Show fewer') : t('Show all'),
                          cls: 'commands-toggle',
                          expanded: this.showAllCommands,
                          onClick: () => (this.showAllCommands = !this.showAllCommands),
                      })
                    : nothing,
            ],
        );
    }
}

registerSheet(
    'disco',
    (props, { store }) =>
        html`<aim-disco-browser .store=${store} .acc=${String(props.acc ?? store.state.activeAccount)} .jid=${String(props.jid ?? '')}></aim-disco-browser>`,
);

declare global {
    interface HTMLElementTagNameMap {
        'aim-disco-browser': AimDiscoBrowser;
    }
}
