import { wireBool } from '../protocol/coerce.js';
import type { TackyApi } from '../protocol/api.js';
import type { Backend } from '../protocol/backend.js';
import { roomOf } from '../protocol/model.js';
import { roomSilentLine } from './reason.js';

/*
 * How what is written in a room travels, by libtacky's word alone (`omemo
 * room_status`), for the uploads: a page's own PUT is the one thing that
 * could put a private room's file on a server in the clear with libtacky
 * having no say in it. No feature is asked for it (omemo-room.ts draws from
 * the same word): the guard must not depend on a view having been drawn.
 */

/** `sealed`: encrypted; `clear`: it is not, by the room or by the user; `unknown`: the room has not said yet what it is. */
export type RoomWord = 'sealed' | 'clear' | 'unknown';

/** How long a file waits for the room's word: libtacky's own bound is half of it. */
export const ROOM_WAIT_MS = 60_000;
let roomWaitMs = ROOM_WAIT_MS;
/** The tests' seam (ROOM_WAIT_MS again with none). */
export function roomWaitForTest(ms = ROOM_WAIT_MS): void {
    roomWaitMs = ms;
}

/** The room said nothing for ROOM_WAIT_MS: nothing was put up. */
export class RoomUnknown extends Error {
    override name = 'RoomUnknown';
    constructor() {
        super(roomSilentLine());
    }
}

/** A `room_status` as a word. A room on that can no longer be encrypted, or a channel, is `sealed`: libtacky refuses what it cannot encrypt. */
export function wordOf(status: unknown): RoomWord {
    const s = (status ?? {}) as { enabled?: unknown; eligible?: unknown; channel?: unknown; reasons?: unknown };
    const reasons = Array.isArray(s.reasons) ? s.reasons : [];
    // First, for `enabled` may be true with it (libtacky 1.4.5) or false (before).
    if (!wireBool(s.eligible) && !wireBool(s.channel) && reasons.includes('unknown')) return 'unknown';
    return wireBool(s.enabled) ? 'sealed' : 'clear';
}

/** The room's word now; a question that fails is no word. */
export async function roomWord(api: TackyApi, acc: string, chat: string): Promise<RoomWord> {
    return api.omemoRoomStatus(acc, roomOf(chat)).then(wordOf, () => 'unknown' as const);
}

/** The room's word once it has one, and whether it was waited for. Throws `RoomUnknown` at the bound, AbortError when stopped. */
export async function awaitRoomWord(backend: Backend, api: TackyApi, acc: string, chat: string, signal?: AbortSignal): Promise<{ word: 'sealed' | 'clear'; waited: boolean }> {
    const room = roomOf(chat).toLowerCase();
    let wake: () => void = () => undefined;
    const off = backend.on('omemo', 'RoomStatus', (args) => {
        if (String(args.acc ?? '') === acc && roomOf(String(args.jid ?? '')).toLowerCase() === room) wake();
    });
    const until = Date.now() + roomWaitMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => wake();
    signal?.addEventListener('abort', stop);
    try {
        for (let waited = false; ; waited = true) {
            const said = new Promise<void>((r) => (wake = r));
            const word = await roomWord(api, acc, chat);
            if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
            if (word !== 'unknown') return { word, waited };
            const left = until - Date.now();
            if (left <= 0) throw new RoomUnknown();
            timer = setTimeout(() => wake(), left);
            await said;
            clearTimeout(timer);
        }
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        off();
    }
}
