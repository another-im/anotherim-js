import { wireStr } from '../protocol/coerce.js';
import { eventKey, type MsgKey } from '../protocol/message-key.js';
import { roomOf } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { localGet, localJson, localSetJson } from './local.js';
import { CHANGES_KEY, CHANGES_TAKEN_KEY } from './local-keys.js';
import { Observable } from './observable.js';
import { accChatKey, onAccountRemoved } from './per-account.js';
import { conditionWords } from './reason.js';
import type { Store } from './store.js';
import { isMainWindow } from './windows.js';

/*
 * What we changed on a message with no connection -- a correction, a
 * reaction, a retraction -- and those that came back refused.
 *
 * libtacky (since 1.5.0-rc2) keeps such a change, over a restart too, and
 * sends it once; the row shows it at once and says nowhere that it has not
 * gone. So the page notes which rows wait, by their keys and never their
 * words, on this device, and the rows say so (message-row.ts `changeWaits`,
 * `reactionWaits`) while nothing can go (room-away.ts `waitingWords`). A note
 * is dropped once the chat's catch-up is over, which is when libtacky sends
 * what waited, or once the account has been connected for a while, where a
 * resumed session has no catch-up. In a room (and a private chat of one) it
 * stays till the room has us, or as long as libtacky waits for that.
 */

export type ChangeKind = 'edit' | 'reaction' | 'retraction';

/** How long a connection stands before what waited is taken to have gone. */
const GONE_MS = 30_000;

/** How long libtacky keeps a change for a room that does not take us (its message.tcl: twice RoomWaitMs), and a little. */
const ROOM_MS = 65 * 60_000;

/** One row's changes that wait: their kinds, as MARK's letters, and since when its room has kept them, ms. */
interface Note {
    m: string;
    out?: number;
}

/** Per account and chat (`accChatKey`), by row. */
type Notes = Record<string, Record<MsgKey, Note>>;

const MARK: Record<ChangeKind, string> = { edit: 'e', reaction: 'r', retraction: 'x' };

/** Why a change was refused, in words: libtacky's own for these name devices, sizes and rooms. */
function refusalReason(condition: string, error: string): string {
    if (condition === 'encrypt') return t('Could not encrypt');
    // Of a change, `matrix` is this alone (libtacky since 1.5-rc10).
    if (condition === 'matrix') return t('You trust none of their devices');
    if (condition === 'not_encrypted') return t('Not encrypted');
    if (condition === 'too-large') return t('Too long for your server');
    if (condition === 'not-in-room') return t('You are not in this room.');
    if (condition === 'identity_changed') return t('Their identity changed');
    if (condition === 'delivery' && (!error || error === condition)) return t('Could not deliver');
    return error && error !== condition ? error : conditionWords(condition) || condition;
}

/** A change of ours that came back refused: which, and what is said of it. */
export interface Refusal {
    change: ChangeKind;
    words: string;
}

/**
 * What a `message <EditRefused>` says. Its `change` (libtacky 1.5.0-rc2):
 * `edit`, `retract` or `reaction`; without one it is a correction, as before.
 */
export function refusalOf(args: Record<string, unknown>): Refusal {
    const reason = refusalReason(wireStr(args.condition), wireStr(args.error));
    switch (wireStr(args.change)) {
        case 'retract':
            return { change: 'retraction', words: t('Message not deleted: {reason}', { reason }) };
        case 'reaction':
            return { change: 'reaction', words: t('Reaction not sent: {reason}', { reason }) };
        default:
            return { change: 'edit', words: t('Edit not sent: {reason}', { reason }) };
    }
}

export class OwnChanges extends Observable {
    #store: Store;
    /** The notes as last read or written, and the text they are of: every window writes them, and Start over drops them. */
    #notes: Notes = {};
    #text: string | null = null;
    /** Per account, chat and row: the last change of ours that did not go. In memory. */
    #refused = new Map<string, Refusal>();
    #timers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const { backend } = store;
        backend.on('conn', 'State', (a) => this.#conn(wireStr(a.acc), wireStr(a.state) === 'connected'));
        backend.on('message', 'CatchupDone', (a) => {
            // One that stopped short (`reason`) sent nothing.
            if (!wireStr(a.reason)) this.#gone(wireStr(a.acc), wireStr(a.jid));
        });
        backend.on('message', 'EditRefused', (a) => {
            const [acc, jid, key] = [wireStr(a.acc), wireStr(a.jid), eventKey(a)];
            if (!acc || !jid || !key) return;
            const r = refusalOf(a);
            this.#drop(acc, jid, key, r.change);
            this.#refused.set(rowKey(acc, jid, key), r);
            this.changed();
        });
        onAccountRemoved(backend, (acc) => {
            this.#write((notes) => {
                for (const k of Object.keys(notes)) if (k.startsWith(`${acc}\n`)) delete notes[k];
            });
            for (const k of [...this.#refused.keys()]) if (k.startsWith(`${acc}\n`)) this.#refused.delete(k);
            this.#stop(acc);
        });
        for (const [acc, state] of Object.entries(store.state.connState)) this.#conn(acc, state === 'connected');
    }

