import { ACCENT_PRESETS, customColour } from './accent.js';
import { chatStyles } from './chat-style.js';
import type { Store } from './store.js';

/**
 * An account's accent (the user, 2026-11-28: "accent default = BLUE for
 * everyone"; the account's colour and its accent are one thing, "accounts
 * are told apart by their accent"): the UI's tint while the account is in
 * focus (state/account-appearance.ts), and how the user tells their own
 * accounts apart in one list -- the account's label after a chat's name,
 * a thin ring on its chats' avatars where the list holds two accounts or
 * more, its "sending as" chip and its dot in the drawer.
 *
 * Kept on the account's default chat style (`chats set_style -color`,
 * chatstyle-0.md), synced sealed to the account's devices; public only
 * while the account's "Publish appearance" is on. Unset, it is blue: the
 * theme's own in the tint, `ACCENT_PRESETS.blue` where a colour is drawn.
 */

/** The accent of an account that chose none. */
export const DEFAULT_ACCOUNT_COLOR: string = ACCENT_PRESETS.blue;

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

/** The accent `acc` is drawn in among the user's accounts: the one chosen, else blue; '' for no account. */
export function accountColor(store: Store, acc: string): string {
    if (!acc) return '';
    return chosenAccountColor(store, acc) || DEFAULT_ACCOUNT_COLOR;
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
