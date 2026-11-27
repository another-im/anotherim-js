import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { isPm } from './muc-pm.js';
import { isMuted } from './mute.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { tags } from './tags.js';

/*
 * The chat list's view switches (the user, 2026-11-23), in the list's
 * right-click menu beside Sort by name, kept like it (installation
 * settings): Show groups (the roster groups' tab bar over the list) and
 * Show search bar. Whether workspaces are used at all is the synced
 * Workspaces switch of Settings, Behaviour (libtacky's `workspaces
 * enabled`; the user, 2026-11-27: one switch, it replaced Show workspaces).
 */

/** Show workspaces until 2026-11-27, an installation setting: no longer read (the synced Workspaces switch took its place). */
export const SHOW_WORKSPACES = 'chatlist_workspaces';
/** `1` (the default) draws the groups' tab bar over the list; `0` hides it, every chat of the workspace shown. */
export const SHOW_GROUPS = 'chatlist_groups';
/**
 * `1` keeps the search field always out; `0` (the default, as before:
 * away until asked for) brings it out for one search -- the glass or
 * Ctrl+F -- and puts it away when the search is done.
 */
export const SHOW_SEARCH = 'chatlist_search';
/** Where this browser kept the search row's place until 0.9.0-beta7 ('1' out): read once into SHOW_SEARCH. */
export const SEARCH_BAR_KEY = 'anotherim.chatlist.searchBar';
/** The groups' tab in front on this device: `all`, `groups` or `g:<roster group>`. */
export const GROUP_TAB = 'chatlist_group_tab';

export interface GroupTab {
    id: string;
    label: string;
}

/**
 * The groups' tab bar (the user, 2026-11-23: where 0.8's All, Unread,
 * Groups were, now "All", "Groups" -- the group chats and rooms -- then one
 * tab per roster group, each with its count): it narrows the workspace in
 * front's chats. A roster group's tab holds contacts' one-to-one chats
 * whose roster item is in that group and the rooms whose bookmark puts
 * them in it (libtacky's bookmarks set_groups: a group is a folder, as a
 * Telegram folder is one through the gateway); every room is under Groups
 * too. The count is 0.8's: the chats under the tab that wait unread, the
 * muted ones apart.
 */
