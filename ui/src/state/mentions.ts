import type { Mention } from '../protocol/generated/api.js';
import { t } from '../i18n/index.js';
import type { ChatEntry, Occupant, OccupantHat } from '../protocol/model.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import type { MuxParticipant, MuxParticipants } from '../protocol/mux.js';
import type { Mux } from './mux.js';
import type { OmemoRooms } from './omemo-room.js';
import { throughGateway } from './through-gateway.js';
import { MucRoom } from './muc-room.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';
import { memberName } from './member-name.js';
import { bodyLinks, withoutCode } from '../views/linkify.js';

/*
 * @-mentions in rooms: `@` opens the composer's picker, and a pick puts the
 * plain nick in the field as a chip (`Nick: ` opening the words), as
 * XEP-0513's example writes a mention, so a client without explicit
 * mentions alerts on its nick in the text (the owner's ruling of
 * 2026-12-09). The send makes each chip, and a typed `@Nick` of someone
 * here (its `@` dropped, `plainNickBody`), a XEP-0372 reference
 * (libtacky adds XEP-0513's explicit mention from the
 * occupant_id, and sends `kind: 'everyone'` as an @all). The rows come back
 * with `mentions`, drawn as chips (markup.ts, styled.ts), and the row that
 * names us (libtacky's `mentions_me`) is tinted.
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
    /**
     * Someone the room's lists name without a nick (an absent member): the
     * typed word is their address's name, no nick of the room, so the
     * reference names them by `jid` rather than as `room/<that word>`.
     */
    byJid?: boolean;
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

/**
 * What a pick makes of the field: `@prefix` replaced by the plain nick (the
 * `@` was only the picker's trigger) and the caret after it, and where the
 * nick stands (UTF-16), the chip the composer draws over it. Opening the
 * text, the nick takes the conventional `Nick: ` (as Conversations and
 * Monocles write an address), else `Nick `. The Everyone entry keeps its
 * `@all`, the room's word for a group. A space already there is used rather
 * than doubled.
 */
export function applyPick(text: string, q: MentionQuery, caret: number, nick: string, everyone = false): { text: string; caret: number; start: number; end: number } {
    const end = Math.max(q.start, Math.min(caret, text.length));
    const after = text.slice(end);
    const token = everyone ? `@${nick}` : nick;
    const colon = !everyone && q.start === 0 && !/^[:,]/u.test(after) ? ':' : '';
    const sep = /^[\s:,]/u.test(after) ? '' : ' ';
    const tail = colon + sep;
    return { text: text.slice(0, q.start) + token + tail + after, caret: q.start + token.length + colon.length + 1, start: q.start, end: q.start + token.length };
}

/**
 * A pick the composer draws as a chip: who, and where its words stand in
 * the field (UTF-16, end exclusive). It moves with the edits around it and
 * goes when an edit reaches into it (`chipsAfterEdit`).
 */
export interface MentionChip extends PendingMention {
    start: number;
    end: number;
}

/**
 * The field's words as the composer's chips layer draws them under it
 * (composer.ts `#marks`): plain runs and chip runs, in order, the whole
 * text. A chip that overlaps one before it or runs past the text is left
 * out. The layer must break its lines where the field does, so nothing is
 * added but what a line break at the very end needs to take its line (a
 * zero-width space): after a trailing space that space was a break
 * opportunity the field does not have, so at the edge of a line the layer
 * took one line more than the field.
 */
export function chipRuns(text: string, chips: readonly MentionChip[]): Array<{ text: string; chip?: MentionChip }> {
    const runs: Array<{ text: string; chip?: MentionChip }> = [];
    let at = 0;
    for (const c of chips) {
        if (c.start < at || c.end > text.length) continue;
        if (c.start > at) runs.push({ text: text.slice(at, c.start) });
        runs.push({ text: text.slice(c.start, c.end), chip: c });
        at = c.end;
    }
    const rest = text.slice(at) + (text.endsWith('\n') ? '\u200b' : '');
    if (rest) runs.push({ text: rest });
    return runs;
}

/**
 * The chips of `before` as they stand in `after`, one edit later: the
 * edited stretch is what lies between the two texts' common start and
 * common end (the start held to `hint`, where the edit began as far as the
 * field said, so typing the letter a nick starts with right before it does
 * not read as typing inside it). A chip before the stretch stays, one after
 * it moves by what the edit added or took, one the edit reaches into goes.
 */
