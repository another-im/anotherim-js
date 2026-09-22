import type { Message } from '../protocol/model.js';
import { label } from './drafts.js';
import type { Store } from './store.js';

/**
 * Picked-out messages in the open chat: `ChatPage.qml`'s `selectedRows`.
 *
 * Kept as the rows themselves, not only their stamps, because the header acts
 * on a selected message long after its row may have left the window. It goes
 * when the chat does.
 *
 * A long press selects its message on the way to opening its menu ("armed");
 * taking one of that menu's actions says the selection was a side effect, so
 * it goes again, and what survives is a selection built by tapping.
 */
export class Selection {
    #rows = new Map<number, Message>();
    #armed = 0;
    #chat = '';
    #listeners = new Set<() => void>();

    constructor(store: Store) {
        this.#chat = store.state.openChat;
        store.subscribe((s) => {
            if (s.openChat !== this.#chat) {
                this.#chat = s.openChat;
                this.clear();
            }
        });
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    get count(): number {
        return this.#rows.size;
    }

    has(ts: number): boolean {
        return this.#rows.has(ts);
    }

    /** Oldest first, whatever order they were picked in. */
    get rows(): Message[] {
        return [...this.#rows.values()].sort((a, b) => a.timestamp - b.timestamp);
    }

    /** The one message a header action can act on, or null with none or several. */
    get lone(): Message | null {
        return this.#rows.size === 1 ? [...this.#rows.values()][0]! : null;
    }

    toggle(m: Message): void {
        this.#armed = 0;
        if (this.#rows.has(m.timestamp)) this.#rows.delete(m.timestamp);
        else this.#rows.set(m.timestamp, m);
        this.#changed();
    }

    arm(m: Message): void {
        if (!this.#rows.has(m.timestamp)) this.toggle(m);
        this.#armed = m.timestamp;
    }

    /** A menu action was taken: an armed selection of one was only a means to it. */
    dropArmed(): void {
        if (this.#armed && this.#rows.size === 1 && this.#rows.has(this.#armed)) this.clear();
        this.#armed = 0;
    }

    clear(): void {
        this.#armed = 0;
        if (!this.#rows.size) return;
        this.#rows.clear();
        this.#changed();
    }

    /** The picked bodies joined by newlines, oldest first (`copySelected`). */
    text(): string {
        return this.rows.map(label).join('\n');
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

/** The store's one `Selection`. */
export function selection(store: Store): Selection {
    return store.feature('selection', (s) => new Selection(s));
}
