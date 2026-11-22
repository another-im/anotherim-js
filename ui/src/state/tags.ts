import type { Tag, TagFilter } from '../protocol/generated/api.js';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { isMuted } from './mute.js';
import { Observable } from './observable.js';
import { USE_TAGS, useTags } from './preferences.js';

/** The installation setting that says whether the chat list's tag bar is out: '1' out (the default), '0' away. Not synced. */
export const TAGS_BAR = 'ui_tags_bar';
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
import { normJid, tagMatches, type OnlineTagFilter, type PickedOn } from './tag-filter.js';

export { chatKeyOf, globToRegExp, tagMatches } from './tag-filter.js';

/**
 * The chat list's tags, Telegram's folders (libtacky's tags.tcl): named sets
 * of display filters the list is narrowed by, one list for the installation
 * and every account at once, the custom ones synced to the user's other
 * devices by the backend. The tab bar over the list (views/tag-bar.ts) is
 * Telegram's folder tabs: the backend's three built-ins -- All, Unread,
 * Groups, anotherim-swift's words -- in every account and every app alike (the user,
 * 2026-11-16, superseding 2026-10-26's All chats alone; anotherim-swift's
 * ChatListFolders), then the user's own tags. A built-in is judged by
 * {@link tagShows}: Unread is a chat with unread messages or marked unread,
 * Groups a room.
 *
 * The bar is optional: Settings' "Use tags" in Appearance (`use_tags`, on
 * by default; the user, 2026-11-03: "Remove "tag" button - add "Use tags"
 * to Appearance in Settings"). While it is off no tag narrows the list,
 * whatever tag was in front. The tag in front is this device's
 * (`tags_active`).
 *
 * The list and the active id are read when the store opens and kept current
 * from `tags <Changed>`, which carries both whether the change was made here
 * or on another device.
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

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('tags', 'Changed', (args) => {
            this.#wire = tagList(args.tags);
            this.#loaded = true;
            this.#listAt = ++this.#gen;
            this.#prunePicked();
            if (typeof args.active === 'string' && args.active) {
                this.#active = args.active;
                this.#activeAt = this.#gen;
            }
            this.changed();
        });
        store.settings.subscribe((key) => {
            if (key === USE_TAGS || key === TAGS_BAR || key === TAG_ONLINE || key === TAG_PICKED_ON) this.changed();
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

    /**
     * The tabs the bar draws: All chats, then the custom tags of the
     * account in front in their order. A tag with `accounts` belongs to
     * those accounts and has no tab on another (anotherim-js #108).
     */
    get tabs(): readonly Tag[] {
        const builtins = BUILTINS.map((fixed) => this.#list.find((tag) => tag.builtin && tag.id === fixed.id) ?? fixed);
        const acc = this.#store.state.activeAccount;
        return [...builtins, ...this.#list.filter((tag) => !tag.builtin && tagShownIn(tag, acc))];
    }

    /** The custom tags, in their order. */
    get custom(): readonly Tag[] {
        return this.#list.filter((tag) => !tag.builtin);
    }

    /**
     * Whether the tag bar is out: Settings' "Use tags" (USE_TAGS) is on and
     * the account menu's "Show tags" check has not put it away (TAGS_BAR,
     * this installation's). While it is away no tag
     * narrows the list.
     */
    get barShown(): boolean {
        return useTags(this.#store) && this.#store.settings.get(TAGS_BAR, '1') !== '0';
    }

    /** Put the bar out or away; kept for the next start. */
    setBarShown(on: boolean): void {
        this.#store.settings.set(TAGS_BAR, on ? '1' : '0');
        this.changed();
    }

    /**
     * The tab in front: the active tag while the bar draws it, else All
     * chats (a built-in the bar does not draw, chosen by an older version,
     * or a tag removed meanwhile).
     */
    get active(): string {
        return this.tabs.some((tag) => tag.id === this.#active) ? this.#active : 'all';
    }

    /** The tag in front, as `active`. */
    get activeTag(): Tag {
        const id = this.active;
        return this.tabs.find((tag) => tag.id === id) ?? ALL;
    }

    /** The filter the list is narrowed by: the tag in front's while the bar is out, none while it is away. */
    get filter(): TagFilter {
        return this.barShown ? this.activeTag.filter : {};
    }

    /**
     * The tag the list is narrowed by ({@link tagShows}): the one in front
     * while the bar is out; null for none (All chats, or the bar away).
     */
    get narrowing(): Tag | null {
        if (!this.barShown) return null;
        const tag = this.activeTag;
        return tag.builtin && tag.id === 'all' ? null : tag;
    }

    /** Read the list, the active id, "Use tags" and the bar's place: what the store-open hook runs. */
    async refresh(): Promise<void> {
        const { wire } = this.#store.api;
        const gen = ++this.#gen;
        const [list, active] = await Promise.all([
            wire.tags.list<unknown>({}),
            wire.tags.active<unknown>({}),
            this.#store.settings.read(USE_TAGS).catch(() => ''),
            this.#store.settings.read(TAGS_BAR).catch(() => ''),
            this.#store.settings.read(TAG_ONLINE).catch(() => ''),
            this.#store.settings.read(TAG_PICKED_ON).catch(() => ''),
        ]);
        if (this.#listAt < gen) this.#wire = tagList(list);
        this.#loaded = true;
        if (typeof active === 'string' && active && this.#activeAt < gen) this.#active = active;
        this.changed();
    }

    /**
     * Put a tag in front. The tab moves at once; `<Changed>` confirms it, and
     * a refusal (an id gone meanwhile) puts back whatever the backend holds.
     */
    select(id: string): void {
        if (id === this.active) return;
        this.#active = id;
        this.#activeAt = ++this.#gen;
        this.changed();
        const { wire } = this.#store.api;
        wire.tags.select({ id }).catch(() =>
            wire.tags.active<unknown>({}).then(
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
        const kept = oneTag(await this.#store.api.wire.tags.set<unknown>({ ...input, filter }));
        const wire = this.#wire;
        const at = wire.findIndex((x) => x.id === kept.id);
        this.#wire = at < 0 ? [...wire, kept] : wire.map((x, i) => (i === at ? kept : x));
        this.#keepOnline(kept.id, flag(online));
        this.#keepPicked(kept.id, pickedFor(onePicked(picked), kept.filter));
        this.changed();
        return this.#list.find((x) => x.id === kept.id) ?? kept;
    }

    /** Remove a custom tag; the active one falls back to `all` when it was this. */
    async remove(id: string): Promise<void> {
        await this.#store.api.wire.tags.remove({ id });
        this.#wire = this.#wire.filter((x) => x.id !== id);
        this.#keepOnline(id, false);
        this.#keepPicked(id, undefined);
        if (this.#active === id) this.#active = 'all';
        this.changed();
    }

    /**
     * Move a custom tag `by` tabs among the custom ones the bar draws (-1
     * left, 1 right), past the tag it lands beside, as `tags order` keeps
     * it; a tag of another account (not drawn) keeps its place among the
     * rest. Nothing past either end.
     */
    async move(id: string, by: number): Promise<void> {
        const shown = this.tabs.filter((tag) => !tag.builtin).map((tag) => tag.id);
        const at = shown.indexOf(id);
        const beside = shown[at + by];
        if (at < 0 || beside === undefined || by === 0) return;
        const ids = this.custom.map((tag) => tag.id).filter((x) => x !== id);
        ids.splice(ids.indexOf(beside) + (by > 0 ? 1 : 0), 0, id);
        const list = tagList(await this.#store.api.wire.tags.order<unknown>({ ids }));
        if (list.length) this.#wire = list;
        this.changed();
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

const ALL: Tag = { id: 'all', name: 'All chats', filter: {}, builtin: true };

/** The built-ins the bar draws, in its order; one the backend did not list is drawn as this. */
const BUILTINS: readonly Tag[] = [
    ALL,
    { id: 'unread', name: 'Unread', filter: { unread: true }, builtin: true },
    { id: 'groupchats', name: 'Group chats', filter: { kind: 'muc' }, builtin: true },
];

/**
 * Whether `row` (of account `acc`) is under `tag`: a built-in as
 * anotherim-swift judges it (ChatListFolders) -- All chats every chat,
 * Unread a chat with unread messages or marked unread, Groups a room --
 * and a custom tag by its filter ({@link tagMatches}).
 */
export function tagShows(tag: Tag, row: ChatEntry, acc: string): boolean {
    if (tag.builtin) {
        if (tag.id === 'all') return true;
        if (tag.id === 'unread') return Number(row.unread) > 0 || flag(row.marked_unread);
        if (tag.id === 'groupchats') return (row.kind ?? (row.groupchat ? 'muc' : 'chat')) === 'muc';
    }
    return tagMatches(tag.filter, row, acc);
}

/**
 * Whether a tag has a tab on account `acc`: a built-in and a tag without
 * `accounts` on every account, else on the ones it names (anotherim-js
 * #108). No account, every tag.
 */
export function tagShownIn(tag: Tag, acc: string): boolean {
    if (tag.builtin || !acc) return true;
    const accounts = tag.filter.accounts;
    return !Array.isArray(accounts) || !accounts.length || accounts.includes(normJid(acc));
}

/** What a tab says: a built-in's words in the reader's language, a custom tag's own name. */
export function tagLabel(tag: Tag): string {
    if (tag.builtin) {
        if (tag.id === 'all') return t('All');
        if (tag.id === 'unread') return t('Unread');
        if (tag.id === 'groupchats') return t('Groups');
    }
    return tag.name;
}

/**
 * A tab's count, Telegram's: the chats under the tag with unread messages
 * or marked unread, the muted ones left out of `count` (`muted` counts
 * them, for a dim pill when nothing loud waits). `tag` is a Tag (a
 * built-in judged as {@link tagShows} does) or a custom tag's filter.
 */
export function tagUnread(tag: Tag | TagFilter, rows: readonly ChatEntry[], acc: string): { count: number; muted: number } {
    const whole: Tag = isTag(tag) ? tag : { id: '', name: '', filter: tag, builtin: false };
    let count = 0;
    let muted = 0;
    for (const row of rows) {
        if (!(Number(row.unread) > 0 || flag(row.marked_unread)) || !tagShows(whole, row, row.acc || acc)) continue;
        if (isMuted(row)) muted++;
        else count++;
    }
    return { count, muted };
}

function isTag(x: Tag | TagFilter): x is Tag {
    const r = x as Record<string, unknown>;
    return typeof r.id === 'string' && typeof r.builtin === 'boolean' && !!r.filter && typeof r.filter === 'object';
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
