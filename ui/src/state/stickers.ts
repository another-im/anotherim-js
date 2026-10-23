import type { Store } from './store.js';
import type { Sticker, StickerPack } from '../protocol/generated/api.js';
import { Observable, errorText } from './observable.js';

/**
 * The setting that keeps an account's recently sent stickers, under
 * `sticker_recents.<acc>`: a JSON list of sticker ids (the file's hash,
 * which outlives a pack's id changing on `stickers add`), newest first.
 */
export const STICKER_RECENTS = 'sticker_recents';
/** How many the picker's clock tab keeps. */
export const RECENTS_MAX = 24;
/** What stickers create_pack takes at most. */
export const PACK_MAX_FILES = 120;

/**
 * Where a pack being made stands, from libtacky's `stickers
 * <CreateProgress>` (since 1.1.2): `done` of `total` pictures uploaded,
 * `name` the one the event is about.
 */
export interface CreateProgress {
    done: number;
    total: number;
    name: string;
}

/** A sticker together with the held pack it is sent from. */
export interface PackSticker {
    pack: StickerPack;
    sticker: Sticker;
}

/**
 * XEP-0449 sticker packs (libtacky's `stickers` module): the account's own,
 * which the composer's picker draws and sends from, and the server's public
 * catalogue the Stickers page lists. Each account's own list is read on
 * first use and again on `stickers <PacksChanged>`, here or from another
 * device; importing, making and removing go to libtacky, which answers with
 * that event. The catalogue is read once per account on first use and again
 * on a refresh (`refresh` true, which libtacky reads afresh). A read that
 * fails leaves the list empty and says why (`error`, `catalogueError`).
 */
export class Stickers extends Observable {
    #store: Store;
    #packs = new Map<string, StickerPack[]>();
    #errors = new Map<string, string>();
    #reading = new Set<string>();
    #catalogue = new Map<string, StickerPack[]>();
    #catalogueErrors = new Map<string, string>();
    #catalogueReading = new Set<string>();
    /** The accounts making a pack, each with its last progress (null before the first). */
    #making = new Map<string, CreateProgress | null>();

