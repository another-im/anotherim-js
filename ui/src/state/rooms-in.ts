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
    setRoomsIn(acc, new Map([[jid, to]]));
}

/** All of the account's rooms kept, by bare JID: read once, for a look over many. */
export function roomsIn(acc: string): ReadonlyMap<string, RoomIn> {
    return new Map(Object.entries(all()[acc] ?? {}));
}

/** Several rooms set at once, over what is kept at this moment: written once, and only for a change. */
export function setRoomsIn(acc: string, to: ReadonlyMap<string, RoomIn | null>): void {
    if (!acc || !to.size) return;
    const was = all();
    const rooms = new Map(Object.entries(was[acc] ?? {}));
    let moved = false;
    for (const [jid, is] of to) {
        const room = bare(jid);
        if (!room || (rooms.get(room) ?? null) === is) continue;
        moved = true;
        if (is) rooms.set(room, is);
        else rooms.delete(room);
    }
    if (!moved) return;
    const { [acc]: _, ...others } = was;
    localSetJson(ROOMS_IN_KEY, rooms.size ? { ...others, [acc]: Object.fromEntries(rooms) } : others);
}

/** The user leaves the room here, said before the leave goes out. */
export function leavingHere(acc: string, jid: string): void {
    setRoomIn(acc, jid, 'left');
}

/** The user joins the room here: a leave of theirs before it is over. */
export function joiningHere(acc: string, jid: string): void {
    if (roomIn(acc, jid) === 'left') setRoomIn(acc, jid, null);
}
