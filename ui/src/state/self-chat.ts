import { chatAcc, type ChatEntry } from '../protocol/model.js';
import type { Store } from './store.js';
import { ownPresence } from './own-presence.js';
import { shortJid } from '../views/format.js';
import { t } from '../i18n/index.js';

/**
 * The self chat: the chat with one's own bare JID (STORAGE.md §6.2). The
 * backend marks its row `self 1`; a backend from before that sends no such
 * field, so the rule here is the JID comparison first and the flag second.
 * The row exists once a message has been sent to it; until then the shell
 * draws a synthetic one (`withSelfRow`) so My profile's Open chat opens a
 * chat and not the blank pane, and the first message makes it real.
 *
 * While the view in front holds one account (`savedMessages`) it is
 * "Saved messages" with a bookmark for a face wherever the chat is named:
 * `selfTitle` and `selfMark`. With several, it looks like any contact's
 * chat, the contact being oneself: our name (`selfName`), our picture and our address, no
 * "Saved messages" and no bookmark for a face. Either
 * way its menus offer nothing that is about another person -- no Block…,
 * Mute…, Start call, secret chat, Add to contacts, Rename… or Remove…;
 * nothing changes on the wire.
 */
export function isSelfChat(chat: Pick<ChatEntry, 'jid' | 'groupchat' | 'self'>, acc: string): boolean {
    if (chat.self === 1 || chat.self === true) return true;
    return !!acc && !chat.groupchat && chat.jid === acc;
}

/** What the self chat is called: our nick or vCard name, else our address's local part. */
export function selfName(store: Store | null | undefined, acc: string): string {
    return (store ? ownPresence(store).name(acc) : '') || shortJid(acc);
}

/**
 * Whether the chat with oneself may be "Saved messages": always, no setting
 * since 2026-12-14 (a stored one is ignored). Where a list or a picker
 * holds several accounts' chats it is each account's own chat under its
 * name all the same (`plain` below, the owner's rule: "Saved messages" with
 * exactly one account in view).
 */
export function savedMessages(store: Store | null | undefined): boolean {
    return !!store;
}

/** Kept for the views that redraw on a change of the naming: there is no switch to follow any more. */
export function onSavedMessages(_store: Store, _fn: () => void): () => void {
    return () => {};
}

/**
 * The self chat's title where a chat is named (the list's row, the chat's
 * header, the pickers, the search, a notice): "Saved messages" with the
 * switch on, else our own name (`selfName`). Not for our name as an
 * author, which is `selfName` either way.
 */
export function selfTitle(store: Store | null | undefined, acc: string, plain = false): string {
    return savedMessages(store) && !plain ? t('Saved messages') : selfName(store, acc);
}

/** The self chat's face: the bookmark in place of our picture with the switch on, else none (our picture). `plain` as `selfTitle`'s. */
export function selfMark(store: Store | null | undefined, plain = false): 'bookmark' | '' {
    return savedMessages(store) && !plain ? 'bookmark' : '';
}

/**
 * Whether a list's rows hold the self chats of two accounts or more (the
 * owner, 2026-12-12): there two "Saved messages" would look the same, so
 * that list draws each as its account's own contact, `selfTitle` and
 * `selfMark` with `plain`. A list with one self chat keeps "Saved
 * messages". Decided over the rows one list draws, so a workspace or a
 * filter down to one account brings it back.
 */
export function plainSelves(rows: Iterable<Pick<ChatEntry, 'jid' | 'groupchat' | 'self' | 'acc'>>, acc: string): boolean {
    let first = '';
    for (const c of rows) {
        const a = chatAcc(c, acc);
        if (!isSelfChat(c, a)) continue;
        const k = a.toLowerCase();
        if (!first) first = k;
        else if (k !== first) return true;
    }
    return false;
}

/** The synthetic row of a self chat that has no history yet. */
export function selfEntry(acc: string): ChatEntry {
    return {
        acc,
        jid: acc,
        groupchat: false,
        kind: 'chat',
        autojoin: false,
        last_activity: 0,
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        source: 'free',
        pinned: 0,
        self: 1,
    };
}

/**
 * The list with `acc`'s self row at its head while that chat is open and
 * the backend has none. Another account's self chat is not this one's.
 */
export function withSelfRow(chats: ChatEntry[], acc: string, openChat: string): ChatEntry[] {
    if (!acc || openChat !== acc) return chats;
    if (chats.some((c) => chatAcc(c, acc) === acc && isSelfChat(c, acc))) return chats;
    return [selfEntry(acc), ...chats];
}

/**
 * Open the chat with ourselves on `acc` (the account menu's Saved messages,
 * as My profile's Open chat): the row the list draws for it until a first
 * message makes it real (`withSelfRow`).
 */
export function openSelfChat(store: Store, acc: string): Promise<void> {
    if (!acc) return Promise.resolve();
    return store.openChat(acc, acc);
}
