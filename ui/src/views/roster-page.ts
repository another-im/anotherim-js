import { css, html, nothing } from 'lit';
import { t, tn } from '../i18n/index.js';
import type { ChatEntry, RosterItem } from '../protocol/model.js';
import type { MenuItem } from '../state/ui.js';
import type { ContactsNav, ContactsPage } from './contacts-nav.js';
import { icon } from './icon.js';
import { shortJid } from './format.js';
import { rename, remove } from './contact-edits.js';
import './avatar.js';

/** The rows the filter leaves: a caseless substring of the JID or the name ("tg.another.im" leaves the Telegram contacts). */
export function filterRoster(roster: RosterItem[], query: string): RosterItem[] {
    const q = query.trim().toLowerCase();
    return q ? roster.filter((r) => r.jid.toLowerCase().includes(q) || (r.name ?? '').toLowerCase().includes(q)) : roster;
}

/**
 * How long a group change waits for the server's roster push before it is
 * taken as refused. `roster item` is a notify: libtacky sends the roster set
 * and reports nothing back, a refusal (not-allowed, forbidden: a group the
 * server keeps, a shared roster) included, so a change the roster never
 * shows is the only sign of one.
 */
export const ROSTER_CONFIRM_MS = 8000;

const byName = (a: string, b: string) => a.localeCompare(b);

function sameGroups(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    const x = [...a].sort();
    const y = [...b].sort();
    return x.every((g, i) => g === y[i]);
}

/** Their subscription in words, as the old roster manager wrote it. */
function subscriptionWord(r: RosterItem): string {
    const word =
        r.subscription === 'both' ? t('Both ways') : r.subscription === 'to' ? t('You see them') : r.subscription === 'from' ? t('Sees you') : t('Not subscribed');
    return r.ask === 'subscribe' ? t('{subscription}, asked', { subscription: word }) : word;
}

/** The roster page's rules, in the Contacts & Bookmarks sheet's shadow root. */
export const rosterPageStyles = css`
    .group-head {
        display: flex;
        align-items: center;
    }

    .group-toggle {
        display: flex;
        flex: 1;
        align-items: center;
        gap: 6px;
        min-width: 0;
        padding: 10px 14px 6px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
        font-weight: 600;
        text-align: left;
    }

    .group-toggle:hover,
    .group-toggle:focus-visible {
        color: var(--text-primary);
    }

    .group-toggle .chev {
        display: grid;
        flex: none;
        transition: transform 0.15s;
    }

    .group-toggle[aria-expanded='false'] .chev {
        transform: rotate(-90deg);
    }

    .group-toggle .group-name {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .group-count {
        flex: none;
        min-width: 20px;
        padding: 0 6px;
        border-radius: 10px;
        background: var(--field);
        font-weight: 500;
        text-align: center;
    }

    .group-empty {
        margin: 0;
        padding: 2px 14px 8px 36px;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .roster-item .state {
        flex: none;
        color: var(--text-dim);
        font-size: var(--font-size-small);
    }

    .roster-error {
        margin: 10px 4px 0;
    }
`;

/**
 * Show roster…, a page of Contacts & Bookmarks (the user, 2026-10-22: "it
 * should be called "Show Roster... where we can see roster, see groups and
 * add/remove groups and user to them (if we have rghts)"): the account's
 * roster by group, then No group, each group a heading that folds its
 * contacts away and counts them, filtered by address or name.
 *
 * A group exists while an item carries it (RFC 6121 2.1.2.5), so every
 * change is `roster item` with the contact's whole list of groups, which
 * libtacky sends as the full item with its name kept: a contact goes into a
 * group or out of one from its menu's Groups… (several at once, ticked); a
 * group is renamed or deleted from its "…" (its contacts stay, without it);
 * New group… makes an empty one here, for this page's life, until someone is
 * put in it. A change the server's roster push does not show within
 * ROSTER_CONFIRM_MS is reported as refused, in one line over the list, and
 * the page keeps showing the roster as it stands. RosterItem carries nothing
 * that marks an item or a group as the server's own (a shared roster group),
 * so no control is greyed out ahead.
 *
 * A contact's other verbs stay here as they were in the roster manager:
 * Rename…, Ask for presence, Approve, Stop sharing presence, Stop receiving
 * presence and Remove….
 */