export function chipsAfterEdit(chips: readonly MentionChip[], before: string, after: string, hint?: number): MentionChip[] {
    if (!chips.length || before === after) return [...chips];
    let a = 0;
    const cap = Math.min(before.length, after.length, hint ?? Infinity);
    while (a < cap && before[a] === after[a]) a++;
    let b = 0;
    while (b < before.length - a && b < after.length - a && before[before.length - 1 - b] === after[after.length - 1 - b]) b++;
    const oldEnd = before.length - b;
    const delta = after.length - before.length;
    const out: MentionChip[] = [];
    for (const c of chips) {
        if (c.end <= a) out.push(c);
        else if (c.start >= oldEnd) out.push({ ...c, start: c.start + delta, end: c.end + delta });
    }
    // A chip whose words no longer read as the nick (an undo, a paste over
    // it), or that a word now runs on from or into (`Bob` typed on to
    // `Bobby`), goes too.
    const cp = (i: number) => {
        const c = i >= 0 && i < after.length ? after.codePointAt(i) : undefined;
        return c === undefined ? '' : String.fromCodePoint(c);
    };
    return out.filter(
        (c) =>
            after.slice(c.start, c.end) === (c.everyone ? `@${EVERYONE_TOKEN}` : c.nick) &&
            !continuesWord(cp(c.end)) &&
            !(c.start > 0 && continuesWord(after[c.start - 1]!)),
    );
}

/**
 * The body and mentions as they go: a person's span that starts with `@`
 * (a typed `@Nick`, a sender of old) loses it from the body, the spans
 * after it moved back, so the body names them by their plain nick as
 * XEP-0513's example does and a client without explicit mentions alerts on
 * it; the first, opening the body before white space or the end, takes the
 * conventional `:` (`Nick: hi`). Group mentions (`@all`) keep their words.
 * Offsets in code points, as the mentions count them; libtacky does the
 * same on its side for any host.
 */
export function plainNickBody(body: string, mentions: readonly Mention[]): { body: string; mentions: Mention[] } {
    const cps = [...body];
    const drop = new Set<number>();
    for (const m of mentions) {
        if (m.kind && m.kind !== 'user') continue;
        if (m.end - m.begin > 1 && cps[m.begin] === '@') drop.add(m.begin);
    }
    if (!drop.size) return { body, mentions: [...mentions] };
    const gone = (at: number) => [...drop].filter((d) => d < at).length;
    let out = cps.filter((_, i) => !drop.has(i));
    let ms = mentions.map((m) => (m.end > m.begin ? { ...m, begin: m.begin - gone(m.begin), end: m.end - gone(m.end) } : { ...m }));
    if (drop.has(0)) {
        const first = ms.find((m) => (!m.kind || m.kind === 'user') && m.begin === 0);
        const next = first ? out[first.end] : undefined;
        if (first && (next === undefined || /\s/u.test(next))) {
            const at = first.end;
            out = [...out.slice(0, at), ':', ...out.slice(at)];
            ms = ms.map((m) => (m.begin >= at && m.end > at ? { ...m, begin: m.begin + 1, end: m.end + 1 } : m));
        }
    }
    return { body: out.join(''), mentions: ms };
}

/** Whether `ch` (a code point, or '' at the end of the text) would carry a word on. */
function continuesWord(ch: string): boolean {
    return !!ch && /[\p{L}\p{N}\p{M}_]/u.test(ch);
}

/** Who is here to be named by a typed `@Nick`: the room's people present now, us left out, one per nick, longest nick first. */
export interface TypedPeople {
    /** The room's bare JID. */
    room: string;
    /** Who is in the room now (`MentionSource.here`). */
    here: readonly Occupant[];
}

function typedPeople(t: TypedPeople): PendingMention[] {
    const seen = new Set<string>();
    const out: PendingMention[] = [];
    for (const o of t.here) {
        if (!o.nick || o.self === true || o.present === false || seen.has(o.nick)) continue;
        seen.add(o.nick);
        // What a pick of them from the list records.
        const c = candidateOf(o);
        out.push({ nick: c.nick, room: t.room, ...(c.occupant_id ? { occupant_id: c.occupant_id } : {}), ...(c.jid ? { jid: c.jid } : {}) });
    }
    return out.sort((a, b) => b.nick.length - a.nick.length);
}

