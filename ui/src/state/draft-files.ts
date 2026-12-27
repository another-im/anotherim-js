import { httpGet, HttpError } from '../protocol/http.js';
import { t, tn } from '../i18n/index.js';
import { sameChat } from '../protocol/model.js';
import { decryptMedia, isAesgcmUrl, parseAesgcmUrl, TAG_BYTES } from '../protocol/media.js';
import { fromBase64 } from '../protocol/bytes.js';
import { wireThumbnail } from '../protocol/thumbs.js';
import { writeFile } from '../protocol/transport.js';
import type { Drafts, QueuedFile } from './drafts.js';
import { isGuestAccount } from './guest-link.js';
import { heldFile, heldOf } from './held-file.js';
import { photoOut, toClean } from './photo-out.js';
import { cleansPhotos } from './preferences.js';
import { onAccountRemoved } from './per-account.js';
import { isSecretChatJid } from './secret-chat.js';
import { fileWords } from './file-words.js';
import type { Store } from './store.js';
import { syncStore, type SyncValue } from './sync.js';
import { rawReason } from './reason.js';
import { addressOf, uploadDeletes } from './upload-delete.js';
import { fileSha256 } from '../protocol/sha256.js';
import { sha256Base64, uploadSealed } from './uploads.js';

/**
 * The files of a chat's draft on all of the account's own devices: the
 * tray's half of what draft-sync.ts does for the words.
 *
 * Each file of a tray has an entry of its own in the account's sync store,
 * `draft-files/<chat>/<id>` beside `draft/<chat>`: an app from before this
 * writes a draft's whole value anew and would drop a file named inside it.
 * The entry is written when the file is attached, so another device knows of
 * it (`away`: its tile says "On another device"), and again with the link
 * once the file is up. It goes when the file leaves the draft.
 *
 * What is up is the draft's OWN COPY: sealed whatever the chat is (aesgcm://;
 * the shells' `file upload`, a browser's own PUT, `uploadSealed`), so its key
 * is for the own devices alone, and NO MESSAGE EVER POINTS TO IT. A message has
 * an upload of its own: the tray's early one (state/staging.ts), which stays
 * with its device and is never written into an entry, or the one Send makes.
 * So the copy can be taken off the server at any time, and nothing that was
 * sent breaks by it. It goes up when the draft is really left: another chat
 * opened, the window hidden, or LEAVE_MS without a send.
 *
 * Send fetches and checks a file that is not here, and it goes anew, as any
 * file of here does. Until libtacky has the row and the row's own upload is
 * done (state/file-words.ts) the entry and the copy stand: a page that ends
 * before that leaves the file in the draft. Then the copy is asked for, and
 * the entry goes in the same turn: the server's answer is not waited for, the
 * other devices would show a file that was sent.
 *
 * THE RULE: a file a person attached on this device leaves it only by a
 * person's act, here (its cross, a send, the chat removed or left) or on
 * another device (its entry deleted there). Never because something of ours
 * was tidied: a draft that moves, a row that went, a store read anew.
 *
 * The copy is taken off the server (state/upload-delete.ts) by the device the
 * person acted on, at once: its cross, or its Send. An entry that vanished, a
 * chat removed, a draft moved delete none. An upload broken off under way
 * goes too, whoever broke it off: its link was never anywhere.
 *
 * 0.11-rc2 wrote the chat's own upload into the entry (`link`), and may have
 * sent that very link: such a one is never deleted.
 *
 * What another device wrote is input (`readEntry`): a link only aesgcm:// over
 * https, names and sizes bounded, the picture small. Its file is fetched when
 * the person taps the tile or sends it, never by itself, no more of it than
 * the entry says, and it is the file only if its size and SHA-256 are.
 *
 * Not kept: a secret chat's, a guest's, a thread's (its words are not
 * either), and an account's whose store is this device's alone.
 */
export const DRAFT_FILES = 'draft-files/';

