import type { Args, JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { mockHandler, type MockContext } from './handlers.js';

/*
 * Failing on demand (`?fail=`, `mock.fail`): requests named here are
 * refused the way libtacky refuses them, so every "Could not …: {reason}"
 * the UI has can be put on screen without a server that misbehaves.
 *
 * libtacky's refusal is an `error` frame whose text is the reason as the
 * backend words it, with an XMPP condition in front where a stanza error
 * was the cause ("not-allowed: the room's only owner cannot leave",
 * "item-not-found", "service-unavailable"); the UI shows that text
 * (state/reason.ts) and, where it tells refusals apart, reads the
 * condition. So a rule's reason is sent as it is given, and a rule with no
 * reason sends `service-unavailable`, the condition a server answers with
 * when it will not do something.
 *
 * Spelled `module.method[:reason]`, several joined by commas
 * (`?fail=muc.invite:forbidden: only members may invite,polls.send`); a
 * comma inside a reason is kept, as only a comma followed by another
 * `module.method` starts a rule. `module.*` fails every method of a module.
 * The mock's own `mock.*` requests are never failed, so a scene can always
 * take a rule back.
 *
 * A notify has no token to answer: libtacky either drops what it cannot do
 * or tells it as an event. A room join is told on the room's row (a
 * `bookmarks.item` with autojoin, `bookmarks.force_join`, `muc.join`):
 * `room_state` `error`, the condition as `room_error` and the rest as
 * `room_reason`, with `bookmarks <RoomState>`, as bookmarks.tcl does on a
 * refused join presence. Any other failed notify is not carried out, and
 * the console says so.
 */

/** The reason a rule with none gives. */
export const DEFAULT_FAILURE = 'service-unavailable';

/** `module.method` (or `module.*`) to the reason it is refused with. */
export type MockFailures = Map<string, string>;

const RULE_START = /,(?=\s*[a-z][a-z0-9_]*\.(?:[a-z][a-z0-9_]*|\*)(?::|,|$))/i;

/** `?fail=`'s value read into rules; an empty value or a word that is no `module.method` adds none. */
export function parseFailures(spec: string, into: MockFailures = new Map()): MockFailures {
    for (const part of spec.split(RULE_START)) {
        const m = /^\s*([a-z][a-z0-9_]*\.(?:[a-z][a-z0-9_]*|\*))(?::(.*))?$/is.exec(part);
        if (!m) continue;
        const method = m[1]!.toLowerCase();
        if (method.startsWith('mock.')) continue;
        into.set(method, (m[2] ?? '').trim() || DEFAULT_FAILURE);
    }
    return into;
}

/** What a rule's error frame carries as its fourth element (libtacky 1.5.0's ErrorDetail), by the rules it is of. */
const details = new WeakMap<MockFailures, Map<string, Record<string, JsonValue>>>();

/** The `ErrorDetail` that `module.method` is refused with, or undefined for a frame of three elements. */
export function failureDetail(failures: MockFailures, module: string, method: string): Record<string, JsonValue> | undefined {
    const d = details.get(failures);
    return d?.get(`${module}.${method}`) ?? d?.get(`${module}.*`);
}

/** The reason `module.method` is refused with, or undefined when no rule names it. */
export function failureFor(failures: MockFailures, module: string, method: string): string | undefined {
    if (module === 'mock' || failures.size === 0) return undefined;
    return failures.get(`${module}.${method}`) ?? failures.get(`${module}.*`);
}

/** A reason's XMPP condition and its text: "conflict: nick in use" -> ['conflict', 'nick in use']. */
export function splitCondition(reason: string): [string, string] {
    const m = /^([a-z]+(?:-[a-z]+)*)(?::\s*(.*))?$/s.exec(reason.trim());
    return m ? [m[1]!, (m[2] ?? '').trim()] : ['', reason.trim()];
}

const JOINS = new Set(['bookmarks.item', 'bookmarks.force_join', 'muc.join']);

/**
 * A room join refused, on its row, as libtacky tells it: true when `method`
 * is a join and the room was found (a `bookmarks.item` that does not ask to
 * join is no join, and goes ahead).
 */
export function refuseJoin(ctx: MockContext, method: string, args: Args, reason: string): boolean {
    if (!JOINS.has(method)) return false;
    if (method === 'bookmarks.item' && !(args.autojoin === 1 || args.autojoin === true)) return false;
    return mockRoomRefused(ctx, String(args.jid ?? ''), reason);
}

/** A refused join presence as libtacky's `muc <Error>` hands it over: the node, a Tcl dict (protocol/node-text.ts). */
export function refusalStanza(condition: string, text: string, banned = false): string {
    const word = (s: string) => (s === '' ? '{}' : s.replace(/[\\\s{}[\]$";]/g, (c) => (c === '\n' ? '\\n' : `\\${c}`)));
    const node = (tag: string, attrs = '', body = '', children = '') => `tag ${tag} ns {} attrs {${attrs}} body ${word(body)} tail {} children {${children}}`;
    const error = node('error', 'type auth', '', `{${node(condition || 'undefined-condition')}}${text ? ` {${node('text', '', text)}}` : ''}`);
    return node('presence', 'type error', '', `${banned ? `{${node('x', '', '', `{${node('item', 'affiliation outcast role none')}}`)}} ` : ''}{${error}}`);
}

/** Room `jid`'s row put in `error` for `reason` ("condition: text"), told as a refused join is. */
export function mockRoomRefused(ctx: MockContext, jid: string, reason: string, banned = false): boolean {
    const bare = jid.replace(/\?join$/, '').toLowerCase();
    const row = ctx.chats.find((c) => c.groupchat && c.jid.replace(/\?join$/, '').toLowerCase() === bare);
    if (!row) return false;
    const [error, text] = splitCondition(reason);
    row.room_state = 'error';
    row.room_error = error;
    // libtacky's own words for it, not the room's: those are in the stanza alone.
    row.room_reason = error === 'forbidden' ? 'You are banned from this room' : text;
    ctx.emit('muc', 'Error', { acc: ctx.acc, jid: bare, error, stanza: refusalStanza(error, text, banned) });
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    ctx.emit('bookmarks', 'RoomState', { acc: ctx.acc, jid: bare, state: 'error', reason: row.room_reason, error });
    return true;
}

/*
 * `mock.fail {method, reason}`: a rule added at run time, as `?fail=`
 * would have it (`method` may hold several, as the switch's value does;
 * `detail`, an object, is the frame's ErrorDetail: `{code}` or `{condition, type, text}`);
 * `{method, clear: 1}` takes that rule back, `{clear: 1}` alone all of
 * them. Answers the rules now in force, `module.method` to reason.
 */
export function mockFailRequest(failures: MockFailures, args: Args): JsonValue {
    const clear = args.clear === true || args.clear === 1 || args.clear === '1';
    const method = String(args.method ?? '');
    if (method) {
        const mine = details.get(failures) ?? new Map<string, Record<string, JsonValue>>();
        details.set(failures, mine);
        for (const m of method.split(',')) {
            const name = m.trim().toLowerCase();
            if (!clear && args.detail && typeof args.detail === 'object' && !Array.isArray(args.detail)) mine.set(name, args.detail);
            else mine.delete(name);
        }
    } else if (clear) details.delete(failures);
    if (clear && !method) failures.clear();
    else if (clear) for (const m of method.split(',')) failures.delete(m.trim().toLowerCase());
    else if (method) {
        const reason = args.reason === undefined ? '' : String(args.reason);
        parseFailures(reason ? `${method}:${reason}` : method, failures);
    }
    return Object.fromEntries(failures);
}

/*
 * `mock.roomRefused {jid, reason}`: a room's join refused now, without a
 * join being asked: `reason` "condition: text" as `?fail=` takes it
 * (`conflict`, `forbidden`, `registration-required: Membership is
 * required to enter this room`); `banned: 1`, the refusal names us an outcast.
 */
mockHandler('mock.roomRefused', (args, ctx) => {
    if (!mockRoomRefused(ctx, ctx.jid, String(args.reason ?? DEFAULT_FAILURE), args.banned === 1 || args.banned === true)) throw new Error(`no room ${ctx.jid}`);
    return null;
});

/** The refusals one row each in `mock.refusedRooms`, as a server words them. */
export const REFUSED_ROOMS: ReadonlyArray<[string, string]> = [
    ['members', 'registration-required: Membership is required to enter this room'],
    ['banned', 'forbidden: You have been banned from this room'],
    ['notyet', "forbidden: You are not a member of this group on Telegram: use the gateway's join command, or open the group's invite link in Telegram."],
    ['forbidden', 'forbidden'],
    ['nicktaken', 'conflict: That nickname is already in use by another occupant'],
    ['locked', 'not-authorized: A password is required to enter this room'],
    ['full', 'service-unavailable: Maximum number of occupants reached'],
    ['nowhere', 'item-not-found: Conference room does not exist'],
    ['gone', 'gone: This room has been moved'],
    ['faraway', 'remote-server-not-found'],
    ['badnick', 'jid-malformed: Malformed nickname'],
    ['emoji', 'nick-not-accepted'],
    ['unreadable', 'nick-not-accepted'],
    ['shut', 'not-acceptable: Visitors are not allowed in this room'],
    ['plain', ''],
];

/*
 * `mock.refusedRooms {}`: one bookmarked room for each way a join is
 * refused (`REFUSED_ROOMS`, on conference.another.im), each in `error`
 * with its condition and the server's words: the chat list's rows and
 * their menus ("Join failed: …"), and each room's gate. `emoji` was
 * joined as "ann 🦆", whose duck ejabberd's stringprep refuses
 * (state/nick-chars.ts names it); `unreadable` the same refusal with
 * nothing to name. `plain` was
 * refused with no condition and no words ("Join failed", "The room did not
 * let you in."). Answers their addresses.
 */
mockHandler('mock.refusedRooms', (_args, ctx) => {
    const made: string[] = [];
    for (const [name, reason] of REFUSED_ROOMS) {
        const jid = `${name}@conference.another.im`;
        if (!ctx.chats.some((c) => c.groupchat && c.jid.replace(/\?join$/, '') === jid)) {
            const row: ChatEntry = {
                jid: `${jid}?join`,
                name: `Refused: ${name}`,
                source: 'bookmarks',
                room_state: 'joining',
                groupchat: true,
                autojoin: true,
                last_activity: Date.now() * 1000 - made.length * 60_000_000,
                unread: 0,
                unread_mentions: 0,
                approved: true,
                groups: [],
                ...(name === 'emoji' ? { nick: 'ann 🦆' } : {}),
            } as ChatEntry;
            ctx.chats.push(row);
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
        }
        if (reason) mockRoomRefused(ctx, jid, reason, name === 'banned');
        else {
            const row = ctx.chats.find((c) => c.jid === `${jid}?join`)!;
            Object.assign(row, { room_state: 'error', room_error: '', room_reason: '' });
            ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
            ctx.emit('bookmarks', 'RoomState', { acc: ctx.acc, jid, state: 'error', reason: '', error: '' });
        }
        made.push(jid);
    }
    return made;
});
