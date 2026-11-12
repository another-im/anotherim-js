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
 * Call `fn` when Settings' "Show status dots" is switched: a view drawing
 * dots redraws then (the network badges have their own switch and
 * `networkBadges(store).subscribe`). Returns the unsubscribe.
 */
export function onStatusDots(store: Store, fn: () => void): () => void {
    return store.settings.subscribe((key) => key === STATUS_DOTS && fn());
}