/** The largest file that goes up for a draft. */
export const UP_MAX = 10 * 1024 * 1024;
/** Files kept of one draft, and of an account's drafts together; more stay on this device. */
export const CHAT_MAX = 10;
export const ACCOUNT_MAX = 50;
/** How long a draft lies until its files go up. */
export const LEAVE_MS = 30_000;
/** How often a file that is refused goes up for its draft. */
const TRIES = 2;
/** And how often one the connection cut. */
const CUTS = 6;
/** How long a link found dead is this device's to know: the entry may be on its way out, and is not to be written again. */
export const GONE_AFTER = 2000;
/** The most characters of a file's picture, a data: URI; and its long side, tried from the first. */
const THUMB_MAX = 4096;
const THUMB_SIDES = [120, 80, 48];
/** This installation's name among the devices of the account: random, nothing of the device. */
const DEVICE_SETTING = 'draft_device';

/** One file of a draft as its entry says it. */
export interface DraftFile {
    name: string;
    size: number;
    type: string;
    /** When it was attached, ms since the epoch: the tray's order. */
    at: number;
    /** The installation it was attached on. */
    dev: string;
    /** Where it is, sealed; '' while it is only on `dev`. */
    url: string;
    /** The plaintext's SHA-256, base64. */
    hash: string;
    /** Of 0.11-rc2: the link is the chat's own upload, and a message may point to it. Never written for a file of here. */
    link: boolean;
    /** The link was found dead: `dev` puts the file up again. */
    gone: boolean;
    thumb: string;
    w: number;
    h: number;
}

/** What a tile that is not a file of this page says: up, still on another device, no longer on the server, or left behind here by a page that ended. */
export type CloudState = 'up' | 'away' | 'gone' | 'lost';

const str = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : '');
const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? Math.floor(v) : 0);

/** A name that is a file's and nothing else: no path, no control or direction characters, no leading dots. */
function plainName(v: unknown): string {
    const name = typeof v === 'string' ? (v.split(/[\\/]/).pop() ?? '') : '';
    return (
        Array.from(name.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/^\.+/, '').trim())
            .slice(0, 120)
            .join('') || 'file'
    );
}

/** An entry's value as a file, null for one that is none. */
export function readEntry(value: string): DraftFile | null {
    let o: Record<string, unknown>;
    try {
        const v = JSON.parse(value) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
        o = v as Record<string, unknown>;
    } catch {
        return null;
    }
    const size = num(o.size, Number.MAX_SAFE_INTEGER);
    if (!size) return null;
    const url = str(o.url, 2048);
    const hash = str(o.hash, 64);
    // A link that is not a sealed file's over https, or of a file larger than any that goes up, or with no hash to know it by, is none.
    const good = size <= UP_MAX && /^[A-Za-z0-9+/]{43}=$/.test(hash) && isAesgcmUrl(url) && /^https:\/\/[^/]/i.test(parseAesgcmUrl(url)?.url ?? '');
    const thumb = str(o.thumb, THUMB_MAX);
    return {
        name: plainName(o.name),
        size,
        type: /^[\w.+-]{1,60}\/[\w.+-]{1,60}$/.test(str(o.type, 121)) ? (o.type as string) : 'application/octet-stream',
        at: num(o.at, 1e15),
        dev: str(o.dev, 64),
        url: good ? url : '',
        hash: good ? hash : '',
        link: good && o.link === true,
        gone: !good && o.gone === true,
        thumb: /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(thumb) ? thumb : '',
        w: num(o.w, 65535),
        h: num(o.h, 65535),
    };
}

/** The value of an entry: only what says something. */
function writeEntry(f: DraftFile): Record<string, unknown> {
    return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '' && v !== 0 && v !== false));
}

/** Why a file of another device cannot be had: `gone` from the server for good, or not `now`. */
export class DraftFileError extends Error {
    constructor(readonly why: 'gone' | 'now') {
        super(why === 'gone' ? 'the file is no longer on the server' : 'the file cannot be fetched now');
        this.name = 'DraftFileError';
    }
}

/** The file behind an entry's link: no more bytes than it says, opened, and its size and hash checked. */
export async function fetchDraftFile(acc: string, f: DraftFile, onPart?: (part: number) => void): Promise<File> {
    const at = parseAesgcmUrl(f.url);
    if (!at) throw new DraftFileError('gone');
    const most = f.size + TAG_BYTES;
    const abort = new AbortController();
    let sealed: ArrayBuffer;
    let said = -1;
    const tell = (loaded: number) => {
        const part = Math.floor((loaded / most) * 20) / 20;
        if (part !== said) onPart?.((said = part));
    };
    tell(0);
    try {
        sealed = await httpGet(at.url, { acc, maxBytes: most, signal: abort.signal, onProgress: (p) => (p.loaded > most || p.total > most ? abort.abort() : tell(p.loaded)) });
    } catch (err) {
        // Only a plain "not there" is one: it takes the link from every device.
        const no = err instanceof HttpError && [404, 410].includes(err.status);
        throw new DraftFileError(no ? 'gone' : 'now');
    }
    // Something else than the file: not believed, and the link kept, for the next time.
    if (sealed.byteLength !== most) throw new DraftFileError('now');
    const plain = await decryptMedia(sealed, at).catch(() => null);
    if (!plain || plain.byteLength !== f.size || (await sha256Base64(plain)) !== f.hash) throw new DraftFileError('now');
    return new File([plain], f.name, { type: f.type });
}

