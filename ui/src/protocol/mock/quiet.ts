import { rowId } from './ids.js';
import type { JsonValue } from '../frames.js';
import { mockHandler, type MockContext } from './handlers.js';
import { mockOwnOccupant } from './rooms.js';
import { ROSTER } from './fixtures.js';
import type { RosterItem } from '../model.js';

/*
 * Muting and blocking as tacky answers them (NOTIFY.md): a mute lands on
 * the chat's row and comes back as `chatlist <Item>`; the block list is a set
 * that `blocking <Changed>` announces whole, as the server's push would.
 * (Drafts live in the sync store since libtacky 1.3: mock/sync.ts.)
 */

mockHandler('chats.mute', (args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    if (!chat) return null;
    const until = args.until;
    // The level from before the mute, the first one's of two (libtacky 1.5), which the unmute goes back to.
    const levels = before(ctx);
    if (!levels.has(chat.jid)) levels.set(chat.jid, { muted: chat.muted ?? 0, notify: chat.notify ?? 'all', quiet: chat.quiet ?? false });
    chat.muted = 1;
    chat.muted_until = until === 'never' || until === undefined ? 'never' : new Date(Date.now() + Number(until) * 1000).toISOString();
    // A room's mute keeps its mentions only when asked (libtacky's `chats mute -mentions`); a mute ends quiet.
    chat.notify = chat.groupchat && (args.mentions === true || args.mentions === 1) ? 'mentions' : 'none';
    chat.quiet = false;
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return policy(ctx, ctx.jid);
});

mockHandler('chats.unmute', (_args, ctx) => {
    const chat = ctx.chats.find((c) => c.jid === ctx.jid);
    if (!chat) return null;
    // A room goes back to its level before the mute, to mentions only where none is known; one that
    // is not muted stays as it is. A 1:1 chat is on every message.
    if (chat.groupchat && !isTrue(chat.muted)) return policy(ctx, ctx.jid);
    const was = before(ctx).get(chat.jid);
    before(ctx).delete(chat.jid);
    const to = chat.groupchat ? (was ?? { muted: 1, notify: 'mentions', quiet: false }) : { muted: 0, notify: 'all', quiet: false };
    chat.muted_until = '';
    Object.assign(chat, to);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return policy(ctx, ctx.jid);
});

// `notify set -muted 0 ?-quiet B?`: every message, quiet or not.
mockHandler('notify.set', (args, ctx) => {
    // `notify set` names its chat by -chat, a room's with ?join.
    const jid = String(args.chat ?? '').replace(/\?join$/, '');
    const chat = ctx.chats.find((c) => c.jid === jid);
    if (!chat) return null;
    const muted = String(args.muted ?? '0') === '1';
    chat.muted = muted ? 1 : 0;
    before(ctx).delete(chat.jid);
    if (muted && isTrue(args.mentions)) {
        chat.muted_until = '';
        chat.notify = 'mentions';
    }
    if (!muted) {
        chat.muted_until = '';
        chat.notify = 'all';
        if (args.quiet !== undefined) chat.quiet = args.quiet === true || args.quiet === 1;
    } else {
        chat.quiet = false;
    }
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return null;
});

// The policy as set, what the app reads after an unmute (state/room-mirror.ts).
mockHandler('notify.get', (args, ctx) => policy(ctx, String(args.chat ?? '').replace(/\?join$/, '')));

mockHandler('notify.told', (args) => jidsOf(args.ids).length);

/** The policy that holds now: what `notify get` answers, and (libtacky 1.5.0-rc2) `chats mute` and `chats unmute`. */
function policy(ctx: MockContext, jid: string) {
    const chat = ctx.chats.find((c) => c.jid === jid);
    return { muted: isTrue(chat?.muted), mentions: chat?.notify === 'mentions', quiet: chat?.quiet === true };
}

const isTrue = (v: unknown) => v === true || v === 1 || v === '1';

