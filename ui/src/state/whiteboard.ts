import { t } from '../i18n/index.js';
import { WHITEBOARD } from '../protocol/api.js';
import type { JsonValue } from '../protocol/frames.js';
import { editEventOf, sessionOf, WhiteboardApi, type WhiteboardOp, type WhiteboardSession } from '../protocol/whiteboard.js';
import { Observable, errorText } from './observable.js';
import { omemoChats } from './omemo-chat.js';
import { omemoRooms } from './omemo-room.js';
import { WHITEBOARD_ENABLED } from './preferences.js';
import type { Store } from './store.js';
import { BoardDoc, newId, wireOps, type UndoOp } from './whiteboard-doc.js';

/*
 * Whiteboards (libtacky `whiteboard`, since 1.3.0-rc2; WB-API.md): the
 * boards of each chat, an open board's drawing, and our own undo and redo.
 * Behind Expert settings' "Whiteboard" switch (off by default, the user's
 * ruling of 2026-11-23): with it off nothing of this shows, and an
 * invitation is left unanswered.
 *
 * The drawing is libtacky's sanitised model (only allow-listed SVG
 * elements, no scripts, no outside references); the view builds its SVG
 * from these elements and draws nothing else. Our edits apply at once and
 * go out as one `whiteboard edit` each (a stroke, an undo); their echo
 * (`mine`) is not applied again. A refusal reloads the drawing.
 */

/** At most this many elements on a board: more are not drawn, and our adds are refused. */
export const MAX_ELEMENTS = 5000;
/** At most this many undo steps of ours. */
export const MAX_UNDO = 200;
/** At most this many points in one pen stroke. */
export const MAX_POINTS = 2000;
/** At most this many characters in one text. */
export const MAX_TEXT = 500;

export interface Board {
    acc: string;
    jid: string;
    sid: string;
    doc: BoardDoc;
    loaded: boolean;
    undo: UndoOp[][];
    redo: UndoOp[][];
    /** Bumped on every change, for a view's `repeat`-free redraw check. */
    version: number;
}

/**
 * The chat a board belongs to, as libtacky names it: a contact's bare JID, a
 * room's (its `?join` dropped), or a room occupant's `room/nick` for a board
 * that occupant started with us directly (Psi's session-initiate to us; WBR-REVIEW.md
 * M6): that one is the PM's, not the room's, so its resource stays.
 */
const bare = (jid: string): string => jid.replace(/\?join$/, '');
const key = (acc: string, jid: string): string => `${acc}\n${bare(jid)}`;
const live = (s: WhiteboardSession): boolean => s.state !== 'closed';

export class Whiteboards extends Observable {
    readonly #store: Store;
    readonly #api: WhiteboardApi;
    /** Each chat's boards, newest first. */
    readonly #sessions = new Map<string, WhiteboardSession[]>();
    readonly #boards = new Map<string, Board>();
    readonly #asked = new Set<string>();

