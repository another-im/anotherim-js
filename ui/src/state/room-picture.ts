import type { Store } from './store.js';
import { Observable, errorText } from './observable.js';
import { t } from '../i18n/index.js';
import { encodeAvatar } from './account-settings.js';
import { fromBase64 } from '../protocol/bytes.js';
import { deltaChat, GROUP_AVATAR_MAX } from './deltachat.js';

/**
 * A room's picture as its owner sets it (XEP-0486, the room's vCard PHOTO):
 * `muc set_avatar` with the picture the account's own goes out as (a
 * centre-cropped PNG of 128 or less, `encodeAvatar`), or without `data` to
 * remove it. libtacky reads the room's vCard back once the room has taken
 * it, so the new picture reaches the header and the chat list through the
 * usual `avatar <Update>`; this only keeps the busy flag and the status line
 * (a refusal in the room's words). One per room and account, shared by
 * every view of the room.
 */
export class RoomPicture extends Observable {
    readonly #store: Store;
    readonly acc: string;
    readonly room: string;
    #busy = false;
    #status = '';
    #error = false;

    constructor(store: Store, acc: string, room: string) {
        super();
        this.#store = store;
        this.acc = acc;
        this.room = room;
    }

    get busy(): boolean {
        return this.#busy;
    }

    get status(): string {
        return this.#status;
    }

    get error(): boolean {
        return this.#error;
    }

    /** Whether the room has a picture to remove, as the avatar cache knows it. */
    get hasPicture(): boolean {
        return this.#store.avatars.hashFor(this.acc, this.room) !== '';
    }

    /** Encode a picked file and set it; a file that is no picture says so. */
    async choose(file: Blob): Promise<void> {
        if (this.#busy) return;
        let png: { data: string };
        try {
            // A Delta Chat group's picture travels in a mail: the library takes 64 KiB at most.
            const dc = deltaChat(this.#store);
            png = await encodeAvatar(file, dc.isGroup(this.acc, this.room) ? GROUP_AVATAR_MAX : undefined);
        } catch (err) {
            this.#set(false, (err instanceof Error && err.message) || t('Could not read that picture'), true);
            return;
        }
        await this.#send(t('Publishing'), { data: png.data, type: 'image/png' }, t('Could not publish the picture'));
    }

    remove(): Promise<void> {
        if (this.#busy) return Promise.resolve();
        return this.#send(t('Removing'), {}, t('Could not remove the picture'));
    }

    async #send(doing: string, extra: { data?: string; type?: string }, fallback: string): Promise<void> {
        this.#set(true, doing, false);
        try {
            // A Delta Chat group's picture is its members' (Chat-Group-Avatar): the library mails it to them.
            const dc = deltaChat(this.#store);
            if (dc.isGroup(this.acc, this.room)) await dc.setGroupAvatar(this.acc, this.room, extra.data ? fromBase64(extra.data) : null);
            else await this.#store.backend.request('muc', 'set_avatar', { acc: this.acc, jid: this.room, ...extra });
            // Success says nothing: the picture itself is the confirmation.
            this.#set(false, '', false);
        } catch (err) {
            this.#set(false, errorText(err) || fallback, true);
        }
    }

    #set(busy: boolean, status: string, error: boolean): void {
        this.#busy = busy;
        this.#status = status;
        this.#error = error;
        this.changed();
    }
}

/** The shared controller for one room of one account. */
export function roomPicture(store: Store, acc: string, room: string): RoomPicture {
    return store.feature(`room-picture:${acc}:${room.toLowerCase()}`, (s) => new RoomPicture(s, acc, room));
}
