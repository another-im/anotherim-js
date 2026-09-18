/** Small formatting helpers the views share. */

const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const date = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

/** `09:14` -- what a bubble's corner shows. */
export function clock(ts: number): string {
    return time.format(ts);
}

/**
 * How a chat-list row stamps its last activity: a time today, a weekday this
 * week, a date before that. Same rule as the Qt client's `Stamp.qml`.
 */
export function stamp(ts: number, now = Date.now()): string {
    if (!ts) return '';
    const age = now - ts;
    if (age < 86_400_000 && new Date(ts).getDate() === new Date(now).getDate()) return time.format(ts);
    if (age < 7 * 86_400_000) return day.format(ts);
    return date.format(ts);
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