/**
 * The person here whose nick is written at `at`, as `ends` takes the
 * character after it: the longest nick written there, case and all, else
 * the one nick of that length written there in another case; two that
 * differ only in case name nobody.
 */
function typedAt(body: string, at: number, people: readonly PendingMention[], ends: (after: number) => boolean): PendingMention | null {
    for (let k = 0; k < people.length; ) {
        const len = people[k]!.nick.length;
        const same: PendingMention[] = [];
        for (; k < people.length && people[k]!.nick.length === len; k++) same.push(people[k]!);
        if (at + len > body.length || !ends(at + len)) continue;
        const written = body.slice(at, at + len);
        const exact = same.find((p) => p.nick === written);
        if (exact) return exact;
        const lower = written.toLowerCase();
        const caseless = same.filter((p) => p.nick.toLowerCase() === lower);
        if (caseless.length === 1) return caseless[0]!;
        if (caseless.length > 1) return null;
    }
    return null;
}

function mentionOf(p: PendingMention, begin: number, end: number): Mention {
    if (p.everyone) return { begin, end, uri: `xmpp:${p.room}`, kind: 'everyone' };
    if (p.byJid && p.jid) {
        // No nick in the room to name: a guessed `room/<localpart>` would
        // be nobody, or whoever takes that nick later.
        return { begin, end, uri: `xmpp:${p.jid}`, ...(p.occupant_id ? { occupant_id: p.occupant_id } : {}), jid: p.jid };
    }
    return {
        begin,
        end,
        uri: `xmpp:${p.room}/${p.nick}`,
        ...(p.occupant_id ? { occupant_id: p.occupant_id } : {}),
        ...(p.jid ? { jid: p.jid } : {}),
    };
}

/**
 * The mentions to send with `body`, offsets in code points: every `@Nick`
 * of a recorded pick still in the text, at a word start and not running on
 * into a longer word, each one a mention (a token the user edited away is
 * no longer found and goes). Where two picks' tokens start at the same
 * place, the longer wins (`@Ann Lee` over `@Ann`).
 *
 * With `typed`, an `@Nick` written by hand names whoever is here by that
 * nick just as a pick of them would (typedAt: longest first, exact case
 * first, else the one caseless match), and so does a nick that opens the
 * message as its address (`Ann: hi`, `Ann, hi`); never inside code or a
 * link. Of a pick and a typed nick at one place the longer wins, the pick
 * on a tie.
 *
 * `chips` are the composer's picks where they stand in `body` (UTF-16):
 * each is a mention over its words, and nothing else found over them is.
 */
export function mentionsIn(body: string, pending: readonly PendingMention[], typed?: TypedPeople, chips: readonly MentionChip[] = []): Mention[] {
    const found = tokenMentions(body, pending, typed);
    if (!chips.length) return found;
    const cpOf = (unit: number) => [...body.slice(0, unit)].length;
    const placed = chips
        .filter((c) => c.start >= 0 && c.end > c.start && c.end <= body.length)
        .map((c) => mentionOf(c, cpOf(c.start), cpOf(c.end)));
    const kept = found.filter((m) => !placed.some((c) => m.begin < c.end && c.begin < m.end));
    return [...kept, ...placed].sort((x, y) => x.begin - y.begin);
}