type Level = Pick<MockContext['chats'][number], 'muted' | 'notify' | 'quiet'>;

/** Per chat, its level before the mute it is under. */
function before(ctx: { state: Map<string, unknown> }): Map<string, Level> {
    let m = ctx.state.get('mute-before') as Map<string, Level> | undefined;
    if (!m) ctx.state.set('mute-before', (m = new Map()));
    return m;
}

function blocked(ctx: { state: Map<string, unknown> }): Set<string> {
    let s = ctx.state.get('blocked') as Set<string> | undefined;
    if (!s) {
        s = new Set<string>();
        ctx.state.set('blocked', s);
    }
    return s;
}

function jidsOf(v: unknown): string[] {
    if (Array.isArray(v)) return v.map(String);
    if (typeof v === 'string') return v.split(/\s+/).filter(Boolean);
    return [];
}

mockHandler('blocking.supported', () => 1);
// Our server's disco#info features: blocking with spam reports (XEP-0191, XEP-0377).
mockHandler('caps.server_features', () => ['urn:xmpp:blocking', 'urn:xmpp:reporting:1']);
mockHandler('blocking.list', (_args, ctx) => [...blocked(ctx)]);
mockHandler('blocking.block', (args, ctx) => {
    const s = blocked(ctx);
    for (const j of jidsOf(args.jid)) s.add(j);
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [...s] });
    return null;
});
mockHandler('blocking.unblock', (args, ctx) => {
    const s = blocked(ctx);
    for (const j of jidsOf(args.jid)) s.delete(j);
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [...s] });
    return null;
});
mockHandler('blocking.unblock_all', (_args, ctx) => {
    blocked(ctx).clear();
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [] });
    return null;
});

/*
 * Pinned for everyone (https://ns.another.im/pin/0): per chat as
 * libtacky files it (a room's `room?join`), each pin by the stamp of the row
 * it names, with who pinned it (our nick in a room, our JID elsewhere) and
 * `own`; told oldest first and whole as `chats <SharedPins>`. The mock
 * refuses as tacky does where we may not pin: a room we do not moderate, a
 * contact without a mutual subscription.
 */
type MockSharedPin = { id: string; at: number; timestamp: number; by: string; own: boolean };

function sharedOf(ctx: { state: Map<string, unknown>; acc: string; jid: string }): MockSharedPin[] {
    const k = `sharedpins:${ctx.acc}\n${ctx.jid}`;
    let list = ctx.state.get(k) as MockSharedPin[] | undefined;
    if (!list) ctx.state.set(k, (list = []));
    return list;
}

function sharedTold(ctx: Parameters<Parameters<typeof mockHandler>[1]>[1]): JsonValue {
    const rows = ctx.history[ctx.jid.replace(/\?join$/, '')] ?? [];
    return sharedOf(ctx).map((p) => {
        const row = rows.find((m) => m.timestamp === p.timestamp);
        return { ...p, timestamp: row ? p.timestamp : 0, message_id: row ? rowId(row) : '' };
    }) as unknown as JsonValue;
}

function toldShared(ctx: Parameters<Parameters<typeof mockHandler>[1]>[1]): JsonValue {
    const list = sharedTold(ctx);
    ctx.emit('chats', 'SharedPins', { acc: ctx.acc, jid: ctx.jid, pins: list });
    return list;
}

function mayPinShared(ctx: Parameters<Parameters<typeof mockHandler>[1]>[1]): string {
    if (ctx.jid.endsWith('?join')) {
        const room = ctx.jid.replace(/\?join$/, '');
        const me = mockOwnOccupant(ctx, room);
        if (!me || (me.role !== 'moderator' && me.affiliation !== 'owner' && me.affiliation !== 'admin')) {
            throw new Error(`not allowed: pinning for everyone in ${room} takes a moderator, admin or owner`);
        }
        return 'ann';
    }
    if (ctx.jid.includes('/')) throw new Error("not allowed: a room's private chat has no pins for everyone");
    const roster = (ctx.state.get('roster') as RosterItem[] | undefined) ?? ROSTER;
    if (!roster.some((r) => r.jid === ctx.jid && r.subscription === 'both')) throw new Error(`not allowed: ${ctx.jid} and this account have no mutual subscription`);
    return ctx.acc;
}

