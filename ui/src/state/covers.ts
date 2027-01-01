import { t } from '../i18n/index.js';
import type { SharedBlob, SharedItem } from '../protocol/generated/api.js';
import { roomOf } from '../protocol/model.js';
import { dataUrl } from './avatars.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';
import { dropAccount, onAccountRemoved } from './per-account.js';
import { isBlobHash, itemJson, oldCopyLeft, publishShared, sharedMarks } from './shared-items.js';
import { AVATAR_MAX_BYTES, base64Bytes, encodeCover } from './account-settings.js';
import { fromBase64 } from '../protocol/bytes.js';
import { BackendError } from '../protocol/backend.js';
import { PROFILE_STYLES, showsDecorOf } from './preferences.js';

/**
 * Profile covers: the wide picture behind a person's avatar and name,
 * published as the shared item `cover` (libtacky's module `shared`,
 * sync-0.md §5; state/shared-items.ts): {"image": the SHA-256 of the
 * item's blob, "width", "height"}. Drawn on the drawer's head
 * (views/drawer.ts) and on a profile's head (contact-info.ts); with none,
 * the account's XEP-0392 colour stands in, which is the views'.
 *
 * The first `url` of a JID asks its item (`shared get`) and marks it shown
 * (`shared visible`), which makes libtacky fetch its bytes; a mark is never
 * withdrawn. Changes come as `shared <Update>`, the bytes as `<Blob>`; they
 * are asked once per hash (`shared blob`) and kept as a `data:` URL.
 *
 * Our own: `publish` (bytes the host made to fit, `encodeCover`: the blob
 * first, then the item) and `remove` (`shared retract`). Who reads it is
 * the profile's visibility, as the cover's PEP nodes had it: `contacts`
 * (and none known) the contacts subscribed to our presence, `basic` and
 * `public` anyone; a change of the visibility moves the cover (`reaudience`;
 * a cover of before 1.3 past libtacky's blob cap, 72 KiB where 128 were
 * taken, made to fit again with `encodeCover` on the way, or refused).
 *
 * Until libtacky 1.5-rc9 a cover moved from everyone to the contacts could
 * stay on everyone's node (libtacky issue #194), our item held here naming
 * the contacts already, which is all libtacky then takes back. So where ours
 * is not known to stand for everyone, its place there is emptied when a
 * cover is published to the contacts, moved to them or removed.
 *
 * Since 1.5 libtacky says when the server keeps the old copy, and asks for
 * it again itself: the change is made, and who still sees the old cover is
 * said once (`oldCoverText`); a removal that leaves one is not done.
 */

/** The shared item's key a cover is published under. */
export const COVER_KEY = 'cover';

/** The node of the items anyone reads (sync-0.md §5). */
const OPEN_NODE = 'https://ns.another.im/shared/0/open';

/** The audience a cover goes to for a profile visibility ('' or anything unknown: presence, the old nodes' default). */
export function coverAudience(visibility: string): 'open' | 'presence' {
    return visibility === 'basic' || visibility === 'public' ? 'open' : 'presence';
}

/** Who still sees an old cover of ours the server keeps. */
function oldCoverText(audience: 'open' | 'presence'): string {
    return audience === 'open' ? t('Your old cover is still visible to everyone. It will be removed later.') : t('Your old cover is still visible to your contacts. It will be removed later.');
}

