import { customColour } from './accent.js';
import { chatStyles } from './chat-style.js';
import { profileStyles } from './profile-styles.js';
import type { Store } from './store.js';

/**
 * An account's colour (the user, 2026-11-26): how the user tells their own
 * accounts apart in one list -- the account's label after a chat's name,
 * a thin ring on its chats' avatars where the list holds two accounts or
 * more, its "sending as" chip and its dot in the drawer. One colour,
 * nothing else; never the UI accent, never part of a chat's look.
 *
 * The user's alone: kept on the account's default chat style
 * (`chats set_style -color`, libtacky 1.3.0, chatstyle-0.md), synced sealed
 * to the account's devices and never published. Unset, it is the account's
 * profile accent (state/profile-styles.ts) when that is a colour, else the
 * account's XEP-0392 colour. Nothing flows the other way.
 */

/** `#rgb` or `#rrggbb` as `#rrggbb`; null for anything else. */
export function hexColour(v: unknown): string | null {
    const s = String(v ?? '').trim().toLowerCase();
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
    return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : customColour(s);
}

/** The colour the user chose for `acc`, '' when none. */
export function chosenAccountColor(store: Store, acc: string): string {
    return hexColour(chatStyles(store).own(acc, null)?.color) ?? '';
}

/** The colour `acc` is drawn in among the user's accounts; '' while the XEP-0392 one is on its way. */
export function accountColor(store: Store, acc: string): string {
    if (!acc) return '';
    const chosen = chosenAccountColor(store, acc);
    if (chosen) return chosen;
    const profile = hexColour(profileStyles(store).look(acc, acc)?.accent);
    if (profile) return profile;
    return store.colors.jid(acc);
}

/** Choose `acc`'s colour, or '' for the default; resolves to '' or the refusal in words. */
export async function setAccountColor(store: Store, acc: string, hex: string): Promise<string> {
    try {
        await store.api.chatSetStyle(acc, { color: hex });
        await chatStyles(store).refresh(acc);
        return '';
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

/**
 * An account's name among the user's accounts (the user, 2026-11-27: "the
 * account's name must be editable"): the label after a chat's name in the
 * list, the "sending as" chip, the drawer's and Settings' account rows.
 * Kept beside the colour on the account's default chat style (`chats
 * set_style -label`, chatstyle-0.md), synced sealed to the account's
 * devices and never published -- not the nickname, not the vCard. Empty,
 * each place draws what it drew before (`fallback`).
 */
export const LABEL_MAX = 64;

/** The name the user gave `acc`, '' when none. */
export function chosenAccountLabel(store: Store, acc: string): string {
    return String(chatStyles(store).own(acc, null)?.label ?? '').trim();
}

/** What `acc` is called where the user's accounts are told apart: their name for it, else `fallback` (by default its JID's local part). */
export function accountLabel(store: Store | null | undefined, acc: string, fallback = acc.split('@')[0] || acc): string {
    return (store && acc ? chosenAccountLabel(store, acc) : '') || fallback;
}

/** Name `acc`, or '' for the default; resolves to '' or the refusal in words. */
export async function setAccountLabel(store: Store, acc: string, label: string): Promise<string> {
    try {
        await store.api.chatSetStyle(acc, { label: label.replace(/\s+/g, ' ').trim() });
        await chatStyles(store).refresh(acc);
        return '';
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}
