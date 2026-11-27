import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * The chat list's selection mode (the user, 2026-11-27: "multi-select in
 * the chat list -- Ctrl(/Shift)-click on desktop, and 'Select' from the
 * context menu on Android -- so we can move many contacts to a group or a
 * workspace, delete them, close them"). The picked rows by their list key
 * (model.ts `chatKey`: account and chat), in the order picked; `anchor` the
 * last one ticked by itself, where a Shift+click's range starts.
 *
 * The mode is on while a row is picked; the last one unticked, or Esc, or
 * the bar's cross, ends it. The list draws the rows' checks and the bar
 * over its header (chat-list.ts), the row menu's Select starts it here
 * (contacts.ts), the batch verbs act on `keys` (views/chat-batch.ts).
 */
export class ChatSelection extends Observable {
    #keys: string[] = [];
    #index = new Set<string>();
    #anchor = '';

    #put(keys: string[]): void {
        this.#keys = keys;
        this.#index = new Set(keys);
    }

    /** Whether the list is in selection mode. */
    get on(): boolean {
        return this.#keys.length > 0;
    }

    /** The picked rows' keys, in the order picked. */
    get keys(): readonly string[] {
        return this.#keys;
    }

    get size(): number {
        return this.#keys.length;
    }

    get anchor(): string {
        return this.#anchor;
    }

    has(key: string): boolean {
        return this.#index.has(key);
    }

    /** Start the mode with `key` picked (the menu's Select, a Ctrl+click with nothing picked). */
    start(key: string): void {
        this.#put([key]);
        this.#anchor = key;
        this.changed();
    }

    /** Tick `key` in or out; the mode ends with the last one out. */
    toggle(key: string): void {
        this.#put(this.has(key) ? this.#keys.filter((k) => k !== key) : [...this.#keys, key]);
        this.#anchor = key;
        if (!this.#keys.length) this.#anchor = '';
        this.changed();
    }

    /**
     * Shift+click: every row of `order` (the list as drawn) from the anchor
     * to `key` picked beside what already is; no anchor (or one no longer
     * drawn) picks `key` alone, as a first click would.
     */
    range(order: readonly string[], key: string): void {
        const to = order.indexOf(key);
        const from = order.indexOf(this.#anchor);
        if (to < 0) return;
        if (from < 0) {
            if (!this.has(key)) this.#put([...this.#keys, key]);
            this.#anchor = key;
            this.changed();
            return;
        }
        const [a, b] = from <= to ? [from, to] : [to, from];
        const add = order.slice(a, b + 1).filter((k) => !this.has(k));
        this.#put([...this.#keys, ...add]);
        this.changed();
    }

    /** Pick every key of `order` (Ctrl+A in the mode). */
    all(order: readonly string[]): void {
        const add = order.filter((k) => !this.has(k));
        if (!add.length) return;
        this.#put([...this.#keys, ...add]);
        this.changed();
    }

    /** Only the keys still in `present` stay picked (rows gone meanwhile drop out, the mode ending with none). */
    keep(present: ReadonlySet<string>): void {
        const left = this.#keys.filter((k) => present.has(k));
        if (left.length === this.#keys.length) return;
        this.#put(left);
        if (!left.includes(this.#anchor)) this.#anchor = left.at(-1) ?? '';
        this.changed();
    }

    /** How many of `keys` are picked. */
    count(keys: readonly string[]): number {
        return keys.filter((k) => this.has(k)).length;
    }

    /** A section's check: every one of `keys` picked, or none of them when all were already. */
    toggleAll(keys: readonly string[]): void {
        if (!keys.length) return;
        const all = keys.every((k) => this.has(k));
        const those = new Set(keys);
        this.#put(all ? this.#keys.filter((k) => !those.has(k)) : [...this.#keys, ...keys.filter((k) => !this.has(k))]);
        if (!this.has(this.#anchor)) this.#anchor = this.#keys.at(-1) ?? '';
        this.changed();
    }

    /** Leave the mode. */
    clear(): void {
        if (!this.#keys.length && !this.#anchor) return;
        this.#put([]);
        this.#anchor = '';
        this.changed();
    }
}

export function chatSelection(store: Store): ChatSelection {
    return store.feature('chat-selection', () => new ChatSelection());
}
