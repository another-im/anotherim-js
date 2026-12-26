import { t, tn } from '../i18n/index.js';
import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { WireThumb } from '../protocol/thumbs.js';
import { androidCallbacks, type AndroidShell } from './android-shell.js';
import { blocking } from './blocking.js';
import { drafts } from './drafts.js';
import { typeOf } from './file-drop.js';
import { heldFile, heldOf, movedOut } from './held-file.js';
import type { Store } from './store.js';

/**
 * What another app shares with us from its share sheet, in the Android app.
 * The shell takes the ACTION_SEND or ACTION_SEND_MULTIPLE
 * intent, copies its files into its cache while the sender's grant holds,
 * and says one waits (`__anotherShare`); the page takes it (`takeShare`)
 * at start and on each announcement, as an `xmpp:` link (`os-links.ts`),
 * so a share is offered whichever came first (MainActivity.kt,
 * ShareInbox.kt). The shell hands out the same share until the page
 * settles it -- a chat took it (`shareTaken`) or it was dropped
 * (`shareDiscard`) -- since the page may reload in between: the phone's
 * lock closes the messages and the page reloads as the app comes to the
 * front with the share (`device-lock.ts`), and a share the old page had
 * taken went with it. A share this page already has or settled is not
 * offered twice.
 *
 * Once the accounts are known -- at once in a running app, after the start
 * and any unlock in a cold one -- the "Share to…" picker comes up (the chat
 * picker's `share` mode, `views/chat-picker.ts`). A chat picked opens with
 * the files in the composer's tray and the words in its field, nothing
 * sent: the user looks it over and sends. The page never reads a shared
 * file's bytes: the tray holds a stand-in for each (`held-file.ts`), drawn
 * from the pictures the shell made, and the send has the shell move the
 * file to the backend. The
 * shell removes what is left of a share once each of its files was sent
 * or left the tray. Cancelled, the share is dropped and the shell removes
 * its copies. With no account signed in, the
 * sign-in shows as it does anyway and the share is dropped with a word.
 *
 * Sent to a chat's own target in the share sheet's direct-share row (the
 * chats' shortcuts, ChatShortcuts.kt), the share names that chat (`acc`,
 * `jid`): once the chat list has it, that chat opens on the shortcut's
 * account with the share in its composer (`shareInto`), no picker, as
 * other messengers do (the owner's 2026-12-17 ruling). Nothing is sent: an
 * app that put a chat's shortcut id on a share (the native audit
 * 2026-12-07, B4-L2) only fills a composer the user sees. A chat no longer
 * there, of an account gone, or blocked gets the picker as any share does.
 */

/** A file the shell copied in: where it keeps it, the sender's name and type, its size, and the pictures the shell made of it. */
export interface SharedFile {
    path: string;
    name: string;
    mime: string;
    size: number;
    /** The tray's picture (THUMB_MAX), an image's or a video's frame. */
    preview?: WireThumb;
    /** The XEP-0264 thumbnail (WIRE_MAX). */
    thumb?: WireThumb;
    /** A video's length, ms. */
    duration?: number;
    /** An image that moves. */
    animated?: boolean;
}

/** A share as the shell describes it. */
export interface IncomingShare {
    id: string;
    text: string;
    subject: string;
    files: SharedFile[];
    /** Streams the shell refused or could not copy (not another app's, unreadable, past its caps). */
    skipped: number;
    /** The chat it was sent to from the direct-share row, absent when the page is to ask. */
    acc?: string;
    jid?: string;
}

/** The shell's half (MainActivity's `takeShare`, `shareDiscard`). */
export type ShareShell = Pick<AndroidShell, 'takeShare' | 'shareTaken' | 'shareDiscard'>;

/** The shell's `{src, width, height}` as a thumbnail, or undefined for anything that is not a picture's data: URL. */
function pic(v: unknown): WireThumb | undefined {
    if (!v || typeof v !== 'object') return undefined;
    const o = v as Record<string, unknown>;
    if (typeof o.src !== 'string' || !o.src.startsWith('data:image/')) return undefined;
    const width = typeof o.width === 'number' ? o.width : 0;
    const height = typeof o.height === 'number' ? o.height : 0;
    return { dataUrl: o.src, width, height };
}

/** The shell's description, or null for "" or anything that is not one. */
export function parseShare(json: string): IncomingShare | null {
    if (!json) return null;
    let v: unknown;
    try {
        v = JSON.parse(json);
    } catch {
        return null;
    }
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) return null;
    const files = (Array.isArray(o.files) ? o.files : [])
        .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { path?: unknown }).path === 'string')
        .map(parseFile);
    return {
        id: o.id,
        text: typeof o.text === 'string' ? o.text : '',
        subject: typeof o.subject === 'string' ? o.subject : '',
        files,
        skipped: typeof o.skipped === 'number' ? o.skipped : 0,
        ...(typeof o.jid === 'string' && o.jid && typeof o.acc === 'string' && o.acc ? { acc: o.acc, jid: o.jid } : {}),
    };
}

