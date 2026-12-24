import { chatAcc, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { mutedNow } from '../push/notice.js';
import { roomMirror } from './room-mirror.js';

/**
 * Muting (NOTIFY.md §2): a muted chat raises no notice and plays no sound;
 * its unread count still moves. The state is tacky's, published to the
 * account's private PEP node so every device agrees, and reaches the
 * clients as the `muted` / `muted_until` fields of the chat row. This is
 * the client's view of it: the row's fields read with the expiry applied,
 * and a small cache across every account, keyed by (account, JID), fed
 * from every account's rows in `store.state.chats` and from every
 * `chatlist <Item>` the backend emits, whichever account it is for.
 */

export interface MuteChoice {
    id: string;
    /** Seconds from now, or `never`. */
    until: number | 'never';
}

export const MUTE_CHOICES: readonly MuteChoice[] = [
    { id: '1h', until: 3600 },
    { id: '8h', until: 8 * 3600 },
    { id: '1d', until: 24 * 3600 },
    { id: 'forever', until: 'never' },
];

/** Whether the row says muted and the expiry, if any, has not passed. */
export function isMuted(c: Pick<ChatEntry, 'muted' | 'muted_until'> | undefined, now = Date.now()): boolean {
    if (!c) return false;
    const m = c.muted;
    if (!(m === 1 || m === true || (m as unknown) === '1')) return false;
    // One expiry rule with the service worker's mirrored rows.
    return mutedNow(c.muted_until ?? '', now);
}

/**
 * How a push for this chat is treated on the device, where it can only be
 * told by its chat (`shell-mutes.ts`, `push-mirror.ts`): null when it
 * alerts, else until when it is held back and whether a mention still gets
 * through (a push the summary flags a mention rings, any other is shown
 * silent rather than dropped). A chat muted here counts, and
 * so does a room on mentions only that is not muted -- a room's default --
 * which the server's apush lists held back too: with those lists declined (Preferences, "Filter muted chats on the
 * server" off) the device is the only filter.
 */
export function pushMute(
    c: Pick<ChatEntry, 'muted' | 'muted_until' | 'notify' | 'quiet'> & Partial<Pick<ChatEntry, 'jid' | 'groupchat'>>,
    now = Date.now(),
): { until: string; mentions: boolean; quiet?: true } | null {
    // Only a room has mentions to let through: a 1:1 chat's mute is a mute
    // whatever its row's word (libtacky before 1.3.x said `mentions` for a
    // muted 1:1, the mentions flag it keeps, and its pushes came through).
    const room = c.groupchat === true || (c.groupchat as unknown) === 1 || (c.jid ?? '').endsWith('?join');
    if (isMuted(c, now)) return { until: c.muted_until || 'never', mentions: room && c.notify === 'mentions' };
    // A quiet chat (libtacky 1.3): its pushes are shown silent, a mention rings.
    if (isQuiet(c, now)) return { until: 'never', mentions: true, quiet: true };
    // Not muted at all, yet on mentions: a room's default. A mute whose end
    // passed keeps the word it had until tacky sends the row again, so a
    // row still flagged muted is not read this way.
    const flagged = c.muted === 1 || c.muted === true || (c.muted as unknown) === '1';
    if (!flagged && c.notify === 'mentions') return { until: 'never', mentions: true };
    return null;
}

/** Whether the chat is quiet: on every message, its alerts with no sound unless they mention us. */
export function isQuiet(c: Pick<ChatEntry, 'muted' | 'muted_until' | 'quiet'> | undefined, now = Date.now()): boolean {
    if (!c || isMuted(c, now)) return false;
    return c.quiet === true || c.quiet === 1 || (c.quiet as unknown) === '1';
}

/**
 * A chat's notification level as its Notifications menu offers it (the
 * workspaces' words): `all` every message, `mentions` a room's mentions only
 * (its default, for a time or not), `quiet` every message with no sound,
 * `off` silenced by the user (`isMutedByUser`), for a time or not.
 */
export type ChatLevel = 'all' | 'mentions' | 'quiet' | 'off';

export function chatLevel(c: ChatEntry | undefined, now = Date.now()): ChatLevel {
    if (!c) return 'all';
    if (isMutedByUser(c, now)) return 'off';
    if (isQuiet(c, now)) return 'quiet';
    if (!c.groupchat) return 'all';
    const mode = roomNotifyMode(c, now);
    return mode === 'mentions' || mode === 'mentions-until' ? 'mentions' : 'all';
}

/** A mute's end as a time in ms; null when it has none (no end, `never`, or one that cannot be read). */
export function muteEnd(c: Pick<ChatEntry, 'muted_until'> | undefined): number | null {
    const u = c?.muted_until ?? '';
    if (!u || u === 'never') return null;
    const at = Date.parse(u);
    return Number.isNaN(at) ? null : at;
}

/**
 * What a room alerts on, as its menus and its row's marks say it (the row's
 * `notify` level with `muted_until`, libtacky's words since its room mutes
 * took `mentions`):
 *
 * - `every`: every message (`notify` `all`, not muted);
 * - `mentions`: mentions only with no end -- a room's default, muted with
 *   mentions through, or a mute "until I turn it back on" that kept them;
 * - `mentions-until`: mentions only until `muted_until` (`notify`
 *   `mentions` under a mute with an end), after which libtacky puts the
 *   room back on the level it had;
 * - `muted`: silenced, mentions included (`notify` `none`), with no end;
 * - `muted-until`: silenced until `muted_until`.
 *
 * Null for a 1:1 chat, and for a room whose row says nothing of its policy
 * (a backend from before `notify`, not muted) or whose mute just ended and
 * whose row libtacky has not sent again.
 */
export type RoomNotifyMode = 'every' | 'mentions' | 'mentions-until' | 'muted' | 'muted-until';

export function roomNotifyMode(
    c: Pick<ChatEntry, 'muted' | 'muted_until' | 'notify' | 'groupchat'> | undefined,
    now = Date.now(),
): RoomNotifyMode | null {
    if (!c?.groupchat) return null;
    if (!isMuted(c, now)) {
        if (c.notify === 'all') return 'every';
        // Not flagged muted yet on mentions: the default as pushMute reads it.
        const flagged = c.muted === 1 || c.muted === true || (c.muted as unknown) === '1';
        return c.notify === 'mentions' && !flagged ? 'mentions' : null;
    }
    const timed = muteEnd(c) !== null;
    if (c.notify === 'mentions') return timed ? 'mentions-until' : 'mentions';
    if (c.notify === 'none' || c.notify === 'all' || timed) return timed ? 'muted-until' : 'muted';
    return null;
}

/**
 * Whether the user muted the chat beyond what its kind starts with: what
 * the menu's Unmute and the row's crossed bell answer to. A 1:1 chat starts
 * unmuted, so muted is muted. A room starts muted with mentions through
 * (libtacky's default for every room, `notify` `mentions`), which `isMuted`
 * rightly reads as quiet for the counts and the push filters -- but as a
 * choice it is none, and nor is mentions only for a time, which still
 * alerts on a mention: a room counts only silenced (`roomNotifyMode`
 * `muted` or `muted-until`: `notify` `none`, what `chats mute` makes of a
 * room without `mentions`). A room at its default, or on mentions only for
 * a time, is offered Mute…, which silences it; Unmute lands on the level
 * the room had before (`chats unmute`).
 */
export function isMutedByUser(
    c: Pick<ChatEntry, 'muted' | 'muted_until' | 'notify' | 'groupchat'> | undefined,
    now = Date.now(),
): boolean {
    if (!c || !isMuted(c, now)) return false;
    if (!c.groupchat) return true;
    const mode = roomNotifyMode(c, now);
    return mode === 'muted' || mode === 'muted-until';
}

export class Mutes {
    #store: Store;
    /** acc\u001fjid -> `muted_until` as the row carried it, and whether a mention still alerts. */
    #until = new Map<string, { until: string; mentions: boolean }>();

    constructor(store: Store) {
        this.#store = store;
        store.backend.on('chatlist', 'Item', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const item = args.item as unknown as ChatEntry | undefined;
            if (acc && item && typeof item.jid === 'string') this.#note(acc, item);
        });
        let seen: ChatEntry[] | null = null;
        const scan = () => {
            const { chats, activeAccount } = store.state;
            if (chats === seen) return;
            seen = chats;
            for (const c of chats) {
                const acc = chatAcc(c, activeAccount);
                if (acc) this.#note(acc, c);
            }
        };
        store.subscribe(scan);
        scan();
    }

    #note(acc: string, c: ChatEntry): void {
        const k = keyOf(acc, c.jid);
        if (isMuted(c)) this.#until.set(k, { until: c.muted_until || 'never', mentions: c.notify === 'mentions' });
        else this.#until.delete(k);
    }

    isMuted(acc: string, jid: string, now = Date.now()): boolean {
        const row = this.#until.get(keyOf(acc, jid));
        return row !== undefined && mutedNow(row.until, now);
    }

    /**
     * Whether an alert for the chat stays quiet: muted, unless it is a
     * mention and the chat lets mentions through (`notify` `mentions`, a
     * room's default) -- tacky alerted for it on exactly that ground.
     */
    silences(acc: string, jid: string, mention: boolean, now = Date.now()): boolean {
        if (!this.isMuted(acc, jid, now)) return false;
        return !(mention && this.#until.get(keyOf(acc, jid))?.mentions);
    }

    /**
     * `mentions`, for a room: whether its mentions still get through for the
     * time (`chats mute -mentions`). The user's choice, so a room's level
     * also goes to its bookmark (state/room-mirror.ts), as with the two below.
     */
    mute(acc: string, jid: string, until: number | 'never', mentions?: boolean): void {
        roomMirror(this.#store).hold(acc, jid);
        roomMirror(this.#store).level(acc, jid, mentions ? 'on-mention' : 'never', until);
        this.#store.api.chatMute(acc, jid, until, mentions);
    }

    /**
     * Every message with no sound (libtacky 1.3's quiet): `notify set
     * -muted 0 -quiet 1`. A room's bookmark says `always`, the nearest
     * XEP-0492 has.
     */
    quiet(acc: string, jid: string): void {
        roomMirror(this.#store).level(acc, jid, 'always');
        this.#store.api.chatNotifyQuiet(acc, jid);
    }

    /** Every message, out loud: a 1:1 chat unmuted, a room on every message, quiet off. */
    all(acc: string, jid: string, room: boolean): void {
        if (room) {
            this.everyMessage(acc, jid);
            return;
        }
        this.#store.api.chatNotifyAll(acc, jid);
    }

    /** A room lands on the level it had before the mute, mentions only where none is known. */
    unmute(acc: string, jid: string): void {
        this.#store.api.chatUnmute(acc, jid);
        roomMirror(this.#store).unmuted(acc, jid);
    }

    /** A room on mentions only, from any level: no unmute, which leaves a room that is not muted as it is. */
    mentionsOnly(acc: string, jid: string): void {
        roomMirror(this.#store).level(acc, jid, 'on-mention');
        this.#store.api.chatMentionsOnly(acc, jid);
    }

    /**
     * A room on every message: `notify set -muted 0`, which keeps its
     * mentions flag and drops any end; the row comes back as `notify`
     * `all`, and the push lists and the other devices follow as for a mute.
     */
    everyMessage(acc: string, jid: string): void {
        roomMirror(this.#store).level(acc, jid, 'always');
        this.#store.api.chatNotifyAll(acc, jid);
    }
}

function keyOf(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

export function mutes(store: Store): Mutes {
    return store.feature('mutes', (s) => new Mutes(s));
}
