import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { isPm } from '../state/muc-pm.js';
import { isMtproto } from '../state/mtproto.js';
import { shortJid } from './format.js';
import { modules } from '../edition.js';

/*
 * Who is offered a call, and the question before one to a contact the list
 * says cannot take it -- one rule for every way to start a call: the chat
 * header's button, contact info's Call tile, Start call on a chat row and in
 * the contacts window, the calls sheet's ring back, a logged call's glyph and
 * the call screen's Call again (the user, 2026-10-31: "sometimes it shows
 * contact is offline and it is unable to make a call -- however i guess we
 * should be able to but with confirmation to make a call to offline user",
 * then "yes, add the confirmation to other call entry points").
 */

/** What the rule reads of a chat: the chat list's entry, or one made up for a roster item that has none. */
export type CallPeer = Pick<ChatEntry, 'jid' | 'name' | 'callable' | 'source' | 'groupchat' | 'pm' | 'kind'>;

/**
 * Whether a call to this chat is offered at all. Never in a build without
 * the calls module, nor to a room, a private
 * message with one of its occupants, or a Telegram secret chat (mtproto),
 * which have nobody to ring. A roster contact always, offline or with no
 * device that says it takes calls too: the engine's XEP-0353 propose goes to
 * the bare JID with a store hint, so a phone asleep behind push may still
 * ring (`askCall` asks first). Someone with no roster item -- a stranger's
 * chat -- only where the list says they can take one, since without their
 * presence "looks offline" is no reading of them. A call already up is each
 * button's own business (disabled there; the engine refuses a second).
 */
export function callOffered(chat: CallPeer | null | undefined): boolean {
    // A build without the calls module has no call to start (MODULES=, edition.ts).
    if (!modules.calls) return false;
    if (!chat || chat.groupchat || isPm(chat) || isMtproto(chat)) return false;
    return chat.callable === true || chat.source === 'roster';
}

/**
 * The question before a call: none for a contact the list says can take one
 * (false, no `anyway`); "Call anyway?" for anyone else -- they look offline,
 * or none of their devices says it takes calls, and the call may ring out
 * unanswered -- with Call (true: the store is told `anyway`) and Cancel (null:
 * start nothing).
 */
export async function askCall(store: Store, chat: Pick<CallPeer, 'jid' | 'name' | 'callable'>): Promise<boolean | null> {
    if (chat.callable === true) return false;
    const ok = await store.ui.confirm({
        title: t('Call anyway?'),
        text: t('{name} looks offline, or none of their devices says it takes calls. The call may ring out unanswered.', {
            name: chat.name || shortJid(chat.jid),
        }),
        confirm: t('Call'),
    });
    return ok ? true : null;
}

/**
 * `askCall`, then `start(anyway)` unless the answer was Cancel. A contact
 * who can take a call is rung at once, in the same turn, as before there
 * was a question.
 */
export async function placeCall(store: Store, chat: Pick<CallPeer, 'jid' | 'name' | 'callable'>, start: (anyway: boolean) => void): Promise<void> {
    if (chat.callable === true) {
        start(false);
        return;
    }
    const anyway = await askCall(store, chat);
    if (anyway !== null) start(anyway);
}
