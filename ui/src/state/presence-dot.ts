import { chatAcc } from '../protocol/model.js';
import type { Store } from './store.js';
import { dotTone, presenceTone, type PresenceTone } from './chat-actions.js';
import { LAPSED, heardIdle, seenShow } from './idle.js';
import type { Message } from '../protocol/model.js';
import { gatewayShow } from './last-activity.js';
import { STATUS_DOTS, showStatusDots } from './preferences.js';
import { typing } from './typing.js';

/** What a person's dot is read from: their chat row's presence, as the list holds it. */
export interface DotSource {
    /** Their show, the best device's ("" or absent for offline). */
    presence?: string;
    /** XEP-0319: their idle time, µs; 0 or absent for none. */
    idle_since?: number;
    /** The last known presence, the session not sure of it yet (state/last-presence.ts). */
    presence_stale?: boolean;
    /** Their chat's last message: one of theirs newer than the idle time brings it forward (idle.ts heardIdle). */
    last_message?: Pick<Message, 'timestamp' | 'is_outgoing'> | null;
}

/** A dot to draw: the show it says, its tone, and the presence it was read from. */
export interface PresenceDot {
    /** The show as read: seenShow's, or the gateway's (gatewayShow). */
    show: string;
    tone: Exclude<PresenceTone, ''>;
    /** The presence as told, for the dot's title and `data-presence`. */
    presence: string;
    stale: boolean;
}

/**
 * A person's presence dot on their picture, read one way wherever a row
 * draws one -- the chat list, the Forward / Share / New chat / Invite
 * picker, the Contacts window, a room's members: the show through their idle time and
 * what they are doing in the chat (state/idle.ts seenShow), a gateway's
 * contact by the gateway's word (last-activity.ts gatewayShow), dimmed
 * while the presence is only the last known one; null with Settings'
 * "Status dots" off, or for no tone (offline).
 * `jid` is the person's bare JID, the one the gateway rule and the chat
 * state are asked by; `engaged` stands in for the chat state where the
 * caller's chat is not theirs (an OTR secret chat's row).
 */
export function presenceDot(
    store: Store | null | undefined,
    acc: string,
    jid: string,
    src: DotSource,
    engaged = !!store && !!jid && typing(store).engaged(acc, jid),
    now = Date.now(),
): PresenceDot | null {
    if (!showStatusDots(store)) return null;
    const presence = src.presence ?? '';
    const idle = heardIdle(src.idle_since, src.last_message);
    const show = (store && !engaged ? gatewayShow(store, acc, jid, presence, idle) : undefined) ?? seenShow(presence, idle, now, engaged);
    // Online is one green wherever it comes from (a Telegram contact's and
    // an XMPP contact's with no idle time alike): dotTone.
    const tone = dotTone(presenceTone(show));
    return tone ? { show, tone, presence, stale: !!src.presence_stale } : null;
}

/**
 * What a room occupant's dot is read from (so the chat list and the
 * room's members agree on the same person). A room only
 * hears the presence that one device sent to it (XEP-0045), with no idle
 * time, while the chat list's row is the contact's own across their
 * devices, idle time and all. So for an occupant whose real JID the room
 * gave us (`real`, bare) and whose presence we already have -- their 1:1
 * row on this account holds one -- the dot is that row's, as the chat
 * list and the 1:1 chat draw it; for anyone else (an anonymous room, a
 * stranger, a contact whose presence we do not get) it stays the room's.
 * Nothing new is learned: both presences are ones this account was sent.
 */
export function occupantDotSource(store: Store | null | undefined, acc: string, real: string, roomShow: string | undefined): DotSource {
    const row = contactPresence(store, acc, real);
    // In the room they are there, whatever their own row's held presence
    // says (a lapsed one, idle.ts): the room's word then.
    if (!row || rowShow(row) === LAPSED) return { presence: roomShow || 'available' };
    return { presence: row.presence, idle_since: row.idle_since, presence_stale: row.presence_stale, last_message: row.last_message };
}

/** The 1:1 row of `real` (bare) on `acc` where it holds a presence; never one's own. */
function contactPresence(store: Store | null | undefined, acc: string, real: string) {
    if (!store || !real || real === acc) return undefined;
    const front = store.state.activeAccount;
    return store.state.chats.find((c) => !c.groupchat && c.jid === real && chatAcc(c, front) === acc && !!c.presence);
}

/**
 * The show an occupant's page words, read as their dot is
 * (occupantDotSource): their chat row's through its idle time for a
 * contact whose presence we have, else the room's as it came.
 */
export function occupantShow(store: Store | null | undefined, acc: string, real: string, roomShow: string | undefined, now = Date.now()): string {
    const row = contactPresence(store, acc, real);
    const show = row ? rowShow(row, now) : LAPSED;
    if (show === LAPSED) return roomShow ?? '';
    return show === 'recent' ? 'available' : show;
}

/** A chat row's presence read through its idle time and last message (seenShow). */
function rowShow(row: { presence?: string; idle_since?: number; last_message?: Pick<Message, 'timestamp' | 'is_outgoing'> }, now = Date.now()): string {
    return seenShow(row.presence, heardIdle(row.idle_since, row.last_message), now);
}

/**
 * Call `fn` when Settings' "Status dots" is switched: a view drawing
 * dots redraws then (the network badges have their own switch and
 * `networkBadges(store).subscribe`). Returns the unsubscribe.
 */
export function onStatusDots(store: Store, fn: () => void): () => void {
    return store.settings.subscribe((key) => key === STATUS_DOTS && fn());
}
