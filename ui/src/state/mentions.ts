import type { Mention } from '../protocol/generated/api.js';
import type { ChatEntry, Message, Occupant } from '../protocol/model.js';
import { roomOf } from '../protocol/model.js';
import { MucRoom } from './muc-room.js';
import type { Store } from './store.js';

/*
 * @-mentions in rooms: the composer's picker records whom the user picked,
 * and the send turns each `@Nick` still in the text into a XEP-0372
 * reference (libtacky adds XEP-0513's explicit mention from the
 * occupant_id, and sends `kind: 'everyone'` as an @all). The rows come back
 * with `mentions`, drawn as chips (markup.ts, styled.ts), and the row that
 * names us is tinted: libtacky keeps that flag (mentions_me) in its store
 * for the counts but serves no row with it, so the page works it out again
 * from the row's mentions (`mentionsMe`).
 *
 * Offsets count code points, as libtacky does; a JS string indexes UTF-16
 * units, so an emoji before a mention would otherwise move it one on.
 */

/** The word that names the whole room; what the picker's "Everyone" entry types. */
export const EVERYONE_TOKEN = 'all';

/** One pick the composer recorded: the nick as typed into the field, and who it is. */
export interface PendingMention {
    nick: string;
    /** The room's bare JID. */
    room: string;
    occupant_id?: string;
    jid?: string;
    /** The "Everyone" entry: `@all`, a mention of the whole room. */
    everyone?: boolean;
}

/** The `@` being typed before the caret: where it stands and what follows it so far. */
export interface MentionQuery {
    /** UTF-16 index of the `@`. */
    start: number;
    query: string;
}

/** How far back from the caret an `@` still counts as the one being typed. */
const MAX_QUERY = 64;

/**
 * The `@` the caret is typing after, or null: the nearest `@` on the
 * caret's line that starts a word (the text's start or after whitespace),
 * with no more than 64 characters after it and no whitespace right after
 * it. A nick may hold spaces, so a space does not end the query; the
 * picker closes instead when nothing matches any more.
 */
export function mentionQuery(text: string, caret: number): MentionQuery | null {
    const end = Math.max(0, Math.min(caret, text.length));
    for (let i = end - 1; i >= 0 && end - i <= MAX_QUERY + 1; i--) {
        const c = text[i]!;
        if (c === '\n') return null;
        if (c !== '@') continue;
        if (i > 0 && !/\s/u.test(text[i - 1]!)) continue;
        const query = text.slice(i + 1, end);
        if (/^\s/u.test(query)) return null;
        return { start: i, query };
    }
    return null;
}

/** What a pick makes of the field: `@prefix` replaced by `@Nick ` and the caret after it. */
export function applyPick(text: string, q: MentionQuery, caret: number, nick: string): { text: string; caret: number } {
    const end = Math.max(q.start, Math.min(caret, text.length));
    const after = text.slice(end);
    // A space already there is used rather than doubled.
    const token = `@${nick}`;
    const sep = /^\s/u.test(after) ? '' : ' ';
    return { text: text.slice(0, q.start) + token + sep + after, caret: q.start + token.length + 1 };
}

/** Whether `ch` (a code point, or '' at the end of the text) would carry a word on. */
function continuesWord(ch: string): boolean {
    return !!ch && /[\p{L}\p{N}\p{M}_]/u.test(ch);
}

/**
 * The mentions to send with `body`, offsets in code points: every `@Nick`
 * of a recorded pick still in the text, at a word start and not running on
 * into a longer word, each one a mention (a token the user edited away is
 * no longer found and goes). Where two picks' tokens start at the same
 * place, the longer wins (`@Ann Lee` over `@Ann`).
 */
