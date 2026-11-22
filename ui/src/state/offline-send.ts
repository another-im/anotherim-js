import type { Store } from './store.js';
import type { AccountsState } from './accounts.js';
import { SEND_OFFLINE, sendWhileOffline } from './preferences.js';
import { t } from '../i18n/index.js';

/*
 * Sends while the chat's account is not connected (the user, 2026-11-22:
 * "by default, when we are connecting, we can't send a message, buttons
 * are inactive, and when we press it, it asks a confirmation with an option
 * to remember the decision"). Two cases:
 *
 * - the account is enabled but not connected (connecting, reconnecting,
 *   waiting for the network, a failed attempt it will retry): the sends are
 *   drawn inactive yet still pressed, and a press asks "Send when back
 *   online?" -- Send queues it as ever (libtacky's outbox), "Don't ask
 *   again" with it turns Settings' "Send while offline" (SEND_OFFLINE) on,
 *   and with that on nothing is asked or greyed;
 * - the account is off (disabled by its owner): nothing can be sent, the
 *   setting notwithstanding (the user, 2026-11-22: "when the account is
 *   DISABLED ... sending is simply not possible -- no confirm, no
 *   queuing"); a press says why.
 *
 * What counts as a send: whatever would put a new stanza in the outbox
 * from the chat -- the composer's words (an edit and a scheduled or silent
 * send among them), a voice or video note, a sticker, a quick response, a
 * reaction. A retraction keeps its own confirm and is not asked twice.
 */

/** What holds a chat's sends back: `hard` when nothing can go (the account is off), with why. */
export interface SendHold {
    why: string;
    hard: boolean;
}

/**
 * Why the sends wait while an enabled account is not connected:
 * "Reconnecting…" while it waits to try again, "Connecting…" on its way up,
 * "Offline" otherwise; "" when connected. The chat header's call button
 * says the same.
 */
export function notConnectedTitle(state: string | undefined): string {
    switch (state) {
        case 'connected':
            return '';
        case 'waiting':
            return t('Reconnecting…');
        case 'connecting':
        case 'authenticating':
        case 'binding':
            return t('Connecting…');
        default:
            return t('Offline');
    }
}

/**
 * Whether the account was switched off: known to be so, not merely unread
 * yet. Read from the rail's state where it is made (boot makes it, for
 * Delivery), never made here: making it asks every account for its state.
 */
export function accountOff(store: Store, acc: string): boolean {
    const accounts = store.peekFeature<AccountsState>('accounts');
    return !!accounts && accounts.known(acc) && !accounts.enabled(acc);
}

/** What holds `acc`'s sends back now, or null when they go as ever. */
export function sendHold(store: Store, acc: string): SendHold | null {
    if (!acc) return null;
    if (accountOff(store, acc)) return { why: t('Account is off'), hard: true };
    const state = store.state.connState[acc];
    if (state === 'connected' || sendWhileOffline(store)) return null;
    return { why: notConnectedTitle(state), hard: false };
}

/**
 * The gate before a send from `acc`: true at once when nothing holds it;
 * the account off, false after a toast saying so; otherwise the question,
 * true on Send (and SEND_OFFLINE on with "Don't ask again" ticked), false
 * on Cancel or Esc.
 */
export async function askOfflineSend(store: Store, acc: string): Promise<boolean> {
    const hold = sendHold(store, acc);
    if (!hold) return true;
    if (hold.hard) {
        store.ui.toast(hold.why);
        return false;
    }
    const answer = await store.ui.confirmOption({
        title: t('Not connected'),
        text: t('Send when back online?'),
        option: { label: t("Don't ask again") },
        confirm: t('Send'),
    });
    if (!answer) return false;
    if (answer.checked) store.settings.set(SEND_OFFLINE, '1');
    return true;
}
