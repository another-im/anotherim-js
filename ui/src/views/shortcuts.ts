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
    parts.push(keyName(e));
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

/**
 * The key's name in the table's spelling.
 *
 * `e.key` is what the layout makes of the key, which is the wrong thing for
 * a chord: with Shift held, WebKitGTK reports `ISO_Left_Tab` or
 * `Unidentified` for Tab (the GTK keymap's name for Shift+Tab), a digit
 * comes back as the symbol over it, and a letter on a Cyrillic layout is
 * not the letter the shortcut was written for. So Tab is read from
 * `e.code`, and so is a letter or digit whenever `e.key` is not a plain
 * ASCII one -- while a plain one keeps `e.key`, since on AZERTY the key at
 * `KeyQ` really is A.
 */
export function keyName(e: KeyboardEvent): string {
    const code = e.code ?? '';
    if (code === 'Tab' || e.key === 'ISO_Left_Tab') return 'tab';
    const key = e.key ?? '';
    if (key.length === 1 && /[a-z0-9]/i.test(key)) return key.toLowerCase();
    const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
    if (m) return (m[1] ?? m[2] ?? '').toLowerCase();
    return key.toLowerCase();
}

function normalise(key: string): string {
    const bits = key.split('+').map((b) => b.trim().toLowerCase());
    const mods = ['ctrl', 'alt', 'shift'].filter((m) => bits.includes(m));
    const rest = bits.filter((b) => !['ctrl', 'alt', 'shift', 'cmd', 'meta'].includes(b));
    if (bits.includes('cmd') || bits.includes('meta')) if (!mods.includes('ctrl')) mods.unshift('ctrl');
    return [...mods, ...rest].join('+');
}
