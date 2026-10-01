import type { ChatEntry } from '../protocol/model.js';
import type { AndroidShell } from './android-shell.js';
import { isMuted } from './mute.js';
import { keyFor } from './notifications.js';
import type { Store } from './store.js';

/**
 * The muted chats, told to the shell so a push for one of them stays quiet
 * while no page is up to ask: the Android shell's PushMutes.kt (the
 * bridge's `pushMutes`) and the desktop shell's push_mutes.rs (the
 * `push_mutes` command), one rule for both. A push reaches the shell's
 * UnifiedPush connector with its chat named by the sealed summary's sender
 * -- the contact's bare JID, or the room's for a groupchat message -- and
 * nothing else, so the shell has to know the mute list beforehand. A chat
 * muted outright gets nothing; one muted with mentions getting through
 * (`notify` `mentions`, a room's default) a silent notice, since a push
 * cannot say whether it is a mention. The browser's worker has the same
 * list in IndexedDB (push-mirror.ts); this is its shells' twin. Our own
 * mute is what counts: the bookmark's XEP-0492 setting is libtacky's to
 * apply once the messages are fetched.
 *
 * Each account's list is sent whole, replacing the one before, and only when
 * it changed: the active account's from the store's chat list (once there
 * is one: an empty list is a list not loaded yet, never "nothing muted"),
 * another account's from `chatlist get` when it connects and its rows'
 * `<Item>`s after. Muting is tacky's and synced across devices (NOTIFY.md
 * §2), so a mute set on another device arrives here as an `<Item>` too.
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
}

export interface MuteRow {
    jid: string;
    /** "" or `never` (no end), or an RFC 3339 stamp. */
    until: string;
    /** A mention still alerts: the push is shown silent rather than dropped. */
    mentions: boolean;
}

/** The muted rows of a chat list, the expiry applied, in JID order. */
export function muteRows(chats: readonly ChatEntry[], now = Date.now()): MuteRow[] {
    const rows = new Map<string, MuteRow>();
    for (const c of chats) {
        if (!isMuted(c, now)) continue;
        const jid = c.jid.replace(/\?join$/, '');
        rows.set(jid, { jid, until: c.muted_until || 'never', mentions: c.notify === 'mentions' });
    }
    return [...rows.values()].sort((a, b) => (a.jid < b.jid ? -1 : a.jid > b.jid ? 1 : 0));
}

export class ShellMuteSync {
    #store: Store;
    #shell: MuteShell;
    /** acc -> its chat list as last known, for an account other than the active one. */
    #others = new Map<string, Map<string, ChatEntry>>();
    /** acc -> the JSON last sent. */
    #sent = new Map<string, string>();
    /** The active account and its list as last seen, kept on as another's when the reader switches away. */
    #was: { acc: string; chats: readonly ChatEntry[] } | null = null;

    constructor(store: Store, shell: MuteShell) {
        this.#store = store;
        this.#shell = shell;
        store.subscribe(() => this.#active());
        store.onConnected((acc) => {
            this.#shell.withdraw(keyFor(acc, ''));
            if (acc !== store.state.activeAccount) void this.#fetch(acc);
        });
        store.backend.on('chatlist', 'Item', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const item = args.item as unknown as ChatEntry | undefined;
            const list = this.#others.get(acc);
            if (!list || !item || typeof item.jid !== 'string' || acc === store.state.activeAccount) return;
            list.set(item.jid, item);
            this.#send(acc, [...list.values()]);
        });
        store.backend.on('chatlist', 'Remove', (args) => {
            const acc = typeof args.acc === 'string' ? args.acc : '';
            const list = this.#others.get(acc);
            if (!list || acc === store.state.activeAccount || !list.delete(String(args.jid ?? ''))) return;
            this.#send(acc, [...list.values()]);
        });
        this.#active();
    }

    #active(): void {
        const acc = this.#store.state.activeAccount;
        const chats = this.#store.state.chats;
        if (this.#was && this.#was.acc !== acc) {
            this.#others.set(this.#was.acc, new Map(this.#was.chats.map((c) => [c.jid, c])));
            this.#was = null;
        }
        if (!acc || chats.length === 0) return;
        this.#was = { acc, chats };
        // The active account's rows are the store's now; a list kept from
        // when it was another's would go stale.
        this.#others.delete(acc);
        this.#send(acc, chats);
    }

    async #fetch(acc: string): Promise<void> {
        let chats: ChatEntry[];
        try {
            chats = await this.#store.api.chatList(acc);
        } catch {
            return;
        }
        if (acc === this.#store.state.activeAccount) return;
        this.#others.set(acc, new Map(chats.map((c) => [c.jid, c])));
        this.#send(acc, chats);
    }

    #send(acc: string, chats: readonly ChatEntry[]): void {
        const json = JSON.stringify(muteRows(chats));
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
 * The shell to tell, if any: the Android bridge where it takes the list (a
 * shell older than the page does not), else the desktop shell's commands
 * under Tauri; a browser has none (its worker reads push-mirror.ts).
 */
export function muteShell(android: AndroidShell | null, inTauri: boolean): MuteShell | null {
    if (android) {
        if (typeof android.pushMutes !== 'function') return null;
        return { pushMutes: (acc, json) => android.pushMutes!(acc, json), withdraw: (key) => android.withdraw(key) };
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
