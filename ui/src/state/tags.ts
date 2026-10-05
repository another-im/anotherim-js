import type { Tag, TagFilter } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import { Observable } from './observable.js';
import { onStoreOpen, type Store } from './store.js';

export { globToRegExp, tagMatches } from './tag-filter.js';

/**
 * The chat list's tags, Telegram's folders (libtacky's tags.tcl): named sets
 * of display filters the list is narrowed by, one list for the installation
 * and every account at once, the custom ones synced to the user's other
 * devices by the backend. Three are built in and fixed -- `all`, `unread`,
 * `groupchats` -- and come first, as `tags list` answers; the active tag is
 * this device's own choice.
 *
 * Both are stored rather than announced, so they are read when the store
 * opens, and kept current from `tags <Changed>`, which carries the whole
 * list and the active id whether the change was made here or on another
 * device. Which rows a tag shows is worked out on the page
 * (`tagMatches`), from the rows it already holds.
 */
export class Tags extends Observable {
    #store: Store;
    #list: readonly Tag[] = [];
    #active = 'all';

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('tags', 'Changed', (args) => {
            this.#list = tagList(args.tags);
            if (typeof args.active === 'string' && args.active) this.#active = args.active;
            this.changed();
        });
    }

    /** Every tag, the built-in ones first; [] until read. */
    get list(): readonly Tag[] {
        return this.#list;
    }

    /** The active tag's id; `all` until read. */
    get active(): string {
        return this.#active;
    }

    /** The active tag, or `all` (drawn from nothing) while the list does not hold it. */
    get activeTag(): Tag {
        return this.#list.find((tag) => tag.id === this.#active) ?? this.#list.find((tag) => tag.id === 'all') ?? ALL;
    }

    /** Read the list and the active id: what the store-open hook runs. */
    async refresh(): Promise<void> {
        const { api } = this.#store;
        const [list, active] = await Promise.all([api.tagsList(), api.tagsActive()]);
        this.#list = tagList(list);
        if (typeof active === 'string' && active) this.#active = active;
        this.changed();
    }

    /**
     * Put a tag in front. The tab moves at once; `<Changed>` confirms it, and
     * a refusal (an id gone meanwhile) puts back whatever the backend holds.
     */
    select(id: string): void {
        if (id === this.#active) return;
        this.#active = id;
        this.changed();
        this.#store.api.tagsSelect(id).catch(() =>
            this.#store.api.tagsActive().then(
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
        const tag = oneTag(await this.#store.api.tagsSet(input));
        const at = this.#list.findIndex((x) => x.id === tag.id);
        this.#list = at < 0 ? [...this.#list, tag] : this.#list.map((x, i) => (i === at ? tag : x));
        this.changed();
        return tag;
    }

    /** Remove a custom tag; the active one falls back to `all` when it was this. */
    async remove(id: string): Promise<void> {
        await this.#store.api.tagsRemove(id);
        this.#list = this.#list.filter((x) => x.id !== id);
        if (this.#active === id) this.#active = 'all';
        this.changed();
    }
}

/*
 * Read with the store, as the preferences are (state/preferences.ts): the
 * list controller narrows its rows by the tag in front from the first draw,
 * so the controller exists and has asked before any key or click, not on
 * the first use. store.ts imports nothing that leads back here, so the hook
 * is registered at import like preferences' own.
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
 * A tag's filter in one short line, for the list of tags: "Group chats ·
 * unread · *@example.com". The accounts are named only where there is more
 * than one (`accounts`, the signed-in ones) to tell apart.
 */
export function filterSummary(filter: TagFilter, accounts: readonly string[]): string {
    const parts: string[] = [];
    if (filter.kind === 'muc') parts.push(t('Group chats'));
    else if (filter.kind === 'chat') parts.push(t('Private chats'));
    if (filter.unread === true) parts.push(t('unread'));
    else if (filter.unread === false) parts.push(t('read'));
    if (filter.muted === true) parts.push(t('muted'));
    else if (filter.muted === false) parts.push(t('not muted'));
    if (filter.jid) parts.push(filter.jid);
    if (filter.groups?.length) parts.push(t('in {groups}', { groups: filter.groups.join(', ') }));
    if (filter.accounts?.length && accounts.length > 1) parts.push(filter.accounts.join(', '));
    return parts.length ? parts.join(' · ') : t('Every chat');
}

/** A tag as it came, its flags read as booleans whatever word they arrived as. */
function oneTag(raw: unknown): Tag {
    const r = (raw ?? {}) as Record<string, unknown>;
    const f = r.filter && typeof r.filter === 'object' && !Array.isArray(r.filter) ? (r.filter as Record<string, unknown>) : {};
    const filter: Record<string, unknown> = { ...f };
    for (const key of ['unread', 'muted'] as const) {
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
