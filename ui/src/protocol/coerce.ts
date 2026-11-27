/**
 * tacky's JSON wire values as the page reads them. The schema gives types,
 * but older backends and settings rows hand back strings ("1", "0.5"), so
 * every reader goes through these.
 */

/** Text: '' for null/undefined, anything else as String(v). */
export function wireStr(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

/** A boolean as tacky writes one: true, 1, "1" or "true". */
export function wireBool(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true';
}

/** A finite number, else `fallback`. */
export function wireNum(v: unknown, fallback = 0): number {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : fallback;
}

/** A data form's boolean field (XEP-0004): its first value is "1" or "true". */
export function fieldTrue(v: readonly string[] | undefined): boolean {
    const s = v?.[0]?.trim().toLowerCase();
    return s === '1' || s === 'true';
}