function tokenMentions(body: string, pending: readonly PendingMention[], typed?: TypedPeople): Mention[] {
    const people = typed ? typedPeople(typed) : [];
    if (!pending.length && !people.length) return [];
    const byToken = new Map<string, PendingMention>();
    for (const p of pending) {
        const token = `@${p.everyone ? EVERYONE_TOKEN : p.nick}`;
        if (p.nick || p.everyone) byToken.set(token, p);
    }
    const tokens = [...byToken.keys()].sort((a, b) => b.length - a.length);
    // Code and links, where a typed nick is no mention.
    let blocked = (_i: number) => false;
    if (people.length) {
        const plain = withoutCode(body);
        const links = bodyLinks(body);
        blocked = (i) => plain[i] !== body[i] || links.some((l) => i >= l.start && i < l.end);
    }
    const ends = (after: number) => {
        const next = body.codePointAt(after);
        return !continuesWord(next === undefined ? '' : String.fromCodePoint(next));
    };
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
    let i = 0;
    // `Ann: hi`, `Ann, hi`: the nick alone opens the message, a colon or a
    // comma and a space (or the end) after it.
    if (people.length && body[0] !== '@' && !blocked(0)) {
        const p = typedAt(body, 0, people, (after) => /^[:,](?:\s|$)/u.test(body.slice(after, after + 2)));
        if (p) {
            out.push(mentionOf(p, 0, cps(p.nick.length)));
            i = p.nick.length;
        }
    }
    for (; i < body.length; i++) {
        if (body[i] !== '@' || (i > 0 && !/\s/u.test(body[i - 1]!))) continue;
        const token = tokens.find((tk) => body.startsWith(tk, i) && ends(i + tk.length));
        let p = token ? byToken.get(token)! : null;
        let len = token?.length ?? 0;
        if (people.length && !blocked(i)) {
            const t = typedAt(body, i + 1, people, ends);
            if (t && t.nick.length + 1 > len) {
                p = t;
                len = t.nick.length + 1;
            }
        }
        if (!p) continue;
        const begin = cps(i);
        out.push(mentionOf(p, begin, cps(i + len)));
        i += len - 1;
    }
    return out;
}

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
    /** Sent without sound (the Send button's menu). */
    silent?: boolean;
    /** Sent as a spoiler (XEP-0382), with its hint (the Send button's menu). */
    spoiler?: boolean;
    spoilerHint?: string;
    /** The tray's pictures as files, all their data with them (the Send button's menu). */
    original?: boolean;
    /** `long-compose` alone: the field is shut until the promise has run, its words being asked about. */
    until?: (asked: Promise<unknown>) => void;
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

function resource(jid: string): string {
    const i = jid.indexOf('/');
    return i < 0 ? '' : jid.slice(i + 1);
}

/**
 * The occupant a mention chip opens: its nick (from a room@service/nick
 * URI) and occupant id; null for a group (the whole room, a role, an
 * affiliation or a hat), or a URI libtacky left empty
 * because the occupant id named nobody it knows.
 */
export function mentionTarget(m: Mention): { nick: string; occupantId: string } | null {
    if (m.kind && m.kind !== 'user') return null;
    const nick = resource(uriJid(m.uri));
    return nick ? { nick, occupantId: m.occupant_id ?? '' } : null;
}

/**
 * Whom a group mention names, for its chip's title: the whole room, a role's
 * holders, and (XEP-0513 0.1.1, read only) an affiliation's
 * (#owners, #admins, #members, #none) or a hat's wearers (#hats); '' for a
 * person. The chip's words are the sender's own (`@admins`).
 */
export function mentionGroup(m: Pick<Mention, 'kind' | 'role' | 'affiliation'>): string {
    switch (m.kind) {
        case 'everyone':
            return t('Everyone in the room');
        case 'role':
            if (m.role === 'moderator') return t('Moderators');
            if (m.role === 'participant') return t('Participants');
            if (m.role === 'visitor') return t('Visitors');
            return '';
        case 'affiliation':
            if (m.affiliation === 'owner') return t('Owners');
            if (m.affiliation === 'admin') return t('Admins');
            if (m.affiliation === 'member') return t('Members');
            if (m.affiliation === 'none') return t('Non-members');
            return '';
        case 'hat':
            return t('Everyone with this hat');
        default:
            return '';
    }
}

// -- the picker's people ---------------------------------------------------

/** One entry the picker can offer. */
export interface MentionCandidate {
    nick: string;
    jid?: string;
    occupant_id?: string;
    role?: string;
    /** Not in the room now: a member, a subscriber, a recent sender (offered after those here). */
    absent?: boolean;
    /** No nick known: `nick` is the address's name, and a mention names `jid` (PendingMention.byJid). */
    byJid?: boolean;
    /**
     * The absent: the name the picker shows them by where it is not `nick`
     * (the roster's, state/member-name.ts); the mention itself still says
     * `nick`, never the user's private name for them.
     */
    name?: string;
    /** A member whose room says nothing of who is here: shown with no word of it. */
    unsaid?: boolean;
    /** Their affiliation, where the room's member list told it. */
    affiliation?: string;
    /** The query the room found them by, which may be in none of the names shown. */
    hit?: string;
}

