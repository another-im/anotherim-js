import { chatAcc, chatKey, readable, roomOf, type ChatEntry } from '../protocol/model.js';
import { isLobby, isMux } from '../protocol/mux.js';
import { shownJid } from '../protocol/jid.js';
import { t, tc, tn } from '../i18n/index.js';
import { chatActions, inRoom } from '../state/chat-actions.js';
import { chatlistView } from '../state/chatlist-view.js';
import { chatSelection } from '../state/chat-selection.js';
import { isPm } from '../state/muc-pm.js';
import { MUTE_CHOICES, isMutedByUser, mutes } from '../state/mute.js';
import { mux } from '../state/mux.js';
import { isSecret } from '../state/secret-chat.js';
import { isMtproto } from '../state/mtproto.js';
import { isSelfChat, selfTitle } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import { joinRow } from '../state/telegram-open.js';
import type { MenuItem } from '../state/ui.js';
import { holdsAll, setMembership, workspaceTargets } from '../state/workspace-membership.js';
import { accountGroups, groupable, setChatGroups } from './chat-groups.js';
import { muteChoiceLabel } from './quiet-actions.js';

/*
 * The chat list's verbs over one chat or many. The row menu (contacts.ts)
 * takes the one-chat entries from here; the selection bar (chat-list.ts)
 * takes `batchItems` over the picked rows.
 *
 * Each kind of row has one way out (`exitEntry`), asked first only where
 * something is undone:
 * - a contact, a stranger, a private message: Close chat;
 * - a room we are in: Leave and close… (the bookmark kept, auto-join off);
 *   one we are out of: Close chat;
 * - a MUX room's lobby while a member: Leave room… (the room and all its
 *   channels; its workspace goes if that was all it showed); a MUX
 *   channel: as a room;
 * - the chat with oneself: none.
 * and at most one red removal (`removeEntry`): a contact's Remove…, a
 * plain room's Remove bookmark… (left, the bookmark gone and the row
 * closed, in one go).
 */

/** What a chat row is, for its menu. */
export type RowKind = 'self' | 'contact' | 'stranger' | 'pm' | 'secret' | 'room' | 'mux-lobby' | 'mux-channel';

export function rowKind(acc: string, chat: ChatEntry): RowKind {
    if (isSelfChat(chat, acc)) return 'self';
    if (isSecret(chat) || isMtproto(chat)) return 'secret';
    if (isPm(chat)) return 'pm';
    if (chat.groupchat) {
        if (isMux(chat)) return isLobby(chat) ? 'mux-lobby' : 'mux-channel';
        return 'room';
    }
    return chat.source === 'roster' ? 'contact' : 'stranger';
}

/** The MUX room of a row of one, bare and lowercased. */
function muxRoomOf(chat: ChatEntry): string {
    return roomOf(chat.mux_room ?? chat.jid).toLowerCase();
}

/** Whether we are a member of the MUX room a lobby row is of. */
function muxMember(store: Store, acc: string, chat: ChatEntry): boolean {
    return mux(store).member(acc, muxRoomOf(chat)) || inRoom(chat);
}

// -- one chat ------------------------------------------------------------------

/** Select: the list's selection mode, this row picked. */
export function selectEntry(acc: string, chat: ChatEntry, store: Store): MenuItem {
    return { label: t('Select'), icon: 'check', run: () => chatSelection(store).start(chatKey(acc, chat.jid)) };
}

/**
 * Join, for a room we are not in: a join that also remembers it (auto-join
 * on), or for one set to join and dropped, the join asked again. One item
 * in place of the old Join tick and Force join request.
 */
export function joinEntry(acc: string, chat: ChatEntry, store: Store): MenuItem | null {
    // Not in it now: set to join and dropped (Join asks again), or not set to join at all.
    if (!chat.groupchat || isPm(chat) || chat.room_state === 'joined' || chat.room_state === 'joining') return null;
    const actions = chatActions(store);
    if (isLobby(chat) && isMux(chat)) {
        if (muxMember(store, acc, chat)) return null;
        return { label: t('Join'), icon: 'login', run: () => joinRow(store, acc, chat.jid, () => void mux(store).join(acc, muxRoomOf(chat))) };
    }
    return { label: t('Join'), icon: 'login', run: () => joinRow(store, acc, chat.jid, () => (chat.autojoin ? actions.forceJoin(acc, chat.jid) : actions.joinRoom(acc, chat.jid))) };
}

