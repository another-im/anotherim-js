import { chatAcc, roomOf, type ChatEntry } from '../protocol/model.js';
import type { AndroidShell } from './android-shell.js';
import { pushMute } from './mute.js';
import { keyFor } from './notifications.js';
import { wireStr } from '../protocol/coerce.js';
import type { Store } from './store.js';

/**
 * The muted chats, told to the shell so a push for one of them stays quiet
 * while no page is up to ask: the Android shell's PushMutes.kt (the
 * bridge's `pushMutes`) and the desktop shell's push_mutes.rs (the
 * `push_mutes` command), one rule for both. A push reaches the shell's
 * UnifiedPush connector with its chat named by the sealed summary's sender
 * -- the contact's bare JID, or the room's for a groupchat message -- and
 * nothing else, so the shell has to know the mute list beforehand. A chat
 * muted outright gets nothing, mention or not; one muted with mentions
 * getting through (`notify` `mentions`, a room's default) rings for a push
 * whose summary flags it a mention of this user (mod_apush's `mention`)
 * and shows nothing for any other; a quiet chat shows any other silent.
 * The browser's worker has the same
 * list in IndexedDB (push-mirror.ts); this is its shells' twin. Our own
 * mute is what counts: the bookmark's XEP-0492 setting is libtacky's to
 * apply once the messages are fetched.
 *
 * Each account's list is sent whole, replacing the one before, and only when
 * it changed, from the store's chat list, which holds every account's rows
 * (once an account has any: no rows is a list not loaded yet, never
 * "nothing muted"). Muting is tacky's and synced across devices (NOTIFY.md
 * §2), so a mute set on another device arrives as an `<Item>` and moves
 * the store's row like any other.
 *
 * And a connected account's senderless push notice ("New message
 * (ann@...)") is withdrawn: the live session catches up from here and
 * alerts, mute applied, for each chat that deserves it.
 */
export interface MuteShell {
    /** `acc`'s muted chats as `muteRows` JSON; a promise that rejects when it did not arrive. */
    pushMutes(acc: string, json: string): void | Promise<unknown>;
    /** Withdraw the notice keyed `acc\u001fjid` (`keyFor`). */
    withdraw(key: string): void;
    /** The chat in front of the reader, by its notice's key, '' for none (Android, MentionNotices.kt). */
    opened?(key: string): void;
    /** Its list names the rooms on every message too (`all`): what rings while the messages are locked (Android, SealedNotices.kt). */
    readonly loudRooms?: boolean;
    /** The backend caught up with messages of `acc`'s room (Android, MentionNotices.kt). */
    caughtUp?(acc: string, jid: string): void;
}

export interface MuteRow {
    jid: string;
    /** "" or `never` (no end), or an RFC 3339 stamp. */
    until: string;
    /** A mention still alerts (a room on mentions only): a push flagged a mention rings, any other shows nothing. */
    mentions: boolean;
    /** A quiet chat (every message, no sound): a push flagged a mention rings, any other is shown silent. */
    quiet?: true;
    /** No mute: a room on every message, for a shell that asks for them (`MuteShell.loudRooms`). */
    all?: true;
}

/** The muted rows of a chat list (`pushMute`: a room on mentions only too), the expiry applied, in JID order; with `loud` the rooms on every message as well (`all`). */
export function muteRows(chats: readonly ChatEntry[], now = Date.now(), loud = false): MuteRow[] {
    const rows = new Map<string, MuteRow>();
    for (const c of chats) {
        const m = pushMute(c, now);
        const jid = roomOf(c.jid);
        if (!m) {
            if (loud && (c.groupchat || c.jid.endsWith('?join'))) rows.set(jid, { jid, until: '', mentions: false, all: true });
            continue;
        }
        rows.set(jid, { jid, ...m });
    }
    return [...rows.values()].sort((a, b) => (a.jid < b.jid ? -1 : a.jid > b.jid ? 1 : 0));
}

export class ShellMuteSync {
    #store: Store;
    #shell: MuteShell;
    /** acc -> the JSON last sent. */
    #sent = new Map<string, string>();
    /** The store's lists as last looked at, so a patch elsewhere costs nothing. */
    #seen: readonly ChatEntry[] | null = null;
    #seenAccounts: readonly string[] | null = null;