/** Who a person of the room is, for telling two apart: their address, else their occupant id, else their nick. */
function personKey(c: Pick<MentionCandidate, 'nick' | 'jid' | 'occupant_id'>): string {
    if (c.jid) return `j:${c.jid.toLowerCase()}`;
    if (c.occupant_id) return `o:${c.occupant_id}`;
    return `n:${c.nick}`;
}

/** Where the composer reads a room's people from: `mentionSource`. */
export interface MentionSource {
    acc: string;
    /** The room's bare JID. */
    room: string;
    /** Everyone in the room but us, in the people panel's order, then the absent. */
    people(): MentionCandidate[];
    /** Told when the list moves; returns the unsubscribe. */
    subscribe(fn: () => void): () => void;
    /**
     * The XEP-0317 hats of whoever is (or was) here as `nick`: a message's
     * author line; by the row's occupant id first where it has one, so an
     * old row does not wear the hats of whoever holds its nick now (RV18 L7).
     */
    hatsOf?(nick: string, occupantId?: string): OccupantHat[] | undefined;
    /**
     * Who is in the room now, one row per person, us among them: read on
     * first ask (the cheap read, no archive scan) and kept current by
     * presence, so a reader's current nick can be found by their occupant
     * id or real JID.
     */
    here?(): readonly Occupant[];
    /**
     * The word typed after `@`, for the room's own search of its members
     * (a MUX room, `mux participants`): asked once the typing rests, what
     * it finds joins `people`; '' as the picker closes, which drops it.
     */
    search?(query: string): void;
}

/** From how many letters the room is asked for its members by name, and how long after the last key. */
export const SEARCH_FROM = 2;
export const SEARCH_REST_MS = 300;
/** How many members one search asks for. */
const SEARCH_MAX = 20;

/**
 * The picker's list, filtered caseless by the query: those in the room
 * first, then the absent; within each, nicks that start with it first, then
 * those that hold it, each in the order given.
 */
export function filterCandidates(list: readonly MentionCandidate[], query: string): MentionCandidate[] {
    const q = query.toLowerCase();
    const here = list.filter((c) => !c.absent);
    const away = list.filter((c) => c.absent);
    if (!q) return [...here, ...away];
    const pick = (part: MentionCandidate[]) => {
        const starts: MentionCandidate[] = [];
        const holds: MentionCandidate[] = [];
        for (const c of part) {
            const n = c.nick.toLowerCase();
            const named = (c.name ?? '').toLowerCase();
            if (n.startsWith(q) || named.startsWith(q)) starts.push(c);
            else if (n.includes(q) || named.includes(q) || c.hit === q) holds.push(c);
        }
        return [...starts, ...holds];
    };
    return [...pick(here), ...pick(away)];
}

/** Whether the "Everyone" entry stays offered for the query: `all`, or its label, starting with it. */
export function everyoneMatches(query: string, label: string): boolean {
    const q = query.toLowerCase();
    return !q || EVERYONE_TOKEN.startsWith(q) || label.toLowerCase().startsWith(q);
}

/**
 * The rooms whose people the composers and the feeds' author lines have
 * asked for, a few at a time: a `MucRoom` each, made when a picker first
 * opens in the room or its author lines first want hats (the cheap read
 * then, kept current by presence after) and dropped, oldest first, past
 * the last few. The archive's recent senders are read only when a picker
 * opens, once per opening of the room's chat.
 */
class MentionRooms extends Observable {
    #store: Store;
    #rooms = new Map<string, MentionRoom>();
    #hatsListeners = new Set<(acc: string, room: string) => void>();
    #peopleListeners = new Set<(acc: string, room: string) => void>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    /**
     * Told with the room's account and bare JID when the hats it gives its
     * author lines moved -- not for every presence, and only for that room.
     */
    onHats(fn: (acc: string, room: string) => void): () => void {
        this.#hatsListeners.add(fn);
        return () => this.#hatsListeners.delete(fn);
    }

    /**
     * Told with the room's account and bare JID when who is here moved by
     * name: someone came, went or took another nick (a reader's name
     * and face in the readers' list follow it), not for a show or status.
     */
    onPeople(fn: (acc: string, room: string) => void): () => void {
        this.#peopleListeners.add(fn);
        return () => this.#peopleListeners.delete(fn);
    }

