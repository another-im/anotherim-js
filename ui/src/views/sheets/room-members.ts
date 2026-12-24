import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { Store } from '../../state/store.js';
import type { MenuItem } from '../../state/ui.js';
import type { Occupant } from '../../protocol/model.js';
import { roomOf } from '../../protocol/model.js';
import { sameJid, shownJid } from '../../protocol/jid.js';
import { errorText } from '../../state/observable.js';
import { memberName } from '../../state/member-name.js';
import { selfName } from '../../state/self-chat.js';
import {
    LIST_WHAT,
    addChoices,
    affiliationsFor,
    listItems,
    memberMatches,
    readFailure,
    subscriberItems,
    subscribersShown,
    type Affiliation,
    type MemberItem,
    type MembersTab,
} from '../../state/room-members.js';
import { MUX_NS } from '../../protocol/mux.js';
import { validJid } from '../../state/signin-methods.js';
import { t, tc } from '../../i18n/index.js';
import { sharedStyles } from '../shared-styles.js';
import { formStyles } from '../form-styles.js';
import { groupKeys } from '../settings-rows.js';
import { bareJid } from '../jid.js';
import { below } from '../menus.js';
import { icon } from '../icon.js';
import { pickRow, searchField, searchFieldStyles } from '../list-row.js';
import { registerDialog } from './registry.js';
import '../sheet.js';

interface TabState {
    /** The rows, null while the read is out. */
    rows: MemberItem[] | null;
    /** Why the read failed, in one line; '' when it did not. */
    error: string;
}

const AFFILIATION_TABS: Array<Exclude<MembersTab, 'subscriber'>> = ['owner', 'admin', 'member', 'outcast'];

function tabLabel(tab: MembersTab): string {
    switch (tab) {
        case 'owner':
            return t('Owners');
        case 'admin':
            return t('Admins');
        case 'member':
            return t('Members');
        case 'outcast':
            // The people banned, a list's name; the affiliation alone is t('Banned').
            return tc('members list', 'Banned');
        default:
            return t('Subscribers');
    }
}

function choiceLabel(a: Exclude<Affiliation, 'none'>): string {
    return a === 'owner' ? t('Owner') : a === 'admin' ? t('Admin') : a === 'member' ? t('Member') : t('Banned');
}

/**
 * "Manage members" for a room's owners and admins (Fluux's "Manage
 * Membership", RoomMembersModal.tsx): the room's affiliation lists as tabs
 * -- Owners, Admins, Members, Banned -- and, in a MUC/Sub room we
 * moderate, its Subscribers; each read when its tab first opens. A row's
 * menu changes what our standing allows (`affiliationsFor`), never on
 * ourselves; a ban asks first and takes a reason; the add form at the
 * bottom gives someone new a place by address, or subscribes them. Fluux's
 * slips are left out: no self-demotion, no ban without asking, a read's
 * refusal said in the tab rather than toasted as a failed change.
 */
@customElement('aim-room-members')
export class AimRoomMembers extends LitElement {
    static override styles = [
        sharedStyles,
        formStyles,
        searchFieldStyles,
        css`
            :host {
                display: contents;
            }

            .tabs {
                display: flex;
                gap: 2px;
                margin-bottom: 8px;
                overflow-x: auto;
                scrollbar-width: none;
            }

            .tab {
                flex: 1 0 auto;
                padding: 7px 8px;
                border-radius: var(--radius-control);
                color: var(--text-dim);
                font-size: var(--font-size-small);
                white-space: nowrap;
            }

            .tab[aria-selected='true'] {
                background: var(--field);
                color: var(--text-primary);
                font-weight: 600;
            }

            .filter {
                margin-bottom: 8px;
            }

            .people .person {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 44px;
                padding: 4px 0;
                border-bottom: var(--hairline-width) solid var(--hairline);
            }

            .people .person:last-child {
                border-bottom: 0;
            }

            .you {
                color: var(--text-dim);
                font-weight: 400;
            }

            .add-row {
                display: flex;
                align-items: center;
                gap: 8px;
                width: 100%;
                min-height: 40px;
                margin-top: 4px;
                padding: 6px;
                border-radius: var(--radius-control);
                color: var(--accent);
                text-align: left;
            }

            .add-row:hover {
                background: var(--menu-hover);
            }

            form.add {
                display: grid;
                gap: 8px;
                margin-top: 8px;
            }

            form.add .field {
                margin-bottom: 0;
            }

            form.add .buttons {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
            }
        `,
    ];

    @property({ attribute: false }) store!: Store;
    @property({ type: String }) acc = '';
    /** The room's bare JID. */
    @property({ type: String }) jid = '';