/** The chat's one way out (see the top of this file); null for the chat with oneself. `follow` false opens no other chat after it. */
export function exitEntry(acc: string, chat: ChatEntry, store: Store, follow = true): MenuItem | null {
    const kind = rowKind(acc, chat);
    if (kind === 'self') return null;
    if (kind === 'mux-lobby' && muxMember(store, acc, chat)) {
        return { label: t('Leave room…'), icon: 'logout', danger: true, run: () => void leaveMux(store, [{ acc, chat }]) };
    }
    return chatActions(store).closeEntry(acc, chat, follow);
}

/** The red removal: Remove… for a contact, Remove bookmark… for a plain room; none for the rest. */
export function removeEntry(acc: string, chat: ChatEntry, store: Store, remove: (store: Store, acc: string, chat: ChatEntry) => Promise<void>): MenuItem | null {
    const kind = rowKind(acc, chat);
    if (kind === 'contact') return { label: t('Remove…'), icon: 'trash', danger: true, run: () => void remove(store, acc, chat) };
    if (kind === 'room' && chat.source === 'bookmarks') {
        return { label: t('Remove bookmark…'), icon: 'trash', danger: true, run: () => void deleteBookmarks(store, [{ acc, chat }]) };
    }
    return null;
}

/** A chat and its account. */
export interface Target {
    acc: string;
    chat: ChatEntry;
}

function nameOf(store: Store, { acc, chat }: Target): string {
    if (isSelfChat(chat, acc)) return selfTitle(store, acc);
    if (isMux(chat) && isLobby(chat)) return mux(store).roomName(acc, muxRoomOf(chat)) || chat.name || shownJid(roomOf(chat.jid));
    return chat.name || shownJid(roomOf(chat.jid));
}

/**
 * Remove bookmark…: asked once (the rooms named), then each room left, its
 * bookmark removed and its chat closed.
 */
export async function deleteBookmarks(store: Store, rooms: readonly Target[]): Promise<boolean> {
    if (!rooms.length) return false;
    const one = rooms.length === 1;
    const ok = await store.ui.confirm({
        title: one ? t('Remove bookmark') : t('Remove bookmarks'),
        text: t('You leave the room and its chat closes.'),
        ...(one ? {} : { list: rooms.map((r) => nameOf(store, r)) }),
        confirm: t('Remove'),
        danger: true,
        safeFocus: true,
    });
    if (!ok) return false;
    const actions = chatActions(store);
    for (const { acc, chat } of rooms) {
        actions.removeBookmarkAndClose(acc, chat.jid, one);
    }
    return true;
}

/**
 * Leave room… for MUX rooms: asked once, then each room left with all its
 * channels (state/mux.ts `leave`, which lets libtacky's sweep take away a
 * workspace left empty) and its rows closed.
 */
export async function leaveMux(store: Store, lobbies: readonly Target[]): Promise<boolean> {
    if (!lobbies.length) return false;
    const one = lobbies.length === 1;
    const ok = await store.ui.confirm({
        title: one ? t('Leave room') : tn('Leave {n} room?', 'Leave {n} rooms?', lobbies.length),
        text: one ? t('Leave {room} and all its channels?', { room: nameOf(store, lobbies[0]!) }) : t('You leave each room and all its channels.'),
        ...(one ? {} : { list: lobbies.map((r) => nameOf(store, r)) }),
        confirm: t('Leave'),
        danger: true,
        safeFocus: true,
    });
    if (!ok) return false;
    const m = mux(store);
    const actions = chatActions(store);
    for (const { acc, chat } of lobbies) {
        const room = muxRoomOf(chat);
        const rows = m.rowsOf(acc, room);
        const why = await m.leave(acc, room);
        if (why) {
            store.ui.toast(why);
            continue;
        }
        for (const c of rows.length ? rows : [chat]) actions.close(acc, c.jid, false);
    }
    return true;
}

// -- Move to workspace › -------------------------------------------------------

/**
 * Move to workspace ›: the workspaces but Chats, each ticked where it has
 * every one of `targets`; a tick puts them in or takes them out (the menu
 * stays up), Create new… last opens the editor with them already added.
 * Only while Use workspaces (Settings, Behaviour) is on.
 */
