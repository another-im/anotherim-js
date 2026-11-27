/** A row a list sorts or searches by what it shows: its name, else its JID. */
export interface Named {
    name?: string | null;
    jid: string;
}

/**
 * Name order, as `ChatListFilter::lessThan`: case-insensitively on what the
 * row shows (an unnamed chat goes by its JID), with the JID breaking a tie so
 * the order is total.
 */
export function byName(a: Named, b: Named): number {
    const an = (a.name || a.jid).toLowerCase();
    const bn = (b.name || b.jid).toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    return a.jid < b.jid ? -1 : a.jid > b.jid ? 1 : 0;
}

/** The pickers' order: the shown name (or JID) in the locale's order. */
export function byShownName(a: Named, b: Named): number {
    return (a.name || a.jid).localeCompare(b.name || b.jid);
}

/** Whether `q` (trimmed and lower case already) is in one of `fields`, without case; an empty `q` finds all. */
export function matchesQuery(q: string, ...fields: Array<string | null | undefined>): boolean {
    return !q || fields.some((f) => !!f && f.toLowerCase().includes(q));
}

/** Every group named in `lists`' rows, once each, '' left out, by name. */
export function groupNames(...lists: Array<Iterable<{ groups?: readonly string[] }>>): string[] {
    const names = new Set<string>();
    for (const list of lists) for (const r of list) for (const g of r.groups ?? []) if (g) names.add(g);
    return [...names].sort((a, b) => a.localeCompare(b));
}
