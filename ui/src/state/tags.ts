import type { Dict, Tag, TagFilter } from '../protocol/generated/api.js';
import { Observable } from './observable.js';

/**
 * The installation setting that holds, as a JSON list of tag ids, the tags
 * whose "Offline contacts" switch is on (the host key `online`). libtacky
 * refuses a key it does not know from a host on `tags set` (tags.tcl's
 * strict Normalize), so the key stays here, per installation and not
 * synced, until tags.tcl learns it; a tag that arrives with `online` from
 * the backend keeps it either way. Not synced.
 */
export const TAG_ONLINE = 'tag_online';
/**
 * The installation setting that holds, as JSON, which accounts each tag's
 * hand-picked chats were picked on: `{ "<tag id>": PickedOn }`
 * (state/tag-filter.ts; anotherim-js #108). libtacky keeps `chats` and
 * `exclude` as bare JIDs and refuses a key it does not know on `tags set`,
 * so this stays here, per installation and not synced, as TAG_ONLINE does;
 * a chat without an entry counts on every account, as before 0.8.6.
 */
export const TAG_PICKED_ON = 'tag_picked_on';
import { onStoreOpen, type Store } from './store.js';
import { normJid, type OnlineTagFilter, type PickedOn } from './tag-filter.js';

export { chatKeyOf, globToRegExp, tagMatches } from './tag-filter.js';

/**
 * The synced tag records (libtacky's tags.tcl), which the app draws as
 * workspaces since 0.9.0-beta7 (state/workspaces.ts; WSP-DESIGN.md: tags
 * are replaced by workspaces, one concept): named sets of display filters
 * with a symbol, a colour, a notification setting and rules, one list for
 * the installation and every account at once, synced to the user's other
 * devices by the backend. The backend's three built-in tags (All, Unread,
 * Groups) are kept for older hosts and not drawn: `custom` is the list.
 *
 * The list and the active id are read when the store opens and kept current
 * from `tags <Changed>`, which carries both whether the change was made here
 * or on another device. The active one is this device's (`tags_active`).
 */
