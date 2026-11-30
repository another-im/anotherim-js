import { t } from '../i18n/index.js';
import { keyArgs, type MsgKey } from '../protocol/message-key.js';
import type { CallInvite } from '../protocol/model.js';
import { errorText } from './observable.js';
import { oneCallAtATime } from './one-call.js';
import type { Store } from './store.js';

/**
 * Group calls (XEP-0272 Muji, invited by XEP-0482), the minimum: a
 * room's `call_invite` row answered from the chat -- Join, Decline, and
 * Leave while we are in it. The call's media are the backend's legs, one
 * per participant, which the one-to-one screens leave out (state/calls.ts
 * `isLeg`); the grid that shows them comes with groups (0.8). The row's
 * state changes arrive as `message <Edited>` of the whole row, so nothing
 * here keeps state: a request, and a toast when it is refused.
 */

/** What a row offers now: Join, Decline, Leave, or none of them. */
export interface InviteActions {
    join: boolean;
    decline: boolean;
    leave: boolean;
}

/**
 * The buttons an invite shows. Join while the call may be on (pending, or
 * one we left or answered elsewhere while the room still says it is live)
 * and we are not in it; Decline only for someone else's invite still
 * pending; Leave while we are in it. An invite the room says is over, or
 * one the inviter took back, offers nothing.
 */
export function inviteActions(inv: CallInvite, own: boolean): InviteActions {
    if (inv.active) return { join: false, decline: false, leave: true };
    if (!inv.room || inv.live === false) return { join: false, decline: false, leave: false };
    const open = inv.state === 'pending' || ((inv.state === 'joined' || inv.state === 'elsewhere' || inv.state === 'declined') && inv.live === true);
    return { join: open, decline: !own && inv.state === 'pending', leave: false };
}

/** libtacky's refusal of a call that could not be encrypted ({TACKY GROUPCALL ENCRYPTED}). */
const NOT_ENCRYPTED = /cannot encrypt a call|GROUPCALL ENCRYPTED/;

/**
 * Join the call of the invite `key` in `chat`, the camera off. A call
 * libtacky can tell would not be encrypted (the contact's app has no
 * OMEMO) is refused until the user says yes, asked here, before joining.
 */
export async function joinGroupCall(store: Store, acc: string, chat: string, key: MsgKey): Promise<void> {
    // One call at a time: the call we are in is left first, once the user agrees.
    if (!(await oneCallAtATime(store))) return;
    const join = (clear: boolean) =>
        store.api.wire.groupcall.join({ acc, chat, ...keyArgs(key, 'message_id'), video: false, ...(clear ? { allow_clear: true } : {}) });
    try {
        await join(false);
        return;
    } catch (err) {
        if (!NOT_ENCRYPTED.test(errorText(err))) {
            store.ui.toast(t('Could not join the call: {why}', { why: errorText(err) }), 4000);
            return;
        }
    }
    const ok = await store.ui.confirm({
        title: t('Call without encryption?'),
        text: t("Someone's app cannot encrypt this call."),
        confirm: t('Call anyway'),
        danger: true,
        safeFocus: true,
    });
    if (ok) await run(store, () => join(true), (why) => t('Could not join the call: {why}', { why }));
}

/** Turn down the invite `key` in `chat`. */
export async function declineGroupCall(store: Store, acc: string, chat: string, key: MsgKey): Promise<void> {
    await run(store, () => store.api.wire.groupcall.decline({ acc, chat, ...keyArgs(key) }), (why) => t('Could not decline the call: {why}', { why }));
}

/** Leave the group call held in `room`. */
export async function leaveGroupCall(store: Store, acc: string, room: string): Promise<void> {
    await run(store, () => store.api.wire.groupcall.leave({ acc, jid: room }), (why) => t('Could not leave the call: {why}', { why }));
}

async function run(store: Store, request: () => Promise<unknown>, words: (why: string) => string): Promise<void> {
    try {
        await request();
    } catch (err) {
        store.ui.toast(words(errorText(err)), 4000);
    }
}