    constructor(store: Store) {
        super();
        this.#store = store;
        this.#api = new WhiteboardApi(store.backend);
        store.settings.subscribe((k) => {
            if (k !== WHITEBOARD_ENABLED) return;
            if (this.enabled) for (const acc of this.#accounts()) void this.refresh(acc);
            this.changed();
        });
        // <Invite> carries no state of its own: it is an invitation, theirs, now.
        store.backend.on('whiteboard', 'Invite', (args) =>
            this.#upsert({ state: 'invited', mine: false, editable: false, started: Date.now() * 1000, ...args }),
        );
        store.backend.on('whiteboard', 'State', (args) => this.#upsert(args));
        store.backend.on('whiteboard', 'Edit', (args) => this.#edited(args));
        store.onConnected((acc) => {
            if (this.enabled) void this.refresh(acc);
        });
    }

    /** Whether the pinned libtacky has the module (`WHITEBOARD`); a test or a smoke screen on the mock sets it. */
    get supported(): boolean {
        return this.#store.api.whiteboard;
    }

    /** Whether boards are shown at all: the module is there and Expert settings' switch is on. */
    get enabled(): boolean {
        if (!this.supported) return false;
        // Read once, the first time it matters: a libtacky without the module never hears of the key.
        if (!this.#read && !this.#store.settings.has(WHITEBOARD_ENABLED)) {
            this.#read = true;
            void this.#store.settings.read(WHITEBOARD_ENABLED).catch(() => '');
        }
        return this.#store.settings.get(WHITEBOARD_ENABLED, '0') === '1';
    }

    #read = false;

    #accounts(): string[] {
        return [...new Set(this.#store.state.accounts)];
    }

    // -- sessions -----------------------------------------------------------

    /** The chat's boards, newest first, closed ones too. */
    sessions(acc: string, jid: string): readonly WhiteboardSession[] {
        return this.#sessions.get(key(acc, jid)) ?? [];
    }

    /** The chat's board that is not closed, the newest; else undefined. */
    active(acc: string, jid: string): WhiteboardSession | undefined {
        return this.sessions(acc, jid).find(live);
    }

    session(acc: string, jid: string, sid: string): WhiteboardSession | undefined {
        return this.sessions(acc, jid).find((s) => s.sid === sid);
    }

    /** Read the account's boards again (`whiteboard sessions`). */
    async refresh(acc: string): Promise<void> {
        if (!this.enabled || !acc) return;
        let list: WhiteboardSession[];
        try {
            list = await this.#api.sessions(acc);
        } catch {
            return;
        }
        for (const k of [...this.#sessions.keys()]) if (k.startsWith(`${acc}\n`)) this.#sessions.delete(k);
        for (const s of list) {
            const k = key(acc, s.jid);
            const l = this.#sessions.get(k) ?? [];
            l.push({ ...s, acc });
            this.#sessions.set(k, l);
        }
        for (const l of this.#sessions.values()) l.sort((a, b) => b.started - a.started);
        this.changed();
    }

    /** Ask the account's boards once, when one of its chats comes on screen. */
    ensure(acc: string): void {
        if (!this.enabled || this.#asked.has(acc)) return;
        this.#asked.add(acc);
        void this.refresh(acc);
    }

    #upsert(args: Record<string, JsonValue>): void {
        const s = sessionOf(args);
        if (!s) return;
        const acc = s.acc;
        const k = key(acc, s.jid);
        const list = [...(this.#sessions.get(k) ?? [])];
        const at = list.findIndex((x) => x.sid === s.sid);
        if (at >= 0) list[at] = { ...list[at]!, ...s };
        else list.unshift(s);
        list.sort((a, b) => b.started - a.started);
        this.#sessions.set(k, list);
        // A board that opened (or was resynced) has its drawing read again.
        const b = this.#boards.get(this.#bkey(acc, s.jid, s.sid));
        if (b && s.state === 'open' && !b.loaded) void this.load(acc, s.jid, s.sid);
        this.changed();
    }

    // -- the drawing ---------------------------------------------------------

    #bkey(acc: string, jid: string, sid: string): string {
        return `${key(acc, jid)}\n${sid}`;
    }

    /** The board's drawing as this page holds it; made (empty, not loaded) on first ask. */
    board(acc: string, jid: string, sid: string): Board {
        const k = this.#bkey(acc, jid, sid);
        let b = this.#boards.get(k);
        if (!b) {
            b = { acc, jid: bare(jid), sid, doc: new BoardDoc(), loaded: false, undo: [], redo: [], version: 0 };
            this.#boards.set(k, b);
        }
        return b;
    }

    /** Read the board's drawing (`whiteboard document`). */
    async load(acc: string, jid: string, sid: string): Promise<void> {
        const b = this.board(acc, jid, sid);
        try {
            const doc = await this.#api.document(acc, jid, sid);
            doc.elements = doc.elements.slice(0, MAX_ELEMENTS);
            b.doc.load(doc);
            b.loaded = true;
        } catch (err) {
            b.loaded = false;
            console.warn('anotherim: whiteboard document', errorText(err));
        }
        b.version++;
        this.changed();
    }

    #edited(args: Record<string, JsonValue>): void {
        const e = editEventOf(args);
        if (!e || e.mine) return;
        const b = this.#boards.get(this.#bkey(e.acc, e.jid, e.sid));
        if (!b) return;
        if (e.reset) b.doc.clear();
        if (e.root) {
            b.doc.rootId = e.root.id;
            b.doc.rootAttrs = { ...e.root.attrs };
        }
        const ops: WhiteboardOp[] = [];
        for (const op of e.ops) {
            if (b.doc.applyRoot(op)) continue;
            if (op.op === 'add' && !b.doc.elements.has(op.id ?? '') && b.doc.size >= MAX_ELEMENTS) continue;
            ops.push(op);
        }
        b.doc.apply(ops);
        if (e.reset) b.loaded = true;
        if (e.rev) b.doc.rev = e.rev;
        b.version++;
        this.changed();
    }

    /**
     * Our edit: applied here at once, sent as one `whiteboard edit`, its
     * inverse kept for Undo. An add without an id gets one. A refusal says
     * so and reads the drawing again. Answers whether it went out.
     */
    async edit(acc: string, jid: string, sid: string, ops: WhiteboardOp[]): Promise<boolean> {
        const b = this.board(acc, jid, sid);
        const adds = ops.filter((o) => o.op === 'add').length;
        if (adds && b.doc.size + adds > MAX_ELEMENTS) {
            this.#store.ui.toast(t('The board is full.'));
            return false;
        }
        const out: WhiteboardOp[] = ops.map((o) => (o.op === 'add' && !o.id ? { ...o, id: newId() } : o));
        const inverse = b.doc.apply(out, true);
        if (inverse.length) {
            b.undo.push(inverse);
            if (b.undo.length > MAX_UNDO) b.undo.shift();
            b.redo = [];
        }
        return this.#send(b, wireOps(b.doc.lastApplied));
    }

    async #send(b: Board, ops: WhiteboardOp[]): Promise<boolean> {
        b.version++;
        this.changed();
        if (!ops.length) return true;
        try {
            const r = await this.#api.edit(b.acc, b.jid, b.sid, ops);
            if (r.rev) b.doc.rev = r.rev;
            return true;
        } catch (err) {
            const why = errorText(err);
            this.#store.ui.toast(why);
            // Refused as frozen (a room visitor's edits, the peer's "whiteboard off"): view only
            // here too until libtacky says otherwise, so the tools rest rather than draw for nobody.
            if (why.includes('WHITEBOARD FROZEN') || /\bis frozen\b/.test(why)) {
                const s = this.session(b.acc, b.jid, b.sid);
                if (s?.editable) this.#upsert({ ...s, editable: false } as unknown as Record<string, JsonValue>);
            }
            await this.load(b.acc, b.jid, b.sid);
            return false;
        }
    }

    canUndo(b: Board): boolean {
        return b.undo.length > 0;
    }

    canRedo(b: Board): boolean {
        return b.redo.length > 0;
    }

    /** Undo our last edit still on the board; a step whose elements are all gone is passed over. */
    async undo(b: Board): Promise<boolean> {
        return this.#step(b, b.undo, b.redo);
    }

    async redo(b: Board): Promise<boolean> {
        return this.#step(b, b.redo, b.undo);
    }

    async #step(b: Board, from: UndoOp[][], to: UndoOp[][]): Promise<boolean> {
        // Every add in a step has an id never sent: the inverse that made it
        // was worked out when the step before it was taken.
        while (from.length) {
            const step = from.pop()!;
            const inverse = b.doc.apply(step, true);
            if (!b.doc.lastApplied.length) continue;
            to.push(inverse);
            return this.#send(b, wireOps(b.doc.lastApplied));
        }
        return false;
    }

    // -- the session's verbs ------------------------------------------------

    /** The chat's board: the live one opened, else a new one started and opened. */
    async start(acc: string, jid: string): Promise<void> {
        const s = this.active(acc, jid);
        if (s) {
            if (s.state === 'invited') await this.accept(acc, jid, s.sid);
            else this.open(acc, jid, s.sid);
            return;
        }
        await this.startNew(acc, jid);
    }

    /** A new board in the chat, a closed one's drawing in it with `copyOf`. */
    async startNew(acc: string, jid: string, copyOf = ''): Promise<string> {
        let sid: string;
        try {
            sid = await this.#api.invite(acc, jid, copyOf ? { copyOf } : {});
        } catch (err) {
            this.#store.ui.toast(errorText(err));
            return '';
        }
        if (!this.session(acc, jid, sid)) {
            const now = Date.now() * 1000;
            this.#upsert({ acc, jid: bare(jid), sid, from: '', mine: true, state: 'pending', editable: false, started: now, updated: now, title: '', reason: '' });
        }
        this.open(acc, jid, sid);
        return sid;
    }

    /** Show the board (its drawing read on the way). */
    open(acc: string, jid: string, sid: string): void {
        const b = this.board(acc, jid, sid);
        if (!b.loaded) void this.load(acc, jid, sid);
        this.#store.ui.open('whiteboard', { acc, jid: bare(jid), sid });
    }

    async accept(acc: string, jid: string, sid: string): Promise<void> {
        try {
            await this.#api.accept(acc, jid, sid);
        } catch (err) {
            this.#store.ui.toast(errorText(err));
            return;
        }
        this.open(acc, jid, sid);
    }

    async decline(acc: string, jid: string, sid: string): Promise<void> {
        try {
            await this.#api.decline(acc, jid, sid);
        } catch (err) {
            this.#store.ui.toast(errorText(err));
        }
    }

    async leave(acc: string, jid: string, sid: string): Promise<void> {
        try {
            await this.#api.leave(acc, jid, sid);
        } catch (err) {
            this.#store.ui.toast(errorText(err));
        }
    }

    /** The board as SVG text (`whiteboard svg`), libtacky's sanitised serialisation. */
    svg(acc: string, jid: string, sid: string): Promise<string> {
        return this.#api.svg(acc, jid, sid);
    }
}

/**
 * Whether a board in this chat goes in the clear while the chat itself is
 * OMEMO-encrypted: Psi's protected payload (#omemo) is not spoken, so every
 * stroke passes the server readable (WBR-REVIEW.md M5). libtacky's word on
 * the session (`clear_in_encrypted_chat`) when it gives one; else the
 * chat's own state as its padlock reads it: a room's (omemoRooms), else a
 * contact's (omemoChats).
 */
export function boardInClear(store: Store, acc: string, jid: string, session?: WhiteboardSession): boolean {
    if (session?.clearInEncryptedChat !== undefined) return session.clearInEncryptedChat;
    const chat = bare(jid);
    if (!acc || !chat) return false;
    const row = store.state.chats.find((c) => (!c.acc || c.acc === acc) && bare(c.jid) === chat);
    if (row?.groupchat || jid.endsWith('?join')) return omemoRooms(store).get(acc, chat).enabled;
    if (chat.includes('/')) return false;
    return omemoChats(store).get(acc, chat).enabled;
}

export function whiteboards(store: Store): Whiteboards {
    return store.feature('whiteboard', (s) => new Whiteboards(s));
}

export { WHITEBOARD };