export function mentionsIn(body: string, pending: readonly PendingMention[]): Mention[] {
    if (!pending.length || !body.includes('@')) return [];
    const byToken = new Map<string, PendingMention>();
    for (const p of pending) {
        const token = `@${p.everyone ? EVERYONE_TOKEN : p.nick}`;
        if (p.nick || p.everyone) byToken.set(token, p);
    }
    const tokens = [...byToken.keys()].sort((a, b) => b.length - a.length);
    const out: Mention[] = [];
    // UTF-16 index -> code points before it, walked forward once.
    let cpAt = 0;
    let unitAt = 0;
    const cps = (unit: number): number => {
        while (unitAt < unit) {
            const code = body.codePointAt(unitAt)!;
            unitAt += code > 0xffff ? 2 : 1;
            cpAt++;
        }
        return cpAt;
    };
    for (let i = 0; i < body.length; i++) {
        if (body[i] !== '@' || (i > 0 && !/\s/u.test(body[i - 1]!))) continue;
        const token = tokens.find((tk) => {
            if (!body.startsWith(tk, i)) return false;
            const next = body.codePointAt(i + tk.length);
            return !continuesWord(next === undefined ? '' : String.fromCodePoint(next));
        });
        if (!token) continue;
        const p = byToken.get(token)!;
        const begin = cps(i);
        const end = cps(i + token.length);
        if (p.everyone) {
            out.push({ begin, end, uri: `xmpp:${p.room}`, kind: 'everyone' });
        } else {
            out.push({
                begin,
                end,
                uri: `xmpp:${p.room}/${p.nick}`,
                ...(p.occupant_id ? { occupant_id: p.occupant_id } : {}),
                ...(p.jid ? { jid: p.jid } : {}),
            });
        }
        i += token.length - 1;
    }
    return out;
}

/** Who "me" is in a room, for `mentionsMe`. */
export interface MentionSelf {
    /** Our own bare JID (the account). */
    jid: string;
    /** The room's bare JID. */
    room: string;
    /** Our nick in the room. */
    nick: string;
    /** Our XEP-0421 occupant id there, where one of our own rows told it. */
    occupantId: string;
}

/**
 * Who we are in a room chat: the account, the room's own row's `nick` (ours
 * there, from its bookmark) and the occupant id our newest own row carries.
 * Null for anything that is not a room.
 */
export function roomSelf(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'nick'> | null | undefined, messages: readonly Message[] = []): MentionSelf | null {
    if (!chat?.groupchat) return null;
    let occupantId = '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (m.is_outgoing && m.occupant_id) {
            occupantId = m.occupant_id;
            break;
        }
    }
    const self = { jid: acc, room: roomOf(chat.jid), nick: chat.nick ?? '', occupantId };
    // The same object for the same answer, so a feed redrawn with it does
    // not redraw every row for a new one (lit compares by identity).
    const key = `${self.jid}\u001f${self.room}\u001f${self.nick}\u001f${self.occupantId}`;
    const had = selves.get(key);
    if (had) return had;
    if (selves.size >= 16) selves.delete(selves.keys().next().value!);
    selves.set(key, self);
    return self;
}

const selves = new Map<string, MentionSelf>();

/**
 * The mentions that fit `body`: a range of its code points, end after
 * begin. libtacky refuses a whole send over one that does not, so a
 * mention the text moved away from is dropped here rather than the message.
 */
export function fitMentions(body: string, mentions: readonly Mention[] | undefined): Mention[] {
    if (!mentions?.length) return [];
    const n = [...body].length;
    return mentions.filter((m) => Number.isInteger(m.begin) && Number.isInteger(m.end) && m.begin >= 0 && m.end > m.begin && m.end <= n);
}

/** What the composer's `compose` event carries: the words sent, and their mentions. */
export interface MentionsDetail {
    body: string;
    mentions: Mention[];
}

/** The JID an `xmpp:` URI names, its query cut and its escapes undone; '' for anything else. */
export function uriJid(uri: string): string {
    if (!uri.startsWith('xmpp:')) return '';
    const who = uri.slice(5).split('?')[0] ?? '';
    try {
        return decodeURIComponent(who);
    } catch {
        return who;
    }
}

function bare(jid: string): string {
    const i = jid.indexOf('/');
    return (i < 0 ? jid : jid.slice(0, i)).toLowerCase();
}

function resource(jid: string): string {
    const i = jid.indexOf('/');
    return i < 0 ? '' : jid.slice(i + 1);
}

/**
 * Whether one mention names us: the whole room, our JID, our occupant id,
 * or our nick in the room. A `noping` one never does, as libtacky counts it
 * (nor does a role mention here: the page does not know our role in the
 * room where it draws the row).
 */
export function mentionNamesMe(m: Mention, self: MentionSelf): boolean {
    if (m.noping) return false;
    if (m.kind === 'everyone') return true;
    if (self.occupantId && m.occupant_id === self.occupantId) return true;
    if (m.jid && bare(m.jid) === bare(self.jid)) return true;
    const who = uriJid(m.uri);
    if (!who) return false;
    const res = resource(who);
    if (!res) return bare(who) === bare(self.jid);
    return !!self.nick && bare(who) === bare(self.room) && res === self.nick;
}

/**
 * Whether a row mentions us. libtacky has the answer (its mentions_me,
 * behind the chat's `unread_mentions`) but no row carries it, so it is
 * read here from the row's `mentions`: someone else's row in a room, with a
 * mention that names us (`mentionNamesMe`).
 */
