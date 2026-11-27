import type { TagFilter } from '../protocol/generated/api.js';
import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { chatKeyOf, normJid, tagMatches } from './tag-filter.js';
import { tags } from './tags.js';
import type { Store } from './store.js';
import { workspaces, type Workspace } from './workspaces.js';

/*
 * A chat put into a workspace or taken out of it by hand (the row menu's
 * and the selection bar's "Move to workspace ›", the user, 2026-11-27):
 * the workspace's own lists, as its editor's "Add chats…" and "Leave out
 * chats…" write them (workspace-editor-sheet.ts #tick). In: the chat in
 * `chats` on its account (`chat_accounts`), out of `exclude`. Out: off
 * `chats`, and onto `exclude` when a rule (a kind, a domain, a group, an
 * account) would still show it. Chats is no target: it shows everything.
 */

/** A chat of a row, for the lists: its key and its account (bare). */
export interface Pick {
    key: string;
    acc: string;
}

export function pickOf(c: ChatEntry, fallback: string): Pick {
    return { key: chatKeyOf(c.jid), acc: normJid(chatAcc(c, fallback)) };
}

type Lists = Record<string, string[]>;

function listOf(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function mapOf(v: unknown): Lists {
    return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Lists) } : {};
}

/** `key` added to a list on `acc`: kept as it is when already on every account. */
function add(list: string[], accs: Lists, key: string, acc: string): void {
    if (!list.includes(key)) {
        list.push(key);
        accs[key] = [acc];
        return;
    }
    const now = accs[key];
    if (!now) return;
    if (!now.includes(acc)) accs[key] = [...now, acc];
}

/** `key` taken off a list on `acc`; one listed on every account goes whole. */
function drop(list: string[], accs: Lists, key: string, acc: string): string[] {
    if (!list.includes(key)) return list;
    const now = accs[key];
    const left = now ? now.filter((a) => a !== acc) : [];
    if (left.length) {
        accs[key] = left;
        return list;
    }
    delete accs[key];
    return list.filter((k) => k !== key);
}

/**
 * `filter` with `picks` in (`on`) or out. `rows` the picks' rows, to see
 * whether a rule still shows one taken off `chats`: that one is left out.
 */
export function withChats(filter: TagFilter, picks: readonly Pick[], on: boolean, rows: readonly ChatEntry[] = []): TagFilter {
    const f = { ...(filter as Record<string, unknown>) };
    let chats = listOf(f.chats);
    let exclude = listOf(f.exclude);
    const chatAccs = mapOf(f.chat_accounts);
    const excludeAccs = mapOf(f.exclude_accounts);
    const pickedOn = mapOf(f.picked_on) as unknown as { chats?: Lists; exclude?: Lists };
    for (const p of picks) {
        // The account a chat is listed on is the wire's chat_accounts from now on.
        if (pickedOn.chats) delete pickedOn.chats[p.key];
        if (pickedOn.exclude) delete pickedOn.exclude[p.key];
        if (on) {
            add(chats, chatAccs, p.key, p.acc);
            exclude = drop(exclude, excludeAccs, p.key, p.acc);
        } else {
            chats = drop(chats, chatAccs, p.key, p.acc);
        }
    }
    const out: Record<string, unknown> = { ...f, chats, exclude, chat_accounts: chatAccs, exclude_accounts: excludeAccs };
    if (f.picked_on) out.picked_on = pickedOn;
    if (!on) {
        // Still shown by a rule: left out by hand, as the editor's Leave out chats… does.
        for (const p of picks) {
            const row = rows.find((c) => chatKeyOf(c.jid) === p.key && normJid(chatAcc(c, p.acc)) === p.acc);
            if (row && tagMatches(out as TagFilter, row, p.acc)) add(exclude, excludeAccs, p.key, p.acc);
        }
    }
    for (const k of ['chats', 'exclude'] as const) if (!(out[k] as string[]).length) delete out[k];
    for (const k of ['chat_accounts', 'exclude_accounts'] as const) if (!Object.keys(out[k] as Lists).length) delete out[k];
    return out as TagFilter;
}

/** The workspaces a chat can be moved to: every one but Chats (which has everything). */
export function workspaceTargets(store: Store): Workspace[] {
    return workspaces(store).list.filter((w) => !w.isDefault);
}

/** Whether every row of `rows` is under `w`. */
export function holdsAll(store: Store, w: Workspace, rows: readonly ChatEntry[], fallback: string): boolean {
    const ws = workspaces(store);
    return rows.length > 0 && rows.every((c) => ws.shows(w, c, chatAcc(c, fallback)));
}

/** Put `rows` into `w` (`on`) or take them out, and save it. */
export async function setMembership(store: Store, w: Workspace, rows: readonly ChatEntry[], on: boolean, fallback: string): Promise<void> {
    const picks = rows.map((c) => pickOf(c, fallback));
    const filter = withChats(w.filter, picks, on, rows);
    await tags(store).save({ id: w.id, name: w.tagName, filter });
}