/** A file attached on this page. */
interface Own {
    id: string;
    acc: string;
    jid: string;
    tile: string;
    file: File;
    entry: DraftFile;
    /** The account's store is one its devices share: the entry may be written. */
    kept: boolean;
    /** It was to go up while the account was not connected. */
    due: boolean;
    /** The upload under way (`file upload -id`), 0 for none. */
    up: number;
    /** The page's own upload, to break it off; and where its bytes went. */
    abort?: AbortController | undefined;
    slot?: string | undefined;
    /** Uploads that were refused, and those the connection cut. */
    tries: number;
    cuts: number;
    /** The file fetched back from its copy. */
    again?: File | undefined;
    /** The draft's one file with a picture in its entry. */
    pictured: boolean;
    /** Its entry stands under this JID already: another device moved the draft first. */
    movedTo?: string;
    timer?: ReturnType<typeof setTimeout> | undefined;
}

/** A file known by its entry alone. */
interface Cloud {
    id: string;
    acc: string;
    jid: string;
    entry: DraftFile;
    /** It stood in the store already as this page began to listen: one of this installation's is a page's that ended, not another window's. */
    left: boolean;
}

export class DraftFiles {
    #store: Store;
    #drafts: Drafts;
    #own = new Map<string, Own>();
    #cloud = new Map<string, Cloud>();
    /** Files on their way out (Send): their entries stand until libtacky has the row, their tiles do not come back. */
    #sending = new Set<string>();
    /** Files taken out here, or sent: their entries never come back, whoever writes them. */
    #out = new Set<string>();
    /** Another device's files fetched here already, by entry. */
    #fetched = new Map<string, File>();
    #device: Promise<string> | null = null;
    #mine = '';
    #open = '';
    #seq = 0;
    /** Files to go up, one at a time: each is read whole. */
    #line: Own[] = [];
    #going = false;

