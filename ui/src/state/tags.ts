import { wireBool } from '../protocol/coerce.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { syncStore, type SyncStore } from './sync.js';
import { thisView } from './windows.js';
import { mtprotoJid1 } from './secret-chat.js';
import { autoId, normAuto, normJid, type PickedOn, type Tag, type TagCategoryRule, type TagFilter, type TagMatch } from './tag-filter.js';

export { chatKeyOf, globToRegExp, tagMatches } from './tag-filter.js';

/*
 * The windows' records (the user, 2026-11-29: a workspace is one
 * another.im window with its own settings and filters; windows in the dock
 * are the workspaces): named sets of rules with a symbol, a colour, a
 * notification setting and pins (state/workspaces.ts draws them;
 * tagMatches is the rule). Kept on this installation alone, as one JSON
 * value of the installation setting WINDOWS:
 *
 *   {"value": {"enabled", "enabled_ts", "workspaces": [{"id", "name",
 *    "filter", "ts"}], "removed", "gone"}, "imported": bool,
 *    "undocked": {"<id>": "<account in front>"}}
 *
 * `value` is in the shape libtacky 1.3's sync store keeps 0.9's workspaces
 * in (`shared`/`workspaces`, the one-time move of libtacky 1.3.0-rc8), so
 * the first start of this version reads them from there once
 * (`#lookForOld`): every account's copy, once its move is done, merged;
 * taken while the records are still the main one alone, as made; a change
 * of the user's ends the wait. Nothing is written to the sync store: the
 * windows are this device's.
 *
 * Every page window reads the value and hears its changes (`setting
 * <Changed>` reaches them all); a page ignores the echo of its own writes.
 * A record is docked (a tile of the main window's dock) unless `undocked`
 * names it: then it is a window of the desktop of its own
 * (state/undocked.ts), opened on that account.
 *
 * The record in front of the dock is this device's (tags_active). The main
 * record (`auto default`, DEFAULT_ID) is made when there is none and is
 * always docked; it may be deleted while another is there, and the last
 * record cannot be removed. Off (Use multi window interface), every window
 * is back in the dock. A browser has none of it (windowsOffered).
 */

/** The installation setting that holds the windows' records. */
export const WINDOWS = 'windows';
/** The sync store key 0.9's workspaces were moved to (read once, never written). */
export const WORKSPACES_KEY = 'workspaces';
/** The installation setting: the id of the record in front of the dock on this device. */
export const ACTIVE_KEY = 'tags_active';
/** The main record's id: `t` and the first 8 hex digits of SHA-1("default"), as 0.9 made it. */
export const DEFAULT_ID = 't7505d64a';
/** The main record's name as written; the app draws it in the user's language until renamed. */
export const DEFAULT_NAME = 'Chats';
/**
 * The installation settings an older version kept beside the tags because
 * libtacky refused a key it did not know: the ids whose "Offline contacts"
 * switch was on (a JSON list), and the accounts each tag's hand-picked chats
 * were picked on (`{ "<tag id>": PickedOn }`). Folded into the records the
 * import brings (`online`, `chat_accounts`, `exclude_accounts`).
 */
export const TAG_ONLINE = 'tag_online';
export const TAG_PICKED_ON = 'tag_picked_on';

/** A removal is remembered this long (tags.tcl's PruneRemoved). */
const REMOVED_KEEP_US = 180 * 86400 * 1_000_000;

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

