import type { ChatEntry } from '../protocol/model.js';
import { chatAcc } from '../protocol/model.js';
import { wireBool } from '../protocol/coerce.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { onAccountRemoved } from './per-account.js';
import { MovingError, syncStore, type SyncStore } from './sync.js';
import { mtprotoJid1 } from './secret-chat.js';
import { autoId, categoryRules, normAuto, normJid, tagMatches, type PickedOn, type Tag, type TagCategoryRule, type TagFilter, type TagMatch } from './tag-filter.js';

export { chatKeyOf, globToRegExp, tagMatches } from './tag-filter.js';

/*
 * The workspaces' records (state/workspaces.ts draws them; WSP-DESIGN.md):
 * named sets of rules with a symbol, a colour, a notification setting and
 * pins, one list for every account at once. Until libtacky 1.3 they were its
 * tags.tcl; now they are this app's JSON in each account's sync store
 * (state/sync.ts, ns `shared`, key `workspaces`), the same value in every
 * account's:
 *
 *   {"enabled": bool, "enabled_ts": µs,
 *    "workspaces": [{"id", "name", "filter": TagFilter, "ts": µs}, ...],
 *    "removed": [{"id", "ts"}], "gone": [{"key", "ts"}]}
 *
 * The array's order is the rail's. libtacky stores and merges the value as
 * one entry (last writer wins); two devices' lists, or two accounts' copies,
 * are merged here as tags.tcl's Merge did (mergeWorkspaces): each workspace
 * at the version with the newer `ts`, unless a removal stamped no older
 * names it; the gone auto keys united; the switch as last set; the order of
 * the newer list, a workspace only the other has after the one it follows
 * there. What the merge makes and an account lacks is written back there
 * (another device wrote meanwhile, an account came later). A change made
 * here gives each workspace it changes a fresh `ts`, past every stamp seen,
 * and is written to every account whose copy was read.
 *
 * An account's copy is read only once libtacky's move of the older nodes
 * into its store is done (SyncStore.migrated): before that the store may
 * not hold the moved list yet, and a list written then would win over it.
 * With no account read, `loaded` is false and every change is refused
 * (MovingError); `moving` says why.
 *
 * The workspace in front is this device's alone (the installation setting
 * tags_active), never synced. Default (`auto default`, DEFAULT_ID) is made
 * once per installation, first, and again whenever the list is left empty;
 * the last workspace cannot be removed. There are no built-in tags any more:
 * `list` and `custom` are the same.
 */

/** The sync store key of the records. */
export const WORKSPACES_KEY = 'workspaces';
/** The installation setting: the id of the workspace in front on this device. */
export const ACTIVE_KEY = 'tags_active';
/** The installation setting: 1 once Default was made here (tags.tcl's workspaces_default, which an upgraded installation already has). */
export const DEFAULT_KEY = 'workspaces_default';
/** Default's id on every device: `t` and the first 8 hex digits of SHA-1("default"). */
export const DEFAULT_ID = 't7505d64a';
/** Default's name as written; the app draws it in the user's language until renamed. */
export const DEFAULT_NAME = 'Chats';
/**
 * The installation settings an older version kept beside the tags because
 * libtacky refused a key it did not know: the ids whose "Offline contacts"
 * switch was on (a JSON list), and the accounts each tag's hand-picked chats
 * were picked on (`{ "<tag id>": PickedOn }`). Folded once into the records
 * (`online`, `chat_accounts`, `exclude_accounts`) and cleared.
 */
export const TAG_ONLINE = 'tag_online';
export const TAG_PICKED_ON = 'tag_picked_on';

/** A removal is remembered this long (tags.tcl's PruneRemoved). */
const REMOVED_KEEP_US = 180 * 86400 * 1_000_000;
/** A workspace changed this recently that never had a chat is kept empty (tags.tcl's YOUNG_US). */
const YOUNG_US = 86400 * 1_000_000;
/** A burst of chats going is swept once, this long after the last. */
const SWEEP_MS = 1500;

export interface WsRecord {
    id: string;
    name: string;
    filter: TagFilter;
    /** The record's last change, µs on the sync store's clock; 1 for a Default nobody changed. */
    ts: number;
}

export interface WsValue {
    enabled?: boolean;
    /** When the switch was last set; 0 or absent for never (the switch then reads as UserMade says). */
    enabled_ts?: number;
    workspaces: WsRecord[];
    removed: Array<{ id: string; ts: number }>;
    gone: Array<{ key: string; ts: number }>;
}

/** The criteria that pick chats (tags.tcl's SELECTOR_KEYS). */
const SELECTOR_KEYS = ['groups', 'jid', 'kind', 'bot', 'channel', 'types', 'domains'] as const;
/** The filter keys this version knows; any other a record carries is kept as it came. */
const FILTER_KEYS = [
    'accent', 'accounts', 'auto', 'bot', 'channel', 'chat_accounts', 'chats', 'color', 'description', 'domains', 'exclude', 'exclude_accounts',
    'groups', 'jid', 'kind', 'muted', 'notify', 'online', 'pins', 'room_categories', 'shape', 'skip_accounts', 'skip_domains', 'skip_types',
    'symbol', 'theme', 'types', 'unread', 'wallpaper',
];
const TYPES = ['people', 'bots', 'groups', 'channels', 'rooms', 'secret'];
const COLORS = ['blue', 'green', 'teal', 'purple', 'pink', 'red', 'orange', 'grey'];
const NOTIFY = ['all', 'mentions', 'none'];
const BOOL_KEYS = ['unread', 'muted', 'bot', 'channel', 'online'];

