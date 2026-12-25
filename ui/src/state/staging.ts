import type { TackyApi } from '../protocol/api.js';
import { rawReason, refusedAs } from './reason.js';
import type { WireThumb } from '../protocol/thumbs.js';
import { writeFile, type TransportFiles } from '../protocol/transport.js';
import { heldOf, type HeldFile } from './held-file.js';
import { photoOut, toClean } from './photo-out.js';
import { ClearBeforeSend, savedUpload, sha256Base64, uploadOnly } from './uploads.js';
import { errorText } from './observable.js';
import { Batcher, type Schedule } from './batch.js';
import { wireBool } from '../protocol/coerce.js';

/**
 * The files of a composer's tray put up the moment they land there, as
 * anotherim-swift does (its ComposerTray and `AttachmentService.stage`): a
 * pick from the gallery, the camera or the files, a drop, a paste or a
 * share starts the file's upload a few seconds later (`StagingDeps.wait`: a
 * wrong pick taken out leaves nothing), its progress on its tile, and no
 * message goes before Send.
 *
 * Only encrypted, though (issue #259): a file goes up ahead of Send only
 * while libtacky says the chat's file would go up encrypted (`message
 * upload_encrypt`, asked when it is staged and again just before the
 * upload). A file of a chat in the clear is not put up before Send: it
 * waits for Send and for the question Send may ask ("Send unencrypted?",
 * state/plain-room-files.ts), and a Cancel there has put nothing on the
 * server. Its tile has no ring; its row's upload starts at Send. Send takes what went up (`take`): a file done
 * goes out by its url at once, one still going is the chat's pending row
 * until it is up and then goes. The cross on a tile stops the upload and
 * forgets it; what reached the server stays there (XEP-0363 has no
 * delete), and its url is simply never sent.
 *
 * Two ways up, as a send has them: where the backend uploads itself
 * (`Transport.hostUploads`, the shells) the file is kept where the backend
 * can read it and `message upload_file` puts it up as `send_file -path`
 * would, encrypted under the chat's rules by the backend; in a browser the
 * page's own slot-encrypt-PUT (`uploadOnly`). A chat whose file goes
 * another way at Send -- straight to the contact's device, through
 * Telegram's secret chat, Matrix or mail -- is refused by `upload_file`,
 * and such a file waits for Send as before; so does every file on a
 * backend without `upload_file`, and one whose upload failed and was not
 * tried again (Send uploads it then, as it always did).
 *
 * A url put up encrypted is sent only into a chat that still encrypts, a
 * plain one only into a chat that still does not (`message
 * upload_encrypt`, asked at Send): the chat's encryption may have been
 * turned on or off while the file waited.
 */

/** Where one tile's upload stands, for the composer. */
export interface StageView {
    state: 'uploading' | 'done' | 'failed';
    loaded: number;
    total: number;
    /** The reason, when it failed: the tile's retry says it. */
    error: string;
}

/** What went up for a file, for its send. */
export interface StagedShare {
    url: string;
    /** The plaintext's SHA-256, base64, as `send_file -hash` takes it. */
    hash: string;
    mime: string;
    /** It went up encrypted: `url` is an `aesgcm://` one. */
    encrypt: boolean;
    thumb: WireThumb | null;
    durationMs: number;
    /** The bytes that went up, where the page made the PUT: the row is drawn from them. */
    sent?: Blob | ArrayBuffer;
    /** Where the backend read it from, where it uploaded: the row names it. */
    path?: string;
    /** `path` is held in the outbox until the send's row names it (`Outbox.keeping`). */
    kept?: boolean;
    /** What went up of the tray's file (state/photo-out.ts): its size, and itself where the page has it. */
    size?: number;
    file?: File;
    /** It went up as a photo does with "Clean photo metadata" on. */
    clean?: boolean;
}

