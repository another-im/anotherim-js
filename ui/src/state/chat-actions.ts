import type { Drafts } from './drafts.js';
import { refusalRequires } from '../protocol/requires.js';
import { rawReason, reason } from './reason.js';
import { needsAppText } from './requires.js';
import type { Args } from '../protocol/frames.js';
import { chatAcc, isClosedChat, roomOf, sameChat, type ChatEntry } from '../protocol/model.js';
import { parseXmppUri } from '../protocol/xmpp-uri.js';
import type { Store } from './store.js';
import type { DestroyedRoom } from './destroyed-rooms.js';
import { roomAway } from './room-away.js';
import type { RoomRefusal } from './room-refusals.js';
import type { RoomRemoval } from './room-removals.js';
import { CHATLIST_SORT } from './preferences.js';
import type { MenuItem } from './ui.js';
import { t } from '../i18n/index.js';
import { isSelfChat, selfTitle } from './self-chat.js';
import { chatlistView, sameTask } from './chatlist-view.js';
import { pinKey, workspaces, type Workspace } from './workspaces.js';
import { roomMirror } from './room-mirror.js';
import { joiningHere, leavingHere, roomIn } from './rooms-in.js';
import { gateways } from './gateways.js';
import { roomFollow } from './room-follow.js';
import { isNickCharsRefusal, nickCharsRefusal, refusedNickChars } from './nick-chars.js';
import { requestNick } from './own-presence.js';
import { subscriptionRequests } from './requests.js';
import { Observable } from './observable.js';
import { byName, matchesQuery } from './order.js';

/** Where the views have long imported it from. */
export { roomOf } from '../protocol/model.js';

/** XEP-0488: the room hands out invite tokens, which a `?join;password=` link carries. */
const TOKEN_INVITE = 'urn:xmpp:muc-token-invite:0';
/** XEP-0045: the room lets nobody in without its password. */
const PASSWORD_ROOM = 'muc_passwordprotected';

/** How long a join by a link waits for the room to say whether the link's password is its own. */
export const LINK_ASK_MS = 3000;

/** How the chat list orders its rows (`ChatListFilter::SortMode`). */
export type ChatSort = 'activity' | 'name';

/**
 * Everything the chat list can be asked to do to a row, and how it orders
 * them: `ChatListModel`'s edits and `ChatListFilter`'s sort, as one
 * controller (`store.feature('chat-actions', ...)`).
 *
 * Every edit is a **notify**. The roster and bookmark writers are plain
 * tacky methods rather than tackymethods, so they never answer a token -- a
 * request would sit in flight for good (`ChatListModel::sendEdit`). What
 * happened arrives as a `chatlist <Item>` or `<Remove>` instead.
 *
 * The sort is kept like the other preferences (`chatlist_sort`,
 * state/preferences.ts), read from the settings each time so a write from
 * elsewhere moves the list too. What the list shows beyond the
 * conversations of the account in front is the tag in front's to say.
 */
/** A name on a gateway's network, as typed into the search box: `@name`, `@user:server`. */
const AT_NAME = /^@\S{3,}$/;

/** The pause before the gateways are asked who an @name in the search box is. */
export const USERNAME_ASK_MS = 400;

