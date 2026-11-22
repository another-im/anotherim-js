import type { Tag, TagFilter } from '../protocol/generated/api.js';
import { roomOf } from '../protocol/model.js';
import { useTags } from './preferences.js';
import { normJid } from './tag-filter.js';
import { tags } from './tags.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * The installation setting that remembers each room's tag, as JSON:
 * `{ "<acc> <room>": "<tag id>" }`, or `"-"` for a room whose tag the user
 * removed, which is never made again. Not synced, as the tags' other host
 * keys (state/tags.ts).
 */
export const ROOM_TAGS = 'muc2_room_tags';

const DISMISSED = '-';

/**
 * A tag of its own for each MUC2 room we join or make (the user,
 * 2026-11-22: "after joining a room it should automatically become a
 * separate tag"): named as the room, it holds every channel of the room
 * (`chats`, the lobby first), joined or not, on the account it was joined
 * on, and follows the room's channel list as channels come and go. A room
 * already under such a tag (one made on another device: every chat of it
 * a channel of the room, the lobby among them) keeps that one. Removed by
 * the user, it stays removed for that room; leaving the room removes it.
 * Nothing is made while "Use tags" is off.
 */
export class RoomTags {
    #store: Store;
    /** Rooms joined or made this session whose tag is still to be made, `<acc> <room>`. */
    #wanted = new Set<string>();
    /** Rooms whose tag is being written, so two channel reads make one tag. */
    #busy = new Set<string>();

    constructor(store: Store) {
        this.#store = store;
        // A tag of ours gone from the list (removed here or on another device): not made again.
        tags(store).subscribe(() => this.#noticeRemoved());
    }

    #map(): Record<string, string> {
        try {
            const v = JSON.parse(this.#store.settings.get(ROOM_TAGS, '') || '{}') as unknown;
            return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
        } catch {
            return {};
        }
    }

    #write(map: Record<string, string>): void {
        this.#store.settings.set(ROOM_TAGS, Object.keys(map).length ? JSON.stringify(map) : '');
    }

    #keep(key: string, value: string | undefined): void {
        const map = this.#map();
        if (map[key] === value) return;
        if (value === undefined) delete map[key];
        else map[key] = value;
        this.#write(map);
    }

    /** The id of the tag kept for a room, '' for none, '-' when its tag was removed by the user. */
    tagOf(acc: string, room: string): string {
        return this.#map()[keyOf(acc, room)] ?? '';
    }

    /** Whether `id` is a room's own tag (made or adopted here). */
    isRoomTag(id: string): boolean {
        return !!id && id !== DISMISSED && Object.values(this.#map()).includes(id);
    }

    #noticeRemoved(): void {
        const t = tags(this.#store);
        if (!t.loaded) return;
        const ids = new Set(t.custom.map((x) => x.id));
        const map = this.#map();
        let moved = false;
        for (const [k, id] of Object.entries(map)) {
            if (id === DISMISSED || ids.has(id) || this.#busy.has(k)) continue;
            map[k] = DISMISSED;
            moved = true;
        }
        if (moved) this.#write(map);
    }

    /** We joined or made `room`: its tag comes with its channel list ({@link sync}). */
    joined(acc: string, room: string): void {
        const key = keyOf(acc, room);
        if (this.#map()[key] === DISMISSED) return;
        this.#wanted.add(key);
    }

    /**
     * The room's channel list was read: its tag made when wanted, or its
     * chats brought up to the list. `name` names a new tag.
     */
    async sync(acc: string, room: string, channels: readonly string[], name: string): Promise<void> {
        const key = keyOf(acc, room);
        const t = tags(this.#store);
        if (this.#busy.has(key) || !useTags(this.#store) || !t.loaded) return;
        const id = this.#map()[key];
        if (id === DISMISSED) return;
        const chats = chatsOf(room, channels);
        this.#busy.add(key);
        try {
            if (id) {
                const tag = t.custom.find((x) => x.id === id);
                if (!tag) return;
                if (sameList(tag.filter.chats ?? [], chats)) return;
                await t.save({ id, name: tag.name, filter: { ...tag.filter, chats } });
                return;
            }
            if (!this.#wanted.has(key)) return;
            this.#wanted.delete(key);
            const had = t.custom.find((x) => isTagOf(x, acc, room, chats));
            if (had) {
                this.#keep(key, had.id);
                if (!sameList(had.filter.chats ?? [], chats)) await t.save({ id: had.id, name: had.name, filter: { ...had.filter, chats } });
                return;
            }
            const filter: TagFilter = { chats, accounts: [normJid(acc)] };
            const made = await t.save({ name: name || roomOf(room).split('@')[0]!, filter });
            this.#keep(key, made.id);
        } catch {
            // Not made: the next channel read tries again.
            if (!id) this.#wanted.add(key);
        } finally {
            this.#busy.delete(key);
        }
    }

    /** We left the room (or it is gone): its tag goes; one the user removed stays remembered. */
    async left(acc: string, room: string): Promise<void> {
        const key = keyOf(acc, room);
        this.#wanted.delete(key);
        const id = this.#map()[key];
        if (!id || id === DISMISSED) return;
        this.#keep(key, undefined);
        await tags(this.#store)
            .remove(id)
            .catch(() => undefined);
    }
}

function keyOf(acc: string, room: string): string {
    return `${normJid(acc)} ${roomOf(room).toLowerCase()}`;
}

/** The tag's chats for a room: the lobby first, then its channels in the room's order, each once. */
function chatsOf(room: string, channels: readonly string[]): string[] {
    const lobby = roomOf(room).toLowerCase();
    return [...new Set([lobby, ...channels.map((c) => roomOf(c).toLowerCase())])];
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * Whether `tag` is a room's tag made elsewhere: chats alone, the lobby
 * among them and every one a channel of the room (`<room>` or
 * `<room>.<slug>` on its service), no other selector, and the account's.
 */
function isTagOf(tag: Tag, acc: string, room: string, chats: readonly string[]): boolean {
    if (tag.builtin) return false;
    const f = tag.filter as Record<string, unknown>;
    const listed = Array.isArray(f.chats) ? (f.chats as string[]) : [];
    const lobby = roomOf(room).toLowerCase();
    if (!listed.includes(lobby)) return false;
    const [local, domain] = lobby.split('@');
    const ofRoom = (j: string) => j === lobby || chats.includes(j) || (j.endsWith(`@${domain}`) && j.startsWith(`${local}.`));
    if (!listed.every(ofRoom)) return false;
    const accounts = Array.isArray(f.accounts) ? (f.accounts as string[]) : [];
    if (accounts.length && !accounts.includes(normJid(acc))) return false;
    return Object.keys(f).every((k) => k === 'chats' || k === 'accounts' || k === 'chat_accounts');
}

export function roomTags(store: Store): RoomTags {
    return store.feature('room-tags', (s) => new RoomTags(s));
}

// Read with the store, so a removed room tag is known as removed from the first list.
onStoreOpen((store) => {
    void store.settings.read(ROOM_TAGS).catch(() => '');
    roomTags(store);
});
