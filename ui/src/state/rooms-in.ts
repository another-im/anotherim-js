import { roomOf } from '../protocol/model.js';
import { localJson, localSetJson } from './local.js';
import { ROOMS_IN_KEY } from './local-keys.js';

/**
 * What this device knows of each room for state/room-left.ts, kept in the
 * page's localStorage: over restarts, and shared with the windows beside
 * the main one, which say their own leaves here.
 *
 * - `on`: we were in it, its bookmark set to join;
 * - `left`: the user left it on this device; not another device's doing;
 * - `shut`: left on another device, and its chat closed here for that.
 */
export type RoomIn = 'on' | 'left' | 'shut';

type All = Record<string, Record<string, RoomIn>>;

function all(): All {
    const v = localJson(ROOMS_IN_KEY);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as All) : {};
}

const bare = (jid: string) => roomOf(jid).toLowerCase();

export function roomIn(acc: string, jid: string): RoomIn | undefined {
    return all()[acc]?.[bare(jid)];
}

export function setRoomIn(acc: string, jid: string, to: RoomIn | null): void {
    const room = bare(jid);
    const was = all();
    if (!acc || !room || (was[acc]?.[room] ?? null) === to) return;
    const { [room]: _, ...rest } = was[acc] ?? {};
    const rooms: Record<string, RoomIn> = to ? { ...rest, [room]: to } : rest;
    const { [acc]: __, ...others } = was;
    localSetJson(ROOMS_IN_KEY, Object.keys(rooms).length ? { ...others, [acc]: rooms } : others);
}

/** The account's rooms kept as `what`. */
export function roomsKept(acc: string, what: RoomIn): string[] {
    return Object.entries(all()[acc] ?? {}).flatMap(([room, is]) => (is === what ? [room] : []));
}

/** The user leaves the room here, said before the leave goes out. */
export function leavingHere(acc: string, jid: string): void {
    setRoomIn(acc, jid, 'left');
}

/** The user joins the room here: a leave of theirs before it is over. */
export function joiningHere(acc: string, jid: string): void {
    if (roomIn(acc, jid) === 'left') setRoomIn(acc, jid, null);
}
