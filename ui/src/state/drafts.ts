import type { Message } from '../protocol/model.js';
import { captionKey, eventKey, keyArgs, keyOf, type MsgKey } from '../protocol/message-key.js';
import type { Mention } from '../protocol/generated/api.js';
import { messageAttachments, messageBody, stickerQuote, stickerWord } from '../protocol/model.js';
import { heldBack } from './mux-rights.js';
import type { Store } from './store.js';
import { attachDraftSync } from './draft-sync.js';
import type { SendOptions, ThreadSend } from '../protocol/api.js';
import { fitMentions } from './mentions.js';
import { errorText, Observable } from './observable.js';
import { reason } from './reason.js';
import { t } from '../i18n/index.js';
import { forwardWithComment, type ForwardPreview, type PendingForward } from './forward.js';
import { heldOf, untyped } from './held-file.js';
import { asOriginal, asOriginalToo, isPicture, jpegOf, lookAt } from './photo-out.js';
import { localUrl } from './attachments.js';
import { learnedLimit, longThreshold, partLimit, partMentions, splitMessage, textFile, textFileCaption } from './long-message.js';
import { attachDraftFiles, type CloudState, type DraftFiles } from './draft-files.js';
import { fileWords } from './file-words.js';
import type { OmemoChats } from './omemo-chat.js';
import { ownChanges, refusalOf } from './own-changes.js';
import { accChatKey } from './per-account.js';
import { isMainWindow } from './windows.js';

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
 *
 * Nothing here throws typed words away for good (the owner, 2026-12-16): an
 * edit left for a reply or another edit keeps its changed words as that
 * message's edit draft (`#kept`), given back when it is edited again; a
 * correction that did not go comes back as the edit it was; an edit whose
 * message was retracted leaves its words as a plain draft (`editGone`); and
 * words put in from outside go after the draft (`addWords`). Only a cancel
 * of a changed edit asks first (`dropEdit`). The edit up in a chat outlives
 * a restart on this device (`draft-sync.ts` EDIT_DRAFTS).
 */

export interface ReplyTarget {
    /** The answered row's key (`message-key.ts`). */
    key: MsgKey;
    /** One line of what is being answered: its text, else its file's name. */
    body: string;
    outgoing: boolean;
    /** Who wrote it, as the row names them (`from_jid`). */
    author: string;
    /** Its stanza ids (`server_id`, `own_id`, `origin_id`), which an <Expired> may name it by. */
    ids?: string[];
}

/** What stands over a draft's field besides an edit: the message it answers, or the ones it forwards. */
export interface DraftBar {
    reply?: ReplyTarget;
    forward?: PendingForward;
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
    /** The file is not here (state/draft-files.ts): attached on another device, `file` standing in for it. */
    cloud?: CloudState;
    /** When it was attached there. */
    at?: number;
    /** It is being fetched: how much of it is here, 0 to 1. */
    loading?: number;
}

export interface Draft {
    text: string;
    reply: ReplyTarget | null;
    /** The key of the own message being edited (`message-key.ts`), or ''. */
    editing: MsgKey;
    /**
     * The edit is of a media row's caption (`message set_caption`): Edit
     * caption or Add caption from its menu. Words or
     * none: an empty caption removes it.
     */
    caption?: boolean;
    /** The edited message's own words when the edit began: what "changed" is against. */
    orig?: string;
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

/** An edit in progress as kept across a restart: the message's key, the words in the field, the message's own. */
export interface EditDraft {
    key: MsgKey;
    text: string;
    orig: string;
    caption?: boolean;
}

function keptKey(chat: string, key: MsgKey): string {
    return `${chat}\u001f${key}`;
}

/** How long words go when the reader was asked (state/long-message.ts): as a text file, or split. */
export type LongWay = 'file' | 'split';

/** How many of the corrections sent keep their words, against a refusal. */
const EDITS_HELD = 50;

const EMPTY: Draft = { text: '', reply: null, editing: '', tray: [], at: 0 };

export class Drafts extends Observable {
    #store: Store;
    #drafts = new Map<string, Draft>();
    /** The draft an edit displaced, per chat; absent when no edit is up. */
    #stash = new Map<string, string>();
    /** Edits left with changed words (a reply or another edit begun), per chat and message: their words. */
    #kept = new Map<string, string>();
    /** The last corrections sent, per chat and message: their words, should one come back refused. */
    #edits = new Map<string, EditDraft>();
    #holding = 0;
    #dirty = false;
    #seq = 0;
    /** The sync's ears (`draft-sync.ts`): the words changed by typing; a send went out. */
    onText: ((acc: string, jid: string, text: string) => void) | null = null;
    onSent: ((acc: string, jid: string) => void) | null = null;
    /** The words in the field were sent and are held: they are kept as the draft now, before the field empties. */
    onHeld: ((acc: string, jid: string) => void) | null = null;
    /** The edit up in a chat began, changed or ended (`draft-sync.ts` keeps it on this device). */
    onEdit: ((acc: string, jid: string) => void) | null = null;
    /** The bar over the field changed, a reply or a forward put up or taken off (`draft-sync.ts` keeps it on this device). */
    onBar: ((acc: string, jid: string) => void) | null = null;