    constructor(store: Store, drafts: Drafts) {
        this.#store = store;
        this.#drafts = drafts;
        const sync = syncStore(store);
        const files = fileWords(store);
        files.onEntry = (k, went) => {
            const id = k.entry!;
            const key = keyFor(k.jid, id);
            const v = sync.get(k.acc, key);
            if (went) return this.#gone(k.acc, k.jid, id);
            // Not on its way any more: in the draft again.
            this.#sending.delete(id);
            if (v) this.#heard(k.acc, key, v, true);
        };
        const hear = (acc: string, key: string, v: SyncValue | null, read: boolean) => void Promise.all([this.#dev(), files.start()]).then(() => this.#heard(acc, key, v, read));
        sync.on(DRAFT_FILES, (acc, key, v, _remote, read) => hear(acc, key, v, read));
        for (const acc of store.state.accounts) for (const [key, v] of sync.entries(acc, DRAFT_FILES)) hear(acc, key, v, true);
        // The chat open already is not one that was left.
        this.#open = `${store.state.activeAccount}\n${store.state.openChat}`;
        store.subscribe(({ activeAccount, openChat }) => {
            const now = `${activeAccount}\n${openChat}`;
            if (now === this.#open) return;
            const [acc, jid] = this.#open.split('\n') as [string, string | undefined];
            this.#open = now;
            if (jid) this.leave(acc, jid);
        });
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden') for (const o of this.#own.values()) this.#goUp(o);
            });
        }
        // Left while the account was not connected.
        store.onConnected((acc) => {
            for (const o of this.#own.values()) if (o.acc === acc && (o.due || this.#open !== `${acc}\n${o.jid}`)) this.#goUp(o);
        });
        onAccountRemoved(store.backend, (acc) => {
            for (const [id, o] of this.#own) if (o.acc === acc) this.#forget(id);
            for (const [id, c] of this.#cloud) if (c.acc === acc) this.#uncloud(id);
        });
    }

    // -- the tray's files -------------------------------------------------

    /** Files just put in a chat's tray here. */
    added(acc: string, jid: string, tiles: readonly QueuedFile[]): void {
        for (const q of tiles) void this.#add(acc, jid, q);
    }

    async #add(acc: string, jid: string, q: QueuedFile): Promise<void> {
        if (!q.size || !this.#kept(acc, jid)) return;
        const all = [...this.#own.values(), ...this.#cloud.values()].filter((x) => x.acc === acc);
        // A chat left or closed keeps its draft, words and files, for when it is back; it does not count towards the others.
        const listed = (x: { jid: string }) => x.jid === jid || this.#store.state.chats.some((c) => sameChat(c, acc, x.jid));
        if (all.filter(listed).length >= ACCOUNT_MAX || all.filter((x) => x.jid === jid).length >= CHAT_MAX) return;
        const o: Own = {
            id: hex(8),
            acc,
            jid,
            tile: q.id,
            file: q.file,
            entry: { name: plainName(q.name), size: q.size, type: q.mime || 'application/octet-stream', at: Date.now() + (++this.#seq % 1000), dev: this.#mine, url: '', hash: '', link: false, gone: false, thumb: '', w: 0, h: 0 },
            kept: false,
            due: false,
            up: 0,
            tries: 0,
            cuts: 0,
            // The first picture's alone, so ten of them stay small.
            pictured: q.mime.startsWith('image/') && !all.some((x) => x.jid === jid && ('pictured' in x ? x.pictured : x.entry.thumb)),
        };
        this.#own.set(o.id, o);
        o.entry.dev = await this.#dev();
        const status = await this.#store.api.wire.sync.status<{ state?: string }>({ acc }).catch(() => null);
        // Entries that would stay on this device alone tell nobody anything.
        if (!status || status.state === 'local') return this.#forget(o.id);
        o.kept = true;
        this.#write(o);
        if (this.#own.get(o.id) !== o) return;
        // Left already, or once it was left.
        if (this.#open !== `${acc}\n${jid}`) this.#goUp(o);
        else o.timer = setTimeout(() => this.#goUp(o), LEAVE_MS);
        if (!o.pictured) return;
        const t = await tinyPicture(q.file);
        if (!t || !this.#own.has(o.id)) return;
        Object.assign(o.entry, t);
        this.#write(o);
    }

    /** Whether the chat's draft is one the account's devices share. */
    #kept(acc: string, jid: string): boolean {
        return !!acc && !!jid && !isGuestAccount(acc) && !isSecretChatJid(this.#store.state.chats, acc, jid) && syncStore(this.#store).loaded(acc);
    }

    /** The chat was left with its draft: what of it goes up only now does. */
    leave(acc: string, jid: string): void {
        for (const o of this.#own.values()) if (o.acc === acc && o.jid === jid) this.#goUp(o);
    }

    /** A tile left the tray here. `sent`: with Send, and its entry stands until the row does (`settled`). */
    left(tile: string, sent = false): void {
        for (const [id, o] of this.#own) {
            if (o.tile !== tile) continue;
            this.#forget(id);
            if (sent) this.#sending.add(id);
            else this.#delete(o.acc, o.jid, id);
            return;
        }
        const c = this.#cloud.get(cloudId(tile));
        if (!c) return;
        this.#uncloud(c.id);
        if (sent) this.#sending.add(c.id);
        else this.#delete(c.acc, c.jid, c.id);
    }

    /** The person took the tile out, here and now: its entry goes, and its copy off the server. */
    takenOut(tile: string): void {
        const x = [...this.#own.values()].find((o) => o.tile === tile) ?? this.#cloud.get(cloudId(tile));
        if (!x) return;
        const { acc, id, entry } = x;
        this.#out.add(id);
        this.left(tile);
        void this.#offServer(acc, id, entry);
    }

    /** The draft's copy taken off the server, once the server answered; never one a message may point to, or another entry names. */
    async #offServer(acc: string, id: string, f: DraftFile | null): Promise<void> {
        if (!f?.url || f.link) return;
        const at = addressOf(f.url);
        if (!at || syncStore(this.#store).entries(acc, DRAFT_FILES).some(([key, v]) => !key.endsWith(`/${id}`) && v.value.includes(at))) return;
        await uploadDeletes(this.#store).ask(acc, f.url);
    }

    /**
     * Done with, the message's own upload up: the copy goes, then the entry,
     * asked in this order and neither waiting for the server's answer. Until
     * the entry goes the other devices show the file as not sent.
     */
    #gone(acc: string, jid: string, id: string): void {
        const v = syncStore(this.#store).get(acc, keyFor(jid, id));
        this.#out.add(id);
        if (!v) return void this.#sending.delete(id);
        void this.#offServer(acc, id, readEntry(v.value));
        this.#delete(acc, jid, id);
    }

    /** The draft is another chat's from now on (`chatlist <Moved>`): its entries with it, the new before the old goes. */
    moved(acc: string, from: string, to: string): void {
        for (const x of [...this.#own.values(), ...this.#cloud.values()]) {
            if (x.acc !== acc || x.jid !== from) continue;
            x.jid = to;
            if ('up' in x) {
                delete x.movedTo;
                this.#write(x);
            } else this.#put(x);
            this.#delete(acc, from, x.id);
        }
    }

    /** The person removed the contact or the bookmark: nothing of its draft is kept, on any device. */
    chatGone(acc: string, jid: string): void {
        for (const [id, o] of this.#own) if (o.acc === acc && o.jid === jid) (this.#forget(id), this.#drafts.dropTile(acc, jid, o.tile));
        for (const [id, c] of this.#cloud) if (c.acc === acc && c.jid === jid) (this.#uncloud(id), this.#drafts.dropTile(acc, jid, tileId(id)));
        for (const [key] of syncStore(this.#store).entries(acc, `${DRAFT_FILES}${jid}/`)) syncStore(this.#store).put(acc, key, null);
    }

    // -- Send ----------------------------------------------------------

    /** Before Send, the words and the tray still in the field: every file of another device is fetched, one after another, each being held whole. */
    async ready(acc: string, jid: string): Promise<void> {
        // A share the shell moved for Send and that is gone from there: its copy is what is left of it.
        for (const o of [...this.#own.values()]) {
            if (o.acc !== acc || o.jid !== jid || o.again || !o.entry.url || !(await this.#store.heldGone(acc, o.file))) continue;
            o.again = await fetchDraftFile(acc, o.entry).catch(() => undefined);
        }
        for (const c of [...this.#cloud.values()]) if (c.acc === acc && c.jid === jid && c.entry.url) await this.fetch(tileId(c.id)).catch(() => undefined);
    }

    /** Whether Send can take the tile's file: it was fetched. */
    sendable(tile: string): boolean {
        return this.#fetched.has(cloudId(tile));
    }

    /** The file Send sends for a tile: the tray's own, or the one fetched for it. */
    fileOf(q: QueuedFile): File {
        return this.#fetched.get(cloudId(q.id)) ?? [...this.#own.values()].find((o) => o.tile === q.id)?.again ?? q.file;
    }

    /** A tile's file was handed to Send as `file`: its entry and its copy go once libtacky has the row, its upload done. */
    sent(tile: string, file: File): void {
        const x = [...this.#own.values()].find((o) => o.tile === tile) ?? this.#cloud.get(cloudId(tile));
        if (!x) return;
        const { id, acc, jid } = x;
        this.left(tile, true);
        if (syncStore(this.#store).get(acc, keyFor(jid, id)) === undefined) return void this.#sending.delete(id);
        fileWords(this.#store).keep(file, { acc, jid, text: '', entry: id, name: file.name, size: file.size });
    }

    // -- a tile of another device's -------------------------------------------

    /** The entry behind a tile that is no file of this page. */
    cloud(tile: string): DraftFile | null {
        return this.#cloud.get(cloudId(tile))?.entry ?? null;
    }

    /**
     * The file of such a tile, fetched and checked. A link found dead is said
     * to the device that has the file, which puts it up again.
     */
    async fetch(tile: string): Promise<File> {
        const c = this.#cloud.get(cloudId(tile));
        if (!c?.entry.url) throw new DraftFileError(c && !c.entry.gone ? 'now' : 'gone');
        const { url, hash } = c.entry;
        const have = this.#fetched.get(c.id);
        if (have) return have;
        try {
            const file = await fetchDraftFile(c.acc, c.entry, (part) => this.#show(c, part));
            if (this.#cloud.has(c.id) && c.entry.hash === hash) this.#fetched.set(c.id, file);
            this.#show(c);
            return file;
        } catch (err) {
            if (err instanceof DraftFileError && err.why === 'gone' && c.entry.url === url && this.#cloud.has(c.id)) {
                const dead = { ...c.entry, url: '', hash: '', link: false, gone: true };
                c.entry = dead;
                setTimeout(() => {
                    const v = syncStore(this.#store).get(c.acc, keyFor(c.jid, c.id));
                    if (this.#cloud.get(c.id) === c && v && readEntry(v.value)?.url === url) this.#put({ ...c, entry: dead });
                }, GONE_AFTER);
            }
            this.#show(c);
            throw err;
        }
    }

    // -- the entries -------------------------------------------------------

    /** The entry is not one of another device's tiles here any more. */
    #uncloud(id: string): boolean {
        this.#fetched.delete(id);
        return this.#cloud.delete(id);
    }

    #heard(acc: string, key: string, v: SyncValue | null, read: boolean): void {
        const at = key.lastIndexOf('/');
        const jid = key.slice(DRAFT_FILES.length, at);
        const id = key.slice(at + 1);
        if (!jid || !/^[0-9a-f]{16}$/.test(id)) return;
        // Sent from here: the entry stands a little longer, its tile does not.
        if (this.#sending.has(id)) return void (v || this.#sending.delete(id));
        // Of a page that ended as it was sending: its rows are looked at first (`onEntry`).
        if (v && fileWords(this.#store).sending(id)) return;
        // Written once more by a device that had not heard yet (its upload ended just then): out again, and what that put up.
        if (v && this.#out.has(id)) {
            void this.#offServer(acc, id, readEntry(v.value));
            return this.#delete(acc, jid, id);
        }
        const own = this.#own.get(id);
        const entry = v && readEntry(v.value);
        if (own) {
            if (!entry) {
                // Sent, or taken out, on another device: what is up of it is that one's to delete.
                if (v || jid !== own.jid || own.movedTo) return;
                if (read) {
                    // A store read anew that has it no more is nobody's act: the file stays, this device's alone, and is known should its entry be told again.
                    own.kept = false;
                    return this.#stop(own);
                }
                this.#forget(id);
                this.#drafts.dropTile(acc, own.jid, own.tile);
                return;
            }
            const back = !own.kept;
            own.kept = true;
            if (jid !== own.jid) {
                // The other device heard first that the draft is another chat's: this one's turn comes (`moved`).
                own.movedTo = jid;
            } else if (entry.gone && !entry.url && own.entry.url) {
                // Another device found the link dead; the file is here.
                Object.assign(own.entry, { url: '', hash: '', link: false });
                own.tries = own.cuts = 0;
                this.#goUp(own);
            } else if (back) this.#goUp(own);
            return;
        }
        const was = this.#cloud.get(id);
        if (!entry || isSecretChatJid(this.#store.state.chats, acc, jid)) {
            // Its draft moved, and the old place was cleared.
            if (was && was.jid !== jid) return;
            if (this.#uncloud(id)) this.#drafts.dropTile(acc, jid, tileId(id));
            return;
        }
        if (was && was.jid !== jid) {
            this.#drafts.dropTile(acc, was.jid, tileId(id));
            was.jid = jid;
        }
        const c: Cloud = was ?? { id, acc, jid, entry, left: read };
        if (!this.#cloud.has(id) && [...this.#cloud.values()].filter((x) => x.acc === acc && x.jid === jid).length >= CHAT_MAX) return;
        if (c.entry.hash !== entry.hash) this.#fetched.delete(id);
        c.entry = entry;
        this.#cloud.set(id, c);
        this.#show(c);
    }

    /** `part`: how much of it is fetched, 0 to 1. */
    #show(c: Cloud, part?: number): void {
        if (this.#cloud.get(c.id) !== c) return;
        const { entry: f } = c;
        const state: CloudState = f.url ? 'up' : f.gone ? 'gone' : c.left && f.dev === this.#mine ? 'lost' : 'away';
        // A stand-in with no bytes, as a share's the shell holds: nothing may send it as it is.
        const preview = f.thumb ? { dataUrl: f.thumb, width: f.w, height: f.h } : null;
        const file = heldFile(f.name, f.type, { path: '', share: '', size: f.size, durationMs: 0, ...(preview ? { preview, thumb: preview } : {}) });
        this.#drafts.putTile(c.acc, c.jid, { id: tileId(c.id), file, name: f.name, size: f.size, mime: f.type, preview: f.thumb, cloud: state, at: f.at, ...(part === undefined ? {} : { loading: part }) });
    }

    #write(o: Own): void {
        if (o.kept && this.#own.has(o.id)) this.#put(o);
    }

    #put(x: { acc: string; jid: string; id: string; entry: DraftFile }): void {
        // Refused (a full store, one that is gone meanwhile): the file stays this device's.
        syncStore(this.#store).put(x.acc, keyFor(x.jid, x.id), writeEntry(x.entry));
    }

    #delete(acc: string, jid: string, id: string): void {
        const key = keyFor(jid, id);
        if (syncStore(this.#store).get(acc, key) !== undefined) syncStore(this.#store).put(acc, key, null);
    }

    /** The file is this page's no more: an upload for the draft stops. */
    #forget(id: string): void {
        const o = this.#own.get(id);
        if (!o) return;
        this.#own.delete(id);
        clearTimeout(o.timer);
        this.#stop(o);
    }

    #stop(o: Own): void {
        if (o.abort) o.abort.abort();
        else if (o.up) this.#store.api.wire.file.cancel({ acc: o.acc, id: o.up });
        o.up = 0;
    }

    /** Whether the file is to go up for the draft alone, sealed: nothing of it is sent to anyone. */
    #wantsUp(o: Own): boolean {
        return o.kept && !o.up && !o.entry.url && o.tries < TRIES && o.cuts < CUTS && o.entry.size <= UP_MAX && this.#own.get(o.id) === o;
    }

    #goUp(o: Own): void {
        if (!this.#wantsUp(o) || this.#line.includes(o)) return;
        clearTimeout(o.timer);
        if ((o.due = this.#store.state.connState[o.acc] !== 'connected')) return;
        this.#line.push(o);
        if (!this.#going) void this.#next();
    }

    async #next(): Promise<void> {
        this.#going = true;
        for (let o = this.#line.shift(); o; o = this.#line.shift()) {
            if (!this.#wantsUp(o)) continue;
            if ((o.due = this.#store.state.connState[o.acc] !== 'connected')) continue;
            o.slot = undefined;
            const up = -(Date.now() * 100 + (++this.#seq % 100));
            o.up = up;
            try {
                const got = await this.#upload(o, up);
                if (o.up !== up) {
                    // Broken off, and up all the same: its link was never anywhere.
                    void uploadDeletes(this.#store).ask(o.acc, got.url);
                    continue;
                }
                o.up = 0;
                Object.assign(o.entry, got, { link: false, gone: false });
                this.#write(o);
            } catch (err) {
                // Broken off, or failed: what may have landed goes. Its link was never anywhere.
                if (o.slot) void uploadDeletes(this.#store).ask(o.acc, o.slot);
                if (o.up !== up) continue;
                o.up = 0;
                // No service, no room, no network: it stays on this device. Tried again the next time the draft is left, or connected, a few times.
                if (this.#store.state.connState[o.acc] === 'connected') o.tries++;
                else o.cuts++;
                console.warn(`anotherim: a draft's file was not put up: ${rawReason(err)}`);
            } finally {
                o.abort = undefined;
            }
        }
        this.#going = false;
    }

    async #upload(o: Own, up: number): Promise<{ url: string; hash: string; size: number }> {
        const { backend, api } = this.#store;
        if (heldOf(o.file)) return this.#store.putUpHeld(o.acc, o.jid, o.file, up);
        // Cleaned as a photo that is sent, before it is sealed (state/photo-out.ts).
        const clean = toClean(o.file, cleansPhotos(this.#store.settings));
        const { file } = await photoOut(o.file, clean);
        if (o.up !== up) throw new Error('broken off');
        const files = backend.files;
        if (!backend.hostUploads || !files) {
            // A browser's worker moves no file itself (libtacky's transfer.tcl).
            o.abort = new AbortController();
            return { ...(await uploadSealed(api, o.acc, file, o.abort.signal, (at) => (o.slot = at))), size: file.size };
        }
        const hash = await fileSha256(file);
        if (o.up !== up) throw new Error('broken off');
        const path = await writeFile(files, 'xfer', 'file', file);
        let url: string;
        try {
            if (o.up !== up) throw new Error('broken off');
            url = String((await api.wire.file.upload<string>({ acc: o.acc, id: String(up), encrypt: true, hide: '1', path })) ?? '');
        } finally {
            void files.drop?.(path)?.catch(() => undefined);
        }
        if (!isAesgcmUrl(url)) throw new Error('not sealed');
        return { url, hash, size: file.size };
    }

    #dev(): Promise<string> {
        this.#device ??= this.#store.settings.read(DEVICE_SETTING).then(
            (v) => {
                if (v) return (this.#mine = v);
                this.#mine = hex(8);
                this.#store.settings.set(DEVICE_SETTING, this.#mine);
                return this.#mine;
            },
            () => {
                this.#device = null;
                return '';
            },
        );
        return this.#device;
    }
}

function keyFor(jid: string, id: string): string {
    return `${DRAFT_FILES}${jid}/${id}`;
}

function tileId(id: string): string {
    return `cf-${id}`;
}

function cloudId(tile: string): string {
    return tile.startsWith('cf-') ? tile.slice(3) : '';
}

function hex(bytes: number): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A picture small enough for an entry, with the original's shape; null where none is. */
async function tinyPicture(file: File): Promise<{ thumb: string; w: number; h: number } | null> {
    const held = heldOf(file)?.thumb;
    if (held) return held.dataUrl.length <= THUMB_MAX ? { thumb: held.dataUrl, w: held.width, h: held.height } : null;
    // The whole picture is decoded once: the smaller ones are made of the first.
    let from: Blob = file;
    for (const side of THUMB_SIDES) {
        const t = await wireThumbnail(from, side).catch(() => null);
        if (!t) return null;
        if (t.dataUrl.length <= THUMB_MAX) return { thumb: t.dataUrl, w: t.width, h: t.height };
        from = new Blob([fromBase64(t.dataUrl.slice(t.dataUrl.indexOf(',') + 1)) as BlobPart], { type: t.dataUrl.slice(5, t.dataUrl.indexOf(';')) });
    }
    return null;
}

/**
 * Asked at Send while the tray has files that are not here: what they are,
 * and whether the rest goes without them. True where there are none; the
 * files left out stay in the draft, on every device.
 */
export async function askWithoutCloud(store: Store, drafts: Drafts, acc: string, jid: string): Promise<boolean> {
    const d = drafts.get(acc, jid);
    const out = d.tray.filter((q) => q.cloud && !drafts.files?.sendable(q.id));
    if (!out.length) return true;
    const text = [...new Set(out.map(cloudText))].join('\n');
    // Nothing else to send.
    if (!d.text.trim() && !d.forward && out.length === d.tray.length) {
        store.ui.toast(text, 5000);
        return false;
    }
    return store.ui.confirm({ title: tn('Send without the file?', 'Send without the files?', out.length), text, confirm: t('Send'), safeFocus: true });
}

/** Whether a file of `was` left the tray while Send asked and fetched, taken out on another device: said, and nothing goes without it. */
export function tookOut(store: Store, drafts: Drafts, acc: string, jid: string, was: readonly QueuedFile[]): boolean {
    const { tray } = drafts.get(acc, jid);
    const out = was.filter((q) => !tray.some((x) => x.id === q.id));
    if (out.length) store.ui.toast(out.map((q) => cloudText({ name: q.name, cloud: 'gone' })).join('\n'), 5000);
    return out.length > 0;
}

/** Where a file that is not here is, in a sentence. */
export function cloudText(q: Pick<QueuedFile, 'name' | 'cloud'>): string {
    const { name } = q;
    if (q.cloud === 'gone') return t('{name} is no longer on the server.', { name });
    if (q.cloud === 'lost') return t('{name} can no longer be read. Attach it again.', { name });
    // Up, and yet not to be had.
    if (q.cloud === 'up') return t('Could not load {name}', { name });
    return t('{name} is on another device.', { name });
}

const attached = new WeakMap<Drafts, DraftFiles>();

export function attachDraftFiles(store: Store, drafts: Drafts): DraftFiles {
    let files = attached.get(drafts);
    if (!files) {
        files = new DraftFiles(store, drafts);
        attached.set(drafts, files);
        drafts.files = files;
    }
    return files;
}
