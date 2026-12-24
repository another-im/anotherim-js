import { keyOf } from '../protocol/message-key.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { chatlistView } from './chatlist-view.js';
import { isMuted } from './mute.js';
import type { OwnPresence } from './own-presence.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { categoryRules, chatKeyOf, normJid, tagMatches, type Tag, type TagFilter, type TagMatch } from './tag-filter.js';
import { isListed } from './chat-actions.js';
import { ACTIVE_KEY, tags } from './tags.js';
import { accountLabel } from './account-color.js';
import { t } from '../i18n/index.js';
import { canOpenWindows, isMainWindow, thisView } from './windows.js';
import { dropSharedPicture, isSharedPicture } from './shared-picture.js';

/**
 * Workspaces (WSP-DESIGN.md): Slack's left rail of views, each switching
 * the whole chat list. A workspace is a record synced across the account's
 * devices (state/tags.ts) with a symbol, a colour, its own
 * notification setting and rules: accounts taken or left out, kinds of
 * chat and domains taken or left out, chats added or left out by hand. The
 * rule is tagMatches (state/tag-filter.ts), tags.tcl's Matches of before.
 *
 * Made by the user alone: the rail's "+", the editor, a chat's
 * "Move to workspace › Create new…". One switch says whether they are
 * used at all: Use workspaces in Settings, Display (Tags.enabled). Off, the
 * list is the account in front's chats (`current` null) and nothing of
 * workspaces is drawn; the workspaces stay in the list. Never set, it reads on while the
 * list has a workspace the user made.
 *
 * The ones older versions made by themselves (one per MUX room, one
 * per account: `auto` room/account) are judged once the list and the chat
 * lists are in (`#migrate`, Tags.migrate): never changed (its
 * name, rules, look, pins, notifications as made: untouchedRoomTile,
 * untouchedAccountTile) they go, as deleted so an older device does not
 * make them again; changed, they become ordinary workspaces.
 *
 * One Default workspace, always: every chat of every account, a real
 * record (`auto default`) made once per installation (Tags), synced,
 * renamed and deleted like any other while another one is there; the last
 * one stays (docs/protocol/tags-0.md §3c).
 */

/** The old per-room tag map: its tags are ordinary workspaces already; the setting is cleared once. */
export const ROOM_TAGS = 'mux_room_tags';

export type WsColor = 'blue' | 'green' | 'teal' | 'purple' | 'pink' | 'red' | 'orange' | 'grey';
export const WS_COLORS: readonly WsColor[] = ['blue', 'green', 'teal', 'purple', 'pink', 'red', 'orange', 'grey'];

/** The palette's colours, readable as a tile under white and as a glyph on a tint, day and night. */
export const WS_HUES: Record<WsColor, string> = {
    blue: '#3d7fe6',
    green: '#2a9a52',
    teal: '#13969a',
    purple: '#8259dd',
    pink: '#d6458f',
    red: '#d9434a',
    orange: '#d97a1e',
    grey: '#7d838d',
};

/** The curated glyphs: monochrome, drawn from the bundled symbol font (styles/app.css), never as colour emoji. */
export const WS_SYMBOLS: readonly string[] = [
    '◆', '●', '■', '▲', '★', '✦', '✚', '♥',
    '♠', '♣', '☀', '☾', '☁', '☂', '⚑', '✈',
    '⚓', '⚙', '⚡', '☕', '♫', '✎', '✉', '⌂',
    '⚕', '⚖', '♻', '☘', '✿', '❄', '⬢', '♞',
    '✂', '⌘', '⚛', '∞', '§', '#', '@', '&',
    'λ', 'Σ', 'Ω', 'π', 'Δ', '☯', '⚘', '✱',
];

export type WsNotify = '' | 'all' | 'mentions' | 'none';

export interface Workspace {
    id: string;
    name: string;
    /** The glyph; '' for one drawn by a picture (an account's, a room's). */
    symbol: string;
    color: WsColor | '';
    notify: WsNotify;
    /** `account <acc>`, `room <acc> <room>`, or '' for one the user made. */
    auto: string;
    /** An account's own workspace: the account. */
    account: string;
    /** A MUX room's workspace: its account and the room. */
    room: { acc: string; jid: string } | null;
    filter: TagFilter;
    /** Default (`auto default`): every chat of every account, its name drawn in the user's language until renamed. */
    isDefault: boolean;
    /** The name as the record keeps it (`name` is drawn: Default's in the user's language). */
    tagName: string;
    /** One line under its name in the list's header ('' for none). */
    description: string;
}

