/*
 * This browser's localStorage, for what belongs to the device alone (a
 * theme pick, a pane width). Storage can be blocked (a private window, a
 * sandboxed frame): then a read is empty and a write is not kept.
 */

export function localGet(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/** Keeps `value`, or removes the key for null; false when storage refused. */
export function localSet(key: string, value: string | null): boolean {
    try {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
        return true;
    } catch {
        return false;
    }
}

/** The key's JSON, null when it is missing or not JSON. */
export function localJson(key: string): unknown {
    try {
        return JSON.parse(localGet(key) ?? 'null') as unknown;
    } catch {
        return null;
    }
}

/** Keeps `v` as JSON; null, an empty array or an object without keys removes the key. */
export function localSetJson(key: string, v: unknown): boolean {
    const empty = v === null || v === undefined || (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length);
    return localSet(key, empty ? null : JSON.stringify(v));
}
