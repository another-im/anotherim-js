import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { Batcher } from './batch.js';
import type { DraftBar, Drafts, EditDraft } from './drafts.js';
import type { Store } from './store.js';
import { fileWords, type FileWords } from './file-words.js';
import { utf8Length } from './long-message.js';
import { onAccountRemoved } from './per-account.js';
import { SECRET_PINS } from './pins.js';
import { syncStore, type SyncValue } from './sync.js';
import { setDraftProbe } from './chat-actions.js';
import { isSecretChatJid } from './secret-chat.js';

/**
 * The synced half of drafts (NOTIFY.md §3). `Drafts` holds what the field
 * shows; this keeps it in the account's sync store (state/sync.ts, the
 * well-known key `draft/<chat>`, {"text": …}; libtacky's docs/protocol/
 * sync-0.md §7.2) after `DRAFT_SYNC_MS` without a keystroke, at once when
 * the chat is left, the window loses focus or the page is hidden, never
 * more often than that per chat and only when the words changed since the
 * last write; an emptied field deletes the key the same way, and so does a
 * send (libtacky no longer clears a draft on send: the host does). A draft
 * from another device (`sync <Changed>` remote)
 * or from another window of this one is applied when the field
 * for that chat is not the one being typed in -- the chat is not open, or
 * the last local edit is older than `DRAFT_SYNC_MS` -- and the incoming
 * stamp is newer than that edit; otherwise the local words win and go out
 * on the next quiet moment. At a start the store's entries, read whole,
 * bring the drafts left at the last run and what another device wrote
 * meanwhile. During an edit the draft is the words the edit displaced
 * (`Drafts.words`), not the edited ones, which are never written; another
 * device's draft heard then goes to them.
 *
 * A secret chat's (OTR or MTProto) draft never goes to the store, which
 * every device of the account reads: it is kept in this installation's
 * own settings (`SECRET_DRAFTS`, in the encrypted store), so it outlives a
 * reload or a lock on this device alone. A store entry of a secret chat
 * (libtacky 1.3.0-rc7's move put the old ones there) is never applied, and
 * deleted when seen or when the chat's draft is written: it would come back
 * at every start and sit on the account's other devices.
 *
 * The edit up in a chat (the message's key, the words in the field and the
 * message's own, `Drafts.editDraft`) is kept in this installation's
 * settings too (`EDIT_DRAFTS`), written as the draft is, and put back up at
 * the next start (`Drafts.restoreEdit`), the chat's draft parked under it:
 * a message's key is this device's row, no other device's. The reply or the
 * forward over the field is kept the same way (`BAR_DRAFTS`): on Android
 * every lock reloads the page. A reply whose message is gone by then is not
 * put back.
 *
 * Words sent as a text file are the chat's draft too, before the field's
 * own, until libtacky has the file (state/file-words.ts).
 *
 * A draft longer than an entry holds is kept on this device alone
 * (`LONG_DRAFTS`), its entry deleted: a part of it would come back as the
 * whole.
 */
export const DRAFT_SYNC_MS = 3000;

/** The installation setting holding the secret chats' drafts: JSON {"acc\u001fjid": text}. */
export const SECRET_DRAFTS = 'secret_drafts';

/** The installation setting holding the drafts no sync entry holds: JSON {"acc\u001fjid": text}. */
export const LONG_DRAFTS = 'long_drafts';

/** The installation setting holding the edits in progress: JSON {"acc\u001fjid": EditDraft}. */
export const EDIT_DRAFTS = 'edit_drafts';

/** The installation setting holding the replies and forwards waiting over a field: JSON {"acc\u001fjid": DraftBar}. */
export const BAR_DRAFTS = 'bar_drafts';

const PREFIX = 'draft/';

/** The most bytes a sync entry's value holds (libtacky refuses more). */
const ENTRY_MAX = 16_384;

export class DraftSync {
    #store: Store;
    #drafts: Drafts;
    #files: FileWords;
    #timers = new Map<string, ReturnType<typeof setTimeout>>();
    #published = new Map<string, string>();
    #lastEdit = new Map<string, number>();
    #applying = false;
    #openChat = '';
    #openAcc = '';
    #secretRead: Promise<void> | null = null;
    /** The edits of the last run, read and put back up; written only after that, so none is lost unread. */
    #editsRead: Promise<boolean> | null = null;

