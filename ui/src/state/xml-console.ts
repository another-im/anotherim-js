import { Coalesced, steadySchedule } from './batch.js';
import { rawReason } from './reason.js';
import { maskCodes } from '../log-mask.js';
import { Observable, errorText } from './observable.js';
import { fileStamp } from '../views/format.js';
import { t } from '../i18n/index.js';
import type { AccountXmlConsoleEvent } from '../protocol/generated/api.js';
import type { XmlConsoleBacklogEntry, XmlConsoleReply } from '../protocol/api.js';

/**
 * Where a console's traffic comes from: the backend's API in the main
 * window (`store.api`), or, in the console's own window, the bridge to the
 * window that has the backend (`state/xml-console-window.ts`).
 */
export interface ConsoleSource {
    /** `account <XmlConsole>` for one account. @returns an unsubscribe function. */
    onXmlConsole(acc: string, fn: (e: AccountXmlConsoleEvent) => void): () => void;
    /** `account xml_console -enabled`; turned on, its answer carries the backend's backlog. */
    accountXmlConsole(acc: string, enabled: boolean): Promise<XmlConsoleReply>;
    /**
     * Where the console's text goes when saved, for a source in a window
     * that has no store: the shell's save dialog (`file_save`). Resolves to
     * the path, '' when the shell does not say; rejects with `SAVE_CANCELLED`
     * when the reader closed the dialog. Absent, the page's own download
     * takes it.
     */
    save?(name: string, bytes: Uint8Array): Promise<string>;
    /**
     * Send one element, as XML text, on the account's stream (Send raw
     * XML; `Api.accountSendRaw`). Absent where the console has no backend
     * to send through (its own window): the console offers no sending there.
     */
    accountSendRaw?(acc: string, stanza: string): Promise<void>;
}

/** One element on the console's list. */
export interface ConsoleEntry {
    /** Increasing down the list, for keying the rows. */
    id: number;
    dir: 'in' | 'out';
    xml: string;
    /** The element's full size on the wire, even when `xml` was cut short. */
    bytes: number;
    /** Milliseconds since the epoch. */
    ts: number;
}

/**
 * The traffic since the console was opened (or last cleared): from the
 * oldest element of the backend's backlog when it had one.
 */
export interface ConsoleCounters {
    bytesIn: number;
    bytesOut: number;
    stanzasIn: number;
    stanzasOut: number;
    /** Milliseconds since the epoch. */
    since: number;
}

export type DirFilter = 'all' | 'in' | 'out';

/**
 * Whether a top-level element is an error: a stanza of type `error`, or
 * the stream's own `<stream:error>`. Read off its start tag only, so an
 * error nested in a message's payload does not count.
 */
