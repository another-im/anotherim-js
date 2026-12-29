import { normJid } from '../protocol/jid.js';
import { reason, refusedAs, withSaid } from './reason.js';
import { t } from '../i18n/index.js';
import { matchesQuery } from './order.js';

/*
 * The rules of the "Manage members" sheet (views/sheets/room-members.ts),
 * Fluux's "Manage Membership" with our MUC/Sub beside it: a room's
 * affiliation lists (XEP-0045 §9, §10: `muc get_list`), its MUC/Sub
 * subscribers (ejabberd, `mucsub subscribers`), and what our own standing
 * lets us change on each, as libtacky's caps reckon it (muc.tcl
 * OccupantCaps / AbsentCaps), so the menu never offers what the room will
 * refuse.
 */

export type Affiliation = 'owner' | 'admin' | 'member' | 'none' | 'outcast';

/** The sheet's tabs: one per affiliation list, and the subscribers. */
export type MembersTab = 'owner' | 'admin' | 'member' | 'outcast' | 'subscriber';

/** `muc get_list -what` for each affiliation tab. */
export const LIST_WHAT: Record<Exclude<MembersTab, 'subscriber'>, string> = {
    owner: 'owners',
    admin: 'admins',
    member: 'members',
    outcast: 'outcasts',
};

/** One row of a tab: an affiliation list's item, or a subscriber. */
export interface MemberItem {
    /** The bare JID; '' for a subscriber the room names by nick alone. */
    jid: string;
    nick: string;
    affiliation: Affiliation;
    /** A ban's reason, where the room keeps one. */
    reason?: string;
}

const LEVEL: Record<string, number> = { outcast: -1, none: 0, '': 0, member: 1, admin: 2, owner: 3 };

/**
 * What we may make of someone of affiliation `target` (XEP-0045 §9 and
 * §10, libtacky's caps): an owner anything but what they are; an admin
 * only member, none or outcast, and only of someone below admin. Never a
 * change on ourselves: the caller leaves our own row out.
 */
export function affiliationsFor(mine: string, target: string): Affiliation[] {
    const now = (target || 'none') as Affiliation;
    if (mine === 'owner') return (['owner', 'admin', 'member', 'none', 'outcast'] as const).filter((a) => a !== now);
    if (mine === 'admin' && (LEVEL[now] ?? 0) < LEVEL.admin!) return (['member', 'none', 'outcast'] as const).filter((a) => a !== now);
    return [];
}

/** What the add form may give someone new: an owner every list, an admin members and bans. */
export function addChoices(mine: string): Array<Exclude<Affiliation, 'none'>> {
    if (mine === 'owner') return ['owner', 'admin', 'member', 'outcast'];
    if (mine === 'admin') return ['member', 'outcast'];
    return [];
}

/**
 * Whether the Subscribers tab is ours to see: the room speaks MUC/Sub and
 * we moderate it (ejabberd shows the list with JIDs, and takes an
 * unsubscribe of someone else, from a moderator, an admin or an owner).
 */
export function subscribersShown(features: readonly string[], role: string, affiliation: string): boolean {
    return features.includes('urn:xmpp:mucsub:0') && (role === 'moderator' || affiliation === 'owner' || affiliation === 'admin');
}

function bare(jid: unknown): string {
    return String(jid ?? '')
        .split('/')[0]!
        .trim();
}

/** `muc get_list`'s answer as rows: every item with a JID, once. */
export function listItems(answer: unknown, affiliation: Affiliation): MemberItem[] {
    const out: MemberItem[] = [];
    // Each address once, by its normalised form (`sameJid`'s): a set, not a scan of the rows so far.
    const seen = new Set<string>();
    for (const i of Array.isArray(answer) ? (answer as Array<Record<string, unknown>>) : []) {
        const jid = bare(i?.jid);
        if (!jid || seen.has(normJid(jid))) continue;
        seen.add(normJid(jid));
        const reason = String(i.reason ?? '').trim();
        out.push({ jid, nick: String(i.nick ?? ''), affiliation, ...(reason ? { reason } : {}) });
    }
    return out;
}

/** `mucsub subscribers`' answer as rows; a JID the room hides is ''. */
export function subscriberItems(answer: unknown): MemberItem[] {
    const out: MemberItem[] = [];
    for (const i of Array.isArray(answer) ? (answer as Array<Record<string, unknown>>) : []) {
        const jid = bare(i?.jid);
        const nick = String(i?.nick ?? '');
        if (!jid && !nick) continue;
        out.push({ jid, nick, affiliation: 'none' });
    }
    return out;
}

/**
 * Why a tab could not be read, as one short line: a refusal by our
 * standing (an admin asking some servers for the owners) said plainly,
 * and what the room said of it quoted; anything else in the room's words.
 */
export function readFailure(err: unknown): string {
    return refusedAs(err, { conditions: ['forbidden'], text: /forbidden|do not have permission/i }) ? withSaid(t('Not allowed for your role'), err) : reason(err);
}

/** Whether a filter lets a row through: its name, nick or JID, without case. */
export function memberMatches(item: MemberItem, name: string, filter: string): boolean {
    return matchesQuery(filter.trim().toLowerCase(), name, item.nick, item.jid);
}