export class Tags extends Observable {
    #store: Store;
    #sync: SyncStore;
    /** The merge of every read account's copy, Default put in. */
    #value: WsValue = emptyValue();
    #list: readonly Tag[] = [];
    #loaded = false;
    /** The active id as kept (ACTIVE_KEY). */
    #active = '';
    #activeRead = false;
    #floorRead = false;
    #folded = false;
    #folding = false;
    #soon = false;
    // Empty workspaces (Sweep): the chats seen go this session ("acc chat"),
    // the accounts removed here, the workspaces a sweep found showing a chat.
    #went = new Set<string>();
    #had = new Set<string>();
    #accsGone = new Set<string>();
    #sweepTimer: ReturnType<typeof setTimeout> | null = null;
    /** "acc chat" of every live row of a listed account, as last seen: one that leaves it went. */
    #live: Set<string> | null = null;
    #liveRows: readonly ChatEntry[] | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#sync = syncStore(store);
        this.#sync.on(WORKSPACES_KEY, (_acc, key) => {
            if (key === WORKSPACES_KEY) this.#recomputeSoon();
        });
        // An account read for the first time (with no value: nothing told) moves the merge too.
        this.#sync.subscribe(() => this.#recomputeSoon());
        let accounts: readonly string[] = [];
        store.subscribe((s) => {
            if (s.accounts !== accounts) {
                accounts = s.accounts;
                this.#recomputeSoon();
            }
            this.#watchRows();
        });
        store.settings.subscribe((key, value) => {
            if (key !== ACTIVE_KEY || value === this.#active) return;
            this.#active = value;
            this.changed();
        });
        onAccountRemoved(store.backend, (acc) => this.accountGone(acc));
    }

    /** Whether a copy of the list was read from an account at least once: a workspace missing from it is gone. */
    get loaded(): boolean {
        return this.#loaded;
    }

    /** Whether the list waits for libtacky's move into an account's store (no copy read, one account's move not done). */
    get moving(): boolean {
        if (this.#loaded) return false;
        return this.#store.state.accounts.some((a) => this.#sync.loaded(a) && !this.#sync.migrated(a));
    }

    /** A change before any copy was read would be lost to the first read: refused. */
    #ready(): void {
        if (!this.#loaded) throw new MovingError();
    }

    /** Every workspace, in the rail's order; [] until read. */
    get list(): readonly Tag[] {
        return this.#list;
    }

    /** The same as `list` (there are no built-in tags any more). */
    get custom(): readonly Tag[] {
        return this.#list;
    }

    /** The records as kept, with their stamps (for a test, a view of the sync). */
    get value(): WsValue {
        return this.#value;
    }

    /**
     * The Workspaces switch (Settings, Behaviour's Use workspaces): as set
     * on any device, else on while the list has a workspace the user made
     * with a colour or a symbol (tags.tcl's UserMade).
     */
    get enabled(): boolean {
        const v = this.#value;
        if ((v.enabled_ts ?? 0) > 0) return !!v.enabled;
        return userMade(v);
    }

    /** Whether `enabled` is the list's own (the list was read): a migration waits for it. */
    get enabledCurrent(): boolean {
        return this.#loaded;
    }

    /** Turn workspaces on or off, for every device. */
    async setEnabled(on: boolean): Promise<void> {
        this.#ready();
        const v = this.#value;
        if ((v.enabled_ts ?? 0) > 0 && !!v.enabled === on) return;
        const next = cloneValue(v);
        next.enabled = on;
        next.enabled_ts = this.#fresh();
        void this.#commit(next);
    }

    /** The id in front on this device: the one chosen while it names a workspace, else the first; '' with none. */
    get active(): string {
        const list = this.#list;
        if (this.#active && list.some((x) => x.id === this.#active)) return this.#active;
        return list[0]?.id ?? '';
    }

    /** Read every account's copy again (the store-open hook), the active id and the installation's Default mark. */
    async refresh(): Promise<void> {
        const settings = this.#store.settings;
        const [active] = await Promise.all([settings.read(ACTIVE_KEY).catch(() => ''), settings.read(DEFAULT_KEY).catch(() => ''), this.#sync.ready()]);
        this.#active = settings.get(ACTIVE_KEY, active);
        this.#activeRead = true;
        this.#floorRead = true;
        this.#recompute();
    }

    /** Put a workspace in front, on this device alone. */
    select(id: string): void {
        if (id === this.#active || !this.#list.some((x) => x.id === id)) return;
        this.#setActive(id);
    }

    #setActive(id: string): void {
        this.#active = id;
        this.#store.settings.set(ACTIVE_KEY, id);
        this.changed();
    }

    /**
     * Make a workspace (no id) or change one, name and filter whole (tags.tcl
     * `set`): the filter normalised and checked, `auto` and `pins` the
     * record's own whatever was sent, a key this version does not know that
     * the record carries kept. Resolves with the workspace as kept, already
     * in `list`; rejects with the refusal (an empty name, a bad value) for
     * `errorText`.
     */
    async save(input: { id?: string; name: string; filter: TagFilter }): Promise<Tag> {
        const name = String(input.name ?? '').trim();
        if (!name) throw new Error('A workspace needs a name');
        const given = input.filter && typeof input.filter === 'object' && !Array.isArray(input.filter) ? (input.filter as Record<string, unknown>) : null;
        if (!given) throw new Error('A workspace filter is an object');
        this.#ready();
        const v = this.#value;
        const id = input.id ?? '';
        const at = id ? v.workspaces.findIndex((w) => w.id === id) : -1;
        if (id && at < 0) throw new Error(`No such workspace: ${id}`);
        const old = at >= 0 ? v.workspaces[at] : undefined;
        const filter = strictFilter(given, old?.filter);
        const next = cloneValue(v);
        const rec: WsRecord = { id: id || newId(v), name, filter, ts: old?.ts ?? 0 };
        if (old) next.workspaces[at] = rec;
        else next.workspaces.push(rec);
        void this.#commit(next);
        return this.#list.find((x) => x.id === rec.id) ?? { id: rec.id, name, filter };
    }

    /**
     * Remove a workspace (tags.tcl `remove`): the last one stays; an older
     * version's own one (an `auto` room or account) is remembered as gone so
     * an older device does not make it again; the one in front falls back.
     */
    async remove(id: string): Promise<void> {
        this.#ready();
        const v = this.#value;
        const at = v.workspaces.findIndex((w) => w.id === id);
        if (at < 0) throw new Error(`No such workspace: ${id}`);
        if (v.workspaces.length === 1) throw new Error(`The last workspace cannot be removed: ${id}`);
        const next = cloneValue(v);
        const auto = normAuto(v.workspaces[at]!.filter.auto);
        const fresh = this.#fresh();
        if (auto && auto !== 'default') markGone(next, auto, fresh);
        next.workspaces.splice(at, 1);
        keepSwitch(v, next, fresh);
        void this.#commit(next, { fresh });
        if (this.#active === id) this.#setActive(this.#list[0]?.id ?? '');
    }

    /** Put the workspaces in the order of `ids`; the rest keep their places after them. An id that is no workspace is refused. */
    async order(ids: readonly string[]): Promise<void> {
        this.#ready();
        const v = this.#value;
        const out: WsRecord[] = [];
        for (const id of ids) {
            const w = v.workspaces.find((x) => x.id === id);
            if (!w) throw new Error(`No such workspace: ${id}`);
            if (!out.includes(w)) out.push(w);
        }
        const all = [...out, ...v.workspaces.filter((w) => !out.includes(w))];
        if (all.every((w, i) => w === v.workspaces[i])) return;
        const next = cloneValue(v);
        next.workspaces = all.map((w) => ({ ...w }));
        void this.#commit(next, { order: true });
    }

    /** A workspace's own pins, whole (Workspaces' pin, unpin and move work them out). */
    async setPins(id: string, pins: readonly TagMatch[]): Promise<void> {
        this.#ready();
        const v = this.#value;
        const at = v.workspaces.findIndex((w) => w.id === id);
        if (at < 0) throw new Error(`No such workspace: ${id}`);
        const next = cloneValue(v);
        const rec = next.workspaces[at]!;
        rec.filter = sortKeys({ ...rec.filter, pins: pins.map((p) => ({ acc: p.acc, jid: p.jid })) });
        void this.#commit(next);
    }

    /**
     * The workspaces an older version made by itself (`auto` room or
     * account), judged by the host (tags.tcl `migrate`): `remove` those
     * never changed, `keep` the others as ordinary workspaces (`auto`
     * dropped, the account and a room's own chat written out). Both keys are
     * remembered as gone. One to remove that carries anything the user gave
     * it is kept instead. Answers what was done.
     */
    async migrate(remove: readonly string[], keep: readonly string[]): Promise<{ removed: string[]; kept: string[] }> {
        this.#ready();
        const v = this.#value;
        const removed: string[] = [];
        const kept: string[] = [];
        if (!remove.length && !keep.length) return { removed, kept };
        const next = cloneValue(v);
        const fresh = this.#fresh();
        const out: WsRecord[] = [];
        for (const w of next.workspaces) {
            const auto = normAuto(w.filter.auto);
            const kind = auto.split(' ')[0];
            if ((kind !== 'room' && kind !== 'account') || (!remove.includes(w.id) && !keep.includes(w.id))) {
                out.push(w);
                continue;
            }
            markGone(next, auto, fresh);
            if (remove.includes(w.id) && !userTouched(w.filter, auto)) {
                removed.push(w.id);
                continue;
            }
            kept.push(w.id);
            out.push({ ...w, filter: ordinary(w.filter, auto) });
        }
        if (!removed.length && !kept.length) return { removed, kept };
        next.workspaces = out;
        void this.#commit(next, { fresh });
        if (removed.includes(this.#active)) this.#fallBack();
        return { removed, kept };
    }

    /** The one in front gone: Default, else the first. */
    #fallBack(): void {
        const list = this.#list;
        this.#setActive(list.some((x) => x.id === DEFAULT_ID) ? DEFAULT_ID : (list[0]?.id ?? ''));
    }

    // -- empty workspaces (tags.tcl Sweep) ------------------------------------

    /** A chat of account `acc` stopped being one of the list's (a row gone, closed, a room left): a sweep soon. */
    chatGone(acc: string, chat: string): void {
        const a = normJid(acc);
        const c = normChat(chat);
        if (!a || !c) return;
        this.#went.add(`${a} ${c}`);
        this.#sweepSoon();
    }

    /** Account `acc` was removed from this device: a workspace of its chats alone goes at the sweep. */
    accountGone(acc: string): void {
        const a = normJid(acc);
        if (!a) return;
        this.#accsGone.add(a);
        this.#sweepSoon();
    }

    #sweepSoon(): void {
        if (this.#sweepTimer) clearTimeout(this.#sweepTimer);
        this.#sweepTimer = setTimeout(() => {
            this.#sweepTimer = null;
            void this.sweep();
        }, SWEEP_MS);
    }

    /** The rows of the listed accounts, kept for chatGone: a live row that leaves goes. */
    #watchRows(): void {
        const { chats, chatsListed, activeAccount } = this.#store.state;
        if (chats === this.#liveRows) return;
        this.#liveRows = chats;
        const listed = new Set(chatsListed.map(normJid));
        const now = new Set<string>();
        for (const row of chats) {
            const a = normJid(chatAcc(row, activeAccount));
            if (listed.has(a) && liveRow(row)) now.add(`${a} ${normChat(row.jid)}`);
        }
        const was = this.#live;
        this.#live = now;
        if (!was) return;
        for (const k of was) {
            if (now.has(k)) continue;
            // An account no longer listed (removed, signing out) is accountGone's, not its every chat's.
            const a = k.slice(0, k.indexOf(' '));
            if (!listed.has(a)) continue;
            this.#went.add(k);
            // A MUX room left takes its channels with it, rows of their own or not.
            for (const c of this.#channelsOf(a, k.slice(k.indexOf(' ') + 1))) this.#went.add(`${a} ${c}`);
            this.#sweepSoon();
        }
    }

    /** A MUX room's channels as this session read them (state/mux.ts), bare and lowercased; none for any other chat. */
    #channelsOf(acc: string, room: string): string[] {
        const m = this.#store.peekFeature<{ channels?: (acc: string, room: string) => Array<{ jid: string }> | null }>('mux');
        if (!m?.channels) return [];
        const a = this.#store.state.accounts.find((x) => normJid(x) === acc) ?? acc;
        return (m.channels(a, room) ?? []).map((c) => normChat(c.jid));
    }

    /**
     * Remove every workspace that shows no chat (tags.tcl Sweep,
     * tags-0.md §3f), not as deleted (an older auto one as gone). Kept:
     * Default; one that shows a live chat, or may on an account whose list is
     * not read yet; one whose rules may take a chat yet; one changed in the
     * last 24 hours that never had a chat this session knows of. A chat
     * named by hand counts as there unless this session saw it go. The one in
     * front, removed, gives way to Default. Toasts the names; answers them.
     */
    async sweep(): Promise<{ id: string; name: string }[]> {
        const v = this.#value;
        if (!this.#loaded || !v.workspaces.length) return [];
        const { accounts, chats, chatsListed, activeAccount } = this.#store.state;
        const here = accounts.map(normJid);
        const listed = new Set(chatsListed.map(normJid));
        const unknown = here.filter((a) => !listed.has(a));
        const rows = new Map<string, Array<{ row: ChatEntry; live: boolean }>>();
        for (const a of here) if (listed.has(a)) rows.set(a, []);
        for (const row of chats) {
            const a = normJid(chatAcc(row, activeAccount));
            rows.get(a)?.push({ row, live: liveRow(row) });
        }
        const now = Date.now() * 1000;
        const going: WsRecord[] = [];
        for (const w of v.workspaces) {
            const f = w.filter;
            if (f.auto === 'default') continue;
            if (this.#occupied(f, rows, unknown)) {
                this.#had.add(w.id);
                continue;
            }
            if (this.#ruleStands(f, rows, here, unknown)) continue;
            if (w.ts > now - YOUNG_US && !this.#hadChat(w.id, f)) continue;
            going.push(w);
        }
        if (!going.length) return [];
        const next = cloneValue(v);
        const fresh = this.#fresh();
        for (const w of going) {
            const auto = normAuto(w.filter.auto);
            if (auto && auto !== 'default') markGone(next, auto, fresh);
        }
        const ids = new Set(going.map((w) => w.id));
        next.workspaces = next.workspaces.filter((w) => !ids.has(w.id));
        keepSwitch(v, next, fresh);
        void this.#commit(next, { fresh });
        if (ids.has(this.#active)) this.#fallBack();
        const names = going.map((w) => w.name);
        this.#store.ui.toast(names.length === 1 ? t('Removed empty workspace {name}', { name: names[0]! }) : t('Removed empty workspaces: {names}', { names: names.join(', ') }));
        return going.map((w) => ({ id: w.id, name: w.name }));
    }

    /** tags.tcl Occupied: shows a live chat, may on an account not read, or names by hand a chat not seen go. */
    #occupied(f: TagFilter, rows: Map<string, Array<{ row: ChatEntry; live: boolean }>>, unknown: readonly string[]): boolean {
        if (unknown.some((a) => covers(f, a))) return true;
        // Presence is no rule of the record's: an "Offline contacts" workspace is not empty while everyone is away.
        const rule = f.online ? { ...f, online: false } : f;
        for (const [a, list] of rows) {
            if (!covers(f, a)) continue;
            for (const { row, live } of list) if (live && tagMatches(rule, row, a)) return true;
        }
        for (const c of picked(f)) {
            let went = false;
            for (const a of rows.keys()) {
                if (this.#went.has(`${a} ${c}`)) {
                    went = true;
                    break;
                }
            }
            if (!went) return true;
        }
        return false;
    }

    /** tags.tcl HadChat: a sweep found it showing one, a chat it names went, or an account it names was removed. */
    #hadChat(id: string, f: TagFilter): boolean {
        if (this.#had.has(id)) return true;
        for (const c of picked(f)) for (const k of this.#went) if (k.slice(k.indexOf(' ') + 1) === c) return true;
        if ((f.accounts ?? []).some((a) => this.#accsGone.has(a))) return true;
        const auto = normAuto(f.auto).split(' ');
        return auto[0] === 'account' && this.#accsGone.has(auto[1] ?? '');
    }

    /** tags.tcl RuleStands: whether an empty workspace's rules may take a chat yet. */
    #ruleStands(f: TagFilter, rows: Map<string, Array<{ row: ChatEntry; live: boolean }>>, here: readonly string[], unknown: readonly string[]): boolean {
        const r = f as Record<string, unknown>;
        let others = false;
        let groups = false;
        for (const key of SELECTOR_KEYS) {
            if (!hasValue(r[key])) continue;
            if (key === 'groups') groups = true;
            else others = true;
        }
        if (others) return true;
        if (groups) {
            const named = f.accounts ?? [];
            if (!named.length) return true;
            for (const a of named) {
                const list = rows.get(a);
                if (!list) return true;
                for (const { row } of list) {
                    const mine = Array.isArray(row.groups) ? row.groups : [];
                    if ((f.groups ?? []).some((g) => mine.includes(g))) return true;
                }
            }
            return false;
        }
        for (const rule of categoryRules(f.room_categories)) {
            const a = rule.acc.toLowerCase();
            const room = rule.room.toLowerCase();
            if (unknown.includes(a)) return true;
            for (const { row, live } of rows.get(a) ?? []) {
                if (!live) continue;
                if (normChat(row.jid) === room || (row.mux_room && normChat(row.mux_room) === room)) return true;
            }
        }
        if (handPicked(f)) return false;
        const named = [...(f.accounts ?? [])];
        const auto = normAuto(f.auto).split(' ');
        if (auto[0] === 'account' && auto[1]) named.push(auto[1]);
        if (!named.length) return true;
        let removed = false;
        for (const a of named) {
            if (here.includes(a)) return true;
            if (this.#accsGone.has(a)) removed = true;
        }
        return !removed;
    }

    // -- reading, merging, writing ------------------------------------------

    /** A stamp past every one seen: now, or the newest seen + 1. */
    #fresh(): number {
        return Math.max(Date.now() * 1000, stampOf(this.#value) + 1);
    }

    #recomputeSoon(): void {
        if (this.#soon) return;
        this.#soon = true;
        queueMicrotask(() => {
            this.#soon = false;
            this.#recompute();
        });
    }

    /** The accounts whose copy was read, once libtacky's move into their store was done. */
    #readAccounts(): string[] {
        return this.#store.state.accounts.filter((a) => this.#sync.loaded(a) && this.#sync.migrated(a));
    }

    /**
     * Every read account's copy merged (in one order whatever the accounts'
     * order, so every device makes the same merge of the same copies),
     * Default put in where it belongs; written back to each account whose
     * copy is not the merge.
     */
    #recompute(): void {
        const accs = this.#readAccounts();
        const moving = this.moving;
        if (moving !== this.#moving) {
            this.#moving = moving;
            this.changed();
        }
        if (!accs.length) return;
        const raws = accs.map((a) => this.#sync.get(a, WORKSPACES_KEY)?.value ?? '');
        const values = [...new Set(raws.filter(Boolean))]
            .map((raw) => parseWorkspaces(raw))
            .filter((v): v is WsValue => !!v)
            .map((v) => [canonWorkspaces(v), v] as const)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, v]) => v);
        // This device's own list too (tags.tcl merged a node's list with its own): a copy another
        // device wrote over ours in the store does not take away what was made here.
        let merged = values.reduce((acc, v) => mergeWorkspaces(acc, v), this.#loaded ? this.#value : emptyValue());
        merged = this.#ensureDefault(merged);
        const was = this.#value;
        this.#value = merged;
        this.#loaded = true;
        void this.#publish(merged, accs, raws);
        if (!this.#listCurrent || canonWorkspaces(was) !== canonWorkspaces(merged)) {
            this.#setList();
            this.changed();
        }
        void this.#foldLocal();
    }

    #listCurrent = false;
    /** `moving` as last told. */
    #moving = false;

    #setList(): void {
        this.#list = this.#value.workspaces.map((w) => ({ id: w.id, name: w.name, filter: w.filter }));
        this.#listCurrent = true;
    }

    /**
     * Default where tags.tcl EnsureDefault made it: once per installation
     * first among the workspaces (DEFAULT_KEY; stamped 1, so what any device
     * did to it wins), and whenever the list is empty (stamped 1 when it was
     * never removed, else fresh: a list emptied elsewhere gets it back).
     */
    #ensureDefault(v: WsValue): WsValue {
        const hasDefault = v.workspaces.some((w) => w.id === DEFAULT_ID || w.filter.auto === 'default');
        if (hasDefault) return v;
        const removedAt = v.removed.find((r) => r.id === DEFAULT_ID)?.ts ?? 0;
        // Made here and not written yet (DEFAULT_KEY is set at the first write), it is put back into every merge.
        const first = this.#floorRead && this.#store.settings.get(DEFAULT_KEY, '') !== '1';
        if (v.workspaces.length && (!first || removedAt)) return v;
        const next = cloneValue(v);
        const ts = removedAt ? Math.max(Date.now() * 1000, stampOf(v) + 1) : 1;
        next.workspaces.unshift({ id: DEFAULT_ID, name: DEFAULT_NAME, filter: { auto: 'default' }, ts });
        next.removed = next.removed.filter((r) => r.id !== DEFAULT_ID);
        if (this.#activeRead && (!this.#active || this.#active === 'all' || !v.workspaces.some((w) => w.id === this.#active))) {
            this.#active = DEFAULT_ID;
            this.#store.settings.set(ACTIVE_KEY, DEFAULT_ID);
        }
        return next;
    }

    /**
     * Write `v` to every read account whose copy is not it; nothing while it
     * holds nothing worth keeping. Resolves once every write was taken,
     * rejects with the first refusal (nobody else waits on it).
     */
    #publish(v: WsValue, accs: readonly string[], raws?: readonly string[]): Promise<void> {
        if (!worthWriting(v)) return Promise.resolve();
        const text = canonWorkspaces(v);
        let wrote = false;
        const going: Promise<void>[] = [];
        accs.forEach((acc, i) => {
            const raw = raws ? raws[i] : this.#sync.get(acc, WORKSPACES_KEY)?.value;
            if (raw === text) return;
            going.push(this.#sync.set(acc, WORKSPACES_KEY, text));
            wrote = true;
        });
        // Default is in the store now: kept by the list from here on, not made again.
        if ((wrote || accs.length) && this.#floorRead && this.#store.settings.get(DEFAULT_KEY, '') !== '1') this.#store.settings.set(DEFAULT_KEY, '1');
        const all = Promise.all(going).then(() => undefined);
        all.catch(() => undefined);
        return all;
    }

    /**
     * A change made here: each record that differs from the one kept (or is
     * new; with `order`, each whose predecessor moved) takes a fresh stamp,
     * each id gone a removal; kept, drawn, written to every read account.
     */
    #commit(next: WsValue, opts: { fresh?: number; order?: boolean } = {}): Promise<void> {
        const prev = this.#value;
        const fresh = opts.fresh ?? this.#fresh();
        const old = new Map(prev.workspaces.map((w, i) => [w.id, { w, before: i ? prev.workspaces[i - 1]!.id : '' }]));
        next.workspaces.forEach((w, i) => {
            const was = old.get(w.id);
            const before = i ? next.workspaces[i - 1]!.id : '';
            const same = was && was.w.name === w.name && canon(was.w.filter) === canon(w.filter) && (!opts.order || was.before === before);
            w.ts = same ? was.w.ts : fresh;
        });
        const ids = new Set(next.workspaces.map((w) => w.id));
        const removed = new Map(next.removed.map((r) => [r.id, r.ts]));
        for (const w of prev.workspaces) if (!ids.has(w.id)) removed.set(w.id, fresh);
        for (const id of ids) removed.delete(id);
        next.removed = pruneRemoved(removed);
        const v = this.#ensureDefault(next);
        this.#value = v;
        this.#setList();
        this.changed();
        return this.#publish(v, this.#readAccounts());
    }

    /**
     * The read list in (an account's move done: `#readAccounts`): the older
     * version's per-installation keys (TAG_ONLINE, TAG_PICKED_ON) folded into
     * the records they name, so `online` and the accounts a chat was picked
     * on sync. A key is cleared only once every workspace it names is in the
     * list (or removed from it) and the list was written to every account
     * read; else it stays, folded again at the next read (libtacky never
     * carried either: cleared too soon, they were lost).
     */
    async #foldLocal(): Promise<void> {
        if (this.#folded || this.#folding || !this.#loaded) return;
        this.#folding = true;
        const settings = this.#store.settings;
        try {
            const [online, picked] = await Promise.all([settings.read(TAG_ONLINE).catch(() => null), settings.read(TAG_PICKED_ON).catch(() => null)]);
            // Not answered: asked again at the next read.
            if (online === null || picked === null) return;
            if (!online && !picked) {
                this.#folded = true;
                return;
            }
            const ids = onlineIds(online);
            const on = pickedMap(picked);
            const known = new Set([...this.#value.workspaces.map((w) => w.id), ...this.#value.removed.map((r) => r.id)]);
            const onlineAll = [...ids].every((id) => known.has(id));
            const pickedAll = [...on.keys()].every((id) => known.has(id));
            const next = cloneValue(this.#value);
            for (const w of next.workspaces) {
                const f = { ...w.filter } as Record<string, unknown>;
                if (ids.has(w.id)) f.online = true;
                const p = on.get(w.id);
                for (const [list, key] of [['chats', 'chat_accounts'], ['exclude', 'exclude_accounts']] as const) {
                    const m = p?.[list];
                    if (!m) continue;
                    const listed = Array.isArray(f[list]) ? (f[list] as string[]) : [];
                    const accs = { ...((f[key] as Record<string, string[]> | undefined) ?? {}) };
                    for (const [chat, a] of Object.entries(m)) if (listed.includes(chat) && !accs[chat]) accs[chat] = a;
                    if (Object.keys(accs).length) f[key] = accs;
                }
                w.filter = sortKeys(f as TagFilter);
            }
            const accs = this.#readAccounts();
            if (!accs.length) return;
            try {
                await this.#commit(next);
            } catch {
                // Not written: the keys stay, folded again at the next read.
                return;
            }
            if (online && onlineAll) settings.set(TAG_ONLINE, '');
            if (picked && pickedAll) settings.set(TAG_PICKED_ON, '');
            if ((!online || onlineAll) && (!picked || pickedAll)) this.#folded = true;
        } finally {
            this.#folding = false;
        }
    }
}

/*
 * Read with the store, as the preferences are (state/preferences.ts): the
 * list controller narrows its rows by the workspace in front from the first draw.
 */
onStoreOpen((store) => void tags(store).refresh().catch(() => undefined));

export function tags(store: Store): Tags {
    return store.feature('tags', (s) => new Tags(s));
}

// -- the value ----------------------------------------------------------------

export function emptyValue(): WsValue {
    return { workspaces: [], removed: [], gone: [] };
}

function cloneValue(v: WsValue): WsValue {
    return { ...v, workspaces: v.workspaces.map((w) => ({ ...w })), removed: [...v.removed], gone: [...v.gone] };
}

/** The newest stamp a value carries. */
export function stampOf(v: WsValue): number {
    let top = v.enabled_ts ?? 0;
    for (const w of v.workspaces) top = Math.max(top, w.ts);
    for (const r of v.removed) top = Math.max(top, r.ts);
    for (const g of v.gone) top = Math.max(top, g.ts);
    return top;
}

/** Whether a value holds anything another device needs: more than a Default nobody touched. */
function worthWriting(v: WsValue): boolean {
    return !!(v.removed.length || v.gone.length || (v.enabled_ts ?? 0) > 0 || v.workspaces.some((w) => w.ts > 1 || w.id !== DEFAULT_ID));
}

/** JSON with every object's keys sorted: two equal values are one string. */
function canon(v: unknown): string {
    return JSON.stringify(sortDeep(v));
}

function sortDeep(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sortDeep);
    if (v && typeof v === 'object') {
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(v).sort()) {
            const x = (v as Record<string, unknown>)[k];
            if (x !== undefined) out[k] = sortDeep(x);
        }
        return out;
    }
    return v;
}

function sortKeys<T extends object>(f: T): T {
    return sortDeep(f) as T;
}

/** The value as written to the store. */
export function canonWorkspaces(v: WsValue): string {
    return canon(v);
}

/**
 * The value as an account's copy holds it, read leniently: a workspace with
 * no id, no name or an id seen before left out, its stamp 0 when it has
 * none, its flags booleans; keys this version does not know kept. Null for
 * a copy that is no such JSON.
 */
/**
 * A filter's hand-picked chats and pins with a Telegram secret chat's v0 JID
 * (`<peer>@<gateway>/e2e-<id>`) named as libtacky's mtproto/1 renamed it
 * (`<peer>+e2e-<id>@<gateway>`); the same filter when it names none.
 */
function mtproto1Filter(f: TagFilter): TagFilter {
    const lists = [f.chats, f.exclude].some((l) => Array.isArray(l) && l.some((j) => mtprotoJid1(j) !== j));
    const maps = [f.chat_accounts, f.exclude_accounts].some((m) => m && Object.keys(m).some((j) => mtprotoJid1(j) !== j));
    const pins = Array.isArray(f.pins) && f.pins.some((p) => mtprotoJid1(String(p.jid ?? '')) !== p.jid);
    if (!lists && !maps && !pins) return f;
    const out: TagFilter = { ...f };
    if (Array.isArray(f.chats)) out.chats = [...new Set(f.chats.map(mtprotoJid1))];
    if (Array.isArray(f.exclude)) out.exclude = [...new Set(f.exclude.map(mtprotoJid1))];
    if (f.chat_accounts) out.chat_accounts = Object.fromEntries(Object.entries(f.chat_accounts).map(([j, a]) => [mtprotoJid1(j), a]));
    if (f.exclude_accounts) out.exclude_accounts = Object.fromEntries(Object.entries(f.exclude_accounts).map(([j, a]) => [mtprotoJid1(j), a]));
    if (Array.isArray(f.pins)) out.pins = f.pins.map((p) => ({ ...p, jid: mtprotoJid1(String(p.jid ?? '')) }));
    return out;
}

export function parseWorkspaces(raw: string): WsValue | null {
    let j: unknown;
    try {
        j = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    const o = j as Record<string, unknown>;
    const out: WsValue = { ...(o as object), workspaces: [], removed: [], gone: [] } as WsValue;
    if ('enabled' in o) out.enabled = wireBool(o.enabled);
    const ets = Number(o.enabled_ts) || 0;
    if (ets > 0) out.enabled_ts = ets;
    else delete out.enabled_ts;
    const seen = new Set<string>();
    for (const w of Array.isArray(o.workspaces) ? o.workspaces : []) {
        if (!w || typeof w !== 'object') continue;
        const r = w as Record<string, unknown>;
        const id = typeof r.id === 'string' ? r.id : '';
        let name = typeof r.name === 'string' ? r.name.trim() : '';
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);
        const ts = Number(r.ts) || 0;
        const filter = mtproto1Filter(lenientFilter(r.filter));
        // Default's first name (1.3.0-rc5 builds), never changed: Chats.
        if (name === 'Default' && ts === 1 && filter.auto === 'default') name = DEFAULT_NAME;
        out.workspaces.push({ ...(r as object), id, name, filter, ts } as WsRecord);
    }
    const removed = new Map<string, number>();
    for (const x of Array.isArray(o.removed) ? o.removed : []) {
        const r = (x ?? {}) as Record<string, unknown>;
        const id = typeof r.id === 'string' ? r.id : '';
        const ts = Number(r.ts) || 0;
        if (id && ts > 0 && !seen.has(id) && (removed.get(id) ?? 0) < ts) removed.set(id, ts);
    }
    out.removed = [...removed].map(([id, ts]) => ({ id, ts })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const gone = new Map<string, number>();
    for (const x of Array.isArray(o.gone) ? o.gone : []) {
        const r = (typeof x === 'string' ? { key: x } : (x ?? {})) as Record<string, unknown>;
        const key = normAuto(r.key);
        if (!key || key === 'default') continue;
        const ts = Number(r.ts) || 0;
        if (!gone.has(key) || gone.get(key)! < ts) gone.set(key, ts);
    }
    out.gone = [...gone].map(([key, ts]) => ({ key, ts }));
    return out;
}

/** A record's filter as it came, its flags read as booleans whatever word they arrived as. */
function lenientFilter(raw: unknown): TagFilter {
    const f = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
    for (const key of BOOL_KEYS) if (key in f) f[key] = wireBool(f[key]);
    return f as TagFilter;
}

/**
 * Two copies of the list merged (tags.tcl Merge and applyRemote), the same
 * whichever is `a`: the newer list is the one with the newer stamp (the
 * larger JSON on a tie). Each workspace either has is kept at the version
 * with the newer stamp (the newer list's on a tie), unless a removal
 * stamped no older names it; an older version's own workspace whose key is
 * gone is dropped, unless the other side has it as an ordinary one
 * (`migrate` kept it). The order is the newer list's, a workspace only the
 * older one has after the one it follows there (first when it follows none
 * kept). Removals at their newest, pruned after 180 days; gone keys united;
 * the switch as last set.
 */
export function mergeWorkspaces(a: WsValue, b: WsValue): WsValue {
    const sa = stampOf(a);
    const sb = stampOf(b);
    const bNewer = sb > sa || (sb === sa && canon(b) > canon(a));
    const [first, second] = bNewer ? [b, a] : [a, b];
    const removed = new Map<string, number>();
    for (const r of [...a.removed, ...b.removed]) if ((removed.get(r.id) ?? 0) < r.ts) removed.set(r.id, r.ts);
    const gone = new Map<string, number>();
    for (const g of [...a.gone, ...b.gone]) if (!gone.has(g.key) || gone.get(g.key)! < g.ts) gone.set(g.key, g.ts);
    const f1 = new Map(first.workspaces.map((w) => [w.id, w]));
    const f2 = new Map(second.workspaces.map((w) => [w.id, w]));
    const keep = new Map<string, WsRecord>();
    for (const id of [...f1.keys(), ...f2.keys()]) {
        if (keep.has(id)) continue;
        const x = f1.get(id);
        const y = f2.get(id);
        let w = !x ? y! : !y ? x : y.ts > x.ts ? y : x;
        const auto = normAuto(w.filter.auto);
        if (auto && auto !== 'default' && gone.has(auto)) {
            const other = w === x ? y : x;
            if (!other || other.filter.auto) continue;
            w = { ...other, ts: Math.max(x?.ts ?? 0, y?.ts ?? 0) };
        }
        if ((removed.get(id) ?? -1) >= w.ts) continue;
        keep.set(id, w);
        removed.delete(id);
    }
    const order: string[] = [];
    for (const w of first.workspaces) if (keep.has(w.id) && !order.includes(w.id)) order.push(w.id);
    let prev = '';
    for (const w of second.workspaces) {
        if (keep.has(w.id) && !order.includes(w.id)) order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, w.id);
        if (order.includes(w.id)) prev = w.id;
    }
    const out: WsValue = {
        ...(second as object),
        ...(first as object),
        workspaces: order.map((id) => keep.get(id)!),
        removed: pruneRemoved(removed),
        gone: [...gone].map(([key, ts]) => ({ key, ts })).sort((p, q) => (p.key < q.key ? -1 : p.key > q.key ? 1 : 0)),
    } as WsValue;
    const ea = a.enabled_ts ?? 0;
    const eb = b.enabled_ts ?? 0;
    const sw = eb > ea || (eb === ea && bNewer) ? b : a;
    delete out.enabled;
    delete out.enabled_ts;
    if ((sw.enabled_ts ?? 0) > 0) {
        out.enabled = !!sw.enabled;
        out.enabled_ts = sw.enabled_ts!;
    } else if ('enabled' in sw) {
        out.enabled = !!sw.enabled;
    }
    return out;
}

function pruneRemoved(removed: Map<string, number>): Array<{ id: string; ts: number }> {
    const floor = Date.now() * 1000 - REMOVED_KEEP_US;
    return [...removed]
        .filter(([, ts]) => ts >= floor)
        .map(([id, ts]) => ({ id, ts }))
        .sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
}

function markGone(v: WsValue, key: string, ts: number): void {
    const at = v.gone.findIndex((g) => g.key === key);
    if (at >= 0) v.gone[at] = { key, ts };
    else v.gone.push({ key, ts });
}

/**
 * tags.tcl UserMade: a workspace the user made as one -- a colour or a
 * symbol (0.8's tags have neither), no `auto` (not Default, not an older
 * version's own) and not an older one `migrate` made ordinary (its id a
 * gone key's).
 */
function userMade(v: WsValue): boolean {
    const older = new Set(v.gone.map((g) => autoId(g.key)));
    return v.workspaces.some((w) => !w.filter.auto && !older.has(w.id) && (!!w.filter.color || !!w.filter.symbol));
}

/** tags.tcl KeepSwitch: never set and on before, the user's last workspace going sets it on, so the rail stays. */
function keepSwitch(before: WsValue, next: WsValue, ts: number): void {
    if ((before.enabled_ts ?? 0) > 0 || !userMade(before) || userMade(next)) return;
    next.enabled = true;
    next.enabled_ts = ts;
}

/** An id no workspace has: `t` and 8 hex digits of randomness. */
function newId(v: WsValue): string {
    for (;;) {
        const bytes = crypto.getRandomValues(new Uint8Array(4));
        const id = `t${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
        if (!v.workspaces.some((w) => w.id === id)) return id;
    }
}

/** A chat as `chats` and `exclude` keep it: bare, lowercased, a room without its `?join`. */
function normChat(jid: string): string {
    return normJid(String(jid).trim().replace(/\?join$/, ''));
}

/** tags.tcl UserTouched: an older version's own workspace carries something the user gave it. */
function userTouched(f: TagFilter, auto: string): boolean {
    const [kind, acc] = auto.split(' ');
    return Object.entries(f).some(([k, v]) => {
        if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) return false;
        if (k === 'auto') return false;
        if (k === 'accounts') return !(Array.isArray(v) && v.length === 1 && v[0] === acc);
        if (k === 'chats') return kind !== 'room';
        return true;
    });
}

/** tags.tcl Ordinary: an older version's own workspace as an ordinary one, showing what it showed. */
function ordinary(f: TagFilter, auto: string): TagFilter {
    const [kind, acc = '', room = ''] = auto.split(' ');
    const out = { ...f };
    delete out.auto;
    if (!out.accounts?.length) out.accounts = [acc];
    if (kind === 'room' && !(out.chats ?? []).includes(room)) out.chats = [room, ...(out.chats ?? [])];
    return sortKeys(out);
}

/** tags.tcl Picked: the chats a workspace names by hand, a room's own among them. */
function picked(f: TagFilter): string[] {
    const out = [...(f.chats ?? [])];
    const auto = normAuto(f.auto).split(' ');
    if (auto[0] === 'room' && auto[2]) out.push(auto[2]);
    return out;
}

/** tags.tcl Covers: whether a workspace may show chats of account `a`. */
function covers(f: TagFilter, a: string): boolean {
    if ((f.skip_accounts ?? []).includes(a)) return false;
    if (f.accounts?.length && !f.accounts.includes(a)) return false;
    const auto = normAuto(f.auto).split(' ');
    return !((auto[0] === 'room' || auto[0] === 'account') && auto[1] !== a);
}

/** tags.tcl HandPicked: chats added, a room's own, a room's headings. */
function handPicked(f: TagFilter): boolean {
    return !!f.chats?.length || !!f.room_categories || normAuto(f.auto).startsWith('room ');
}

/** chatlist.tcl Live: a row not closed; a room's only while we are in it, on our way in, set to join or followed. */
function liveRow(c: ChatEntry): boolean {
    if (c.closed === true || (c.closed as unknown) === 1) return false;
    if (!c.groupchat) return true;
    return c.autojoin === true || (c.autojoin as unknown) === 1 || c.room_state === 'joined' || c.room_state === 'joining' || c.followed === true;
}

function hasValue(v: unknown): boolean {
    if (Array.isArray(v)) return v.length > 0;
    return v !== undefined && v !== null && v !== '';
}

// -- the filter as kept (tags.tcl Normalize) ------------------------------------

/**
 * A filter from the editor as kept (tags.tcl `set`'s strict Normalize, the
 * checks that matter): every value in its canonical form, an empty one
 * dropped, a value that is none of a key's refused; `auto` and `pins` the
 * record's own; a key this version does not know that the record carries
 * kept as it came.
 */
function strictFilter(given: Record<string, unknown>, old: TagFilter | undefined): TagFilter {
    const prev = (old ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(prev)) if (!FILTER_KEYS.includes(key) && key !== 'picked_on') out[key] = value;
    for (const [key, value] of Object.entries(given)) {
        // `auto` and `pins` are the record's own; `picked_on` is folded into chat_accounts and exclude_accounts.
        if (key === 'auto' || key === 'pins' || key === 'picked_on') continue;
        if (!FILTER_KEYS.includes(key) && key in prev) continue;
        const v = normValue(key, value);
        if (v !== undefined) out[key] = v;
    }
    for (const [list, key] of [['chats', 'chat_accounts'], ['exclude', 'exclude_accounts']] as const) {
        const picks = out[key] as Record<string, string[]> | undefined;
        if (!picks) continue;
        const listed = (out[list] as string[] | undefined) ?? [];
        for (const chat of Object.keys(picks)) if (!listed.includes(chat)) throw new Error(`${key} names ${chat}, which ${list} does not list`);
    }
    if (typeof prev.auto === 'string' && prev.auto) out.auto = prev.auto;
    if (Array.isArray(prev.pins)) out.pins = prev.pins;
    return sortKeys(out as TagFilter);
}

/** One key's value as kept; undefined for none (an empty value), an Error for one that is none of the key's. */
function normValue(key: string, value: unknown): unknown {
    const str = () => String(value ?? '').trim();
    const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? '').split(/\s+/)).map((x) => String(x).trim()).filter(Boolean);
    const uniq = (xs: string[]) => [...new Set(xs)];
    const some = (xs: string[]) => (xs.length ? xs : undefined);
    switch (key) {
        case 'unread':
        case 'muted':
        case 'bot':
        case 'channel':
            if (value === undefined || value === null || value === '') return undefined;
            return wireBool(value);
        case 'online':
            return wireBool(value) || undefined;
        case 'kind': {
            const v = str();
            if (!v) return undefined;
            if (v !== 'chat' && v !== 'muc') throw new Error(`kind must be chat or muc, got "${v}"`);
            return v;
        }
        case 'jid':
            return str() || undefined;
        case 'groups':
            return some(uniq(list(value)));
        case 'chats':
        case 'exclude':
            return some(uniq(list(value).map(normChat).filter(Boolean)));
        case 'accounts':
        case 'skip_accounts':
            return some(uniq(list(value).map((a) => normJid(a) || a.toLowerCase())));
        case 'chat_accounts':
        case 'exclude_accounts': {
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${key} must map a chat to accounts`);
            const out: Record<string, string[]> = {};
            for (const [chat, accs] of Object.entries(value as Record<string, unknown>)) {
                const c = normChat(chat);
                const a = uniq(list(accs).map((x) => normJid(x) || x.toLowerCase()));
                if (c && a.length) out[c] = a;
            }
            return Object.keys(out).length ? out : undefined;
        }
        case 'types':
        case 'skip_types': {
            const v = uniq(list(value).map((x) => x.toLowerCase()));
            for (const w of v) if (!TYPES.includes(w)) throw new Error(`${key} takes ${TYPES.join(', ')}, got "${w}"`);
            return some(v);
        }
        case 'domains':
        case 'skip_domains': {
            const v = uniq(list(value).map((x) => x.toLowerCase().replace(/^@/, '')));
            for (const d of v) if (!/^(\*\.)?[^\s@/*]+$/.test(d)) throw new Error(`${key} takes domains, got "${d}"`);
            return some(v);
        }
        case 'description': {
            const v = String(value ?? '')
                .replace(/\s+/g, ' ')
                .trim();
            if (!v) return undefined;
            if (v.length > 200) throw new Error('A description is at most 200 characters');
            return v;
        }
        case 'symbol': {
            const v = str();
            if (!v) return undefined;
            if ([...v].length > 4 || /\s/.test(v)) throw new Error(`A symbol is one glyph, got "${v}"`);
            return v;
        }
        case 'color':
        case 'notify':
        case 'theme':
        case 'shape': {
            const v = str().toLowerCase();
            if (!v) return undefined;
            const allowed = key === 'color' ? COLORS : key === 'notify' ? NOTIFY : key === 'theme' ? ['auto', 'light', 'dark'] : ['round', 'rounded', 'square'];
            if (!allowed.includes(v)) throw new Error(`${key} takes ${allowed.join(', ')}, got "${v}"`);
            return v;
        }
        case 'accent': {
            const v = str().toLowerCase();
            if (!v) return undefined;
            if (!/^#[0-9a-f]{6}$/.test(v)) throw new Error(`accent takes a colour as #rrggbb, got "${v}"`);
            return v;
        }
        case 'wallpaper': {
            const v = str();
            if (!v) return undefined;
            if (!['pattern', 'plain', 'none'].includes(v) && !/^image aesgcm:\/\/\S{1,1024}$/.test(v)) throw new Error(`wallpaper takes pattern, plain, none or "image aesgcm://...", got "${v}"`);
            return v;
        }
        case 'room_categories': {
            const rules = new Map<string, TagCategoryRule>();
            for (const r of Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []) {
                const acc = normJid(String(r?.acc ?? ''));
                const room = normJid(String(r?.room ?? ''));
                const cats = list(Array.isArray(r?.categories) ? r.categories : []);
                if (!acc || !room || !cats.length) throw new Error('A category rule needs an account, a room and a heading');
                const k = `${acc} ${room}`;
                const had = rules.get(k) ?? { acc, room, categories: [] };
                for (const c of cats) if (!had.categories.includes(c)) had.categories.push(c);
                rules.set(k, had);
            }
            return rules.size ? [...rules.values()] : undefined;
        }
        default:
            return hasValue(value) ? value : undefined;
    }
}

// -- the older per-installation keys ---------------------------------------------

/** TAG_ONLINE's ids; none for a value that is not a JSON list. */
function onlineIds(raw: string): Set<string> {
    if (!raw) return new Set();
    try {
        const v: unknown = JSON.parse(raw);
        return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);
    } catch {
        return new Set();
    }
}

/** TAG_PICKED_ON's tags; none for a value that is not a JSON object. */
function pickedMap(raw: string): Map<string, PickedOn> {
    const out = new Map<string, PickedOn>();
    if (!raw) return out;
    try {
        const v: unknown = JSON.parse(raw);
        if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
        for (const [id, one] of Object.entries(v)) {
            if (!one || typeof one !== 'object' || Array.isArray(one)) continue;
            const p: PickedOn = {};
            for (const list of ['chats', 'exclude'] as const) {
                const m = (one as Record<string, unknown>)[list];
                if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
                const kept: Record<string, string[]> = {};
                for (const [key, accs] of Object.entries(m)) {
                    if (!Array.isArray(accs)) continue;
                    const bare = [...new Set(accs.filter((a): a is string => typeof a === 'string').map(normJid).filter(Boolean))];
                    if (key && bare.length) kept[key.toLowerCase()] = bare;
                }
                if (Object.keys(kept).length) p[list] = kept;
            }
            if (id && Object.keys(p).length) out.set(id, p);
        }
    } catch {
        // Not JSON: nothing kept.
    }
    return out;
}
