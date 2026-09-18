/** Small formatting helpers the views share. */

const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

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

/** `09:14` -- what a bubble's corner shows. */
export function clock(ts: number): string {
    return time.format(asDate(ts));
}

/**
 * How a chat-list row stamps its last activity: a time today, a weekday this
 * week, a date before that. Same rule as the Qt client's `Stamp.qml`.
 */
export function stamp(ts: number, now = Date.now()): string {
    if (!ts) return '';
    const then = asDate(ts);
    const age = now - then.getTime();
    if (age < 86_400_000 && then.getDate() === new Date(now).getDate()) return time.format(then);
    if (age < 7 * 86_400_000) return day.format(then);
    return date.format(then);
}

/** The part of a JID a human reads: the node, or the domain for a service. */
export function shortJid(jid: string): string {
    const bare = jid.split('/')[0] ?? jid;
    const node = bare.split('@')[0];
    return node || bare;
}

/**
 * A stable colour per JID, for the avatar fallback and MUC nicknames.
 * Hue only -- saturation and lightness come from the palette so the colours
 * stay in family with whichever theme is on.
 */
export function hueOf(key: string): number {
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
    return h;
}

/** The first letter an avatar falls back to. */
export function initial(name: string): string {
    return [...(name || '?')][0]?.toUpperCase() ?? '?';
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
 * How long a call that is over lasted, in words: `12 s`, `3 min 12 s`,
 * `1 h 05 min`. Past an hour the seconds are dropped -- nobody reading a
 * history row wants them -- and the unit below the largest one is padded so a
 * column of these lines up. The clock form above is for a counter that ticks.
 */
export function callLength(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const s = total % 60;
    const m = Math.floor(total / 60) % 60;
    const h = Math.floor(total / 3600);
    const pad = (n: number) => String(n).padStart(2, '0');
    if (h) return `${h} h ${pad(m)} min`;
    if (m) return `${m} min ${pad(s)} s`;
    return `${s} s`;
}
