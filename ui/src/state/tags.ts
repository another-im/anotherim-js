import { wireBool } from '../protocol/coerce.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';
import { isMainWindow, thisView } from './windows.js';
import { syncStore, type SyncValue } from './sync.js';
import { autoId, normAuto, normJid, type Tag, type TagCategoryRule, type TagFilter } from './tag-filter.js';
import {
    adoptPins, baseKeys, baseOf, composePins, fitPins, footWeight, listKeys, MIRROR, mirrorPins, movePinTo, newestOf, parsePinEntry, PIN_PREFIX, pinEntryKey, pinOf,
    planPins, refusedForGood, Still, unpinsApart,
    type PinEntries, type PinEntry, type PinsBase, type PinsKept, type PinWrites,
} from './workspace-pins.js';
import { workspaceSync } from './workspace-sync.js';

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
 *    "filter", "ts"}], "removed", "gone"},
 *    "undocked": {"<id>": "<account in front>"}}
 *
 * The records sync across the account's devices (the owner, 2026-12-14:
 * "publish everything about a workspace and let it sync"): `value` less
 * the switch goes to the sync store (state/sync.ts, ns `shared`, key
 * `workspaces`, sealed) of every account the user syncs them with
 * (state/workspace-sync.ts), and each copy of theirs read in step with the
 * server is merged in (mergeWorkspaces: the newer `ts` per record, removals
 * stamped). This device's own: the switch (Use workspaces), the order of
 * the records here, which are windows of their own (`undocked`) and the
 * one in front (tags_active). A device with the switch off keeps and
 * merges them all the same and deletes none.
 *
 * The pins are not the record's alone: each is an entry of its own in the
 * sync store (state/workspace-pins.ts), and a record as `list` gives it has
 * them worked in. The list in the value is their copy for the versions
 * through 0.11-rc2. Theirs is read as changes to it once the account is in
 * step (`#import`), then written anew (`#mirror`).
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
 * record cannot be removed. Off (Use workspaces), every window is back in
 * the dock.
 */

/** The sync store key (ns `shared`) the records travel under, the same value in every account's copy. */
export const WORKSPACES_KEY = 'workspaces';
const DAY_US = 86400 * 1_000_000;
/** A removal is remembered this long (tags.tcl's PruneRemoved). */
const REMOVED_KEEP_US = 180 * DAY_US;
/** A removed record's pins go this long after it: until then another device's later change brings it back, with its pins. */
const REMOVED_PINS_US = 30 * DAY_US;
/** The installation setting that holds the windows' records. */
export const WINDOWS = 'windows';
/** The installation setting: the id of the record in front of the dock on this device. */
export const ACTIVE_KEY = 'tags_active';
/** The main record's id: `t` and the first 8 hex digits of SHA-1("default"), as 0.9 made it. */
export const DEFAULT_ID = 't7505d64a';
/** The main record's name as written; the app draws it in the user's language until renamed. */
export const DEFAULT_NAME = 'Chats';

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
    /** What `filter.pins` was when a version that keeps the pins as entries wrote it (state/workspace-pins.ts). */
    pins_base?: PinsBase;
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
    undocked: Record<string, string>;
    /**
     * Pins this device alone may know of: those of its lists from before the
     * update, and any the store did not take. Kept until each has its entry,
     * over a restart too, whatever record comes meanwhile. Absent: an older
     * version wrote the value, and its lists are looked at (`#ownLists`).
     */
    own?: OwnPins[];
}

/** Pins of record `id` with no entry yet, as of `ts`. */
interface OwnPins {
    id: string;
    pins: string[];
    ts: number;
    /** The weight it was to have (one pin alone). */
    weight?: number;
}