mockHandler('chats.pin_shared', (args, ctx) => {
    const by = mayPinShared(ctx);
    const ts = Number(args.timestamp);
    const rows = ctx.history[ctx.jid.replace(/\?join$/, '')] ?? [];
    if (!rows.some((m) => m.timestamp === ts)) throw new Error(`no message at ${ts}`);
    const list = sharedOf(ctx);
    const at = list.findIndex((p) => p.timestamp === ts);
    if (at >= 0) list.splice(at, 1);
    list.push({ id: `s${ts}`, at: Math.floor(Date.now() / 1000), timestamp: ts, by, own: true });
    return toldShared(ctx);
});

mockHandler('chats.unpin_shared', (args, ctx) => {
    mayPinShared(ctx);
    const ts = Number(args.timestamp);
    const list = sharedOf(ctx);
    const at = list.findIndex((p) => p.timestamp === ts);
    if (at >= 0) list.splice(at, 1);
    return toldShared(ctx);
});

mockHandler('chats.shared_pins', (_args, ctx) => sharedTold(ctx));

/*
 * XEP-0377 as libtacky's `blocking report` does it: the report rides
 * in the block, so the JID is blocked and `blocking <Changed>` says so; the
 * reports are kept (`reports`) for a test to read.
 */
mockHandler('blocking.report', (args, ctx) => {
    const jid = String(args.jid ?? '');
    if (!jid) throw new Error('report: give -jid');
    const reason = String(args.reason ?? '');
    if (reason !== 'spam' && reason !== 'abuse') throw new Error('report: -reason is spam or abuse');
    let reports = ctx.state.get('reports') as Array<Record<string, unknown>> | undefined;
    if (!reports) ctx.state.set('reports', (reports = []));
    reports.push({ ...args });
    const s = blocked(ctx);
    s.add(jid.split('/')[0]!);
    ctx.emit('blocking', 'Changed', { acc: ctx.acc, list: [...s] });
    return '';
});

/*
 * XEP-0441 archiving preferences (libtacky's `mam prefs` and
 * `set_prefs`): the archive's default and its two lists, `always` until
 * set otherwise.
 */
function mamPrefs(ctx: { state: Map<string, unknown> }): { default: string; always: string[]; never: string[] } {
    let p = ctx.state.get('mam-prefs') as { default: string; always: string[]; never: string[] } | undefined;
    if (!p) ctx.state.set('mam-prefs', (p = { default: 'always', always: [], never: [] }));
    return p;
}

mockHandler('mam.prefs', (_args, ctx) => ({ ...mamPrefs(ctx) }) as unknown as JsonValue);
mockHandler('mam.set_prefs', (args, ctx) => {
    const d = String(args.default ?? '');
    if (d !== 'always' && d !== 'never' && d !== 'roster') throw new Error('set_prefs: -default is always, never or roster');
    const p = mamPrefs(ctx);
    p.default = d;
    if (args.always !== undefined) p.always = jidsOf(args.always);
    if (args.never !== undefined) p.never = jidsOf(args.never);
    return { ...p } as unknown as JsonValue;
});

/*
 * XEP-0215 (libtacky's `extdisco fetch`): the mock server's STUN and TURN
 * services as the ICE URLs libtacky renders, so Settings' "Hide my IP
 * address from contacts" finds a relay.
 */
mockHandler('extdisco.fetch', () => 'stun:turn.another.im:3478 turn:u:p@turn.another.im:3478?transport=udp');