export class RosterPage implements ContactsPage {
    readonly kind = 'roster';
    #nav: ContactsNav;
    #query = '';
    /** Groups folded away, by name. */
    #folded = new Set<string>();
    /** Groups made here that no item carries yet. */
    #fresh: string[] = [];
    /** Changes sent and not seen in the roster yet: JID to the groups asked for, and the batch it went in. */
    #pending = new Map<string, { groups: string[]; batch: number }>();
    #batch = 0;
    #timers = new Set<ReturnType<typeof setTimeout>>();
    /** The last refusal, in words; '' when none. */
    error = '';

    constructor(nav: ContactsNav) {
        this.#nav = nav;
    }

    heading(): string {
        return t('Roster');
    }

    dispose(): void {
        for (const timer of this.#timers) clearTimeout(timer);
        this.#timers.clear();
        this.#pending.clear();
    }

    #items(): RosterItem[] {
        return this.#nav.roster().filter((r) => r.jid !== this.#nav.acc);
    }

    /** Every group: the roster's and the empty ones made here, by name. */
    groups(): string[] {
        return [...new Set([...this.#items().flatMap((r) => r.groups ?? []), ...this.#fresh])].sort(byName);
    }

    /** A contact's groups as last asked for, else as the roster has them. */
    #groupsOf(r: RosterItem): string[] {
        return this.#pending.get(r.jid)?.groups ?? r.groups ?? [];
    }

    body() {
        const all = this.#items();
        const q = this.#query.trim();
        const rows = filterRoster(all, q).sort((a, b) => byName(a.name || a.jid, b.name || b.jid));
        const groups = this.groups();
        const ungrouped = rows.filter((r) => !r.groups?.length);
        return html`<div class="picker-search">
                ${icon('search', 20)}
                <input
                    id="roster-search"
                    type="text"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    placeholder=${t('Filter by address or name')}
                    .value=${this.#query}
                    @input=${(e: Event) => {
                        this.#query = (e.target as HTMLInputElement).value;
                        this.#nav.update();
                    }}
                />
            </div>
            ${this.error ? html`<p class="error roster-error" role="alert">${this.error}</p>` : nothing}
            <ul class="picker-list roster-list">
                ${groups.map((g) => {
                    const members = rows.filter((r) => r.groups?.includes(g));
                    // A search shows only the groups it found someone in.
                    if (q && !members.length) return nothing;
                    return this.#group(g, members, !!q);
                })}
                ${ungrouped.length ? this.#group('', ungrouped, !!q) : nothing}
                ${q && !rows.length ? html`<li><p class="empty">${t('Nothing matches.')}</p></li>` : nothing}
                ${!q && !all.length && !groups.length ? html`<li><p class="empty">${t('No contacts yet.')}</p></li>` : nothing}
            </ul>`;
    }

    actions() {
        return html`<button slot="actions" type="button" class="btn new-group" @click=${() => void this.#newGroup()}>${t('New group…')}</button>`;
    }

    /** A group's heading (folding it, its count, its "…" for a named one) and, unfolded, its contacts. */
    #group(g: string, members: RosterItem[], searching: boolean) {
        const open = searching || !this.#folded.has(g);
        const title = g || t('No group');
        const toggle = () => {
            if (this.#folded.has(g)) this.#folded.delete(g);
            else this.#folded.add(g);
            this.#nav.update();
        };
        return html`<li class="group" data-group=${g}>
                <div class="group-head">
                    <button type="button" class="group-toggle" aria-expanded=${open ? 'true' : 'false'} ?disabled=${searching} @click=${toggle}>
                        <span class="chev">${icon('keyboardArrowDown', 16)}</span>
                        <span class="group-name">${title}</span>
                        <span class="group-count">${members.length}</span>
                    </button>
                    ${g
                        ? html`<button type="button" class="row-more group-more" aria-label=${t('More')} title=${t('More')} @click=${(e: MouseEvent) => this.#groupMenu(e, g)}>
                              ${icon('moreHoriz', 18)}
                          </button>`
                        : nothing}
                </div>
                ${open && !members.length ? html`<p class="group-empty">${t('No one in this group yet: add contacts from their menu.')}</p>` : nothing}
            </li>
            ${open ? members.map((r) => this.#row(r, g)) : nothing}`;
    }

    #row(r: RosterItem, group: string) {
        const name = r.name || shortJid(r.jid);
        const menu = (e: MouseEvent) => this.#contactMenu(e, r);
        return html`<li class="entry roster-item" data-jid=${r.jid} data-in=${group}>
            <button type="button" class="picker-row open" data-jid=${r.jid} @click=${menu} @contextmenu=${menu}>
                <aim-avatar style="--size:40px" .acc=${this.#nav.acc} .jid=${r.jid} .name=${name}></aim-avatar>
                <span class="who">
                    <span class="name">${name}</span>
                    <span class="sub">${r.jid}</span>
                </span>
                <span class="state">${subscriptionWord(r)}</span>
            </button>
            <button type="button" class="row-more" aria-label=${t('More')} title=${t('More')} @click=${menu}>${icon('moreHoriz', 18)}</button>
        </li>`;
    }

    // -- menus ----------------------------------------------------------------

    #groupMenu(e: MouseEvent, g: string) {
        e.preventDefault();
        this.#nav.store.ui.menu({
            x: e.clientX,
            y: e.clientY,
            title: g,
            items: [
                { label: t('Rename group…'), icon: 'edit', run: () => void this.renameGroup(g) },
                { label: t('Delete group…'), icon: 'trash', danger: true, run: () => void this.deleteGroup(g) },
            ],
        });
    }

    /** A contact's verbs: their groups, Rename…, the subscription's verbs where they apply, Remove…. */
    contactItems(r: RosterItem, at: { x: number; y: number }): MenuItem[] {
        const { store, acc } = this.#nav;
        const wire = store.api.wire.roster;
        const who = { acc, jid: r.jid };
        const sub = r.subscription ?? 'none';
        const seesUs = sub === 'from' || sub === 'both';
        const weSee = sub === 'to' || sub === 'both';
        const asked = r.ask === 'subscribe';
        const row = { jid: r.jid, name: r.name ?? '', groupchat: false, source: 'roster', unread: 0, unread_mentions: 0, autojoin: false } as ChatEntry;
        const verbs: Array<MenuItem | false> = [
            !weSee && !asked && { label: t('Ask for presence'), icon: 'eye', run: () => wire.subscribe(who) },
            !seesUs && { label: t('Approve'), icon: 'check', run: () => wire.approve(who) },
            seesUs && { label: t('Stop sharing presence'), icon: 'eyeOff', run: () => wire.deny(who) },
            (weSee || asked) && { label: t('Stop receiving presence'), icon: 'eyeOff', run: () => wire.unsubscribe(who) },
        ];
        const presence = verbs.filter((i): i is MenuItem => !!i);
        if (presence[0]) presence[0].separator = true;
        return [
            { label: t('Groups…'), icon: 'group', more: true, run: () => this.groupsMenu(r, at) },
            { label: t('Rename…'), icon: 'edit', run: () => void rename(store, acc, row, r.name || '') },
            ...presence,
            { label: t('Remove…'), icon: 'trash', danger: true, separator: true, run: () => void remove(store, acc, row) },
        ];
    }

    #contactMenu(e: MouseEvent, r: RosterItem) {
        e.preventDefault();
        const at = { x: e.clientX, y: e.clientY };
        this.#nav.store.ui.menu({ ...at, title: r.name || r.jid, subtitle: r.name ? r.jid : undefined, items: this.contactItems(r, at) });
    }

    /** The groups, ticked where the contact is in one: a tick puts them in or takes them out, the menu staying up; New group… last. */
    groupsMenu(r: RosterItem, at: { x: number; y: number }): void {
        const mine = this.#groupsOf(r);
        const items: MenuItem[] = this.groups().map((g) => {
            const has = mine.includes(g);
            return {
                label: g,
                icon: 'group',
                toggle: true,
                checked: has,
                stay: true,
                run: () => {
                    this.setGroups([r], (now) => (has ? now.filter((x) => x !== g) : [...now, g]));
                    this.groupsMenu(r, at);
                },
            };
        });
        items.push({
            label: t('New group…'),
            icon: 'add',
            separator: items.length > 0,
            run: () => void this.#newGroup(r),
        });
        this.#nav.store.ui.menu({ ...at, title: t('Groups'), subtitle: r.name || r.jid, items });
    }

    // -- the changes ----------------------------------------------------------

    /**
     * `roster item` for each contact whose groups `next` changes, with the
     * whole list (the name left out, so libtacky keeps the stored one), and
     * a watch for the roster push that shows it.
     */
    setGroups(items: RosterItem[], next: (now: string[]) => string[]): void {
        const { store, acc } = this.#nav;
        const batch = ++this.#batch;
        let sent = 0;
        for (const r of items) {
            const now = this.#groupsOf(r);
            const groups = [...new Set(next(now).map((g) => g.trim()).filter(Boolean))].sort(byName);
            if (sameGroups(groups, now)) continue;
            store.api.wire.roster.item({ acc, jid: r.jid, groups });
            this.#pending.set(r.jid, { groups, batch });
            sent++;
        }
        if (!sent) return;
        this.error = '';
        const timer = setTimeout(() => {
            this.#timers.delete(timer);
            this.#refused(batch);
        }, ROSTER_CONFIRM_MS);
        this.#timers.add(timer);
        this.#nav.update();
    }

    /** The roster was read again: a change it shows is done. */
    rosterChanged(): void {
        const items = this.#nav.roster();
        for (const [jid, p] of this.#pending) {
            const r = items.find((x) => x.jid === jid);
            if (!r || sameGroups(r.groups ?? [], p.groups)) this.#pending.delete(jid);
        }
    }

    /** A batch's changes still not in the roster: said in one line, and the page back to the roster as it stands. */
    #refused(batch: number) {
        const left = [...this.#pending].filter(([, p]) => p.batch === batch).map(([jid]) => jid);
        if (!left.length) return;
        for (const jid of left) this.#pending.delete(jid);
        const r = this.#nav.roster().find((x) => x.jid === left[0]);
        this.error =
            left.length === 1
                ? t('Your server did not accept the change for {name}.', { name: r?.name || left[0]! })
                : tn('Your server did not accept the change for {n} contact.', 'Your server did not accept the change for {n} contacts.', left.length);
        this.#nav.update();
    }

    /** New group…: a name, and an empty group here (or, from a contact's Groups…, them put in it). */
    async #newGroup(r?: RosterItem) {
        const name = (await this.#nav.store.ui.prompt({ title: t('New group'), label: t('Name'), value: '', confirm: t('Create') }))?.trim();
        if (!name) return;
        if (!this.groups().includes(name)) this.#fresh = [...this.#fresh, name];
        this.#folded.delete(name);
        if (r) this.setGroups([r], (now) => [...now, name]);
        this.#nav.update();
    }

    /** Rename group…: each of its contacts moved from the old name to the new one. */
    async renameGroup(g: string): Promise<void> {
        const name = (await this.#nav.store.ui.prompt({ title: t('Rename group'), label: t('Name'), value: g, confirm: t('Save') }))?.trim();
        if (!name || name === g) return;
        if (this.#fresh.includes(g)) this.#fresh = this.#fresh.map((x) => (x === g ? name : x));
        if (this.#folded.delete(g)) this.#folded.add(name);
        this.setGroups(this.#members(g), (now) => now.map((x) => (x === g ? name : x)));
        this.#nav.update();
    }

    /** Delete group…: asked, then each of its contacts without it; they stay in the roster. */
    async deleteGroup(g: string): Promise<void> {
        const ok = await this.#nav.store.ui.confirm({
            title: t('Delete group'),
            text: t('Delete the group {group}? Its contacts stay in your roster.', { group: g }),
            confirm: t('Delete'),
            danger: true,
        });
        if (!ok) return;
        this.#fresh = this.#fresh.filter((x) => x !== g);
        this.#folded.delete(g);
        this.setGroups(this.#members(g), (now) => now.filter((x) => x !== g));
        this.#nav.update();
    }

    /** Who is in a group as last asked for. */
    #members(g: string): RosterItem[] {
        return this.#items().filter((r) => this.#groupsOf(r).includes(g));
    }
}