    @state() tab: MembersTab = 'member';
    @state() filter = '';
    /** Our affiliation and role in the room, from `muc people`'s own row. */
    @state() mine: { affiliation: string; role: string } = { affiliation: '', role: '' };
    /** The room speaks MUC/Sub (`muc room_info`'s features). */
    @state() mucsub = false;
    /** A MUX room: its members are its subscribers, nobody is subscribed over MUC/Sub (state/room-follow.ts). */
    @state() mux = false;
    @state() lists: Partial<Record<MembersTab, TabState>> = {};
    @state() adding = false;
    @state() addJid = '';
    @state() addNick = '';
    @state() addAs: Exclude<Affiliation, 'none'> = 'member';
    @state() addError = '';
    @state() busy = false;

    #gen: Partial<Record<MembersTab, number>> = {};

    override connectedCallback() {
        super.connectedCallback();
        const args = { acc: this.acc, jid: roomOf(this.jid) };
        void this.store.backend
            .request<{ people?: Occupant[] }>('muc', 'people', args)
            .then((v) => {
                const me = (v?.people ?? []).find((p) => p?.self);
                if (me) this.mine = { affiliation: me.affiliation ?? '', role: me.role ?? '' };
            })
            .catch(() => undefined);
        void this.store.backend
            .request<{ features?: string[] }>('muc', 'room_info', args)
            .then((v) => {
                const features = Array.isArray(v?.features) ? v.features : [];
                this.mucsub = features.includes('urn:xmpp:mucsub:0');
                this.mux = features.includes(MUX_NS);
            })
            .catch(() => undefined);
        void this.#load(this.tab);
    }

