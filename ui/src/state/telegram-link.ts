/*
 * What a Telegram link names (issue #318): a t.me address or a `tg:` URI,
 * read into the one thing the app can open through a linked gateway: a chat
 * by its public name, one by its id, an invite, a person by their id, with
 * the message, the topic and a bot's start parameter where the link has them.
 *
 * A link is anybody's word, so what is taken is what is listed here and
 * nothing else: a login code, a proxy, a payment, a sticker set, a mini app,
 * one of t.me's own pages and every form not known here is null, and stays
 * the browser's or Telegram's as before. A look-alike host (`t.me.example.com`),
 * a name in front of the host (`user@t.me`), a port, letters that are not
 * plain ASCII and a parameter given twice are null too.
 */

export type TelegramLink = (
    | { kind: 'name'; name: string; /** What a bot is to be started with; the person sends it. */ start?: string }
    | { kind: 'invite'; hash: string }
    | { kind: 'private'; /** The channel's id as the link has it, without Telegram's -100. */ id: string }
    | { kind: 'user'; id: string }
) & {
    /** The message, by its number in the chat. */
    post?: string;
    /** The topic of a forum the message is in. */
    topic?: string;
};

/** Longer than any link of these forms. */
const MAX_LINK = 512;

const HOSTS = new Set(['t.me', 'telegram.me', 'telegram.dog']);

/** A public name: Latin letters, digits and _, a letter first, 4 to 32 in all. */
const NAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
/** An invite's hash; one of digits alone is a phone number (`t.me/+37255550101`), no invite. */
const HASH = /^(?!\d+$)[A-Za-z0-9_-]{8,64}$/;
/** A message's, a topic's, a channel's or a person's number. */
const NUMBER = /^[1-9]\d{0,15}$/;
const START = /^[A-Za-z0-9_-]{1,64}$/;

/** t.me's own pages, and what a first segment means besides a name. */
const PAGES = new Set(
    (
        'addstickers addemoji addtheme addlist setlanguage share login proxy socks confirmphone contact invoice giftcode ' +
        'boost joinchat auction call newbot'
    ).split(' '),
);

/** The parameters that say where in the chat, or nothing at all, of a link to a chat; any other makes the link something else. */
const KNOWN = new Set(['start', 'post', 'thread', 'topic', 'comment', 'single', 't']);

/** The parameters, each at most once; null for one given twice or spelled past reading. */
function params(query: string): Map<string, string> | null {
    const out = new Map<string, string>();
    if (!query) return out;
    for (const part of query.split('&')) {
        if (!part) continue;
        const at = part.indexOf('=');
        const key = (at < 0 ? part : part.slice(0, at)).toLowerCase();
        let value = at < 0 ? '' : part.slice(at + 1);
        try {
            value = decodeURIComponent(value);
        } catch {
            return null;
        }
        if (out.has(key)) return null;
        out.set(key, value);
    }
    return out;
}

/** The message and the topic: null when one is there and is no number. */
function place(post: string | undefined, topic: string | undefined): { post?: string; topic?: string } | null {
    if ((post !== undefined && !NUMBER.test(post)) || (topic !== undefined && !NUMBER.test(topic))) return null;
    return { ...(post !== undefined ? { post } : {}), ...(topic !== undefined ? { topic } : {}) };
}

function named(name: string, post: string | undefined, topic: string | undefined, q: Map<string, string>): TelegramLink | null {
    if (!NAME.test(name) || PAGES.has(name.toLowerCase())) return null;
    if ([...q.keys()].some((k) => !KNOWN.has(k))) return null;
    const at = place(post, topic ?? q.get('thread') ?? q.get('topic'));
    if (!at) return null;
    const start = q.get('start');
    // `?start` with nothing after it is the chat alone.
    if (start && !START.test(start)) return null;
    return { kind: 'name', name, ...at, ...(start ? { start } : {}) };
}

function invite(hash: string): TelegramLink | null {
    return HASH.test(hash) ? { kind: 'invite', hash } : null;
}

