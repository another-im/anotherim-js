import { formatLocale, t, tn } from '../i18n/index.js';
import { unescapeNode } from '../protocol/jid.js';

/** Small formatting helpers the views share. */

/*
 * The date formatters follow the active language (`i18n/index.ts`): one
 * `Intl.DateTimeFormat` per shape per locale, made on first use rather than
 * at import time, since the language is settled by `main.ts` and a test may
 * switch it. `formatLocale()` is the browser's own tag when it speaks the
 * active language, so `en-GB` keeps its 24-hour clock.
 *
 * A time with an hour follows the system's clock where the shell says it
 * (`hourCycle`): a 24-hour system gets no AM/PM, where the page's language
 * alone (en-US) would write them.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

export type HourCycle = 'h23' | 'h12';

/** Not read yet: undefined is "the shell said nothing". */
let cycle: HourCycle | undefined | null = null;

function cycleOf(v: unknown): HourCycle | undefined {
    return v === 'h23' || v === 'h12' ? v : undefined;
}

/**
 * The system's 12- or 24-hour clock: the desktop shell's
 * `__ANOTHERIM_HOUR_CYCLE__` (src-tauri clock.rs, set before the page's
 * first script), Android's `AndroidShell.hourCycle()`; undefined in a
 * browser, where the language's own clock stands.
 */
export function hourCycle(): HourCycle | undefined {
    if (cycle === null) {
        const g = globalThis as { __ANOTHERIM_HOUR_CYCLE__?: unknown; AndroidShell?: { hourCycle?: () => unknown } };
        let v = cycleOf(g.__ANOTHERIM_HOUR_CYCLE__);
        if (!v) {
            try {
                v = cycleOf(g.AndroidShell?.hourCycle?.());
            } catch {
                // An older shell, or a bridge that refused: the language's clock.
            }
        }
        cycle = v;
    }
    return cycle;
}

/** Put a clock in force: undefined for the language's own, null to ask the shell again (tests). */
export function setHourCycle(c: HourCycle | undefined | null): void {
    cycle = c;
    formatters.clear();
}

/** `options` with the system's clock when it has an hour and the clock is known. */
export function withHourCycle(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
    const c = options.hour ? hourCycle() : undefined;
    return c ? { ...options, hourCycle: c } : options;
}

function dateFormat(shape: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    const locale = formatLocale();
    const opts = withHourCycle(options);
    const key = `${locale}\u0000${shape}\u0000${opts.hourCycle ?? ''}`;
    let f = formatters.get(key);
    if (!f) {
        f = new Intl.DateTimeFormat(locale, opts);
        formatters.set(key, f);
    }
    return f;
}

