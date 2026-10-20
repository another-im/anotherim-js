import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t, tn } from '../i18n/index.js';
import type { RosterItem } from '../protocol/model.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { registerSheet } from './sheets/registry.js';
import { AimChatPicker } from './chat-picker.js';
import { icon } from './icon.js';
import { shortJid } from './format.js';
import './sheet.js';
import './avatar.js';

/** The rows the filter leaves: a caseless substring of the JID or the name ("tg.another.im" leaves the Telegram contacts). */
export function filterRoster(roster: RosterItem[], query: string): RosterItem[] {
    const q = query.trim().toLowerCase();
    return q ? roster.filter((r) => r.jid.toLowerCase().includes(q) || (r.name ?? '').toLowerCase().includes(q)) : roster;
}

/** Approve is offered where one of them does not get our presence yet. */
const unshared = (r: RosterItem) => r.subscription !== 'from' && r.subscription !== 'both';

/**
 * The roster manager (the user, 2026-10-21): the account's roster under its
 * groups, filtered by address, ticked in bulk and acted on as one -- a loop
 * of the per-item `roster` calls. A full-height sheet at every width, the
 * chat picker's list and rows: the XML console's window has no backend of
 * its own, so a roster window would need the roster bridged through the
 * shell. A group exists while an item carries it, so a new group is the
 * ticked items moved into it.
 */