export function workspaceEntry(store: Store, targets: readonly Target[], separator = false): MenuItem | null {
    if (!targets.length || !chatlistView(store).workspacesShown) return null;
    // A private message in a room is nobody's address: the editor offers none either.
    if (targets.some(({ chat }) => isPm(chat))) return null;
    return {
        label: t('Show in window'),
        icon: 'folder',
        more: true,
        stay: true,
        ...(separator ? { separator: true } : {}),
        run: () => workspaceMenu(store, targets),
    };
}

function menuAt(store: Store): { x: number; y: number; above?: number; up?: boolean } {
    const m = store.ui.state.menu;
    if (!m) return { x: innerWidth / 2, y: innerHeight / 2 };
    return { x: m.x, y: m.y, ...(m.above === undefined ? {} : { above: m.above }), ...(m.up ? { up: true } : {}) };
}

function subtitleOf(store: Store, targets: readonly Target[]): string {
    return targets.length === 1 ? nameOf(store, targets[0]!) : tn('{n} chat', '{n} chats', targets.length);
}

export function workspaceMenu(store: Store, targets: readonly Target[], at = menuAt(store)): void {
    const rows = targets.map((x) => ({ ...x.chat, acc: x.acc }));
    const fallback = store.state.activeAccount;
    const items: MenuItem[] = workspaceTargets(store).map((w) => {
        const has = holdsAll(store, w, rows, fallback);
        return {
            label: w.name,
            icon: 'folder',
            toggle: true,
            checked: has,
            stay: true,
            run: () => {
                void setMembership(store, w, rows, !has, fallback)
                    .then(() => {
                        if (store.ui.state.menu) workspaceMenu(store, targets, at);
                    })
                    .catch(() => store.ui.toast(t('Not saved')));
            },
        };
    });
    items.push({
        label: t('Create new…'),
        icon: 'add',
        separator: items.length > 0,
        run: () => {
            store.ui.open('workspace-editor', { chats: targets.map(({ acc, chat }) => ({ acc, jid: chat.jid })) });
            chatSelection(store).clear();
        },
    });
    store.ui.menu({ ...at, title: t('Show in window'), subtitle: subtitleOf(store, targets), items });
}

// -- Add to group › (many) -----------------------------------------------------

/** Add to group ›, for a selection: the groups of their accounts, ticked where all are in one; New group… last. */
export function groupsBatchEntry(store: Store, targets: readonly Target[]): MenuItem | null {
    const can = targets.filter(({ acc, chat }) => groupable(acc, chat));
    if (!can.length) return null;
    return { label: t('Add to group'), icon: 'group', more: true, stay: true, run: () => groupsBatchMenu(store, can) };
}

function groupsBatchMenu(store: Store, targets: readonly Target[], at = menuAt(store)): void {
    // Each target's groups as last asked for: a roster push may come after the redraw.
    const now = new Map(targets.map((x) => [chatKey(x.acc, x.chat.jid), [...(x.chat.groups ?? [])]]));
    const draw = () => {
        const names = new Set<string>();
        for (const acc of new Set(targets.map((x) => x.acc))) for (const g of accountGroups(store, acc)) names.add(g);
        for (const gs of now.values()) for (const g of gs) names.add(g);
        const items: MenuItem[] = [...names]
            .sort((a, b) => a.localeCompare(b))
            .map((g) => {
                const has = targets.every((x) => now.get(chatKey(x.acc, x.chat.jid))!.includes(g));
                return {
                    label: g,
                    icon: 'group',
                    toggle: true,
                    checked: has,
                    stay: true,
                    run: () => {
                        for (const x of targets) {
                            const k = chatKey(x.acc, x.chat.jid);
                            const mine = now.get(k)!;
                            const next = has ? mine.filter((y) => y !== g) : mine.includes(g) ? mine : [...mine, g];
                            if (next !== mine) {
                                now.set(k, next);
                                setChatGroups(store, x.acc, x.chat, next);
                            }
                        }
                        draw();
                    },
                };
            });
        items.push({
            label: t('New group…'),
            icon: 'add',
            separator: items.length > 0,
            run: () => void newGroupFor(store, targets, now),
        });
        store.ui.menu({ ...at, title: t('Add to group'), subtitle: subtitleOf(store, targets), items });
    };
    draw();
}

