import { keyOf, replyKey, type MsgKey } from '../protocol/message-key.js';
import { heldBack } from './mux-rights.js';
import { messageAttachments, type Attachment, type Message } from '../protocol/model.js';
import { heldFile } from './held-file.js';
import { Observable } from './observable.js';
import { asOriginal } from './photo-out.js';
import type { Store } from './store.js';
import type { NoteMark } from './uploads.js';

/*
 * Our own message whose file went up unencrypted, into a room that is
 * encrypted now (libtacky since 1.4.5, fail_reason `encrypt`): its link is
 * never sent, so sending the message again can only fail the same way. The
 * file itself goes up anew, encrypted, where it is still here: the shell's
 * copy of it, or the bytes the page kept. Where it is not, it has to be
 * chosen again.
 */

/**
 * Whether `m` is such a row, told by its own data: failed `encrypt` though
 * nothing of it is stamped encrypted, with a file at an open address. Every
 * other `encrypt` failure is of a message that was to be encrypted.
 */
export function wentUpClear(m: Message): boolean {
    return (
        m.is_outgoing &&
        m.server_status === 'failed' &&
        m.fail_reason === 'encrypt' &&
        !m.encryption &&
        messageAttachments(m).some((a) => /^https?:\/\//i.test(a.url))
    );
}

/** `here`: every file of the row can go up again; `gone`: not; `asking`: not known yet, or going up now; '' for any other row. */
export type ClearFile = '' | 'asking' | 'here' | 'gone';

export class ClearFiles extends Observable {
    #store: Store;
    #known = new Map<string, ClearFile>();

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    of(acc: string, jid: string, m: Message): ClearFile {
        if (!wentUpClear(m)) return '';
        const k = `${acc}\n${jid}\n${keyOf(m)}`;
        const known = this.#known.get(k);
        if (known) return known;
        this.#known.set(k, 'asking');
        void this.#files(acc, m).then((files) => this.#say(k, files ? 'here' : 'gone'));
        return 'asking';
    }

    #say(k: string, now: ClearFile): void {
        this.#known.set(k, now);
        this.changed();
    }

    /**
     * `again` for a sealed row the person sends without encryption
     * (views/chat-actions.ts `confirmResendPlain`): its link carries the key
     * and stays, the file goes up anew, fetched where it is not here. False
     * where it cannot be had.
     */
    async inClear(acc: string, jid: string, m: Message, landed: () => void, back: () => void): Promise<boolean> {
        const files = await this.#files(acc, m, true);
        if (!files) return false;
        this.#send(acc, jid, m, files, landed, back);
        return true;
    }

    /**
     * The row's files sent as a message of their own, with its words,
     * encrypted as the room is now. `landed` is called once libtacky has a
     * row for each of them: until then the old row is all that is left of
     * the message should the page go, so it stays, offering nothing while
     * they are on their way.
     */
    async again(acc: string, jid: string, m: Message, landed: () => void): Promise<void> {
        const k = `${acc}\n${jid}\n${keyOf(m)}`;
        if (this.#known.get(k) === 'asking') return;
        this.#say(k, 'asking');
        const files = await this.#files(acc, m);
        if (!files) return this.#say(k, 'gone');
        this.#send(acc, jid, m, files, landed, () => this.#say(k, 'here'));
    }

    #send(acc: string, jid: string, m: Message, files: File[], landed: () => void, back: () => void): void {
        const { activeAccount, openChat } = this.#store.state;
        // Left meanwhile: a file goes into the chat that is open.
        if (activeAccount !== acc || openChat !== jid || heldBack(this.#store, acc, jid, 'attach')) return back();
        const out = new Set(files);
        const ended = (file: File, sent: boolean) => {
            if (!sent) return back();
            if (out.delete(file) && !out.size) landed();
        };
        const replyTo: MsgKey = replyKey(m);
        const caption = m.content?.caption?.trim();
        this.#store.sendFile(files, {
            ...(caption ? { caption } : {}),
            ...(replyTo ? { replyTo } : {}),
            ...(m.thread ? { thread: m.thread } : {}),
            notes: messageAttachments(m).map(noteOf),
            ended,
        });
    }

    async #files(acc: string, m: Message, fetch = false): Promise<File[] | null> {
        const out: File[] = [];
        for (const a of messageAttachments(m)) {
            const f = (await this.#file(acc, a).catch(() => null)) ?? (fetch ? await this.#fetched(a).catch(() => null) : null);
            if (!f) return null;
            out.push(f);
        }
        return out;
    }

    async #fetched(a: Attachment): Promise<File | null> {
        const bytes = await this.#store.attachmentBytes(a.url);
        return bytes.length ? again(new File([bytes as BlobPart], a.name || 'file', { type: a.mime })) : null;
    }

    /** The file behind `a` as it was picked: the shell's copy by its path, else what the page holds; never fetched. */
    async #file(acc: string, a: Attachment): Promise<File | null> {
        const name = a.name || 'file';
        if (a.path && this.#store.backend.hostUploads && (await this.#store.api.fileOnDisk(acc, a.path))) {
            return heldFile(name, a.mime, { path: a.path, share: '', size: a.size, durationMs: a.duration ?? 0, adopted: a.path });
        }
        const bytes = await this.#store.heldAttachment(acc, a.url);
        return bytes ? again(new File([bytes], name, { type: a.mime })) : null;
    }
}

/** A file the chat was sent already goes as it went then: without its data, or with it where it was sent as a file (state/photo-out.ts). */
const again = asOriginal;

function noteOf(a: Attachment): NoteMark | undefined {
    if (a.kind !== 'voice' && a.kind !== 'video_note') return undefined;
    return { kind: a.kind, duration: a.duration ?? 0, ...(a.width && a.height ? { width: a.width, height: a.height } : {}) };
}

export function clearFiles(store: Store): ClearFiles {
    return store.feature('clear-files', (s) => new ClearFiles(s));
}
