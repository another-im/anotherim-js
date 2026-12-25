import type { Store } from './store.js';
import { mutes } from './mute.js';
import { noticeKey } from '../push/notice.js';
import { chatAcc, roomOf } from '../protocol/model.js';
import { hidesSomebody } from './hidden-senders.js';
import { plainName, titleWithAddress } from './stranger-name.js';
import { workspaces } from './workspaces.js';

/*
 * What the notices of the time the messages are locked with the device
 * (state/device-lock.ts) know of the chats: kept by the page just before it
 * reloads for the lock, read by the reloaded page's notices
 * (state/notifications.ts, `notify <Sealed>`), which otherwise know only
 * the addresses libtacky's call tier hands them.
 */

/** What the locked time's notices know of a chat: its name, whether it is a room, how quiet it is. */
export interface NoticeChat {
    name: string;
    room: boolean;
    /** 0 every message alerts, 1 only mentions (a room's default), 2 nothing. */
    quiet: 0 | 1 | 2;
    /**
     * Our nick in a room, from its bookmark: a room's message under it is
     * ours, written on another device (state/notifications.ts onSealed).
     */
    nick?: string;
    /**
     * Its notices are the page's alone, never the Mac shell's: a secret
     * chat's, which name nobody, and a room's where somebody is hidden.
     */
    page?: true;
}

const CONTEXT_KEY = 'anotherim.noticeContext';

/**
 * Keep each chat's name and quiet for the reloaded page (sessionStorage:
 * this window's, gone with it). Names and mute states only: no message,
 * no preview, nothing the call tier could not learn from the server.
 */
export function keepNoticeContext(store: Store, storage: Pick<Storage, 'setItem'> | null = session()): void {
    if (!storage) return;
    const chats = noticeChats(store);
    try {
        storage.setItem(CONTEXT_KEY, JSON.stringify({ v: 1, chats }));
    } catch {
        // A storage that refuses: the notices name addresses instead.
    }
}

/**
 * Every listed chat as its notices know it, by notice key: the context kept
 * for the locked time, and what the Mac's shell is told for the notices it
 * posts itself while the page is throttled (state/notice-shell.ts).
 */
export function noticeChats(store: Store): Record<string, NoticeChat> {
    const m = mutes(store);
    // A chat's workspaces quiet it as on the live path (state/notifications.ts): Off, or Mentions only.
    const ws = workspaces(store);
    const byWorkspace = ws.enabled && ws.list.some((w) => !!w.notify);
    const silenced = (acc: string, jid: string, mention: boolean) => m.silences(acc, jid, mention) || (byWorkspace && ws.silences(acc, jid, mention));
    const chats: Record<string, NoticeChat> = {};
    const { chats: rows, activeAccount } = store.state;
    for (const c of rows) {
        const acc = chatAcc(c, activeAccount);
        if (!acc || !c.jid) continue;
        const room = !!c.groupchat;
        const jid = roomOf(c.jid);
        const quiet = silenced(acc, c.jid, true) ? 2 : silenced(acc, c.jid, false) || (room && c.notify !== 'all') ? 1 : 0;
        // A stranger's chosen name is kept with their address beside it (state/stranger-name.ts).
        const page = c.kind === 'secret' || (room && hidesSomebody(store, acc, jid));
        chats[noticeKey(acc, jid)] = { name: c.name ? plainName(store, acc, c, titleWithAddress) : '', room, quiet, ...(room && c.nick ? { nick: c.nick } : {}), ...(page ? { page } : {}) };
    }
    return chats;
}

/** The kept context: chat key → what a notice needs, empty when nothing was kept. */
export function noticeContext(storage: Pick<Storage, 'getItem'> | null = session()): Record<string, NoticeChat> {
    try {
        const raw = storage?.getItem(CONTEXT_KEY);
        const parsed = raw ? (JSON.parse(raw) as { v?: number; chats?: Record<string, NoticeChat> }) : null;
        return parsed?.v === 1 && parsed.chats ? parsed.chats : {};
    } catch {
        return {};
    }
}

function session(): Storage | null {
    try {
        return typeof sessionStorage === 'undefined' ? null : sessionStorage;
    } catch {
        return null;
    }
}
