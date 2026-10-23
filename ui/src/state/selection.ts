import { isNotice, type Message } from '../protocol/model.js';
import { label } from './drafts.js';
import type { Store } from './store.js';

/**
 * Picked-out messages in the open chat: `ChatPage.qml`'s `selectedRows`.
 *
 * Kept as the rows themselves, not only their stamps, because the header acts
 * on a selected message long after its row may have left the window. It goes
 * when the chat does.
 *
 * A message whose menu a long press opened is selected on the way ("armed");
 * taking one of that menu's actions says a selection of that one message was
 * only a means to it, so it goes again, even when an earlier long press had
 * picked it (views/drag-select.ts: the second press is the menu's). What
 * survives an action is a selection of several, or one never acted on.
 *
 * A run of messages is picked as a file manager picks files: the last row
 * picked or unpicked one at a time is the anchor (`toggle`, `beginRange`),
 * and `extend` makes the picked set what was picked before that anchor plus
 * every message from the anchor to the row named, so a drag (views/drag-select.ts)
 * or a Shift-click that comes back towards the anchor gives rows up again.
 * The run is by timestamp, not by element or index: rows are reused as the
 * window pages, and a page landing above moves every index.
 */
export class Selection {
    #rows = new Map<number, Message>();
    #armed = 0;
    #chat = '';
    /** The row a run is measured from; 0 for none. */
    #anchor = 0;
    /** What was picked before the anchor was set, which a run adds to. */
    #base = new Map<number, Message>();
    /** What the run itself holds, so shrinking it gives exactly those back. */
    #run = new Map<number, Message>();
    #listeners = new Set<() => void>();
    #store: Store;

    constructor(store: Store) {
        this.#store = store;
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

    /** The row a run is measured from, 0 when there is none. */
    get anchor(): number {
        return this.#anchor;
    }

    /** Pick or unpick one message, which becomes the anchor of the next run (Ctrl-click, a tap). */
    toggle(m: Message): void {
        this.#armed = 0;
        if (this.#rows.has(m.timestamp)) this.#rows.delete(m.timestamp);
        else this.#rows.set(m.timestamp, m);
        this.#anchorAt(m);
        this.#changed();
    }

    /** Pick `m`, if it is not, and make it the anchor of a run (a drag begins on it). */
    beginRange(m: Message): void {
        this.#armed = 0;
        const added = !this.#rows.has(m.timestamp);
        this.#rows.set(m.timestamp, m);
        this.#anchorAt(m);
        if (added) this.#changed();
    }

    /**
     * The run from the anchor to the message at `ts`, both ends included,
     * over `list` (the window, oldest first): what was picked before the
     * anchor stays, the run is replaced. A row of the run that the window
     * has since paged away is kept while it is still inside the run. Call
     * rows are not messages anyone said and are passed over. With no anchor
     * this picks the one message, as a first Shift-click does.
     */
    extend(list: readonly Message[], ts: number): void {
        if (!this.#anchor) {
            const m = list.find((x) => x.timestamp === ts);
            if (m && selectable(m)) this.beginRange(m);
            return;
        }
        this.#armed = 0;
        const lo = Math.min(this.#anchor, ts);
        const hi = Math.max(this.#anchor, ts);
        const run = new Map<number, Message>();
        for (const [k, m] of this.#run) if (k >= lo && k <= hi) run.set(k, m);
        for (const m of list) {
            if (m.timestamp > hi) break;
            if (m.timestamp >= lo && selectable(m)) run.set(m.timestamp, m);
        }
        const rows = new Map(this.#base);
        for (const [k, m] of run) rows.set(k, m);
        this.#run = run;
        if (sameKeys(rows, this.#rows)) return;
        this.#rows = rows;
        this.#changed();
    }

    arm(m: Message): void {
        if (!this.#rows.has(m.timestamp)) this.toggle(m);
        else this.#anchorAt(m);
        this.#armed = m.timestamp;
    }

    /** A menu action was taken: an armed selection of one was only a means to it. */
    dropArmed(): void {
        if (this.#armed && this.#rows.size === 1 && this.#rows.has(this.#armed)) this.clear();
        this.#armed = 0;
    }

    clear(): void {
        this.#armed = 0;
        this.#anchor = 0;
        this.#base.clear();
        this.#run.clear();
        if (!this.#rows.size) return;
        this.#rows.clear();
        this.#changed();
    }

    /**
     * What Copy puts on the clipboard: the picked messages oldest first, each
     * as Telegram exports a selection (the user, 2026-10-05) --
     *
     *     who@example.com, [2026-10-04 19:58:39]
     *     the words
     *
     * -- a blank line between messages. Who: our own account's address for
     * our messages, the sender's bare address in a 1:1, their nick in a
     * room. The stamp is local time, `YYYY-MM-DD HH:MM:SS`.
     */
    text(): string {
        const acc = this.#store.state.activeAccount;
        return this.rows.map((m) => `${sender(m, acc)}, [${exportStamp(m.timestamp)}]\n${label(m)}`).join('\n\n');
    }

    #anchorAt(m: Message): void {
        this.#anchor = m.timestamp;
        this.#base = new Map(this.#rows);
        this.#base.delete(m.timestamp);
        this.#run = new Map();
        if (this.#rows.has(m.timestamp)) this.#run.set(m.timestamp, m);
    }

    #changed(): void {
        for (const fn of [...this.#listeners]) fn();
    }
}

/** Who said it, as the copied text names them (see `text`). */
export function sender(m: Message, acc: string): string {
    if (m.is_outgoing) return acc;
    const from = m.from_jid ?? '';
    const slash = from.indexOf('/');
    // `room/nick`: the nick is what the room shows; a bare address is a person.
    return slash > 0 ? from.slice(slash + 1) : from || m.nick || '';
}

/** `2026-10-04 19:58:39`, the local time of a microsecond stamp. */
export function exportStamp(ts: number): string {
    const d = new Date(ts / 1000);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** A message a run picks up: anything but a call's line, an unreadable run's pill or a notice in the history. */
export function selectable(m: Message): boolean {
    return m.content?.type !== 'call' && m.content?.type !== 'unreadable' && !isNotice(m);
}

function sameKeys(a: Map<number, unknown>, b: Map<number, unknown>): boolean {
    if (a.size !== b.size) return false;
    for (const k of a.keys()) if (!b.has(k)) return false;
    return true;
}

/** The store's one `Selection`. */
export function selection(store: Store): Selection {
    return store.feature('selection', (s) => new Selection(s));
}