async function newGroupFor(store: Store, targets: readonly Target[], now: Map<string, string[]>): Promise<void> {
    const name = (await store.ui.prompt({ title: t('New group'), label: t('Name'), value: '', confirm: t('Create'), required: true }))?.trim();
    if (!name) return;
    for (const x of targets) {
        const mine = now.get(chatKey(x.acc, x.chat.jid)) ?? [];
        if (!mine.includes(name)) setChatGroups(store, x.acc, x.chat, [...mine, name]);
    }
    chatSelection(store).clear();
}

// -- the selection -------------------------------------------------------------

/** The picked rows of the list, as targets (rows gone meanwhile left out). */
export function pickedTargets(store: Store, rows: readonly ChatEntry[], fallback: string): Target[] {
    const by = new Map(rows.map((c) => [chatKey(chatAcc(c, fallback), c.jid), c]));
    const out: Target[] = [];
    for (const k of chatSelection(store).keys) {
        const c = by.get(k);
        if (c) out.push({ acc: chatAcc(c, fallback), chat: c });
    }
    return out;
}

/** Pin or Unpin: Unpin when every picked row is pinned, else Pin for the ones that are not. */
export function pinBatch(store: Store, targets: readonly Target[]): MenuItem | null {
    const can = targets.filter(({ acc, chat }) => !isSelfChat(chat, acc));
    if (!can.length) return null;
    const actions = chatActions(store);
    const all = can.every(({ acc, chat }) => actions.pinPlace(acc, chat) > 0);
    return {
        label: all ? t('Unpin') : t('Pin'),
        icon: 'pushPin',
        run: () => {
            for (const { acc, chat } of can) {
                const pinned = actions.pinPlace(acc, chat) > 0;
                if (all) actions.unpin(acc, chat.jid);
                else if (!pinned) actions.pin(acc, chat.jid);
            }
            chatSelection(store).clear();
        },
    };
}

/** Mute ›, the mute sheet's durations for them all; Unmute when every one is muted. */
export function muteBatch(store: Store, targets: readonly Target[]): MenuItem | null {
    const can = targets.filter(({ acc, chat }) => !isSelfChat(chat, acc));
    if (!can.length) return null;
    const m = mutes(store);
    if (can.every(({ chat }) => isMutedByUser(chat))) {
        return {
            label: tc('chat row swipe', 'Unmute'),
            icon: 'volumeUp',
            run: () => {
                for (const { acc, chat } of can) m.unmute(acc, chat.jid);
                chatSelection(store).clear();
            },
        };
    }
    return {
        label: tc('chat row swipe', 'Mute'),
        icon: 'notificationsOff',
        more: true,
        stay: true,
        run: () =>
            store.ui.menu({
                ...menuAt(store),
                title: tc('chat row swipe', 'Mute'),
                subtitle: subtitleOf(store, can),
                items: MUTE_CHOICES.map((c) => ({
                    label: muteChoiceLabel(c.id),
                    icon: 'notificationsOff',
                    run: () => {
                        for (const { acc, chat } of can) if (!isMutedByUser(chat)) m.mute(acc, chat.jid, c.until);
                        chatSelection(store).clear();
                    },
                })),
            }),
    };
}

/** Mark read, for the picked rows with unread messages or marked unread. */
export function readBatch(store: Store, targets: readonly Target[]): MenuItem | null {
    const can = targets.filter(({ chat }) => readable(chat));
    if (!can.length) return null;
    return {
        label: t('Mark read'),
        icon: 'doneAll',
        run: () => {
            for (const { acc, chat } of can) store.api.chatRead(acc, chat);
            chatSelection(store).clear();
        },
    };
}

/** Close: every picked chat off the list; rooms we are in left first, asked once. The chat with oneself stays. */
export function closeBatch(store: Store, targets: readonly Target[]): MenuItem | null {
    const can = targets.filter(({ acc, chat }) => !isSelfChat(chat, acc));
    if (!can.length) return null;
    return { label: t('Close'), icon: 'close', separator: true, run: () => void closeMany(store, can) };
}