export class Tags extends Observable {
    #store: Store;
    #saved: Saved = { value: withMain(emptyValue()), undocked: {} };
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
        this.#still = new Still(store);
        this.#calm = new Still(store, 'settle');
        this.#setList();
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
        // Every account's copy (another device wrote, an account came in step): merged in, and ours sent where it lacks.
        const sync = syncStore(store);
        sync.on(WORKSPACES_KEY, (_acc, key, _v, remote) => {
            if (key !== WORKSPACES_KEY) return;
            if (remote) this.#touch();
            this.#pull();
        });
        sync.on(PIN_PREFIX, (acc, key, v, remote, _read, was) => {
            this.#touch();
            this.#entries = null;
            if (remote && v && was) this.#stands(acc, key, v, was);
        });
        // An account let in, or left out from now on.
        workspaceSync(store).subscribe(() => this.#pull());
        // The restored backup's records.
        store.backend.on('storage', 'Imported', () => void this.refresh().catch(() => undefined));
        // Told of every change of the store, a draft's too: only ours are looked at.
        sync.subscribe(() => {
            const now = store.state.accounts.flatMap((a) => [a, sync.synced(a) ? '1' : '', sync.get(a, WORKSPACES_KEY)?.value ?? '']);
            if (this.#entries && now.length === this.#told.length && now.every((x, i) => x === this.#told[i])) return;
            this.#told = now;
            this.#entries = null;
            this.#pull();
        });
    }

    #told: string[] = [];

    #touch(): void {
        this.#still.touch('');
        this.#calm.touch('');
    }