/** Tabbed interface (Settings, Display; this device's): the rail of tabs, a desk's alone. */
export const TABS = 'ui_tabs';
/** An account's tab: its id is this and the account, and it shows that account's chats alone. */
export const ACC_TAB = 'acc:';

/** Default's name as libtacky writes it ("Chats"; libtacky reads its first name, "Default", as this), which the app draws in the user's language. */
export const DEFAULT_NAME = 'Chats';

export function asWorkspace(tag: Tag): Workspace {
    const f = tag.filter;
    const auto = typeof f.auto === 'string' ? f.auto : '';
    const [kind = '', a = '', b = ''] = auto.split(' ');
    const account = kind === 'account' ? a : '';
    const room = kind === 'room' && a && b ? { acc: a, jid: b } : null;
    const color = (WS_COLORS as readonly string[]).includes(f.color ?? '') ? (f.color as WsColor) : '';
    const notify = (['all', 'mentions', 'none'] as const).find((n) => n === f.notify) ?? '';
    const isDefault = auto === 'default';
    const symbol = typeof f.symbol === 'string' && f.symbol ? f.symbol : account || room ? '' : isDefault ? '★' : '◆';
    const name = isDefault && tag.name === DEFAULT_NAME ? t('All chats') : tag.name;
    const description = typeof f.description === 'string' ? f.description : '';
    return { id: tag.id, name, symbol, color, notify, auto, account, room, filter: f, isDefault, tagName: tag.name, description };
}

/** The colour a workspace is drawn in: its own, else by what made it. */
export function wsHue(w: Workspace): string {
    return WS_HUES[w.color || (w.room || w.isDefault ? 'purple' : w.account ? 'blue' : 'teal')];
}

/** How loud a setting is, for the loudest of a chat's workspaces. */
const LOUDNESS: Record<Exclude<WsNotify, ''>, number> = { none: 0, mentions: 1, all: 2 };

