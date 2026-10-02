import { Observable, errorText } from './observable.js';
import type { AccountXmlConsoleEvent, XmlConsoleState } from '../protocol/generated/api.js';

/**
 * Where a console's traffic comes from: the backend's API in the main
 * window (`store.api`), or, in the console's own window, the bridge to the
 * window that has the backend (`state/xml-console-window.ts`).
 */
export interface ConsoleSource {
    /** `account <XmlConsole>` for one account. @returns an unsubscribe function. */
    onXmlConsole(acc: string, fn: (e: AccountXmlConsoleEvent) => void): () => void;
    /** `account xml_console -enabled`. */
    accountXmlConsole(acc: string, enabled: boolean): Promise<XmlConsoleState>;
}

/** One element on the console's list. */
export interface ConsoleEntry {
    /** Increasing, for keying the rows. */
    id: number;
    dir: 'in' | 'out';
    xml: string;
    /** The element's full size on the wire, even when `xml` was cut short. */
    bytes: number;
    /** Milliseconds since the epoch. */
    ts: number;
}

/** The traffic since the console was opened (or last cleared). */
export interface ConsoleCounters {
    bytesIn: number;
    bytesOut: number;
    stanzasIn: number;
    stanzasOut: number;
    /** Milliseconds since the epoch. */
    since: number;
}

export type DirFilter = 'all' | 'in' | 'out';

/** How many elements the console keeps; older ones fall off the top. */
export const CONSOLE_CAP = 2000;

/** A stamp from the backend in seconds, milliseconds or tacky's microseconds, as milliseconds. */
export function toMs(ts: number): number {
    if (!ts) return 0;
    if (ts > 1e14) return Math.round(ts / 1000);
    if (ts < 1e11) return ts * 1000;
    return ts;
}

/**
 * One account's XML console, for as long as its sheet or window is open: `open` turns
 * the backend's console on (`account xml_console -enabled 1`) and takes its
 * `account <XmlConsole>` events, `close` turns it off. The traffic counters
 * are summed here from those same events -- bytes and elements each way
 * since the console was opened -- so they count everything the console saw,
 * paused or not, and start again on Clear.
 *
 * Paused, the list stops taking new elements (the counters do not). The list
 * keeps the newest `cap` elements.
 */
export class XmlConsole extends Observable {
    readonly acc: string;
    readonly cap: number;
    #source: ConsoleSource;
    #off: (() => void) | null = null;
    #entries: ConsoleEntry[] = [];
    #nextId = 1;
    #counters: ConsoleCounters = { bytesIn: 0, bytesOut: 0, stanzasIn: 0, stanzasOut: 0, since: 0 };

    paused = false;
    autoScroll = true;
    filter = '';
    dir: DirFilter = 'all';
    /** The backend's words when turning the console on failed. */
    error = '';
    enabled = false;

    constructor(source: ConsoleSource, acc: string, cap = CONSOLE_CAP) {
        super();
        this.#source = source;
        this.acc = acc;
        this.cap = cap;
    }

    get entries(): readonly ConsoleEntry[] {
        return this.#entries;
    }

    get counters(): Readonly<ConsoleCounters> {
        return this.#counters;
    }

    /** The entries the filter and direction let through. */
    visible(): ConsoleEntry[] {
        const needle = this.filter.trim().toLowerCase();
        return this.#entries.filter(
            (e) => (this.dir === 'all' || e.dir === this.dir) && (!needle || e.xml.toLowerCase().includes(needle)),
        );
    }

    async open(): Promise<void> {
        if (this.#off) return;
        this.#reset();
        this.#off = this.#source.onXmlConsole(this.acc, (e) => this.#take(e));
        try {
            const r = await this.#source.accountXmlConsole(this.acc, true);
            // A Tcl backend's boolean may come as 1 or 0.
            this.enabled = r?.enabled === undefined ? true : !!Number(r.enabled);
            this.error = '';
        } catch (err) {
            this.enabled = false;
            this.error = errorText(err);
        }
        this.changed();
    }

    close(): void {
        if (!this.#off) return;
        this.#off();
        this.#off = null;
        this.enabled = false;
        // Nobody is left to read the answer; the backend is told all the same.
        this.#source.accountXmlConsole(this.acc, false).catch(() => {});
    }

    clear(): void {
        this.#reset();
        this.changed();
    }

    setPaused(paused: boolean): void {
        this.paused = paused;
        this.changed();
    }

    setAutoScroll(on: boolean): void {
        this.autoScroll = on;
        this.changed();
    }

    setFilter(text: string): void {
        this.filter = text;
        this.changed();
    }

    setDir(dir: DirFilter): void {
        this.dir = dir;
        this.changed();
    }

    #reset(): void {
        this.#entries = [];
        this.#counters = { bytesIn: 0, bytesOut: 0, stanzasIn: 0, stanzasOut: 0, since: Date.now() };
    }

    #take(e: AccountXmlConsoleEvent): void {
        const bytes = e.bytes || new TextEncoder().encode(e.xml).length;
        const c = this.#counters;
        if (e.dir === 'out') {
            c.bytesOut += bytes;
            c.stanzasOut++;
        } else {
            c.bytesIn += bytes;
            c.stanzasIn++;
        }
        if (!this.paused) {
            this.#entries.push({ id: this.#nextId++, dir: e.dir === 'out' ? 'out' : 'in', xml: e.xml, bytes, ts: toMs(e.ts) || Date.now() });
            if (this.#entries.length > this.cap) this.#entries.splice(0, this.#entries.length - this.cap);
        }
        this.changed();
    }
}