export function isErrorXml(xml: string): boolean {
    const start = /^\s*<([^\s>/]+)([^>]*)>?/.exec(xml);
    if (!start) return false;
    const name = start[1]!;
    if (name === 'error' || name.endsWith(':error')) return true;
    return /\stype\s*=\s*(['"])error\1/.test(start[2] ?? '');
}

/** How many elements the console keeps; older ones fall off the top. */
export const CONSOLE_CAP = 2000;

/**
 * And how much of their text, in characters (UTF-16 units, so twice that in
 * bytes): the backend cuts an element at 64 KiB (tacky/xmpp/session/console.tcl),
 * and 2000 archive pages at that size would be a quarter of a gigabyte held
 * by a console nobody looks at while it records in the background. The
 * oldest elements fall off the top until the rest fit; the newest one is
 * always kept.
 */
export const CONSOLE_TEXT_CAP = 4 * 1024 * 1024;

/**
 * The console's list as a text file: one element after another as it went
 * over the wire, each under a line naming its time (local, to the
 * millisecond), its direction (`<--` received, `-->` sent) and its size on
 * the wire -- the row the console draws, in plain characters. Not an XML
 * document: many roots, from both ends of the stream, and an element the
 * backend cut short stays short. Ends with a newline, as a text file does.
 */
export function consoleText(entries: readonly ConsoleEntry[]): string {
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const out: string[] = [];
    for (const e of entries) {
        const d = new Date(e.ts);
        const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
        out.push(`# ${day} ${time} ${e.dir === 'in' ? '<--' : '-->'} ${e.bytes} bytes`, e.xml, '');
    }
    return out.join('\n');
}

/** `another-im-xml-ann@another.im-20261016-152119.txt`, in local time; the account's name kept to its safe characters. */
export function consoleFileName(acc: string, now = new Date()): string {
    const who = acc.replace(/[^A-Za-z0-9.@_-]+/g, '_');
    return `another-im-xml-${who ? `${who}-` : ''}${fileStamp(now)}.txt`;
}

/** A stamp from the backend in seconds, milliseconds or tacky's microseconds, as milliseconds. */
export function toMs(ts: number): number {
    if (!ts) return 0;
    if (ts > 1e14) return Math.round(ts / 1000);
    if (ts < 1e11) return ts * 1000;
    return ts;
}

/** The same element seen twice: as a backlog entry and as a live event. */
function sameKey(e: { dir: string; xml: string; bytes: number; ts: number }): string {
    return `${e.ts}\u0000${e.dir}\u0000${e.bytes}\u0000${e.xml}`;
}

/**
 * One account's XML console, for as long as it records (the main window's
 * docked console, `state/xml-console-dock.ts`, or the console's own window): `open` turns
 * the backend's console on (`account xml_console -enabled 1`) and takes its
 * `account <XmlConsole>` events, `close` turns it off. The traffic counters
 * are summed here from those same events -- bytes and elements each way
 * since the console was opened -- so they count everything the console saw,
 * paused or not, and start again on Clear.
 *
 * Turning it on answers the backend's backlog too (the elements its ring
 * kept before, oldest first, while the installation setting
 * `xml_console_backlog` is above 0): those go in front of
 * whatever arrived live while the call was out, and the counters start at
 * the oldest of them. The subscription is made before the call, so an
 * element can be both the backlog's last and a live event; it is listed
 * once (same stamp, direction, size and text).
 *
 * Paused, the list stops taking new elements (the counters do not). The list
 * keeps the newest `cap` elements, and no more than `textCap` characters of
 * their text.
 *
 * The traffic is told to the listeners once per burst, and a steady stream's
 * at most every `STEADY_MS` (state/batch.ts), not once per element: a catch-up is thousands of stanzas, each its own frame,
 * and laying the sheet's whole list out for every one of them takes
 * 19 ms an element in happy-dom, minutes on a phone. The list and the counters
 * themselves move at once; what the reader does (pause, filter, clear) is
 * told at once too.
 */
export class XmlConsole extends Observable {
    readonly acc: string;
    readonly cap: number;
    readonly textCap: number;
    #source: ConsoleSource;
    /** The characters of `xml` the list holds now, against `textCap`. */
    #chars = 0;
    #off: (() => void) | null = null;
    #entries: ConsoleEntry[] = [];
    #nextId = 1;
    /** While `open`'s call is out: the live elements taken meanwhile, by key, for the backlog's de-duplication. */
    #opening: Map<string, number> | null = null;
    #counters: ConsoleCounters = { bytesIn: 0, bytesOut: 0, stanzasIn: 0, stanzasOut: 0, since: 0 };
    /** The listeners told of live traffic, once per burst (`steadySchedule`). */
    #told = new Coalesced(() => this.changed(), steadySchedule());

    paused = false;
    filter = '';
    /** The Received toggle: elements from the server shown. */
    showIn = true;
    /** The Sent toggle: elements to the server shown. */
    showOut = true;
    /** The Error toggle: only error elements (`isErrorXml`), of the directions shown. */
    errorsOnly = false;
    /** The backend's words when turning the console on failed. */
    error = '';
    enabled = false;

    constructor(source: ConsoleSource, acc: string, cap = CONSOLE_CAP, textCap = CONSOLE_TEXT_CAP) {
        super();
        this.#source = source;
        this.acc = acc;
        this.cap = cap;
        this.textCap = textCap;
    }

    /** The characters of XML the list holds now (at most `textCap`, but for one element bigger than it). */
    get chars(): number {
        return this.#chars;
    }

    get entries(): readonly ConsoleEntry[] {
        return this.#entries;
    }

    get counters(): Readonly<ConsoleCounters> {
        return this.#counters;
    }

    /** The direction the toggles leave: both, one, or none (which shows nothing). */
    get dir(): DirFilter | 'none' {
        if (this.showIn && this.showOut) return 'all';
        if (this.showIn) return 'in';
        if (this.showOut) return 'out';
        return 'none';
    }

    /** The entries the filter, the direction toggles and the Error toggle let through. */
    visible(): ConsoleEntry[] {
        const needle = this.filter.trim().toLowerCase();
        return this.#entries.filter(
            (e) =>
                (e.dir === 'in' ? this.showIn : this.showOut) &&
                (!this.errorsOnly || isErrorXml(e.xml)) &&
                (!needle || e.xml.toLowerCase().includes(needle)),
        );
    }

    /** Whether this console can send an element of its own (Send raw XML): its source can. */
    get canSend(): boolean {
        return typeof this.#source.accountSendRaw === 'function';
    }

    /**
     * Send one element, as XML text, on the account's stream. Blank text is
     * refused here; anything else is libtacky's to read, which refuses what
     * is not exactly one element. Rejects with the reason.
     */
    async send(stanza: string): Promise<void> {
        const text = stanza.trim();
        if (!text) throw new Error(t('Write a stanza to send.'));
        if (!this.#source.accountSendRaw) throw new Error(t('This console cannot send.'));
        try {
            await this.#source.accountSendRaw(this.acc, text);
        } catch (err) {
            // libtacky names its method first ("debugtap write: not a stanza: ..."): the reader needs the reason.
            throw new Error(rawReason(err).replace(/^debugtap write:\s*/, ''));
        }
    }

    /** Between `open` and `close`: taking the stream as it goes. */
    get running(): boolean {
        return this.#off !== null;
    }

    async open(): Promise<void> {
        if (this.#off) return;
        this.#reset();
        // Ids below the live ones for the backlog's rows (at most `cap` of them).
        this.#nextId += this.cap;
        const live = new Map<string, number>();
        this.#opening = live;
        this.#off = this.#source.onXmlConsole(this.acc, (e) => this.#take(e));
        try {
            const r = await this.#source.accountXmlConsole(this.acc, true);
            // A Tcl backend's boolean may come as 1 or 0.
            this.enabled = r?.enabled === undefined ? true : !!Number(r.enabled);
            this.error = '';
            if (this.#opening === live && Array.isArray(r?.backlog) && r.backlog.length) this.#prepend(r.backlog, live);
        } catch (err) {
            this.enabled = false;
            this.error = errorText(err);
        }
        if (this.#opening === live) this.#opening = null;
        this.changed();
    }

    /**
     * Stop taking the stream and turn the backend's console off. The list
     * stays as it is. Resolves once the backend has answered (or failed to),
     * for a caller that turns it on again elsewhere (the console's own
     * window) and must not have this "off" arrive after that "on".
     */
    close(): Promise<void> {
        if (!this.#off) return Promise.resolve();
        this.#told.cancel();
        this.#off();
        this.#off = null;
        this.#opening = null;
        this.enabled = false;
        // Nobody may be left to read the answer; the backend is told all the same.
        return this.#source.accountXmlConsole(this.acc, false).then(
            () => undefined,
            () => undefined,
        );
    }

    clear(): void {
        this.#reset();
        this.changed();
    }

    setPaused(paused: boolean): void {
        this.paused = paused;
        this.changed();
    }

    setFilter(text: string): void {
        this.filter = text;
        this.changed();
    }

    /** Both directions, or one of them alone. */
    setDir(dir: DirFilter): void {
        this.showIn = dir !== 'out';
        this.showOut = dir !== 'in';
        this.changed();
    }

    /** The Received or Sent toggle. */
    setShown(dir: 'in' | 'out', on: boolean): void {
        if (dir === 'in') this.showIn = on;
        else this.showOut = on;
        this.changed();
    }

    /** The Error toggle. */
    setErrorsOnly(on: boolean): void {
        this.errorsOnly = on;
        this.changed();
    }

    #reset(): void {
        this.#opening = null;
        this.#entries = [];
        this.#chars = 0;
        this.#counters = { bytesIn: 0, bytesOut: 0, stanzasIn: 0, stanzasOut: 0, since: Date.now() };
    }

    /** An event or a backlog element as the console keeps it (without its id). */
    #entry(e: XmlConsoleBacklogEntry): Omit<ConsoleEntry, 'id'> {
        // The console is copied and saved: a backup code in an element is masked.
        const xml = maskCodes(String(e.xml ?? ''));
        return {
            dir: e.dir === 'out' ? 'out' : 'in',
            xml,
            bytes: Number(e.bytes) || new TextEncoder().encode(xml).length,
            ts: toMs(Number(e.ts)) || Date.now(),
        };
    }

    #count(e: Omit<ConsoleEntry, 'id'>): void {
        const c = this.#counters;
        if (e.dir === 'out') {
            c.bytesOut += e.bytes;
            c.stanzasOut++;
        } else {
            c.bytesIn += e.bytes;
            c.stanzasIn++;
        }
    }

    #take(e: AccountXmlConsoleEvent): void {
        const entry = this.#entry(e);
        this.#count(entry);
        if (this.#opening) {
            const k = sameKey(entry);
            this.#opening.set(k, (this.#opening.get(k) ?? 0) + 1);
        }
        if (!this.paused) {
            this.#entries.push({ id: this.#nextId++, ...entry });
            this.#chars += entry.xml.length;
            this.#trim();
        }
        this.#told.request();
    }

    /**
     * The backlog in front of what came live since `open` subscribed. An
     * element in both (it went by while the call was out) is the live
     * one's: each live element cancels one backlog element with its key.
     * The backlog's rows take the ids `open` left free below the live ones,
     * so ids still increase down the list.
     */
    #prepend(backlog: readonly XmlConsoleBacklogEntry[], live: Map<string, number>): void {
        const older: Array<Omit<ConsoleEntry, 'id'>> = [];
        for (const raw of backlog) {
            if (!raw || typeof raw !== 'object') continue;
            const e = this.#entry(raw);
            const k = sameKey(e);
            const n = live.get(k) ?? 0;
            if (n > 0) {
                live.set(k, n - 1);
                continue;
            }
            older.push(e);
        }
        if (!older.length) return;
        for (const e of older) this.#count(e);
        const oldest = older.reduce((m, e) => Math.min(m, e.ts), Infinity);
        if (oldest < this.#counters.since) this.#counters.since = oldest;
        if (this.paused) return;
        const room = Math.max(0, this.cap - this.#entries.length);
        const kept = older.slice(Math.max(0, older.length - room));
        const first = this.#entries[0]?.id ?? this.#nextId;
        this.#entries = [...kept.map((e, i) => ({ ...e, id: first - kept.length + i })), ...this.#entries];
        for (const e of kept) this.#chars += e.xml.length;
        this.#trim();
    }

    /** The oldest elements off the top until `cap` and `textCap` both hold; the newest always stays. */
    #trim(): void {
        let drop = Math.max(0, this.#entries.length - this.cap);
        let chars = this.#chars;
        for (let i = 0; i < drop; i++) chars -= this.#entries[i].xml.length;
        while (chars > this.textCap && drop < this.#entries.length - 1) chars -= this.#entries[drop++].xml.length;
        if (!drop) return;
        this.#entries.splice(0, drop);
        this.#chars = chars;
    }
}