    /** The trays' files on the account's other devices (state/draft-files.ts). */
    files: DraftFiles | null = null;

    constructor(store: Store) {
        super();
        this.#store = store;
        fileWords(store).back = (k) => this.restore({ acc: k.acc, chat: k.jid, body: k.text, replyTo: '', files: [], reply: k.reply ?? null });
        // The message a reply is to going -- retracted (a room's moderation
        // too), deleted here, expired, its row removed, the chat cleared --
        // takes the reply off the draft; the words stay (UI audit K96).
        const on = (name: string, gone: (args: Record<string, unknown>, key: MsgKey, reply: ReplyTarget) => boolean) =>
            store.backend.on('message', name, (args) => this.#replyGone(String(args.acc ?? ''), String(args.jid ?? args.chat ?? ''), (k, r) => gone(args, k, r)));
        on('Retracted', (a, k) => eventKey(a) === k);
        on('Edited', (a, k) => {
            const m = a.message as Message | undefined;
            return !!m?.retracted && keyOf(m) === k;
        });
        // A row <Removed> may come straight back: an unreadable run moved to
        // a newer stamp, a row relocated, each a <New> under the same id
        // next (history.ts; libtacky's HANDBOOK: "which comes next as
        // <New>"). The reply then stays, on the row's new key; any other
        // event of that chat next and it goes (RVK-7). The chat's next event
        // decides, however late it comes and whatever task the transport
        // hands it over in: no timer races it (RVL-8).
        store.backend.on('message', null, (a, _module, name) => {
            if (name === 'Removed') this.#rowRemoved(a);
            else if (name === 'New') this.#rowBack(a);
            else this.#settle(accChatKey(String(a.acc ?? ''), String(a.jid ?? a.chat ?? '')), false);
        });
        // By its key, else by a stanza id (`id`), as history.ts takes the row (RVK-6).
        on('Expired', (a, k, r) => eventKey(a, 'message_id') === k || (typeof a.id === 'string' && a.id !== '' && (a.id === k || !!r.ids?.includes(a.id))));
        on('Deleted', (a, k) => Array.isArray(a.ids) && a.ids.map(String).includes(k));
        on('Cleared', () => true);
        // Told after its row is back to what it said (its <Edited>).
        ownChanges(store);
        store.backend.on('message', 'EditRefused', (a) => {
            if (refusalOf(a).change === 'edit') void this.#editRefused(String(a.acc ?? ''), String(a.jid ?? ''), eventKey(a));
        });
    }

    /**
     * A correction that had been taken came back refused, minutes later or
     * after a restart (state/own-changes.ts says so on its row): its words up
     * as the edit it was where the field is free, else kept for its message,
     * whose Edit brings them back. The words are the page's own, or the
     * message's history's: libtacky keeps the refused form there, before the
     * one it put back.
     */
    async #editRefused(acc: string, jid: string, key: MsgKey): Promise<void> {
        if (!acc || !jid || !key) return;
        const k = keptKey(accChatKey(acc, jid), key);
        let was = this.#edits.get(k);
        this.#edits.delete(k);
        if (was) ownChanges(this.#store).take(acc, jid, key);
        else {
            // Another window's words are not here: the main one alone looks for them, unless that window is there.
            if (!isMainWindow()) return;
            const forms = await this.#store.api.messageRevisions(acc, jid, key).catch(() => []);
            const [refused, back] = forms.slice(-2);
            if (!refused?.body || back?.kind !== 'edit' || ownChanges(this.#store).taken(acc, jid, key)) return;
            // A caption is a row of its own, folded into its file's.
            const media = this.#store.state.messages.find((m) => captionKey(m) === key);
            was = { key: media ? keyOf(media) : key, text: refused.body, orig: back.body, ...(media ? { caption: true } : {}) };
        }
        if (was.key !== key) ownChanges(this.#store).refile(acc, jid, key, was.key);
        const d = this.get(acc, jid);
        // Edited again meanwhile: the newer words stand.
        if (d.editing === was.key || this.#kept.has(keptKey(accChatKey(acc, jid), was.key))) return;
        if (d.editing || d.text.trim() || d.tray.length || d.reply || d.forward) {
            this.#kept.set(keptKey(accChatKey(acc, jid), was.key), was.text);
            this.changed();
        } else this.#unsent(acc, jid, was);
    }

    /** Our correction goes to libtacky: its words kept a while, before the answer, which a refusal may overtake; and its row noted should it wait. */
    #editing(acc: string, jid: string, e: EditDraft, id: MsgKey, sent: Promise<unknown>): Promise<void> {
        const k = keptKey(accChatKey(acc, jid), id);
        this.#edits.delete(k);
        this.#edits.set(k, e);
        if (this.#edits.size > EDITS_HELD) this.#edits.delete(this.#edits.keys().next().value!);
        return sent.then(
            () => ownChanges(this.#store).made(acc, jid, e.key, 'edit'),
            (err: unknown) => {
                this.#edits.delete(k);
                throw err;
            },
        );
    }

    /** Replies whose row <Removed> took, by chat: the id it may come back under, until the chat's next event. */
    #moving = new Map<string, { acc: string; jid: string; id: string; key: MsgKey }>();

    #rowRemoved(a: Record<string, unknown>): void {
        const acc = String(a.acc ?? '');
        const jid = String(a.jid ?? a.chat ?? '');
        const k = accChatKey(acc, jid);
        // Another row of the chat removed first: the moving one did not come back.
        this.#settle(k, false);
        const reply = jid ? this.get(acc, jid).reply : null;
        const ts = Number(a.timestamp ?? 0) || 0;
        if (!reply || (reply.key !== eventKey(a) && reply.key !== (ts ? `@${ts}` : ''))) return;
        const id = typeof a.id === 'string' ? a.id : '';
        if (!id) {
            this.#replyGone(acc, jid, (key) => key === reply.key);
            return;
        }
        this.#moving.set(k, { acc, jid, id, key: reply.key });
    }

    #rowBack(a: Record<string, unknown>): void {
        const k = accChatKey(String(a.acc ?? ''), String(a.jid ?? a.chat ?? ''));
        const mv = this.#moving.get(k);
        if (!mv) return;
        const m = a.message as Message | undefined;
        if (m && m.id === mv.id) this.#settle(k, true, keyOf(m));
        else this.#settle(k, false);
    }

    /** A moving reply's row came back (on `key`), or did not: the reply follows it, or goes. */
    #settle(k: string, back: boolean, key = ''): void {
        const mv = this.#moving.get(k);
        if (!mv) return;
        this.#moving.delete(k);
        const reply = this.get(mv.acc, mv.jid).reply;
        if (!reply || reply.key !== mv.key) return;
        if (back) {
            if (key !== reply.key) this.#put(mv.acc, mv.jid, { reply: { ...reply, key } });
        } else this.#replyGone(mv.acc, mv.jid, (x) => x === mv.key);
    }

    /** The reply up in a chat (every chat of the account for `jid` '') is to a message gone: it ends, the words staying. */
    #replyGone(acc: string, jid: string, gone: (key: MsgKey, reply: ReplyTarget) => boolean): void {
        const own = jid ? accChatKey(acc, jid) : accChatKey(acc, '');
        for (const [k, d] of [...this.#drafts]) {
            if (!d.reply || !(jid ? k === own : k.startsWith(own)) || !gone(d.reply.key, d.reply)) continue;
            this.#put(acc, k.slice(acc.length + 1), { reply: null });
        }
    }

    get(acc: string, jid: string): Draft {
        return this.#drafts.get(accChatKey(acc, jid)) ?? EMPTY;
    }

    /** The words for a chat: typed (`at` now), or another device's (`at` its stamp). */
    setText(acc: string, jid: string, text: string, at = Date.now()): void {
        if (this.get(acc, jid).text === text) return;
        this.#put(acc, jid, { text, at });
        this.onText?.(acc, jid, text);
        if (this.get(acc, jid).editing) this.onEdit?.(acc, jid);
    }

    /**
     * Words put in from outside (an app's "Put it in the message box", a
     * share): after the chat's draft on a line of their own, never over it;
     * during an edit, after the draft the edit parked.
     */
    addWords(acc: string, jid: string, words: string): void {
        if (!words) return;
        const join = (had: string) => (had.trim() ? `${had.replace(/\s+$/, '')}\n${words}` : words);
        const k = accChatKey(acc, jid);
        if (this.get(acc, jid).editing) {
            this.#stash.set(k, join(this.#stash.get(k) ?? ''));
            this.onText?.(acc, jid, this.words(acc, jid));
        } else this.setText(acc, jid, join(this.get(acc, jid).text));
    }

    /** Whether the edit up in the chat holds words other than its message's own. */
    editChanged(acc: string, jid: string): boolean {
        const d = this.get(acc, jid);
        return !!d.editing && d.text !== (d.orig ?? d.text);
    }

    /** The edit up in the chat, as kept across a restart; null for none. */
    editDraft(acc: string, jid: string): EditDraft | null {
        const d = this.get(acc, jid);
        if (!d.editing) return null;
        return { key: d.editing, text: d.text, orig: d.orig ?? d.text, ...(d.caption ? { caption: true } : {}) };
    }

    /**
     * An edit kept from the last run (or a correction that did not go): up
     * in the chat again, the chat's draft parked as any edit parks it. A
     * chat with an edit of its own up already keeps that one, and this one's
     * words are kept for its message.
     */
    restoreEdit(acc: string, jid: string, e: EditDraft): void {
        const k = accChatKey(acc, jid);
        const d = this.get(acc, jid);
        if (d.editing === e.key) return;
        if (d.editing) {
            if (e.text !== e.orig) this.#kept.set(keptKey(k, e.key), e.text);
            return;
        }
        if (!this.#stash.has(k)) this.#stash.set(k, d.text);
        this.#put(acc, jid, { reply: null, editing: e.key, caption: !!e.caption, text: e.text, orig: e.orig });
        this.onEdit?.(acc, jid);
    }

    /** The reply or forward of the last run back over the field, unless something stands there already. */
    restoreBar(acc: string, jid: string, bar: DraftBar): void {
        const d = this.get(acc, jid);
        if (d.editing || d.reply || d.forward) return;
        this.#put(acc, jid, bar.reply ? { reply: bar.reply } : { forward: bar.forward ?? null });
    }

    /**
     * The message being edited was retracted: the edit ends, its changed
     * words staying as a plain draft after the parked one (unchanged, they
     * were the message's own and go with it).
     */
    editGone(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        const d = this.get(acc, jid);
        if (!d.editing) return;
        const words = this.editChanged(acc, jid) ? d.text : '';
        const back = this.#stash.get(k) ?? '';
        this.#stash.delete(k);
        this.#kept.delete(keptKey(k, d.editing));
        const text = back.trim() && words ? `${back.replace(/\s+$/, '')}\n${words}` : back || words;
        this.#put(acc, jid, { editing: '', caption: false, orig: undefined, text, at: Date.now() });
        this.onText?.(acc, jid, text);
        this.onEdit?.(acc, jid);
    }

    /** An edit left for something else (a reply, another edit): its changed words kept for its message. */
    #park(acc: string, jid: string): void {
        const d = this.get(acc, jid);
        if (this.editChanged(acc, jid)) this.#kept.set(keptKey(accChatKey(acc, jid), d.editing), d.text);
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
        this.#park(acc, jid);
        this.#endEdit(acc, jid);
        this.#dropThumb(this.get(acc, jid).forward);
        this.#put(acc, jid, {
            reply: { key: keyOf(m), body: label(m), outgoing: m.is_outgoing, author: m.from_jid ?? '', ids: [m.server_id, m.own_id, m.origin_id].filter((x): x is string => !!x) },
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
        this.#begin(acc, jid, m, false);
    }

    /**
     * An edit begins: the draft parked (once), the edit up before it kept
     * for its message, and this message's own kept words, if any, back in
     * the field. Picked again while up, the edit keeps its words.
     */
    #begin(acc: string, jid: string, m: Message, caption: boolean): void {
        const k = accChatKey(acc, jid);
        const d = this.get(acc, jid);
        const key = keyOf(m);
        if (d.editing === key) return;
        if (d.editing) this.#park(acc, jid);
        if (!this.#stash.has(k)) this.#stash.set(k, d.text);
        const orig = messageBody(m);
        const kept = this.#kept.get(keptKey(k, key));
        this.#kept.delete(keptKey(k, key));
        this.#put(acc, jid, { reply: null, editing: key, caption, text: kept ?? orig, orig });
        this.onEdit?.(acc, jid);
    }

    /**
     * Put an own media row's caption in the field (none for Add caption);
     * sending sets it (`message set_caption`), and sending it empty removes it.
     */
    editCaption(acc: string, jid: string, m: Message): void {
        this.#begin(acc, jid, m, true);
    }

    /**
     * The edit ends, its words dropped (sent, or the reader said Discard,
     * `dropEdit`): the field gets back the draft it parked.
     */
    cancelEdit(acc: string, jid: string): void {
        const d = this.get(acc, jid);
        if (d.editing) {
            this.#kept.delete(keptKey(accChatKey(acc, jid), d.editing));
            ownChanges(this.#store).settle(acc, jid, d.editing);
        }
        this.#endEdit(acc, jid);
    }

    #endEdit(acc: string, jid: string): void {
        const k = accChatKey(acc, jid);
        if (!this.get(acc, jid).editing) return;
        const back = this.#stash.get(k) ?? '';
        this.#stash.delete(k);
        this.#put(acc, jid, { editing: '', caption: false, orig: undefined, text: back });
        this.onEdit?.(acc, jid);
    }

    /** A correction (or a caption) that did not go: back up as the edit it was, or kept for its message. */
    #unsent(acc: string, jid: string, e: EditDraft): void {
        this.restoreEdit(acc, jid, e);
    }

    /**
     * Queue files for the next send, in the order they were picked. Each
     * goes up at once (state/staging.ts, as anotherim-swift does): Send
     * sends what went up, and waits for what is still going.
     */
    attach(acc: string, jid: string, files: Iterable<File>): boolean {
        // Whatever way it came in: picked, pasted, dropped, shared.
        if (heldBack(this.#store, acc, jid, 'attach')) {
            // What watches for files taken back out (drop-holds.ts, share-in.ts) looks again.
            queueMicrotask(() => this.changed());
            return false;
        }
        const add = queueFiles(files, () => `q-${++this.#seq}`);
        if (add.length) this.#put(acc, jid, { tray: [...this.get(acc, jid).tray, ...add] });
        this.files?.added(acc, jid, add);
        for (const q of add) this.#store.stageFile(acc, jid, q.id, q.file);
        return true;
    }

    /** A tile of another device's file: drawn anew where it stands, else put in, those files among themselves by when they were attached. */
    putTile(acc: string, jid: string, q: QueuedFile): void {
        const tray = [...this.get(acc, jid).tray];
        const at = tray.findIndex((x) => x.id === q.id);
        const later = tray.findIndex((x) => x.cloud && (x.at ?? 0) > (q.at ?? 0));
        if (at >= 0) tray[at] = q;
        else tray.splice(later < 0 ? tray.length : later, 0, q);
        this.#put(acc, jid, { tray });
    }

    /** A tile whose file left the draft on another device. */
    dropTile(acc: string, jid: string, id: string): void {
        const { tray } = this.get(acc, jid);
        const gone = tray.find((q) => q.id === id);
        if (!gone) return;
        dropQueued(this.#store, gone);
        this.#put(acc, jid, { tray: tray.filter((q) => q !== gone) });
    }

    /** Another file in a tile's place, in whichever chat's tray it is now (the picture edited, state/picture-edit.ts): whether there was one. */
    replace(id: string, file: File): boolean {
        for (const [k, d] of this.#drafts) {
            const tray = replaceQueued(d.tray, id, file, () => `q-${++this.#seq}`);
            if (!tray) continue;
            const [acc, jid] = [k.slice(0, k.indexOf('\n')), k.slice(k.indexOf('\n') + 1)];
            this.#put(acc, jid, { tray });
            dropQueued(this.#store, d.tray.find((q) => q.id === id)!);
            const now = tray.find((q) => q.file === file)!;
            this.files?.takenOut(id);
            this.files?.added(acc, jid, [now]);
            this.#store.stageFile(acc, jid, now.id, file);
            return true;
        }
        return false;
    }

    /** Whether any chat's tray holds this file. */
    holds(file: File): boolean {
        for (const d of this.#drafts.values()) if (d.tray.some((q) => q.file === file)) return true;
        return false;
    }

    /** An account logged out: its chats' drafts gone, their trays' files let go. */
    forgetAccount(acc: string): void {
        for (const [k, d] of [...this.#drafts]) {
            if (!k.startsWith(`${acc}\n`)) continue;
            this.#drafts.delete(k);
            for (const q of d.tray) dropQueued(this.#store, q);
        }
        // The words an edit parked or left behind, too.
        for (const m of [this.#stash, this.#kept, this.#edits]) for (const k of [...m.keys()]) if (k.startsWith(`${acc}\n`)) m.delete(k);
        this.changed();
    }

    unattach(acc: string, jid: string, id: string): void {
        const tray = this.get(acc, jid).tray;
        const gone = tray.find((f) => f.id === id);
        if (!gone) return;
        // Its upload stops, and what went up is never sent.
        dropQueued(this.#store, gone);
        this.files?.takenOut(id);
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
     * (state/forward.ts), and goes with a sound whatever the words do.
     */
    /**
     * `words`: the body as the composer sends it, where that is not the
     * field's text (a typed `@Nick` goes as the plain nick, state/mentions.ts
     * `plainNickBody`, and `mentions` index those words); an edit always
     * sends the field's text.
     */
    send(acc: string, jid: string, mentions: Mention[] = [], given: ComposerSend = {}, long?: LongWay, words?: string): void {
        const { original, ...opts } = given;
        const d = this.get(acc, jid);
        let body = (d.editing && !d.caption) || words === undefined ? d.text.trim() : words;
        if (d.editing && d.caption) {
            const fit = fitMentions(body, mentions);
            const was = this.editDraft(acc, jid)!;
            // A refusal names the caption's own row, once there is one.
            const media = this.#store.state.messages.find((m) => keyOf(m) === d.editing);
            const sent = this.#store.api.wire.message.set_caption({ acc, chat: jid, ...keyArgs(d.editing), caption: body, ...(fit.length ? { mentions: fit } : {}) });
            this.#editing(acc, jid, was, (media && captionKey(media)) || was.key, sent).catch((err: unknown) => {
                this.#store.ui.toast(errorText(err), 4000);
                this.#unsent(acc, jid, was);
            });
            this.cancelEdit(acc, jid);
            return;
        }
        if (d.editing) {
            if (!body) return;
            // An edit that did not go says so, never nothing, and its words
            // come back to be sent again.
            const was = this.editDraft(acc, jid)!;
            this.#editing(acc, jid, was, was.key, this.#store.api.messageEdit(acc, jid, d.editing, body)).catch((err: unknown) => {
                this.#store.ui.toast(t('Edit not sent: {reason}', { reason: reason(err) }), 4000);
                this.#unsent(acc, jid, was);
            });
            // The field gets back what the edit displaced.
            this.cancelEdit(acc, jid);
            return;
        }
        const fwd = d.forward ?? null;
        // A file that is not here stays in the draft: the person was told (`askWithoutCloud`).
        const goes = (q: QueuedFile) => !q.cloud || !!this.files?.sendable(q.id);
        const tray = d.tray.filter(goes);
        if (!body && !tray.length && !fwd) return;
        // The right to send files went since they were attached, or came from another device: all of it stays.
        if ((tray.length || long === 'file' || fwd?.withFiles) && heldBack(this.#store, acc, jid, 'attach')) return;
        const replyTo = d.reply?.key ?? '';
        // Sent without sound (the Send button's menu): the options go with
        // the files and their caption too; a plain send is called as it
        // always was.
        const plain = !opts.silent && !opts.spoiler && opts.linkPreview !== false;
        // Long words (state/long-message.ts), as the reader chose: a text
        // file among the files, its first line the caption; or numbered
        // parts after the files, the reply on the first thing sent.
        const files = asPicked(tray, tray.map((q) => this.files?.fileOf(q) ?? q.file), original);
        // The tiles' entries are told what goes for them.
        const from = [...files];
        let sent: { file: File; text: string } | null = null;
        let parts: ReturnType<typeof splitMessage> = [];
        if (long === 'file' && body) {
            sent = { file: textFile(body), text: body };
            files.push(sent.file);
            body = textFileCaption(body);
            mentions = [];
        } else if (long === 'split' && body) {
            parts = splitMessage(body, partLimit(longThreshold(learnedLimit(acc))));
            body = '';
        }
        sendQueued(this.#store, tray, files, body, replyTo, mentions, plain ? {} : opts);
        if (body && !files.length) {
            if (plain) this.#store.send(body, replyTo, mentions);
            else this.#store.send(body, replyTo, mentions, opts);
        }
        parts.forEach((p, i) => {
            const reply = i === 0 && !files.length ? replyTo : '';
            if (plain) this.#store.send(p.text, reply, partMentions(mentions, p));
            else this.#store.send(p.text, reply, partMentions(mentions, p), opts);
        });
        if (fwd) {
            // The words went above (with their mentions): the forwards alone now.
            forwardWithComment(this.#store, acc, fwd.chat, fwd.keys, jid, '', fwd.files);
            this.#dropThumb(fwd);
        }
        // A first line held for a moment (state/omemo-chat.ts `holdFirst`) stays the chat's draft until it goes: a process that ends meanwhile loses nothing.
        const held = this.#store.peekFeature<OmemoChats>('omemo-chat')?.afterHeld(acc, jid, () => {
            this.onSent?.(acc, jid);
            const typed = this.words(acc, jid);
            if (typed) this.onText?.(acc, jid, typed);
        });
        if (held) this.onHeld?.(acc, jid);
        this.#put(acc, jid, { text: '', tray: d.tray.filter((q) => !goes(q)), reply: null, forward: null });
        tray.forEach((q, i) => this.files?.sent(q.id, from[i]!));
        // The words stay saved until libtacky has their file, and are the field's again should its row be taken away: with the reply, where no other file went with it.
        if (sent) fileWords(this.#store).keep(sent.file, { acc, jid, text: sent.text, reply: files.length === 1 ? d.reply : null });
        if (!held || sent) this.onSent?.(acc, jid);
    }

    /**
     * A message the backend refused at once (a reply typed into a notice,
     * state/notifications.ts `unsent`): its words,
     * files and reply go back into the chat's composer. Words typed since
     * stay, after the refused ones; files picked since stay, after them; a
     * reply begun since wins over the old one. An edit up in the chat is
     * left alone: what it displaced (the stash) gets the words instead.
     */
    restore(sent: { acc: string; chat: string; body: string; replyTo: MsgKey; files: readonly File[]; reply?: ReplyTarget | null }): void {
        const { acc, chat } = sent;
        const k = accChatKey(acc, chat);
        const join = (old: string) => (sent.body && old.trim() ? `${sent.body}\n${old}` : sent.body || old);
        const d = this.get(acc, chat);
        if (d.editing) {
            this.#stash.set(k, join(this.#stash.get(k) ?? ''));
        } else {
            this.#put(acc, chat, {
                text: join(d.text),
                at: Date.now(),
                reply: d.reply ?? sent.reply ?? (sent.replyTo ? { key: sent.replyTo, body: '', outgoing: false, author: '' } : null),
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
            this.files?.moved(acc, from, to);
            this.onText?.(acc, to, this.words(acc, to));
            if (d.editing) this.onEdit?.(acc, to);
        } else if (d?.tray.length) {
            // The words there stand; files a person attached are never let go for that.
            this.#put(acc, to, { tray: [...there.tray, ...d.tray] });
            this.files?.moved(acc, from, to);
        }
        if (d) this.onText?.(acc, from, '');
        if (d?.editing) this.onEdit?.(acc, from);
    }

    #put(acc: string, jid: string, part: Partial<Draft>): void {
        const was = this.get(acc, jid);
        const now = { ...was, ...part };
        this.#drafts.set(accChatKey(acc, jid), now);
        if (now.reply !== was.reply || (now.forward ?? null) !== (was.forward ?? null)) this.onBar?.(acc, jid);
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
        // Known by the time the Send menu asks (`holdsPicture`).
        if (untyped(file.type) && !heldOf(file)) void lookAt(file).catch(() => undefined);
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

/** `tray` with `file` where the tile `id` was; null when it has none. */
export function replaceQueued(tray: readonly QueuedFile[], id: string, file: File, nextId: () => string): QueuedFile[] | null {
    const at = tray.findIndex((q) => q.id === id);
    return at < 0 ? null : [...tray.slice(0, at), ...queueFiles([file], nextId), ...tray.slice(at + 1)];
}

/**
 * Whether a tray tile opens on a tap (views/file-tap.ts `tapTray`): any file
 * with its bytes in the page; a share the Android shell holds has none
 * here, and only its picture (the shell's own) can be shown.
 */
export function trayTappable(f: QueuedFile): boolean {
    if (f.cloud) return true;
    return !heldOf(f.file) || f.preview.startsWith('data:');
}

/** A tile taken out of a tray: its picture let go, its early upload stopped and never sent. */
export function dropQueued(store: Store, q: QueuedFile): void {
    if (q.preview.startsWith('blob:')) URL.revokeObjectURL(q.preview);
    store.unlendFile(localUrl('tray', q.id));
    store.unstageFile(q.id);
}

/** What a composer's Send menu asks for: a message's options, and its pictures sent as files (`asPicked`). */
export interface ComposerSend extends SendOptions {
    original?: boolean;
}

/** Whether "Send as a file" is offered: a picture of this device's in the tray. */
export function holdsPicture(tray: readonly QueuedFile[]): boolean {
    return tray.some((q) => !q.cloud && isPicture(q.file));
}

/** Whether "Send as JPEG" is offered: a camera's raw in the tray, with a JPEG in it. */
export function holdsJpeg(tray: readonly QueuedFile[]): boolean {
    return tray.some((q) => !q.cloud && !!jpegOf(q.file));
}

/** Each raw of `tray` changed for the clean JPEG in it (state/photo-out.ts); `of` is whose tray it is, the chats' or the thread's. */
export function takeJpegs(of: { replace(id: string, file: File): boolean }, tray: readonly QueuedFile[]): void {
    for (const q of tray) {
        const jpeg = q.cloud ? undefined : jpegOf(q.file);
        if (jpeg) of.replace(q.id, jpeg);
    }
}

/**
 * What goes for each tile of `tray` (`files`, in its order): with
 * `original` ("Send as a file") each picture of this device's as it was
 * picked, whatever went up of it already (state/photo-out.ts).
 */
export function asPicked(tray: readonly QueuedFile[], files: readonly File[], original = false): File[] {
    return files.map((f, i) => (original && !tray[i]!.cloud && asOriginalToo(f) ? asOriginal(f) : f));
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
    for (const f of tray) {
        if (f.preview.startsWith('blob:')) URL.revokeObjectURL(f.preview);
        store.unlendFile(localUrl('tray', f.id));
    }
    // Send took what went up (`Store.sendFile`, `sendAlbum`).
    for (const f of tray) store.unstageFile(f.id);
}

/**
 * Cancel the edit up in a chat, as the cancel button, Esc and the back
 * gesture do: words changed from the message's own are asked about first
 * ("Discard changes?"); a No leaves the edit as it was. True when the edit
 * ended (or there was none).
 */
export async function dropEdit(store: Store, acc: string, jid: string): Promise<boolean> {
    const d = drafts(store);
    const key = d.get(acc, jid).editing;
    if (!key) return true;
    if (d.editChanged(acc, jid)) {
        const ok = await store.ui.confirm({ title: t('Discard changes?'), confirm: t('Discard'), danger: true });
        // Answered after the edit went (sent, or another one begun): nothing of it to drop.
        if (!ok || d.get(acc, jid).editing !== key) return false;
    }
    d.cancelEdit(acc, jid);
    return true;
}

/** The store's one `Drafts`. */
export function drafts(store: Store): Drafts {
    return store.feature('drafts', (s) => {
        const d = new Drafts(s);
        // The PEP half (NOTIFY.md §3) rides on the same object.
        attachDraftSync(s, d);
        attachDraftFiles(s, d);
        return d;
    });
}
