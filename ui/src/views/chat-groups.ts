import { t } from '../i18n/index.js';
import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { shownJid } from '../protocol/jid.js';
import { isPm } from '../state/muc-pm.js';
import { isSelfChat } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { contribute } from './menus.js';

/*
 * Groups on a chat row's menu: a group is a folder holding people and
 * rooms alike, as Telegram's folders are (the user, 2026-11-26: "roster
 * groups (just like Telegram folders, compatible both ways with
 * tackygram)"). A contact's groups are its roster item's (`roster item`
 * with the whole list), a room's its bookmark's (`bookmarks set_groups`);
 * libtacky tells a gateway's chat's gateway, so the chat moves between the
 * folders on Telegram too. The chat list's tabs (chatlist-view.ts) show
 * them. A tick puts the chat in or takes it out, the menu staying up; New
 * group… last.
 */

/**
 * A chat whose groups can be set: a roster contact's (not our own), a
 * bookmarked room's, or an MLS channel's, which has no bookmark (libtacky
 * keeps its groups in the account's private list, folders-0 section 3).
 */
export function groupable(acc: string, chat: ChatEntry): boolean {
    if (chat.groupchat) return !isPm(chat) && (chat.source === 'bookmarks' || !!chat.mux_mls);
    return chat.source === 'roster' && (chat.kind ?? 'chat') === 'chat' && !isPm(chat) && !isSelfChat(chat, acc);
}

/** Every group of the account: its contacts' and its rooms', by name. */
export function accountGroups(store: Store, acc: string): string[] {
    const s = store.state;
    const names = new Set<string>();
    if (acc === s.activeAccount) for (const r of s.roster) for (const g of r.groups ?? []) if (g) names.add(g);
    for (const c of s.chats) if (chatAcc(c, s.activeAccount) === acc) for (const g of c.groups ?? []) if (g) names.add(g);
    return [...names].sort((a, b) => a.localeCompare(b));
}

/** Put `chat` in exactly `groups`: the roster item's for a contact, the bookmark's for a room (the private list's for an MLS channel). */
export function setChatGroups(store: Store, acc: string, chat: ChatEntry, groups: string[]): void {
    const list = [...new Set(groups.map((g) => g.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    // A room whose bookmark went meanwhile is refused: nothing to change then.
    if (chat.groupchat) void store.api.wire.bookmarks.set_groups({ acc, jid: chat.jid.replace(/\?join$/, ''), groups: list }).catch(() => undefined);
    else store.api.wire.roster.item({ acc, jid: chat.jid, groups: list });
}

/** The groups menu for `chat` at `at`, ticked where it is in one; `mine` the groups as last asked for. */
function groupsMenu(store: Store, acc: string, chat: ChatEntry, at: { x: number; y: number }, mine: string[]): void {
    const all = [...new Set([...accountGroups(store, acc), ...mine])].sort((a, b) => a.localeCompare(b));
    const items: MenuItem[] = all.map((g) => {
        const has = mine.includes(g);
        return {
            label: g,
            icon: 'group',
            toggle: true,
            checked: has,
            stay: true,
            run: () => {
                const next = has ? mine.filter((x) => x !== g) : [...mine, g];
                setChatGroups(store, acc, chat, next);
                groupsMenu(store, acc, chat, at, next);
            },
        };
    });
    items.push({
        label: t('New group…'),
        icon: 'add',
        separator: items.length > 0,
        run: () => void newGroup(store, acc, chat, mine),
    });
    store.ui.menu({ ...at, title: t('Add to group'), subtitle: chat.name || shownJid(chat.jid), items });
}

async function newGroup(store: Store, acc: string, chat: ChatEntry, mine: string[]): Promise<void> {
    const name = (await store.ui.prompt({ title: t('New group'), label: t('Name'), value: '', confirm: t('Create') }))?.trim();
    if (name) setChatGroups(store, acc, chat, [...mine, name]);
}

export function groupsEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | false {
    if (!groupable(acc, chat)) return false;
    return {
        label: t('Add to group'),
        icon: 'group',
        more: true,
        stay: true,
        run: () => {
            const menu = store.ui.state.menu;
            const at = menu ? { x: menu.x, y: menu.y } : { x: innerWidth / 2, y: innerHeight / 2 };
            groupsMenu(store, acc, chat, at, [...(chat.groups ?? [])]);
        },
    };
}

contribute('chat-row', 255, ({ acc, chat }, store) => [groupsEntry(acc, chat, store)], 'organize');
