import type { Store } from './store.js';
import type { StickerPack } from '../protocol/generated/api.js';
import { Observable, errorText } from './observable.js';

/**
 * XEP-0449 sticker packs, the account's own (libtacky's `stickers` module):
 * what the composer's sticker picker draws and sends from. Each account's
 * list is read on first use and read again on `stickers <PacksChanged>`,
 * here or from another device; adding, importing and removing go to
 * libtacky, which answers with that event. A read that fails leaves the
 * list empty and says why (`error`), as a backend without the module does.
 */
export class Stickers extends Observable {
    #store: Store;
    #packs = new Map<string, StickerPack[]>();
    #errors = new Map<string, string>();
    #reading = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('stickers', 'PacksChanged', (args) => {
            const acc = String(args.acc ?? '');
            if (acc) this.#read(acc);
        });
        store.onConnected((acc) => {
            if (this.#packs.has(acc)) this.#read(acc);
        });
    }

    /** The account's packs in import order; [] until read. */
    packs(acc: string): readonly StickerPack[] {
        const got = this.#packs.get(acc);
        if (got) return got;
        if (acc) this.#read(acc);
        return [];
    }

    /** Why the last read failed, or "". */
    error(acc: string): string {
        return this.#errors.get(acc) ?? '';
    }

    /** Send a sticker to a chat or room; answers the message's id. */
    send(acc: string, jid: string, packId: string, stickerId: string): Promise<string> {
        return this.#store.api.wire.stickers.send({ acc, jid, pack_id: packId, sticker_id: stickerId });
    }

    /** One picture at an https: URL into the account's own pack. */
    async add(acc: string, url: string): Promise<void> {
        await this.#store.api.wire.stickers.add({ acc, url });
        this.#read(acc);
    }

    /** A pack by its xmpp: or https: URI. */
    async importPack(acc: string, uri: string): Promise<void> {
        await this.#store.api.wire.stickers.import_pack({ acc, uri });
        this.#read(acc);
    }

    async removePack(acc: string, id: string): Promise<void> {
        await this.#store.api.wire.stickers.remove_pack({ acc, id });
        this.#read(acc);
    }

    #read(acc: string): void {
        if (this.#reading.has(acc)) return;
        this.#reading.add(acc);
        this.#store.api.wire.stickers.packs({ acc }).then(
            (packs) => {
                this.#reading.delete(acc);
                this.#packs.set(acc, Array.isArray(packs) ? packs : []);
                this.#errors.delete(acc);
                this.changed();
            },
            (err: unknown) => {
                this.#reading.delete(acc);
                this.#packs.set(acc, []);
                this.#errors.set(acc, errorText(err));
                this.changed();
            },
        );
    }
}

export function stickers(store: Store): Stickers {
    return store.feature('stickers', (s) => new Stickers(s));
}