export interface StagingDeps {
    api: TackyApi;
    /** The backend's files where it uploads itself, else null (the page uploads). */
    files: () => TransportFiles | null;
    /** Hold a copy just being kept from the outbox's trim (`Outbox.keeping`), and let it go. */
    keeping: (path: Promise<string>) => Promise<string>;
    release: (path: string) => void;
    /** A share the shell holds, moved where the backend reads it. */
    adopt: (held: HeldFile, name: string, clean: boolean) => Promise<string>;
    /** Whether the file goes without what is written in it, as it stands now (`toClean`); absent, as the setting's default. */
    clean?: (file: File) => boolean;
    /** The thumbnail and length of a file the backend uploads (`shareExtras`). */
    extras: (file: File) => Promise<{ thumb: WireThumb | null; durationMs: number }>;
    /** The chat goes through a gateway (`UploadHooks.gateway`). */
    gateway: (acc: string, chat: string) => boolean;
    /** The chat is Saved messages: its files go to the upload service (`savedUpload`, #192). */
    saved?: (acc: string, chat: string) => boolean;
    /** The account is not connected. */
    offline?: (acc: string) => boolean;
    /** Whether files of the chat may go up at all: none for a secret chat. */
    allowed: (acc: string, chat: string) => boolean;
    /**
     * Why the file cannot go up for the chat at all, known before anything
     * moves (over the server's advertised limit, `UploadLimits`): its tile
     * fails with these words at once. '' when it can.
     */
    refusal?: (acc: string, chat: string, file: File) => string;
    onChange: (views: Record<string, StageView>) => void;
    /** What became of a tray's file: its share once it is up, null where it is not put up ahead (state/draft-files.ts). */
    onStaged?: (id: string, share: StagedShare | null) => void;
    /** How long a file lies in the tray before it goes up, ms: one picked by mistake and taken out leaves nothing. */
    wait?: () => number;
    schedule?: Schedule;
}

/** A file Send took (`Staging.take`): what went up, or will. */
export interface Staged {
    /** What went up, once it has, and only while it still fits the chat; null otherwise. */
    ready(): Promise<StagedShare | null>;
    /** Progress, from now on, for the row Send drew. */
    follow(fn: (loaded: number, total: number) => void): void;
    /** Stop it: the row's cross. */
    cancel(): void;
    /** Not sent after all: its copy goes, its url is never sent. */
    drop(): void;
    /** Sent: its copy is the row's now (the caller lets the outbox's hold go). */
    sent(): void;
    /** Why its upload failed, once it has; '' otherwise (refused for the chat, dropped, or not failed). */
    error(): string;
}

class Entry implements Staged {
    view: StageView;
    /** The backend's number for it (`upload_file -id`), negative; 0 before it starts. */
    wire = 0;
    abort: AbortController | null = null;
    path = '';
    kept = false;
    done: Promise<StagedShare | null> = Promise.resolve(null);
    share: StagedShare | null = null;
    /** The upload was refused for this chat, or would have gone in the clear: Send sends the file as before. */
    off = false;
    /** A tray's file put up ahead of Send (`stage`): encrypted or not at all. */
    early = false;
    dropped = false;
    /** Whether it goes up cleaned (`StagingDeps.clean`), once it goes. */
    clean: boolean | null = null;
    taken = false;
    /** It lies in the tray still (`StagingDeps.wait`): called, it is not put up at all. */
    waits: (() => void) | null = null;
    follower: ((loaded: number, total: number) => void) | null = null;

    constructor(
        readonly owner: Staging,
        readonly id: string,
        readonly acc: string,
        readonly chat: string,
        readonly file: File,
    ) {
        this.view = { state: 'uploading', loaded: 0, total: file.size, error: '' };
    }

    async ready(): Promise<StagedShare | null> {
        const share = await this.done;
        if (!share || this.dropped) return null;
        return (await this.owner.fits(this, share)) ? share : null;
    }

    follow(fn: (loaded: number, total: number) => void): void {
        this.follower = fn;
        fn(this.view.loaded, this.view.total);
    }

    cancel(): void {
        this.owner.stop(this);
    }

    drop(): void {
        this.owner.stop(this);
    }

    sent(): void {
        this.path = '';
    }

    error(): string {
        return this.view.state === 'failed' ? this.view.error : '';
    }
}

/**
 * The largest file whose hash the page reads it whole for, where the
 * backend's `file upload` put it up and gave none (`savedUpload`):
 * a bigger one goes without its hash rather than into the page's memory.
 */
const HASH_MAX = 64 * 1024 * 1024;

/** A refusal of `upload_file` for the chat's route, or a backend that has none. */
function refusedRoute(err: unknown): boolean {
    return refusedAs(err, { code: /^MESSAGE UPLOAD_FILE ROUTE$/, text: /UPLOAD_FILE ROUTE|upload_file: the file goes as|unknown method|no such method|not a method/i });
}

function cancelled(err: unknown): boolean {
    return (err instanceof Error && err.name === 'AbortError') || rawReason(err) === 'cancelled';
}

export class Staging {
    #deps: StagingDeps;
    #byId = new Map<string, Entry>();
    #byFile = new WeakMap<File, Entry>();
    #byWire = new Map<number, Entry>();
    #views: Record<string, StageView> = {};
    #seq = 0;
    #nows = 0;
    /** Whether the backend has `message upload_encrypt` (and so `upload_file`), asked once. */
    #supported: Promise<boolean> | null = null;
    #ticks: Batcher<string, { loaded: number; total: number }>;

