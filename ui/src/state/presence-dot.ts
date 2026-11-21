import { chatAcc } from '../protocol/model.js';
import type { Store } from './store.js';
import { presenceTone, type PresenceTone } from './chat-actions.js';
import { seenShow } from './idle.js';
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
 * picker, the Contacts window, a room's members (the user, 2026-11-07, of
 * the forward sheet: "it should display same badge/status as chat list and
 * use same elements and settings"): the show through their idle time and
 * what they are doing in the chat (state/idle.ts seenShow), a gateway's
 * contact by the gateway's word (last-activity.ts gatewayShow), dimmed
 * while the presence is only the last known one; null with Settings'
 * "Show status dots" off, or for no tone (offline).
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
    const show = (store && !engaged ? gatewayShow(store, acc, jid, presence, src.idle_since ?? 0) : undefined) ?? seenShow(presence, src.idle_since, now, engaged);
    // Online is one green wherever it comes from (the user, 2026-11-10: a
    // Telegram contact's green and an XMPP contact's with no idle time
    // differed): the "recent" tone stays the status line's, not the dot's.
    const tone = show === 'recent' ? 'good' : presenceTone(show);
    return tone ? { show, tone, presence, stale: !!src.presence_stale } : null;
}

/**
 * What a room occupant's dot is read from (#137: the chat list said Away
 * while the room's members said Online for the same person). A room only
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
    return row ? { presence: row.presence, idle_since: row.idle_since, presence_stale: row.presence_stale } : { presence: roomShow || 'available' };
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
    if (!row) return roomShow ?? '';
    const show = seenShow(row.presence, row.idle_since, now);
    return show === 'recent' ? 'available' : show;
}

/**
 * Call `fn` when Settings' "Show status dots" is switched: a view drawing
 * dots redraws then (the network badges have their own switch and
 * `networkBadges(store).subscribe`). Returns the unsubscribe.
 */
export function onStatusDots(store: Store, fn: () => void): () => void {
    return store.settings.subscribe((key) => key === STATUS_DOTS && fn());
}
