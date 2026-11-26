import type { Tag, TagFilter } from '../protocol/generated/api.js';
import { keyOf } from '../protocol/message-key.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { chatlistView, SHOW_WORKSPACES } from './chatlist-view.js';
import { isMuted } from './mute.js';
import type { OwnPresence } from './own-presence.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { chatKeyOf, normJid, tagMatches } from './tag-filter.js';
import { tags } from './tags.js';
import { t } from '../i18n/index.js';

/**
 * Workspaces (WSP-DESIGN.md; the user, 2026-11-23: "workspaces replace
 * tags", "workspaces are good"): Slack's left rail of views, each switching
 * the whole chat list. A workspace is a synced tag record (state/tags.ts,
 * libtacky's tags.tcl since 1.3.0-rc1) with a symbol, a colour, its own
 * notification setting and rules: accounts taken or left out, kinds of
 * chat and domains taken or left out, chats added or left out by hand. The
 * rule is libtacky's Matches, mirrored by tagMatches (state/tag-filter.ts).
 *
 * Made by themselves, through `tags ensure` (one each, never again once
 * the user removed it, on any device): one per MUX room joined
 * (`room <acc> <room>`), its channels as the chats added (the lobby
 * first), following the room's channel list; leaving the room takes it
 * away (it may come back on a later join).
 *
 * No workspace per account since the drawer (the user, 2026-11-23: "the
 * automatic per-account tiles go"; the accounts are the drawer's, which
 * picks the identity, views/drawer.ts): one the user never changed goes
 * once, everywhere (`#dropAccountTiles`); one per account is the user's
 * to make, with the editor's account rule.
 *
 * One Default workspace (the user, 2026-11-26: "at least one workspace
 * (Default) must always exist"): every chat of every account, a real
 * record (`auto default`) that libtacky makes on the first `workspaces`
 * verb, in place of the Everything tile of 0.9.0-beta7..beta10, synced,
 * renamed and deleted like any other while another one is there; the last
 * one stays (libtacky refuses it too; docs/protocol/tags-0.md §3c).
 *
 * Moved here from lane SL's per-room tag (state/room-tags.ts, gone): that
 * installation setting's room tags become room workspaces once, and the
 * room tags the user removed are dismissed (`tags dismiss`).
 */

/** The old per-room tag map (lane SL), read once to move its tags here, then cleared. */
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
}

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
    const name = isDefault && tag.name === DEFAULT_NAME ? t('Chats') : tag.name;
    return { id: tag.id, name, symbol, color, notify, auto, account, room, filter: f, isDefault, tagName: tag.name };
}

/** The colour a workspace is drawn in: its own, else by what made it. */
export function wsHue(w: Workspace): string {
    return WS_HUES[w.color || (w.room || w.isDefault ? 'purple' : w.account ? 'blue' : 'teal')];
}

/** How loud a setting is, for the loudest of a chat's workspaces. */
const LOUDNESS: Record<Exclude<WsNotify, ''>, number> = { none: 0, mentions: 1, all: 2 };

