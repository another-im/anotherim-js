import { eventKey, keyOf } from '../protocol/message-key.js';
import { messageAttachments, sameChat, type Attachment, type Message } from '../protocol/model.js';
import type { ReplyTarget } from './drafts.js';
import { TEXT_FILE, utf8Length } from './long-message.js';
import { accChatKey, onAccountRemoved } from './per-account.js';
import { pickedOf } from './photo-out.js';
import type { Store } from './store.js';
import { addressOf } from './upload-delete.js';

/**
 * Words sent as a text file (state/long-message.ts) that libtacky does not
 * have yet. A picked file is still on the disk; these are nowhere but in
 * the page, whose upload may wait for the network, for the room's word or
 * for a Retry. So until libtacky has a row with the file they stay
 *
 * - in this device's settings (`FILE_WORDS`), whole, and
 * - in the chat's saved draft, before the field's own words, where an entry
 *   holds them (state/draft-sync.ts `#saved`).
 *
 * A page that starts looks for each one's file among the chat's rows: gone,
 * and the words are done with; not, and they are back in the field. The
 * entries of a page still open (another window of the app) are that page's:
 * each holds a Web Lock, and is waited for.
 *
 * A thread's field is saved nowhere else, so its words stay in the settings
 * after they were given back too, until they are sent, changed or emptied
 * (`threadSays`).
 *
 * In a browser a file handed over by a path (Megolm, Delta Chat, straight to
 * a device) lies in the backend's memory, which a reload empties as well:
 * there a row counts once its file is up.
 *
 * A file of a draft (`entry`, state/draft-files.ts) is on its way until its
 * row's upload is done, in every build: till then the draft's copy stands.
 */
export const FILE_WORDS = 'file_words';

export interface KeptWords {
    id: string;
    /** The page they were sent from. */
    page: string;
    acc: string;
    jid: string;
    text: string;
    /** Not words, but a file of the draft: the id of its entry (state/draft-files.ts), and what it is known by. */
    entry?: string;
    name?: string;
    size?: number;
    /** The XEP-0201 thread they were written in: its field's, not the chat's draft. */
    thread?: string;
    reply?: ReplyTarget | null;
    /** Where the chat's rows are looked through from (a row's timestamp), and the rows alike already there. */
    after: number;
    seen: string[];
    /** Where the file went to libtacky, its url without the key or its path, known before its row is; '' for not handed over. Absent in one of 0.11 or older. */
    at?: string;
    /** Back in their thread's field: their file is no longer on its way. */
    given?: boolean;
}

/** Rows a little older than the newest known are looked at too: our clock and the server's may differ. */
const BACK_US = 600_000_000;
const PAGE = 200;

/** How long until rows that could not be read are asked for again. */
let againMs = 30_000;
/** The tests' seam. */
export function readAgainForTest(ms = 30_000): void {
    againMs = ms;
}

export class FileWords {
    #store: Store;
    #page: string = crypto.randomUUID();
    #kept: KeptWords[] = [];
    /** The path of a file handed to the backend but not up yet, by entry; the row that names a path; and the paths seen to be up. */
    #inMemory = new Map<string, string>();
    #rowOf = new Map<string, string>();
    #landed = new Set<string>();
    /** Files of drafts that are done with, `onEntry` not yet. */
    #ending = new Set<string>();
    /** Words found gone at the start, by chat, whose saved draft may still be heard. */
    #went = new Map<string, string[]>();
    /** What was sent from this page, by its file. */
    #files = new WeakMap<File, KeptWords>();
    #locked = false;
    #reading: Promise<void> | null = null;
    /** The words back in the chat's field (Drafts). */
    back: ((k: KeptWords) => void) | null = null;
    /** The same for a thread's (Threads); until there is one its words stay in the settings. */
    #threadBack: ((k: KeptWords) => void) | null = null;
    #homeless: KeptWords[] = [];
    /** What waits for the chat changed: its saved draft is written again (DraftSync). */
    onChange: ((acc: string, jid: string) => void) | null = null;
    /** A draft's file is libtacky's (`went`), or is not on its way any more (DraftFiles). */
    onEntry: ((k: KeptWords, went: boolean) => unknown) | null = null;
    /** Another page's words were taken up: they are not the field's (DraftSync). */
    onTaken: ((acc: string, jid: string) => void) | null = null;

    /** Saved drafts heard and not applied yet are, right before words are given back: words typed after them stay (DraftSync). */
    onGive: (() => void) | null = null;
    /** Resolves once the account's saved drafts were heard (DraftSync). */
    heard: ((acc: string) => Promise<void>) | null = null;

