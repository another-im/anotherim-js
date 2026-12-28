import { t } from '../i18n/index.js';
import { refusedAs, roomSilentLine, type RefusalSigns } from './reason.js';
import type { JsonValue } from '../protocol/frames.js';
import { keyArgs, type MsgKey } from '../protocol/message-key.js';
import { roomOf, type CallInvite } from '../protocol/model.js';
import { matrixChats, type MatrixChats } from './matrix.js';
import { askMicrophone } from './native-calls.js';
import { errorText, Observable } from './observable.js';
import { oneCallAtATime } from './one-call.js';
import type { Store } from './store.js';

/**
 * Group calls (XEP-0272 Muji, invited by XEP-0482), the minimum: a
 * room's `call_invite` row answered from the chat -- Join, Decline, and
 * Leave while we are in it. The call's media are the backend's legs, one
 * per participant, which the one-to-one screens leave out (state/calls.ts
 * `isLeg`); the grid that shows them comes with groups (0.8). The row's
 * state changes arrive as `message <Edited>` of the whole row, so nothing
 * here keeps state: a request, and a toast when it is refused.
 *
 * A call held in a group chat we are in needs no invite (XEP-0272 §3: the
 * room's presences announce it, as Movim and Monocles start one): what
 * libtacky says of each room's call, in it or not (`groupcall <Changed>`,
 * read once with `groupcall status` when a room is first looked at), is
 * `roomCalls`, and the room's bar (views/room-call-bar.ts) joins it by the
 * room's JID (interop#88 bug 12).
 */

/** What a row offers now: Join, Decline, Leave, or none of them. */
export interface InviteActions {
    join: boolean;
    decline: boolean;
    leave: boolean;
}

/**
 * The buttons an invite shows. Join while the call may be on (pending, or
 * one we left or answered elsewhere while the room still says it is live)
 * and we are not in it; Decline only for someone else's invite still
 * pending; Leave while we are in it. An invite the room says is over, or
 * one the inviter took back, offers nothing.
 */
export function inviteActions(inv: CallInvite, own: boolean): InviteActions {
    if (inv.active) return { join: false, decline: false, leave: true };
    if (!inv.room || inv.live === false) return { join: false, decline: false, leave: false };
    const open = inv.state === 'pending' || ((inv.state === 'joined' || inv.state === 'elsewhere' || inv.state === 'declined') && inv.live === true);
    return { join: open, decline: !own && inv.state === 'pending', leave: false };
}

/** libtacky's refusal of a call that could not be encrypted ({TACKY GROUPCALL ENCRYPTED}). */
const NOT_ENCRYPTED: RefusalSigns = { code: /^TACKY GROUPCALL ENCRYPTED$/, text: /cannot encrypt a call|GROUPCALL ENCRYPTED/ };

/**
 * The words for a call its media server refused (libtacky's <Warning>
 * `sfu-refused`), by the HTTP status it answered (0 in a browser, which is
 * not told one), for a call not in yet or (`inside`) one that was. LiveKit
 * answers a call at its limit of people with a plain 500, as its own
 * faults: that the call is full is likely, not known, and a 4xx is neither.
 */
export function sfuRefusedText(status: number, inside = false): string {
    if (inside) return t('The call was lost: its server is not reachable.');
    if (status >= 400 && status < 500 && status !== 429) return t('Could not join the call: its server refused it.');
    return t('Could not join the call. It may be full, try again later.');
}

/** Why a call in a Matrix room or chat that is not encrypted is not joined: our media are always encrypted, the others' there never are. */
export function notEncryptedCallText(): string {
    return t("Can't join: this chat is not encrypted");
}

/**
 * Whether the chat is at a Matrix gateway and not encrypted, so far as it
 * is known (`matrix state`, asked behind it once): Element Call sends its
 * media in the clear there and hears ours as noise, so no call of it is
 * offered. libtacky after 1.5-rc4 refuses such a join itself
 * (`room-unencrypted`).
 */
export function clearMatrixChat(store: Store, acc: string, jid: string): boolean {
    const v = matrixChats(store).view(acc, jid);
    return v.known && v.gateway && !v.encrypted;
}

/** `clearMatrixChat` asked now, before a join: true once the user was told why there is none. */
async function refusedAsClear(store: Store, acc: string, jid: string): Promise<boolean> {
    if (!store.peekFeature?.<MatrixChats>('matrix')?.atGateway(acc, jid)) return false;
    try {
        const st = await store.api.matrixState(acc, roomOf(jid));
        if (!isTrue(st.gateway as unknown as JsonValue) || isTrue(st.encrypted as unknown as JsonValue)) return false;
    } catch {
        return false;
    }
    store.ui.toast(notEncryptedCallText(), 5000);
    return true;
}

