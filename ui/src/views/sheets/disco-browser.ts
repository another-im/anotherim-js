import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { DiscoInfo, DiscoItem } from '../../protocol/generated/api.js';
import { COMMANDS_NS } from '../../state/gateways.js';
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
 * Service discovery (XEP-0030), from the account menu's More (the user,
 * 2026-10-12: "maybe we even need "More" burger dot menu like in Telegram,
 * whereas will go Connection info, Server commands, Service discovery"): the
 * account's server first, then whatever entry is tapped, a level down at a
 * time, Back going up. Each level is one `disco info` (identities and
 * features) and one `disco items` (libtacky follows a paged listing to its
 * end), both answered for any JID and node. An entry that offers ad-hoc
 * commands (XEP-0050) has "Commands…", which opens the command sheet on it.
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

    #gen = 0;

    override connectedCallback() {
        super.connectedCallback();
        const jid = this.jid || this.acc.slice(this.acc.indexOf('@') + 1);
        this.path = [{ jid, node: '', name: '' }];
        void this.#load();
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
        const args = node ? { acc: this.acc, jid, node } : { acc: this.acc, jid };
        const [info, items] = await Promise.allSettled([
            this.store.backend.request<DiscoInfo>('disco', 'info', args),
            this.store.backend.request<DiscoItem[]>('disco', 'items', args),
        ]);
        if (gen !== this.#gen) return;
        this.info = info.status === 'fulfilled' && info.value ? info.value : { identities: [], features: [], forms: [] };
        this.items = items.status === 'fulfilled' && Array.isArray(items.value) ? items.value : [];
        if (info.status === 'rejected' && items.status === 'rejected') this.failed = errorText(info.reason) || t('It did not answer.');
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
        const here = this.here;
        const features = [...(info.features ?? [])];
        const commands = features.includes(COMMANDS_NS);
        return html`${card({ title: t('Identity'), cls: 'identities' }, [
                ...(info.identities ?? []).map((id) => {
                    const { kind, name } = identityText(id as Record<string, unknown>);
                    return infoRow({ label: name || kind, value: kind, mono: true, cls: 'identity' });
                }),
                (info.identities ?? []).length ? nothing : noteRow(t('None.'), { cls: 'no-identity' }),
                commands
                    ? actionRow({
                          title: t('Commands…'),
                          cls: 'commands',
                          onClick: () => this.store.ui.open('adhoc', { acc: this.acc, jid: here.jid, name: here.name || here.jid }),
                      })
                    : nothing,
            ])}
            ${card({ title: t('Features'), cls: 'features' }, [
                actionRow({
                    title: tn('{n} feature', '{n} features', features.length),
                    cls: 'features-toggle',
                    expanded: this.showFeatures,
                    controls: 'disco-features',
                    disabled: !features.length,
                    onClick: () => (this.showFeatures = !this.showFeatures),
                }),
                this.showFeatures ? blockRow(html`<ul class="ns" id="disco-features">${features.map((f) => html`<li>${f}</li>`)}</ul>`) : nothing,
            ])}
            ${card(
                { title: t('Items'), cls: 'items' },
                items.length
                    ? items.map((item) =>
                          actionRow({
                              title: item.name || String(item.jid),
                              subtitle: item.name ? (item.node ? `${item.jid} · ${item.node}` : String(item.jid)) : item.node || undefined,
                              cls: 'item',
                              onClick: () => this.#open(item),
                          }),
                      )
                    : [noteRow(t('None.'), { cls: 'no-items' })],
            )}`;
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
