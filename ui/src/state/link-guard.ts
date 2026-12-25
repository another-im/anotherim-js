import { wireBool, wireStr } from '../protocol/coerce.js';
import type { OpenPgp } from './openpgp.js';
import type { Store } from './store.js';

/*
 * A sealed file's link carries its key (aesgcm://). libtacky writes the link
 * it is given into the message as the message goes: into a chat that is not
 * encrypted (any more) it would be readable with its key. So every way of
 * the page to hand a ready link over goes through `handOver`, which asks
 * libtacky how the chat's messages go in the step right before the call and
 * makes the call only on a plain yes. A no, a room that has not said yet, no
 * answer: nothing is handed over, and the file goes up anew (its row's
 * Retry). `TackyApi` refuses a link given to it any other way.
 *
 * libtacky's own ways need none of this: a forward into the clear uploads
 * the file again, `resend` and `retry_upload` keep the row's encryption.
 */

/** Whether the chat's messages go encrypted now, by libtacky's word alone. `omemo`: under OMEMO and nothing else. */
export async function linkGoes(store: Store, acc: string, chat: string, omemo = false): Promise<boolean> {
    // A room's private message is never encrypted.
    if (!acc || !chat || (chat.includes('/') && !chat.endsWith('?join'))) return false;
    try {
        if (store.peekFeature<OpenPgp>('openpgp')?.chat(acc, chat).enabled) {
            return !omemo && wireBool((await store.api.wire.ox.chat_state<{ enabled?: unknown }>({ acc, jid: chat }))?.enabled);
        }
        const s = await store.api.omemoChatState(acc, chat);
        return wireBool(s?.enabled) && wireStr(s?.reason) !== 'mode_pending';
    } catch {
        return false;
    }
}

/**
 * Hand a ready link over: `call` is made at once after the yes, nothing
 * waited for between; false where it was not made. What hears the call's
 * answer belongs into `call`.
 * `still`: whether the file is still to go (its row may be taken away while
 * libtacky answers). `goes`: the question, the chat's by default.
 */
export async function handOver(store: Store, acc: string, chat: string, call: () => void, still: () => boolean = () => true, goes = () => linkGoes(store, acc, chat)): Promise<boolean> {
    if (!(await goes()) || !still()) return false;
    store.api.withLink(call);
    // The instant between the answer and the call is nobody's: looked at once more, for the log alone.
    void goes().then((yet) => {
        if (!yet) console.warn('anotherim: a sealed file was sent as its chat stopped being encrypted');
    });
    return true;
}