    /** libtacky took a change of ours; with no connection it waits. */
    made(acc: string, jid: string, key: MsgKey, kind: ChangeKind): void {
        // A correction's word was seen to as it was sent (drafts.ts); a refusal may have come since.
        if (kind !== 'edit') this.settle(acc, jid, key);
        if (!key || this.#store.state.connState[acc] === 'connected') return;
        this.#write((notes) => {
            const row = ((notes[accChatKey(acc, jid)] ??= {})[key] ??= { m: '' });
            if (!row.m.includes(MARK[kind])) row.m += MARK[kind];
        });
    }

    /** Whether one of these changes of the row waits to go. */
    waits(acc: string, jid: string, key: MsgKey, ...kinds: ChangeKind[]): boolean {
        const marks = this.#read()[accChatKey(acc, jid)]?.[key]?.m;
        return !!marks && kinds.some((x) => marks.includes(MARK[x]));
    }

    /** The row's last change that did not go; null when none was refused, or it was seen to. */
    refused(acc: string, jid: string, key: MsgKey): Refusal | null {
        return this.#refused.size ? (this.#refused.get(rowKey(acc, jid, key)) ?? null) : null;
    }

    /** A refusal told of the row `from` (a caption's own) is of `to`, the row that shows it. */
    refile(acc: string, jid: string, from: MsgKey, to: MsgKey): void {
        const why = this.refused(acc, jid, from);
        this.#refused.delete(rowKey(acc, jid, from));
        if (why) this.#refused.set(rowKey(acc, jid, to), why);
        this.changed();
    }

    /** The refused change was seen to: made anew, or let go. */
    settle(acc: string, jid: string, key: MsgKey): void {
        if (this.#refused.delete(rowKey(acc, jid, key))) this.changed();
    }

    /**
     * Whether another window has just put the words of this refused
     * correction up (`take`): the one it was sent from.
     */
    taken(acc: string, jid: string, key: MsgKey): boolean {
        const t = localJson(CHANGES_TAKEN_KEY) as { row?: unknown; at?: unknown } | null;
        return t?.row === rowKey(acc, jid, key) && Date.now() - Number(t.at) < 10_000;
    }

    /** This window puts them up: said to the main one, which else finds them in the message's history. */
    take(acc: string, jid: string, key: MsgKey): void {
        if (!isMainWindow()) localSetJson(CHANGES_TAKEN_KEY, { row: rowKey(acc, jid, key), at: Date.now() });
    }

    #drop(acc: string, jid: string, key: MsgKey, kind: ChangeKind): void {
        const k = accChatKey(acc, jid);
        if (!this.waits(acc, jid, key, kind)) return;
        this.#write((notes) => {
            const row = notes[k]![key]!;
            row.m = row.m.replace(MARK[kind], '');
            if (!row.m) delete notes[k]![key];
        });
    }

    #conn(acc: string, up: boolean): void {
        if (!up) return this.#stop(acc);
        if (this.#timers.has(acc) || !this.#any(acc)) return;
        this.#timers.set(
            acc,
            setTimeout(() => {
                this.#timers.delete(acc);
                this.#gone(acc, '');
            }, GONE_MS),
        );
    }

    #stop(acc: string): void {
        clearTimeout(this.#timers.get(acc));
        this.#timers.delete(acc);
    }

    #any(acc: string): boolean {
        return Object.keys(this.#read()).some((k) => k.startsWith(`${acc}\n`));
    }

    /** The room `chat` is, or is a private chat of, and whether it has us; null for a person's chat. */
    #room(chat: string): { jid: string; in: boolean } | null {
        const jid = roomOf(chat).split('/')[0]!;
        const c = this.#store.state.chats.find((x) => x.groupchat && roomOf(x.jid) === jid);
        return c || chat.endsWith('?join') ? { jid, in: c?.room_state === 'joined' } : null;
    }

    /** What waited in the account's chats has gone (`jid` '' for its own archive: every chat, but where a room is to take us first), or in one room. */
    #gone(acc: string, jid: string): void {
        if (!acc || this.#store.state.connState[acc] !== 'connected' || !this.#any(acc)) return;
        const now = Date.now();
        this.#write((notes) => {
            for (const [k, rows] of Object.entries(notes)) {
                if (!k.startsWith(`${acc}\n`)) continue;
                const chat = k.slice(acc.length + 1);
                const room = this.#room(chat);
                if (jid ? chat === jid || room?.jid === roomOf(jid) : !room || room.in) delete notes[k];
                else if (!jid) for (const [key, row] of Object.entries(rows)) if (now - (row.out ??= now) > ROOM_MS) delete rows[key];
            }
        });
        if (this.#any(acc)) this.#conn(acc, true);
    }

    #read(): Notes {
        const text = localGet(CHANGES_KEY);
        if (text !== this.#text) {
            this.#text = text;
            const v = localJson(CHANGES_KEY);
            this.#notes = v && typeof v === 'object' && !Array.isArray(v) ? (v as Notes) : {};
        }
        return this.#notes;
    }

    /** The notes read anew, changed and kept; in memory alone where the browser keeps nothing. */
    #write(change: (notes: Notes) => void): void {
        const notes = this.#read();
        change(notes);
        for (const [k, rows] of Object.entries(notes)) if (!Object.keys(rows).length) delete notes[k];
        localSetJson(CHANGES_KEY, notes);
        this.#text = localGet(CHANGES_KEY);
        this.changed();
    }
}

function rowKey(acc: string, jid: string, key: MsgKey): string {
    return `${accChatKey(acc, jid)}\n${key}`;
}

export function ownChanges(store: Store): OwnChanges {
    return store.feature('own-changes', (s) => new OwnChanges(s));
}