/** One file of the shell's description. */
export function parseFile(f: Record<string, unknown>): SharedFile {
    const preview = pic(f.preview);
    const thumb = pic(f.thumb);
    const duration = typeof f.duration === 'number' && f.duration > 0 ? f.duration : 0;
    return {
        path: f.path as string,
        name: typeof f.name === 'string' && f.name ? f.name : 'file',
        mime: typeof f.mime === 'string' ? f.mime : '',
        size: typeof f.size === 'number' ? f.size : 0,
        ...(preview ? { preview } : {}),
        ...(thumb ? { thumb } : {}),
        ...(duration ? { duration } : {}),
        ...(f.animated === true ? { animated: true } : {}),
    };
}

/**
 * The chat a direct share names, as the chat list has it: the row, `null`
 * when the list does not have it (the picker asks), or `undefined` while the
 * account's list has not come yet (wait). The shell names it by its
 * notice key, a room without its `?join` and lowercased.
 */
export function shareTarget(
    s: Pick<IncomingShare, 'acc' | 'jid'>,
    chats: readonly ChatEntry[],
    activeAccount: string,
    accounts: readonly string[],
): ChatEntry | null | undefined {
    if (!s.acc || !s.jid) return null;
    const acc = s.acc.toLowerCase();
    const jid = roomOf(s.jid).toLowerCase();
    const account = accounts.find((a) => a.toLowerCase() === acc);
    if (!account) return null;
    const mine = chats.filter((c) => chatAcc(c, activeAccount).toLowerCase() === acc);
    // As it is written first: two people of a room may differ in a nick's case alone.
    const row = mine.find((c) => roomOf(c.jid) === roomOf(s.jid ?? '')) ?? mine.find((c) => roomOf(c.jid).toLowerCase() === jid);
    if (row) return row;
    return mine.length ? null : undefined;
}

/**
 * The words for the field: the text, with the subject over it when the
 * text does not already say it (a browser shares a page's title as the
 * subject and its address as the text).
 */
export function shareText(s: Pick<IncomingShare, 'text' | 'subject'>): string {
    const text = s.text.trim();
    const subject = s.subject.trim();
    if (!subject || text.includes(subject)) return text;
    return text ? `${subject}\n${text}` : subject;
}

/**
 * A shared file as the tray holds it: a stand-in under the sender's name and
 * type (by the name's extension where the sender gave none, as a dropped
 * file's, `file-drop.ts`), its bytes left with the shell (`held-file.ts`).
 */
export function sharedFile(share: string, f: SharedFile): File {
    const type = f.mime && f.mime !== 'application/octet-stream' ? f.mime : typeOf(f.name) || f.mime;
    return heldFile(f.name, type, {
        path: f.path,
        share,
        size: f.size,
        ...(f.preview ? { preview: f.preview } : {}),
        ...(f.thumb ? { thumb: f.thumb } : {}),
        durationMs: f.duration ?? 0,
        ...(f.animated ? { animated: true } : {}),
    });
}

export class ShareIn {
    #store: Store;
    #shell: ShareShell;
    #pending: IncomingShare | null = null;
    /** The share the picker was opened for, so a redraw does not open it again. */
    #offered = '';
    /** Shares whose files went into a tray, by id: the shell keeps what is left until each was sent or left it. */
    #open = new Map<string, File[]>();
    /** Shares this page put into a chat or dropped, by id: the shell may hand one out again before it hears. */
    #settled = new Set<string>();

