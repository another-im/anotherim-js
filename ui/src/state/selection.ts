import { isMailNotice, isNotice, messageAttachments, messageBody, type Message } from '../protocol/model.js';
import { copyText } from './drafts.js';
import { keyOf, type MsgKey } from '../protocol/message-key.js';
import type { Store } from './store.js';
import { Observable } from './observable.js';

/**
 * Picked-out messages in the open chat: `ChatPage.qml`'s `selectedRows`.
 *
 * Kept as the rows themselves, by their keys (`message-key.ts`), because the header acts
 * on a selected message long after its row may have left the window. It goes
 * when the chat does.
 *
 * Opening a message's menu, by a right click or a long press, picks
 * nothing (views/drag-select.ts); the menu's Select picks the message.
 *
 * A run of messages is picked as a file manager picks files: the last row
 * picked or unpicked one at a time is the anchor (`toggle`, `beginRange`),
 * and `extend` makes the picked set what was picked before that anchor plus
 * every message from the anchor to the row named, so a drag (views/drag-select.ts)
 * or a Shift-click that comes back towards the anchor gives rows up again.
 * The run is by timestamp, the chat's order, not by element or index: rows
 * are reused as the window pages, and a page landing above moves every index.
 */
export class Selection extends Observable {
    #rows = new Map<MsgKey, Message>();
    #chat = '';
    /** The row a run is measured from (its key); '' for none. */
    #anchor: MsgKey = '';
    /** That row's stamp, where the run is measured from. */
    #anchorTs = 0;
    /** What was picked before the anchor was set, which a run adds to. */
    #base = new Map<MsgKey, Message>();
    /** What the run itself holds, so shrinking it gives exactly those back. */
    #run = new Map<MsgKey, Message>();
    /**
     * The rows picked file by file: a message of several
     * files whose ticks name only some of them, by their places in
     * `content.attachments`. A row picked whole has no entry here.
     */
    #files = new Map<MsgKey, readonly number[]>();
    #store: Store;

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#chat = store.state.openChat;
        store.subscribe((s) => {
            if (s.openChat !== this.#chat) {
                this.#chat = s.openChat;
                this.clear();
            }
        });
    }

    get count(): number {
        return this.#rows.size;
    }

    has(key: MsgKey): boolean {
        return this.#rows.has(key);
    }

    /** Oldest first, whatever order they were picked in. */
    get rows(): Message[] {
        return [...this.#rows.values()].sort((a, b) => a.timestamp - b.timestamp);
    }

    /** The one message a header action can act on, or null with none or several. */
    get lone(): Message | null {
        return this.#rows.size === 1 ? [...this.#rows.values()][0]! : null;
    }

    /** The row a run is measured from (its key), '' when there is none. */
    get anchor(): MsgKey {
        return this.#anchor;
    }

    /** Pick or unpick one message, which becomes the anchor of the next run (Ctrl-click, a tap). */
    toggle(m: Message): void {
        const k = keyOf(m);
        if (this.#rows.has(k)) this.#rows.delete(k);
        else this.#rows.set(k, m);
        this.#files.delete(k);
        this.#anchorAt(m);
        this.changed();
    }

    /**
     * The files of a picked message its ticks name, by their places in
     * `content.attachments`, in order; null for a message picked whole
     * (or not picked).
     */
    filesOf(key: MsgKey): readonly number[] | null {
        return (this.#rows.has(key) && this.#files.get(key)) || null;
    }

    /**
     * Tick or untick one file of a message of several: an
     * unpicked message is picked with that file alone; a whole one keeps
     * every other file; the last file unticked unpicks the message, and
     * every file ticked is the message whole again.
     */
    toggleFile(m: Message, file: number): void {
        const n = messageAttachments(m).length;
        if (file < 0 || file >= n) return;
        const k = keyOf(m);
        let on: Set<number>;
        if (!this.#rows.has(k)) on = new Set([file]);
        else {
            on = new Set(this.#files.get(k) ?? Array.from({ length: n }, (_, i) => i));
            if (on.has(file)) on.delete(file);
            else on.add(file);
        }
        if (!on.size) {
            this.#rows.delete(k);
            this.#files.delete(k);
        } else {
            this.#rows.set(k, m);
            if (on.size === n) this.#files.delete(k);
            else this.#files.set(k, [...on].sort((a, b) => a - b));
        }
        this.#anchorAt(m);
        this.changed();
    }

    /**
     * The message as far as it is picked: itself when whole, else a copy
     * holding only its ticked files, for what is shown of a forward (its
     * preview, whether a file came encrypted).
     */
    narrowed(m: Message): Message {
        const files = this.filesOf(keyOf(m));
        if (!files || !m.content) return m;
        const all = messageAttachments(m);
        return { ...m, content: { ...m.content, attachments: files.map((i) => all[i]!).filter(Boolean) } };
    }

    /** Pick `m`, if it is not, and make it the anchor of a run (a drag begins on it). */
    beginRange(m: Message): void {
        const added = !this.#rows.has(keyOf(m));
        this.#rows.set(keyOf(m), m);
        this.#anchorAt(m);
        if (added) this.changed();
    }

    /**
     * The run from the anchor to the message `key`, both ends included,
     * over `list` (the window, oldest first): what was picked before the
     * anchor stays, the run is replaced. A row of the run that the window
     * has since paged away is kept while it is still inside the run. Call
     * rows are not messages anyone said and are passed over. With no anchor
     * this picks the one message, as a first Shift-click does.
     */
    extend(list: readonly Message[], key: MsgKey): void {
        const target = list.find((x) => keyOf(x) === key) ?? this.#rows.get(key);
        if (!target) return;
        if (!this.#anchor) {
            if (selectable(target)) this.beginRange(target);
            return;
        }
        const lo = Math.min(this.#anchorTs, target.timestamp);
        const hi = Math.max(this.#anchorTs, target.timestamp);
        const run = new Map<MsgKey, Message>();
        for (const [k, m] of this.#run) if (m.timestamp >= lo && m.timestamp <= hi) run.set(k, m);
        for (const m of list) {
            if (m.timestamp > hi) break;
            if (m.timestamp >= lo && selectable(m)) run.set(keyOf(m), m);
        }
        const rows = new Map(this.#base);
        for (const [k, m] of run) rows.set(k, m);
        this.#run = run;
        // A run picks its rows whole; a row it gives back loses its ticks.
        let ticks = false;
        for (const k of [...this.#files.keys()]) {
            if (run.has(k) || !rows.has(k)) ticks = this.#files.delete(k) || ticks;
        }
        if (!ticks && sameKeys(rows, this.#rows)) return;
        this.#rows = rows;
        this.changed();
    }

    clear(): void {
        this.#anchor = '';
        this.#anchorTs = 0;
        this.#base.clear();
        this.#run.clear();
        this.#files.clear();
        if (!this.#rows.size) return;
        this.#rows.clear();
        this.changed();
    }

    /**
     * What Copy puts on the clipboard: the picked messages oldest first, each
     * as Telegram exports a selection --
     *
     *     who@example.com, [2026-10-04 19:58:39]
     *     the words
     *
     * -- a blank line between messages. Who: our own account's address for
     * our messages, the sender's bare address in a 1:1, their nick in a
     * room. The stamp is local time, `YYYY-MM-DD HH:MM:SS`.
     */
    text(rows: readonly Message[] = this.rows): string {
        const acc = this.#store.state.activeAccount;
        return rows.map((m) => `${sender(m, acc)}, [${exportStamp(m.timestamp)}]\n${copyText(m)}`).join('\n\n');
    }

    /**
     * The picked messages with words to copy, oldest first: a body or a
     * caption. A file, a sticker or a tombstone alone has none, so the
     * bar's Copy leaves them out and is off when nothing else is picked.
     */
    get copyable(): Message[] {
        return this.rows.filter((m) => !!messageBody(m));
    }

    /**
     * Copy: `text()` onto the clipboard, and selection mode left. The bar's
     * Copy passes `copyable`; Ctrl+C on the picked rows takes them all.
     */
    copy(rows: readonly Message[] = this.rows): Promise<void> {
        const text = this.text(rows);
        this.clear();
        return this.#store.ui.copy(text);
    }

    #anchorAt(m: Message): void {
        const k = keyOf(m);
        this.#anchor = k;
        this.#anchorTs = m.timestamp;
        this.#base = new Map(this.#rows);
        this.#base.delete(k);
        this.#run = new Map();
        if (this.#rows.has(k)) this.#run.set(k, m);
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
    return m.content?.type !== 'call' && m.content?.type !== 'unreadable' && !isNotice(m) && !isMailNotice(m);
}

function sameKeys(a: Map<MsgKey, unknown>, b: Map<MsgKey, unknown>): boolean {
    if (a.size !== b.size) return false;
    for (const k of a.keys()) if (!b.has(k)) return false;
    return true;
}

/** The store's one `Selection`. */
export function selection(store: Store): Selection {
    return store.feature('selection', (s) => new Selection(s));
}

/**
 * The files ticked of each of `rows` picked file by file, by
 * the row's key; rows picked whole are left out. What a forward of the
 * selection carries beside its keys.
 */
export function pickedFiles(sel: Selection, rows: readonly Message[]): Record<MsgKey, number[]> {
    const out: Record<MsgKey, number[]> = {};
    for (const m of rows) {
        const f = sel.filesOf(keyOf(m));
        if (f) out[keyOf(m)] = [...f];
    }
    return out;
}
