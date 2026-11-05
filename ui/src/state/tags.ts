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
import { onStoreOpen, type Store } from './store.js';
import { tagMatches } from './tag-filter.js';

export { chatKeyOf, globToRegExp, tagMatches } from './tag-filter.js';

/**
 * The chat list's tags, Telegram's folders (libtacky's tags.tcl): named sets
 * of display filters the list is narrowed by, one list for the installation
 * and every account at once, the custom ones synced to the user's other
 * devices by the backend. The tab bar over the list (views/tag-bar.ts) is
 * Telegram's folder tabs (the user, 2026-10-26): "All chats", then the
 * user's own tags; the backend's two other built-ins (`unread`,
 * `groupchats`) are not drawn -- a tag of one's own does either, and can
 * be removed, where a built-in cannot.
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
    #seen: { wire: readonly Tag[]; online: string; list: readonly Tag[] } | null = null;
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

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('tags', 'Changed', (args) => {
            this.#wire = tagList(args.tags);
            this.#listAt = ++this.#gen;
            if (typeof args.active === 'string' && args.active) {
                this.#active = args.active;
                this.#activeAt = this.#gen;
            }
            this.changed();
        });
        store.settings.subscribe((key) => {
            if (key === USE_TAGS || key === TAGS_BAR || key === TAG_ONLINE) this.changed();
        });
    }

    /**
     * The tags with `online: true` put on those this installation keeps the
     * flag for (TAG_ONLINE), so tagMatches, the counts and the editor read
     * one filter; the same array while neither side moved.
     */
    get #list(): readonly Tag[] {
        const online = this.#store.settings.get(TAG_ONLINE, '');
        const seen = this.#seen;
        if (seen && seen.wire === this.#wire && seen.online === online) return seen.list;
        const ids = onlineIds(online);
        const list = ids.size
            ? this.#wire.map((tag) => (!tag.builtin && ids.has(tag.id) ? { ...tag, filter: { ...tag.filter, online: true } as TagFilter } : tag))
            : this.#wire;
        this.#seen = { wire: this.#wire, online, list };
        return list;
    }

    /** Keep or drop `id` in TAG_ONLINE. */
    #keepOnline(id: string, on: boolean): void {
        const ids = onlineIds(this.#store.settings.get(TAG_ONLINE, ''));
        if (ids.has(id) === on) return;
        if (on) ids.add(id);
        else ids.delete(id);
        this.#store.settings.set(TAG_ONLINE, ids.size ? JSON.stringify([...ids]) : '');
    }

    /** Every tag the backend has, the built-in ones first; [] until read. */
    get list(): readonly Tag[] {
        return this.#list;
    }

    /** The tabs the bar draws: All chats, then the custom tags in their order. */
    get tabs(): readonly Tag[] {
        const all = this.#list.find((tag) => tag.id === 'all') ?? ALL;
        return [all, ...this.#list.filter((tag) => !tag.builtin)];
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
        ]);
        if (this.#listAt < gen) this.#wire = tagList(list);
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
        const { online, ...filter } = input.filter as TagFilter & { online?: unknown };
        const kept = oneTag(await this.#store.api.wire.tags.set<unknown>({ ...input, filter }));
        const wire = this.#wire;
        const at = wire.findIndex((x) => x.id === kept.id);
        this.#wire = at < 0 ? [...wire, kept] : wire.map((x, i) => (i === at ? kept : x));
        this.#keepOnline(kept.id, flag(online));
        this.changed();
        return this.#list.find((x) => x.id === kept.id) ?? kept;
    }

    /** Remove a custom tag; the active one falls back to `all` when it was this. */
    async remove(id: string): Promise<void> {
        await this.#store.api.wire.tags.remove({ id });
        this.#wire = this.#wire.filter((x) => x.id !== id);
        this.#keepOnline(id, false);
        if (this.#active === id) this.#active = 'all';
        this.changed();
    }

    /**
     * Move a custom tag `by` places among the custom ones (-1 left, 1 right),
     * as `tags order` keeps it; nothing past either end.
     */
    async move(id: string, by: number): Promise<void> {
        const ids = this.custom.map((tag) => tag.id);
        const at = ids.indexOf(id);
        const to = at + by;
        if (at < 0 || to < 0 || to >= ids.length) return;
        ids.splice(at, 1);
        ids.splice(to, 0, id);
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

/** What a tab says: a built-in's words in the reader's language, a custom tag's own name. */
export function tagLabel(tag: Tag): string {
    if (tag.builtin) {
        if (tag.id === 'all') return t('All chats');
        if (tag.id === 'unread') return t('Unread');
        if (tag.id === 'groupchats') return t('Group chats');
    }
    return tag.name;
}

/**
 * A tab's count, Telegram's: the chats under the tag with unread messages,
 * the muted ones left out of `count` (`muted` counts them, for a dim pill
 * when nothing loud waits).
 */
export function tagUnread(filter: TagFilter, rows: readonly ChatEntry[], acc: string): { count: number; muted: number } {
    let count = 0;
    let muted = 0;
    for (const row of rows) {
        if (!(Number(row.unread) > 0) || !tagMatches(filter, row, row.acc || acc)) continue;
        if (isMuted(row)) muted++;
        else count++;
    }
    return { count, muted };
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

function flag(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}