export class ChatlistView extends Observable {
    #store: Store;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.settings.subscribe((key) => {
            if (key === SHOW_GROUPS || key === SHOW_SEARCH || key === GROUP_TAB) this.changed();
        });
        let on = tags(store).enabled;
        tags(store).subscribe(() => {
            if (tags(store).enabled === on) return;
            on = tags(store).enabled;
            this.changed();
        });
    }

    /**
     * Workspaces used at all: the synced Workspaces switch (Settings,
     * Behaviour). Off, the list is Chats -- every chat, the account in
     * front's -- with no rail, bar, workspace header, Move to workspace or
     * editor; the workspaces stay and come back when it is turned on.
     */
    get workspacesShown(): boolean {
        return tags(this.#store).enabled;
    }

    get groupsShown(): boolean {
        return this.#store.settings.get(SHOW_GROUPS, '1') !== '0';
    }

    get searchShown(): boolean {
        return this.#store.settings.get(SHOW_SEARCH, '0') === '1';
    }

    setWorkspacesShown(on: boolean): void {
        void tags(this.#store).setEnabled(on);
    }

    setGroupsShown(on: boolean): void {
        this.#store.settings.set(SHOW_GROUPS, on ? '1' : '0');
    }

    setSearchShown(on: boolean): void {
        this.#store.settings.set(SHOW_SEARCH, on ? '1' : '0');
    }

    /**
     * The tabs for `rows` (the workspace's chats): All, Groups, then the
     * roster groups by name. A list draw asks for them several times (the
     * bar, its counts, the tab in front, the swipe), each a walk of the
     * whole roster: worked out once per task for the same rows and roster.
     */
    tabs(rows: readonly ChatEntry[]): GroupTab[] {
        const roster = this.#store.state.roster;
        const m = this.#tabs;
        if (m && m.rows === rows && m.roster === roster) return m.out;
        const names = new Set<string>();
        for (const r of roster) for (const g of r.groups ?? []) if (g) names.add(g);
        for (const r of rows) if (inGroups(r)) for (const g of r.groups ?? []) if (g) names.add(g);
        const groups = [...names].sort((a, b) => a.localeCompare(b));
        const out = [{ id: 'all', label: t('All') }, { id: 'groups', label: t('Groups') }, ...groups.map((g) => ({ id: `g:${g}`, label: g }))];
        this.#tabs = { rows, roster, out };
        sameTask(() => {
            this.#tabs = null;
        });
        return out;
    }

    #tabs: { rows: readonly ChatEntry[]; roster: unknown; out: GroupTab[] } | null = null;

    /** The tab in front: the one chosen while it is there, else All. */
    active(rows: readonly ChatEntry[]): string {
        const id = this.#store.settings.get(GROUP_TAB, 'all') || 'all';
        return this.tabs(rows).some((x) => x.id === id) ? id : 'all';
    }

    select(id: string): void {
        this.#store.settings.set(GROUP_TAB, id);
        this.changed();
    }

    /** The rows under the tab in front while the bar is drawn; `rows` whole otherwise. */
    narrow(rows: ChatEntry[]): ChatEntry[] {
        if (!this.groupsShown) return rows;
        const id = this.active(rows);
        return id === 'all' ? rows : rows.filter((r) => underTab(id, r));
    }

    /** A tab's count: its chats waiting unread, `count` the loud ones, `muted` the muted. */
    unread(id: string, rows: readonly ChatEntry[]): { count: number; muted: number } {
        let count = 0;
        let muted = 0;
        for (const r of rows) {
            if (!(Number(r.unread) > 0 || r.marked_unread) || !underTab(id, r)) continue;
            if (isMuted(r)) muted++;
            else count++;
        }
        return { count, muted };
    }
}

/**
 * Run `forget` once the task that is running ends (a macrotask later): a
 * value worked out for one list draw -- Lit's updates of the list and its
 * bars run in that task's microtasks -- is kept for the rest of it and
 * never outlives it, so nothing it read (a mute's expiry, a language) can
 * go stale under it.
 */
export function sameTask(forget: () => void): void {
    setTimeout(forget, 0);
}

/** A contact's one-to-one chat: no room, no private message in one. */
function isContactChat(r: ChatEntry): boolean {
    return !r.groupchat && ((r.kind as string | undefined) ?? 'chat') === 'chat' && !isPm(r);
}

/** A room's own row (a XEP-0045 room or a MIX channel), not a private message in one. */
function isRoom(r: ChatEntry): boolean {
    return !!r.groupchat || (r.kind as string | undefined) === 'muc' || (r.kind as string | undefined) === 'mix';
}

/** A row whose `groups` say its groups: a contact's chat (its roster item's), a room's (its bookmark's). */
function inGroups(r: ChatEntry): boolean {
    return isContactChat(r) || isRoom(r);
}

/** Whether `row` is under tab `id`: All every chat, Groups a room or channel, a group its contacts' chats and its rooms. */
export function underTab(id: string, row: ChatEntry): boolean {
    if (id === 'all') return true;
    if (id === 'groups') return isRoom(row);
    if (!id.startsWith('g:')) return false;
    return inGroups(row) && (row.groups ?? []).includes(id.slice(2));
}

onStoreOpen((store) => {
    for (const key of [SHOW_GROUPS, GROUP_TAB]) void store.settings.read(key).catch(() => '');
    // The search row this browser kept out before Show search bar: the switch on, once.
    void store.settings
        .read(SHOW_SEARCH)
        .then((v) => {
            let kept = '';
            try {
                kept = localStorage.getItem(SEARCH_BAR_KEY) ?? '';
                localStorage.removeItem(SEARCH_BAR_KEY);
            } catch {
                // No storage: nothing kept.
            }
            if (v === '' && kept === '1') store.settings.set(SHOW_SEARCH, '1');
        })
        .catch(() => '');
    chatlistView(store);
});

export function chatlistView(store: Store): ChatlistView {
    return store.feature('chatlist-view', (s) => new ChatlistView(s));
}
