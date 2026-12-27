import { t } from '../i18n/index.js';
import { hiddenAuthor, roomOf, type Message } from '../protocol/model.js';
import type { JsonValue } from '../protocol/frames.js';
import { bareJid } from '../views/jid.js';
import { rosterName } from './member-name.js';
import { showsRealJids } from './muc-room.js';
import { Observable } from './observable.js';
import { accChatKey } from './per-account.js';
import type { Store } from './store.js';

/**
 * Under which name a forward's author goes into a room whose members do not
 * see each other's addresses (issue #319), as libtacky writes it: by the name
 * the user's own contact list has, which may be a private label, or without
 * one; a room's occupant by the nick, the user by their nick in the room it
 * goes to. The bar over the composer says it before Send, and speaks of the
 * name alone.
 */
export interface SentAs {
    /** The name, '' for none. */
    name?: string;
    /** The user's own words: their nick in the room. */
    own?: boolean;
    /** Not known: libtacky withholds a name that tells the address after all. */
    unsure?: boolean;
}

/** How `m` of `chat` names its author when it is forwarded. */
export function sentAs(store: Store, acc: string, chat: string, m: Message): SentAs {
    const again = !!(m.forward_author || m.forward_from);
    const from = (again ? m.forward_from : m.from_jid) ?? '';
    if (again ? !!from && sameBare(from, acc) : m.is_outgoing && !from.includes('/')) return { own: true };
    if (again && hiddenAuthor(m)) return { name: '' };
    const inRoom = /\?join$/.test(chat) || chat.includes('/');
    // An occupant is no address: the nick goes as it is.
    if (from.includes('/') && (again || inRoom)) return { name: from.slice(from.indexOf('/') + 1) };
    // A room's own word: under its address.
    if (from && store.state.chats.some((c) => c.groupchat && sameBare(c.jid, from))) return { unsure: true };
    if (!again && m.is_outgoing) return { own: true };
    const name = (again ? m.forward_author ?? '' : rosterName(store, acc, from || chat)).trim();
    const tells = /\S(?:@|\\40)\S/.test(name) || /^\+?[\d\s().-]{6,}$/.test(name) || (!!from && name === bareJid(from).split('@')[0]);
    return name && tells ? { unsure: true } : { name };
}

/** The bar's line, `nick` being ours in the room; '' where it cannot be said for all of them. */
export function sentAsLine(all: readonly SentAs[], nick: string): string {
    const names = all.map((a) => (a.unsure ? null : a.own ? nick || null : (a.name ?? null)));
    if (!names.length || names.some((n) => n === null)) return '';
    const named = [...new Set(names.filter(Boolean))].join(', ');
    if (!named) return t('Shown without a name');
    const line = t('Shown as {name}', { name: named });
    return names.includes('') ? `${line} · ${t('some without a name')}` : line;
}

const sameBare = (a: string, b: string) => bareJid(roomOf(a)).toLowerCase() === bareJid(roomOf(b)).toLowerCase();

interface Room {
    /** Whether its members see each other's addresses; null until libtacky has answered. */
    open: boolean | null;
    nick: string;
}

/** What the bar has to know of the rooms forwards wait in. */
export class ForwardRooms extends Observable {
    #store: Store;
    #rooms = new Map<string, Room>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const on = (name: string, fn: (r: Room, a: Record<string, JsonValue>, acc: string, room: string) => void) =>
            store.backend.on('muc', name, (a: Record<string, JsonValue>) => {
                const acc = String(a.acc ?? '');
                const room = String(a.jid ?? '').toLowerCase();
                const r = this.#rooms.get(accChatKey(acc, room));
                if (r) fn(r, a, acc, room);
            });
        on('RoomInfo', (r, a) => this.#put(r, { open: showsRealJids(a.info) }));
        on('Joined', (r, _a, acc, room) => this.#ask(r, acc, room));
        on('NickChanged', (r, a) => {
            if (a.self === true || a.self === 1 || a.self === '1') this.#put(r, { nick: String(a.newNick ?? '') });
        });
    }

    /** The line for a forward waiting over `chat`'s composer; '' in no room, one that shows addresses, or one not heard yet. */
    line(acc: string, chat: string, all: readonly SentAs[] | undefined): string {
        if (!acc || !all?.length || !(/\?join$/.test(chat) || chat.includes('/'))) return '';
        const room = bareJid(roomOf(chat)).toLowerCase();
        const k = accChatKey(acc, room);
        let r = this.#rooms.get(k);
        if (!r) {
            this.#rooms.set(k, (r = { open: null, nick: '' }));
            this.#ask(r, acc, room);
        }
        return r.open === false ? sentAsLine(all, r.nick) : '';
    }

    #ask(r: Room, acc: string, room: string): void {
        const args = { acc, jid: room };
        void this.#store.backend.request<unknown>('muc', 'room_info', args).then((v) => this.#put(r, { open: showsRealJids(v) }), () => undefined);
        void this.#store.backend.request<unknown>('muc', 'my_nick', args).then((v) => this.#put(r, { nick: String(v ?? '') }), () => undefined);
    }

    #put(r: Room, now: Partial<Room>): void {
        if (Object.entries(now).every(([k, v]) => r[k as keyof Room] === v)) return;
        Object.assign(r, now);
        this.changed();
    }
}

export function forwardRooms(store: Store): ForwardRooms {
    return store.feature('forward-rooms', (s) => new ForwardRooms(s));
}