    constructor(store: Store, drafts: Drafts) {
        this.#store = store;
        this.#drafts = drafts;
        drafts.onText = (acc, jid, text) => this.#onText(acc, jid, text);
        drafts.onSent = (acc, jid) => this.#onSent(acc, jid);
        drafts.onHeld = (acc, jid) => this.flush(acc, jid);
        drafts.onEdit = (acc, jid) => this.#schedule(acc, jid);
        drafts.onBar = (acc, jid) => this.#writeBar(acc, jid);
        this.#files = fileWords(store);
        this.#files.onChange = (acc, jid) => this.#rewrite(acc, jid);
        this.#files.onTaken = (acc, jid) => this.#untangle(acc, jid);
        this.#files.onGive = () => this.#gathered.flush();
        this.#files.heard = async (acc) => {
            await this.#loaded(acc);
            await this.#readSecret();
        };
        onAccountRemoved(store.backend, (acc) => this.#forgetAccount(acc));
        setDraftProbe((c) => !!drafts.get(chatAcc(c, store.state.activeAccount), c.jid).text);
        const sync = syncStore(store);
        sync.on(PREFIX, (acc, key, v, remote, _read, _was, ts) => {
            // Another device's, or another window's of this one (its Send too, which empties the draft).
            if (remote || ts) this.#heardStored(acc, key.slice(PREFIX.length), v);
        });
        // A chat moved to another JID (a room's private chat following its
        // occupant's new nick): its draft goes with it.
        store.backend.on('chatlist', 'Moved', (args) => {
            const acc = String(args.acc ?? '');
            const from = String(args.from ?? '');
            const to = String(args.to ?? '');
            if (acc && from && to) drafts.move(acc, from, to);
        });
        // What the store held before this was made.
        for (const acc of store.state.accounts) {
            for (const [key, v] of sync.entries(acc, PREFIX)) this.#heardStored(acc, key.slice(PREFIX.length), v);
        }
        store.subscribe(() => {
            const { openChat: open, activeAccount: acc } = store.state;
            if (open !== this.#openChat || acc !== this.#openAcc) {
                // The chat left goes under the account it was open on: a switch may change both.
                const [prevAcc, prev] = [this.#openAcc, this.#openChat];
                this.#openChat = open;
                this.#openAcc = acc;
                if (prev && prevAcc) this.flush(prevAcc, prev);
            }
            void this.#readSecret();
            void this.#readEdits();
            void this.#readBars();
            void this.#files.start();
        });
        void this.#readSecret();
        void this.#readEdits();
        void this.#readBars();
        void this.#files.start();
        if (typeof window !== 'undefined') {
            window.addEventListener('blur', () => this.flushAll());
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden') this.flushAll();
            });
        }
    }

    /** The drafts this device alone keeps, secret chats' and long ones, of the last run, once the settings answer. */
    #readSecret(): Promise<void> {
        this.#secretRead ??= (async () => {
            for (const setting of [SECRET_DRAFTS, LONG_DRAFTS]) {
                for (const [k, text] of Object.entries(secretMap(await this.#store.settings.read(setting)))) {
                    const [acc, jid] = k.split('\u001f') as [string, string];
                    // Written here meanwhile, the settings answering late: that is the newer.
                    if (!acc || !jid || !text || this.#lastEdit.has(k)) continue;
                    if (setting === LONG_DRAFTS) {
                        // Writing a long one deletes its entry: one that is there came after it, from another device.
                        await this.#loaded(acc);
                        if (textOf(syncStore(this.#store).get(acc, PREFIX + jid))) {
                            this.#writeHere(LONG_DRAFTS, acc, jid, '');
                            continue;
                        }
                    }
                    this.#heard(acc, jid, text, '');
                }
            }
        })().catch(() => {
            // The backend not up yet: asked again on the next change.
            this.#secretRead = null;
        });
        return this.#secretRead;
    }

    /** The account's store read once: what it holds has been told. */
    async #loaded(acc: string): Promise<void> {
        const sync = syncStore(this.#store);
        if (!sync.loaded(acc)) await sync.load(acc);
    }

    /** The edits of the last run, once the settings answer; true once read. */
    #readEdits(): Promise<boolean> {
        this.#editsRead ??= this.#store.settings.read(EDIT_DRAFTS).then(
            (raw) => {
                this.#drafts.batch(() => {
                    for (const [k, e] of Object.entries(editMap(raw))) {
                        const [acc, jid] = k.split('\u001f') as [string, string];
                        if (acc && jid) this.#drafts.restoreEdit(acc, jid, e);
                    }
                });
                return true;
            },
            () => {
                // The backend not up yet: asked again on the next change.
                this.#editsRead = null;
                return false;
            },
        );
        return this.#editsRead;
    }

    /** The chat's edit into this device's settings, if it changed since written (after the last run's are read). */
    #writeEdit(acc: string, jid: string): void {
        void this.#readEdits().then((read) => {
            if (!read) return;
            this.#keep(EDIT_DRAFTS, editMap, key(acc, jid), this.#drafts.editDraft(acc, jid));
        });
    }

    /** The bars of the last run, read and put back up; written only after that. */
    #barsRead: Promise<boolean> | null = null;
    #readBars(): Promise<boolean> {
        this.#barsRead ??= this.#store.settings.read(BAR_DRAFTS).then(
            (raw) => {
                for (const [k, bar] of Object.entries(barMap(raw))) {
                    const [acc, jid] = k.split('\u001f') as [string, string];
                    if (acc && jid) void this.#restoreBar(acc, jid, bar);
                }
                return true;
            },
            () => {
                // The backend not up yet: asked again on the next change.
                this.#barsRead = null;
                return false;
            },
        );
        return this.#barsRead;
    }

    async #restoreBar(acc: string, jid: string, bar: DraftBar): Promise<void> {
        const id = bar.reply?.ids?.[0];
        if (id) {
            const r = await this.#store.api.messageGotoReply(acc, jid, { reply_id: id, limit: 1 }).catch(() => null);
            const at = Number(r?.anchor) || 0;
            const row = r?.messages?.find((m) => Number(m.timestamp) === at);
            if (r && (!at || row?.retracted)) {
                this.#writeBar(acc, jid);
                return;
            }
        }
        this.#drafts.restoreBar(acc, jid, bar);
    }

    /** The chat's bar into this device's settings, if it changed since written (after the last run's are read). */
    #writeBar(acc: string, jid: string): void {
        void this.#readBars().then((read) => {
            if (!read) return;
            const { reply, forward } = this.#drafts.get(acc, jid);
            // A picture of the page's own does not outlive it.
            const bar: DraftBar | null = reply ? { reply } : forward ? { forward: { ...forward, thumb: forward.thumb.startsWith('blob:') ? '' : forward.thumb } } : null;
            this.#keep(BAR_DRAFTS, barMap, key(acc, jid), bar);
        });
    }

    /** One chat's entry of a map kept in the installation's settings; null takes it out. */
    #keep<T>(setting: string, read: (raw: string) => Record<string, T>, k: string, v: T | null): void {
        const m = read(this.#store.settings.get(setting, ''));
        if (JSON.stringify(m[k] ?? null) === JSON.stringify(v)) return;
        if (v) m[k] = v;
        else delete m[k];
        try {
            this.#store.settings.set(setting, Object.keys(m).length ? JSON.stringify(m) : '');
        } catch {
            // The backend stopped (a lock, a quit): written at the next flush.
        }
    }

    /** An account removed: its words and chats do not stay in this device's settings. */
    #forgetAccount(acc: string): void {
        this.#drafts.forgetAccount(acc);
        for (const setting of [SECRET_DRAFTS, LONG_DRAFTS, EDIT_DRAFTS, BAR_DRAFTS, SECRET_PINS]) {
            void this.#store.settings.read(setting).then(
                (raw) => {
                    const m = secretMap(raw);
                    const gone = Object.keys(m).filter((k) => k.startsWith(key(acc, '')));
                    for (const k of gone) delete m[k];
                    if (gone.length) this.#store.settings.set(setting, Object.keys(m).length ? JSON.stringify(m) : '');
                },
                () => undefined,
            );
        }
    }

    /** Publish at the next quiet moment, as a keystroke does, without counting as one. */
    #schedule(acc: string, jid: string): void {
        const k = key(acc, jid);
        const old = this.#timers.get(k);
        if (old) clearTimeout(old);
        this.#timers.set(
            k,
            setTimeout(() => this.flush(acc, jid), DRAFT_SYNC_MS),
        );
    }

    /** Whether `jid` of `acc` is a secret chat (OTR, MTProto): its draft stays on this device. */
    #secret(acc: string, jid: string): boolean {
        return isSecretChatJid(this.#store.state.chats, acc, jid) || this.#store.state.chats.some((c: ChatEntry) => c.jid === jid && (c.kind === 'secret' || c.kind === 'mtproto') && chatAcc(c, acc) === acc);
    }

    /** A store entry heard: a secret chat's is no draft of this device's, and goes. */
    #heardStored(acc: string, jid: string, v: SyncValue | null): void {
        if (this.#secret(acc, jid)) {
            if (v) this.#dropStored(acc, jid);
            return;
        }
        this.#heard(acc, jid, textOf(v), String(v?.ts ?? ''), true);
    }

    /** A secret chat's entry in the store deleted (asked once a session per chat; a refusal asked again when seen). */
    #dropping = new Set<string>();
    #dropStored(acc: string, jid: string): void {
        const k = key(acc, jid);
        if (this.#dropping.has(k)) return;
        const sync = syncStore(this.#store);
        if (sync.get(acc, PREFIX + jid) === undefined) return;
        this.#dropping.add(k);
        sync.set(acc, PREFIX + jid, null).then(
            () => this.#dropping.delete(k),
            () => this.#dropping.delete(k),
        );
    }

    #onText(acc: string, jid: string, _text: string): void {
        if (this.#applying) return;
        const k = key(acc, jid);
        this.#lastEdit.set(k, Date.now());
        const old = this.#timers.get(k);
        if (old) clearTimeout(old);
        this.#timers.set(
            k,
            setTimeout(() => this.flush(acc, jid), DRAFT_SYNC_MS),
        );
    }

    #onSent(acc: string, jid: string): void {
        const k = key(acc, jid);
        const t = this.#timers.get(k);
        if (t) clearTimeout(t);
        this.#timers.delete(k);
        // The sent words are no draft any more, on any device; those whose file libtacky does not have yet still are.
        const waiting = this.#saved(acc, jid, '');
        this.#published.set(k, waiting);
        this.#write(acc, jid, waiting);
    }

    /** What the chat's draft is saved as: the words on their way in a file, where the entry holds them too, then the field's. */
    #saved(acc: string, jid: string, words = this.#drafts.words(acc, jid)): string {
        const all = [this.#files.waiting(acc, jid), words].filter(Boolean).join('\n');
        return fits(all) ? all : words;
    }

    /** The chat's saved draft written again, whatever was last heard or published of it. */
    #rewrite(acc: string, jid: string): void {
        const had = textOf(syncStore(this.#store).get(acc, PREFIX + jid));
        if (had) this.#published.set(key(acc, jid), had);
        this.flush(acc, jid);
    }

    /** The field's words without those on their way: the last run's draft was heard before what it says of them. */
    #untangle(acc: string, jid: string): void {
        const words = this.#drafts.words(acc, jid);
        const own = this.#files.strip(acc, jid, words);
        if (own === words) return;
        this.#applying = true;
        try {
            this.#drafts.setWords(acc, jid, own);
        } finally {
            this.#applying = false;
        }
    }

    /** Publish the chat's words now, if they differ from what was published. */
    flush(acc: string, jid: string): void {
        const k = key(acc, jid);
        const t = this.#timers.get(k);
        if (t) clearTimeout(t);
        this.#timers.delete(k);
        this.#writeEdit(acc, jid);
        this.#writeBar(acc, jid);
        // During an edit, the words it displaced: the edited ones are no draft.
        const text = this.#saved(acc, jid);
        if (text === (this.#published.get(k) ?? '')) return;
        this.#published.set(k, text);
        this.#write(acc, jid, text);
    }

    /** The chat's draft into the store (a secret chat's into this device's settings); '' deletes it. */
    #write(acc: string, jid: string, text: string): void {
        if (this.#secret(acc, jid)) {
            if (this.#writeHere(SECRET_DRAFTS, acc, jid, text)) this.#dropStored(acc, jid);
            return;
        }
        const long = !fits(text);
        this.#writeHere(LONG_DRAFTS, acc, jid, long ? text : '');
        if (long) text = '';
        const sync = syncStore(this.#store);
        if ((sync.get(acc, PREFIX + jid) === undefined) && !text) return;
        sync.set(acc, PREFIX + jid, text ? { text } : null).catch(() => this.#published.delete(key(acc, jid)));
    }

    /** A draft into one of this device's settings, '' out of it; false when it stood so already. */
    #writeHere(setting: string, acc: string, jid: string, text: string): boolean {
        const k = key(acc, jid);
        // Not read yet, the others' drafts in it would be written over.
        const waits = this.#unwritten.get(setting);
        if (waits || !this.#store.settings.has(setting)) {
            if (waits) waits.set(k, text);
            else {
                this.#unwritten.set(setting, new Map([[k, text]]));
                this.#store.settings.read(setting).then(
                    () => this.#writeWaiting(setting),
                    () => {
                        for (const x of this.#unwritten.get(setting)?.keys() ?? []) this.#published.delete(x);
                        this.#unwritten.delete(setting);
                    },
                );
            }
            return true;
        }
        const m = secretMap(this.#store.settings.get(setting, ''));
        if ((m[k] ?? '') === text) return false;
        if (text) m[k] = text;
        else delete m[k];
        try {
            this.#store.settings.set(setting, Object.keys(m).length ? JSON.stringify(m) : '');
        } catch {
            // The backend stopped (a lock, a quit): asked again at the next flush.
            this.#published.delete(k);
        }
        return true;
    }

    /** Drafts for a setting that was not read as they were written: setting -> chat -> words. */
    #unwritten = new Map<string, Map<string, string>>();

    #writeWaiting(setting: string): void {
        const waits = this.#unwritten.get(setting);
        this.#unwritten.delete(setting);
        for (const [k, text] of waits ?? []) {
            const [acc, jid] = k.split('\u001f') as [string, string];
            this.#writeHere(setting, acc, jid, text);
        }
    }

    /** A secret chat's draft moved here from libtacky 1.2's settings (state/secret-carry.ts): shown as a draft of the last run is. */
    secretCarried(acc: string, jid: string, text: string, ts: string): void {
        this.#heard(acc, jid, text, ts);
    }

    flushAll(): void {
        for (const k of [...this.#timers.keys()]) {
            const [acc, jid] = k.split('\u001f') as [string, string];
            this.flush(acc, jid);
        }
    }

    /** What was last published (or applied) for the chat, for tests and the list. */
    published(acc: string, jid: string): string {
        return this.#published.get(key(acc, jid)) ?? '';
    }

    /**
     * Another device's drafts as they are heard, gathered per chat until
     * the batch runs and only the newest of each applied, all in one
     * `Drafts.batch`, rather than each `<Draft>` and each row carrying one
     * put in the field and the list at once, which would redraw the
     * composer for every one of a connect's or a catch-up's run for one
     * chat -- the `<Draft>` and the row's copy of it, a draft then its
     * retraction. A retraction (no
     * stamp) is as new as anything heard before it.
     */
    #heard(acc: string, jid: string, text: string, ts: string, stored = false): void {
        const k = key(acc, jid);
        const was = this.#gathered.get(k);
        const stamp = stampMs(ts);
        if (was && stamp && was.stamp > stamp) return;
        this.#gathered.add(k, { acc, jid, text, ts, stamp, stored });
    }

    #gathered = new Batcher<string, { acc: string; jid: string; text: string; ts: string; stamp: number; stored: boolean }>((batch) =>
        this.#drafts.batch(() => {
            for (const d of batch.values()) {
                // An OTR chat's row may have come since the store's entry was heard.
                if (d.stored && this.#secret(d.acc, d.jid)) {
                    this.#dropStored(d.acc, d.jid);
                    continue;
                }
                this.#incoming(d.acc, d.jid, d.text, d.ts);
            }
        }),
    );

    /** The newest stamp applied from another device, per chat: an older one heard after it is stale. */
    #applied = new Map<string, number>();

    #incoming(acc: string, jid: string, heard: string, ts: string): void {
        const k = key(acc, jid);
        const stamp = stampMs(ts);
        if (stamp && stamp < (this.#applied.get(k) ?? 0)) return;
        if (stamp) this.#applied.set(k, stamp);
        const text = this.#files.strip(acc, jid, heard);
        if (heard === this.#saved(acc, jid) || text === this.#drafts.words(acc, jid)) {
            this.#published.set(k, heard);
            if (text !== heard) this.flush(acc, jid);
            return;
        }
        const edited = this.#lastEdit.get(k) ?? 0;
        if (edited && stamp && stamp <= edited) return;
        const typingHere = acc === this.#store.state.activeAccount && jid === this.#store.state.openChat && Date.now() - edited < DRAFT_SYNC_MS;
        if (typingHere) return;
        const t = this.#timers.get(k);
        if (t) clearTimeout(t);
        this.#timers.delete(k);
        // A long one kept here is the older by now: it would be back at the next start.
        if (fits(heard) && !this.#secret(acc, jid)) this.#writeHere(LONG_DRAFTS, acc, jid, '');
        this.#applying = true;
        try {
            this.#drafts.setWords(acc, jid, text, stamp);
        } finally {
            this.#applying = false;
        }
        this.#published.set(k, heard);
        if (text !== heard) this.flush(acc, jid);
    }
}

/**
 * An RFC 3339 stamp, or seconds, milliseconds or microseconds since the
 * epoch, as milliseconds; 0 when unreadable. libtacky stamps a draft in
 * microseconds (chatsync.tcl, `clock microseconds`), which read as
 * milliseconds put it some fifty thousand years ahead of every edit typed
 * here, so an older draft from another device always won over newer words.
 */
export function stampMs(ts: string): number {
    if (!ts) return 0;
    if (/^\d+(\.\d+)?$/.test(ts)) {
        const n = Number(ts);
        return n > 1e14 ? n / 1000 : n > 1e12 ? n : n * 1000;
    }
    const at = Date.parse(ts);
    return Number.isNaN(at) ? 0 : at;
}

/** Whether a sync entry holds the draft. */
function fits(text: string): boolean {
    // Three bytes a unit at most, but for what JSON escapes: the short need no count.
    return text.length < 2000 || utf8Length(JSON.stringify({ text })) <= ENTRY_MAX;
}

/** A stored draft's words; '' for a deleted or unreadable one. */
function textOf(v: SyncValue | null | undefined): string {
    if (!v) return '';
    try {
        const o = JSON.parse(v.value) as { text?: unknown };
        return typeof o?.text === 'string' ? o.text : '';
    } catch {
        return '';
    }
}

function editMap(raw: string): Record<string, EditDraft> {
    if (!raw) return {};
    try {
        const o = JSON.parse(raw) as unknown;
        if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
        const out: Record<string, EditDraft> = {};
        for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
            const e = v as Partial<EditDraft> | null;
            if (e && typeof e.key === 'string' && e.key && typeof e.text === 'string') {
                out[k] = { key: e.key, text: e.text, orig: typeof e.orig === 'string' ? e.orig : e.text, ...(e.caption ? { caption: true } : {}) };
            }
        }
        return out;
    } catch {
        return {};
    }
}

function barMap(raw: string): Record<string, DraftBar> {
    const out: Record<string, DraftBar> = {};
    for (const [k, v] of Object.entries(secretMap(raw) as Record<string, unknown>)) {
        const { reply, forward } = (v ?? {}) as DraftBar;
        if (reply && typeof reply.key === 'string' && typeof reply.body === 'string') out[k] = { reply };
        else if (forward && typeof forward.chat === 'string' && Array.isArray(forward.keys) && typeof forward.thumb === 'string') out[k] = { forward: Array.isArray(forward.as) ? forward : { ...forward, as: undefined } };
    }
    return out;
}

function secretMap(raw: string): Record<string, string> {
    if (!raw) return {};
    try {
        const o = JSON.parse(raw) as unknown;
        return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, string>) : {};
    } catch {
        return {};
    }
}

function key(acc: string, jid: string): string {
    return `${acc}\u001f${jid}`;
}

const attached = new WeakMap<Drafts, DraftSync>();

export function attachDraftSync(store: Store, drafts: Drafts): DraftSync {
    let sync = attached.get(drafts);
    if (!sync) {
        sync = new DraftSync(store, drafts);
        attached.set(drafts, sync);
    }
    return sync;
}