export class Workspaces extends Observable {
    #store: Store;
    #migrated = false;
    #accounts: readonly string[] = [];
    #seen: { wire: readonly Tag[]; list: Workspace[] } | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        let on = tags(store).enabled;
        tags(store).subscribe(() => {
            if (tags(store).enabled !== on) {
                on = tags(store).enabled;
                if (!on) this.#pulled = false;
            }
            this.changed();
            void this.#defaults();
            this.#migrateSoon();
            this.#firstSweep();
        });
        store.settings.subscribe((key) => key === TABS && this.changed());
        store.subscribe(() => {
            this.#firstSweep();
            this.#migrateSoon();
            const { accounts } = store.state;
            // A workspace's accounts (accountsOf) follow the accounts.
            if (accounts !== this.#accounts) {
                this.#accounts = accounts;
                this.changed();
            }
        });
    }

    /** Every workspace, Default among them, in the rail's order. */
    get list(): Workspace[] {
        const wire = tags(this.#store).custom;
        if (this.#seen?.wire !== wire) this.#seen = { wire, list: wire.map(asWorkspace) };
        return this.#seen.list;
    }

    get loaded(): boolean {
        return tags(this.#store).loaded;
    }

    /** The dock's tiles: the windows docked in the main window. */
    get tiles(): Workspace[] {
        const list = this.list;
        const wire = tags(this.#store).custom;
        if (this.#tiles?.list !== list || this.#tiles.wire !== wire) {
            const docked = new Set(wire.filter((r) => r.docked).map((r) => r.id));
            this.#tiles = { list, wire, tiles: list.filter((w) => docked.has(w.id)) };
        }
        return this.#tiles.tiles;
    }

    #tiles: { list: Workspace[]; wire: unknown; tiles: Workspace[] } | null = null;

    /** Whether `w` is a window of its own rather than a tile of the dock. */
    undocked(w: Workspace): boolean {
        return tags(this.#store).record(w.id)?.docked === false;
    }

    /** The record this page draws as a window of its own (a window beside the main one's). */
    get own(): Workspace | null {
        const id = thisView();
        return id ? (this.list.find((w) => w.id === id) ?? null) : null;
    }

    /** The Workspaces switch (Settings, Behaviour: Use workspaces): off, Chats alone, no workspace drawn anywhere. */
    get enabled(): boolean {
        return tags(this.#store).enabled;
    }

    /** Turn workspaces on or off, on every device. */
    async setEnabled(on: boolean): Promise<void> {
        await tags(this.#store).setEnabled(on);
    }

    /**
     * The workspace in front: this device's choice, else the first one;
     * null for the account in front's chats alone: with the switch off, an
     * account's tab picked, or an account's own window.
     */
    get current(): Workspace | null {
        if (thisView()) return this.own ?? this.#chatsOnly();
        if (!isMainWindow() || !this.enabled || this.#store.settings.get(ACTIVE_KEY).startsWith(ACC_TAB)) return null;
        const tiles = this.tiles;
        const id = tags(this.#store).active;
        return tiles.find((w) => w.id === id) ?? tiles[0] ?? null;
    }

    #plain: { from: Workspace; w: Workspace } | null = null;

    #chatsOnly(): Workspace | null {
        const d = this.list.find((w) => w.isDefault);
        if (!d) return null;
        if (this.#plain?.from === d) return this.#plain.w;
        const filter: TagFilter = { auto: 'default', ...(Array.isArray(d.filter.pins) ? { pins: d.filter.pins } : {}) };
        const w: Workspace = { ...d, color: '', notify: '', description: '', filter };
        this.#plain = { from: d, w };
        return w;
    }

    /**
     * The desk's rail is drawn while Workspaces is on, from one docked
     * tile up: Default alone has it too, with its "+", or turning the
     * switch on would show nothing (#210). None docked (all in windows of
     * their own), the list's menu has New docked window.
     */
    get railShown(): boolean {
        return isMainWindow() && this.tabbed && this.tabs.length > 1;
    }

    /** Tabbed interface: set, and a desk (Android and a browser have one window). */
    get tabbed(): boolean {
        return canOpenWindows() && this.#store.settings.get(TABS) === '1';
    }

    /** The rail's tabs: the docked workspaces while Workspaces is on, then with Tabbed interface one per account. */
    get tabs(): Workspace[] {
        const accounts = this.tabbed ? this.#store.state.accounts : [];
        const acc = accounts.map((a) => asWorkspace({ id: ACC_TAB + normJid(a), name: accountLabel(this.#store, a), filter: { auto: `account ${normJid(a)}`, accounts: [normJid(a)] } }));
        return [...(this.enabled ? this.tiles : []), ...acc];
    }

    /** The tab in front: the workspace's, or the account in front's. */
    get front(): string {
        return this.current?.id ?? ACC_TAB + normJid(this.#store.state.activeAccount);
    }

    #pulled = false;

    /**
     * The phone's bar pulled up past the list's end (views/list-pull.ts),
     * there until the list scrolls, a press lands elsewhere or a
     * step back. Only while Workspaces is on.
     */
    get pulled(): boolean {
        return this.#pulled && isMainWindow() && chatlistView(this.#store).workspacesShown;
    }

    /**
     * The phone's bar is out only when pulled up, however many workspaces
     * there are, as the search bar; the desk's rail is `railShown`.
     */
    get barShown(): boolean {
        return this.pulled;
    }

    /** Whether the phone's bar is there to be pulled up: Workspaces on. */
    get pullable(): boolean {
        return isMainWindow() && chatlistView(this.#store).workspacesShown;
    }

    /** Bring the pulled bar up, or put it away. */
    reveal(on: boolean): void {
        if (this.#pulled === on) return;
        this.#pulled = on;
        this.changed();
    }

    /** Whether `w` may be deleted: while another workspace is there (Tags keeps the last). */
    canRemove(w: Workspace): boolean {
        return this.list.length > 1 && this.list.some((x) => x.id === w.id);
    }

    /**
     * Whether `row` (of account `acc`) is under `w`: its rules take it, or
     * `w` holds one MUX room alone (muxRoom) and the row is one of that
     * room's chats -- the whole room is the workspace's then.
     */
    shows(w: Workspace, row: ChatEntry, acc: string): boolean {
        return this.#shows(w, w.filter, row, acc);
    }

    /**
     * `shows` by the workspace's rules alone, its filters on the chat's
     * passing state (`unread`, `muted`, `online`) left out: what push mutes
     * follow (state/workspace-mutes.ts), which would otherwise change the
     * very state they test, a mute taking a chat out of a `muted: false`
     * workspace and its lifting putting it back.
     */
    showsByRules(w: Workspace, row: ChatEntry, acc: string): boolean {
        let f = this.#ruleFilters.get(w.filter);
        if (!f) {
            const { unread: _u, muted: _m, online: _o, ...rest } = w.filter;
            f = rest as TagFilter;
            this.#ruleFilters.set(w.filter, f);
        }
        return this.#shows(w, f, row, acc);
    }

    #ruleFilters = new WeakMap<TagFilter, TagFilter>();

    #shows(w: Workspace, filter: TagFilter, row: ChatEntry, acc: string): boolean {
        if (w.room && normJid(acc) !== w.room.acc) return false;
        if (tagMatches(filter, row, acc)) return true;
        const r = this.muxRoom(w);
        return !!r && normJid(acc) === r.acc && ofRoom(row, r.jid);
    }

    /**
     * The one MUX room a workspace holds and nothing else: every chat its rules take now -- its own list, an
     * address pattern or domain -- is that room's lobby or one of its
     * channels, on one account. One with category rules (`room_categories`,
     * a part of a room on purpose) is not. The list draws such a
     * workspace flat, "Mattermost mode" (protocol/mux.ts
     * roomWorkspaceRows), with the room's picture and name in its header;
     * one more chat of anything else and it is nested again. Null for
     * Chats, an account's workspace (soloAccount) and any other; an older
     * version's room workspace not migrated yet (`auto room`) is its room's.
     */
    muxRoom(w: Workspace): { acc: string; jid: string } | null {
        if (w.room) return w.room;
        if (w.isDefault || this.soloAccount(w)) return null;
        const { chats, activeAccount: front } = this.#store.state;
        const seen = this.#muxSeen.get(w.id);
        if (seen && seen.filter === w.filter && seen.chats === chats && seen.front === front) return seen.room;
        const { room, sure } = this.#oneRoom(w, chats, front);
        if (sure) this.#muxSeen.set(w.id, { filter: w.filter, chats, front, room });
        return room;
    }

    #muxSeen = new Map<string, { filter: TagFilter; chats: readonly ChatEntry[]; front: string; room: { acc: string; jid: string } | null }>();

    /** muxRoom's reading; `sure` false while a chat's room could only be told by a channel list not read yet. */
    #oneRoom(w: Workspace, chats: readonly ChatEntry[], front: string): { room: { acc: string; jid: string } | null; sure: boolean } {
        let acc = '';
        let jid = '';
        // A category rule (a support desk's New and In progress) takes part of a room on purpose: its rows of their own, as before.
        if (categoryRules(w.filter.room_categories).length) return { room: null, sure: true };
        const take = (a: string, r: string) => {
            if (!jid) {
                acc = a;
                jid = r;
                return true;
            }
            return acc === a && jid === r;
        };
        // A row libtacky has not marked as the room's yet (no `mux_room`): told by the room's channel list.
        const loose: Array<[ChatEntry, string]> = [];
        for (const row of chats) {
            if (!isListed(row)) continue;
            const a = chatAcc(row, front);
            if (!tagMatches(w.filter, row, a)) continue;
            if (row.mux_room) {
                if (!take(normJid(a), roomOf(row.mux_room).toLowerCase())) return { room: null, sure: true };
            } else loose.push([row, a]);
        }
        if (!jid) return { room: null, sure: true };
        let sure = true;
        for (const [row, a] of loose) {
            if (!row.groupchat || normJid(a) !== acc) return { room: null, sure: true };
            const bare = roomOf(row.jid).toLowerCase();
            if (bare === jid) continue;
            const list = this.#channelsOf(acc, jid);
            if (!list) sure = false;
            if (!list?.includes(bare)) return { room: null, sure };
        }
        return { room: { acc, jid }, sure };
    }

    /** A MUX room's channels as this session read them (state/mux.ts), lower case; null before. */
    #channelsOf(acc: string, room: string): string[] | null {
        const m = this.#store.peekFeature<{ channels?: (acc: string, room: string) => Array<{ jid: string }> | null }>('mux');
        const list = m?.channels ? m.channels(this.#accountOf(acc), room) : null;
        return list ? list.map((c) => c.jid.toLowerCase()) : null;
    }

    /**
     * Put `id` in front. A workspace of one account brings that account to
     * the front too (the header, New chat, the open chat are an account's).
     */
    select(id: string): void {
        if (id.startsWith(ACC_TAB)) {
            const acc = this.#store.state.accounts.find((a) => ACC_TAB + normJid(a) === id);
            if (!acc) return;
            this.#store.settings.set(ACTIVE_KEY, id);
            this.#store.selectAccount(acc);
            this.changed();
            return;
        }
        const w = this.tiles.find((x) => x.id === id);
        if (!w) return;
        tags(this.#store).select(id);
        const only = this.accountsOf(w);
        if (only.length === 1 && only[0] !== this.#store.state.activeAccount) {
            this.#store.selectAccount(only[0]!);
        }
        this.changed();
    }

    /** The workspace `by` places from the one in front (round the ends), or the `n`th (from 0). */
    step(by: number): void {
        const list = this.tabs;
        if (!this.railShown) return;
        const at = list.findIndex((w) => w.id === this.front);
        this.select(list[(at + by + list.length) % list.length]!.id);
    }

    nth(n: number): boolean {
        const w = this.tabs[n];
        if (!w || !this.railShown) return false;
        this.select(w.id);
        return true;
    }

    /** Move docked window `id` to place `to` among the dock's tiles; the windows of their own keep theirs after them. */
    async moveTile(id: string, to: number): Promise<void> {
        const ids = this.tiles.map((w) => w.id).filter((x) => x !== id);
        if (ids.length === this.tiles.length) return;
        ids.splice(Math.max(0, Math.min(to, ids.length)), 0, id);
        await tags(this.#store).order(ids);
    }

    /** Move workspace `id` to place `to` among the workspaces. */
    async move(id: string, to: number): Promise<void> {
        const ids = this.list.map((w) => w.id).filter((x) => x !== id);
        if (ids.length === this.list.length) return;
        ids.splice(Math.max(0, Math.min(to, ids.length)), 0, id);
        await tags(this.#store).order(ids);
    }

    /**
     * The accounts of this device a workspace takes, as the store spells
     * them: a room's its account, else those it names, else every one; never
     * one it leaves out.
     */
    accountsOf(w: Workspace): string[] {
        const all = this.#store.state.accounts;
        const named = w.room ? [w.room.acc] : (w.filter.accounts ?? []).map(normJid);
        const skip = (w.filter.skip_accounts ?? []).map(normJid);
        return all.filter((a) => (!named.length || named.includes(normJid(a))) && !skip.includes(normJid(a)));
    }

    /**
     * The chats under `w` that wait unread, Telegram's folder count: `count`
     * the loud ones, `muted` those muted (or all of them in a workspace set
     * to Off), `mentions` those with a mention of us, `loudMentions` those of them not muted.
     */
    unread(w: Workspace): { count: number; muted: number; mentions: number; loudMentions: number } {
        let count = 0;
        let muted = 0;
        let mentions = 0;
        let loudMentions = 0;
        const front = this.#store.state.activeAccount;
        for (const row of this.#store.state.chats) {
            if (!(Number(row.unread) > 0 || row.marked_unread)) continue;
            if (row.closed) continue;
            if (!this.shows(w, row, chatAcc(row, front))) continue;
            const quiet = isMuted(row) || w.notify === 'none';
            if (quiet) muted++;
            else count++;
            if (Number(row.unread_mentions) > 0 && w.notify !== 'none') {
                mentions++;
                if (!quiet) loudMentions++;
            }
        }
        return { count, muted, mentions, loudMentions };
    }

    /**
     * Whether a message's notice is silenced by the workspaces (WSP-DESIGN
     * §7): the chat's own mute is decided before this (mute.ts); here the
     * loudest setting among the workspaces the chat is in that have one --
     * Off silences, Mentions lets a mention through, All everything. A
     * chat in no workspace with a setting is not silenced.
     */
    silences(acc: string, jid: string, mention: boolean): boolean {
        // Off, there is one list: no workspace's own setting holds.
        if (!this.enabled) return false;
        const row = this.#store.state.chats.find((c) => chatAcc(c, acc) === acc && chatKeyOf(c.jid) === chatKeyOf(jid));
        if (!row) return false;
        let loudest = -1;
        for (const w of this.list) {
            if (!w.notify || !this.shows(w, row, acc)) continue;
            loudest = Math.max(loudest, LOUDNESS[w.notify]);
        }
        if (loudest < 0 || loudest === LOUDNESS.all) return false;
        // Mentions is a room's: a chat with a person has none, and is left alone (issue #302).
        return loudest === LOUDNESS.none || (row.groupchat && !mention);
    }

    /** Set `w`'s own notifications ('' for the chats' own). */
    async setNotify(w: Workspace, notify: WsNotify): Promise<void> {
        const { notify: _old, ...rest } = w.filter;
        await tags(this.#store).save({ id: w.id, name: w.name, filter: notify ? { ...rest, notify } : rest });
    }

    /** Mark every chat under `w` read, a chat marked unread by hand too (the badge counts it). */
    markAllRead(w: Workspace): void {
        const front = this.#store.state.activeAccount;
        for (const row of this.#store.state.chats) {
            const acc = chatAcc(row, front);
            const unread = Number(row.unread) > 0;
            if (!(unread || row.marked_unread) || !this.shows(w, row, acc)) continue;
            // Reading up to the newest message takes the mark away too.
            if (row.last_message) this.#store.api.chatMarkRead(acc, row.jid, keyOf(row.last_message));
            else if (row.marked_unread) this.#store.api.wire.tell.chatlist.mark_unread({ acc, jid: row.jid, on: false });
        }
    }

    // -- pins (each workspace its own) ---------------

    /**
     * `w`'s pinned chats in order (TagFilter.pins): its own list once it has one; a
     * workspace that never had one (every tag of before) shows the account
     * lists' pins (ChatEntry.pinned) of the chats it shows, by place, an
     * equal place in the accounts' order -- the list its first change takes
     * as its own, so every pin of before is a pin of every workspace that
     * shows its chat. Keyed `acc\njid` (pinKey) to the 1-based place.
     */
    pinPlaces(w: Workspace): ReadonlyMap<string, number> {
        const rows = this.#store.state.chats;
        const accounts = this.#store.state.accounts;
        const seen = this.#pinsSeen.get(w.id);
        if (seen && seen.filter === w.filter && seen.rows === rows && seen.accounts === accounts) return seen.places;
        const places = new Map<string, number>();
        const own = w.filter.pins;
        if (Array.isArray(own)) {
            for (const p of own) {
                const k = pinKey(String(p.acc ?? ''), String(p.jid ?? ''));
                if (!places.has(k)) places.set(k, places.size + 1);
            }
        } else {
            const front = this.#store.state.activeAccount;
            const order = accounts.map(normJid);
            const got: { place: number; at: number; key: string }[] = [];
            for (const row of rows) {
                const place = Number(row.pinned ?? 0);
                if (!(place > 0)) continue;
                const acc = chatAcc(row, front);
                if (!this.shows(w, row, acc)) continue;
                got.push({ place, at: order.indexOf(normJid(acc)), key: pinKey(acc, row.jid) });
            }
            got.sort((a, b) => a.place - b.place || a.at - b.at);
            for (const g of got) if (!places.has(g.key)) places.set(g.key, places.size + 1);
        }
        this.#pinsSeen.set(w.id, { filter: w.filter, rows, accounts, places });
        return places;
    }

    /** The 1-based place of chat `jid` of account `acc` among `w`'s pins; 0 for none. */
    pinPlace(w: Workspace, acc: string, jid: string): number {
        return this.pinPlaces(w).get(pinKey(acc, jid)) ?? 0;
    }

    /**
     * Pin `jid` of `acc` in `w` (at its pins' foot) or unpin it (tags.tcl
     * pinChange): the workspace's own list, taken from what it shows now
     * (pinPlaces) on its first change. A change that changes nothing writes
     * nothing.
     */
    async pin(w: Workspace, acc: string, jid: string, on: boolean): Promise<void> {
        const pins = this.#pinList(w);
        const pin = normPin(acc, jid);
        if (!pin) throw new Error(`No chat JID: ${jid}`);
        const k = pinKey(pin.acc, pin.jid);
        const was = pins.findIndex((p) => pinKey(p.acc, p.jid) === k);
        if (on ? was >= 0 : was < 0) return;
        await tags(this.#store).setPins(w.id, on ? [...pins, pin] : pins.filter((_, i) => i !== was));
    }

    /** Move pinned `jid` of `acc` to `place` (1-based) among `w`'s pins; before the first is the first, past the foot the foot. */
    async movePin(w: Workspace, acc: string, jid: string, place: number): Promise<void> {
        const pins = this.#pinList(w);
        const pin = normPin(acc, jid);
        const was = pin ? pins.findIndex((p) => pinKey(p.acc, p.jid) === pinKey(pin.acc, pin.jid)) : -1;
        if (was < 0) throw new Error(`Not pinned in ${w.id}: ${jid}`);
        const to = Math.max(0, Math.min(Math.trunc(place) - 1, pins.length - 1));
        if (to === was) return;
        const next = pins.filter((_, i) => i !== was);
        next.splice(to, 0, pins[was]!);
        await tags(this.#store).setPins(w.id, next);
    }

    /** `w`'s pins as a list: its own, or those it shows from the account lists (pinPlaces). */
    #pinList(w: Workspace): TagMatch[] {
        if (Array.isArray(w.filter.pins)) return w.filter.pins.map((p) => ({ acc: String(p.acc ?? ''), jid: String(p.jid ?? '') }));
        return [...this.pinPlaces(w).keys()].map((k) => {
            const at = k.indexOf('\n');
            return { acc: k.slice(0, at), jid: k.slice(at + 1) };
        });
    }

    #pinsSeen = new Map<string, { filter: TagFilter; rows: readonly ChatEntry[]; accounts: readonly string[]; places: Map<string, number> }>();

    /** Remove a workspace the user deleted: an auto one is not made again. Its wallpaper's shared picture goes too. */
    async remove(id: string): Promise<void> {
        const picture = String(tags(this.#store).list.find((w) => w.id === id)?.filter.wallpaper ?? '').replace(/^image /, '');
        await tags(this.#store).remove(id);
        if (isSharedPicture(picture)) void dropSharedPicture(this.#store.api, picture).catch(() => undefined);
    }

    // -- MUX rooms ---------------------------------------------------------

    /**
     * We left the room (or it is gone): the sweep takes away every
     * workspace left empty -- one of that room alone -- not as deleted.
     * Asked here, after the leave's own requests, for the list to move at
     * once; Tags sweeps again by itself once the rows settle (chatGone).
     */
    async roomLeft(acc: string, room: string): Promise<void> {
        const key = roomKey(acc, room);
        const going = tags(this.#store)
            .sweep()
            .then(() => undefined)
            .finally(() => {
                if (this.#leaving.get(key) === going) this.#leaving.delete(key);
            });
        this.#leaving.set(key, going);
        await going;
    }

    /** Sweeps on their way after a leave (roomLeft). */
    #leaving = new Map<string, Promise<void>>();

    #swept = false;

    /**
     * Once a start, after the list and every account's first chat list
     * came: the sweep of the workspaces that show no chat (a room
     * left, a chat closed while this device was away).
     */
    #firstSweep(): void {
        if (this.#swept) return;
        const { accounts, chatsListed } = this.#store.state;
        if (!tags(this.#store).loaded || !accounts.length || !accounts.every((a) => chatsListed.includes(a))) return;
        this.#swept = true;
        void tags(this.#store).sweep();
    }

    // -- what older versions made by themselves ------------------------------

    /** Once the list is read: the old room tags setting cleared (its tags are ordinary workspaces). */
    async #defaults(): Promise<void> {
        const t = tags(this.#store);
        if (!t.loaded || this.#migrated) return;
        this.#migrated = true;
        const raw = await this.#store.settings.read(ROOM_TAGS).catch(() => '');
        if (raw) this.#store.settings.set(ROOM_TAGS, '');
    }

    #migrateTimer: ReturnType<typeof setTimeout> | null = null;
    #migrating = false;

    /** A migration after the list settles (one per burst of changes). */
    #migrateSoon(): void {
        if (this.#migrateTimer || !this.list.some((w) => w.room || w.account)) return;
        this.#migrateTimer = setTimeout(() => {
            this.#migrateTimer = null;
            void this.#migrate();
        }, 0);
    }

    /**
     * The workspaces older versions made by themselves (a MUX room's,
     * an account's), judged once the list is read again after its last
     * change and every account's chats came: one the user never changed
     * goes (as deleted: an older device does not make it again), one they
     * changed becomes an ordinary workspace (Tags.migrate). One
     * whose name this device cannot tell -- a room with no row here, an
     * account not on this device under another name -- waits for a device
     * that can. An older device may make more: each is judged as it comes.
     */
    async #migrate(): Promise<void> {
        const t = tags(this.#store);
        const { accounts, chatsListed } = this.#store.state;
        if (!t.loaded || !t.enabledCurrent || this.#migrating) return;
        if (!accounts.length || !accounts.every((a) => chatsListed.includes(a))) return;
        const here = new Set(accounts.map(normJid));
        const remove: string[] = [];
        const keep: string[] = [];
        for (const w of this.list) {
            if (w.room) {
                const names = this.#roomNames(w.room.acc, w.room.jid);
                const verdict = untouchedRoomTile(w, names);
                if (verdict) remove.push(w.id);
                else if (!onlyKeys(w, ['auto', 'accounts', 'chats']) || (here.has(w.room.acc) && names.length)) keep.push(w.id);
            } else if (w.account) {
                const mine = here.has(w.account);
                const verdict = untouchedAccountTile(w, mine ? this.#ownName(w.account) : '', mine ? accountLabel(this.#store, this.#accountOf(w.account), '') : '');
                if (verdict) remove.push(w.id);
                else if (!onlyKeys(w, ['auto', 'accounts']) || mine) keep.push(w.id);
            }
        }
        if (!remove.length && !keep.length) return;
        this.#migrating = true;
        try {
            await t.migrate(remove, keep);
        } catch {
            // Not written (a store gone meanwhile): judged again at the next change.
        } finally {
            this.#migrating = false;
        }
    }

    #ownName(acc: string): string {
        return this.#store.peekFeature<OwnPresence>('own-presence')?.name(acc) ?? '';
    }

    /** The names a room's workspace may have been made with: the room's own now (its page, its row; mux.ts roomName). */
    #roomNames(acc: string, room: string): string[] {
        const m = this.#store.peekFeature<{ roomName?: (acc: string, room: string) => string }>('mux');
        const names = new Set<string>();
        const name = m?.roomName ? m.roomName(this.#accountOf(acc), room) : '';
        if (name) names.add(name);
        const r = roomOf(room).toLowerCase();
        for (const c of this.#store.state.chats) {
            if (roomOf(c.jid).toLowerCase() === r && c.name) names.add(c.name);
        }
        return [...names];
    }

    /**
     * The account a workspace is about, for the list's header: an account's
     * own workspace, or one whose only rule is one account (its look,
     * pins and notifications aside); '' for any other (a room's, a mix).
     */
    soloAccount(w: Workspace): string {
        if (w.room || w.isDefault) return '';
        if (w.account) return this.#accountOf(w.account);
        const accs = (w.filter.accounts ?? []).map(normJid);
        if (accs.length !== 1 || !onlyKeys(w, [...LOOK_KEYS, 'accounts'])) return '';
        return this.#accountOf(accs[0]!);
    }

    /** The account as the store spells it. */
    #accountOf(acc: string): string {
        return this.#store.state.accounts.find((a) => normJid(a) === acc) ?? acc;
    }
}

/**
 * An account's own workspace as beta7's `tags ensure` made it: its auto key
 * and that one account, nothing more, named as it was made (the account's
 * own name, `shown` when the page knows it, else its local part).
 */
export function untouchedAccountTile(w: Workspace, shown = '', label = ''): boolean {
    const made = [w.account.split('@')[0]!, w.account, shown, label].filter(Boolean);
    if (!made.includes(w.tagName)) return false;
    const accs = (w.filter.accounts ?? []).map(normJid);
    return onlyKeys(w, ['auto', 'accounts']) && accs.length === 1 && accs[0] === w.account;
}

/**
 * A MUX room's workspace as `tags ensure` made it: its auto key, its
 * account, the room's chats (which follow the room's channel list), named
 * as the room (`shown`: the names the room goes by now) or its JID's local
 * part, nothing more -- no pins, look, notifications or rule of the user's.
 */
export function untouchedRoomTile(w: Workspace, shown: readonly string[] = []): boolean {
    if (!w.room) return false;
    const made = [w.room.jid.split('@')[0]!, w.room.jid, ...shown].filter(Boolean);
    if (!made.includes(w.tagName)) return false;
    const accs = (w.filter.accounts ?? []).map(normJid);
    return onlyKeys(w, ['auto', 'accounts', 'chats']) && accs.length === 1 && accs[0] === w.room.acc;
}

/** A workspace's keys that choose no chat: its look, pins, notifications, description, what made it. */
const LOOK_KEYS = ['auto', 'symbol', 'color', 'notify', 'theme', 'accent', 'shape', 'wallpaper', 'description', 'pins'];

/** Whether `w`'s record has no key but `keys` (an empty value is none). */
function onlyKeys(w: Workspace, keys: readonly string[]): boolean {
    return Object.entries(w.filter)
        .filter(([, v]) => v !== undefined && v !== '' && v !== false && !(Array.isArray(v) && !v.length))
        .every(([k]) => keys.includes(k));
}

/**
 * A pin as a workspace keeps it (tags.tcl NormPin): the account bare and
 * lowercased, the chat JID as the chat list keys it (bare, a room's `?join`
 * kept, a room PM's nick as it is); null for what is no chat.
 */
function normPin(acc: string, jid: string): TagMatch | null {
    const a = normJid(acc);
    const j = jid.trim();
    if (!a || !j || /^(urn:|https:\/\/)/i.test(j)) return null;
    const k = pinKey(a, j);
    return { acc: a, jid: k.slice(k.indexOf('\n') + 1) };
}

/**
 * A pin's key, as tags.tcl NormPin compared them: the account
 * bare and lowercased; the chat JID's bare part lowercased, a room PM's
 * nick as it is, a room's `?join` kept.
 */
export function pinKey(acc: string, jid: string): string {
    let j = jid.trim();
    const join = j.endsWith('?join');
    if (join) j = j.slice(0, -5);
    const slash = j.indexOf('/');
    j = slash < 0 ? j.toLowerCase() : j.slice(0, slash).toLowerCase() + j.slice(slash);
    return `${normJid(acc)}\n${join ? j.split('/')[0] + '?join' : j}`;
}

/** Whether `row` is a chat of MUX room `room` (lower case): its lobby or one of its channels. */
function ofRoom(row: ChatEntry, room: string): boolean {
    return row.mux_room ? roomOf(row.mux_room).toLowerCase() === room : !!row.groupchat && roomOf(row.jid).toLowerCase() === room;
}

export function roomKey(acc: string, room: string): string {
    return `room ${normJid(acc)} ${roomOf(room).toLowerCase()}`;
}

onStoreOpen((store) => {
    void workspaces(store);
    void store.settings.read(TABS).catch(() => '');
});

// A workspace's notification setting reaches push as per-chat mutes.
import './workspace-mutes.js';

export function workspaces(store: Store): Workspaces {
    return store.feature('workspaces', (s) => new Workspaces(s));
}