export interface WsRecord {
    id: string;
    name: string;
    filter: TagFilter;
    /** The record's last change, µs; 1 for a main record nobody changed. */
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

/** A window's record as the list draws it: docked, or a window of its own on `acc`. */
export interface WindowTag extends Tag {
    docked: boolean;
    acc?: string;
}

interface Saved {
    value: WsValue;
    imported: boolean;
    undocked: Record<string, string>;
}

/** Whether windows and the dock are offered here at all: not in a browser (boot.ts says). */
let windowsAllowed = true;

export function allowWindows(on: boolean): void {
    windowsAllowed = on;
}

export function windowsOffered(): boolean {
    return windowsAllowed;
}

export class Tags extends Observable {
    #store: Store;
    #sync: SyncStore;
    #saved: Saved = { value: withMain(emptyValue()), imported: false, undocked: {} };
    #list: readonly WindowTag[] = [];
    #loaded = false;
    #raw = '';
    /** What this page wrote and the backend has not told back yet. */
    #mine = new Set<string>();
    /** The id in front of the dock as kept (ACTIVE_KEY). */
    #active = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#sync = syncStore(store);
        this.#setList();
        this.#sync.on(WORKSPACES_KEY, (_acc, key) => {
            if (key === WORKSPACES_KEY) this.#lookSoon();
        });
        this.#sync.subscribe(() => this.#lookSoon());
        store.settings.subscribe((key, value) => {
            if (key === ACTIVE_KEY) {
                if (value === this.#active) return;
                this.#active = value;
                this.changed();
                return;
            }
            if (key !== WINDOWS || value === this.#raw) return;
            // The echo of a write of ours, come after a later one: what we hold is newer.
            if (this.#mine.delete(value)) return;
            this.#take(value);
            this.changed();
        });
    }

    #take(raw: string): void {
        this.#raw = raw;
        this.#saved = parseSaved(raw);
        this.#setList();
    }

    #setList(): void {
        const { value, undocked } = this.#saved;
        this.#list = value.workspaces.map((w) => {
            const out = undocked[w.id] !== undefined && w.filter.auto !== 'default';
            return { id: w.id, name: w.name, filter: w.filter, docked: !out, ...(out && undocked[w.id] ? { acc: undocked[w.id] } : {}) };
        });
    }

    /** Keep `next`; a change of the user's (`mine`) ends the wait for 0.9's workspaces. */
    #write(next: Saved, mine = true): void {
        const saved: Saved = { value: withMain(next.value), imported: next.imported || mine, undocked: next.undocked };
        this.#saved = saved;
        this.#raw = JSON.stringify(saved);
        this.#mine.add(this.#raw);
        if (this.#mine.size > 32) this.#mine.delete(this.#mine.values().next().value!);
        this.#store.settings.set(WINDOWS, this.#raw);
        this.#setList();
        this.changed();
    }

    #commit(value: WsValue, undocked = this.#saved.undocked): void {
        this.#write({ ...this.#saved, value, undocked });
    }

    /** Whether the records were read here. */
    get loaded(): boolean {
        return this.#loaded;
    }

    /** Whether 0.9's workspaces are still awaited from an account whose move into its sync store is not done. */
    get moving(): boolean {
        if (this.#saved.imported) return false;
        return this.#store.state.accounts.some((a) => this.#sync.loaded(a) && !this.#sync.migrated(a));
    }

    #ready(): void {
        if (!this.#loaded) throw new Error(t('Still moving your synced settings. Try again soon.'));
    }

    /** Every record, the main one first. */
    get list(): readonly WindowTag[] {
        return this.#list;
    }

    /** The same as `list`. */
    get custom(): readonly WindowTag[] {
        return this.#list;
    }

    record(id: string): WindowTag | undefined {
        return this.#list.find((r) => r.id === id);
    }

    /** The records as kept, with their stamps. */
    get value(): WsValue {
        return this.#saved.value;
    }

    /** Use multi window interface (Settings): as set here, else on while a record has a colour or a symbol (0.9's rule); never in a browser. */
    get enabled(): boolean {
        if (!windowsAllowed) return false;
        const v = this.#saved.value;
        if ((v.enabled_ts ?? 0) > 0) return !!v.enabled;
        return userMade(v);
    }

    /** Whether `enabled` is the records' own (they were read). */
    get enabledCurrent(): boolean {
        return this.#loaded;
    }

    /** Turn the multi window interface on or off; off, every window comes back to the dock. */
    async setEnabled(on: boolean): Promise<void> {
        this.#ready();
        const v = this.#saved.value;
        if ((v.enabled_ts ?? 0) > 0 && !!v.enabled === on) return;
        const next = cloneValue(v);
        next.enabled = on;
        next.enabled_ts = fresh(v);
        this.#commit(next, on ? this.#saved.undocked : {});
    }

    /** The record this page shows: a window of its own its record, the main window the dock's front (the first docked one when none). */
    get active(): string {
        const own = thisView();
        if (own) return own;
        const docked = this.#list.filter((r) => r.docked);
        if (this.#active && docked.some((x) => x.id === this.#active)) return this.#active;
        return docked[0]?.id ?? '';
    }

    /** Read the records (the store-open hook) and the dock's front; with none kept, the main record alone and the look for 0.9's. */
    async refresh(): Promise<void> {
        const settings = this.#store.settings;
        const [raw, active] = await Promise.all([settings.read(WINDOWS).catch(() => ''), settings.read(ACTIVE_KEY).catch(() => '')]);
        this.#active = settings.get(ACTIVE_KEY, active);
        if (raw) {
            if (raw !== this.#raw) this.#take(raw);
        } else if (!this.#loaded && !this.#raw) {
            this.#write({ value: withMain(emptyValue()), imported: false, undocked: {} }, false);
        }
        this.#loaded = true;
        this.changed();
        this.#lookSoon();
    }

    /** Put a docked record in front of the dock (the main window's choice). */
    select(id: string): void {
        if (thisView() || id === this.#active || !this.#list.some((x) => x.id === id && x.docked)) return;
        this.#setActive(id);
    }

    #setActive(id: string): void {
        this.#active = id;
        this.#store.settings.set(ACTIVE_KEY, id);
        this.changed();
    }

    /**
     * Make a record (no id; docked unless `docked` is false, then a window
     * of its own on `acc`) or change one, name and filter whole: the filter
     * normalised and checked, `auto` and `pins` the record's own whatever
     * was sent. Rejects with the refusal (an empty name, a bad value).
     */
    async save(input: { id?: string; name: string; filter: TagFilter; docked?: boolean; acc?: string }): Promise<Tag> {
        const name = String(input.name ?? '').trim();
        if (!name) throw new Error(t('A window needs a name'));
        const given = input.filter && typeof input.filter === 'object' && !Array.isArray(input.filter) ? (input.filter as Record<string, unknown>) : null;
        if (!given) throw new Error('A window filter is an object');
        this.#ready();
        const v = this.#saved.value;
        const id = input.id ?? '';
        const at = id ? v.workspaces.findIndex((w) => w.id === id) : -1;
        if (id && at < 0) throw new Error(`No such window: ${id}`);
        const old = at >= 0 ? v.workspaces[at] : undefined;
        const filter = strictFilter(given, old?.filter);
        const next = cloneValue(v);
        const rec: WsRecord = { id: id || newId(v), name, filter, ts: fresh(v) };
        if (old) next.workspaces[at] = rec;
        else next.workspaces.push(rec);
        const undocked = { ...this.#saved.undocked };
        if (input.docked === false) undocked[rec.id] = input.acc ?? '';
        else if (input.docked === true) delete undocked[rec.id];
        this.#commit(next, undocked);
        return this.#list.find((x) => x.id === rec.id) ?? { id: rec.id, name, filter };
    }

    /** Take record `id` into the dock (in front there with `front`) or out of it as a window of its own. The main record stays docked. */
    setDocked(id: string, docked: boolean, front = docked): void {
        const r = this.record(id);
        if (!r || (!docked && r.filter.auto === 'default')) return;
        if (r.docked !== docked) {
            const undocked = { ...this.#saved.undocked };
            if (docked) delete undocked[id];
            else undocked[id] = r.acc ?? '';
            this.#write({ ...this.#saved, undocked });
        }
        if (docked && front) this.#setActive(id);
        else if (!docked && this.#active === id) this.#setActive(this.#list.find((x) => x.docked)?.id ?? '');
    }

    /** Remove a record; the last one stays. An older version's own one is remembered as gone. */
    async remove(id: string): Promise<void> {
        this.#ready();
        const v = this.#saved.value;
        const at = v.workspaces.findIndex((w) => w.id === id);
        if (at < 0) throw new Error(`No such window: ${id}`);
        if (v.workspaces.length === 1) throw new Error(t('The last window stays'));
        const next = cloneValue(v);
        const auto = normAuto(v.workspaces[at]!.filter.auto);
        const now = fresh(v);
        if (auto && auto !== 'default') markGone(next, auto, now);
        next.workspaces.splice(at, 1);
        keepSwitch(v, next, now);
        const undocked = { ...this.#saved.undocked };
        delete undocked[id];
        this.#commit(next, undocked);
        if (this.#active === id) this.#setActive(this.#list.find((x) => x.docked)?.id ?? '');
    }

    /** Put the records in the order of `ids`; the rest keep their places after them. */
    async order(ids: readonly string[]): Promise<void> {
        this.#ready();
        const v = this.#saved.value;
        const out: WsRecord[] = [];
        for (const id of ids) {
            const w = v.workspaces.find((x) => x.id === id);
            if (!w) throw new Error(`No such window: ${id}`);
            if (!out.includes(w)) out.push(w);
        }
        const all = [...out, ...v.workspaces.filter((w) => !out.includes(w))];
        if (all.every((w, i) => w === v.workspaces[i])) return;
        const next = cloneValue(v);
        next.workspaces = all.map((w) => ({ ...w }));
        this.#commit(next);
    }

    /** A record's own pins, whole (Workspaces' pin, unpin and move work them out). */
    async setPins(id: string, pins: readonly TagMatch[]): Promise<void> {
        this.#ready();
        const v = this.#saved.value;
        const at = v.workspaces.findIndex((w) => w.id === id);
        if (at < 0) throw new Error(`No such window: ${id}`);
        const next = cloneValue(v);
        const rec = next.workspaces[at]!;
        rec.filter = sortKeys({ ...rec.filter, pins: pins.map((p) => ({ acc: p.acc, jid: p.jid })) });
        rec.ts = fresh(v);
        this.#commit(next);
    }

    /**
     * The records an older version made by itself (`auto` room or account),
     * judged by the host: `remove` those never changed, `keep` the others as
     * ordinary ones (`auto` dropped). Answers what was done.
     */
    async migrate(remove: readonly string[], keep: readonly string[]): Promise<{ removed: string[]; kept: string[] }> {
        this.#ready();
        const v = this.#saved.value;
        const removed: string[] = [];
        const kept: string[] = [];
        if (!remove.length && !keep.length) return { removed, kept };
        const next = cloneValue(v);
        const now = fresh(v);
        const out: WsRecord[] = [];
        for (const w of next.workspaces) {
            const auto = normAuto(w.filter.auto);
            const kind = auto.split(' ')[0];
            if ((kind !== 'room' && kind !== 'account') || (!remove.includes(w.id) && !keep.includes(w.id))) {
                out.push(w);
                continue;
            }
            markGone(next, auto, now);
            if (remove.includes(w.id) && !userTouched(w.filter, auto)) {
                removed.push(w.id);
                continue;
            }
            kept.push(w.id);
            out.push({ ...w, filter: ordinary(w.filter, auto) });
        }
        if (!removed.length && !kept.length) return { removed, kept };
        next.workspaces = out;
        // Not the user's own change: the wait for 0.9's list, if any, goes on.
        this.#write({ ...this.#saved, value: next }, false);
        if (removed.includes(this.#active)) this.#setActive(DEFAULT_ID);
        return { removed, kept };
    }

    /** No record is taken away by itself: a window is the user's to delete. */
    async sweep(): Promise<{ id: string; name: string }[]> {
        return [];
    }

    // -- 0.9's workspaces, once ----------------------------------------------

    #looking = false;

    #lookSoon(): void {
        if (this.#looking || this.#saved.imported || !this.#loaded) return;
        this.#looking = true;
        queueMicrotask(() => {
            this.#looking = false;
            this.#lookForOld();
        });
    }

    /**
     * The workspaces libtacky 1.3.0-rc8 moved into each account's sync
     * store (`shared`/`workspaces`), every account's copy once its move is
     * done, merged; taken while the records are the main one alone, as the
     * first start made it. With every account's move done and none there,
     * there is nothing to wait for.
     */
    #lookForOld(): void {
        if (this.#saved.imported || !this.#loaded) return;
        const accounts = this.#store.state.accounts;
        const read = accounts.filter((a) => this.#sync.loaded(a) && this.#sync.migrated(a));
        const values = read
            .map((a) => this.#sync.get(a, WORKSPACES_KEY)?.value ?? '')
            .filter(Boolean)
            .map((raw) => parseWorkspaces(raw))
            .filter((v): v is WsValue => !!v);
        if (!values.length) {
            if (accounts.length && read.length === accounts.length) this.#write({ ...this.#saved, imported: true }, false);
            return;
        }
        if (!pristine(this.#saved)) {
            this.#write({ ...this.#saved, imported: true }, false);
            return;
        }
        const merged = values.reduce((acc, v) => mergeWorkspaces(acc, v), emptyValue());
        // The main record first, as 0.9 made it once per installation, unless the list has it.
        if (!merged.workspaces.some((w) => w.id === DEFAULT_ID || w.filter.auto === 'default') && !merged.removed.some((r) => r.id === DEFAULT_ID)) {
            merged.workspaces.unshift({ id: DEFAULT_ID, name: DEFAULT_NAME, filter: { auto: 'default' }, ts: 1 });
        }
        const settings = this.#store.settings;
        const online = onlineIds(settings.get(TAG_ONLINE, ''));
        const picks = pickedMap(settings.get(TAG_PICKED_ON, ''));
        for (const w of merged.workspaces) {
            const f = { ...w.filter } as Record<string, unknown>;
            if (online.has(w.id)) f.online = true;
            const p = picks.get(w.id);
            for (const [list, key] of [['chats', 'chat_accounts'], ['exclude', 'exclude_accounts']] as const) {
                const m = p?.[list];
                if (!m) continue;
                const listed = Array.isArray(f[list]) ? (f[list] as string[]) : [];
                const accs = { ...((f[key] as Record<string, string[]> | undefined) ?? {}) };
                for (const [chat, a] of Object.entries(m)) if (listed.includes(chat) && !accs[chat]) accs[chat] = a;
                if (Object.keys(accs).length) f[key] = accs;
            }
            // The main window's pins are the accounts' own (state/chat-actions.ts pinWorkspace).
            if (f.auto === 'default') delete f.pins;
            w.filter = sortKeys(f as TagFilter);
        }
        this.#write({ value: merged, imported: true, undocked: {} }, false);
    }
}

/** A stamp past every one `v` holds. */
function fresh(v: WsValue): number {
    return Math.max(Date.now() * 1000, stampOf(v) + 1);
}

/** `v`, or the main record alone when it holds none (the main one may be deleted while another is there). */
function withMain(v: WsValue): WsValue {
    if (v.workspaces.length) return v;
    const next = cloneValue(v);
    next.workspaces.push({ id: DEFAULT_ID, name: DEFAULT_NAME, filter: { auto: 'default' }, ts: 1 });
    return next;
}

/** The records as the first start made them: the main one alone, untouched. */
function pristine(s: Saved): boolean {
    const w = s.value.workspaces;
    return w.length === 1 && w[0]!.ts === 1 && w[0]!.name === DEFAULT_NAME && canon(w[0]!.filter) === canon({ auto: 'default' });
}

function parseSaved(raw: string): Saved {
    try {
        const v = JSON.parse(raw) as { value?: unknown; imported?: unknown; undocked?: unknown } | null;
        const value = parseWorkspaces(JSON.stringify(v?.value ?? {})) ?? emptyValue();
        const undocked: Record<string, string> = {};
        if (v?.undocked && typeof v.undocked === 'object' && !Array.isArray(v.undocked)) {
            for (const [id, acc] of Object.entries(v.undocked as Record<string, unknown>)) if (id) undocked[id] = typeof acc === 'string' ? acc : '';
        }
        return { value: withMain(value), imported: v?.imported !== false, undocked };
    } catch {
        return { value: withMain(emptyValue()), imported: true, undocked: {} };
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
