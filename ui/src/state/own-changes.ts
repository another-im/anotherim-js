import { wireStr } from '../protocol/coerce.js';
import { eventKey, type MsgKey } from '../protocol/message-key.js';
import { roomOf } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { localJson, localSetJson } from './local.js';
import { Observable } from './observable.js';
import { accChatKey, onAccountRemoved } from './per-account.js';
import type { Store } from './store.js';

/*
 * What we changed on a message with no connection -- a correction, a
 * reaction, a retraction -- and corrections that came back refused.
 *
 * libtacky (since 1.5.0-rc2) keeps such a change, over a restart too, and
 * sends it once; the row shows it at once and says nowhere that it has not
 * gone. So the page notes which rows wait, by their keys and never their
 * words, on this device, and the rows say so (message-row.ts `changeWaits`,
 * `reactionWaits`) while nothing can go (room-away.ts `waitingWords`). A note
 * is dropped once the chat's catch-up is over, which is when libtacky sends
 * what waited, or once the account has been connected for a while, where a
 * resumed session has no catch-up.
 */

export type ChangeKind = 'edit' | 'reaction' | 'retraction';

const KEPT = 'aim.changes.waiting';

/** How long a connection stands before what waited is taken to have gone. */
const GONE_MS = 30_000;

const MARK: Record<ChangeKind, string> = { edit: 'e', reaction: 'r', retraction: 'x' };

/** Why a correction was refused, in words: libtacky's own for these two name devices and sizes. */
export function editRefusal(condition: string, error: string): string {
    if (condition === 'encrypt') return t('Could not encrypt');
    if (condition === 'too-large') return t('Too long for your server');
    return error || condition;
}

export class OwnChanges extends Observable {
    #store: Store;
    /** Per account and chat (`accChatKey`), the rows with a change that waits: which kinds, as MARK's letters. */
    #waiting = new Map<string, Map<MsgKey, string>>();
    /** Per account, chat and row: why its last correction did not go. In memory. */
    #refused = new Map<string, string>();
    #timers = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(store: Store) {
        super();
        this.#store = store;
        const held = (localJson(KEPT) ?? {}) as Record<string, unknown>;
        for (const [k, rows] of Object.entries(held)) {
            if (rows && typeof rows === 'object') this.#waiting.set(k, new Map(Object.entries(rows).map(([key, v]) => [key, String(v)])));
        }
        const { backend } = store;
        backend.on('conn', 'State', (a) => this.#conn(wireStr(a.acc), wireStr(a.state) === 'connected'));
        backend.on('message', 'CatchupDone', (a) => {
            // One that stopped short (`reason`) sent nothing.
            if (!wireStr(a.reason)) this.#gone(wireStr(a.acc), wireStr(a.jid));
        });
        backend.on('message', 'EditRefused', (a) => {
            const [acc, jid, key] = [wireStr(a.acc), wireStr(a.jid), eventKey(a)];
            if (!acc || !jid || !key) return;
            this.#drop(acc, jid, key, 'edit');
            this.#refused.set(rowKey(acc, jid, key), editRefusal(wireStr(a.condition), wireStr(a.error)));
            this.changed();
        });
        onAccountRemoved(backend, (acc) => {
            for (const k of [...this.#waiting.keys()]) if (k.startsWith(`${acc}\n`)) this.#waiting.delete(k);
            for (const k of [...this.#refused.keys()]) if (k.startsWith(`${acc}\n`)) this.#refused.delete(k);
            this.#stop(acc);
            this.#keep();
        });
        for (const [acc, state] of Object.entries(store.state.connState)) this.#conn(acc, state === 'connected');
    }

    /** libtacky took a change of ours; with no connection it waits. */
    made(acc: string, jid: string, key: MsgKey, kind: ChangeKind): void {
        if (kind !== 'reaction') this.settle(acc, jid, key);
        if (!key || this.#store.state.connState[acc] === 'connected') return;
        const k = accChatKey(acc, jid);
        const rows = this.#waiting.get(k) ?? new Map<MsgKey, string>();
        const was = rows.get(key) ?? '';
        if (was.includes(MARK[kind])) return;
        rows.set(key, was + MARK[kind]);
        this.#waiting.set(k, rows);
        this.#keep();
    }

    /** Whether one of these changes of the row waits to go. */
    waits(acc: string, jid: string, key: MsgKey, ...kinds: ChangeKind[]): boolean {
        const marks = this.#waiting.get(accChatKey(acc, jid))?.get(key);
        return !!marks && kinds.some((x) => marks.includes(MARK[x]));
    }

    /** Why the row's last correction did not go; '' when none was refused, or it was seen to. */
    refused(acc: string, jid: string, key: MsgKey): string {
        return this.#refused.size ? (this.#refused.get(rowKey(acc, jid, key)) ?? '') : '';
    }

    /** A refusal told of the row `from` (a caption's own) is of `to`, the row that shows it. */
    refile(acc: string, jid: string, from: MsgKey, to: MsgKey): void {
        const why = this.refused(acc, jid, from);
        this.#refused.delete(rowKey(acc, jid, from));
        if (why) this.#refused.set(rowKey(acc, jid, to), why);
        this.changed();
    }

    /** The refused correction was seen to: sent anew, or let go. */
    settle(acc: string, jid: string, key: MsgKey): void {
        if (this.#refused.delete(rowKey(acc, jid, key))) this.changed();
    }

    #drop(acc: string, jid: string, key: MsgKey, kind: ChangeKind): void {
        const k = accChatKey(acc, jid);
        const rows = this.#waiting.get(k);
        const left = (rows?.get(key) ?? '').replace(MARK[kind], '');
        if (!rows?.has(key)) return;
        if (left) rows.set(key, left);
        else rows.delete(key);
        if (!rows.size) this.#waiting.delete(k);
        this.#keep();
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
        return [...this.#waiting.keys()].some((k) => k.startsWith(`${acc}\n`));
    }

    /** What waited in the account's chats has gone (`jid` '' for its own archive: every chat but the rooms), or in one room. */
    #gone(acc: string, jid: string): void {
        if (!acc || this.#store.state.connState[acc] !== 'connected') return;
        let any = false;
        for (const k of [...this.#waiting.keys()]) {
            if (!k.startsWith(`${acc}\n`)) continue;
            const chat = k.slice(acc.length + 1);
            const room = this.#store.state.chats.find((c) => c.groupchat && c.jid === chat);
            // A room's waits for the room to have us, whatever the account's archive says.
            const over = jid ? chat === jid || (!!room && roomOf(chat) === roomOf(jid)) : !room || room.room_state === 'joined';
            if (over) any = this.#waiting.delete(k) || any;
        }
        if (any) this.#keep();
        if (this.#any(acc)) this.#conn(acc, true);
    }

    #keep(): void {
        localSetJson(KEPT, Object.fromEntries([...this.#waiting].map(([k, rows]) => [k, Object.fromEntries(rows)])));
        this.changed();
    }
}

function rowKey(acc: string, jid: string, key: MsgKey): string {
    return `${accChatKey(acc, jid)}\n${key}`;
}

export function ownChanges(store: Store): OwnChanges {
    return store.feature('own-changes', (s) => new OwnChanges(s));
}
