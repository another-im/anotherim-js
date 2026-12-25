import { wireBool } from '../protocol/coerce.js';
import type { TackyApi } from '../protocol/api.js';
import type { Backend } from '../protocol/backend.js';
import { roomOf } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { notBuilt, rawReason, roomSilentLine } from './reason.js';

/*
 * How what is written in a room travels, by libtacky's word alone (`omemo
 * room_status`), for the uploads: a page's own PUT is the one thing that
 * could put a private room's file on a server in the clear with libtacky
 * having no say in it. No feature is asked for it (omemo-room.ts draws from
 * the same word): the guard must not depend on a view having been drawn.
 *
 * A one-to-one chat has a word too (`omemo chat_state`): on by the default
 * alone, with the contact's devices still being looked for, it is `unknown`,
 * for its messages go in the clear should there be none.
 */

/** `sealed`: encrypted; `clear`: it is not, by the room, the contact or the user; `unknown`: that is not known yet. */
export type RoomWord = 'sealed' | 'clear' | 'unknown';

/** How long a file waits for the room's word: libtacky's own bound is half of it. */
export const ROOM_WAIT_MS = 60_000;
let roomWaitMs = ROOM_WAIT_MS;
/** The tests' seam (ROOM_WAIT_MS again with none). */
export function roomWaitForTest(ms = ROOM_WAIT_MS): void {
    roomWaitMs = ms;
}

/** The room, or the contact's server, said nothing for ROOM_WAIT_MS: nothing was put up. */
export class RoomUnknown extends Error {
    override name = 'RoomUnknown';
    constructor(room = true) {
        super(room ? roomSilentLine() : t('The server did not answer'));
    }
}

/** How often the word is asked for again while a file waits, should its event be missed or the question itself have failed. */
const ASK_AGAIN_MS = 5_000;

/**
 * A `room_status` as a word. `clear` strictly: the room has said what it is
 * (no `unknown` among the reasons) and it is not on, whatever the rest says;
 * `enabled` alone tells nothing before that (true since libtacky 1.4.5, false
 * before). A MUX channel is on for good, heard or not; a room on that can no
 * longer be encrypted is on too: libtacky refuses what it cannot encrypt.
 */
export function wordOf(status: unknown): RoomWord {
    const s = (status ?? {}) as { enabled?: unknown; channel?: unknown; reasons?: unknown };
    // A status that does not say its reasons has not said what the room is.
    const said = Array.isArray(s.reasons) && !s.reasons.includes('unknown');
    if (wireBool(s.enabled)) return said || wireBool(s.channel) ? 'sealed' : 'unknown';
    return said ? 'clear' : 'unknown';
}

/** A question that can have no answer: a backend with no such method, an address that is no room's. */
function hopeless(err: unknown): boolean {
    return /^unknown method|no such method|not a method|^not a room JID/i.test(rawReason(err));
}

/**
 * The room's word now, `clear` in a build without OMEMO. One that failed for now (no answer in time, the
 * messages closed) is no word yet; one that never can be answered throws,
 * in the backend's own words, rather than have a file wait for nothing.
 */
export async function roomWord(api: TackyApi, acc: string, chat: string): Promise<RoomWord> {
    try {
        return wordOf(await api.omemoRoomStatus(acc, roomOf(chat)));
    } catch (err) {
        if (notBuilt(err)) return 'clear';
        if (hopeless(err)) throw err;
        return 'unknown';
    }
}

/** A one-to-one chat's word now, likewise. */
export async function chatWord(api: TackyApi, acc: string, chat: string): Promise<RoomWord> {
    try {
        const s = (await api.omemoChatState(acc, chat)) as { enabled?: unknown; explicit?: unknown; peer_supports?: unknown };
        if (!wireBool(s?.enabled)) return 'clear';
        return !wireBool(s.explicit) && s.peer_supports === 'unknown' ? 'unknown' : 'sealed';
    } catch (err) {
        if (notBuilt(err)) return 'clear';
        if (hopeless(err)) throw err;
        return 'unknown';
    }
}

/**
 * The chat's word once it has one, a room's or (`room` false) a contact's. `onWait`: it has none yet, told once,
 * before the wait. Throws `RoomUnknown` at the bound, AbortError when stopped.
 */
export async function awaitRoomWord(backend: Backend, api: TackyApi, acc: string, chat: string, signal?: AbortSignal, onWait?: () => void, room = true): Promise<'sealed' | 'clear'> {
    const jid = roomOf(chat).toLowerCase();
    let wake: () => void = () => undefined;
    const off = backend.on('omemo', room ? 'RoomStatus' : 'ChatState', (args) => {
        if (String(args.acc ?? '') === acc && roomOf(String(args.jid ?? '')).toLowerCase() === jid) wake();
    });
    const until = Date.now() + roomWaitMs;
    const stop = () => wake();
    signal?.addEventListener('abort', stop);
    try {
        for (;;) {
            const said = new Promise<void>((r) => (wake = r));
            const word = await (room ? roomWord : chatWord)(api, acc, chat);
            if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
            if (word !== 'unknown') return word;
            // A contact's devices are looked for when asked.
            if (onWait && !room) api.omemoPrepareChat(acc, chat);
            onWait?.();
            onWait = undefined;
            const left = until - Date.now();
            if (left <= 0) throw new RoomUnknown(room);
            const timer = setTimeout(() => wake(), Math.min(left, ASK_AGAIN_MS));
            await said;
            clearTimeout(timer);
        }
    } finally {
        signal?.removeEventListener('abort', stop);
        off();
    }
}