export class Workspaces extends Observable {
    #store: Store;
    /** Auto keys asked for this session, so a key is ensured once. */
    #asked = new Set<string>();
    #migrated = false;
    #accounts: readonly string[] = [];
    #seen: { wire: readonly Tag[]; list: Workspace[] } | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        tags(store).subscribe(() => {
            this.changed();
            void this.#defaults();
        });
        store.subscribe(() => {
            const { accounts } = store.state;
            // A workspace's accounts (accountsOf) follow the accounts.
            if (accounts !== this.#accounts) {
                this.#accounts = accounts;
                this.changed();
            }
        });
        store.settings.subscribe((key) => {
            if (key === SHOW_WORKSPACES) {
                if (!chatlistView(store).workspacesShown) this.#pulled = false;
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

    /** The rail's tiles: the workspaces. */
    get tiles(): Workspace[] {
        return this.list;
    }

    /** The workspace in front: this device's choice, else the first one. */
    get current(): Workspace | null {
        const tiles = this.tiles;
        const id = tags(this.#store).active;
        return tiles.find((w) => w.id === id) ?? tiles[0] ?? null;
    }

    /** The rail (the bar on a phone) is drawn from two workspaces up, while Show workspaces is on. */
    get railShown(): boolean {
        return this.tiles.length > 1 && chatlistView(this.#store).workspacesShown;
    }

    #pulled = false;

    /**
     * The phone's bar pulled up past the list's end (views/list-pull.ts; the
     * user, 2026-11-26: "pulling up at the bottom opens the workspaces list
     * with +"), there until the list scrolls, a press lands elsewhere or a
     * step back. Only while Show workspaces is on.
     */
    get pulled(): boolean {
        return this.#pulled && chatlistView(this.#store).workspacesShown;
    }

    /**
     * The phone's bar is out only when pulled up, however many workspaces
     * there are (the user, 2026-11-27: "for workspaces: just like search
     * bar, hidden by default"); the desk's rail is `railShown`.
     */
    get barShown(): boolean {
        return this.pulled;
    }

    /** Whether the phone's bar is there to be pulled up: Show workspaces on. */
    get pullable(): boolean {
        return chatlistView(this.#store).workspacesShown;
    }

    /** Bring the pulled bar up, or put it away. */
    reveal(on: boolean): void {
        if (this.#pulled === on) return;
        this.#pulled = on;
        this.changed();
    }

    /** Whether `w` may be deleted: while another workspace is there (libtacky keeps the last). */
    canRemove(w: Workspace): boolean {
        return this.list.length > 1 && this.list.some((x) => x.id === w.id);
    }

    /** Whether `row` (of account `acc`) is under `w`. */
    shows(w: Workspace, row: ChatEntry, acc: string): boolean {
        if (w.room && normJid(acc) !== w.room.acc) return false;
        return tagMatches(w.filter, row, acc);
    }

    /**
     * Put `id` in front. A workspace of one account brings that account to
     * the front too (the header, New chat, the open chat are an account's).
     */
    select(id: string): void {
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
        const list = this.tiles;
        if (list.length < 2) return;
        const at = list.findIndex((w) => w.id === this.current?.id);
        this.select(list[(at + by + list.length) % list.length]!.id);
    }

    nth(n: number): boolean {
        const tiles = this.tiles;
        const w = tiles[n];
        if (!w || tiles.length < 2) return false;
        this.select(w.id);
        return true;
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
     * to Off), `mentions` those with a mention of us.
     */
    unread(w: Workspace): { count: number; muted: number; mentions: number } {
        let count = 0;
        let muted = 0;
        let mentions = 0;
        const front = this.#store.state.activeAccount;
        for (const row of this.#store.state.chats) {
            if (!(Number(row.unread) > 0 || row.marked_unread)) continue;
            if (row.closed) continue;
            if (!this.shows(w, row, chatAcc(row, front))) continue;
            if (isMuted(row) || w.notify === 'none') muted++;
            else count++;
            if (Number(row.unread_mentions) > 0 && w.notify !== 'none') mentions++;
        }
        return { count, muted, mentions };
    }

    /**
     * Whether a message's notice is silenced by the workspaces (WSP-DESIGN
     * §7): the chat's own mute is decided before this (mute.ts); here the
     * loudest setting among the workspaces the chat is in that have one --
     * Off silences, Mentions lets a mention through, All everything. A
     * chat in no workspace with a setting is not silenced.
     */
    silences(acc: string, jid: string, mention: boolean): boolean {
        const row = this.#store.state.chats.find((c) => chatAcc(c, acc) === acc && chatKeyOf(c.jid) === chatKeyOf(jid));
        if (!row) return false;
        let loudest = -1;
        for (const w of this.list) {
            if (!w.notify || !this.shows(w, row, acc)) continue;
            loudest = Math.max(loudest, LOUDNESS[w.notify]);
        }
        if (loudest < 0 || loudest === LOUDNESS.all) return false;
        return loudest === LOUDNESS.none || !mention;
    }

    /** Set `w`'s own notifications ('' for the chats' own). */
    async setNotify(w: Workspace, notify: WsNotify): Promise<void> {
        const { notify: _old, ...rest } = w.filter;
        await tags(this.#store).save({ id: w.id, name: w.name, filter: notify ? { ...rest, notify } : rest });
    }

    /** Mark every chat under `w` read. */
    markAllRead(w: Workspace): void {
        const front = this.#store.state.activeAccount;
        for (const row of this.#store.state.chats) {
            const acc = chatAcc(row, front);
            if (!(Number(row.unread) > 0) || !row.last_message || !this.shows(w, row, acc)) continue;
            this.#store.api.chatMarkRead(acc, row.jid, keyOf(row.last_message));
        }
    }

    // -- pins (the user, 2026-11-23: each workspace its own) ---------------

    /**
     * `w`'s pinned chats in order, as libtacky keeps them (tags.tcl,
     * TagFilter.pins since 1.3.0-rc1): its own list once it has one; a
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

    /** Pin `jid` of `acc` in `w` (at its pins' foot), unpin it, or move it to `place` (1-based) among them: `workspaces pin`/`unpin`/`move`, told back as `<Changed>`. */
    async pin(w: Workspace, acc: string, jid: string, on: boolean): Promise<void> {
        const args = { id: w.id, acc: normJid(acc), jid };
        await (on ? this.#store.api.wire.workspaces.pin(args) : this.#store.api.wire.workspaces.unpin(args));
    }

    async movePin(w: Workspace, acc: string, jid: string, place: number): Promise<void> {
        await this.#store.api.wire.workspaces.move({ id: w.id, acc: normJid(acc), jid, place });
    }

    #pinsSeen = new Map<string, { filter: TagFilter; rows: readonly ChatEntry[]; accounts: readonly string[]; places: Map<string, number> }>();

    /** Remove a workspace the user deleted: an auto one is not made again. */
    async remove(id: string): Promise<void> {
        await tags(this.#store).remove(id);
    }

    // -- MUX rooms ---------------------------------------------------------

    /**
     * The room's channel list was read: its workspace made when there is
     * none (and the user did not remove it), or its chats brought up to the
     * list. `name` names a new one.
     */
    async roomSync(acc: string, room: string, channels: readonly string[], name: string): Promise<void> {
        const t = tags(this.#store);
        if (!t.loaded) return;
        const key = roomKey(acc, room);
        // A leave still taking the old workspace away: the list read before it would keep the one going.
        await this.#leaving.get(key);
        const chats = chatsOf(room, channels);
        const had = this.list.find((w) => w.auto === key);
        try {
            if (had) {
                if (!sameList(had.filter.chats ?? [], chats)) await t.save({ id: had.id, name: had.name, filter: { ...had.filter, chats } });
                return;
            }
            if (this.#asked.has(key)) return;
            this.#asked.add(key);
            await t.ensure(key, name || roomOf(room).split('@')[0]!, { accounts: [normJid(acc)], chats });
        } catch {
            // Not made: the next channel read tries again.
            this.#asked.delete(key);
        }
    }

    /** We left the room (or it is gone): its workspace goes, and may come back on a later join. */
    async roomLeft(acc: string, room: string): Promise<void> {
        const key = roomKey(acc, room);
        this.#asked.delete(key);
        const w = this.list.find((x) => x.auto === key);
        if (!w) return;
        const going = tags(this.#store)
            .remove(w.id, false)
            .catch(() => undefined)
            .finally(() => {
                if (this.#leaving.get(key) === going) this.#leaving.delete(key);
            });
        this.#leaving.set(key, going);
        await going;
    }

    /** Room workspaces on their way out (roomLeft), which a re-join's roomSync waits for. */
    #leaving = new Map<string, Promise<void>>();

    // -- made by themselves -------------------------------------------------

    /**
     * Once the list is read: the room tags of lane SL moved here, and the
     * accounts' own workspaces of before the drawer that the user never
     * changed taken away (`#dropAccountTiles`).
     */
    async #defaults(): Promise<void> {
        const t = tags(this.#store);
        if (!t.loaded || this.#migrated) return;
        this.#migrated = true;
        await this.#migrateRoomTags().catch(() => undefined);
        await this.#dropAccountTiles().catch(() => undefined);
    }

    /**
     * An account's own workspace (`auto account <acc>`, made by 0.9.0-beta7)
     * that still is what it was made as -- that account, nothing else: no
     * pins, notifications, symbol, colour or other rule of the user's, and
     * the name it was made with -- goes, recorded as gone so no device
     * makes it again. One the user changed (renamed too) stays, a
     * workspace like any other.
     */
    async #dropAccountTiles(): Promise<void> {
        const own = this.#store.peekFeature<OwnPresence>('own-presence');
        const made = this.list.filter((w) => w.account && untouchedAccountTile(w, own?.name(w.account) ?? ''));
        for (const w of made) await tags(this.#store).remove(w.id);
    }

    async #migrateRoomTags(): Promise<void> {
        const settings = this.#store.settings;
        const raw = await settings.read(ROOM_TAGS).catch(() => '');
        if (!raw) return;
        let map: Record<string, unknown> = {};
        try {
            const v: unknown = JSON.parse(raw);
            if (v && typeof v === 'object' && !Array.isArray(v)) map = v as Record<string, unknown>;
        } catch {
            // Not JSON: nothing to move.
        }
        const t = tags(this.#store);
        for (const [k, id] of Object.entries(map)) {
            const [acc = '', room = ''] = k.split(' ');
            if (!acc || !room || typeof id !== 'string') continue;
            const key = roomKey(acc, room);
            if (id === '-') await t.dismiss(key);
            else if (t.custom.some((x) => x.id === id)) await t.ensure(key, '', {}, id);
        }
        settings.set(ROOM_TAGS, '');
    }
}

/**
 * An account's own workspace as beta7's `tags ensure` made it: its auto key
 * and that one account, nothing more, named as it was made (the account's
 * own name, `shown` when the page knows it, else its local part).
 */
export function untouchedAccountTile(w: Workspace, shown = ''): boolean {
    const made = [w.account.split('@')[0]!, w.account, shown].filter(Boolean);
    if (!made.includes(w.name)) return false;
    const keys = Object.entries(w.filter).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)).map(([k]) => k);
    const accs = (w.filter.accounts ?? []).map(normJid);
    return keys.every((k) => k === 'auto' || k === 'accounts') && accs.length === 1 && accs[0] === w.account;
}

/**
 * A pin's key, as libtacky's tags.tcl NormPin compares them: the account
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

export function roomKey(acc: string, room: string): string {
    return `room ${normJid(acc)} ${roomOf(room).toLowerCase()}`;
}

/** A room workspace's chats: the lobby first, then its channels in the room's order, each once. */
function chatsOf(room: string, channels: readonly string[]): string[] {
    const lobby = roomOf(room).toLowerCase();
    return [...new Set([lobby, ...channels.map((c) => roomOf(c).toLowerCase())])];
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((x, i) => x === b[i]);
}

onStoreOpen((store) => void workspaces(store));

export function workspaces(store: Store): Workspaces {
    return store.feature('workspaces', (s) => new Workspaces(s));
}
