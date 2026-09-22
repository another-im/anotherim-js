import type { Store } from '../state/store.js';

/**
 * Window-wide keyboard shortcuts (the Qt client's `Shortcut` items), from
 * whichever feature owns each. `key` is written the way it reads:
 * "Ctrl+F", "Ctrl+Shift+Tab", "Escape". Ctrl also matches Cmd on a Mac.
 *
 * A handler returns false to say "not mine now" and let the key through.
 */
type Handler = (e: KeyboardEvent, store: Store) => boolean | void;

const table = new Map<string, Handler[]>();

export function shortcut(key: string, fn: Handler): void {
    const k = normalise(key);
    table.set(k, [...(table.get(k) ?? []), fn]);
}

/** The shell's keydown listener. True when a shortcut took the key. */
export function dispatchShortcut(e: KeyboardEvent, store: Store): boolean {
    const parts = [];
    if (e.ctrlKey || e.metaKey) parts.push('ctrl');
    if (e.altKey) parts.push('alt');
    if (e.shiftKey) parts.push('shift');
    parts.push(e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase());
    const handlers = table.get(parts.join('+'));
    if (!handlers) return false;
    for (const fn of handlers) {
        if (fn(e, store) !== false) {
            e.preventDefault();
            return true;
        }
    }
    return false;
}

function normalise(key: string): string {
    const bits = key.split('+').map((b) => b.trim().toLowerCase());
    const mods = ['ctrl', 'alt', 'shift'].filter((m) => bits.includes(m));
    const rest = bits.filter((b) => !['ctrl', 'alt', 'shift', 'cmd', 'meta'].includes(b));
    if (bits.includes('cmd') || bits.includes('meta')) if (!mods.includes('ctrl')) mods.unshift('ctrl');
    return [...mods, ...rest].join('+');
}