export function mentionsMe(m: Pick<Message, 'is_outgoing' | 'mentions' | 'retracted'>, self: MentionSelf | null): boolean {
    if (!self || m.is_outgoing || m.retracted || !m.mentions?.length) return false;
    return m.mentions.some((x) => mentionNamesMe(x, self));
}

/**
 * The occupant a mention chip opens: its nick (from a room@service/nick
 * URI) and occupant id; null for the whole room, a role, or a URI libtacky
 * left empty because the occupant id named nobody it knows.
 */
export function mentionTarget(m: Mention): { nick: string; occupantId: string } | null {
    if (m.kind === 'everyone' || m.kind === 'role') return null;
    const nick = resource(uriJid(m.uri));
    return nick ? { nick, occupantId: m.occupant_id ?? '' } : null;
}

// -- the picker's people ---------------------------------------------------

/** One entry the picker can offer. */
export interface MentionCandidate {
    nick: string;
    jid?: string;
    occupant_id?: string;
    role?: string;
}

/** Where the composer reads a room's people from: `mentionSource`. */
export interface MentionSource {
    acc: string;
    /** The room's bare JID. */
    room: string;
    /** Everyone in the room but us, in the people panel's order. */
    people(): MentionCandidate[];
    /** Told when the list moves; returns the unsubscribe. */
    subscribe(fn: () => void): () => void;
}

/**
 * The picker's list, filtered caseless by the query: nicks that start with
 * it first, then those that hold it, each in the order given.
 */
export function filterCandidates(list: readonly MentionCandidate[], query: string): MentionCandidate[] {
    const q = query.toLowerCase();
    if (!q) return [...list];
    const starts: MentionCandidate[] = [];
    const holds: MentionCandidate[] = [];
    for (const c of list) {
        const n = c.nick.toLowerCase();
        if (n.startsWith(q)) starts.push(c);
        else if (n.includes(q)) holds.push(c);
    }
    return [...starts, ...holds];
}

/** Whether the "Everyone" entry stays offered for the query: `all`, or its label, starting with it. */
export function everyoneMatches(query: string, label: string): boolean {
    const q = query.toLowerCase();
    return !q || EVERYONE_TOKEN.startsWith(q) || label.toLowerCase().startsWith(q);
}

/**
 * The rooms whose people the composers have asked for, a few at a time: a
 * `MucRoom` each, made when a picker first opens in the room (its four reads
 * then, kept current by presence after) and dropped, oldest first, past
 * the last few.
 */
class MentionRooms {
    #store: Store;
    #rooms = new Map<string, { room: MucRoom; asked: boolean; source: MentionSource }>();

    constructor(store: Store) {
        this.#store = store;
    }

    source(acc: string, jid: string): MentionSource {
        const room = roomOf(jid);
        const key = `${acc}\u001f${room}`;
        const had = this.#rooms.get(key);
        if (had) {
            // Most recent last, so the oldest is the one to go.
            this.#rooms.delete(key);
            this.#rooms.set(key, had);
            return had.source;
        }
        const r = new MucRoom(this.#store, acc, room);
        const entry = {
            room: r,
            asked: false,
            source: {
                acc,
                room,
                people: (): MentionCandidate[] => {
                    if (!entry.asked) {
                        entry.asked = true;
                        r.refresh();
                    }
                    const { occupants, myNick } = r.state;
                    return occupants.filter((o) => o.nick && o.nick !== myNick).map(candidateOf);
                },
                subscribe: (fn: () => void) => r.subscribe(() => fn()),
            } satisfies MentionSource,
        };
        this.#rooms.set(key, entry);
        while (this.#rooms.size > 4) {
            const [oldest, e] = this.#rooms.entries().next().value!;
            e.room.dispose();
            this.#rooms.delete(oldest);
        }
        return entry.source;
    }
}

function candidateOf(o: Occupant): MentionCandidate {
    return {
        nick: o.nick,
        ...(o.jid ? { jid: o.jid.split('/')[0] } : {}),
        ...(o.occupant_id ? { occupant_id: o.occupant_id } : {}),
        ...(o.role ? { role: o.role } : {}),
    };
}

/** The picker's people for a room chat; null for anything else (no picker there). */
export function mentionSource(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> | null | undefined): MentionSource | null {
    if (!chat?.groupchat || !acc) return null;
    return store.feature('mention-rooms', (s) => new MentionRooms(s)).source(acc, chat.jid);
}