    constructor(store: Store, shell: ShareShell) {
        this.#store = store;
        this.#shell = shell;
        store.subscribe(() => {
            this.#offer();
            this.#settle();
        });
        drafts(store).subscribe(() => this.#settle());
    }

    /** The share waiting for a chat, if any. */
    get pending(): IncomingShare | null {
        return this.#pending;
    }

    /** Take whatever the shell holds: at start, and when it says one waits. */
    take(): void {
        const s = parseShare(this.#shell.takeShare());
        if (!s || s.id === this.#pending?.id || this.#settled.has(s.id)) return;
        this.arrive(s);
    }

    /** A new share; one still waiting for a chat gives way to it. */
    arrive(s: IncomingShare): void {
        if (this.#pending) this.#discard(this.#pending);
        this.#pending = s;
        this.#offered = '';
        // The picker of the share it replaces goes.
        const ui = this.#store.ui;
        for (const sheet of ui.state.sheets) if (sheet.kind === 'share-to') ui.close(sheet.id);
        this.#offer();
    }

    /** The picker, once the accounts are known; with none, the share goes with a word. */
    #offer(): void {
        const s = this.#pending;
        if (!s || this.#offered === s.id) return;
        const st = this.#store.state;
        // Not over the gate: the accounts are known behind it too, while a PIN is made (state/storage.ts `requirePin`).
        if (!st.accountsKnown || st.storageBlocked) return;
        if (!st.accounts.length) {
            this.#discard(s);
            this.#pending = null;
            this.#store.ui.toast(t('Sign in first, then share again.'), 5000);
            return;
        }
        // Sent to a chat of its own: straight into that chat, once the list has it, on the account the shortcut names.
        if (s.jid) {
            const row = shareTarget(s, st.chats, st.activeAccount, st.accounts);
            if (row === undefined) return;
            const acc = row ? chatAcc(row, st.activeAccount) : '';
            if (row && !blocking(this.#store).isBlocked(acc, roomOf(row.jid))) {
                this.#offered = s.id;
                void this.pick(s.id, acc, row.jid);
                return;
            }
        }
        this.#offered = s.id;
        this.#store.ui.open('share-to', { id: s.id });
    }

    /**
     * The chat picked for share `id`: opened on its account, the words put
     * in its field after any it holds and the files read into its tray.
     * Nothing is sent, and no file is read: the tray holds stand-ins
     * (`sharedFile`) and the shell keeps the files till they are sent.
     */
    async pick(id: string, acc: string, jid: string): Promise<void> {
        const s = this.#pending;
        if (!s || s.id !== id) return;
        this.#pending = null;
        this.#settled.add(id);
        const files = s.files.map((f) => sharedFile(s.id, f));
        await shareInto(this.#store, acc, jid, files, shareText(s));
        if (files.length) {
            // Counted once they are in the tray: before, a redraw would find them in none and drop the share.
            this.#open.set(s.id, files);
            try {
                this.#shell.shareTaken(s.id);
            } catch {
                // Offered again after a reload at worst; this page settled it.
            }
        } else this.#discard(s);
        if (s.skipped) this.#store.ui.toast(tn('{n} file could not be shared.', '{n} files could not be shared.', s.skipped), 5000);
        // Another may have waited behind it (a tray back from the picture editor, state/picture-edit.ts).
        this.take();
    }

    /**
     * A share whose every file was handed to the backend (`adopted`), or is
     * in no tray and on no row of the page's (sending, or failed and
     * waiting for its Retry), is done with: the shell removes what is left
     * of it.
     */
    #settle(): void {
        if (!this.#open.size) return;
        const d = drafts(this.#store);
        for (const [id, files] of this.#open) {
            const done = files.every((f) => {
                const h = heldOf(f);
                return !h || movedOut(h) || (!d.holds(f) && !this.#store.holdsUpload(f));
            });
            if (!done) continue;
            this.#open.delete(id);
            this.#discardId(id);
        }
    }

    /** The picker closed without a chat: the share and its copies go. */
    cancel(id: string): void {
        const s = this.#pending;
        if (!s || s.id !== id) return;
        this.#pending = null;
        this.#discard(s);
        this.take();
    }

    #discard(s: IncomingShare): void {
        this.#settled.add(s.id);
        this.#discardId(s.id);
    }

    #discardId(id: string): void {
        try {
            this.#shell.shareDiscard(id);
        } catch {
            // The shell removes what is left at its next share.
        }
    }
}

/**
 * A share put into the chat picked for it -- another app's (`ShareIn.pick`)
 * or the page's own (Settings' log, Send, the chat picker's `attach`): every
 * sheet goes first, so the chat is what shows and not the Settings a Send
 * came from, whose share the shell hands back to this same page (the
 * owner's 2026-12-17: the log went into the tray of a chat behind
 * Settings). Then the chat opens on its account, the words go in its
 * field after any it holds (during an edit, after the one it parked), and
 * the files into its tray. Nothing is sent.
 */
export async function shareInto(store: Store, acc: string, jid: string, files: readonly File[], words = ''): Promise<void> {
    store.ui.closeAll();
    // The chat first, so it is there while the files are read in.
    await store.openChat(jid, acc).catch(() => undefined);
    // The account picked, not the one in front by now: the chat's page may have taken a while.
    const on = acc || store.state.activeAccount;
    const d = drafts(store);
    if (words) d.addWords(on, jid, words);
    if (files.length) d.attach(on, jid, files);
}

/** The page's share intake, where the Android shell made one (`installShareIn`). */
export function shareIn(store: Store): ShareIn | undefined {
    return store.peekFeature<ShareIn>('share-in');
}

/** Take shares from the Android shell: what waits now, and each one it announces. */
export function installShareIn(store: Store, shell: ShareShell): ShareIn {
    const inbox = store.feature('share-in', (s) => new ShareIn(s, shell));
    androidCallbacks().__anotherShare = () => inbox.take();
    inbox.take();
    return inbox;
}