@customElement('aim-roster-sheet')
export class AimRosterSheet extends LitElement {
    static override styles = [
        AimChatPicker.styles,
        css`
            .state {
                flex: none;
                color: var(--text-dim);
                font-size: var(--font-size-small);
            }

            .count {
                margin-right: auto;
                align-self: center;
                color: var(--text-dim);
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    @state() roster: RosterItem[] = [];
    @state() query = '';
    @state() picked: string[] = [];
    #off: (() => void) | undefined;
    #reading = false;
    #again = false;

    override connectedCallback() {
        super.connectedCallback();
        this.#off = this.store.backend.on('roster', 'Changed', (a) => String(a.acc ?? '') === this.acc && void this.#read());
        void this.#read();
    }

    override disconnectedCallback() {
        super.disconnectedCallback();
        this.#off?.();
    }

    /** Read the roster again, once more if it changed meanwhile; the ticks kept where the JIDs still are. */
    async #read(): Promise<void> {
        if (this.#reading) {
            this.#again = true;
            return;
        }
        this.#reading = true;
        do {
            this.#again = false;
            this.roster = await this.store.api.rosterGet(this.acc).catch(() => this.roster);
        } while (this.#again);
        this.#reading = false;
        this.picked = this.picked.filter((j) => this.roster.some((r) => r.jid === j));
    }

    #shown(): RosterItem[] {
        return filterRoster(this.roster, this.query);
    }

    #groups(): string[] {
        return [...new Set(this.roster.flatMap((r) => r.groups ?? []))].sort((a, b) => a.localeCompare(b));
    }

    #selected(): RosterItem[] {
        return this.roster.filter((r) => this.picked.includes(r.jid));
    }

    override render() {
        const rows = this.#shown();
        const n = this.picked.length;
        const sections = [...this.#groups(), ''].map((g) => [g, rows.filter((r) => (g ? r.groups?.includes(g) : !r.groups?.length))] as const);
        return html`<aim-sheet heading=${t('Roster')} close-first style="--sheet-width: 560px; --sheet-height: 80%; --pad: 12px; --sheet-body: var(--background)">
            <div class="picker-search">
                ${icon('search', 20)}
                <input
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${t('Filter by address or name')}
                    .value=${this.query}
                    @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
                />
            </div>
            <ul class="picker-list">
                ${sections.map(([g, items]) =>
                    items.length ? html`<li class="section">${g || t('No group')}</li>${items.map((r) => this.#row(r))}` : nothing,
                )}
                ${rows.length ? nothing : html`<li><p class="empty">${t('Nothing matches.')}</p></li>`}
            </ul>
            <span slot="actions" class="count">${tn('{n} contact selected', '{n} contacts selected', n)}</span>
            ${n ? html`<button slot="actions" type="button" class="btn btn--quiet clear" @click=${() => (this.picked = [])}>${t('Clear selection')}</button>` : nothing}
            <button slot="actions" type="button" class="btn btn--quiet all" ?disabled=${!rows.length} @click=${this.#selectAll}>${t('Select all')}</button>
            <button slot="actions" type="button" class="btn btn--quiet new-group" ?disabled=${!n} @click=${() => void this.#newGroup()}>
                ${t('New group…')}
            </button>
            <button slot="actions" type="button" class="btn actions" ?disabled=${!n} @click=${this.#menu}>${t('Actions')}</button>
        </aim-sheet>`;
    }

    #row(r: RosterItem) {
        const on = this.picked.includes(r.jid);
        // RFC 6121's own word, as an address is shown: none, to, from, both.
        const word = r.subscription || 'none';
        const name = r.name || shortJid(r.jid);
        return html`<li>
            <button
                type="button"
                class="picker-row"
                data-jid=${r.jid}
                aria-pressed=${on ? 'true' : 'false'}
                @click=${() => (this.picked = on ? this.picked.filter((j) => j !== r.jid) : [...this.picked, r.jid])}
            >
                <aim-avatar style="--size:40px" .acc=${this.acc} .jid=${r.jid} .name=${name}></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub">${r.jid}</span>
                </span>
                <span class="state">${r.ask === 'subscribe' ? t('{subscription}, asked', { subscription: word }) : word}</span>
                <span class="picker-check">${icon('check', 14)}</span>
            </button>
        </li>`;
    }

    #selectAll = () => {
        this.picked = [...new Set([...this.picked, ...this.#shown().map((r) => r.jid)])];
    };

    #menu = (e: Event) => {
        const b = (e.currentTarget as Element).getBoundingClientRect();
        const at = { x: b.right, y: b.top };
        const sel = this.#selected();
        const roster = this.store.api.wire.roster;
        const items: Array<MenuItem | false> = [
            { label: t('Ask for presence'), icon: 'eye', run: () => this.#each(sel, (a) => roster.subscribe(a)) },
            sel.some(unshared) && { label: t('Approve'), icon: 'check', run: () => this.#each(sel.filter(unshared), (a) => roster.approve(a)) },
            { label: t('Stop sharing presence'), icon: 'eyeOff', run: () => this.#each(sel, (a) => roster.deny(a)) },
            { label: t('Stop receiving presence'), icon: 'eyeOff', run: () => this.#each(sel, (a) => roster.unsubscribe(a)) },
            { label: t('Move to group…'), icon: 'group', separator: true, more: true, run: () => this.store.ui.menu({ ...at, title: t('Move to group…'), items: this.#targets() }) },
            sel.some((r) => r.groups?.length) && { label: t('Remove from group'), icon: 'close', run: () => this.#move(sel, []) },
            { label: t('Delete from roster'), icon: 'personRemove', separator: true, run: () => void this.#delete(sel, false) },
            { label: t('Unsubscribe and delete'), icon: 'trash', danger: true, run: () => void this.#delete(sel, true) },
        ];
        this.store.ui.menu({ ...at, title: tn('{n} contact selected', '{n} contacts selected', sel.length), items });
    };

    #targets(): MenuItem[] {
        return [
            ...this.#groups().map((g) => ({ label: g, icon: 'group' as const, run: () => this.#move(this.#selected(), [g]) })),
            { label: t('New group…'), icon: 'add', separator: true, run: () => void this.#newGroup() },
        ];
    }

    /** `roster item` with the full groups list: how an item moves, and how a group comes to be. */
    #move(sel: RosterItem[], groups: string[]) {
        this.#each(sel, (a) => this.store.api.wire.roster.item({ ...a, groups }));
    }

    async #newGroup() {
        const name = (await this.store.ui.prompt({ title: t('New group'), text: t('The selected contacts move into it.'), label: t('Name'), confirm: t('Create') }))?.trim();
        if (name) this.#move(this.#selected(), [name]);
    }

    async #delete(sel: RosterItem[], unsubscribe: boolean) {
        const n = sel.length;
        const ok = await this.store.ui.confirm({
            title: unsubscribe ? t('Unsubscribe and delete') : t('Delete from roster'),
            text: unsubscribe
                ? tn('Stop sharing status both ways with {n} contact and remove them from your contacts?', 'Stop sharing status both ways with {n} contacts and remove them from your contacts?', n)
                : tn('Remove {n} contact from your contacts?', 'Remove {n} contacts from your contacts?', n),
            confirm: t('Remove'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return;
        const roster = this.store.api.wire.roster;
        this.#each(sel, (a) => {
            if (unsubscribe) {
                roster.unsubscribe(a);
                roster.deny(a);
            }
            roster.remove(a);
        });
    }

    /** One call per selected item; what failed said once. */
    #each(sel: RosterItem[], call: (a: { acc: string; jid: string }) => void) {
        let failed = 0;
        for (const r of sel) {
            try {
                call({ acc: this.acc, jid: r.jid });
            } catch {
                failed++;
            }
        }
        if (failed) this.store.ui.toast(tn('{n} contact could not be changed', '{n} contacts could not be changed', failed));
    }
}

registerSheet('roster', (props, { store }) => html`<aim-roster-sheet .store=${store} .acc=${String(props.acc ?? store.state.activeAccount)}></aim-roster-sheet>`);

declare global {
    interface HTMLElementTagNameMap {
        'aim-roster-sheet': AimRosterSheet;
    }
}