export class Covers extends Observable {
    #store: Store;
    /** "acc\njid" -> hash */
    #hash = new Map<string, string>();
    /** hash -> data URL, or '' while it is on its way */
    #bytes = new Map<string, string>();
    #visible = new Set<string>();
    #busy = '';
    #error = '';
    /** The change of ours on its way: the next waits for it (`#inTurn`). */
    #turn: Promise<unknown> = Promise.resolve();
    #encode: (file: Blob) => Promise<{ data: string; type: string; width: number; height: number }> = encodeCover;

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#hash, this.#bytes, this.#visible)) this.changed();
        });
        store.settings?.subscribe((k) => {
            if (k === PROFILE_STYLES) this.changed();
        });
        store.backend.on('shared', 'Update', (args) => {
            const a = args as { acc?: string; jid?: string; key?: string; item?: SharedItem; deleted?: boolean };
            if (!a.acc || !a.jid || a.key !== COVER_KEY) return;
            this.#take(a.acc, a.jid, a.deleted ? null : (a.item ?? null));
        });
        store.backend.on('shared', 'Blob', (args) => {
            const a = args as { acc?: string; hash?: string };
            if (!a.acc || !a.hash || this.#bytes.get(a.hash) === undefined || this.#bytes.get(a.hash)) return;
            this.#bytes.delete(a.hash);
            void this.#fetch(a.acc, a.hash);
        });
    }

    /** An item of `jid`'s (null: none) as its hash; its bytes asked for. */
    #take(acc: string, jid: string, item: SharedItem | null): void {
        const k = key(acc, roomOf(jid));
        const o = itemJson(item);
        const hash = o && isBlobHash(o.image) ? o.image : '';
        if ((this.#hash.get(k) ?? '') === hash) return;
        if (hash) {
            this.#hash.set(k, hash);
            void this.#fetch(acc, hash);
        } else this.#hash.delete(k);
        this.changed();
    }

    /** The cover of `jid` as `acc` sees it, as a URL an <img> or a background takes; '' while there is none. */
    url(acc: string, jid: string): string {
        if (!acc || !jid) return '';
        const bare = roomOf(jid);
        // "Show profile styles" off: no one's cover but our own, and none asked for.
        if (!showsDecorOf(this.#store.settings, acc, bare)) return '';
        const k = key(acc, bare);
        if (!this.#visible.has(k)) {
            this.#visible.add(k);
            sharedMarks(this.#store).show(acc, bare, 'cover');
            void this.#store.api.wire.shared.get<SharedItem>({ acc, jid: bare, key: COVER_KEY }).then(
                (item) => this.#take(acc, bare, item ?? null),
                () => this.#visible.delete(k),
            );
        }
        const hash = this.#hash.get(k);
        return hash ? (this.#bytes.get(hash) ?? '') : '';
    }

    /** Whether `jid` has a cover on record (its bytes may still be on their way). */
    has(acc: string, jid: string): boolean {
        if (!showsDecorOf(this.#store.settings, acc, jid)) return false;
        return !!this.#hash.get(key(acc, roomOf(jid)));
    }

    /** What our own cover's change is doing: 'publish' or 'remove' while on the wire, else ''. */
    get busy(): string {
        return this.#busy;
    }

    /** Why the last change of ours failed, '' when it did not. */
    get error(): string {
        return this.#error;
    }

    /** The audience our cover goes to now: the profile's visibility's (`coverAudience`). */
    async #audience(acc: string): Promise<'open' | 'presence'> {
        try {
            return coverAudience(String((await this.#store.api.wire.vcard.visibility<string>({ acc })) ?? ''));
        } catch {
            return 'presence';
        }
    }

    /** Tests swap the encoder (happy-dom has no canvas). */
    setEncoder(fn: ((file: Blob) => Promise<{ data: string; type: string; width: number; height: number }>) | null): void {
        this.#encode = fn ?? encodeCover;
    }

    /** Publish `image` (from `encodeCover`) as `acc`'s cover. */
    async publish(acc: string, image: { data: string; type: string; width: number; height: number }): Promise<boolean> {
        return this.#run('publish', async () => {
            const audience = await this.#audience(acc);
            const stood = await this.#stands(acc);
            const left = await this.#put(acc, audience, image.data, image.type, image.width, image.height);
            if (left) this.#store.ui.toast(oldCoverText(audience === 'open' ? 'presence' : 'open'), 8000);
            else if (audience === 'presence' && stood !== 'open') await this.#emptyOpen(acc).catch(() => this.#stillOpen());
        });
    }

    /** The audience our cover stands at as libtacky holds it, '' for none known. */
    async #stands(acc: string): Promise<string> {
        const item = await this.#store.api.wire.shared.get<SharedItem>({ acc, jid: acc, key: COVER_KEY });
        return item?.exists === false ? '' : (item?.audience ?? '');
    }

    /** Whatever an earlier version left of our cover on everyone's node taken away; nothing there is as good. */
    async #emptyOpen(acc: string): Promise<void> {
        try {
            await this.#store.api.wire.pubsub.retract({ acc, node: OPEN_NODE, id: COVER_KEY });
        } catch (err) {
            if (!(err instanceof BackendError) || err.condition !== 'item-not-found') throw err;
        }
    }

    #stillOpen(): void {
        this.#store.ui.toast(t('Your cover is still visible to everyone. Set it again.'), 8000);
    }

    /** The blob, then the item naming it; ours drawn at once, not on the server's echo. True when the old one can still be read where it was. */
    async #put(acc: string, audience: string, data: string, type: string, width: number, height: number): Promise<boolean> {
        const shared = this.#store.api.wire.shared;
        const blob = await shared.put_blob<SharedBlob>({ acc, audience, data, type });
        const hash = String(blob?.hash ?? '');
        if (!isBlobHash(hash)) throw new Error(t('Could not publish the picture'));
        const left = await publishShared(this.#store.api, { acc, key: COVER_KEY, audience, value: JSON.stringify({ image: hash, width, height }), blobs: [hash] });
        this.#bytes.set(hash, dataUrl(data));
        this.#hash.set(key(acc, acc), hash);
        return left;
    }

    /** Take `acc`'s cover away. */
    async remove(acc: string): Promise<boolean> {
        return this.#run('remove', async () => {
            // First: one left there would come back as our cover at the next start.
            const stood = await this.#stands(acc);
            if (stood !== 'open') await this.#emptyOpen(acc);
            try {
                await this.#store.api.wire.shared.retract({ acc, key: COVER_KEY });
            } catch (err) {
                // Ours gone all the same: an old copy is what the server kept (libtacky gives that no code of its own).
                const gone = !!stood && !(await this.#stands(acc).catch(() => stood));
                if (gone) this.#hash.delete(key(acc, acc));
                if (!gone && !oldCopyLeft(err)) throw err;
                throw new Error(oldCoverText(stood === 'presence' ? 'open' : 'presence'));
            }
            this.#hash.delete(key(acc, acc));
        });
    }

    /**
     * The profile's visibility changed to `visibility`: our cover, if any,
     * published again to the audience that gives (the bytes first), which
     * takes it from the old one. Nothing for a cover already there. One that
     * was to be hidden and still stands for everyone is said.
     */
    reaudience(acc: string, visibility: string): Promise<void> {
        return this.#inTurn(() => this.#move(acc, visibility));
    }

    async #move(acc: string, visibility: string): Promise<void> {
        const shared = this.#store.api.wire.shared;
        const audience = coverAudience(visibility);
        let shown = false;
        try {
            const item = await shared.get<SharedItem>({ acc, jid: acc, key: COVER_KEY });
            const o = itemJson(item);
            if (!o || !isBlobHash(o.image)) return;
            if (item.audience === audience) {
                if (audience === 'presence') await this.#emptyOpen(acc).catch(() => this.#stillOpen());
                return;
            }
            shown = item.audience === 'open';
            const blob = item.blobs?.find((b) => b.hash === o.image);
            const data = String((await shared.blob<string>({ acc, hash: o.image })) ?? '').replace(/\s+/g, '');
            if (!data) throw new Error('no bytes');
            let pic = { data, type: String(blob?.type ?? 'image/jpeg'), width: Number(o.width) || 0, height: Number(o.height) || 0 };
            // Past the blob cap (a cover of before 1.3): made smaller, as a new one is, or the server refuses it.
            if (base64Bytes(data) > AVATAR_MAX_BYTES) pic = await this.#encode(new Blob([fromBase64(data)], { type: pic.type }));
            const left = await this.#put(acc, audience, pic.data, pic.type, pic.width, pic.height);
            // For everyone now: that the contacts can read the old one too is nothing to say.
            if (left && audience === 'presence') this.#store.ui.toast(oldCoverText('open'), 8000);
        } catch {
            // Not moved (offline, a server refusing): the cover stays where it was until it is published again.
            if (shown) this.#stillOpen();
        }
    }

    /** A picture that could not be made into a cover: said, nothing sent. */
    unreadable(why: string): void {
        this.#error = why || t('Could not read that picture');
        this.changed();
    }

    /**
     * One change of ours after another: libtacky takes back the bytes no item
     * names at each publish, so of two at once one lost its bytes, or the
     * cover ended where the first change put it.
     */
    #inTurn<T>(call: () => Promise<T>): Promise<T> {
        const mine = this.#turn.then(call);
        this.#turn = mine.catch(() => undefined);
        return mine;
    }

    async #run(what: string, call: () => Promise<unknown>): Promise<boolean> {
        if (this.#busy) return false;
        this.#busy = what;
        this.#error = '';
        this.changed();
        try {
            await this.#inTurn(call);
            return true;
        } catch (err) {
            this.#error = errorText(err) || t('Could not publish the picture');
            return false;
        } finally {
            this.#busy = '';
            this.changed();
        }
    }

    async #fetch(acc: string, hash: string): Promise<void> {
        if (this.#bytes.has(hash)) return;
        this.#bytes.set(hash, '');
        try {
            const b64 = await this.#store.api.wire.shared.blob<string>({ acc, hash });
            const clean = typeof b64 === 'string' ? b64.replace(/\s+/g, '') : '';
            // None yet: '' stays until its <Blob>.
            if (!clean) return;
            this.#bytes.set(hash, dataUrl(clean));
        } catch {
            this.#bytes.delete(hash);
        }
        this.changed();
    }
}

function key(acc: string, jid: string): string {
    return `${acc.toLowerCase()}\n${jid.toLowerCase()}`;
}

export function covers(store: Store): Covers {
    return store.feature('covers', (s) => new Covers(s));
}