export async function closeMany(store: Store, targets: readonly Target[]): Promise<boolean> {
    const rooms = targets.filter(({ chat }) => chat.groupchat && inRoom(chat));
    if (rooms.length) {
        const ok = await store.ui.confirm({
            title: tn('Close {n} chat?', 'Close {n} chats?', targets.length),
            text: rooms.length === 1 ? t('You leave the room; its bookmark is kept.') : t('You leave the rooms among them; their bookmarks are kept.'),
            list: rooms.map((r) => nameOf(store, r)),
            confirm: t('Close'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return false;
    }
    const actions = chatActions(store);
    for (const { acc, chat } of targets) {
        if (chat.groupchat && inRoom(chat)) actions.leaveRoom(acc, chat.jid);
        actions.close(acc, chat.jid, false);
    }
    chatSelection(store).clear();
    return true;
}

/**
 * Delete…: asked once with the count and the names. Contacts are removed
 * from the roster, plain rooms' bookmarks deleted, MUX rooms left with
 * their channels; each chat closes. Strangers' and private chats just
 * close. Messages stay (no protocol deletes them).
 */
export function deleteBatch(store: Store, targets: readonly Target[]): MenuItem | null {
    const can = targets.filter(({ acc, chat }) => !isSelfChat(chat, acc));
    if (!can.length) return null;
    return { label: t('Delete…'), icon: 'trash', danger: true, separator: true, run: () => void deleteMany(store, can) };
}

/** What Delete… does to `targets`, in words that fit what is selected: contacts, rooms, both, or only chats that close. */
function deleteText(store: Store, targets: readonly Target[]): string {
    const contacts = targets.filter(({ acc, chat }) => rowKind(acc, chat) === 'contact').length;
    const rooms = targets.filter(({ acc, chat }) => {
        const kind = rowKind(acc, chat);
        return (kind === 'room' && chat.source === 'bookmarks') || (kind === 'mux-lobby' && muxMember(store, acc, chat)) || (chat.groupchat && inRoom(chat));
    }).length;
    if (contacts && rooms) return t('Contacts are removed, rooms left and their bookmarks deleted.');
    // One or more, not a plural by count: the words name no number (a Russian "one" is 21 too).
    if (contacts) return contacts === 1 ? t('The person is removed from your contacts.') : t('They are removed from your contacts.');
    if (rooms) return rooms === 1 ? t('You leave the room; its bookmark is deleted.') : t('You leave the rooms; their bookmarks are deleted.');
    return targets.length === 1 ? t('The chat closes; its messages stay on this device.') : t('The chats close; their messages stay on this device.');
}

export async function deleteMany(store: Store, targets: readonly Target[]): Promise<boolean> {
    const ok = await store.ui.confirm({
        title: tn('Delete {n} chat?', 'Delete {n} chats?', targets.length),
        text: deleteText(store, targets),
        list: targets.map((x) => nameOf(store, x)),
        confirm: t('Delete'),
        danger: true,
        safeFocus: true,
    });
    if (!ok) return false;
    const actions = chatActions(store);
    const m = mux(store);
    const lobbies = new Map<string, Target>();
    for (const x of targets) {
        const { acc, chat } = x;
        const kind = rowKind(acc, chat);
        if (kind === 'contact') actions.removeContact(acc, chat.jid);
        else if (kind === 'room' && chat.source === 'bookmarks') actions.removeBookmark(acc, chat.jid);
        else if (kind === 'mux-lobby' && muxMember(store, acc, chat)) lobbies.set(`${acc} ${muxRoomOf(chat)}`, x);
        else if (chat.groupchat && inRoom(chat)) actions.leaveRoom(acc, chat.jid);
        actions.close(acc, chat.jid, false);
    }
    for (const { acc, chat } of lobbies.values()) {
        const room = muxRoomOf(chat);
        const rows = m.rowsOf(acc, room);
        if (!(await m.leave(acc, room))) for (const c of rows) actions.close(acc, c.jid, false);
    }
    chatSelection(store).clear();
    return true;
}

/**
 * The selection's verbs, the bar's ⋮ menu (chat-list.ts): Move to
 * workspace ›, Add to group ›, Pin, Mute, Mark read; Close; Delete….
 */
export function batchItems(store: Store, targets: readonly Target[]): MenuItem[] {
    return [
        workspaceEntry(store, targets),
        groupsBatchEntry(store, targets),
        pinBatch(store, targets),
        muteBatch(store, targets),
        readBatch(store, targets),
        closeBatch(store, targets),
        deleteBatch(store, targets),
    ].filter((i): i is MenuItem => !!i);
}