/** How long a call's join waits for its room to let us in, and how often it looks (tests shorten it). */
export const ROOM_WAIT = { ms: 15_000, every: 300 };

/**
 * A call in a group chat is entered from inside the room alone: after a
 * start or a reconnect the room may still be on its way in, and a call asked
 * for before that stands in it alone, unheard and unseen (libtacky 1.5-rc4;
 * its gateway or its occupants know no such member). So the room first, and
 * its answer waited for (`muc is_joined`), then the call. True for a chat
 * that is no group chat of ours: the call's own room is libtacky's to enter.
 */
async function roomFirst(store: Store, acc: string, chat: string): Promise<boolean> {
    const room = roomOf(chat).toLowerCase();
    const row = store.state?.chats?.find((c) => (!c.acc || c.acc === acc) && roomOf(c.jid).toLowerCase() === room);
    if (!row?.groupchat) return true;
    const inside = async () => isTrue((await store.api.wire.muc.is_joined({ acc, jid: room })) as JsonValue);
    try {
        if (await inside()) return true;
        // A room kept joined comes by itself; one that is not is asked for.
        if (!row.autojoin) await store.backend.request('muc', 'join', { acc, jid: room, ...(row.nick ? { nick: row.nick } : {}) });
        for (const end = Date.now() + ROOM_WAIT.ms; Date.now() < end; ) {
            await new Promise((r) => setTimeout(r, ROOM_WAIT.every));
            if (await inside()) return true;
        }
    } catch (err) {
        store.ui.toast(t('Could not join the call: {why}', { why: errorText(err) }), 4000);
        return false;
    }
    store.ui.toast(t('Could not join the call: {why}', { why: roomSilentLine() }), 4000);
    return false;
}

/**
 * Join the call of the invite `key` in `chat`, the camera off. A call
 * libtacky can tell would not be encrypted (the contact's app has no
 * OMEMO) is refused until the user says yes, asked here, before joining.
 */
export async function joinGroupCall(store: Store, acc: string, chat: string, key: MsgKey): Promise<void> {
    if ((await refusedAsClear(store, acc, chat)) || !(await roomFirst(store, acc, chat))) return;
    // One call at a time: the call we are in is left first, once the user agrees.
    if (!(await oneCallAtATime(store))) return;
    await joinAsking(store, (clear) =>
        store.api.wire.groupcall.join({ acc, chat, ...keyArgs(key, 'message_id'), video: false, ...(clear ? { allow_clear: true } : {}) }),
    );
}

/**
 * Join the call held in the group chat `room` (its bare JID) with no
 * invite, the camera off: what the room's bar does. Asked about as an
 * invite's join is, should libtacky say it would not be encrypted.
 */
export async function joinRoomCall(store: Store, acc: string, room: string): Promise<void> {
    if ((await refusedAsClear(store, acc, room)) || !(await roomFirst(store, acc, room))) return;
    if (!(await oneCallAtATime(store))) return;
    const jid = roomOf(room).toLowerCase();
    await joinAsking(store, (clear) => store.api.wire.groupcall.join({ acc, jid, video: false, ...(clear ? { allow_clear: true } : {}) }));
}

/** A join (the microphone asked for first), and once more with the user's yes should libtacky refuse it as unencrypted. */
async function joinAsking(store: Store, join: (clear: boolean) => Promise<unknown>): Promise<void> {
    await askMicrophone(store);
    try {
        await join(false);
        return;
    } catch (err) {
        if (!refusedAs(err, NOT_ENCRYPTED)) {
            store.ui.toast(t('Could not join the call: {why}', { why: errorText(err) }), 4000);
            return;
        }
    }
    const ok = await store.ui.confirm({
        title: t('Call without encryption?'),
        text: t("Someone's app cannot encrypt this call."),
        confirm: t('Call anyway'),
        danger: true,
        safeFocus: true,
    });
    if (ok) await run(store, () => join(true), (why) => t('Could not join the call: {why}', { why }));
}

/** Turn down the invite `key` in `chat`. */
export async function declineGroupCall(store: Store, acc: string, chat: string, key: MsgKey): Promise<void> {
    await run(store, () => store.api.wire.groupcall.decline({ acc, chat, ...keyArgs(key) }), (why) => t('Could not decline the call: {why}', { why }));
}

