import type { SharedPin } from '../protocol/generated/api.js';
import { withheld, withheldNow, withheldText } from './mux-rights.js';
import { roomOf, sameChat, type ChatEntry } from '../protocol/model.js';
import type { MsgKey } from '../protocol/message-key.js';
import { mailChats } from './chatmail.js';
import { gatewayFor } from './gateway-chat.js';
import { isPm } from './muc-pm.js';
import { sealsTextOnly } from './omemo-chat.js';
import { isMtproto } from './mtproto.js';
import { PinLists } from './pins.js';
import { pinRefused } from './pin-refused.js';
import { isSecret } from './secret-chat.js';
import { isSelfChat } from './self-chat.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * Messages pinned for everyone in a chat (https://ns.another.im/pin/0,
 * docs/protocol/pin-0.md): a marker message to the chat that every client
 * of it reading the namespace shows, beside the account's own pins
 * (state/pins.ts, "pin for me"), which nothing here changes. Each chat's
 * list (`chats shared_pins`, oldest first, at most 50) is read on first use
 * and kept by `chats <SharedPins>`, which names every shared pin of the
 * chat after any change -- ours, another device's, an allowed peer's or
 * moderator's, live or from history -- and by the message events pins.ts
 * already follows for what a pin names.
 *
 * Lists are kept under the chat's JID as the app has it; libtacky files a
 * room's under `room@service?join` (`sharedPinJid`), and its event is mapped
 * back to the chat row it names.
 *
 * Who may pin (`canPin`) mirrors libtacky's own refusal (chats.tcl
 * MayPinHere), so the menu offers nothing it would refuse: in a 1:1 chat a
 * mutual subscription (`both`), in a room the role moderator or the
 * affiliation admin or owner (`muc my_role` / `my_affiliation`, asked again
 * when the room's people change), in a MUX channel the right `pin` as well
 * (state/mux-rights.ts), which a moderator may lack. Never in a room's private chat, an OTR
 * or Telegram secret chat, or a chat through a gateway (a
 * Telegram, Matrix or mail contact or group, whose network would get no
 * pin from it), and not in the self chat,
 * which has no one else to pin for, nor in a MUX room all of whose devices are on
 * OMEMO 0.3, which cannot carry one (`sealsTextOnly`).
 */
/** How long a room's PeopleChanged waits for the next before our role is asked again. */
const ROLE_ASK_MS = 250;

/** The channel keeps pinning from us, in its words. */
export class PinWithheld extends Error {
    constructor() {
        super(withheldText('pin'));
    }
}

export class SharedPins extends PinLists<SharedPin> {
    /** Rooms (acc\nroom) we moderate, as my_role/my_affiliation last said. */
    #moderates = new Set<string>();
    /** Rooms whose role has been asked, so the room's events ask again. */
    #asked = new Set<string>();
    /** A PeopleChanged burst's one role ask to come, by room. */
    #roleSoon = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(store: Store) {
        super(
            store,
            'SharedPins',
            (acc, jid) => store.api.chatSharedPins(acc, sharedPinJid(store, acc, jid)),
            (acc, jid) => chatJidOf(store, acc, jid),
        );
        // PeopleChanged comes once per occupant in a join's burst: one ask
        // once it is over (ROLE_ASK_MS), not two requests a presence (2026-12-17).
        const onRoom = (a: Record<string, unknown>, soon: boolean) => {
            const acc = typeof a.acc === 'string' ? a.acc : '';
            const room = typeof a.jid === 'string' ? roomOf(a.jid.split('/')[0]!) : '';
            const k = `${acc}\n${room}`;
            if (!acc || !room || !this.#asked.has(k)) return;
            if (!soon) {
                void this.#askRole(acc, room);
                return;
            }
            if (this.#roleSoon.has(k)) return;
            this.#roleSoon.set(
                k,
                setTimeout(() => {
                    this.#roleSoon.delete(k);
                    void this.#askRole(acc, room);
                }, ROLE_ASK_MS),
            );
        };
        // Our rights in a channel moved: its pins are drawn again.
        store.backend.on('mux', 'PermissionsChanged', () => queueMicrotask(() => this.changed()));
        for (const name of ['PeopleChanged', 'AffiliationChanged', 'Joined']) {
            const soon = name === 'PeopleChanged';
            store.backend.on('muc', name, (a) => onRoom(a, soon));
            store.backend.on('muc', `<${name}>`, (a) => onRoom(a, soon));
        }
    }

    /** Whether we may pin for everyone in `chat` now (see the head of this file). */
    canPin(acc: string, chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'pm' | 'kind' | 'self' | 'mux_room' | 'mux_encryption'> | null | undefined): boolean {
        if (!acc || !chat?.jid) return false;
        if (isPm(chat) || isSecret(chat) || isMtproto(chat) || mailChats(this.store).carries(acc, chat.jid)) return false;
        if (chat.groupchat) {
            const room = roomOf(chat.jid);
            if (gatewayFor(this.store, acc, room) || sealsTextOnly(this.store, acc, chat)) return false;
            const k = `${acc}\n${room}`;
            if (!this.#asked.has(k)) {
                this.#asked.add(k);
                void this.#askRole(acc, room);
            }
            // The role is what libtacky goes by; a MUX channel's own `pin` right decides beside it.
            return this.#moderates.has(k) && !withheld(this.store, acc, room, 'pin');
        }
        if (isSelfChat(chat, acc) || gatewayFor(this.store, acc, chat.jid)) return false;
        return acc === this.store.state.activeAccount && this.store.state.roster.some((r) => r.jid === chat.jid && r.subscription === 'both');
    }

    async #askRole(acc: string, room: string): Promise<void> {
        const k = `${acc}\n${room}`;
        try {
            const [role, affiliation] = await Promise.all([
                this.store.backend.request<string>('muc', 'my_role', { acc, jid: room }),
                this.store.backend.request<string>('muc', 'my_affiliation', { acc, jid: room }),
            ]);
            const was = this.#moderates.has(k);
            const now = role === 'moderator' || affiliation === 'owner' || affiliation === 'admin';
            if (now) this.#moderates.add(k);
            else this.#moderates.delete(k);
            if (was !== now) this.changed();
        } catch {
            // Not known: what was held stays (nothing, at first).
        }
    }

    /** The right went while a menu stood open. */
    async #refuse(acc: string, jid: string): Promise<void> {
        if (await withheldNow(this.store, acc, jid, 'pin')) throw new PinWithheld();
    }

    async pin(acc: string, jid: string, k: MsgKey): Promise<void> {
        await this.#refuse(acc, jid);
        this.put(acc, jid, await this.store.api.chatPinShared(acc, sharedPinJid(this.store, acc, jid), k));
        if (sharedPinJid(this.store, acc, jid).endsWith('?join')) pinRefused(this.store).pinned(acc, jid, k, this.list(acc, jid));
    }

    async unpin(acc: string, jid: string, k: MsgKey): Promise<void> {
        await this.#refuse(acc, jid);
        this.put(acc, jid, await this.store.api.chatUnpinShared(acc, sharedPinJid(this.store, acc, jid), k));
        pinRefused(this.store).unpinned(acc, jid, k);
    }
}

/** The chat's JID as libtacky files its messages: a room's `room@service?join`, anyone else's as it is. */
export function sharedPinJid(store: Store, acc: string, jid: string): string {
    if (jid.endsWith('?join')) return jid;
    const chat = store.state.chats.find((c) => sameChat(c, acc, jid));
    return chat?.groupchat ? `${roomOf(jid)}?join` : jid;
}

/** The chat row an event's JID names: as given when a row has it, else a room's without `?join`. */
function chatJidOf(store: Store, acc: string, jid: string): string {
    const chats = store.state.chats;
    if (chats.some((c) => sameChat(c, acc, jid))) return jid;
    const room = roomOf(jid);
    if (room !== jid && chats.some((c) => c.groupchat && sameChat(c, acc, room))) return room;
    return jid;
}

export function sharedPins(store: Store): SharedPins {
    return store.feature('shared-pins', (s) => new SharedPins(s));
}

// Made when a store opens, so a <SharedPins> before the chat is drawn is kept.
onStoreOpen((s) => void sharedPins(s));
