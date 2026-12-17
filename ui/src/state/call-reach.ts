/**
 * Whether a 1:1 contact can be rung, and how sure we are of it (one who
 * appears offline is rung after a confirmation).
 *
 * libtacky's `callable` folds two things into one false: no online device
 * of theirs advertises the Jingle call features (they cannot take a call),
 * and no device of theirs is online at all (we cannot know). A call to the
 * second still reaches them: the JMI propose goes to the bare JID, so the
 * server's push rings their phone. So:
 *
 *   - `yes`: the list says they can take one (`callable`);
 *   - `offline`: a contact of ours with nothing online that we can see --
 *     the buttons look inactive but stay pressable, and the call is placed
 *     after a confirm (Store.startCall);
 *   - `no`: nothing to ring -- a room, a room PM, a secret chat, a bot, a
 *     Matrix chat whose gateway takes no calls, a stranger, ourselves, or a
 *     contact who is online and whose devices say they take no call.
 *
 * Pure on the entry, so it imports nothing that imports the store.
 */
import { t } from '../i18n/index.js';
import type { ChatEntry } from '../protocol/model.js';
import { isPm } from './muc-pm.js';
import { rowAtGateway } from '../protocol/megolm.js';

const bare = (jid: string): string => jid.split('/')[0] ?? jid;

export type CallReach = 'yes' | 'offline' | 'no';

/** The reach of `chat` (null: no entry) for an account whose own bare JID is `own`. */
export function callReach(chat: ChatEntry | null | undefined, own = ''): CallReach {
    if (!chat || chat.groupchat || chat.kind === 'secret' || chat.kind === 'mtproto' || isPm(chat)) return 'no';
    // Ourselves, before `callable`: another device of ours may take calls, but our own address is never rung.
    if (chat.self === 1 || chat.self === true || (own && bare(chat.jid) === bare(own))) return 'no';
    if (chat.callable === true) return 'yes';
    // A Matrix chat's `callable` is its gateway's: not "unknown", but "no calls there".
    if (rowAtGateway(chat) || chat.bot === true || chat.source !== 'roster') return 'no';
    // Online (as far as this session knows) and still not callable: their devices take no call.
    if (chat.presence && !chat.presence_stale) return 'no';
    return 'offline';
}

/** The title of a call button for a contact who appears offline. */
export function offlineCallTitle(name: string): string {
    return t('{name} appears to be offline', { name });
}

/** The confirm before ringing a contact who appears offline. */
export function offlineCallQuestion(name: string): { title: string; confirm: string } {
    return { title: t('{name} appears to be offline. Call anyway?', { name }), confirm: t('Call') };
}
