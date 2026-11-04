import type { Tag, TagFilter } from '../protocol/generated/api.js';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { isMuted } from './mute.js';
import { Observable } from './observable.js';
import { USE_TAGS, useTags } from './preferences.js';

/** The installation setting that says whether the chat list's tag bar is out: '1' out (the default), '0' away. Not synced. */
export const TAGS_BAR = 'ui_tags_bar';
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
    #list: readonly Tag[] = [];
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
            this.#list = tagList(args.tags);
            this.#listAt = ++this.#gen;
            if (typeof args.active === 'string' && args.active) {
                this.#active = args.active;
                this.#activeAt = this.#gen;
            }
            this.changed();
        });
        store.settings.subscribe((key) => {
            if (key === USE_TAGS || key === TAGS_BAR) this.changed();
        });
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
     * the folder button beside the search box has not put it away (TAGS_BAR,
     * this installation's; the user, 2026-11-04). While it is away no tag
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
        ]);
        if (this.#listAt < gen) this.#list = tagList(list);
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
     */
    async save(input: { id?: string; name: string; filter: TagFilter }): Promise<Tag> {
        const tag = oneTag(await this.#store.api.wire.tags.set<unknown>(input));
        const at = this.#list.findIndex((x) => x.id === tag.id);
        this.#list = at < 0 ? [...this.#list, tag] : this.#list.map((x, i) => (i === at ? tag : x));
        this.changed();
        return tag;
    }

    /** Remove a custom tag; the active one falls back to `all` when it was this. */
    async remove(id: string): Promise<void> {
        await this.#store.api.wire.tags.remove({ id });
        this.#list = this.#list.filter((x) => x.id !== id);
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
        if (list.length) this.#list = list;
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

function flag(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}