export class Tags extends Observable {
    #store: Store;
    /** The tags as the backend gave them; `#list` adds this installation's `online` to them. */
    #wire: readonly Tag[] = [];
    #seen: { wire: readonly Tag[]; online: string; picked: string; list: readonly Tag[] } | null = null;
    #active = 'all';
    /**
     * Every read's start and every write takes the next number; the list
     * and the active id keep the number of their last write, so a `refresh`
     * that went out before it (a `select` shown at once, a `<Changed>`)
     * does not put back what was there.
     */
    #gen = 0;
    #listAt = 0;
    #activeAt = 0;
    #loaded = false;
    /** Which auto workspaces libtacky makes (`workspaces auto`, 1.3.0-rc7): synced, both off until turned on. */
    #kinds: AutoKinds = { rooms: false, accounts: false };
    #kindsLoaded = false;
    #kindsAt = 0;
    /** The switch read after the list last came: a list another device changed brings its switch, read a moment later. */
    #kindsCurrent = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('workspaces', 'Changed', (args) => {
            this.#wire = tagList(args.tags);
            this.#loaded = true;
            this.#listAt = ++this.#gen;
            this.#prunePicked();
            if (typeof args.active === 'string' && args.active) {
                this.#active = args.active;
                this.#activeAt = this.#gen;
            }
            // The switch rides in the same list: another device's turn is told by this event, read now.
            this.#kindsCurrent = false;
            this.changed();
            void this.#readKinds();
        });
        store.settings.subscribe((key) => {
            if (key === TAG_ONLINE || key === TAG_PICKED_ON) this.changed();
        });
    }

    /**
     * The tags with `online: true` put on those this installation keeps the
     * flag for (TAG_ONLINE), and `picked_on` on those whose hand-picked
     * chats it knows the accounts of (TAG_PICKED_ON), so tagMatches, the
     * counts and the editor read one filter; the same array while nothing
     * moved.
     */
    get #list(): readonly Tag[] {
        const online = this.#store.settings.get(TAG_ONLINE, '');
        const picked = this.#store.settings.get(TAG_PICKED_ON, '');
        const seen = this.#seen;
        if (seen && seen.wire === this.#wire && seen.online === online && seen.picked === picked) return seen.list;
        const ids = onlineIds(online);
        const on = pickedMap(picked);
        const list =
            ids.size || on.size
                ? this.#wire.map((tag) => {
                      if (tag.builtin) return tag;
                      const mine = on.get(tag.id);
                      const p = mine && pickedFor(mine, tag.filter);
                      if (!ids.has(tag.id) && !p) return tag;
                      const filter: OnlineTagFilter = { ...tag.filter };
                      if (ids.has(tag.id)) filter.online = true;
                      if (p) filter.picked_on = p;
                      return { ...tag, filter: filter as TagFilter };
                  })
                : this.#wire;
        this.#seen = { wire: this.#wire, online, picked, list };
        return list;
    }

    /** Keep `picked` (or nothing) as the accounts of tag `id`'s hand-picked chats. */
    #keepPicked(id: string, picked: PickedOn | undefined): void {
        const on = pickedMap(this.#store.settings.get(TAG_PICKED_ON, ''));
        if (picked) on.set(id, picked);
        else if (!on.has(id)) return;
        else on.delete(id);
        this.#store.settings.set(TAG_PICKED_ON, on.size ? JSON.stringify(Object.fromEntries(on)) : '');
    }

    /**
     * A list that came (here or from another device): the accounts kept for
     * a chat no longer in its tag's list go, so a chat taken out elsewhere
     * and put back counts on every account again rather than on the old
     * ones. A tag not in the list is left alone.
     */
    #prunePicked(): void {
        const raw = this.#store.settings.get(TAG_PICKED_ON, '');
        if (!raw) return;
        const on = pickedMap(raw);
        let moved = false;
        for (const tag of this.#wire) {
            const mine = on.get(tag.id);
            if (!mine) continue;
            const p = pickedFor(mine, tag.filter);
            if (JSON.stringify(p ?? null) === JSON.stringify(mine)) continue;
            moved = true;
            if (p) on.set(tag.id, p);
            else on.delete(tag.id);
        }
        if (moved) this.#store.settings.set(TAG_PICKED_ON, on.size ? JSON.stringify(Object.fromEntries(on)) : '');
    }

    /** Keep or drop `id` in TAG_ONLINE. */
    #keepOnline(id: string, on: boolean): void {
        const ids = onlineIds(this.#store.settings.get(TAG_ONLINE, ''));
        if (ids.has(id) === on) return;
        if (on) ids.add(id);
        else ids.delete(id);
        this.#store.settings.set(TAG_ONLINE, ids.size ? JSON.stringify([...ids]) : '');
    }

    /** Whether the list was read (or told) at least once: a tag missing from it is gone. */
    get loaded(): boolean {
        return this.#loaded;
    }

    /** Every tag the backend has, the built-in ones first; [] until read. */
    get list(): readonly Tag[] {
        return this.#list;
    }

    /** The custom tags, in their order. */
    get custom(): readonly Tag[] {
        return this.#list.filter((tag) => !tag.builtin);
    }

    /** Which kinds of auto workspace are made: a workspace for each MUX room, for each account (Settings, Behaviour). */
    get kinds(): AutoKinds {
        return this.#kinds;
    }

    /** Whether `kinds` was read: until then nothing is made or taken away by it. */
    get kindsLoaded(): boolean {
        return this.#kindsLoaded;
    }

    /** Whether `kinds` was read after the list last came (what takes workspaces away waits for it). */
    get kindsCurrent(): boolean {
        return this.#kindsLoaded && this.#kindsCurrent;
    }

    /** Turn a kind on or off for every device (`workspaces auto`); turning one on lets its deleted workspaces back. */
    async setKinds(change: Partial<AutoKinds>): Promise<void> {
        // Taken from the answer, not ahead of it: what is made on the change asks libtacky, which must know it first.
        const at = ++this.#gen;
        try {
            this.#takeKinds(await this.#store.api.wire.workspaces.auto<unknown>(change), at);
        } catch {
            await this.#readKinds();
        }
    }

    async #readKinds(): Promise<void> {
        const gen = ++this.#gen;
        try {
            this.#takeKinds(await this.#store.api.wire.workspaces.auto<unknown>({}), gen);
        } catch {
            // A backend without the switch (before libtacky 1.3.0-rc7): it makes them as it did.
        }
    }

    #takeKinds(raw: unknown, gen: number): void {
        if (this.#kindsAt > gen) return;
        const r = (raw ?? {}) as Record<string, unknown>;
        const next = { rooms: flag(r.rooms), accounts: flag(r.accounts) };
        const moved = !this.#kindsLoaded || !this.#kindsCurrent || next.rooms !== this.#kinds.rooms || next.accounts !== this.#kinds.accounts;
        this.#kinds = next;
        this.#kindsAt = gen;
        this.#kindsLoaded = true;
        if (gen >= this.#listAt) this.#kindsCurrent = true;
        if (moved) this.changed();
    }

    /** The id this device put in front last ('all' until one was chosen); the workspaces fall back from it. */
    get active(): string {
        return this.#active;
    }

    /** Read the list and the active id: what the store-open hook runs. */
    async refresh(): Promise<void> {
        const { wire } = this.#store.api;
        const gen = ++this.#gen;
        const [list, active] = await Promise.all([
            wire.workspaces.list<unknown>({}),
            wire.workspaces.active<unknown>({}),
            this.#store.settings.read(TAG_ONLINE).catch(() => ''),
            this.#store.settings.read(TAG_PICKED_ON).catch(() => ''),
        ]);
        if (this.#listAt < gen) this.#wire = tagList(list);
        this.#loaded = true;
        if (typeof active === 'string' && active && this.#activeAt < gen) this.#active = active;
        this.changed();
        await this.#readKinds();
    }

    /**
     * Put a tag in front. The tab moves at once; `<Changed>` confirms it, and
     * a refusal (an id gone meanwhile) puts back whatever the backend holds.
     */
    select(id: string): void {
        if (id === this.#active) return;
        this.#active = id;
        this.#activeAt = ++this.#gen;
        this.changed();
        const { wire } = this.#store.api;
        wire.workspaces.select({ id }).catch(() =>
            wire.workspaces.active<unknown>({}).then(
                (active) => {
                    if (typeof active !== 'string' || !active || active === this.#active) return;
                    this.#active = active;
                    this.changed();
                },
                () => undefined,
            ),
        );
    }

    /**
     * Make a custom tag (no id) or change one, name and filter whole. Resolves
     * with the tag as the backend kept it, already in `list`; rejects with
     * the backend's refusal (an empty name, a built-in id), for `errorText`.
     * `online` does not go to the backend, which refuses it (TAG_ONLINE):
     * it is kept here by the tag's id.
     */
    async save(input: { id?: string; name: string; filter: TagFilter }): Promise<Tag> {
        const { online, picked_on: picked, ...filter } = input.filter as TagFilter & { online?: unknown; picked_on?: unknown };
        const kept = oneTag(await this.#store.api.wire.workspaces.set<unknown>({ ...input, filter }));
        const wire = this.#wire;
        const at = wire.findIndex((x) => x.id === kept.id);
        this.#wire = at < 0 ? [...wire, kept] : wire.map((x, i) => (i === at ? kept : x));
        this.#keepOnline(kept.id, flag(online));
        this.#keepPicked(kept.id, pickedFor(onePicked(picked), kept.filter));
        this.changed();
        return this.#list.find((x) => x.id === kept.id) ?? kept;
    }

    /**
     * Remove a custom tag; the active one falls back to `all` when it was
     * this. An auto workspace removed is not made again (`gone`), unless
     * `gone` is false: its cause went (a room left).
     */
    async remove(id: string, gone = true): Promise<void> {
        await this.#store.api.wire.workspaces.remove({ id, ...(gone ? {} : { gone: false }) });
        this.#wire = this.#wire.filter((x) => x.id !== id);
        this.#keepOnline(id, false);
        this.#keepPicked(id, undefined);
        if (this.#active === id) this.#active = 'all';
        this.changed();
    }

    /**
     * Remove the workspaces that show no chat (`workspaces sweep`, libtacky
     * 1.3.0-rc7, which also sweeps by itself after a chat or an account
     * went): what it removed, [] for none or a backend from before it. The
     * list comes back as `<Changed>`, the names as `<Swept>`.
     */
    async sweep(): Promise<{ id: string; name: string }[]> {
        try {
            const got = await this.#store.api.wire.workspaces.sweep<unknown>({});
            return Array.isArray(got) ? (got as { id: string; name: string }[]) : [];
        } catch {
            return [];
        }
    }

    /** Put the custom tags in the order of `ids` (`tags order`); the rest keep their places after them. */
    async order(ids: readonly string[]): Promise<void> {
        const list = tagList(await this.#store.api.wire.workspaces.order<unknown>({ ids: [...ids] }));
        if (list.length) this.#wire = list;
        this.changed();
    }

    /**
     * An auto workspace's id (`tags ensure`): made once, named `name`, with
     * `filter`; '' when the user removed or dismissed it before. With `id`,
     * that tag (one with no `auto` yet) takes the key instead.
     */
    async ensure(auto: string, name: string, filter: TagFilter = {}, id = ''): Promise<string> {
        const got = await this.#store.api.wire.workspaces.ensure<unknown>({ auto, ...(name ? { name } : {}), filter: filter as unknown as Dict, ...(id ? { id } : {}) });
        // The list as it is now, whatever `<Changed>` says and when.
        await this.refresh();
        return typeof got === 'string' ? got : '';
    }

    /** Never make the auto workspace `auto` again, and remove it if it is there (`tags dismiss`). */
    async dismiss(auto: string): Promise<void> {
        await this.#store.api.wire.workspaces.dismiss({ auto });
        await this.refresh();
    }
}

/*
 * Read with the store, as the preferences are (state/preferences.ts): the
 * list controller narrows its rows by the tag in front from the first draw.
 */
onStoreOpen((store) => void tags(store).refresh().catch(() => undefined));

export function tags(store: Store): Tags {
    return store.feature('tags', (s) => new Tags(s));
}

/** Which auto workspaces are made (libtacky's WorkspaceKinds). */
export interface AutoKinds {
    rooms: boolean;
    accounts: boolean;
}

/** A tag as it came, its flags read as booleans whatever word they arrived as. */
function oneTag(raw: unknown): Tag {
    const r = (raw ?? {}) as Record<string, unknown>;
    const f = r.filter && typeof r.filter === 'object' && !Array.isArray(r.filter) ? (r.filter as Record<string, unknown>) : {};
    const filter: Record<string, unknown> = { ...f };
    for (const key of ['unread', 'muted', 'bot', 'channel', 'online'] as const) {
        if (key in filter) filter[key] = flag(filter[key]);
    }
    return { id: String(r.id ?? ''), name: String(r.name ?? ''), filter: filter as TagFilter, builtin: flag(r.builtin) };
}

function tagList(raw: unknown): Tag[] {
    return Array.isArray(raw) ? raw.map(oneTag).filter((tag) => tag.id) : [];
}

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
            const p = onePicked(one);
            if (id && p) out.set(id, p);
        }
    } catch {
        // Not JSON: nothing kept.
    }
    return out;
}

/** One tag's PickedOn as it came, keys lowercased and accounts bare; undefined for nothing. */
function onePicked(raw: unknown): PickedOn | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const out: PickedOn = {};
    for (const list of ['chats', 'exclude'] as const) {
        const m = (raw as Record<string, unknown>)[list];
        if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
        const kept: Record<string, string[]> = {};
        for (const [key, accs] of Object.entries(m)) {
            if (!Array.isArray(accs)) continue;
            const bare = [...new Set(accs.filter((a): a is string => typeof a === 'string').map(normJid).filter(Boolean))];
            if (key && bare.length) kept[key.toLowerCase()] = bare;
        }
        if (Object.keys(kept).length) out[list] = kept;
    }
    return Object.keys(out).length ? out : undefined;
}

/** `p` narrowed to the chats `filter` still lists; undefined when none is left. */
function pickedFor(p: PickedOn | undefined, filter: TagFilter): PickedOn | undefined {
    if (!p) return undefined;
    const out: PickedOn = {};
    for (const list of ['chats', 'exclude'] as const) {
        const keys = filter[list];
        const m = p[list];
        if (!m || !Array.isArray(keys)) continue;
        const kept = Object.fromEntries(Object.entries(m).filter(([key]) => keys.includes(key)));
        if (Object.keys(kept).length) out[list] = kept;
    }
    return Object.keys(out).length ? out : undefined;
}

function flag(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}
