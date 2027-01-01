import type { JsonValue } from '../frames.js';
import type { RosterItem } from '../model.js';
import type { TrustedSender } from '../generated/api.js';
import { mockHandler, type MockContext } from './handlers.js';
import { ROSTER } from './fixtures.js';
import { MOCK_ROOMS, type MockRoom } from './rooms.js';

/*
 * The senders trusted for auto-download, as libtacky keeps them
 * (`file trusted_senders`, `trust_sender`, `untrust_sender`, `<TrustedSenders>`)
 * and its gate's sender half (`file sender_admitted`): a mutual contact,
 * ourselves or a trusted sender; a room's occupant by the real JID the room
 * shows (by occupant id, else nick), or by an occupant id trusted there. A
 * room's own JID is refused; the occupant it speaks through is kept by its id.
 */

function lists(ctx: MockContext): Map<string, TrustedSender[]> {
    let m = ctx.state.get('trusted-senders') as Map<string, TrustedSender[]> | undefined;
    if (!m) ctx.state.set('trusted-senders', (m = new Map()));
    return m;
}

const bare = (jid: string) => jid.split('/')[0]!.toLowerCase();

function rooms(ctx: MockContext): Record<string, MockRoom> {
    return (ctx.state.get('rooms') as Record<string, MockRoom> | undefined) ?? MOCK_ROOMS;
}

/** The real bare JID a room shows behind room/nick (by the occupant id when given), '' for none. */
function realOf(ctx: MockContext, room: string, nick: string, occ: string): string {
    const r = rooms(ctx)[room];
    if (!r) return '';
    const all = [...r.occupants, ...(r.away ?? [])];
    const o = occ ? all.find((x) => x.occupant_id === occ) : all.find((x) => x.nick === nick);
    return o?.jid ? bare(o.jid) : '';
}

/** The room's occupant id for room/nick, '' for none. */
function occOf(ctx: MockContext, room: string, nick: string): string {
    const r = rooms(ctx)[room];
    return r ? ([...r.occupants, ...(r.away ?? [])].find((x) => x.nick === nick)?.occupant_id ?? '') : '';
}

function entryOf(ctx: MockContext, args: Record<string, unknown>, trust = false): TrustedSender {
    const room = String(args.room ?? '');
    const occ = String(args.occupant_id ?? '');
    if (room && occ) {
        const real = realOf(ctx, room, '', occ);
        if (real && !(trust && rooms(ctx)[real])) return { jid: real, room: '', occupant_id: '', nick: '' };
        return { jid: '', room, occupant_id: occ, nick: String(args.nick ?? '') };
    }
    const jid = bare(String(args.jid ?? ''));
    if (!jid) throw new Error('file trust_sender needs -jid, or -room and -occupant_id');
    if (trust && rooms(ctx)[jid]) throw new Error(`file trust_sender: ${jid} is a room`);
    return { jid, room: '', occupant_id: '', nick: '' };
}

const same = (a: TrustedSender, b: TrustedSender) => (a.jid || b.jid ? a.jid === b.jid : a.room === b.room && a.occupant_id === b.occupant_id);

function changed(ctx: MockContext, list: TrustedSender[]): JsonValue {
    lists(ctx).set(ctx.acc, list);
    ctx.later(() => ctx.emit('file', 'TrustedSenders', { acc: ctx.acc, senders: list as unknown as JsonValue }), 10);
    return list as unknown as JsonValue;
}

mockHandler('file.trusted_senders', (_args, ctx) => (lists(ctx).get(ctx.acc) ?? []) as unknown as JsonValue);

mockHandler('file.trust_sender', (args, ctx) => {
    const e = entryOf(ctx, args, true);
    const list = lists(ctx).get(ctx.acc) ?? [];
    if (list.some((x) => same(x, e))) return list as unknown as JsonValue;
    return changed(ctx, [...list, e]);
});

mockHandler('file.untrust_sender', (args, ctx) => {
    const e = entryOf(ctx, args);
    const drop = [e];
    if (e.jid && args.room && args.occupant_id) drop.push({ jid: '', room: String(args.room), occupant_id: String(args.occupant_id), nick: '' });
    const list = lists(ctx).get(ctx.acc) ?? [];
    const kept = list.filter((x) => !drop.some((d) => same(x, d)));
    return kept.length === list.length ? (list as unknown as JsonValue) : changed(ctx, kept);
});

mockHandler('file.sender_admitted', (args, ctx) => {
    const from = String(args.from ?? '');
    const occ = String(args.occupant_id ?? '');
    const roster = (ctx.state.get('roster') as RosterItem[] | undefined) ?? ROSTER;
    const list = lists(ctx).get(ctx.acc) ?? [];
    const admits = (jid: string) =>
        jid === bare(ctx.acc) || roster.some((r) => r.jid === jid && r.subscription === 'both') || list.some((e) => e.jid === jid);
    const slash = from.indexOf('/');
    const room = slash < 0 ? from : from.slice(0, slash);
    if (!rooms(ctx)[room]) return admits(bare(from));
    const nick = slash < 0 ? '' : from.slice(slash + 1);
    const real = realOf(ctx, room, nick, occ);
    if (real && admits(real)) return true;
    const id = occ || occOf(ctx, room, nick);
    return !!id && list.some((e) => e.room === room && e.occupant_id === id);
});
