import { t } from '../i18n/index.js';
import { roomOf } from '../protocol/model.js';
import { dataUrl } from './avatars.js';
import { Observable, errorText } from './observable.js';
import type { Store } from './store.js';
import { dropAccount, onAccountRemoved } from './per-account.js';

/**
 * Profile covers (the user, 2026-11-23): the wide picture behind a person's
 * avatar and name, published over PEP as the avatar is
 * (https://ns.another.im/cover/0, libtacky's module `cover` since 1.3.0;
 * round-notes/b7/COVER-API.md). Drawn on the drawer's head (views/drawer.ts)
 * and on a profile's head (contact-info.ts); with none, the account's
 * XEP-0392 colour stands in, which is the views'.
 *
 * As the avatars (state/avatars.ts): the hashes arrive as `cover <Update>`,
 * and the first `url` of a JID marks it `visible`, which makes libtacky
 * fetch it and re-emit its <Update> from its cache; the bytes are asked once
 * per hash (`cover data`) and kept as a `data:` URL. A mark is never
 * withdrawn: it only keeps that JID's cover current.
 *
 * Our own: `publish` (bytes the host made to fit, `encodeCover`) and
 * `remove`; libtacky tells the new hash by <Update> once the server took it.
 */
export class Covers extends Observable {
    #store: Store;
    /** "acc\njid" -> hash */
    #hash = new Map<string, string>();
    /** hash -> data URL, or '' while it is on its way */
    #bytes = new Map<string, string>();
    #visible = new Set<string>();
    #busy = '';
    #error = '';

    constructor(store: Store) {
        super();
        this.#store = store;
        onAccountRemoved(store.backend, (acc) => {
            if (dropAccount(acc, this.#hash, this.#bytes, this.#visible)) this.changed();
        });
        store.backend.on('cover', 'Update', (args) => {
            const a = args as { acc?: string; jid?: string; hash?: string };
            if (!a.jid) return;
            const k = key(a.acc ?? '', a.jid);
            if (a.hash) {
                this.#hash.set(k, a.hash);
                void this.#fetch(a.acc ?? '', a.hash);
            } else this.#hash.delete(k);
            this.changed();
        });
    }

    /** The cover of `jid` as `acc` sees it, as a URL an <img> or a background takes; '' while there is none. */
    url(acc: string, jid: string): string {
        if (!acc || !jid) return '';
        const bare = roomOf(jid);
        const k = key(acc, bare);
        if (!this.#visible.has(k)) {
            this.#visible.add(k);
            try {
                this.#store.api.wire.cover.visible({ acc, jid: bare });
            } catch {
                // No backend to tell (a page going away): drawn without.
                this.#visible.delete(k);
            }
        }
        const hash = this.#hash.get(k);
        return hash ? (this.#bytes.get(hash) ?? '') : '';
    }

    /** Whether `jid` has a cover on record (its bytes may still be on their way). */
    has(acc: string, jid: string): boolean {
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

    /** Publish `image` (from `encodeCover`) as `acc`'s cover. */
    async publish(acc: string, image: { data: string; type: string; width: number; height: number }): Promise<boolean> {
        return this.#run('publish', () => this.#store.api.wire.cover.publish({ acc, ...image }));
    }

    /** Take `acc`'s cover away (an empty metadata). */
    async remove(acc: string): Promise<boolean> {
        return this.#run('remove', () => this.#store.api.wire.cover.disable({ acc }));
    }

    /** A picture that could not be made into a cover: said, nothing sent. */
    unreadable(why: string): void {
        this.#error = why || t('Could not read that picture');
        this.changed();
    }

    async #run(what: string, call: () => Promise<unknown>): Promise<boolean> {
        if (this.#busy) return false;
        this.#busy = what;
        this.#error = '';
        this.changed();
        try {
            await call();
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
            const b64 = await this.#store.api.wire.cover.data({ acc, hash });
            const clean = typeof b64 === 'string' ? b64.replace(/\s+/g, '') : '';
            if (clean) this.#bytes.set(hash, dataUrl(clean));
            else this.#bytes.delete(hash);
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
