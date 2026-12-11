import type { Message } from '../protocol/model.js';
import { keyArgs, keyOf, keyStamp, type MsgKey } from '../protocol/message-key.js';
import type { Mention } from '../protocol/generated/api.js';
import { messageAttachments, messageBody, stickerQuote, stickerWord } from '../protocol/model.js';
import type { Store } from './store.js';
import { attachDraftSync } from './draft-sync.js';
import type { SendOptions, ThreadSend } from '../protocol/api.js';
import { schedule } from './schedule.js';
import { fitMentions } from './mentions.js';
import { errorText, Observable } from './observable.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';
import { forwardWithComment, type ForwardPreview, type PendingForward } from './forward.js';
import { heldOf } from './held-file.js';
import { learnedLimit, longThreshold, partLimit, partMentions, splitMessage, textFile, textFileCaption } from './long-message.js';
import { accChatKey } from './per-account.js';

/**
 * What the composer holds for each chat: the half-written text, the message
 * being answered or edited, and the files queued to go with it -- the Qt
 * client's `ChatSession`, kept per chat so that leaving one and coming back
 * finds it as it was (`porting-from-qt.md` M).
 *
 * A reply and an edit are exclusive, as there. Editing stashes the draft it
 * displaces and gives it back when the edit is sent or cancelled; a second
 * edit straight after the first keeps the first stash, which is still the
 * reader's own words rather than the message being left.
 */

export interface ReplyTarget {
    /** The answered row's key (`message-key.ts`). */
    key: MsgKey;
    /** One line of what is being answered: its text, else its file's name. */
    body: string;
    outgoing: boolean;
    /** Who wrote it, as the row names them (`from_jid`). */
    author: string;
}

/** A file picked but not sent yet: the tray over the field (`ChatSession::attach`). */
export interface QueuedFile {
    id: string;
    file: File;
    name: string;
    size: number;
    mime: string;
    /** An object URL for an image, so the tray shows the picture. */
    preview: string;
}

export interface Draft {
    text: string;
    reply: ReplyTarget | null;
    /** The key of the own message being edited (`message-key.ts`), or ''. */
    editing: MsgKey;
    /**
     * The message being edited is a scheduled one (`schedule list`), not one
     * of the history: Send saves its words with `schedule edit`.
     */
    scheduled?: boolean;
    /**
     * The edit is of a media row's caption (`message set_caption`): Edit
     * caption or Add caption from its menu. Words or
     * none: an empty caption removes it.
     */
    caption?: boolean;
    tray: QueuedFile[];
    /**
     * Messages picked in the forward picker for this chat alone, waiting
     * over the composer for a comment (state/forward.ts): Send sends the
     * words, then them. Exclusive with a reply, as in Telegram; an edit
     * covers it while it is up and leaves it for after.
     */
    forward?: PendingForward | null;
    /**
     * When the words last changed, ms since the epoch: typed here, now;
     * taken from another device, its draft's stamp (0 when it had none).
     * The chat list shows a draft only while it is newer than the chat's
     * last message (`draftShown`).
     */
    at: number;
}

/** How long words go when the reader was asked (state/long-message.ts): as a text file, or split. */
export type LongWay = 'file' | 'split';

const EMPTY: Draft = { text: '', reply: null, editing: '', tray: [], at: 0 };
/** How long a scheduled send's reply banner is kept for a refusal: past any answer's timeout. */
export const REPLY_KEEP_MS = 120_000;

