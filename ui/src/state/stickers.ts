import type { Store } from './store.js';
import { withheldNow, withheldText } from './mux-rights.js';
import type { Sticker, StickerAdded, StickerPack, StickersCreateProgressEvent } from '../protocol/generated/api.js';
import { Observable, errorText } from './observable.js';
import { httpGet } from '../protocol/http.js';
import { photoOut, toClean } from './photo-out.js';
import { cleansPhotos } from './preferences.js';
import { stickerFromUrl, stickerNameOfUrl, stickerPicture } from './sticker-webp.js';
import { replyArgs, type MsgKey } from '../protocol/message-key.js';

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
 * <CreateProgress>`: `done` of `total` pictures uploaded,
 * `name` the pack's.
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
        // Once before the first upload and after each. An
        // event without an account is the one pack being made, when there
        // is just one.
        store.backend.on('stickers', 'CreateProgress', (raw) => {
            const args = raw as Partial<StickersCreateProgressEvent>;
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

    /**
     * Whether `url` is a picture one of the account's own packs names: the
     * reader's own, fetched as the reader's ask. null until that list is
     * read (the read is started). Never decided by a pack's id, which is
     * the publisher's word (a pack declaring a held pack's id would have
     * its own URLs loaded as the reader's).
     */
    ownsUrl(acc: string, url: string): boolean | null {
        const own = this.#packs.get(acc);
        if (!own) {
            if (acc) this.#read(acc);
            return null;
        }
        return own.some((p) => p.stickers.some((s) => s.url === url));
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

    /**
     * Send a sticker to a chat or room, and keep it among the recent ones;
     * answers the row's stamp. `replyTo` (a row's key) makes it a XEP-0461
     * reply to that row, as `messageSend` does words.
     */
    async send(acc: string, jid: string, packId: string, stickerId: string, replyTo: MsgKey = ''): Promise<number> {
        if (await withheldNow(this.#store, acc, jid, 'attach')) throw new Error(withheldText('attach'));
        this.#remember(acc, stickerId);
        return this.#store.api.wire.stickers.send({ acc, jid, pack_id: packId, sticker_id: stickerId, ...replyArgs(replyTo) });
    }

    /**
     * One picture at an https: URL into the account's own pack ("Save
     * sticker", "Add sticker from link"). A PNG or JPEG goes in as the
     * still WebP of at most 512 px a picked file is made (`stickerFromUrl`):
     * fetched here, converted, written where the backend can open it and
     * added from there (`stickers add -path`, which uploads it), named as
     * the link would have named it; anything else, or where that cannot be
     * done, is added by its link (`stickers add -url`) as before.
     */
    async add(acc: string, url: string): Promise<void> {
        const files = this.#store.backend.files;
        const pic = files ? await stickerFromUrl(url, files, (u, maxBytes) => httpGet(u, { acc, maxBytes })) : null;
        if (files && pic) {
            const path = await files.put(pic.name, pic.bytes);
            try {
                await this.#store.api.wire.stickers.add({ acc, path, name: stickerNameOfUrl(url) });
            } finally {
                await files.drop?.(path).catch(() => undefined);
            }
        } else {
            await this.#store.api.wire.stickers.add({ acc, url });
        }
        this.#read(acc);
    }

    /**
     * Pictures picked here into a held pack: each made a lossless WebP of
     * at most 512 px where it can be (`stickerPicture`, else kept as it
     * is), written where the backend can open it, and all of them added by one `stickers add_files -paths
     * -pack_id`, which uploads them in turn and republishes
     * the pack once, under a new id it answers as `pack_id`; the copies
     * dropped once it has answered. Answers the pack as it is then (null
     * when the list does not have it); a refusal is a `StickerAddError`.
     */
    async addFiles(acc: string, packId: string, pictures: readonly File[]): Promise<StickerPack | null> {
        const files = this.#store.backend.files;
        if (!files) throw new Error('This build cannot hand files to the backend.');
        const paths: string[] = [];
        let got: StickerAdded;
        try {
            for (const f of pictures) {
                const pic = await stickerPicture((await photoOut(f, toClean(f, cleansPhotos(this.#store.settings)))).file, files);
                paths.push(await files.put(pic.name, pic.bytes));
            }
            got = await this.#store.api.wire.stickers.add_files({ acc, paths, pack_id: packId });
        } catch (err) {
            throw new StickerAddError(packId, err);
        } finally {
            for (const p of paths) await files.drop?.(p).catch(() => undefined);
        }
        const answer = addAnswer(got);
        const packs = await this.#reread(acc);
        const id = answer.packId || packs.find((p) => answer.stickerIds.length && answer.stickerIds.every((sid) => p.stickers.some((st) => st.id === sid)))?.id;
        return packs.find((p) => p.id === (id || packId)) ?? null;
    }

    /**
     * One sticker out of a held pack (`stickers remove`), which
     * libtacky publishes again under a new id and answers; it refuses the
     * last sticker of a pack. Answers the pack under its new id, or null.
     */
    async removeSticker(acc: string, packId: string, stickerId: string): Promise<StickerPack | null> {
        const got = await this.#store.api.wire.stickers.remove({ acc, pack_id: packId, sticker_id: stickerId });
        const newId = typeof got === 'string' ? got : String(got?.pack_id ?? '');
        const packs = await this.#reread(acc);
        return packs.find((p) => p.id === (newId || packId)) ?? null;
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
     * made a WebP sticker as `addFiles` makes one, written where the
     * backend can open it, as an attachment sent from a
     * path is, handed to `stickers create_pack`, and the copies dropped
     * once it has answered -- libtacky uploads every picture before it
     * does, which for many pictures is minutes, so the request has no
     * clock of its own (`Backend.UNTIMED`) and the copies stay until
     * then. Answers the pack's id.
     */
    async createPack(acc: string, name: string, summary: string, pictures: readonly File[]): Promise<string> {
        const files = this.#store.backend.files;
        if (!files) throw new Error('This build cannot hand files to the backend.');
        const paths: string[] = [];
        this.#making.set(acc, null);
        this.changed();
        try {
            for (const f of pictures) {
                const pic = await stickerPicture((await photoOut(f, toClean(f, cleansPhotos(this.#store.settings)))).file, files);
                paths.push(await files.put(pic.name, pic.bytes));
            }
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

/** Pictures `addFiles` could not add: the pack's id, and why. */
export class StickerAddError extends Error {
    constructor(
        readonly packId: string,
        readonly why: unknown,
    ) {
        super(errorText(why));
        this.name = 'StickerAddError';
    }
}

/** What `stickers add_files` answered: a `StickerAdded` (every file's sticker id, and the pack's id after the add). */
function addAnswer(got: StickerAdded | null | undefined): { stickerIds: string[]; packId: string } {
    if (!got || typeof got !== 'object') return { stickerIds: [], packId: '' };
    return { stickerIds: Array.isArray(got.ids) ? got.ids.map(String) : [], packId: String(got.pack_id ?? '') };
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