    /** The room's chat was opened: the next picker there reads the recent senders again. */
    opened(acc: string, jid: string): void {
        const e = this.#rooms.get(`${acc}\u001f${roomOf(jid)}`);
        if (e) e.sendersRead = false;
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
        const ask = () => {
            if (!entry.asked) {
                entry.asked = true;
                r.refresh();
            }
        };
        /**
         * Nick (`n:`) and occupant id (`o:`) -> hats of whoever is (or was)
         * here so, made again when the people move. An id with no hats maps
         * to none, so its row does not fall back to the nick's holder.
         */
        let hatsBy: Map<string, OccupantHat[]> | null = null;
        let hatsSig = '';
        /** The occupant id of whoever wears hats under a nick, where the room gave one. */
        const idOfNick = new Map<string, string>();
        const hatsMap = (): Map<string, OccupantHat[]> => {
            if (hatsBy) return hatsBy;
            const m = new Map<string, OccupantHat[]>();
            idOfNick.clear();
            const { occupants, absent } = r.state;
            for (const o of [...occupants, ...absent]) {
                const hats = o.hats ?? [];
                if (o.occupant_id && !m.has(`o:${o.occupant_id}`)) m.set(`o:${o.occupant_id}`, hats);
                if (!hats.length) continue;
                const nicks = o.present === false ? [o.nick] : [o.nick, ...(o.also ?? [])];
                for (const n of nicks) {
                    if (!n || m.has(`n:${n}`)) continue;
                    m.set(`n:${n}`, hats);
                    if (o.occupant_id) idOfNick.set(n, o.occupant_id);
                }
            }
            return (hatsBy = m);
        };
        let peopleSig = '';
        // The room's own search of its members, by the word typed last.
        let found: MentionCandidate[] = [];
        let asked = '';
        let resting: ReturnType<typeof setTimeout> | undefined;
        const listeners = new Set<() => void>();
        const parent = () => {
            const s = this.#store.state;
            const row = s.chats.find((c) => c.groupchat && !c.pm && roomOf(c.jid).toLowerCase() === room.toLowerCase() && chatAcc(c, s.activeAccount) === acc);
            return row?.mux_room ? roomOf(row.mux_room) : '';
        };
        /** Whether what is written here goes in the clear for sure: a room its members encrypt does not, whatever it says of itself. */
        const clear = () => {
            const s = this.#store.state;
            const row = s.chats.find((c) => c.groupchat && !c.pm && roomOf(c.jid).toLowerCase() === room.toLowerCase() && chatAcc(c, s.activeAccount) === acc);
            if (row?.mux_encryption !== 'none') return false;
            if (throughGateway(this.#store, acc, room)) return true;
            const omemo = this.#store.peekFeature<OmemoRooms>('omemo-room')?.get(acc, row.jid);
            return !!omemo?.known && !omemo.enabled;
        };
        /** The members found by `q`: the room's own search, or, where it may not hear whom an encrypted message is to name, its list as read, looked through here. */
        const lookUp = async (of: string, q: string): Promise<MuxParticipant[]> => {
            if (clear()) {
                const page = await this.#store.backend.request<MuxParticipants>('mux', 'participants', { acc, room: of, query: q, max: SEARCH_MAX });
                return Array.isArray(page?.participants) ? page.participants : [];
            }
            const m = this.#store.peekFeature<Mux>('mux');
            if (m && !m.members(acc, of)) await m.refreshMembers(acc, of);
            return (m?.members(acc, of)?.list ?? []).filter((p) => p.nick?.toLowerCase().includes(q)).slice(0, SEARCH_MAX);
        };
        const search = (typed: string): void => {
            const q = typed.trim().toLowerCase();
            if (q === asked) return;
            asked = q;
            clearTimeout(resting);
            if (!q) found = [];
            if ([...q].length < SEARCH_FROM) return;
            const of = parent();
            if (!of) return;
            resting = setTimeout(() => {
                lookUp(of, q)
                    .then((members) => {
                        // Another word was typed meanwhile.
                        if (asked !== q) return;
                        found = members
                            .filter((p) => p.nick && p.nick !== r.state.myNick && p.jid?.toLowerCase() !== acc.toLowerCase() && !(p.occupant_id && p.occupant_id === r.me?.occupant_id))
                            .map((p) => ({
                                nick: p.nick!,
                                ...(p.jid ? { jid: p.jid } : {}),
                                ...(p.occupant_id ? { occupant_id: p.occupant_id } : {}),
                                ...(p.affiliation ? { affiliation: p.affiliation } : {}),
                                absent: true,
                                unsaid: true,
                                hit: q,
                            }));
                        for (const fn of [...listeners]) fn();
                    })
                    // Refused, or asked to wait: what is there stays.
                    .catch(() => undefined);
            }, SEARCH_REST_MS);
        };
        const entry: MentionRoom = {
            room: r,
            asked: false,
            sendersRead: false,
            source: {
                acc,
                room,
                hatsOf: (nick: string, occupantId?: string): OccupantHat[] | undefined => {
                    ask();
                    const m = hatsMap();
                    const byId = occupantId ? m.get(`o:${occupantId}`) : undefined;
                    if (byId) return byId.length ? byId : undefined;
                    // The nick's wearer is someone else by id: not this row's author.
                    const holder = idOfNick.get(nick);
                    if (occupantId && holder && holder !== occupantId) return undefined;
                    return m.get(`n:${nick}`);
                },
                people: (): MentionCandidate[] => {
                    // The archive's senders once per opening (someone who
                    // wrote here lately can be named while away); the
                    // people read is in it.
                    if (!entry.sendersRead) {
                        entry.sendersRead = true;
                        if (entry.asked) r.readSenders();
                        else {
                            entry.asked = true;
                            r.refresh({ senders: true });
                        }
                    } else ask();
                    const { occupants, absent, myNick, showsJids } = r.state;
                    const here = occupants.filter((o) => o.nick && o.nick !== myNick && o.self !== true).map(candidateOf);
                    // One person once; two people sharing a nick (or an
                    // address's name) are still two.
                    const seen = new Set(here.flatMap((c) => [personKey(c), ...(c.occupant_id ? [`o:${c.occupant_id}`] : [])]));
                    const away: MentionCandidate[] = [];
                    const own = r.me?.occupant_id;
                    // A gateway's room shows us alone: who is not in it is not said to be offline.
                    const unsaid = throughGateway(this.#store, acc, room) && !!parent();
                    for (const o of absent) {
                        // Our own lines are not somebody away, nor is whoever a member list has under our nick.
                        if ((!!o.nick && o.nick === myNick) || (own && o.occupant_id === own) || (!!o.jid && roomOf(o.jid).toLowerCase() === acc.toLowerCase())) continue;
                        const c = candidateOf(o);
                        // A member the lists name without a nick goes by their
                        // address's name, and is mentioned by address -- only
                        // where the room shows every occupant's real JID: in
                        // one that does not, the address (known to us maybe as
                        // a moderator) would go to all who read, in the body
                        // and the reference, so they are not offered.
                        if (!c.nick && c.jid) {
                            if (!showsJids) continue;
                            c.nick = c.jid.split('@')[0] ?? '';
                            c.byJid = true;
                        }
                        if (!c.nick) continue;
                        const named = memberName(this.#store, acc, o);
                        if (named && named !== c.nick) c.name = named;
                        const key = personKey(c);
                        if (seen.has(key) || (c.occupant_id && seen.has(`o:${c.occupant_id}`))) continue;
                        seen.add(key);
                        away.push({ ...c, absent: true, ...(unsaid ? { unsaid } : {}) });
                    }
                    for (const c of found) {
                        const same = [personKey(c), ...(c.occupant_id ? [`o:${c.occupant_id}`] : [])];
                        const at = away.findIndex((x) => same.includes(personKey(x)) || (!!c.occupant_id && x.occupant_id === c.occupant_id));
                        // One here by both keeps their place, found by the word all the same.
                        if (at >= 0) away[at] = { ...(c.occupant_id ? { occupant_id: c.occupant_id } : {}), ...away[at]!, hit: c.hit };
                        else if (!same.some((k) => seen.has(k))) away.push(c);
                    }
                    return [...here, ...away];
                },
                here: (): readonly Occupant[] => {
                    ask();
                    return r.state.occupants;
                },
                subscribe: (fn: () => void) => {
                    const off = r.subscribe(() => fn());
                    listeners.add(fn);
                    return () => {
                        listeners.delete(fn);
                        off();
                    };
                },
                search,
            } satisfies MentionSource,
        };
        // A room's people moved: the chats drawing its authors' hats look
        // again, when the hats did move -- a presence that changed nobody's
        // hats redraws no chat.
        r.subscribe(() => {
            hatsBy = null;
            const people = peopleSignature(r.state.occupants);
            if (people !== peopleSig) {
                peopleSig = people;
                for (const fn of [...this.#peopleListeners]) {
                    try {
                        fn(acc, room);
                    } catch (err) {
                        console.error('anotherim: a listener threw', err);
                    }
                }
            }
            const sig = hatsSignature(hatsMap());
            if (sig === hatsSig) return;
            hatsSig = sig;
            for (const fn of [...this.#hatsListeners]) {
                try {
                    fn(acc, room);
                } catch (err) {
                    console.error('anotherim: a listener threw', err);
                }
            }
            this.changed();
        });
        this.#rooms.set(key, entry);
        while (this.#rooms.size > 4) {
            const [oldest, e] = this.#rooms.entries().next().value!;
            e.room.dispose();
            this.#rooms.delete(oldest);
        }
        return entry.source;
    }
}

interface MentionRoom {
    room: MucRoom;
    /** The people read once (the cheap one, no archive scan). */
    asked: boolean;
    /** The recent senders read since the chat was last opened. */
    sendersRead: boolean;
    source: MentionSource;
}

function hatsSignature(m: Map<string, OccupantHat[]>): string {
    const parts: string[] = [];
    for (const [nick, hats] of m) if (hats.length) parts.push(`${nick}\u001e${hats.map((h) => `${h.uri}\u001d${h.title}\u001d${h.hue ?? ''}`).join('\u001c')}`);
    return parts.sort().join('\u001f');
}

/** Who is here by name: each one's nick with their occupant id and real JID, in a stable order. */
function peopleSignature(occupants: readonly Occupant[]): string {
    return occupants
        .map((o) => `${o.nick}\u001d${o.occupant_id ?? ''}\u001d${(o.jid ?? '').split('/')[0]!.toLowerCase()}`)
        .sort()
        .join('\u001f');
}

function candidateOf(o: Occupant): MentionCandidate {
    return {
        nick: o.nick ?? '',
        ...(o.jid ? { jid: o.jid.split('/')[0] } : {}),
        ...(o.occupant_id ? { occupant_id: o.occupant_id } : {}),
        ...(o.role ? { role: o.role } : {}),
    };
}

/** The rooms the composers and the feeds read people of; told when any of them moves. */
export function mentionRooms(store: Store): MentionRooms {
    return store.feature('mention-rooms', (s) => new MentionRooms(s));
}

/** The picker's people for a room chat; null for anything else (no picker there). */
export function mentionSource(store: Store, acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat'> | null | undefined): MentionSource | null {
    if (!chat?.groupchat || !acc) return null;
    return mentionRooms(store).source(acc, chat.jid);
}

/** Whom a "Mention" verb named, for the room's composer: the room's bare JID and the occupant. */
export interface MentionAsk {
    acc: string;
    room: string;
    nick: string;
    occupant_id?: string;
    jid?: string;
    /** No nick known: `nick` is the address's name and the mention names `jid`. */
    byJid?: boolean;
}

/**
 * The "Mention" verb on a room's member (the members pane, the phone's
 * people sheet) reaches the room's composer through here: the verb asks,
 * and the chat view of that room takes the ask and puts `@Nick ` in its
 * field as a pick. One ask is held at a time; one for a room that is not
 * open is left for the next, or dropped by a later ask.
 */
class MentionAsks extends Observable {
    #ask: MentionAsk | null = null;

    ask(a: MentionAsk): void {
        this.#ask = a;
        this.changed();
    }

    /** The ask for this room, if any, taken. */
    take(acc: string, room: string): MentionAsk | null {
        const a = this.#ask;
        if (!a || a.acc !== acc || a.room !== roomOf(room)) return null;
        this.#ask = null;
        return a;
    }
}

export function mentionAsks(store: Store): MentionAsks {
    return store.feature('mention-asks', () => new MentionAsks());
}
