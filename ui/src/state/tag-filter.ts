import type { TagFilter } from '../protocol/generated/api.js';
import type { ChatEntry } from '../protocol/model.js';
import { isMuted } from './mute.js';

/*
 * Whether a chat row is shown under a tag: the rule of the backend's
 * `tags match`, applied here to the rows the page already holds rather than
 * asked per redraw. Kept apart from `tags.ts` so the mock backend can match
 * with it without pulling the store in.
 */

/**
 * Whether `row` satisfies every criterion of `filter` (AND); an empty filter
 * matches everything. The account is the row's own `acc`, or `acc` for a row
 * nobody stamped.
 *
 * This mirrors `proc Matches` in libtacky's lib/taco/modules/tags.tcl key
 * for key, and must stay in step with it: a tag that shows one set of chats
 * here and another to `tags match` (or to another client) is a bug in
 * whichever side moved.
 *
 * - `accounts`: the row's account, bare and lowercased, is in the list; an
 *   empty list is any account.
 * - `unread`: the row has unread messages (true) or none (false).
 * - `kind`: `chat` or `muc`, the row's `kind` (from `groupchat` for a backend
 *   that sends none); `""` is either.
 * - `jid`: a glob (`*`, `?`) over the row's bare chat JID -- a room's
 *   `?join` taken off -- case-insensitively; `""` is any.
 * - `groups`: at least one of the row's roster groups is in the list; an
 *   empty list is any.
 * - `muted`: the row is muted (true) or not (false), the expiry applied.
 *
 * A key this version does not know is ignored, as the backend ignores it.
 */
export function tagMatches(filter: TagFilter, row: ChatEntry, acc = row.acc ?? ''): boolean {
    const f = filter as Record<string, unknown>;
    const accounts = f.accounts;
    if (Array.isArray(accounts) && accounts.length && !accounts.includes(normJid(acc))) return false;
    if ('unread' in f && f.unread !== undefined) {
        if ((Number(row.unread) || 0) > 0 !== asBool(f.unread)) return false;
    }
    if (typeof f.kind === 'string' && f.kind !== '') {
        if ((row.kind ?? (row.groupchat ? 'muc' : 'chat')) !== f.kind) return false;
    }
    if (typeof f.jid === 'string' && f.jid !== '') {
        if (!globToRegExp(f.jid).test(row.jid.replace(/\?join$/, ''))) return false;
    }
    const groups = f.groups;
    if (Array.isArray(groups) && groups.length) {
        const mine = Array.isArray(row.groups) ? row.groups : [];
        if (!groups.some((g) => mine.includes(g))) return false;
    }
    if ('muted' in f && f.muted !== undefined) {
        if (isMuted(row) !== asBool(f.muted)) return false;
    }
    return true;
}

/**
 * Tcl's `string match -nocase` for the two wildcards a tag's address pattern
 * uses: `*` any run, `?` any one character; everything else stands for
 * itself. Anchored at both ends.
 */
export function globToRegExp(glob: string): RegExp {
    let src = '';
    for (const ch of glob) {
        if (ch === '*') src += '.*';
        else if (ch === '?') src += '.';
        else src += ch.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    }
    return new RegExp(`^${src}$`, 'is');
}

/** tags.tcl's AsBool: a Tcl boolean word that is true; anything else is false. */
function asBool(v: unknown): boolean {
    if (v === true || v === 1) return true;
    if (typeof v !== 'string') return false;
    return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
}

/** tags.tcl's NormJid: the bare JID, lowercased; "" for none. */
function normJid(j: string): string {
    const bare = j.trim().split('/')[0] ?? '';
    return bare.toLowerCase();
}