export class ChatActions extends Observable {
    #store: Store;
    #filter = '';
    /**
     * Usernames the list's search finds a contact by, bare JID (lower
     * case) to `@name` (lower case): a gateway contact's name on its network,
     * from their vCard's NICKNAME (contact-info) or from the gateway's own
     * answer to an @name typed into the search box.
     */
    #usernames = new Map<string, string>();
    #askTimer: ReturnType<typeof setTimeout> | undefined;
    /** `account gateway @name` it has answered: not asked again. */
    #answered = new Set<string>();
    /** Watching the gateways while an @name stands, for one that turns out to be linked. */
    #offWait: (() => void) | undefined;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.settings.subscribe((key) => {
            if (key === CHATLIST_SORT) {
                this.changed();
            }
        });
    }

    get sort(): ChatSort {
        return this.#store.settings.get(CHATLIST_SORT, 'activity') === 'name' ? 'name' : 'activity';
    }

    setSort(sort: ChatSort): void {
        if (sort === this.sort) return;
        this.#store.settings.set(CHATLIST_SORT, sort);
    }

    /**
     * The list's search box, as typed. Kept here rather than in the list
     * alone so the keys that step through "the chats as listed" (Ctrl+Tab,
     * Alt+1..9) reach the same rows the reader sees.
     */
    get filter(): string {
        return this.#filter;
    }

    setFilter(text: string): void {
        if (text === this.#filter) return;
        this.#filter = text;
        this.#askUsername(text.trim());
        this.changed();
    }

    /**
     * Remember that `jid` goes by `username` on its network (an `@name`), so
     * the search box finds them by it. Anything not shaped like one is
     * ignored.
     */
    rememberUsername(jid: string, username: string): void {
        const name = username.trim().toLowerCase();
        if (!jid || !AT_NAME.test(name)) return;
        const key = jid.toLowerCase();
        if (this.#usernames.get(key) === name) return;
        this.#usernames.set(key, name);
        if (this.#filter.trim()) this.changed();
    }

    /** The @username `jid` is known by, '' when none. */
    usernameOf(jid: string): string {
        return this.#usernames.get(jid.toLowerCase()) ?? '';
    }

    /**
     * An @name typed into the search box: once the typing pauses, every
     * linked gateway that translates is asked whose it is (jabber:iq:gateway,
     * as Add contact does), and each answer is remembered, so a contact or
     * chat at that address is found by it. Nothing is asked for anything
     * else.
     */
    #askUsername(q: string): void {
        clearTimeout(this.#askTimer);
        this.#askTimer = undefined;
        this.#offWait?.();
        this.#offWait = undefined;
        const acc = this.#store.state.activeAccount;
        if (!acc || !AT_NAME.test(q)) return;
        // The domain's gateways, listed once if nothing has listed them yet.
        const list = gateways(this.#store);
        list.ensure(acc);
        const asked = new Set<string>();
        const ask = () => {
            for (const g of list.lookups(acc)) {
                const key = `${acc} ${g.jid} ${q.toLowerCase()}`;
                if (asked.has(key) || this.#answered.has(key)) continue;
                asked.add(key);
                list.translate(acc, g, q).then(
                    (jid) => {
                        this.#answered.add(key);
                        if (jid) this.rememberUsername(jid, q);
                    },
                    () => {
                        // Nobody by that name there, or the gateway is away: nothing more is found.
                    },
                );
            }
        };
        this.#askTimer = setTimeout(() => {
            this.#askTimer = undefined;
            ask();
            // One whose registration or presence is still being read is asked
            // once it is known to be linked, while the same words stand.
            this.#offWait = list.subscribe(ask);
        }, USERNAME_ASK_MS);
    }

    /**
     * `add`, not `item`: it also asks for the subscription, without which the
     * contact never shows a presence. The name is left out when empty rather
     * than sent blank, which would clear one the roster already holds.
     */
    addContact(acc: string, jid: string, name = ''): void {
        this.#edit('roster', 'add', acc, { jid, ...(name ? { name } : {}), ...requestNick(this.#store, acc) });
        subscriptionRequests(this.#store).added(acc, jid);
    }

    renameContact(acc: string, jid: string, name: string): void {
        this.#edit('roster', 'item', acc, { jid, name });
    }

    removeContact(acc: string, jid: string): void {
        this.#edit('roster', 'remove', acc, { jid });
    }

    /**
     * Joining is a bookmark with autojoin set, which is what makes tacky keep
     * the room joined across reconnects. An empty nick or password is left out
     * for the same reason as a contact's name.
     */
    joinRoom(acc: string, jid: string, nick = '', password = ''): void {
        joiningHere(acc, jid);
        roomFollow(this.#store).joining(acc, jid);
        this.#edit('bookmarks', 'item', acc, {
            jid,
            autojoin: 1,
            ...(nick ? { nick } : {}),
            ...(password ? { password } : {}),
        });
    }

    /**
     * Join the room a `xmpp:room?join;password=X` link names through
     * libtacky's `muc join_by_link`, then bookmark it with autojoin. A
     * XEP-0488 token stays out of the bookmark: a one-shot token kept as the
     * synced bookmark's password would fail every later sign-in's join once
     * it expired (review13 APP-5). A room's real password is kept, as a link
     * joined before join_by_link kept it (`linkPassword`). Resolves to the
     * room's bare JID (`jid` when libtacky names none); rejects with the
     * room's refusal ("The invite link has expired"), bookmarking nothing.
     *
     * The bookmark goes out as the join is answered, with nothing waited for
     * in between: a lock or an end of the app right then would leave the room
     * without one, or without the password it needs, and us out of it from
     * the next connect on. So the room is asked about the password before the
     * join (`LINK_ASK_MS` at most); what it says only later is added.
     */
    async joinByLink(acc: string, jid: string, uri: string, nick = ''): Promise<string> {
        const asked = this.#linkPassword(acc, roomOf(jid).toLowerCase(), uri, false);
        let late: ReturnType<typeof setTimeout> | undefined;
        const known = await Promise.race([asked, new Promise<null>((r) => (late = setTimeout(() => r(null), LINK_ASK_MS)))]);
        clearTimeout(late);
        const room = await this.#store.api.wire.muc.join_by_link({ acc, uri, ...(nick ? { nick } : {}) });
        const joined = String(room || jid).toLowerCase();
        this.joinRoom(acc, joined, nick, known ?? '');
        if (known !== null) return joined;
        // Not answered yet, or not to one outside: asked again from inside.
        const password = (await asked) ?? (await this.#linkPassword(acc, joined, uri, true));
        if (password && roomIn(acc, joined) !== 'left') this.#edit('bookmarks', 'item', acc, { jid: joined, password });
        return joined;
    }

    /**
     * The link's password when it is the room's own password, '' for a
     * XEP-0488 token, told apart as join_by_link does it, by the room's
     * disco#info: a password-protected room that hands out no invite tokens
     * (no urn:xmpp:muc-token-invite:0, so no MUX room either) took it as its
     * password. Null when the room does not say. From outside the room is
     * asked itself, from inside libtacky knows (`muc room_info`).
     */
    async #linkPassword(acc: string, room: string, uri: string, inside: boolean): Promise<string | null> {
        const password = parseXmppUri(uri)?.params.password ?? '';
        if (!password) return '';
        const b = this.#store.backend;
        let features: string[] | null | undefined;
        if (inside) {
            const info = await b.request<{ fetched?: boolean; password_protected?: boolean; features?: string[] }>('muc', 'room_info', { acc, jid: room }).catch(() => null);
            features = info?.fetched ? [...(info.features ?? []), ...(info.password_protected ? [PASSWORD_ROOM] : [])] : null;
        } else features = (await b.request<{ features?: string[] }>('disco', 'info', { acc, jid: room }).catch(() => null))?.features;
        if (!features) return null;
        return features.includes(PASSWORD_ROOM) && !features.includes(TOKEN_INVITE) ? password : '';
    }

    /**
     * Out of the room, its bookmark kept with autojoin off. Its MUC/Sub
     * subscription ends too while rooms are followed by themselves
     * (state/room-follow.ts), unless `keepFollowing` ("Leave, keep
     * following").
     */
    leaveRoom(acc: string, jid: string, keepFollowing = false): void {
        if (!acc || !jid) return;
        leavingHere(acc, jid);
        this.#edit('bookmarks', 'leave', acc, { jid });
        roomFollow(this.#store).left(acc, jid, keepFollowing);
    }

    /** Re-attempt a room we are a member of but were dropped from, membership untouched. */
    forceJoin(acc: string, jid: string): void {
        this.#edit('bookmarks', 'force_join', acc, { jid });
    }

    renameBookmark(acc: string, jid: string, name: string): void {
        this.#edit('bookmarks', 'item', acc, { jid, name });
    }

    /** The bookmark gone, which leaves the room: its subscription goes as a leave's does. */
    removeBookmark(acc: string, jid: string): void {
        if (!acc || !jid) return;
        leavingHere(acc, jid);
        this.#edit('bookmarks', 'remove', acc, { jid });
        roomFollow(this.#store).left(acc, jid);
    }

    /**
     * Remove contact… / Remove bookmark… from any one row's menu or page:
     * the roster item or bookmark gone and its chat closed with it, the
     * view on to the next row as `close` moves it (`follow` false when
     * several go at once). The self chat stays open. The list's own batch
     * verbs (views/chat-batch.ts) remove and close each row themselves.
     */
    removeContactAndClose(acc: string, jid: string, follow = true): void {
        this.removeContact(acc, jid);
        this.#closeRemoved(acc, jid, follow, false);
    }

    /** `jid` the room's or its row's (`?join`): the row closed is the list's own. */
    removeBookmarkAndClose(acc: string, jid: string, follow = true): void {
        this.removeBookmark(acc, jid);
        this.#closeRemoved(acc, jid, follow, true);
    }

    #closeRemoved(acc: string, jid: string, follow: boolean, room: boolean): void {
        if (!acc || !jid || jid === acc) return;
        const s = this.#store.state;
        const row = room
            ? s.chats.find((c) => c.groupchat && roomOf(c.jid) === roomOf(jid) && chatAcc(c, s.activeAccount) === acc)
            : s.chats.find((c) => sameChat(c, acc, jid));
        if (row && isSelfChat(row, acc)) return;
        this.#store.peekFeature<Drafts>('drafts')?.files?.chatGone(acc, row?.jid ?? jid);
        this.close(acc, row?.jid ?? jid, follow);
    }

    /**
     * To the foot of the pinned run, and out of it. tacky answers these,
     * but with nothing the `<Item>` events it provokes do not say -- every
     * pinned row is re-emitted with its new place -- so they go as the
     * other edits do. A room's pin also goes to its bookmark (XEP-0469,
     * state/room-mirror.ts); the order, and a 1:1 chat's pin, stay in
     * `chatlist`'s own synced list.
     */
    pin(acc: string, jid: string): void {
        if (this.#wsPin(acc, jid, true)) return;
        this.#edit('chatlist', 'pin', acc, { jid });
        roomMirror(this.#store).pin(acc, jid, true);
    }

    unpin(acc: string, jid: string): void {
        if (this.#wsPin(acc, jid, false)) return;
        this.#edit('chatlist', 'unpin', acc, { jid });
        roomMirror(this.#store).pin(acc, jid, false);
    }

    /**
     * A pin or unpin in the workspace in front (pinWorkspace): its own
     * pins alone (`workspaces pin`), no other
     * workspace's, nor the account's list or a room's bookmark (both
     * account-wide). False with no workspace: the account's list then.
     */
    #wsPin(acc: string, jid: string, on: boolean): boolean {
        const w = this.pinWorkspace();
        if (!w || !acc || !jid) return false;
        void workspaces(this.#store).pin(w, acc, jid, on).catch(() => undefined);
        return true;
    }

    /**
     * A pinned chat to `place` in the account's pin list, as `pinned`
     * numbers it (the list's Ctrl+drag, `views/pin-drag.ts`): the rows come
     * back re-emitted in their new places; no bookmark changes, a room's
     * pin stays a pin.
     */
    move(acc: string, jid: string, place: number): void {
        if (place < 1) return;
        const w = this.pinWorkspace();
        if (w) {
            void workspaces(this.#store).movePin(w, acc, jid, place).catch(() => undefined);
            return;
        }
        this.#edit('chatlist', 'move', acc, { jid, place });
    }

    /**
     * Close a chat: it leaves the list, its history, roster item or
     * bookmark, pin and mute all kept (`chatlist close`), until a new
     * message arrives in it or it is opened again (`Store.openChat`, which
     * sends `chatlist reopen`). When it is the open chat the view moves on
     * to the row under it in the list, or the one above when it was the
     * last, or to no chat at all -- whichever account that row is of. A
     * room is not left here: that is `leaveAndClose`, which asks first. A
     * chat the list has no row for has none under it: only its pane closes.
     */
    close(acc: string, jid: string, follow = true): void {
        if (!acc || !jid) return;
        const store = this.#store;
        // null: the closed chat is not the open one; undefined: no chat after it.
        let next: ChatEntry | null | undefined = null;
        if (store.state.openChat === jid && store.state.activeAccount === acc) {
            // Several closed at once (chat-batch.ts), where the next one might be the next closed, or a row swiped: only the pane closes.
            if (!follow) {
                this.#edit('chatlist', 'close', acc, { jid });
                store.closeChat();
                return;
            }
            const rows = this.chats(store.state.chats, acc);
            const at = rows.findIndex((c) => sameChat(c, acc, jid));
            next = at >= 0 ? (rows[at + 1] ?? rows[at - 1]) : undefined;
            if (next && sameChat(next, acc, jid)) next = undefined;
        }
        this.#edit('chatlist', 'close', acc, { jid });
        if (next === null) return;
        if (next) void store.openChat(next.jid, chatAcc(next, acc));
        else store.closeChat();
    }

    /**
     * "Leave and close" for a room: leave it (`bookmarks leave`, which
     * turns its autojoin off and keeps the bookmark) and close its chat,
     * once the user has said yes. A room we are not in and not set to
     * join is only closed, without asking: there is nothing to leave.
     * Resolves whether it was closed. `follow` as `close` takes it.
     */
    async leaveAndClose(acc: string, chat: ChatEntry, follow = true): Promise<boolean> {
        if (!inRoom(chat)) {
            this.close(acc, chat.jid, follow);
            return true;
        }
        const room = chat.name || roomOf(chat.jid);
        const ok = await this.#store.ui.confirm({
            title: t('Leave and close {room}?', { room }),
            text: t(
                'The chat leaves your list; its history and bookmark are kept, with auto-join off.',
            ),
            confirm: t('Leave and close'),
            danger: true,
            safeFocus: true,
        });
        if (!ok) return false;
        this.leaveRoom(acc, chat.jid);
        this.close(acc, chat.jid, follow);
        return true;
    }

    /**
     * The close verb as the menus and Ctrl+W offer it: "Leave and close…"
     * for a room we are in, "Close chat" for anything else. The self chat
     * is never closed: it is the one row every account keeps; nor is a row
     * that is only someone's contact request, which goes by its answer
     * (issue #261). `follow` false opens no other chat after it (the row's
     * swipe: the owner, 2026-12-24).
     */
    closeEntry(acc: string, chat: ChatEntry, follow = true): MenuItem | null {
        if (isSelfChat(chat, acc)) return null;
        const s = this.#store.state;
        if (subscriptionRequests(this.#store).pending(acc, chat.jid) && !s.chats.some((c) => sameChat(c, acc, chat.jid))) return null;
        if (chat.groupchat && inRoom(chat)) {
            return { label: t('Leave and close\u2026'), icon: 'logout', danger: true, run: () => void this.leaveAndClose(acc, chat, follow) };
        }
        return { label: t('Close chat'), icon: 'close', run: () => this.close(acc, chat.jid, follow) };
    }

    /**
     * The Tk list's Refresh, which is a re-ask rather than a repaint
     * (`ChatListModel::reload`): the roster and the bookmarks from the
     * server, then the list.
     */
    reload(acc: string): Promise<void> {
        if (!acc) return Promise.resolve();
        this.#store.backend.notify('roster', 'request', { acc });
        this.#store.backend.notify('bookmarks', 'request', { acc });
        return this.#store.refreshChats(acc);
    }

    /**
     * `rows` in the order the list draws them: the self chat first once it
     * is pinned, above the other pins, whatever the sort (unpinned it is any
     * chat, in its place); then the pinned run, in pin order, under either
     * sort -- a pin is
     * where the reader put the chat, not a sort key -- then by activity (the
     * backend's own order, kept by a stable sort) or by name. Each row is
     * judged by its own account; `acc` stands in for a row that carries
     * none (`ChatEntry.acc`), the account in front unless told.
     */
    ordered(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        const under = this.sort === 'activity' ? () => 0 : byName;
        const self = selfFirst(acc);
        return [...rows].sort((a, b) => self(a, b) || byPin(a, b) || under(a, b));
    }

    /**
     * The conversations among `rows` (CHATLIST.md §2), in list order: the
     * address book -- the roster's untouched contacts, the rooms we left --
     * is the picker's, not the list's. The store keeps every row; only the
     * views narrow.
     */
    active(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        return this.ordered(rows.filter(isListed), acc);
    }

    /**
     * What the list shows: the active rows of the account in front alone,
     * narrowed by the search box, as Telegram switches between accounts
     * (the notices still come for every account). The store
     * keeps every account's rows -- the unread total, the notices and
     * the account menu's counts read them -- and only this narrows.
     */
    visible(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        const chats = this.chats(rows, acc);
        return this.#filter.trim() ? [...chats, ...this.contacts(rows, acc)] : chats;
    }

    /**
     * `visible`'s conversations alone: the list's "Chats" section while the
     * search box holds words (the account in front's, past any workspace).
     * Otherwise the workspace in front's rows (state/workspaces.ts); before
     * the workspaces are read, the account in front's.
     */
    chats(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        const q = this.#filter.trim().toLowerCase();
        const mine = this.untagged(rows, acc);
        if (q) return mine.filter((c) => matchesFilter(c, q, acc, this.usernameOf(c.jid), this.#selfName(c, acc)));
        // The groups' tab in front narrows them (state/chatlist-view.ts).
        return chatlistView(this.#store).narrow(this.workspaceRows(rows, acc));
    }

    /** A MUX room page's rows (its channels' chat rows, views/mux-space.ts). */
    pageRows(rows: readonly ChatEntry[], page: { acc: string; jid: string }): ChatEntry[] {
        return this.untagged(rows, page.acc).filter((c) => inRoomPage(c, page.jid));
    }

    /**
     * The workspace in front's rows, from every account it takes
     * (state/workspaces.ts), before the groups' tab: what the groups' bar
     * counts. Before the workspaces are read, the account in front's.
     */
    workspaceRows(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        const ws = workspaces(this.#store);
        const w = this.viewWorkspace();
        if (!w) return this.untagged(rows, acc);
        // Each row's `pinned` is its place among the workspace's own pins
        // (state/workspaces.ts pinPlaces), so the order, the pin glyph, the
        // menus and the Ctrl+drag read the workspace's.
        const places = ws.pinPlaces(w);
        // One list draw asks for these rows four or five times (the rows,
        // the groups' bar and its counts, the swipe's tabs and the one in
        // front), each a filter of every chat by the workspace's rule and a
        // sort: worked out once per task for the same inputs (sameTask).
        const m = this.#wsRows;
        if (m && m.rows === rows && m.acc === acc && m.w === w && m.places === places && m.sort === this.sort) return m.out;
        const mine = rows.filter((c) => isListed(c) && ws.shows(w, c, chatAcc(c, acc))).map((c) => {
            const place = places.get(pinKey(chatAcc(c, acc), c.jid)) ?? 0;
            return (c.pinned ?? 0) === place ? c : { ...c, pinned: place };
        });
        const out = this.ordered(mine, acc);
        this.#wsRows = { rows, acc, w, places, sort: this.sort, out };
        sameTask(() => {
            this.#wsRows = null;
        });
        return out;
    }

    #wsRows: { rows: readonly ChatEntry[]; acc: string; w: Workspace; places: ReadonlyMap<string, number>; sort: string; out: ChatEntry[] } | null = null;

    /**
     * The workspace whose pins the list draws and the pin verbs change
     * (pins are per workspace): the one in front (Chats
     * with Workspaces off); null before the list is read, when the account
     * in front's own list (`chatlist pin`) is the list's.
     */
    pinWorkspace(): Workspace | null {
        // The main window's pins are the accounts' own (`chatlist pin`,
        // synced, a room's bookmark with it); any other window keeps its own.
        const w = this.viewWorkspace();
        return w && !w.isDefault ? w : null;
    }

    /**
     * The workspace whose chats the list shows: the one in front while
     * Workspaces is on; with it off, Chats -- every chat, Default without
     * its rules (state/workspaces.ts current). Null before the list is read
     * (or without Default): the account in front's.
     */
    viewWorkspace(): Workspace | null {
        return workspaces(this.#store).current;
    }

    /**
     * The MUX room the list in front is made of alone (state/workspaces.ts
     * muxRoom): drawn flat, "Mattermost mode", with the room's header; null
     * for any other list.
     */
    viewRoom(): { acc: string; jid: string } | null {
        const w = this.viewWorkspace();
        return w ? workspaces(this.#store).muxRoom(w) : null;
    }

    /** The 1-based place of chat `jid` of `acc` among the pins the list draws (pinWorkspace), 0 for none. */
    pinPlace(acc: string, chat: ChatEntry): number {
        const w = this.pinWorkspace();
        return w ? workspaces(this.#store).pinPlace(w, acc, chat.jid) : Number(chat.pinned ?? 0);
    }

    /** The account in front's conversations, before any workspace or search. */
    untagged(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        return this.active(rows, acc).filter((c) => chatAcc(c, acc) === acc);
    }

    /**
     * What the search finds beyond the conversations: the account in front's rows the
     * list leaves out -- a roster contact never written to, a chat the user
     * closed -- and the roster's items with no row at all, each as a row of
     * its own, by name, the rooms closed after the people. A room we left is the Rooms picker's, not this. No
     * tag applies: a search is asked for by name.
     * Empty while the box is.
     */
    contacts(rows: readonly ChatEntry[], acc = this.#store.state.activeAccount): ChatEntry[] {
        const q = this.#filter.trim().toLowerCase();
        if (!q) return [];
        const mine = rows.filter((c) => chatAcc(c, acc) === acc);
        const out = mine.filter((c) => !isListed(c) && (!c.groupchat || isClosedChat(c)) && matchesFilter(c, q, acc, this.usernameOf(c.jid), this.#selfName(c, acc)));
        const known = new Set(mine.map((c) => c.jid));
        for (const r of this.#store.state.roster) {
            if (known.has(r.jid)) continue;
            known.add(r.jid);
            const c: ChatEntry = {
                jid: r.jid,
                ...(r.name ? { name: r.name } : {}),
                groupchat: false,
                autojoin: false,
                last_activity: 0,
                unread: 0,
                unread_mentions: 0,
                approved: r.approved,
                groups: r.groups,
                source: 'roster',
                ...(r.subscription ? { subscription: r.subscription } : {}),
                acc,
            };
            if (matchesFilter(c, q, acc, this.usernameOf(c.jid), this.#selfName(c, acc))) out.push(c);
        }
        return out.sort((a, b) => Number(a.groupchat) - Number(b.groupchat) || byName(a, b));
    }

    /** Our name for the chat with ourselves, which the search finds it by; '' for any other row (and nothing asked for it). */
    #selfName(c: ChatEntry, acc: string): string {
        return isSelfChat(c, chatAcc(c, acc)) ? selfTitle(this.#store, chatAcc(c, acc)) : '';
    }

    #edit(module: string, method: string, acc: string, args: Args): void {
        if (!acc || !args.jid) return;
        this.#store.backend.notify(module, method, { acc, ...args });
    }
}

/**
 * The rule of CHATLIST.md §2 (`ChatListFilter::isActive`): a chat with a
 * message either way -- `last_message`, or the `last_activity` stamp a
 * backend from before it sends -- a room we are in or meant to be (joined,
 * joining, or set to autojoin; a bookmark we left is the address book), a
 * chat with a draft, or the self chat (a row that exists to be opened).
 */
export function isActive(c: ChatEntry): boolean {
    if (c.last_activity > 0 || c.last_message) return true;
    // A secret chat is listed from its first moment, a request or a start
    // with nothing said yet: it exists to be answered or written in.
    if (c.kind === 'secret') return true;
    if (c.groupchat) {
        if (c.room_state === 'joined' || c.room_state === 'joining') return true;
        if (c.autojoin === true || (c.autojoin as unknown) === 1) return true;
        // Followed by MUC/Sub (state/room-follow.ts): its messages come without a join.
        if (c.followed === true) return true;
    }
    if (draftProbe?.(c)) return true;
    return c.self === 1 || c.self === true;
}

/** Whether a row holds a draft (state/draft-sync.ts sets it): a chat with words waiting is listed. */
let draftProbe: ((c: ChatEntry) => boolean) | null = null;

export function setDraftProbe(fn: ((c: ChatEntry) => boolean) | null): void {
    draftProbe = fn;
}

/**
 * Whether the list of conversations shows the row: an active chat
 * (`isActive`) the user has not closed (`chatlist close`). A closed chat
 * is still the picker's and the contacts', like any other.
 */
export function isListed(c: ChatEntry): boolean {
    return isActive(c) && !isClosedChat(c);
}

/** A room we are in, on our way in, or set to join: one there is something to leave. */
export function inRoom(c: ChatEntry): boolean {
    if (!c.groupchat) return false;
    if (c.room_state === 'joined' || c.room_state === 'joining') return true;
    return c.autojoin === true || (c.autojoin as unknown) === 1;
}

/** A presence dot's tone: presenceTone's, one per show. */
export type PresenceTone = '' | 'good' | 'free' | 'recent' | 'busy' | 'xa' | 'bad';

/**
 * The presence dot's tone for a show (CHATLIST.md §4), each of the five its
 * own: green online, lighter green free to chat, amber away, orange
 * extended away -- only a presence that says so -- red do not disturb,
 * none offline, as for an online presence idle for a day or more
 * (state/idle.ts seenShow's "lapsed": a sleeping device the server still
 * holds, reachable by push or not, never extended away's orange).
 */
export function presenceTone(show: string | undefined): PresenceTone {
    switch (show) {
        // Online by its presence, not confirmed by an idle time or a chat state (state/idle.ts).
        case 'recent':
            return 'recent';
        case 'available':
            return 'good';
        case 'chat':
            return 'free';
        case 'away':
            return 'busy';
        case 'xa':
            return 'xa';
        case 'dnd':
            return 'bad';
        default:
            return '';
    }
}

/**
 * A dot's tone for a words' tone (presenceTone's): the same, but online
 * is one green wherever it comes from -- the "recent" tone stays the
 * status line's words', never a dot's. Every dot -- the chat list's, the
 * chat header's, the contact page's, a member's -- reads its colour here.
 */
export function dotTone(tone: PresenceTone): PresenceTone {
    return tone === 'recent' ? 'good' : tone;
}

/** A presence dot's colour for a tone, as the `.dot--<tone>` classes draw it (views/chat-row-styles.ts), for a dot drawn by a style of its own. */
export function toneColour(tone: string): string {
    switch (dotTone(tone as PresenceTone)) {
        case 'good':
            return 'var(--positive)';
        case 'free':
            return 'var(--presence-chat)';
        case 'busy':
            return 'var(--warning)';
        case 'xa':
            return 'var(--presence-xa)';
        case 'bad':
            return 'var(--negative)';
        default:
            return 'var(--text-dim)';
    }
}

/**
 * The self chat -- any account's, each row judged by its own account --
 * once pinned, before every other row, above the other pins whatever its
 * place among them; unpinned it is an ordinary chat, 0 here, in its place
 * by activity or name. 0 between
 * two rows neither of which is it, or both. `acc` stands in for a row with
 * no account.
 */
export function selfFirst(acc: string): (a: ChatEntry, b: ChatEntry) => number {
    const pinnedSelf = (c: ChatEntry) => (c.pinned ?? 0) > 0 && isSelfChat(c, chatAcc(c, acc));
    return (a, b) => {
        const sa = pinnedSelf(a);
        return sa === pinnedSelf(b) ? 0 : sa ? -1 : 1;
    };
}

/**
 * Whether the search box's `q` (trimmed, lower case) finds `c`: in its name
 * or its JID, in the @username it is known by (`username`, a gateway
 * contact's), and for the chat with oneself also in the name the row
 * shows, ours (`self`, state/self-chat.ts selfName). `acc` stands in for a
 * row with no account of its own.
 */
export function matchesFilter(c: ChatEntry, q: string, acc: string, username = '', self = ''): boolean {
    // A secret chat is found by its contact as the ordinary chat is.
    if (matchesQuery(q, c.name, c.jid, username, c.kind === 'secret' ? c.peer : '')) return true;
    return !!self && isSelfChat(c, chatAcc(c, acc)) && self.toLowerCase().includes(q);
}

/** Pinned before unpinned, and within the run by place; 0 for two chats neither pinned. */
export function byPin(a: ChatEntry, b: ChatEntry): number {
    const pa = a.pinned ?? 0;
    const pb = b.pinned ?? 0;
    if (pa > 0 !== pb > 0) return pa > 0 ? -1 : 1;
    if (pa > 0 && pa !== pb) return pa - pb;
    return 0;
}

export function chatActions(store: Store): ChatActions {
    return store.feature('chat-actions', (s) => new ChatActions(s));
}

/**
 * What the row menu says under a room's title (`ChatRowMenu.qml`
 * `statusLine`). States nobody can do anything about say nothing.
 */
export function roomStatusLine(chat: ChatEntry, verifying = false, destroyed?: DestroyedRoom, refusal?: RoomRefusal): string {
    if (!chat.groupchat) return '';
    if (destroyed) return t('This room was deleted');
    // The room holds our join for its CAPTCHA (state/captcha.ts).
    if (verifying && chat.room_state !== 'joined') return t('Waiting for verification…');
    switch (chat.room_state) {
        case 'error': {
            const reason = joinFailure(chat, refusal);
            // Not over: libtacky joins it again by itself.
            if (roomAway(chat)) return reason;
            return reason ? t('Join failed: {reason}', { reason }) : t('Join failed');
        }
        case 'joining':
            return t('Joining…');
        case 'disconnected':
            return t('Not connected');
        default:
            return '';
    }
}

/** libtacky's own words for every `forbidden`, whatever the room meant by it (bookmarks.tcl JoinErrorText). */
const LIBRARY_BAN = /^You are banned from this room\.?$/;

/**
 * Why a room's join failed, in the interface's words: the stanza error
 * condition libtacky keeps on the row (`room_error`), else its
 * own English words for it (`room_reason`), else ''. `forbidden` is a ban only
 * where the room said so (`refusal`, room-refusals.ts); else its own words.
 */
export function joinFailure(chat: ChatEntry, refusal?: RoomRefusal): string {
    // A channel that requires what this client lacks (its XEP-0045 join refused).
    const needs = refusalRequires(chat);
    if (needs) return needsAppText(needs);
    // The server refused the nick's characters (ejabberd's stringprep, state/nick-chars.ts).
    // With none of them to name, libtacky's nick-not-accepted keeps its own words (below).
    if (
        isNickCharsRefusal(chat.room_error ?? '', chat.room_reason ?? '', chat.nick ?? '') &&
        (chat.room_error !== 'nick-not-accepted' || refusedNickChars(chat.nick ?? '').length > 0)
    )
        return nickCharsRefusal(chat.nick ?? '');
    switch (chat.room_error) {
        case 'registration-required':
            return t('This room is for members only.');
        case 'forbidden':
            if (refusal?.banned) return t('You are banned from this room.');
            return refusal?.text || (LIBRARY_BAN.test(chat.room_reason ?? '') ? '' : (chat.room_reason ?? '')) || t('You may not join this room now.');
        case 'conflict':
            return t('Someone in this room already uses your nickname.');
        case 'not-authorized':
            return t('This room needs a password, or the one saved is wrong.');
        case 'service-unavailable':
            return t('The room is full or not taking anyone now.');
        case 'item-not-found':
            return t('This room does not exist.');
        case 'gone':
            return t('This room no longer exists.');
        case 'remote-server-not-found':
        case 'remote-server-timeout':
            return t("The room's server did not answer.");
        case 'jid-malformed':
            return t('The room does not take this nickname.');
        case 'nick-not-accepted':
            return nickNotAcceptedText();
        default:
            return chat.room_reason ?? '';
    }
}

/**
 * A nick the server cannot read (libtacky 1.3.8: the join's text
 * `nick_not_accepted`, the room's `room_error` `nick-not-accepted`):
 * ejabberd refuses any emoji newer than Unicode 3.2 in a nick.
 */
function nickNotAcceptedText(): string {
    return t('The server does not accept this nickname. Try one without emoji.');
}

/**
 * A refused join's text for a toast: libtacky's `nick_not_accepted` in the
 * interface's words, any other refusal as `errorText` gives it.
 */
export function joinErrorText(err: unknown): string {
    const text = rawReason(err).split('\n')[0]!.trim();
    if (LIBRARY_BAN.test(text)) return t('You may not join this room now.');
    return text === 'nick_not_accepted' ? nickNotAcceptedText() : reason(err);
}

/**
 * What stands in the way of writing to a room, or null when nothing does:
 * a join that failed (with its reason, and for a nickname in use or refused
 * the offer of another), or a room we are out of and not set to join. A room on its
 * way in, or set to join (autojoin, which the next connect or the bookmark
 * fetch joins), takes the composer as ever: libtacky writes a message after
 * the join presence, so the room takes it once we are in, and an OMEMO one
 * waits for the members' keys. So does a room whose service is away for now
 * (room-away.ts): libtacky keeps what is written till it is back. An account that is not connected is no
 * room's business: its sends wait, a room's for the join (RetryPending).
 */
export interface RoomGate {
    why: string;
    /** The join was tried and refused, or the room banned us: "Try again" rather than "Join". */
    failed: boolean;
    /** The nickname was in use or refused (`NICK_REFUSALS`): another can be picked. */
    nick: boolean;
    /** The room wants a password (`not-authorized`): asked for, and the join tried with it. */
    password?: boolean;
    /** The room asks a CAPTCHA before it lets us in: "Verify…" brings its dialog back. */
    verify?: boolean;
    /**
     * A room we follow without being in it (MUC/Sub, state/room-follow.ts):
     * its messages come, a message of ours needs a join -- "Join to write".
     */
    followed?: boolean;
    /**
     * A room we are not in and not set to join (left, or unfollowed): its
     * gate, with Join, stands in for the composer, no field under it, as a
     * followed room's does (interop #57). A refused join keeps the
     * disabled composer and its draft.
     */
    left?: boolean;
    /**
     * The room was destroyed (state/destroyed-rooms.ts): Remove, and "Go to
     * the new room" when its owner named one, in place of Join -- a join
     * would make the room again, empty.
     */
    destroyed?: DestroyedRoom;
    /** What whoever destroyed the room or put us out of it gave as the reason: their words, not ours. */
    reason?: string;
}

/**
 * The join refusals another nickname may get past, as Conversations reads
 * them: one in use (`conflict`), and one the room will not take -- too long,
 * not allowed (`policy-violation`, `not-acceptable`) or not a valid resource
 * (`jid-malformed`, and libtacky's `nick-not-accepted`: one the server cannot
 * read). The room's own words stay the reason.
 */
const NICK_REFUSALS = new Set(['conflict', 'policy-violation', 'not-acceptable', 'jid-malformed', 'nick-not-accepted']);

/** A room that put us out (state/room-removals.ts), in a line: who did it, when the room says. */
export function removalText({ how, actor }: RoomRemoval): string {
    switch (how) {
        case 'kicked':
            return actor ? t('You were kicked from this room by {nick}.', { nick: actor }) : t('You were kicked from this room.');
        case 'banned':
            return actor ? t('You were banned from this room by {nick}.', { nick: actor }) : t('You were banned from this room.');
        case 'unmembered':
            return t('You are no longer a member of this room.');
        case 'members-only':
            return t('This room is now for members only.');
        case 'shutdown':
            return t("The room's server shut down.");
        case 'dropped':
            return t('The room lost its connection to you.');
    }
}

export function roomGate(chat: ChatEntry, connected: boolean, verifying = false, destroyed?: DestroyedRoom, removed?: RoomRemoval, asked = false, refusal?: RoomRefusal): RoomGate | null {
    if (!chat.groupchat) return null;
    // Said whether or not the account is connected: nothing brings it back.
    if (destroyed && chat.room_state !== 'joined' && chat.room_state !== 'joining') {
        return { why: t('This room was deleted.'), failed: false, nick: false, destroyed, ...(destroyed.reason ? { reason: destroyed.reason } : {}) };
    }
    if (!connected) return null;
    // The join waits for our answer (state/captcha.ts): nothing goes to the room till then.
    if (verifying && chat.room_state !== 'joined') {
        return { why: t('This room asks you to verify before it lets you in.'), failed: false, nick: false, verify: true };
    }
    if (roomAway(chat, removed, asked)) return null;
    // Not in it: how the room put us out, when it did (state/room-removals.ts).
    const out = {
        why: removed ? removalText(removed) : t('You are not in this room.'),
        failed: removed?.how === 'banned',
        nick: false,
        ...(removed?.reason ? { reason: removed.reason } : {}),
    };
    switch (chat.room_state) {
        case 'error':
            return {
                why: joinFailure(chat, removed?.how === 'banned' ? { banned: true, text: '' } : refusal) || t('The room did not let you in.'),
                failed: true,
                nick: NICK_REFUSALS.has(chat.room_error ?? '') || isNickCharsRefusal(chat.room_error ?? '', chat.room_reason ?? '', chat.nick ?? ''),
                ...(chat.room_error === 'not-authorized' ? { password: true } : {}),
            };
        case 'disconnected':
            return out;
        case 'joined':
        case 'joining':
            return null;
        default:
            if (chat.autojoin === true || (chat.autojoin as unknown) === 1) return null;
            // A followed room's row comes from its subscription, with no room state of its own.
            if (chat.followed === true && !removed) return { why: t('Following, not joined.'), failed: false, nick: false, followed: true };
            if (chat.room_state === 'idle') return { ...out, left: true };
            return null;
    }
}

/** Whether a row is one of MUX room `room`'s (lower case): a channel of it, or its lobby. */
function inRoomPage(c: ChatEntry, room: string): boolean {
    return (!!c.mux_room && roomOf(c.mux_room).toLowerCase() === room) || (!!c.groupchat && roomOf(c.jid).toLowerCase() === room);
}