function web(url: URL): TelegramLink | null {
    if (url.username || url.password || url.port) return null;
    const q = params(url.search.slice(1));
    if (!q) return null;
    const path = url.pathname.replace(/^\//, '').replace(/\/$/, '');
    const seg = path ? path.split('/') : [];
    const host = url.hostname;
    if (!HOSTS.has(host)) {
        // NAME.t.me, and a message of it.
        const name = /^([a-z0-9_]+)\.t\.me$/.exec(host)?.[1];
        if (!name || seg.length > 2) return null;
        return seg.length === 2 ? named(name, seg[1], seg[0], q) : named(name, seg[0], undefined, q);
    }
    const [first = ''] = seg;
    if (first.startsWith('+')) return seg.length === 1 && !q.size ? invite(first.slice(1)) : null;
    if (first.toLowerCase() === 'joinchat') return seg.length === 2 && !q.size ? invite(seg[1]!) : null;
    // The preview page of a channel: t.me/s/NAME, and a message on it.
    if (first === 's') return seg.length === 2 || seg.length === 3 ? named(seg[1]!, seg[2], undefined, q) : null;
    if (first === 'c') {
        if (seg.length < 2 || seg.length > 4 || !NUMBER.test(seg[1]!)) return null;
        if ([...q.keys()].some((k) => k === 'start' || !KNOWN.has(k))) return null;
        const at = seg.length === 4 ? place(seg[3], seg[2]) : place(seg[2], q.get('thread') ?? q.get('topic'));
        return at && { kind: 'private', id: seg[1]!, ...at };
    }
    if (seg.length === 3) return named(first, seg[2], seg[1], q);
    return seg.length === 1 || seg.length === 2 ? named(first, seg[1], undefined, q) : null;
}

function own(uri: string): TelegramLink | null {
    const m = /^tg:(?:\/\/)?([a-z_]+)\/?(?:\?([^#]*))?$/i.exec(uri);
    const q = m && params(m[2] ?? '');
    if (!m || !q) return null;
    switch (m[1]!.toLowerCase()) {
        case 'resolve': {
            const name = q.get('domain') ?? '';
            q.delete('domain');
            return named(name, q.get('post'), undefined, q);
        }
        case 'join':
            return q.size === 1 ? invite(q.get('invite') ?? '') : null;
        case 'privatepost': {
            const id = q.get('channel') ?? '';
            q.delete('channel');
            if (!NUMBER.test(id) || [...q.keys()].some((k) => k === 'start' || !KNOWN.has(k))) return null;
            const at = place(q.get('post'), q.get('thread') ?? q.get('topic'));
            return at && { kind: 'private', id, ...at };
        }
        case 'user': {
            const id = q.get('id') ?? '';
            return q.size === 1 && NUMBER.test(id) ? { kind: 'user', id } : null;
        }
        default:
            return null;
    }
}

let linked = false;

/** Whether this app is linked to Telegram (state/telegram-linked.ts sets it): only then is a `tg:` address in a message a link. */
export function setTelegramHere(on: boolean): void {
    linked = on;
}

export function telegramHere(): boolean {
    return linked;
}

/** Whether `text` is of Telegram's own scheme, whatever it asks for. */
export function isTg(text: string): boolean {
    return /^tg:/i.test(text);
}

/** The link read, or null for one that is not the app's to open. */
export function parseTelegramLink(text: string): TelegramLink | null {
    if (text.length > MAX_LINK || !/^[\x21-\x7e]+$/.test(text)) return null;
    if (isTg(text)) return own(text);
    if (!/^https?:\/\//i.test(text) || text.includes('\\')) return null;
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return null;
    }
    return web(url);
}

/** The link's https form, for the browser; '' for a person's id, which has none. */
export function telegramWebAddress(link: TelegramLink): string {
    if (link.kind === 'user') return '';
    if (link.kind === 'invite') return `https://t.me/+${link.hash}`;
    const at = link.post ? `${link.topic ? `/${link.topic}` : ''}/${link.post}` : link.topic ? `/${link.topic}` : '';
    const start = link.kind === 'name' && link.start ? `?start=${link.start}` : '';
    return `https://t.me/${link.kind === 'name' ? link.name : `c/${link.id}`}${at}${start}`;
}
