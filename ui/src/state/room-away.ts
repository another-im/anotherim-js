import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { captchas } from './captcha.js';
import { joinFailure, removalText } from './chat-actions.js';
import { Observable } from './observable.js';
import { omemoRooms, roomWaitingLine } from './omemo-room.js';
import { roomRemovals, type RoomRemoval } from './room-removals.js';
import type { Store } from './store.js';

/*
 * A room we mean to be in (`autojoin`) and are out of for now: its service is not back
 * yet after a server's restart, or does not answer. libtacky (since
 * 1.5.0-rc1) joins it again by itself, and at once when something is written
 * there; what is written waits, `pending`, and goes once the room has us.
 * So such a room takes the composer as ever, and says in one calm line why
 * nothing goes yet, the same from the first refusal to the join that gets
 * in, however many tries lie between.
 */

/** The refusals that say the service is not there, and nothing about us: libtacky's JoinSoonFor, and a limit that passes. */
const PASSING = new Set(['remote-server-not-found', 'remote-server-timeout', 'service-unavailable', 'recipient-unavailable', 'internal-server-error', 'resource-constraint']);

/** Whether libtacky joins the room again by itself and keeps what is written there till then; `asked`: its last join asked us a CAPTCHA, and it does not. */
export function roomAway(chat: ChatEntry, removed?: Pick<RoomRemoval, 'how'>, asked = false): boolean {
    if (asked || !chat.groupchat || !(chat.autojoin === true || (chat.autojoin as unknown) === 1)) return false;
    if (chat.room_state === 'error') return PASSING.has(chat.room_error ?? '');
    return chat.room_state === 'disconnected' && (removed?.how === 'shutdown' || removed?.how === 'dropped');
}

/** Why, in one line; the words the page has for it already. */
function awayLine(chat: ChatEntry, removed?: RoomRemoval): string {
    if (chat.room_state === 'disconnected' && removed) return removalText(removed);
    switch (chat.room_error) {
        case 'remote-server-not-found':
        case 'remote-server-timeout':
        case 'service-unavailable':
            return joinFailure(chat);
        default:
            return roomWaitingLine();
    }
}

/** The rooms that are away, each with its line, kept while a join is tried again. */
export class RoomsAway extends Observable {
    #store: Store;
    #lines = new Map<string, string>();
    #seen: readonly ChatEntry[] | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        store.subscribe(() => this.#scan());
        roomRemovals(store).subscribe(() => this.#scan(true));
        this.#scan();
    }

    /** The room's line, '' while it is not away. */
    line(acc: string, jid: string): string {
        return this.#lines.get(`${acc}\n${roomOf(jid).toLowerCase()}`) ?? '';
    }

    #scan(again = false): void {
        const { chats, activeAccount } = this.#store.state;
        if (chats === this.#seen && !again) return;
        this.#seen = chats;
        const next = new Map<string, string>();
        for (const c of chats) {
            if (!c.groupchat) continue;
            const acc = chatAcc(c, activeAccount);
            const k = `${acc}\n${roomOf(c.jid).toLowerCase()}`;
            const removed = roomRemovals(this.#store).get(acc, c.jid);
            // The next try under way: still out, for the same reason.
            const line = roomAway(c, removed, captchas(this.#store).asked(acc, c.jid)) ? awayLine(c, removed) : c.room_state === 'joining' ? this.#lines.get(k) : '';
            if (line) next.set(k, line);
        }
        const same = next.size === this.#lines.size && [...next].every(([k, v]) => this.#lines.get(k) === v);
        this.#lines = next;
        if (!same) this.changed();
    }
}

export function roomsAway(store: Store): RoomsAway {
    return store.feature('rooms-away', (s) => new RoomsAway(s));
}

/**
 * Why what is written to a room waits now, in one line, '' where nothing
 * does: it is away, or it has not said yet whether it is encrypted. An
 * account that is not connected is no room's business.
 */
export function roomWaitLine(store: Store, acc: string, chat: ChatEntry): string {
    if (!chat.groupchat || store.state.connState[acc] !== 'connected') return '';
    const away = roomsAway(store).line(acc, chat.jid);
    if (away) return away;
    if (chat.room_state !== 'joining' && chat.room_state !== 'joined') return '';
    return chat.mux_encryption === 'unknown' || omemoRooms(store).get(acc, chat.jid).waiting ? roomWaitingLine() : '';
}

/** The words of the clock on a message that waits: for the network, or for its room; '' for one on its way. */
export function waitingWords(store: Store, acc: string, jid: string): string {
    if (store.state.connState[acc] !== 'connected') return t('Waiting for network');
    const chat = store.state.chats.find((c) => c.groupchat && c.jid === jid && chatAcc(c, store.state.activeAccount) === acc);
    return chat && roomWaitLine(store, acc, chat) ? roomWaitingLine() : '';
}