/** Leave the group call held in `room`. */
export async function leaveGroupCall(store: Store, acc: string, room: string): Promise<void> {
    await run(store, () => store.api.wire.groupcall.leave({ acc, jid: room }), (why) => t('Could not leave the call: {why}', { why }));
}

async function run(store: Store, request: () => Promise<unknown>, words: (why: string) => string): Promise<void> {
    try {
        await request();
    } catch (err) {
        store.ui.toast(words(errorText(err)), 4000);
    }
}

/** A group chat's Muji or MatrixRTC call as libtacky last told it. */
export interface RoomCall {
    /** Someone is in it. */
    active: boolean;
    /** Those announcing it (not merely preparing), us included. */
    count: number;
    /** We are in it. */
    joined: boolean;
}

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');
const isTrue = (v: JsonValue | undefined) => v === true || v === 1 || v === '1';

function roomKey(acc: string, room: string): string {
    return `${acc}\n${roomOf(room).toLowerCase()}`;
}

/**
 * Each room's call (Muji, or a Matrix room's MatrixRTC call), in it or not, by `groupcall <Changed>` (room
 * level: libtacky tells it for every room we are in as its occupants come
 * into the call, finish preparing or go). A room first looked at is read
 * once (`groupcall status`), for a call announced before this page was
 * there to hear it; an event that came meanwhile wins over that answer.
 * A MUX voice channel's call (`kind`) is left to its own screens. An
 * account that goes offline forgets its rooms' calls: the rooms are
 * joined again on reconnect, and their presences tell them anew.
 */
export class RoomCalls extends Observable {
    #store: Store;
    #calls = new Map<string, RoomCall>();
    /** Rooms read or being read (`groupcall status`). */
    #asked = new Set<string>();
    /** Per room, how many events came: a read that saw one come is dropped. */
    #seen = new Map<string, number>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('groupcall', 'Changed', (a) => {
            const acc = str(a.acc);
            const jid = str(a.jid);
            if (!acc || !jid) return;
            const k = roomKey(acc, jid);
            this.#seen.set(k, (this.#seen.get(k) ?? 0) + 1);
            this.#take(k, a);
        });
        store.backend.on('conn', 'State', (a) => {
            if (str(a.state) !== 'connected') this.#forget(str(a.acc));
        });
    }

    /** The room's call as last told, null for none (or none known yet: the first look asks). */
    call(acc: string, room: string): RoomCall | null {
        const k = roomKey(acc, room);
        if (!this.#asked.has(k)) {
            this.#asked.add(k);
            void this.#read(acc, room, k);
        }
        return this.#calls.get(k) ?? null;
    }

    /** Whether the room holds a call we are not in: what its bar offers to join. */
    joinable(acc: string, room: string): boolean {
        const c = this.call(acc, room);
        return !!c && c.active && !c.joined;
    }

    async #read(acc: string, room: string, k: string): Promise<void> {
        const before = this.#seen.get(k) ?? 0;
        let st: JsonValue;
        try {
            st = await this.#store.backend.request<JsonValue>('groupcall', 'status', { acc, jid: roomOf(room).toLowerCase() });
        } catch {
            return;
        }
        if ((this.#seen.get(k) ?? 0) !== before || !st || typeof st !== 'object' || Array.isArray(st)) return;
        this.#take(k, st);
    }

    #take(k: string, a: Record<string, JsonValue>): void {
        // A voice channel's call is its own screens' (state/mux-voice.ts). A Matrix room's (`matrixrtc`) has
        // this bar alone: Element rings nobody in a room, so no invite comes of it.
        if (str(a.kind) === 'muxvoice') return;
        const count = Number(a.count ?? 0) || 0;
        const next: RoomCall = { active: isTrue(a.active) || count > 0, count, joined: isTrue(a.joined) };
        const was = this.#calls.get(k);
        if (!next.active && !next.joined) {
            if (!was) return;
            this.#calls.delete(k);
        } else {
            if (was && was.active === next.active && was.count === next.count && was.joined === next.joined) return;
            this.#calls.set(k, next);
        }
        this.changed();
    }

    #forget(acc: string): void {
        if (!acc) return;
        let moved = false;
        for (const k of [...this.#asked]) if (k.startsWith(`${acc}\n`)) this.#asked.delete(k);
        for (const k of [...this.#calls.keys()]) {
            if (!k.startsWith(`${acc}\n`)) continue;
            this.#calls.delete(k);
            moved = true;
        }
        if (moved) this.changed();
    }
}

export function roomCalls(store: Store): RoomCalls {
    return store.feature('room-calls', (s) => new RoomCalls(s));
}