    /** A pin made here after the list from which another device took its unpin, which had not heard of it yet: it stands. */
    #stands(acc: string, key: string, v: SyncValue, was: SyncValue): void {
        const now = parsePinEntry(acc, key, v);
        const mine = parsePinEntry(acc, key, was);
        if (now?.entry.old === undefined || mine?.entry.weight == null || mine.entry.ts <= now.entry.old) return;
        void this.#send(mine.id, new Map([[mine.key, mine.entry.weight]])).then(() => this.#pull());
    }

    /** The accounts whose store was read in step with the server. */
    #synced(): string[] {
        const sync = syncStore(this.#store);
        return this.#store.state.accounts.filter((a) => sync.synced(a));
    }

    /** Those of them the user syncs the workspaces with: only their copies are merged and written. */
    #sharing(): string[] {
        const share = workspaceSync(this.#store);
        return this.#synced().filter((a) => share.on(a));
    }

    /** Whether there is more here than the main record as it was made: another one, a rule, a look, a pin. */
    #made(): boolean {
        if (this.#saved.value.gone.length) return true;
        return this.#list.some((w) => w.filter.auto !== 'default' || w.name !== DEFAULT_NAME || Object.entries(w.filter).some(([k, v]) => k !== 'auto' && hasValue(v)));
    }

    /** Merge every such account's copy into ours (the order and the switch stay this device's), then send ours where it differs. */
    #pull(calm = false): void {
        if (!this.#loaded || this.#store.backend.stopped) return;
        const sync = syncStore(this.#store);
        const mine = this.#saved.value;
        let v = mine;
        const copies = [mine];
        for (const acc of this.#sharing()) {
            const raw = sync.get(acc, WORKSPACES_KEY)?.value;
            const theirs = raw ? parseWorkspaces(raw) : null;
            if (!theirs) continue;
            copies.push(theirs);
            v = mergeWorkspaces(this.#pinnedSince(v, theirs), published(theirs));
        }
        this.#import(copies, v, calm);
        this.#ownPinsKept();
        // This device's order and switch: the others' new records after ours.
        const at = new Map(mine.workspaces.map((w, i) => [w.id, i]));
        v = { ...v, workspaces: [...v.workspaces].sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity)) };
        delete v.enabled;
        delete v.enabled_ts;
        if ('enabled' in mine) v.enabled = mine.enabled;
        if (mine.enabled_ts) v.enabled_ts = mine.enabled_ts;
        // Never set here: another device's records must not flip it (0.9's rule reads the records), so it is set as it stood.
        else if (userMade(v) !== userMade(mine)) {
            v.enabled = userMade(mine);
            v.enabled_ts = fresh(v);
        }
        if (canon(v) !== canon(mine)) this.#write({ ...this.#saved, value: v }, false);
        else if (this.#setList()) this.changed();
        this.#push();
        this.#sweepPins();
        this.#still.arm('', this.#synced(), isMainWindow() && this.#unmirrored().size ? () => this.#mirror() : null);
    }

    /** `v`, a record that `theirs` removed stamped anew where a chat was pinned in it after that: it stays, as after any later change. */
    #pinnedSince(v: WsValue, theirs: WsValue): WsValue {
        const kept = (w: WsRecord) => {
            const gone = theirs.removed.find((r) => r.id === w.id && r.ts >= w.ts);
            return !!gone && [...this.#pinEntries(w.id).values()].some((e) => e.weight !== null && e.ts > gone.ts);
        };
        if (!v.workspaces.some(kept)) return v;
        const ts = Math.max(fresh(v), stampOf(theirs) + 1);
        return { ...v, workspaces: v.workspaces.map((w) => (kept(w) ? { ...w, ts } : w)) };
    }

    // -- the pins' entries (state/workspace-pins.ts) --

    /** record id -> its pins' entries, of every account read; null to be read again. */
    #entries: Map<string, Map<string, PinEntry>> | null = null;
    /** Pins the store did not take ("<id>\n<pinKey>"): for good (true: tried again next session), or tried again after a while. */
    #refused = new Map<string, boolean>();
    /** When the lists may be written. */
    readonly #still: Still;
    /** When an unpin may be taken from an older version's list. */
    readonly #calm: Still;

    #pinEntries(id: string): PinEntries {
        if (!this.#entries) {
            this.#entries = new Map();
            const sync = syncStore(this.#store);
            for (const acc of this.#store.state.accounts) {
                for (const [k, value] of sync.entries(acc, PIN_PREFIX)) {
                    const e = parsePinEntry(acc, k, value);
                    if (!e) continue;
                    const of = this.#entries.get(e.id) ?? new Map<string, PinEntry>();
                    this.#entries.set(e.id, of.set(e.key, e.entry));
                }
            }
        }
        return this.#entries.get(id) ?? NO_ENTRIES;
    }

    /** The account of this device a pin is of, as the store spells it. */
    #accOf(key: string): string | undefined {
        const { acc } = pinOf(key);
        return this.#store.state.accounts.find((a) => normJid(a) === acc);
    }

    #inStep(key: string): boolean {
        const acc = this.#accOf(key);
        return !!acc && syncStore(this.#store).synced(acc);
    }

    /** Send pins' entries (`old`: taken from an older version's list of that stamp). A pin the store does not take is kept (`own`); a failure that may pass is tried again. */
    async #send(id: string, writes: PinWrites, old?: number): Promise<void> {
        const sync = syncStore(this.#store);
        const failed: OwnPins[] = [];
        await Promise.all(
            [...writes].map(async ([key, weight]) => {
                const acc = this.#accOf(key);
                if (!acc) return;
                const k = pinEntryKey(id, key);
                try {
                    await sync.set(acc, k, weight === null ? { off: true, old } : { weight });
                } catch (err) {
                    // The page is going: nothing can be kept any more.
                    if (this.#store.backend.stopped) return;
                    const good = refusedForGood(err);
                    this.#refused.set(`${id}\n${key}`, good);
                    if (weight !== null) failed.push({ id, pins: [key], ts: old ?? Date.now() * 1000, weight });
                    if (good) return;
                    const was = sync.get(acc, k)?.value;
                    setTimeout(() => {
                        if (this.#store.backend.stopped) return;
                        this.#refused.delete(`${id}\n${key}`);
                        // Changed since: that is the newer word, unless a pin kept here (`own`) is newer still.
                        const again = sync.get(acc, k)?.value === was ? this.#send(id, new Map([[key, weight]]), old) : Promise.resolve();
                        void again.then(() => this.#pull());
                    }, MIRROR.retry);
                }
            }),
        );
        // Their stamps are in now.
        this.#entries = null;
        const own = this.#saved.own ?? [];
        const more = failed.filter((f) => !own.some((o) => o.id === id && o.ts >= f.ts && o.pins.includes(f.pins[0]!)));
        if (more.length) this.#write({ ...this.#saved, own: [...own, ...more] }, false);
    }

    /** A change of record `id`'s pins made here: each written alone; the list for the older versions follows (`#mirror`). */
    async #change(id: string, writes: PinWrites): Promise<void> {
        const done = this.#send(id, writes);
        this.#entries = null;
        const gone = (o: OwnPins) => o.id === id && o.pins.some((k) => writes.get(k) === null);
        if (this.#saved.own?.some(gone)) this.#write({ ...this.#saved, own: this.#saved.own.map((o) => (gone(o) ? { ...o, pins: o.pins.filter((k) => writes.get(k) !== null) } : o)) }, false);
        if (this.#setList()) this.changed();
        await done;
        this.#pull();
    }

    /** Whether a pin of `id` is still to come from its account: not in step, or to be tried again. */
    #waits(id: string, key: string): boolean {
        return !!this.#accOf(key) && (!this.#inStep(key) || this.#refused.get(`${id}\n${key}`) === false);
    }

    /** The pins of an older version's lists, taken down before any other record may replace them. */
    #ownLists(): void {
        if (this.#saved.own) return;
        const own = this.#saved.value.workspaces.flatMap((w): OwnPins[] => {
            const base = baseKeys(w.pins_base);
            const pins = (listKeys(w.filter.pins) ?? []).filter((k) => !base?.has(k));
            return pins.length ? [{ id: w.id, pins, ts: w.ts }] : [];
        });
        this.#write({ ...this.#saved, own }, false);
    }

    /** Let go of the own pins that have their entry now, or were unpinned since. */
    #ownPinsKept(): void {
        const had = this.#saved.own ?? [];
        const own = had.flatMap((o): OwnPins[] => {
            const entries = this.#pinEntries(o.id);
            const pins = o.pins.filter((k) => {
                const e = entries.get(k);
                return !this.#inStep(k) || !e || e.ts === Infinity || unpinnedBefore(e, o.ts);
            });
            return pins.length ? [pins.length === o.pins.length ? o : { ...o, pins }] : [];
        });
        if (own.length !== had.length || own.some((o, i) => o !== had[i])) this.#write({ ...this.#saved, own }, false);
    }

    /** This device's own pins of `w` its list lacks. */
    #ownOf(w: WsRecord): string[] {
        const list = listKeys(w.filter.pins);
        const own = (this.#saved.own ?? []).filter((o) => o.id === w.id).flatMap((o) => o.pins);
        return [...new Set(own)].filter((k) => this.#accOf(k) && !list?.includes(k));
    }

    /** Its entries but for the unpins an own pin is newer than. */
    #entriesShown(id: string): PinEntries {
        const entries = this.#pinEntries(id);
        const over = (this.#saved.own ?? []).filter((o) => o.id === id).flatMap((o) => o.pins.filter((k) => unpinnedBefore(entries.get(k), o.ts)));
        return over.length ? new Map([...entries].filter(([k]) => !over.includes(k))) : entries;
    }

    /** A record's list with those. */
    #listOf(w: WsRecord): string[] | undefined {
        const list = listKeys(w.filter.pins);
        const own = this.#ownOf(w);
        return own.length ? [...(list ?? []), ...own] : list;
    }

    /** What versions that know no entries changed in the copies' lists, written as entries. */
    #import(copies: readonly WsValue[], merged: WsValue, calm = false): void {
        let later = false;
        const take = (id: string, list: readonly string[] | undefined, base: PinsBase | undefined, ts: number, place?: () => number) => {
            if (!merged.workspaces.some((x) => x.id === id)) return;
            const writes = planPins(list, baseKeys(base), Number(base?.at) || 0, ts, this.#pinEntries(id), (k) => this.#inStep(k) && !this.#refused.has(`${id}\n${k}`));
            // The one pin, at the foot it was to have: nothing moved for it.
            if (place) for (const k of [...writes.keys()]) if (list?.includes(k)) writes.set(k, place()); else writes.delete(k);
            const [unpins, pins] = unpinsApart(writes, (weight) => weight === null);
            later ||= !calm && unpins.size > 0;
            for (const some of calm ? [pins, unpins] : [pins]) {
                if (!some.size) continue;
                void this.#send(id, some, ts).then(() => this.#pull());
                this.#entries = null;
            }
        };
        for (const w of copies.flatMap((c) => c.workspaces)) take(w.id, listKeys(w.filter.pins), w.pins_base, w.ts);
        for (const o of this.#saved.own ?? []) {
            const { weight } = o;
            take(o.id, o.pins, undefined, o.ts, weight === undefined ? undefined : () => weight);
        }
        if (!calm) this.#calm.arm('', [], later ? () => this.#pull(true) : null);
    }

    /**
     * The records whose list is not what the entries say, with the right
     * one. Only the accounts in step are asked, and a list with a change not
     * read yet (its account not in step, its entry on the way) waits.
     */
    #unmirrored(): Map<string, PinsKept> {
        const out = new Map<string, PinsKept>();
        for (const w of this.#saved.value.workspaces) {
            const list = listKeys(w.filter.pins);
            const base = baseKeys(w.pins_base);
            const entries = new Map([...this.#pinEntries(w.id)].filter(([k]) => this.#inStep(k)));
            // Those the store has no room for: the list alone can carry them.
            const more = this.#ownOf(w).filter((k) => this.#refused.get(`${w.id}\n${k}`));
            if (!list && !entries.size) continue;
            if ([...entries.values()].some((e) => e.ts === Infinity)) continue;
            const changed = [...(list ?? []).filter((k) => !base?.has(k)), ...[...(base ?? [])].filter((k) => !list?.includes(k))];
            if ([...changed, ...entries.keys()].some((k) => this.#waits(w.id, k))) continue;
            const kept = mirrorPins(list, base, !!w.pins_base?.cut, entries, more);
            if (kept) out.set(w.id, kept);
        }
        return out;
    }

    /** Write the records' lists anew where the entries say otherwise. */
    #mirror(): void {
        if (!this.#loaded || !this.#synced().length) return;
        const kept = this.#unmirrored();
        if (!kept.size) return;
        const next = cloneValue(this.#saved.value);
        let ts = fresh(next);
        // Past every entry it tells of: an older version's change of it is newer than those.
        for (const id of kept.keys()) ts = Math.max(ts, newestOf(this.#pinEntries(id).values()) + 1);
        const put = () => {
            next.workspaces = next.workspaces.map((w) => {
                const k = kept.get(w.id);
                return k ? { ...w, filter: withPins(w.filter, k.list), pins_base: baseOf(k.base, newestOf(this.#pinEntries(w.id).values()), k.cut), ts } : w;
            });
        };
        put();
        fitPins([...kept.values()], () => {
            put();
            return new TextEncoder().encode(canon(published(next))).length;
        });
        put();
        this.#commit(next);
    }

    #swept = new Set<string>();

    /**
     * Once a session and account: the pins of records removed long ago. An
     * unpin of one that is there stays for good, about 100 bytes: its deletion
     * would be newer than a pin made meanwhile on a device not heard yet.
     */
    #sweepPins(): void {
        const accounts = isMainWindow() ? this.#sharing().filter((a) => !this.#swept.has(a)) : [];
        if (!accounts.length) return;
        const { workspaces, removed } = this.#saved.value;
        const now = Date.now() * 1000;
        const sync = syncStore(this.#store);
        for (const acc of accounts) {
            this.#swept.add(acc);
            for (const [k, value] of sync.entries(acc, PIN_PREFIX)) {
                const e = parsePinEntry(acc, k, value);
                if (!e) continue;
                const w = workspaces.find((x) => x.id === e.id);
                const gone = !w && removed.some((r) => r.id === e.id && r.ts < now - REMOVED_PINS_US);
                if (gone) sync.put(acc, k, null);
            }
        }
    }

    /** Send the records (without this device's switch) to every account they sync with whose copy differs. */
    #push(): void {
        workspaceSync(this.#store).settle(this.#made());
        const sync = syncStore(this.#store);
        const text = canon(published(this.#saved.value));
        for (const acc of this.#sharing()) {
            if (sync.get(acc, WORKSPACES_KEY)?.value === text || this.#notTaken.get(acc) === text) continue;
            // Refused (too long): not asked again for the same text, or the read that follows a refusal would ask for ever.
            sync.set(acc, WORKSPACES_KEY, text).catch(() => this.#notTaken.set(acc, text));
        }
    }

    #notTaken = new Map<string, string>();

    #take(raw: string): void {
        this.#raw = raw;
        this.#saved = parseSaved(raw);
        this.#setList();
    }

    /** Work the pins' entries into the records; whether the list is another now. */
    #setList(): boolean {
        const { value, undocked } = this.#saved;
        const list = value.workspaces.map((w): WindowTag => {
            const out = undocked[w.id] !== undefined && w.filter.auto !== 'default';
            const pins = composePins(this.#listOf(w), this.#entriesShown(w.id));
            const had = this.#list.find((x) => x.id === w.id);
            // The same filter object while nothing changed: what is worked out from it is kept by it.
            const filter = pins ? withPins(w.filter, pins) : w.filter;
            return {
                id: w.id,
                name: w.name,
                filter: had && canon(had.filter) === canon(filter) ? had.filter : filter,
                docked: !out,
                ...(out && undocked[w.id] ? { acc: undocked[w.id] } : {}),
            };
        });
        if (canon(list) === canon(this.#list)) return false;
        this.#list = list;
        return true;
    }

    /** Keep `next`. */
    #write(next: Saved, push = true): void {
        const saved: Saved = { value: withMain(next.value), undocked: next.undocked, ...(next.own ? { own: next.own } : {}) };
        this.#saved = saved;
        this.#raw = JSON.stringify(saved);
        this.#mine.add(this.#raw);
        if (this.#mine.size > 32) this.#mine.delete(this.#mine.values().next().value!);
        this.#store.settings.set(WINDOWS, this.#raw);
        this.#setList();
        this.changed();
        if (push && this.#loaded) this.#push();
    }

    #commit(value: WsValue, undocked = this.#saved.undocked): void {
        this.#write({ ...this.#saved, value, undocked });
    }

    /** Whether the records were read here. */
    get loaded(): boolean {
        return this.#loaded;
    }

    #ready(): void {
        if (!this.#loaded) throw new Error(t('Try again'));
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

    #readAgain: ReturnType<typeof setTimeout> | undefined;

    /** Read the records (the store-open hook) and the dock's front; with none kept, the main record alone and the look for 0.9's. Rejects where they could not be read. */
    async refresh(): Promise<void> {
        const settings = this.#store.settings;
        clearTimeout(this.#readAgain);
        if (!workspaceSync(this.#store).known) void workspaceSync(this.#store).read();
        const [raw, active] = await Promise.all([
            // Not answered is not "none kept": nothing is written over it, and it is read again.
            settings.read(WINDOWS).catch((err: unknown) => {
                if (!this.#store.backend.stopped) this.#readAgain = setTimeout(() => this.#store.backend.stopped || void this.refresh().catch(() => undefined), MIRROR.retry);
                throw err;
            }),
            settings.read(ACTIVE_KEY).catch(() => ''),
        ]);
        this.#active = settings.get(ACTIVE_KEY, active);
        if (raw) {
            if (raw !== this.#raw) this.#take(raw);
        } else if (!this.#loaded && !this.#raw) {
            this.#write({ value: withMain(emptyValue()), undocked: {} });
        }
        this.#loaded = true;
        this.#ownLists();
        this.changed();
        this.#pull();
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
        const rec: WsRecord = { id: id || newId(v), name, filter, ts: fresh(v), ...(old?.pins_base ? { pins_base: old.pins_base } : {}) };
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
        // Gone on the account's other devices too.
        next.removed = [...next.removed.filter((r) => r.id !== id), { id, ts: now }];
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

    /** The entries record `id` starts a change from: its own, or, when it has no pins of its own yet, `shown` taken as such. */
    #ownPins(id: string, shown: readonly string[]): { entries: Map<string, PinEntry>; writes: PinWrites } {
        this.#ready();
        const w = this.#saved.value.workspaces.find((x) => x.id === id);
        if (!w) throw new Error(`No such window: ${id}`);
        const entries = new Map(this.#pinEntries(id));
        const writes: PinWrites = this.#listOf(w) || entries.size ? new Map() : adoptPins(shown);
        for (const [key, weight] of writes) entries.set(key, { weight, ts: Infinity });
        return { entries, writes };
    }

    /**
     * Pin the chat of pinKey `key` in record `id`, at its pins' foot, or
     * unpin it; `shown` are the pins it shows now. One pin is written, never
     * a list, so it may be done before the store was read.
     */
    async pin(id: string, shown: readonly string[], key: string, on: boolean): Promise<void> {
        const { entries, writes } = this.#ownPins(id, shown);
        if (shown.includes(key) === on) return;
        writes.set(key, on ? footWeight(entries, Date.now() * 1000) : null);
        await this.#change(id, writes);
    }

    /** Move the pin `key` of record `id` to place `to` (from 0) among `shown`. */
    async movePin(id: string, shown: readonly string[], key: string, to: number): Promise<void> {
        const { entries, writes } = this.#ownPins(id, shown);
        for (const [k, weight] of movePinTo(shown, entries, key, to)) writes.set(k, weight);
        await this.#change(id, writes);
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
        this.#write({ ...this.#saved, value: next });
        if (removed.includes(this.#active)) this.#setActive(DEFAULT_ID);
        return { removed, kept };
    }

    /** No record is taken away by itself: a window is the user's to delete. */
    async sweep(): Promise<{ id: string; name: string }[]> {
        return [];
    }
}

const NO_ENTRIES: PinEntries = new Map();

/** Whether `e` says unpinned as of `ts` or before; one taken from an older version's list, as of that list. */
function unpinnedBefore(e: PinEntry | undefined, ts: number): boolean {
    return e?.weight === null && Math.min(e.ts, e.old ?? Infinity) <= ts;
}

function isOwnPins(o: unknown): o is OwnPins {
    const x = o as Partial<OwnPins> | null;
    return typeof x?.id === 'string' && typeof x.ts === 'number' && Array.isArray(x.pins) && x.pins.every((p) => typeof p === 'string') && (x.weight === undefined || typeof x.weight === 'number');
}

function withPins(f: TagFilter, keys: readonly string[]): TagFilter {
    return sortKeys({ ...f, pins: keys.map(pinOf) });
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

function parseSaved(raw: string): Saved {
    try {
        const v = JSON.parse(raw) as { value?: unknown; undocked?: unknown; own?: unknown } | null;
        const value = parseWorkspaces(JSON.stringify(v?.value ?? {})) ?? emptyValue();
        const undocked: Record<string, string> = {};
        if (v?.undocked && typeof v.undocked === 'object' && !Array.isArray(v.undocked)) {
            for (const [id, acc] of Object.entries(v.undocked as Record<string, unknown>)) if (id) undocked[id] = typeof acc === 'string' ? acc : '';
        }
        return { value: withMain(value), undocked, ...(Array.isArray(v?.own) ? { own: v.own.filter(isOwnPins) } : {}) };
    } catch {
        return { value: withMain(emptyValue()), undocked: {} };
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
        const filter = lenientFilter(r.filter);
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
            // A picture: a shared picture's reference (state/shared-picture.ts). An aesgcm:// one of
            // the 0.9.0 release candidates' is dropped, the app's wallpaper then (the owner, 2026-12-02).
            if (/^image aesgcm:\/\//.test(v)) return undefined;
            if (!['pattern', 'plain', 'none'].includes(v) && !/^image shared:\S{1,1024}$/.test(v)) throw new Error(`wallpaper takes pattern, plain, none or "image shared:...", got "${v}"`);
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

/** The records as the accounts' copies hold them: this device's switch left out, and its order (by id, so two devices write the same text). */
function published(v: WsValue): WsValue {
    const { enabled: _e, enabled_ts: _t, ...rest } = v;
    return { ...rest, workspaces: [...v.workspaces].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)) } as WsValue;
}

/**
 * Two lists merged (tags.tcl's Merge): each workspace at the version with
 * the newer `ts`, unless a removal stamped no older names it; the gone auto
 * keys united; the order of the newer list, a workspace only the other has
 * after the one it follows there.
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