    #tabs(): MembersTab[] {
        const subs = subscribersShown(this.mucsub ? ['urn:xmpp:mucsub:0'] : [], this.mine.role, this.mine.affiliation);
        return subs ? [...AFFILIATION_TABS, 'subscriber'] : AFFILIATION_TABS;
    }

    /** Read one tab afresh; an older read's answer that comes after is dropped. */
    async #load(tab: MembersTab): Promise<void> {
        const gen = (this.#gen[tab] = (this.#gen[tab] ?? 0) + 1);
        const had = this.lists[tab];
        this.lists = { ...this.lists, [tab]: { rows: had?.rows ?? null, error: '' } };
        const args = { acc: this.acc, jid: roomOf(this.jid) };
        let next: TabState;
        try {
            if (tab === 'subscriber') next = { rows: subscriberItems(await this.store.backend.request('mucsub', 'subscribers', args)), error: '' };
            else next = { rows: listItems(await this.store.backend.request('muc', 'get_list', { ...args, what: LIST_WHAT[tab] }), tab), error: '' };
        } catch (err) {
            next = { rows: [], error: readFailure(err) };
        }
        if (this.#gen[tab] !== gen) return;
        this.lists = { ...this.lists, [tab]: next };
    }

    /** The tab picked is on screen, where they scroll. */
    override updated() {
        const tabs = this.renderRoot.querySelectorAll('.tab').length;
        const now = `${this.tab} ${tabs}`;
        if (!tabs || now === this.#tabShown) return;
        this.#tabShown = now;
        requestAnimationFrame(() => this.renderRoot.querySelector('.tab[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }));
    }

    #tabShown = '';

    #open(tab: MembersTab) {
        if (this.tab === tab) return;
        this.tab = tab;
        this.adding = false;
        this.addError = '';
        if (!this.lists[tab]) void this.#load(tab);
    }

    /** A row's name: its nick, else ours (we are the row), else the contact's name the user knows, else its JID. */
    #name(item: MemberItem): string {
        if (item.nick) return item.nick;
        if (this.#self(item)) return selfName(this.store, this.acc);
        return (item.jid && memberName(this.store, this.acc, { jid: item.jid, nick: '', name: '' })) || item.jid;
    }

    #self(item: MemberItem): boolean {
        return !!item.jid && sameJid(item.jid, this.acc);
    }

    override render() {
        const tabs = this.#tabs();
        const tab = tabs.includes(this.tab) ? this.tab : 'member';
        const s = this.lists[tab];
        const rows = (s?.rows ?? []).filter((i) => memberMatches(i, this.#name(i), this.filter));
        return html`<aim-sheet data-sheet="manage-members" heading=${t('Manage members')}>
            <div class="tabs" role="tablist" aria-label=${t('Manage members')} @keydown=${groupKeys}>
                ${tabs.map(
                    (k) => html`<button
                        class="tab"
                        role="tab"
                        data-tab=${k}
                        aria-selected=${k === tab ? 'true' : 'false'}
                        @click=${() => this.#open(k)}
                    >
                        ${tabLabel(k)}
                    </button>`,
                )}
            </div>
            ${searchField({
                id: 'members-filter',
                value: this.filter,
                label: t('Find by name or address'),
                placeholder: t('Find by name or address'),
                onInput: (q) => (this.filter = q),
                escClears: true,
            })}
            <div role="tabpanel" aria-label=${tabLabel(tab)}>
                ${!s || (s.rows === null && !s.error)
                    ? html`<p class="caption">${t('Loading…')}</p>`
                    : s.error
                      ? html`<p class="caption failed">${s.error}</p>`
                      : rows.length
                        ? html`<ul class="rows people">
                              ${rows.map((i) => this.#row(tab, i))}
                          </ul>`
                        : html`<p class="caption empty">${t('Nobody')}</p>`}
                ${this.#add(tab)}
            </div>
        </aim-sheet>`;
    }

    #row(tab: MembersTab, item: MemberItem) {
        const name = this.#name(item);
        const self = this.#self(item);
        const items = self ? [] : this.#items(tab, item);
        const address = name !== item.jid ? item.jid : '';
        return pickRow({
            cls: 'person',
            data: { jid: item.jid, nick: item.nick },
            title: name,
            after: self ? html` <span class="you">${t('(you)')}</span>` : nothing,
            sub: address || undefined,
            sub2: item.reason || undefined,
            sub2Cls: 'reason',
            trailing: items.length
                ? html`<button
                      type="button"
                      class="tool person-menu"
                      title=${t('Actions for this person')}
                      aria-label=${t('Actions for this person')}
                      @click=${(e: MouseEvent) => this.store.ui.menu({ ...below(e.currentTarget as Element), title: name, ...(name !== item.jid && item.jid ? { subtitle: shownJid(item.jid) } : {}), items })}
                  >
                      ${icon('moreHoriz', 18)}
                  </button>`
                : nothing,
        });
    }

    /** A row's menu, by our standing: never a verb that needs a JID the room did not give. */
    #items(tab: MembersTab, item: MemberItem): MenuItem[] {
        if (!item.jid) return [];
        const copy: MenuItem = { label: t('Copy address'), icon: 'contentCopy', separator: true, run: () => void this.store.ui.copy(item.jid, t('Address copied')) };
        if (tab === 'subscriber') {
            const mod = subscribersShown(['urn:xmpp:mucsub:0'], this.mine.role, this.mine.affiliation);
            return [mod && { label: t('Unsubscribe'), icon: 'personRemove', danger: true, run: () => void this.#unsubscribe(item) }, copy].filter(
                (x): x is MenuItem => !!x,
            );
        }
        const can = affiliationsFor(this.mine.affiliation, item.affiliation);
        const out: MenuItem[] = [];
        if (can.includes('owner')) out.push({ label: t('Make owner'), icon: 'crown', run: () => void this.#set(item, 'owner') });
        if (can.includes('admin')) out.push({ label: t('Make admin'), icon: 'shield', run: () => void this.#set(item, 'admin') });
        if (can.includes('member')) out.push({ label: t('Make member'), icon: 'person', run: () => void this.#set(item, 'member') });
        if (can.includes('none')) {
            out.push(
                item.affiliation === 'outcast'
                    ? { label: t('Unban'), icon: 'lockOpen', run: () => void this.#set(item, 'none') }
                    : { label: t('Remove'), icon: 'personRemove', run: () => void this.#set(item, 'none') },
            );
        }
        if (can.includes('outcast')) out.push({ label: t('Ban…'), icon: 'block', danger: true, run: () => void this.#ban(item) });
        return [...out, copy];
    }

    async #ban(item: MemberItem) {
        const why = await this.store.ui.prompt({
            title: t('Ban {nick}', { nick: this.#name(item) }),
            text: t('Reason (optional). A ban keeps them out until it is lifted.'),
            label: t('Reason'),
            value: '',
            confirm: t('Ban'),
            danger: true,
        });
        if (why !== null) await this.#set(item, 'outcast', why.trim());
    }

    /** Give `item` an affiliation; then read again the tab it left and the one it went to. */
    async #set(item: MemberItem, affiliation: Affiliation, reason = ''): Promise<boolean> {
        const ok = await this.#affiliate(item.jid, affiliation, reason);
        if (ok) this.#reread(item.affiliation, affiliation);
        return ok;
    }

    async #affiliate(target: string, affiliation: Affiliation, reason = ''): Promise<boolean> {
        try {
            await this.store.backend.request('muc', 'affiliation', {
                acc: this.acc,
                jid: roomOf(this.jid),
                target,
                affiliation,
                ...(reason ? { reason } : {}),
            });
            return true;
        } catch (err) {
            this.store.ui.toast(errorText(err), 5000);
            return false;
        }
    }

    #reread(...tabs: string[]) {
        for (const k of new Set(tabs)) {
            if (k === 'none' || !this.lists[k as MembersTab]) continue;
            void this.#load(k as MembersTab);
        }
    }

    async #unsubscribe(item: MemberItem) {
        try {
            await this.store.backend.request('mucsub', 'unsubscribe_user', { acc: this.acc, jid: roomOf(this.jid), user_jid: item.jid });
            void this.#load('subscriber');
        } catch (err) {
            this.store.ui.toast(errorText(err), 5000);
        }
    }

    /** The bottom of a tab: "Add…" (or "Subscribe someone…"), and its form once opened. */
    #add(tab: MembersTab) {
        const subs = tab === 'subscriber';
        const choices = addChoices(this.mine.affiliation);
        if (subs ? this.mux : !choices.length) return nothing;
        if (!this.adding) {
            return html`<button type="button" class="add-row" @click=${() => this.#startAdd(tab)}>
                ${icon('personAdd', 18)}<span>${subs ? t('Subscribe someone…') : t('Add…')}</span>
            </button>`;
        }
        const ready = !!this.addJid.trim() && (!subs || !!this.addNick.trim()) && !this.busy;
        return html`<form class="add" @submit=${(e: Event) => (e.preventDefault(), void this.#submit(tab))} @keydown=${this.#formKey}>
            <label class="field">
                <span>${t('Address')}</span>
                <input
                    type="text"
                    name="address"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="someone@example.org"
                    .value=${this.addJid}
                    @input=${(e: Event) => ((this.addJid = (e.target as HTMLInputElement).value), (this.addError = ''))}
                />
            </label>
            ${subs
                ? html`<label class="field">
                      <span>${t('Nickname')}</span>
                      <input type="text" name="nick" autocomplete="off" .value=${this.addNick} @input=${(e: Event) => (this.addNick = (e.target as HTMLInputElement).value)} />
                  </label>`
                : html`<label class="field">
                      <span>${t('Add as')}</span>
                      <select name="affiliation" @change=${(e: Event) => (this.addAs = (e.target as HTMLSelectElement).value as Exclude<Affiliation, 'none'>)}>
                          ${choices.map((a) => html`<option value=${a} ?selected=${a === this.addAs}>${choiceLabel(a)}</option>`)}
                      </select>
                  </label>`}
            ${this.addError ? html`<p class="error" role="alert">${this.addError}</p>` : nothing}
            <div class="buttons">
                <button type="button" class="btn btn--quiet" @click=${() => ((this.adding = false), (this.addError = ''))}>${t('Cancel')}</button>
                <button type="submit" class="btn" ?disabled=${!ready}>${subs ? t('Subscribe') : t('Add')}</button>
            </div>
        </form>`;
    }

    #startAdd(tab: MembersTab) {
        const choices = addChoices(this.mine.affiliation);
        this.addAs = choices.find((a) => a === tab) ?? choices[0] ?? 'member';
        this.addJid = '';
        this.addNick = '';
        this.addError = '';
        this.adding = true;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('form.add input[name=address]')?.focus());
    }

    async #submit(tab: MembersTab) {
        const jid = bareJid(this.addJid);
        if (!validJid(jid)) {
            this.addError = t('That is not an address.');
            return;
        }
        this.busy = true;
        try {
            if (tab === 'subscriber') {
                const nick = this.addNick.trim();
                try {
                    await this.store.backend.request('mucsub', 'subscribe_user', { acc: this.acc, jid: roomOf(this.jid), user_jid: jid, nick });
                } catch (err) {
                    this.store.ui.toast(errorText(err), 5000);
                    return;
                }
                this.store.ui.toast(t('Subscribed'));
                void this.#load('subscriber');
            } else {
                if (!(await this.#affiliate(jid, this.addAs))) return;
                this.store.ui.toast(t('Added'));
                this.#reread(tab, this.addAs);
            }
            this.adding = false;
        } finally {
            this.busy = false;
        }
    }

    #formKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        e.preventDefault();
        this.adding = false;
        this.addError = '';
    };
}

registerDialog('room-members', { surfaces: ['modal'], width: '480px' }, (props, { store }) => {
    const acc = String(props.acc ?? store.state.activeAccount);
    return html`<aim-room-members .store=${store} .acc=${acc} .jid=${String(props.jid ?? '')}></aim-room-members>`;
});

declare global {
    interface HTMLElementTagNameMap {
        'aim-room-members': AimRoomMembers;
    }
}