    constructor(deps: StagingDeps) {
        this.#deps = deps;
        this.#ticks = new Batcher((batch) => {
            for (const [id, p] of batch) {
                const e = this.#byId.get(id);
                if (e && e.view.state === 'uploading') this.#set(e, { ...e.view, loaded: p.loaded, total: p.total || e.view.total });
            }
        }, deps.schedule);
    }

    get views(): Record<string, StageView> {
        return this.#views;
    }

    /** Put a file just queued over the composer up now; `id` is its tile's. */
    stage(acc: string, chat: string, id: string, file: File, wait = this.#deps.wait?.() ?? 0): void {
        if (!acc || !chat || this.#byId.has(id) || !file.size || !this.#deps.allowed(acc, chat)) return;
        const e = new Entry(this, id, acc, chat, file);
        e.early = true;
        this.#byId.set(id, e);
        this.#byFile.set(file, e);
        const why = this.#deps.refusal?.(acc, chat, file) ?? '';
        if (why) {
            // Nothing copied, nothing asked: failed with the reason, and
            // Send gives its row the same words (`Store.#route`).
            e.done = Promise.resolve(null);
            this.#set(e, { ...e.view, state: 'failed', error: why });
            return;
        }
        // Its ring once it is known to go up encrypted (`#run`).
        if (!wait) {
            e.done = this.#run(e);
            return;
        }
        e.done = new Promise((done) => {
            const timer = setTimeout(() => {
                e.waits = null;
                done(this.#run(e));
            }, wait);
            e.waits = () => {
                clearTimeout(timer);
                e.waits = null;
                done(null);
            };
        });
    }

    /**
     * A file put up now for a send that is already on its way, with no tile
     * (Send's own, `Store.#sendByPath` for Saved messages, issue #192): what
     * `stage` and `take` give together, its progress told to `follow` alone.
     * Null where a file is not put up ahead: in a browser (the page uploads
     * at Send), a secret chat, a file of no bytes.
     */
    now(acc: string, chat: string, file: File): Staged | null {
        if (!acc || !chat || !file.size || !this.#deps.files() || !this.#deps.allowed(acc, chat)) return null;
        const e = new Entry(this, `now-${++this.#nows}`, acc, chat, file);
        e.taken = true;
        e.done = this.#run(e);
        return e;
    }

    /** A file that is up already, put there by another device (state/draft-files.ts): Send's as one that went up from the tray. */
    ready(acc: string, chat: string, file: File, share: StagedShare): void {
        const e = new Entry(this, `ready-${++this.#nows}`, acc, chat, file);
        e.share = share;
        e.done = Promise.resolve(share);
        this.#byFile.set(file, e);
    }

    /** The tile's cross: its upload stopped, its copy gone, its url never sent. */
    unstage(id: string): void {
        const e = this.#byId.get(id);
        if (e) this.stop(e);
    }

    /** A failed tile's retry: up again from the start. */
    retry(id: string): void {
        const e = this.#byId.get(id);
        if (!e || e.view.state !== 'failed') return;
        this.stop(e);
        this.stage(e.acc, e.chat, id, e.file, 0);
    }

    /**
     * Send's hold on a file of the tray: its tile goes, and what went up (or
     * is going) is the caller's. Null for a file never staged, or one whose
     * chat or backend sends it another way (it is sent as before).
     */
    take(file: File): Staged | null {
        const e = this.#byFile.get(file);
        if (!e || e.dropped || e.taken) return null;
        e.taken = true;
        this.#forget(e);
        if (e.waits) {
            e.waits();
            return null;
        }
        if (e.off) {
            this.#cleanup(e);
            return null;
        }
        // The setting changed since it went up: the other way now, unless there was nothing in it.
        if (e.clean !== null && e.clean !== this.#clean(file) && !(e.clean && e.share?.file === file)) {
            this.stop(e);
            return null;
        }
        return e;
    }

    /** A `file <Update>`; true when it was one of these uploads (its progress is told here). */
    progress(args: Record<string, unknown>): boolean {
        const id = Number(args.id ?? 0);
        const e = id < 0 ? this.#byWire.get(id) : undefined;
        if (!e) return id < 0 && String(args.direction ?? '') === 'upload';
        const loaded = Number(args.loaded) || 0;
        const total = Number(args.total) || 0;
        this.#tick(e, loaded, total);
        return true;
    }

    /** Whether the share still fits the chat's encryption: asked again now. */
    async fits(e: Entry, share: StagedShare): Promise<boolean> {
        try {
            const now = await this.#deps.api.messageUploadEncrypt(e.acc, e.chat);
            return wireBool(now) === share.encrypt;
        } catch {
            return false;
        }
    }

    stop(e: Entry): void {
        if (e.dropped) return;
        e.dropped = true;
        e.waits?.();
        this.#forget(e);
        e.abort?.abort();
        if (e.wire && !e.share) this.#deps.api.wire.file.cancel({ acc: e.acc, id: e.wire });
        void e.done.then(() => this.#cleanup(e));
    }

    #tick(e: Entry, loaded: number, total: number): void {
        e.follower?.(loaded, total || e.view.total);
        if (!e.taken) this.#ticks.add(e.id, { loaded, total });
    }

    #clean(file: File): boolean {
        return this.#deps.clean ? this.#deps.clean(file) : toClean(file, true);
    }

    async #run(e: Entry): Promise<StagedShare | null> {
        e.clean = this.#clean(e.file);
        try {
            // Offline no server is asked: it waits for Send, whose row waits for the connection.
            if ((e.early && this.#deps.offline?.(e.acc)) || !(await (e.early ? this.#sealed(e) : this.#able(e)))) {
                e.off = true;
                this.#forgetView(e);
                if (!e.taken && !e.dropped) this.#deps.onStaged?.(e.id, null);
                return null;
            }
            if (e.dropped) return null;
            if (e.early) this.#set(e, e.view);
            const share = this.#deps.files() ? await this.#byBackend(e) : await this.#byPage(e);
            if (e.dropped) return share;
            e.share = share;
            this.#ticks.delete(e.id);
            e.follower?.(e.view.total, e.view.total);
            if (!e.taken) {
                this.#set(e, { ...e.view, state: 'done', loaded: e.view.total });
                this.#deps.onStaged?.(e.id, share);
            }
            return share;
        } catch (err) {
            this.#ticks.delete(e.id);
            if (e.dropped || cancelled(err)) return null;
            // UPLOAD_CLEAR: libtacky's own refusal of an early upload whose chat turned to the clear
            // between our question and its upload (issue #259).
            // The connection lost on the way: likewise.
            if ((e.early && this.#deps.offline?.(e.acc)) || refusedRoute(err) || err instanceof ClearBeforeSend || refusedAs(err, { code: /^TACKY MESSAGE UPLOAD_CLEAR$/, text: /UPLOAD_CLEAR/ })) {
                e.off = true;
                this.#forgetView(e);
                this.#cleanup(e);
                if (!e.taken) this.#deps.onStaged?.(e.id, null);
                return null;
            }
            this.#cleanup(e);
            // A tile's, or only the entry's once Send took it (`Staged.error`).
            this.#set(e, { ...e.view, state: 'failed', error: errorText(err) || 'upload failed' });
            return null;
        } finally {
            if (e.wire) this.#byWire.delete(e.wire);
        }
    }

    /** Whether the backend can put a file up ahead of Send, asked once with this chat. */
    #able(e: Entry): Promise<boolean> {
        this.#supported ??= this.#deps.api.messageUploadEncrypt(e.acc, e.chat).then(
            () => true,
            (err: unknown) => {
                // Asked again next time unless the backend has no such call.
                if (!refusedRoute(err)) this.#supported = null;
                return false;
            },
        );
        return this.#supported;
    }

    /**
     * Whether a tray's file may go up now, ahead of Send: only where it goes
     * up encrypted (issue #259). No answer is a no: it waits for Send.
     */
    async #sealed(e: Entry): Promise<boolean> {
        if (!(await this.#able(e))) return false;
        try {
            return wireBool(await this.#deps.api.messageUploadEncrypt(e.acc, e.chat));
        } catch {
            return false;
        }
    }

    /** The backend uploads it, from a path of its own (the shells). */
    async #byBackend(e: Entry): Promise<StagedShare> {
        const files = this.#deps.files()!;
        const name = e.file.name || 'file';
        const held = heldOf(e.file);
        const { file } = await photoOut(e.file, e.clean!);
        if (e.dropped) throw new DOMException('dropped', 'AbortError');
        e.kept = !!held || !!files.keep;
        // Held from the outbox's trim until the send's row names it, as a send's copy is.
        const path = held
            ? await this.#deps.keeping(this.#deps.adopt(held, name, e.clean!))
            : files.keep
              ? await this.#deps.keeping(writeFile(files, 'outbox', name, file))
              : await writeFile(files, 'xfer', name, file);
        e.path = path;
        if (e.dropped) throw new DOMException('dropped', 'AbortError');
        // Asked again after the copy, which may have taken a while: the
        // chat's files may go in the clear by now. libtacky's `upload_file`
        // decides again itself; it has no way to be held to encrypted.
        if (e.early && !this.#deps.saved?.(e.acc, e.chat) && !(await this.#sealed(e))) throw new ClearBeforeSend();
        if (e.dropped) throw new DOMException('dropped', 'AbortError');
        e.wire = -(Date.now() * 100 + (++this.#seq % 100));
        this.#byWire.set(e.wire, e);
        const extras = held
            ? Promise.resolve({ thumb: held.thumb ?? null, durationMs: held.durationMs })
            : this.#deps.extras(file).catch(() => ({ thumb: null, durationMs: 0 }));
        // Saved messages': the upload service, never libtacky's personal upload (#192).
        const up = !!this.#deps.saved?.(e.acc, e.chat)
            ? await this.#savedUpload(e, path, held ? null : file)
            : await this.#deps.api.messageUploadFile(e.acc, e.chat, path, e.file.name, e.wire, e.early);
        const { thumb, durationMs } = await extras;
        return {
            url: String(up.url ?? ''),
            hash: String(up.hash ?? ''),
            encrypt: wireBool(up.encrypt),
            mime: e.file.type || 'application/octet-stream',
            thumb,
            durationMs,
            path,
            kept: e.kept,
            clean: e.clean!,
            size: held ? held.size : file.size,
            ...(held ? {} : { file }),
        };
    }

    /** `upload_file`'s answer for Saved messages: `savedUpload`, the hash read here (none for a shell's file, or a big one). */
    async #savedUpload(e: Entry, path: string, file: File | null): Promise<{ url: string; encrypt: boolean; hash: string }> {
        // Ahead of Send only encrypted: `file upload -encrypt 1`, held to it.
        const { url, encrypt } = await savedUpload(this.#deps.api, e.acc, e.chat, path, e.file.name, e.wire, e.early);
        return { url, encrypt, hash: !file || file.size > HASH_MAX ? '' : await sha256Base64(await file.arrayBuffer()) };
    }

    /** The page uploads it (a browser): its own slot, cipher and PUT. */
    async #byPage(e: Entry): Promise<StagedShare> {
        if (heldOf(e.file)) throw new Error('this file cannot be sent from here');
        e.abort = new AbortController();
        const { file } = await photoOut(e.file, e.clean!);
        const up = await uploadOnly(this.#deps.api, e.acc, e.chat, file, {
            gateway: this.#deps.gateway(e.acc, e.chat),
            saved: !!this.#deps.saved?.(e.acc, e.chat),
            // Into a slot that encrypts alone: the slot says, no guess (issue #259).
            sealedOnly: e.early,
            signal: e.abort.signal,
            onProgress: ({ loaded, total }) => this.#tick(e, loaded, total),
        });
        return {
            url: up.url,
            hash: up.hash,
            encrypt: up.url.startsWith('aesgcm:'),
            mime: up.mime,
            thumb: up.thumb,
            durationMs: up.durationMs,
            sent: up.sent,
            clean: e.clean!,
            size: file.size,
            file,
        };
    }

    /** Its copy where the backend read it, unless a send's row names it now. */
    #cleanup(e: Entry): void {
        if (!e.path) return;
        const path = e.path;
        e.path = '';
        if (e.kept) this.#deps.release(path);
        // A share the shell holds keeps where it was moved: a second send of it goes from there.
        if (!heldOf(e.file)) void this.#deps.files()?.drop?.(path).catch(() => undefined);
    }

    #forget(e: Entry): void {
        if (this.#byId.get(e.id) === e) this.#byId.delete(e.id);
        this.#ticks.delete(e.id);
        this.#forgetView(e);
    }

    #forgetView(e: Entry): void {
        // A tile tried again is another entry under the same id: its view is not this one's.
        const current = this.#byId.get(e.id);
        if ((current && current !== e) || !(e.id in this.#views)) return;
        const { [e.id]: _gone, ...rest } = this.#views;
        this.#views = rest;
        this.#deps.onChange(this.#views);
    }

    #set(e: Entry, view: StageView): void {
        e.view = view;
        if (this.#byId.get(e.id) !== e) return;
        this.#views = { ...this.#views, [e.id]: view };
        this.#deps.onChange(this.#views);
    }
}