export class Drafts extends Observable {
    #store: Store;
    #drafts = new Map<string, Draft>();
    /** The draft an edit displaced, per chat; absent when no edit is up. */
    #stash = new Map<string, string>();
    #holding = 0;
    #dirty = false;
    #seq = 0;
    /** The sync's ears (`draft-sync.ts`): the words changed by typing; a send went out. */
    onText: ((acc: string, jid: string, text: string) => void) | null = null;
    onSent: ((acc: string, jid: string) => void) | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
    }

    get(acc: string, jid: string): Draft {
        return this.#drafts.get(accChatKey(acc, jid)) ?? EMPTY;
    }

    /** The words for a chat: typed (`at` now), or another device's (`at` its stamp). */
    setText(acc: string, jid: string, text: string, at = Date.now()): void {
        if (this.get(acc, jid).text === text) return;
        this.#put(acc, jid, { text, at });
        this.onText?.(acc, jid, text);
    }

    /**
     * The chat's draft proper, as the sync publishes it: during an edit the
     * words it displaced (the stash), not the edited message's -- those are
     * a correction on their way, never a draft (r14: published as one, a
     * pause in an edit sent the edited words to PEP, and once the edit went
     * the row's or the echo's copy put them back in the emptied field).
     */
    words(acc: string, jid: string): string {
        const k = accChatKey(acc, jid);
        return this.get(acc, jid).editing ? (this.#stash.get(k) ?? '') : this.get(acc, jid).text;
    }

    /**
     * Another device's words for a chat (`draft-sync.ts`): into the field,
     * or, while an edit holds it, into what the edit gives back.
     */
    setWords(acc: string, jid: string, text: string, at = Date.now()): void {
        if (this.get(acc, jid).editing) this.#stash.set(accChatKey(acc, jid), text);
        else this.setText(acc, jid, text, at);
    }

    /**
     * Run `fn`, telling the listeners once at the end rather than once per
     * draft it changes: the sync applies a whole list's drafts at a start,
     * and each of them would redraw the list and the chat.
     */
    batch(fn: () => void): void {
        this.#holding++;
        try {
            fn();
        } finally {
            this.#holding--;
            if (!this.#holding && this.#dirty) {
                this.#dirty = false;
                this.changed();
            }
        }
    }

    /** Answer a message: the banner goes up, the draft stays (a pending forward goes: one or the other). */
    replyTo(acc: string, jid: string, m: Message): void {
        this.cancelEdit(acc, jid);
        this.#dropThumb(this.get(acc, jid).forward);
        this.#put(acc, jid, {
            reply: { key: keyOf(m), body: label(m), outgoing: m.is_outgoing, author: m.from_jid ?? '' },
            forward: null,
        });
    }

    /**
     * Hold a forward over this chat's composer (`from`: the chat the
     * messages are in, on the same account): the bar goes up in place of a
     * reply, the words stay. A picture the page drew (`preview.src`, an
     * object URL its chat revokes when left) is copied into one of our own.
     */
    forward(acc: string, jid: string, from: string, keys: readonly MsgKey[], preview: ForwardPreview, files: Readonly<Record<MsgKey, number[]>> = {}): void {
        this.#dropThumb(this.get(acc, jid).forward);
        const { src, ...shown } = preview;
        const pending: PendingForward = { ...shown, chat: from, keys: [...keys], ...(Object.keys(files).length ? { files: { ...files } } : {}) };
        this.#put(acc, jid, { forward: pending, reply: null });
        if (!pending.thumb && src) void this.#copyThumb(acc, jid, pending, src);
    }

    /** Drop the forward waiting over this chat's composer. */
    cancelForward(acc: string, jid: string): void {
        const f = this.get(acc, jid).forward;
        if (!f) return;
        this.#dropThumb(f);
        this.#put(acc, jid, { forward: null });
    }

    async #copyThumb(acc: string, jid: string, pending: PendingForward, src: string): Promise<void> {
        let url = '';
        try {
            const blob = await (await fetch(src)).blob();
            url = URL.createObjectURL(blob);
        } catch {
            return;
        }
        // Still the same forward: else the copy has nobody to show it.
        if (this.get(acc, jid).forward !== pending) {
            URL.revokeObjectURL(url);
            return;
        }
        this.#put(acc, jid, { forward: { ...pending, thumb: url } });
    }

    #dropThumb(f: PendingForward | null | undefined): void {
        if (f?.thumb.startsWith('blob:')) URL.revokeObjectURL(f.thumb);
    }

    cancelReply(acc: string, jid: string): void {
        if (this.get(acc, jid).reply) this.#put(acc, jid, { reply: null });
    }

    /** Put an own message's words in the field; sending sends an edit (a file's: its caption, `editCaption`). */
    edit(acc: string, jid: string, m: Message): void {
        if (m.content?.type === 'media' && !m.sticker) return this.editCaption(acc, jid, m);
        const k = accChatKey(acc, jid);
        const d = this.get(acc, jid);
        if (!this.#stash.has(k)) this.#stash.set(k, d.text);
        this.#put(acc, jid, { reply: null, editing: keyOf(m), caption: false, scheduled: false, text: messageBody(m) });
    }

    /**
     * Put an own media row's caption in the field (none for Add caption);
     * sending sets it (`message set_caption`), and sending it empty removes it.
     */
    editCaption(acc: string, jid: string, m: Message): void {
        const k = accChatKey(acc, jid);
        const d = this.get(acc, jid);
        if (!this.#stash.has(k)) this.#stash.set(k, d.text);
        this.#put(acc, jid, { reply: null, editing: keyOf(m), caption: true, scheduled: false, text: messageBody(m) });
    }

    /**
     * Put a scheduled message's words in the field; Send saves them to it
     * (`schedule edit`). Its key is its stamp: a scheduled row has no id,
     * and the scheduler names it by stamp.
     */
    editScheduled(acc: string, jid: string, m: Message): void {
        const k = accChatKey(acc, jid);
        const d = this.get(acc, jid);
        if (!this.#stash.has(k)) this.#stash.set(k, d.text);
        this.#put(acc, jid, { reply: null, editing: `@${m.timestamp}`, scheduled: true, caption: false, text: messageBody(m) });
    }

    cancelEdit(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        if (!this.get(acc, jid).editing) return;
        const back = this.#stash.get(k) ?? '';
        this.#stash.delete(k);
        this.#put(acc, jid, { editing: '', scheduled: false, caption: false, text: back });
    }

    /**
     * Queue files for the next send, in the order they were picked. Each
     * goes up at once (state/staging.ts, as anotherim-swift does): Send
     * sends what went up, and waits for what is still going.
     */
    attach(acc: string, jid: string, files: Iterable<File>): void {
        const add = queueFiles(files, () => `q-${++this.#seq}`);
        if (add.length) this.#put(acc, jid, { tray: [...this.get(acc, jid).tray, ...add] });
        for (const q of add) this.#store.stageFile(acc, jid, q.id, q.file);
    }

    /** Whether any chat's tray holds this file. */
    holds(file: File): boolean {
        for (const d of this.#drafts.values()) if (d.tray.some((q) => q.file === file)) return true;
        return false;
    }

    unattach(acc: string, jid: string, id: string): void {
        const tray = this.get(acc, jid).tray;
        const gone = tray.find((f) => f.id === id);
        if (!gone) return;
        // Its upload stops, and what went up is never sent.
        dropQueued(this.#store, gone);
        this.#put(acc, jid, { tray: tray.filter((f) => f !== gone) });
    }

    /** A tile whose upload failed: up again. */
    restage(acc: string, jid: string, id: string): void {
        if (this.get(acc, jid).tray.some((f) => f.id === id)) this.#store.restageFile(id);
    }

    /** Whether Send would do anything: words, files in the tray, or a forward waiting. */
    canSend(acc: string, jid: string): boolean {
        const d = this.get(acc, jid);
        // A caption may be sent empty: that removes it.
        if (d.editing && d.caption) return true;
        return d.editing ? !!d.text.trim() : !!d.text.trim() || d.tray.length > 0 || !!d.forward;
    }

    /**
     * Send the open chat's draft, as `ChatSession::sendDraft`: an edit goes
     * out as an edit, a caption's as `set_caption`; two queued files or more
     * as one album and one file as a file, the words as their caption under
     * them and the reply on it (anotherim-desktop's captions);
     * words alone as a message, carrying the reply. The banner goes either
     * way: left up, it would thread the next message instead. A forward
     * waiting goes after whatever else is sent, the words being its comment
     * (state/forward.ts); it is not scheduled (the Send menu offers no
     * schedule while one waits), and goes with a sound whatever the words do.
     */
    /**
     * `words`: the body as the composer sends it, where that is not the
     * field's text (a typed `@Nick` goes as the plain nick, state/mentions.ts
     * `plainNickBody`, and `mentions` index those words); an edit always
     * sends the field's text.
     */
    send(acc: string, jid: string, mentions: Mention[] = [], opts: SendOptions = {}, long?: LongWay, words?: string): void {
        const d = this.get(acc, jid);
        let body = (d.editing && !d.caption) || words === undefined ? d.text.trim() : words;
        if (d.editing && d.caption) {
            const fit = fitMentions(body, mentions);
            this.#store.api.wire.message.set_caption({ acc, chat: jid, ...keyArgs(d.editing), caption: body, ...(fit.length ? { mentions: fit } : {}) }).catch((err: unknown) => {
                this.#store.ui.toast(errorText(err), 4000);
            });
            this.cancelEdit(acc, jid);
            return;
        }
        if (d.editing) {
            if (!body) return;
            if (d.scheduled) void schedule(this.#store).edit(acc, jid, keyStamp(d.editing), body);
            else {
                // An edit that did not go says so, never nothing.
                this.#store.api.messageEdit(acc, jid, d.editing, body).catch((err: unknown) => {
                    this.#store.ui.toast(t('Edit not sent: {reason}', { reason: reason(err) }), 4000);
                });
            }
            // The field gets back what the edit displaced.
            this.cancelEdit(acc, jid);
            return;
        }
        const fwd = d.forward ?? null;
        if (!body && !d.tray.length && !fwd) return;
        const replyTo = d.reply?.key ?? '';
        // A scheduled one may be refused at once; its reply banner is
        // remembered so `restore` can put it back as it was.
        // Kept a couple of minutes, past any answer's timeout: an accepted
        // one is never asked for again.
        const now = Date.now();
        for (const [k, r] of this.#replies) if (now - r.at > REPLY_KEEP_MS) this.#replies.delete(k);
        if (opts.at && d.reply) this.#replies.set(`${accChatKey(acc, jid)}\n${d.reply.key}`, { reply: d.reply, at: now });
        // Sent without sound or scheduled (the Send button's menu): the
        // options go with the files and their caption too (libtacky sends a
        // scheduled caption a second after its file); a plain send is
        // called as it always was.
        const plain = !opts.silent && !opts.at && !opts.spoiler && opts.linkPreview !== false;
        // Long words (state/long-message.ts), as the reader chose: a text
        // file among the files, its first line the caption; or numbered
        // parts after the files, the reply on the first thing sent.
        const files = d.tray.map((f) => f.file);
        let parts: ReturnType<typeof splitMessage> = [];
        if (long === 'file' && body) {
            files.push(textFile(body));
            body = textFileCaption(body);
            mentions = [];
        } else if (long === 'split' && body) {
            parts = splitMessage(body, partLimit(longThreshold(learnedLimit(acc))));
            body = '';
        }
        sendQueued(this.#store, d.tray, files, body, replyTo, mentions, plain ? {} : opts);
        if (body && !files.length) {
            if (plain) this.#store.send(body, replyTo, mentions);
            else this.#store.send(body, replyTo, mentions, opts);
        }
        parts.forEach((p, i) => {
            const reply = i === 0 && !files.length ? replyTo : '';
            // Scheduled, each a second after the one before, so they arrive in order.
            const at = opts.at ? { at: opts.at + i * 1_000_000 } : {};
            const o = { ...opts, ...at };
            if (plain) this.#store.send(p.text, reply, partMentions(mentions, p));
            else this.#store.send(p.text, reply, partMentions(mentions, p), o);
        });
        // A scheduled send leaves the forward waiting: it cannot be scheduled.
        const forwarding = !!fwd && !opts.at;
        if (fwd && forwarding) {
            // The words went above (with their mentions): the forwards alone now.
            forwardWithComment(this.#store, acc, fwd.chat, fwd.keys, jid, '', fwd.files);
            this.#dropThumb(fwd);
        }
        this.#put(acc, jid, { text: '', tray: [], reply: null, forward: forwarding ? null : fwd });
        this.onSent?.(acc, jid);
    }

    /** Reply banners of scheduled sends not answered yet, by chat and the answered row's key. */
    #replies = new Map<string, { reply: ReplyTarget; at: number }>();

    /**
     * A scheduled message the backend refused at once (store.ts,
     * `onScheduleRestore`): its words,
     * files and reply go back into the chat's composer. Words typed since
     * stay, after the refused ones; files picked since stay, after them; a
     * reply begun since wins over the old one. An edit up in the chat is
     * left alone: what it displaced (the stash) gets the words instead.
     */
    restore(sent: { acc: string; chat: string; body: string; replyTo: MsgKey; files: readonly File[] }): void {
        const { acc, chat } = sent;
        const k = accChatKey(acc, chat);
        const reply = sent.replyTo ? this.#replies.get(`${k}\n${sent.replyTo}`)?.reply : undefined;
        if (sent.replyTo) this.#replies.delete(`${k}\n${sent.replyTo}`);
        const join = (old: string) => (sent.body && old.trim() ? `${sent.body}\n${old}` : sent.body || old);
        const d = this.get(acc, chat);
        if (d.editing) {
            this.#stash.set(k, join(this.#stash.get(k) ?? ''));
        } else {
            this.#put(acc, chat, {
                text: join(d.text),
                at: Date.now(),
                reply: d.reply ?? reply ?? (sent.replyTo ? { key: sent.replyTo, body: '', outgoing: false, author: '' } : null),
            });
        }
        if (sent.files.length) {
            const before = this.get(acc, chat).tray;
            this.#put(acc, chat, { tray: [] });
            this.attach(acc, chat, sent.files);
            this.#put(acc, chat, { tray: [...this.get(acc, chat).tray, ...before] });
        }
        this.onText?.(acc, chat, this.get(acc, chat).text);
    }

    /**
     * The chat `from` is `to` from now on (`chatlist <Moved>`: a room's
     * private chat following its occupant to a new nick): its draft, reply,
     * edit and tray go with it, unless `to` holds a draft of its own. The
     * sync hears both: the words under `to`, nothing under `from`.
     */
    move(acc: string, from: string, to: string): void {
        if (from === to) return;
        const k = accChatKey(acc, from);
        const d = this.#drafts.get(k);
        const stash = this.#stash.get(k);
        this.#drafts.delete(k);
        this.#stash.delete(k);
        const there = this.get(acc, to);
        if (d && !there.text && !there.tray.length && !there.editing && !there.reply) {
            if (stash !== undefined) this.#stash.set(accChatKey(acc, to), stash);
            this.#put(acc, to, d);
            this.onText?.(acc, to, this.words(acc, to));
        }
        if (d) this.onText?.(acc, from, '');
    }

    #put(acc: string, jid: string, part: Partial<Draft>): void {
        this.#drafts.set(accChatKey(acc, jid), { ...this.get(acc, jid), ...part });
        if (this.#holding) this.#dirty = true;
        else this.changed();
    }

}

/**
 * Whether a chat's draft is what its row shows: there are words, and they
 * are newer than the chat's last message (`lastTs`, microseconds; 0 for
 * none). A message that came in after the draft was written is the news,
 * so the row shows it; the field keeps the draft either way. A draft with no stamp is older than any
 * message.
 *
 * And a chat with unread messages (`unread`) shows its message whatever the
 * draft's stamp says: words are
 * typed into an open chat, which reads it, so an unread message came after
 * them -- however the stamps compare, a draft stamped again when it was
 * loaded (another device's, read back at a reconnect) included.
 */
export function draftShown(text: string, at: number, lastTs: number, unread = 0): boolean {
    if (!text || unread > 0) return false;
    return !lastTs || at >= lastTs / 1000;
}

/** What a message reads as in a banner (a reply's, a thread's head): its words, else its file; a sticker "😀 Sticker". */
export function label(m: Message): string {
    if (m.sticker && !m.retracted) return stickerQuote(m.content?.caption ?? m.content?.body ?? '');
    return copyText(m);
}

/**
 * What a message puts on the clipboard (the menu's Copy, a selection's):
 * its words, else its file; a sticker its emoji alone (or "Sticker" when
 * its name is none) -- not the banner's "😀 Sticker".
 */
export function copyText(m: Message): string {
    if (m.sticker && !m.retracted) return stickerWord(m);
    const body = messageBody(m);
    if (body) return body;
    return messageAttachments(m)[0]?.name ?? '';
}

/**
 * Files picked for a composer's tray (the chat's, a thread's): each with an
 * object URL of a picture for its tile, a share the shell holds with its
 * own picture. The caller puts them in its tray and up at once
 * (`Store.stageFile`, state/staging.ts).
 */
export function queueFiles(files: Iterable<File>, nextId: () => string): QueuedFile[] {
    const add: QueuedFile[] = [];
    for (const file of files) {
        add.push({
            id: nextId(),
            file,
            name: file.name,
            size: file.size,
            mime: file.type,
            // A share the shell holds (held-file.ts) brings its own picture.
            preview: file.type.startsWith('image/') ? (heldOf(file) ? (heldOf(file)!.preview?.dataUrl ?? '') : URL.createObjectURL(file)) : '',
        });
    }
    return add;
}

/** A tile taken out of a tray: its picture let go, its early upload stopped and never sent. */
export function dropQueued(store: Store, q: QueuedFile): void {
    if (q.preview.startsWith('blob:')) URL.revokeObjectURL(q.preview);
    store.unstageFile(q.id);
}

/**
 * A tray's files sent, the chat's composer's and a thread's alike: two or
 * more as one album and one as a file, the words as their caption and the
 * reply on it; `opts` the Send menu's (none for a plain send) and a
 * thread's (`thread`, `threadParent`). The tiles' pictures go, and a file
 * the send did not take is not left going up for nobody.
 */
export function sendQueued(
    store: Store,
    tray: readonly QueuedFile[],
    files: File[],
    body: string,
    replyTo: MsgKey,
    mentions: Mention[],
    opts: SendOptions & ThreadSend = {},
): void {
    const plain = !Object.keys(opts).length;
    // A spoiler (XEP-0382) goes file by file, each veiled, the words under
    // the first: libtacky's album takes no spoiler.
    if (files.length >= 2 && !opts.spoiler) {
        if (plain) store.sendAlbum(files, body, replyTo, mentions);
        else store.sendAlbum(files, body, replyTo, mentions, opts);
    } else if (files.length) {
        store.sendFile(files, plain ? { caption: body, replyTo, mentions } : { caption: body, replyTo, mentions, ...opts });
    }
    for (const f of tray) if (f.preview.startsWith('blob:')) URL.revokeObjectURL(f.preview);
    // Send took what went up (`Store.sendFile`, `sendAlbum`).
    for (const f of tray) store.unstageFile(f.id);
}

/** The store's one `Drafts`. */
export function drafts(store: Store): Drafts {
    return store.feature('drafts', (s) => {
        const d = new Drafts(s);
        // The PEP half (NOTIFY.md §3) rides on the same object.
        attachDraftSync(s, d);
        // A scheduled send refused at once comes back into its composer.
        s.onScheduleRestore = (sent) => d.restore(sent);
        return d;
    });
}
