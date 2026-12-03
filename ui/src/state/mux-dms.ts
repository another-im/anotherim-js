import { chatAcc, type ChatEntry } from '../protocol/model.js';
import { normJid } from '../protocol/jid.js';
import type { MuxParticipant } from '../protocol/mux.js';
import type { Store } from './store.js';
import { isListed } from './chat-actions.js';
import { isPm } from './muc-pm.js';
import { isSecret } from './secret-chat.js';
import { isSelfChat } from './self-chat.js';
import { mux } from './mux.js';

/*
 * A MUX room page's Direct messages (the owner, 2026-12-03, Mattermost's
 * sidebar): ordinary one-to-one chats, the very rows of the chat list --
 * one per person, OMEMO as any, nothing kept per room -- with the room's
 * members whose real JID we know (`mux participants` gives it where we
 * hold view-jids). A guest whose address is hidden is never offered: no
 * MUC private messages here.
 */

/** The room's members we may write to: each with a real JID, us left out, once each. */
export function dmMembers(store: Store, acc: string, room: string): Array<MuxParticipant & { jid: string }> {
    const me = normJid(acc);
    const seen = new Set<string>();
    const out: Array<MuxParticipant & { jid: string }> = [];
    for (const p of mux(store).members(acc, room)?.list ?? []) {
        const jid = p.jid ? normJid(p.jid) : '';
        if (!jid || jid === me || seen.has(jid)) continue;
        seen.add(jid);
        out.push({ ...p, jid });
    }
    return out;
}

/** Whether a row is a plain one-to-one chat of `acc`: not a room, a private message, a secret chat nor the chat with oneself. */
function isDirect(c: ChatEntry, acc: string, active: string): boolean {
    return !c.groupchat && !isPm(c) && !isSecret(c) && !isSelfChat(c, acc) && chatAcc(c, active) === acc && isListed(c);
}

/** The room's Direct messages: the listed one-to-one chats with its members, the newest first. */
export function roomDms(store: Store, acc: string, room: string): ChatEntry[] {
    const members = new Set(dmMembers(store, acc, room).map((p) => p.jid));
    if (!members.size) return [];
    const active = store.state.activeAccount;
    return store.state.chats
        .filter((c) => isDirect(c, acc, active) && members.has(normJid(c.jid)))
        .sort((a, b) => (b.last_activity ?? 0) - (a.last_activity ?? 0));
}