    constructor(store: Store) {
        super();
        this.#store = store;
        store.backend.on('stickers', 'PacksChanged', (args) => {
            const acc = String(args.acc ?? '');
            if (acc) this.#read(acc);
        });
        // Not in the generated api.ts of libtacky 1.1.1: subscribed to by
        // name, as every event is. An event without an account is the one
        // pack being made, when there is just one.
        store.backend.on('stickers', 'CreateProgress', (args) => {
            let acc = String(args.acc ?? '');
            if (!acc && this.#making.size === 1) acc = [...this.#making.keys()][0]!;
            if (!this.#making.has(acc)) return;
            const done = Number(args.done);
            const total = Number(args.total);
            this.#making.set(acc, {
                done: Number.isFinite(done) && done > 0 ? done : 0,
                total: Number.isFinite(total) && total > 0 ? total : 0,
                name: String(args.name ?? ''),
            });
            this.changed();
        });
        store.onConnected((acc) => {
            if (this.#packs.has(acc)) this.#read(acc);
        });
        store.settings.subscribe((key) => {
            if (key.startsWith(`${STICKER_RECENTS}.`)) this.changed();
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

    /**
     * Whether the account holds `pack`: by its own list once that is read
     * (an import or a removal since the pack was fetched shows at once),
     * else as libtacky marked it.
     */
    holds(acc: string, pack: Pick<StickerPack, 'id' | 'held'>): boolean {
        const own = this.#packs.get(acc);
        if (own) return own.some((p) => p.id === pack.id);
        if (acc) this.#read(acc);
        return !!pack.held;
    }

    /** The server's public packs; null until the first read is answered. */
    catalogue(acc: string): readonly StickerPack[] | null {
        const got = this.#catalogue.get(acc);
        if (got) return got;
        if (acc) this.#readCatalogue(acc, false);
        return null;
    }

    catalogueError(acc: string): string {
        return this.#catalogueErrors.get(acc) ?? '';
    }

    catalogueLoading(acc: string): boolean {
        return this.#catalogueReading.has(acc);
    }

    /** Read the catalogue again, past libtacky's copy. */
    refreshCatalogue(acc: string): void {
        this.#readCatalogue(acc, true);
    }

    /** The pack at a URI, for a look before it is added: neither kept nor published. */
    fetchPack(acc: string, uri: string): Promise<StickerPack> {
        return this.#store.api.wire.stickers.fetch_pack({ acc, uri });
    }

    /** Send a sticker to a chat or room, and keep it among the recent ones; answers the row's stamp. */
    send(acc: string, jid: string, packId: string, stickerId: string): Promise<number> {
        this.#remember(acc, stickerId);
        return this.#store.api.wire.stickers.send({ acc, jid, pack_id: packId, sticker_id: stickerId });
    }

    /** One picture at an https: URL into the account's own pack. */
    async add(acc: string, url: string): Promise<void> {
        await this.#store.api.wire.stickers.add({ acc, url });
        this.#read(acc);
    }

    /**
     * Pictures picked here into a held pack (`stickers add -path -pack_id`,
     * since 1.0.8), one at a time: each written where the backend can open
     * it, added, and its copy dropped once answered. Every add publishes
     * the pack again under a new id, which the next add names: libtacky
     * answers it as `pack_id` since 1.1.2, and before that the pack is found
     * again by the sticker it now holds. `onEach` is told after each one.
     * Answers the pack as it is at the end (null when it is not found);
     * a picture refused stops there, the error carrying the pack's id so
     * far (`StickerAddError`).
     */
    async addFiles(
        acc: string,
        packId: string,
        pictures: readonly File[],
        onEach?: (done: number, total: number) => void,
    ): Promise<StickerPack | null> {
        const files = this.#store.backend.files;
        if (!files) throw new Error('This build cannot hand files to the backend.');
        let id = packId;
        let done = 0;
        for (const f of pictures) {
            const name = f.name || 'sticker';
            let path = '';
            try {
                path = await files.put(name, new Uint8Array(await f.arrayBuffer()));
                const got: unknown = await this.#store.api.wire.stickers.add<unknown>({ acc, path, pack_id: id });
                const answer = addAnswer(got);
                id = answer.packId || (await this.#packHolding(acc, answer.stickerId))?.id || id;
            } catch (err) {
                // The ones already in are a pack under a new id: the list
                // read again, so the sheet can follow it there.
                if (done) await this.#reread(acc);
                throw new StickerAddError(name, id, err);
            } finally {
                if (path) await files.drop?.(path).catch(() => undefined);
            }
            onEach?.(++done, pictures.length);
        }
        const packs = await this.#reread(acc);
        return packs.find((p) => p.id === id) ?? null;
    }

    /**
     * One sticker out of a held pack (`stickers remove`, since 1.1.2: not in
     * the generated api.ts of 1.1.1, so asked by name), which libtacky
     * publishes again under a new id and answers; it refuses the last
     * sticker of a pack. Answers the pack under its new id, or null.
     */
    async removeSticker(acc: string, packId: string, stickerId: string): Promise<StickerPack | null> {
        const got: unknown = await this.#store.backend.request('stickers', 'remove', { acc, pack_id: packId, sticker_id: stickerId });
        const newId =
            typeof got === 'string' ? got : got && typeof got === 'object' ? String((got as Record<string, unknown>).pack_id ?? '') : '';
        const packs = await this.#reread(acc);
        if (newId) return packs.find((p) => p.id === newId) ?? null;
        // No id said: the pack that holds every other sticker it had.
        return packs.find((p) => p.id === packId) ?? null;
    }

    /** The account's own list read now, past a read under way; the list it answered. */
    async #reread(acc: string): Promise<readonly StickerPack[]> {
        try {
            const packs = await this.#store.api.wire.stickers.packs({ acc });
            const list = Array.isArray(packs) ? packs : [];
            this.#packs.set(acc, list);
            this.#errors.delete(acc);
            this.changed();
            return list;
        } catch {
            return this.#packs.get(acc) ?? [];
        }
    }

    async #packHolding(acc: string, stickerId: string): Promise<StickerPack | undefined> {
        if (!stickerId) return undefined;
        const packs = await this.#reread(acc);
        return packs.find((p) => p.stickers.some((st) => st.id === stickerId));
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

    /** Whether this build can hand libtacky files (`create_pack` needs paths). */
    canCreate(): boolean {
        return !!this.#store.backend.files;
    }

    /** Whether the account is making a pack (`createPack` not answered yet). */
    creating(acc: string): boolean {
        return this.#making.has(acc);
    }

    /** How far the pack being made has got; null before libtacky has said, or when none is. */
    createProgress(acc: string): CreateProgress | null {
        return this.#making.get(acc) ?? null;
    }

    /**
     * A pack of the account's own made from pictures picked here: each
     * written where the backend can open it, as an attachment sent from a
     * path is, handed to `stickers create_pack`, and the copies dropped
     * once it has answered -- libtacky uploads every picture before it
     * does, which for many pictures is minutes, so the request has no
     * clock of its own (`Backend.UNTIMED`, #39) and the copies stay until
     * then. Answers the pack's id.
     */
    async createPack(acc: string, name: string, summary: string, pictures: readonly File[]): Promise<string> {
        const files = this.#store.backend.files;
        if (!files) throw new Error('This build cannot hand files to the backend.');
        const paths: string[] = [];
        this.#making.set(acc, null);
        this.changed();
        try {
            for (const f of pictures) paths.push(await files.put(f.name || 'sticker', new Uint8Array(await f.arrayBuffer())));
            const id = await this.#store.api.wire.stickers.create_pack({
                acc,
                name,
                ...(summary ? { summary } : {}),
                files: paths.map((path) => ({ path })),
            });
            this.#read(acc);
            return id;
        } finally {
            this.#making.delete(acc);
            this.changed();
            for (const p of paths) await files.drop?.(p).catch(() => undefined);
        }
    }

    /**
     * The stickers sent last from this account that it still holds, newest
     * first, each with the pack it is sent from. Read from the setting on
     * first use.
     */
    recents(acc: string): PackSticker[] {
        const key = recentsKey(acc);
        if (!this.#store.settings.has(key)) void this.#store.settings.read(key).catch(() => '');
        const out: PackSticker[] = [];
        for (const id of this.#recentIds(acc)) {
            for (const pack of this.packs(acc)) {
                const sticker = pack.stickers.find((s) => s.id === id);
                if (sticker) {
                    out.push({ pack, sticker });
                    break;
                }
            }
        }
        return out;
    }

    #recentIds(acc: string): string[] {
        try {
            const got: unknown = JSON.parse(this.#store.settings.get(recentsKey(acc), '[]'));
            return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string') : [];
        } catch {
            return [];
        }
    }

    #remember(acc: string, stickerId: string): void {
        const ids = [stickerId, ...this.#recentIds(acc).filter((id) => id !== stickerId)].slice(0, RECENTS_MAX);
        this.#store.settings.set(recentsKey(acc), JSON.stringify(ids));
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

    #readCatalogue(acc: string, refresh: boolean): void {
        if (this.#catalogueReading.has(acc)) return;
        this.#catalogueReading.add(acc);
        this.changed();
        this.#store.api.wire.stickers.catalogue({ acc, ...(refresh ? { refresh } : {}) }).then(
            (packs) => {
                this.#catalogueReading.delete(acc);
                this.#catalogue.set(acc, Array.isArray(packs) ? packs : []);
                this.#catalogueErrors.delete(acc);
                this.changed();
            },
            (err: unknown) => {
                this.#catalogueReading.delete(acc);
                this.#catalogue.set(acc, []);
                this.#catalogueErrors.set(acc, errorText(err));
                this.changed();
            },
        );
    }
}

/** A picture `addFiles` could not add: which, the pack's id by then, and why. */
export class StickerAddError extends Error {
    constructor(
        readonly file: string,
        readonly packId: string,
        readonly why: unknown,
    ) {
        super(errorText(why));
        this.name = 'StickerAddError';
    }
}

/**
 * What `stickers add` answered: the sticker's id (a string through 1.1.1),
 * or since 1.1.2 an object that also names the pack's new id.
 */
function addAnswer(got: unknown): { stickerId: string; packId: string } {
    if (typeof got === 'string') return { stickerId: got, packId: '' };
    if (got && typeof got === 'object') {
        const o = got as Record<string, unknown>;
        return { stickerId: String(o.sticker_id ?? o.id ?? ''), packId: String(o.pack_id ?? '') };
    }
    return { stickerId: '', packId: '' };
}

function recentsKey(acc: string): string {
    return `${STICKER_RECENTS}.${acc}`;
}

/** Whether a sticker's name or one of its suggestions holds `query`, case aside (Gajim's search); an empty query holds every one. */
export function matchesSticker(s: Sticker, query: string): boolean {
    const q = query.trim().toLocaleLowerCase();
    if (!q) return true;
    return [s.name ?? '', ...(s.suggest ?? [])].some((w) => w.toLocaleLowerCase().includes(q));
}

export function stickers(store: Store): Stickers {
    return store.feature('stickers', (s) => new Stickers(s));
}