const time = () => dateFormat('time', { hour: '2-digit', minute: '2-digit' });
const day = () => dateFormat('day', { weekday: 'short' });
const date = () => dateFormat('date', { day: 'numeric', month: 'short' });
const dateYear = () => dateFormat('date-year', { day: 'numeric', month: 'short', year: 'numeric' });
const longDay = () => dateFormat('long-day', { weekday: 'long', day: 'numeric', month: 'long' });
const monthYear = () => dateFormat('month-year', { month: 'long', year: 'numeric' });
const fullDate = () => dateFormat('full-date', { day: 'numeric', month: 'long', year: 'numeric' });
const dayTime = () => dateFormat('day-time', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/**
 * Tacky counts time in microseconds; `Date` counts in milliseconds.
 *
 * Every timestamp crossing the protocol is the former, so this is the one
 * place the client divides -- `Stamp.qml` says the same on the Qt side. The
 * failure it prevents is quiet rather than loud: a microsecond stamp read as
 * milliseconds is a date tens of thousands of years out, and since a day
 * separator prints no year, the only symptom is a list of plausible dates in
 * an order that makes no sense.
 */
export function asDate(ts: number): Date {
    return new Date(ts / 1000);
}

/**
 * `12 Mar`, or `12 Mar 2025` with the year: a chat-list row's corner for a
 * day before today. From the kept formatters: making an
 * `Intl.DateTimeFormat` costs far more than using one, and the list asked
 * for a new one for every older row on every redraw.
 */
export function dayMonth(then: Date, withYear: boolean): string {
    return (withYear ? dateYear() : date()).format(then);
}

/** `09:14` -- what a bubble's corner shows. */
export function clock(ts: number): string {
    return time().format(asDate(ts));
}

/**
 * When a correction was made (Message.edited_ts, libtacky's own stamp of
 * it), as the meta line puts it after the message's time (`ts`): `01:26`
 * on the message's local day, `13 Dec` on another, `13 Dec 2025` when its
 * year is not the message's or not this one. '' for none (0). `now` (ms)
 * is for the tests.
 */
export function editedWhen(editedTs: number, ts: number, now = Date.now()): string {
    if (!editedTs) return '';
    const e = asDate(editedTs);
    const m = asDate(ts);
    if (e.toDateString() === m.toDateString()) return time().format(e);
    const year = e.getFullYear();
    return dayMonth(e, year !== m.getFullYear() || year !== new Date(now).getFullYear());
}

/** `18 September 2026 01:26`: a moment said whole, for a title. */
export function longStamp(ts: number): string {
    return `${fullDate().format(asDate(ts))} ${time().format(asDate(ts))}`;
}

/**
 * When a room's reader read a message, for the readers' list: `14:05`
 * today, `Yesterday 14:05`, else `12 Mar 14:05` (with the year when it is
 * not this one); '' for no time (0, from an older libtacky). The clock
 * follows the OS hour cycle as every time here (`time`). `now` (ms) is
 * for the tests.
 */
export function readAt(ts: number, now = Date.now()): string {
    if (!ts) return '';
    const d = asDate(ts);
    const at = time().format(d);
    const ref = new Date(now);
    if (d.toDateString() === ref.toDateString()) return at;
    ref.setDate(ref.getDate() - 1);
    if (d.toDateString() === ref.toDateString()) return t('Yesterday {time}', { time: at });
    return `${dayMonth(d, d.getFullYear() !== new Date(now).getFullYear())} ${at}`;
}

/**
 * How a chat-list row stamps its last activity: a time today, a weekday this
 * week, a date before that. Same rule as the Qt client's `Stamp.qml`.
 */
export function stamp(ts: number, now = Date.now()): string {
    if (!ts) return '';
    const then = asDate(ts);
    const age = now - then.getTime();
    if (age < 86_400_000 && then.getDate() === new Date(now).getDate()) return time().format(then);
    if (age < 7 * 86_400_000) return day().format(then);
    return date().format(then);
}

/**
 * A chat's day separator: `Today`, `Yesterday`, else the weekday and date in
 * words (`Thursday, 18 September`). `now` is for the tests.
 */
export function dayLabel(ts: number, now = new Date()): string {
    const d = asDate(ts);
    const then = d.toDateString();
    const ref = new Date(now);
    if (then === ref.toDateString()) return t('Today');
    ref.setDate(ref.getDate() - 1);
    if (then === ref.toDateString()) return t('Yesterday');
    return longDay().format(d);
}

/** A month's section header in the media browser: `September 2026`, in the active language. */
export function monthLabel(ts: number): string {
    return monthYear().format(asDate(ts));
}

/** The local year and month a stamp falls in, `2026-09`: what a month section is keyed by. */
export function monthKey(ts: number): string {
    const d = asDate(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** `18 September 2026`: a date said whole, for a file's row. */
export function longDate(ts: number): string {
    return fullDate().format(asDate(ts));
}

/** The part of a JID a human reads: the node (XEP-0106 escapes undone, `bob\40example.org` is `bob@example.org`), or the domain for a service. */
export function shortJid(jid: string): string {
    const bare = jid.split('/')[0] ?? jid;
    const at = bare.lastIndexOf('@');
    return at > 0 ? unescapeNode(bare.slice(0, at)) : bare;
}

/** The first letter an avatar falls back to. */
export function initial(name: string): string {
    return initials(name).one;
}

/*
 * A word of a name: a run of letters and digits (their combining marks
 * with them), an apostrophe, hyphen, dot or underscore inside it keeping
 * it one ("O'Brien", "Jean-Luc", "another.im"). Emoji, markup and
 * punctuation around the words are not words.
 */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’ʼ.\-_][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu;
/* A script whose one character is a name's mark by itself: Han, kana, Hangul. */
const IDEOGRAPHIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** The upper case of a word's first character, one character (ß stays one). */
const lead = (word: string): string => {
    const c = [...word][0] ?? '';
    const up = c.toLocaleUpperCase();
    return [...up].length === 1 ? up : c;
};

/**
 * What a letter avatar draws (the owner, 2026-12-14): a person's name of
 * exactly two words as a person's initials, "Ann Kask" -> "A.K."; a
 * room's of two words both letters apart, "Book club" -> "B C"; anything
 * else its first letter. Leading emoji and punctuation are skipped, the
 * case is Unicode's, and a name in Han, kana or Hangul is its first
 * character as it is. `one` is the single letter, for a face too small
 * for two (24 px and under, avatar.ts).
 */
export function initials(name: string, opts: { room?: boolean } = {}): { full: string; one: string } {
    const words = (name || '').match(WORD) ?? [];
    if (!words.length) {
        // No letter or digit at all: the first visible character, as before.
        const c = [...(name || '').replace(/[\p{Cf}\p{Cc}\s]/gu, '')][0];
        const one = c ? c.toLocaleUpperCase() : '?';
        return { full: one, one };
    }
    const one = lead(words[0]!);
    if (words.length !== 2 || words.some((w) => IDEOGRAPHIC.test(w))) return { full: one, one };
    const two = lead(words[1]!);
    return { full: opts.room ? `${one} ${two}` : `${one}.${two}.`, one };
}

/** `YYYYMMDD-HHMMSS` in local time, for a saved file's name. */
export function fileStamp(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** `m:ss`, or `h:mm:ss` past an hour -- Converse's `formatDuration`. The ticking counter on a live call. */
export function duration(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const s = total % 60;
    const m = Math.floor(total / 60) % 60;
    const h = Math.floor(total / 3600);
    const pad = (n: number) => String(n).padStart(2, '0');
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * How long a call that is over lasted, in words, as a call bubble says it
 * after the time ("17:32, 17 minutes", Telegram's): whole seconds under a
 * minute, whole minutes from there on, however long it went. Empty for a
 * call that never connected (or did for less than a second), which shows
 * the time alone.
 */
export function callSpan(ms: number): string {
    const s = Math.floor(Math.max(0, ms) / 1000);
    if (s < 1) return '';
    if (s < 60) return tn('{n} second', '{n} seconds', s);
    return tn('{n} minute', '{n} minutes', Math.floor(s / 60));
}

/** Bytes for a human: the unit that keeps the number short. */
export function sizeText(bytes: number): string {
    if (bytes < 1024) return t('{n} B', { n: bytes });
    if (bytes < 1024 * 1024) return t('{n} KB', { n: Math.round(bytes / 1024) });
    if (bytes < 1024 * 1024 * 1024) return t('{n} MB', { n: (bytes / (1024 * 1024)).toFixed(1) });
    return t('{n} GB', { n: (bytes / (1024 * 1024 * 1024)).toFixed(1) });
}

/**
 * Bytes as a transfer's numbers say them: a whole number of the unit from
 * ten on, one decimal under it ("9.4 MB", "132 MB").
 */
export function shortSize(bytes: number): string {
    const short = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
    if (bytes < 1024) return t('{n} B', { n: Math.max(0, Math.round(bytes)) });
    if (bytes < 1024 * 1024) return t('{n} KB', { n: short(bytes / 1024) });
    if (bytes < 1024 * 1024 * 1024) return t('{n} MB', { n: short(bytes / (1024 * 1024)) });
    return t('{n} GB', { n: short(bytes / (1024 * 1024 * 1024)) });
}

/** A transfer's progress in numbers: "12 MB / 132 MB · 9%". */
export function progressText(loaded: number, total: number): string {
    const pct = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0;
    return `${shortSize(Math.min(loaded, total))} / ${shortSize(total)} · ${pct}%`;
}

/**
 * When an OMEMO device was last heard from, said relatively: libtacky's
 * `last_active`, unix seconds kept to within an hour, so nothing finer than
 * "within the hour" is claimed; a date past a month. 0 is a device no
 * message of has decrypted here yet. `now` (milliseconds) is for the tests.
 */
export function lastSeen(secs: number, now = Date.now()): string {
    if (!secs || secs <= 0) return t('Not seen yet');
    const age = Math.max(0, now / 1000 - secs);
    if (age < 3600) return t('Last seen within the hour');
    const hours = Math.floor(age / 3600);
    if (hours < 24) return tn('Last seen {n} hour ago', 'Last seen {n} hours ago', hours);
    const days = Math.floor(age / 86_400);
    if (days < 31) return tn('Last seen {n} day ago', 'Last seen {n} days ago', days);
    return t('Last seen on {date}', { date: fullDate().format(new Date(secs * 1000)) });
}

/**
 * How one of our own OMEMO devices stands by its last activity, for the
 * Encryption information window on our own account: "Used today" for one
 * heard from in the last day, "Silent for 12 days" past that, "Not seen
 * yet" for one no message of has decrypted here (`last_active` 0). `now`
 * (milliseconds) is for the tests.
 */
export function deviceActivity(secs: number, now = Date.now()): string {
    if (!secs || secs <= 0) return t('Not seen yet');
    const days = Math.floor(Math.max(0, now / 1000 - secs) / 86_400);
    if (days < 1) return t('Used today');
    return tn('Silent for {n} day', 'Silent for {n} days', days);
}

/**
 * Whether one of our other devices is unused, for "Remove unused devices…":
 * heard from `days` or more days ago; or never heard from here and first
 * listed (`firstSeen`) at least that long ago. One never heard from whose
 * first sighting is not known, or recent, is not judged yet.
 */
export function unusedFor(d: { lastActive: number; firstSeen?: number }, days: number, now = Date.now()): boolean {
    const age = (secs: number) => (now / 1000 - secs) / 86_400;
    if (d.lastActive > 0) return age(d.lastActive) >= days;
    return !!d.firstSeen && d.firstSeen > 0 && age(d.firstSeen) >= days;
}

/**
 * How long ago a contact went away, under a day (`state/idle.ts`): "Last
 * seen 12 minutes ago", "Last seen 3 hours ago" -- we know the time now, so
 * the reader need not work it out from a clock time.
 */
export function seenAgo(ms: number): string {
    const minutes = Math.max(1, Math.floor(ms / 60_000));
    if (minutes < 60) return tn('Last seen {n} minute ago', 'Last seen {n} minutes ago', minutes);
    return tn('Last seen {n} hour ago', 'Last seen {n} hours ago', Math.floor(minutes / 60));
}

/** A moment a contact went away (`state/idle.ts`): "3 Oct, 14:20". `ms` since the epoch. */
export function sinceDate(ms: number): string {
    return dayTime().format(new Date(ms));
}

/**
 * When a thread's newest reply came, said relatively as `lastSeen` says a
 * device's: "Last reply 5 minutes ago", "Last reply 3 days ago", a date
 * past a month. `ts` is tacky's microseconds; `now` (milliseconds) is for
 * the tests.
 */
export function lastReply(ts: number, now = Date.now()): string {
    const age = Math.max(0, now - ts / 1000) / 1000;
    if (age < 60) return t('Last reply just now');
    const minutes = Math.floor(age / 60);
    if (minutes < 60) return tn('Last reply {n} minute ago', 'Last reply {n} minutes ago', minutes);
    const hours = Math.floor(age / 3600);
    if (hours < 24) return tn('Last reply {n} hour ago', 'Last reply {n} hours ago', hours);
    const days = Math.floor(age / 86_400);
    if (days < 31) return tn('Last reply {n} day ago', 'Last reply {n} days ago', days);
    return t('Last reply on {date}', { date: fullDate().format(asDate(ts)) });
}

/**
 * The same moment in as few words as a phone's footer row has room for:
 * "just now", "5 min", then the time today ("22:41"), a weekday this week
 * and a date before that, as the chat list stamps (`stamp`). `ts` is
 * tacky's microseconds; `now` (milliseconds) is for the tests.
 */
export function lastReplyShort(ts: number, now = Date.now()): string {
    const age = Math.max(0, now - ts / 1000) / 1000;
    if (age < 60) return t('just now');
    const minutes = Math.floor(age / 60);
    if (minutes < 60) return tn('{n} min', '{n} min', minutes);
    return stamp(ts, now);
}

const dayMonthLong = () => dateFormat('day-month-long', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const dayMonthYearLong = () => dateFormat('day-month-year-long', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * A vCard's BDAY in words: "12 March" for `--03-12` (no year, as a gateway
 * gives Telegram's birthday without one), "12 March 1990" for a full date;
 * the card's own text for anything else.
 */
export function birthday(bday: string): string {
    const s = bday.trim();
    const m = /^(?:(\d{4})|--)-?(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
    if (!m) return s;
    const year = m[1] ? Number(m[1]) : 2000;
    const month = Number(m[2]);
    const dayOf = Number(m[3]);
    if (month < 1 || month > 12 || dayOf < 1 || dayOf > 31) return s;
    const d = new Date(Date.UTC(year, month - 1, dayOf));
    if (d.getUTCMonth() !== month - 1) return s;
    return (m[1] ? dayMonthYearLong() : dayMonthLong()).format(d);
}