    constructor(store: Store, shell: MuteShell) {
        this.#store = store;
        this.#shell = shell;
        store.subscribe(() => this.#scan());
        store.onConnected((acc) => {
            this.#shell.withdraw(keyFor(acc, ''));
            // A push that did not decrypt named no account either.
            this.#shell.withdraw(keyFor('', ''));
        });
        if (shell.caughtUp)
            for (const name of ['CatchupDone', '<CatchupDone>'])
                store.backend.on('message', name, (args) => {
                    const jid = wireStr(args.jid);
                    if (jid.endsWith('?join') && Number(args.count) > 0) shell.caughtUp!(wireStr(args.acc), jid);
                });
        if (shell.opened) {
            store.subscribe(() => this.#open());
            document.addEventListener('visibilitychange', () => this.#open());
            this.#open();
        }
        this.#scan();
    }

    #opened = '';

    /** The chat on screen, told as it changes and as the page comes back to it. */
    #open(): void {
        const { activeAccount, openChat } = this.#store.state;
        const key = openChat && activeAccount && document.visibilityState !== 'hidden' ? keyFor(activeAccount, openChat) : '';
        if (key === this.#opened) return;
        this.#opened = key;
        this.#shell.opened?.(key);
    }

    /** Every account's rows, as the store holds them, sent per account. */
    #scan(): void {
        const { chats, activeAccount, accounts, accountsKnown } = this.#store.state;
        if (chats === this.#seen && accounts === this.#seenAccounts) return;
        this.#seen = chats;
        this.#seenAccounts = accounts;
        // A removed account's list is emptied, so the shell keeps no mutes
        // (and no JIDs) of an account this device no longer has.
        if (accountsKnown) {
            for (const acc of [...this.#sent.keys()]) {
                if (accounts.includes(acc)) continue;
                this.#send(acc, []);
                this.#sent.delete(acc);
            }
        }
        const byAccount = new Map<string, ChatEntry[]>();
        for (const c of chats) {
            const acc = chatAcc(c, activeAccount);
            if (!acc || (accountsKnown && !accounts.includes(acc))) continue;
            const rows = byAccount.get(acc);
            if (rows) rows.push(c);
            else byAccount.set(acc, [c]);
        }
        for (const [acc, rows] of byAccount) this.#send(acc, rows);
    }

    #send(acc: string, chats: readonly ChatEntry[]): void {
        const json = JSON.stringify(muteRows(chats, Date.now(), this.#shell.loudRooms));
        if (this.#sent.get(acc) === json) return;
        this.#sent.set(acc, json);
        const failed = (err: unknown) => {
            if (this.#sent.get(acc) === json) this.#sent.delete(acc);
            console.warn('anotherim: the mute list did not reach the shell', err);
        };
        try {
            const r = this.#shell.pushMutes(acc, json);
            if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).catch(failed);
        } catch (err) {
            failed(err);
        }
    }
}

/**
 * The shell to tell, if any: the Android bridge, else the desktop shell's
 * commands under Tauri; a browser has none (its worker reads push-mirror.ts).
 */
export function muteShell(android: AndroidShell | null, inTauri: boolean): MuteShell | null {
    if (android) {
        return { loudRooms: true, pushMutes: (acc, json) => android.pushMutes(acc, json), withdraw: (key) => android.withdraw(key), opened: (key) => android.chatOpened?.(key), caughtUp: (acc, jid) => android.roomCaughtUp?.(acc, jid) };
    }
    if (!inTauri) return null;
    const call = async (cmd: string, args: Record<string, unknown>) => {
        const { invoke } = await import('@tauri-apps/api/core');
        return invoke(cmd, args);
    };
    return {
        pushMutes: (acc, json) => call('push_mutes', { acc, json }),
        withdraw: (key) => void call('notify_withdraw', { key }).catch(() => undefined),
    };
}

/** Keep `shell` told of the mute lists (nothing when there is none). */
export function shellMuteSync(store: Store, shell: MuteShell | null): ShellMuteSync | null {
    if (!shell) return null;
    return store.feature('shell-mutes', (s) => new ShellMuteSync(s, shell));
}