    constructor(store: Store) {
        this.#store = store;
        store.onPlaced = (file, at) => {
            const k = this.#files.get(file) ?? this.#files.get(pickedOf(file));
            if (!k || !this.#kept.includes(k)) return;
            k.at = placeOf(at);
            this.#write((all) => all.map((x) => (x.id === k.id ? k : x)));
        };
        for (const name of ['New', 'Edited']) {
            store.backend.on('message', name, (args) => {
                if (this.#kept.length && args.message) this.#row(args.message as unknown as Message);
            });
        }
        store.backend.on('message', 'Status', (args) => {
            const path = this.#rowOf.get(eventKey(args));
            if (path && !['uploading', 'failed'].includes(String(args.server_status ?? ''))) this.#up(path);
        });
        store.settings.subscribe((key) => {
            if (key !== FILE_WORDS) return;
            // Another page's entry it is done with is done with here.
            const there = new Set(this.#stored().map((k) => k.id));
            this.#kept = this.#kept.filter((k) => k.page === this.#page || there.has(k.id));
        });
        onAccountRemoved(store.backend, (acc) => {
            this.#kept = this.#kept.filter((k) => k.acc !== acc);
            this.#homeless = this.#homeless.filter((k) => k.acc !== acc);
            void store.settings.read(FILE_WORDS).then(
                () => this.#write((all) => all.filter((k) => k.acc !== acc)),
                () => undefined,
            );
        });
    }

    /** Words whose `file` was just sent: kept until libtacky has it, given back should the person take its row away. */
    keep(file: File, w: Pick<KeptWords, 'acc' | 'jid' | 'text' | 'thread' | 'reply' | 'entry' | 'name' | 'size'>): void {
        this.#hold();
        const { messages, chats } = this.#store.state;
        const newest = Math.max(0, Number(chats.find((c) => sameChat(c, w.acc, w.jid))?.last_message?.timestamp) || 0, Number(messages.at(-1)?.timestamp) || 0);
        const k: KeptWords = {
            ...w,
            id: crypto.randomUUID(),
            page: this.#page,
            after: Math.max(0, newest - BACK_US),
            seen: messages.filter((m) => carries(m, w)).map(keyOf),
            at: '',
        };
        this.#kept.push(k);
        this.#files.set(file, k);
        this.#write((all) => [...all, k]);
        // No row of it: refused at once.
        if (!this.#store.holdsUpload(file)) return this.#give(k);
        this.#store.whenFileEnds(file, (sent, path) => {
            // An app's backend has the file on its disk: only a draft's copy waits for the upload.
            const memory = k.entry || !this.#store.backend.hostUploads ? path : '';
            if (!sent) k.entry ? this.#settle(k) : this.#give(k);
            else if (memory && !this.#isUp(memory)) this.#inMemory.set(k.id, memory);
            else this.#settle(k);
        });
    }

    /** The chat's words on their way, oldest first; '' for none. */
    waiting(acc: string, jid: string): string {
        return this.#kept
            .filter((k) => k.acc === acc && k.jid === jid && !k.thread && !k.entry)
            .map((k) => k.text)
            .join('\n');
    }

    /** Whether a draft's file is on its way, of this page or one before it. */
    sending(entry: string): boolean {
        return this.#kept.some((k) => k.entry === entry);
    }

    /** A saved draft without the words on their way, or found gone at the start. */
    strip(acc: string, jid: string, text: string): string {
        const waiting = this.waiting(acc, jid);
        if (waiting) return rest(text, waiting) ?? text;
        const key = accChatKey(acc, jid);
        for (const went of this.#went.get(key) ?? []) {
            const own = rest(text, went);
            if (own === null) continue;
            this.#went.delete(key);
            return own;
        }
        return text;
    }

    /** The threads' fields are here to take their words back. */
    takeThreads(fn: (k: KeptWords) => void): void {
        this.#threadBack = fn;
        for (const k of this.#homeless.splice(0)) this.#give(k);
    }

    /** What a thread's field holds now: words given back are kept for as long as they stand in it. */
    threadSays(acc: string, jid: string, thread: string, text: string): void {
        for (const k of this.#kept) {
            if (k.given && k.acc === acc && k.jid === jid && k.thread === thread && !text.includes(k.text)) this.#drop(k);
        }
    }

    /** What the pages before this one left, looked through once; asked again after a backend that did not answer. */
    start(): Promise<void> {
        if (!this.#store.state.accounts.length) return Promise.resolve();
        this.#reading ??= this.#store.settings.read(FILE_WORDS).then(
            () => {
                const pages = new Set<string>();
                for (const k of this.#stored()) {
                    if (k.page === this.#page) continue;
                    pages.add(k.page);
                    this.#kept.push(k);
                    if (!k.thread && !k.entry) this.onTaken?.(k.acc, k.jid);
                }
                for (const page of pages) void whenGone(page, () => this.#takeUp(page));
            },
            () => {
                this.#reading = null;
            },
        );
        return this.#reading;
    }

    /** A page that is no more: each of its words gone with their file, or back in their field. */
    async #takeUp(page: string): Promise<void> {
        // Another window may have been first: it took them out of the settings.
        await this.#store.settings.read(FILE_WORDS).catch(() => '');
        const left = this.#kept.filter((k) => k.page === page && !this.#homeless.includes(k));
        let again = false;
        for (const k of left) {
            if (k.given) {
                this.#give(k);
                continue;
            }
            // An account not here (yet): nothing to ask, nowhere to give.
            if (!this.#store.state.accounts.includes(k.acc)) continue;
            // Two alike in one chat are told apart by their number alone: not all there, all come back.
            const alike = k.at !== undefined ? [k] : left.filter((x) => x.acc === k.acc && x.jid === k.jid && nameOf(x) === nameOf(k) && (sizeOf(x) === sizeOf(k) || (!!k.entry && !!x.entry && sizeOf(x) < sizeOf(k))));
            if (!k.thread) await this.heard?.(k.acc);
            const rows = await this.#rows(k);
            if (!this.#kept.includes(k)) continue;
            // Not read is not "not there": the words stay on their way until it is known.
            if (rows === null) again = true;
            else if (rows.found >= alike.length && k.entry && rows.going) this.#inMemory.set(k.id, rows.going);
            else if (rows.found >= alike.length) {
                const key = accChatKey(k.acc, k.jid);
                if (!k.thread && !k.entry) this.#went.set(key, [...(this.#went.get(key) ?? []), k.text]);
                this.#settle(k);
            } else this.#give(k);
        }
        if (again) setTimeout(() => void whenGone(page, () => this.#takeUp(page)), againMs);
    }

    /** How many rows of the chat carry `k`'s file, where it outlives the page, and the path of one not up yet; null where they could not be read. */
    async #rows(k: KeptWords): Promise<{ found: number; going: string } | null> {
        const found = new Set<string>();
        let going = '';
        for (let at = k.after, pages = 0; pages < 50; pages++) {
            const rows = await this.#store.api.messageHistory(k.acc, k.jid, { after: at, limit: PAGE }).catch(() => null);
            if (!rows) return null;
            for (const m of rows) {
                if (!(k.at === undefined ? carries(m, k) && !k.seen.includes(keyOf(m)) : names(m, k.at)) || !this.#safe(m)) continue;
                found.add(keyOf(m));
                const path = landed(m) ? '' : messageAttachments(m).find((a) => a.path)?.path;
                if (path) this.#rowOf.set(keyOf(m), (going = path));
            }
            const next = Math.max(at, ...rows.map((m) => Number(m.timestamp) || 0));
            if (rows.length < PAGE || next === at) break;
            at = next;
        }
        return { found: found.size, going };
    }

    /** Whether the row's file outlives the page: in a browser one that is up, or gone with its message. */
    #safe(m: Message): boolean {
        return this.#store.backend.hostUploads || landed(m);
    }

    #row(m: Message): void {
        if (!m.is_outgoing) return;
        for (const a of messageAttachments(m)) {
            if (!a.path) continue;
            this.#rowOf.set(keyOf(m), a.path);
            if (landed(m)) this.#up(a.path);
        }
    }

    /** Whether the row naming `path` is up already. */
    #isUp(path: string): boolean {
        const m = this.#store.state.messages.find((x) => x.is_outgoing && messageAttachments(x).some((a) => a.path === path));
        return this.#landed.has(path) || (!!m && landed(m));
    }

    #up(path: string): void {
        this.#landed.add(path);
        for (const [id, p] of [...this.#inMemory]) {
            const k = p === path && this.#kept.find((x) => x.id === id);
            if (k) this.#settle(k);
        }
    }

    #settle(k: KeptWords): void {
        if (!k.entry) {
            this.#drop(k);
            if (!k.thread) this.onChange?.(k.acc, k.jid);
            return;
        }
        if (this.#ending.has(k.id)) return;
        this.#ending.add(k.id);
        // Kept until its entry is gone: a page that ends before that finds the row again, and does not show the file as not sent.
        void Promise.resolve(this.onEntry?.(k, true)).finally(() => {
            this.#ending.delete(k.id);
            this.#drop(k);
        });
    }

    #drop(k: KeptWords): void {
        this.#forget(k);
        this.#write((all) => all.filter((x) => x.id !== k.id));
    }

    #forget(k: KeptWords): void {
        this.#kept = this.#kept.filter((x) => x !== k);
        this.#inMemory.delete(k.id);
        if (!this.#kept.length) for (const m of [this.#rowOf, this.#landed]) m.clear();
    }

    /** The words back in their field: a chat's saved as its draft before they leave the settings, a thread's stay there. */
    #give(k: KeptWords): void {
        if (k.entry) {
            this.#drop(k);
            this.onEntry?.(k, false);
            return;
        }
        if (!k.thread) {
            this.onGive?.();
            this.#forget(k);
            this.back?.(k);
            this.onChange?.(k.acc, k.jid);
            this.#drop(k);
            return;
        }
        if (!this.#threadBack) {
            this.#homeless.push(k);
            return;
        }
        // This page's now: the next one gives them back should it end.
        this.#hold();
        k.given = true;
        k.page = this.#page;
        this.#inMemory.delete(k.id);
        this.#write((all) => [...all.filter((x) => x.id !== k.id), k]);
        this.#threadBack(k);
    }

    #stored(): KeptWords[] {
        try {
            const all = JSON.parse(this.#store.settings.get(FILE_WORDS, '[]')) as unknown;
            return Array.isArray(all) ? all.filter(isKept) : [];
        } catch {
            return [];
        }
    }

    /** Changes made before the settings were read: with them, or what the last page kept would be written over. */
    #unwritten: Array<(all: KeptWords[]) => KeptWords[]> = [];
    #asked = false;

    #write(change: (all: KeptWords[]) => KeptWords[]): void {
        const { settings } = this.#store;
        this.#unwritten.push(change);
        if (settings.has(FILE_WORDS)) return this.#writeAll();
        if (this.#asked) return;
        this.#asked = true;
        const again = (): void =>
            void settings.read(FILE_WORDS).then(
                () => this.#writeAll(),
                () => void setTimeout(() => this.#store.backend.stopped || again(), againMs),
            );
        again();
    }

    #writeAll(): void {
        const all = this.#unwritten.splice(0).reduce((was, change) => change(was), this.#stored());
        try {
            this.#store.settings.set(FILE_WORDS, all.length ? JSON.stringify(all) : '');
        } catch {
            // The backend stopped (a lock, a quit): the next page looks at what stands there.
        }
    }

    /** This page's lock, for as long as it lives. */
    #hold(): void {
        if (this.#locked) return;
        this.#locked = true;
        void navigator.locks?.request(lockName(this.#page), () => new Promise(() => {})).catch(() => undefined);
    }
}

function isKept(k: unknown): k is KeptWords {
    const o = k as Partial<KeptWords> | null;
    return !!o && [o.id, o.page, o.acc, o.jid, o.entry || o.text].every((s) => typeof s === 'string' && s) && typeof o.after === 'number' && Array.isArray(o.seen);
}

function lockName(page: string): string {
    return `anotherim-file-words-${page}`;
}

/** `fn` once `page` is no more: at once where nothing can say it lives. */
async function whenGone(page: string, fn: () => Promise<void>): Promise<void> {
    if (!navigator.locks) return fn();
    await navigator.locks.request(lockName(page), fn).catch(() => undefined);
}

type Known = Pick<KeptWords, 'text' | 'name' | 'size' | 'entry'>;
const nameOf = (k: Known) => k.name ?? TEXT_FILE;
const sizeOf = (k: Known) => k.size ?? utf8Length(k.text);

/** Whether the row is ours and carries the file. A draft's picture may have gone smaller than it was picked, cleaned (state/photo-out.ts). */
function carries(m: Message, k: Known): boolean {
    const fits = (a: Attachment) => Number(a.size) === sizeOf(k) || (!!k.entry && !!a.mime?.startsWith('image/') && Number(a.size) > 0 && Number(a.size) < sizeOf(k));
    return m.is_outgoing && messageAttachments(m).some((a) => a.name === nameOf(k) && fits(a));
}

/** Whether the row's upload is done: each file has its url, or its message has gone. */
function landed(m: Message): boolean {
    return messageAttachments(m).every((a) => !!a.url) || !['uploading', 'failed'].includes(String(m.server_status ?? ''));
}

/** A url without its scheme and key, or a path as it is. */
function placeOf(at: string): string {
    return /^[a-z]+:\/\//i.test(at) ? addressOf(at) : at;
}

/** Whether the row is ours and its file is the one handed over at `at`. */
function names(m: Message, at: string): boolean {
    return !!at && m.is_outgoing && messageAttachments(m).some((a) => a.path === at || (!!a.url && placeOf(a.url) === at));
}

/** What follows `head` in `text`; null where it does not begin with it. */
function rest(text: string, head: string): string | null {
    if (text === head) return '';
    return text.startsWith(`${head}\n`) ? text.slice(head.length + 1) : null;
}

export function fileWords(store: Store): FileWords {
    return store.feature('file-words', (s) => new FileWords(s));
}
