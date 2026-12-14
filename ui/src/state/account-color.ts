import { ACCENT_PRESETS, customColour, renewedPreset } from './accent.js';
import { chatStyles } from './chat-style.js';
import { Observable } from './observable.js';
import type { Store } from './store.js';

/**
 * An account's accent (blue by default; the account's colour and its
 * accent are one thing, and accounts are told apart by it): the UI's tint while the account is in
 * focus (state/account-appearance.ts), and how the user tells their own
 * accounts apart in one list -- the account's label after a chat's name,
 * a thin ring on its chats' avatars where the list holds two accounts or
 * more, its "sending as" chip and its dot in the drawer.
 *
 * Kept on the account's default chat style (`color` of the sync store's
 * `chatstyle`, state/chat-style.ts), synced sealed to the account's
 * devices; public only
 * while the account's "Publish appearance" is on. Unset, the account takes
 * a default of this device's (`defaultAccountColor`): the first account
 * blue (the theme's own in the tint), each further one the next preset no
 * other account here holds, in the order the accounts were added. That
 * default is local only: kept per account in the installation's setting
 * `ACCOUNT_SLOTS`, so an account keeps it across restarts and removing one
 * recolours none of the others; never written to the style, never synced,
 * never published (the public copy says blue for an account with no colour
 * chosen).
 */

/** The accent of an account that chose none and has no default of its own (the first account's). */
export const DEFAULT_ACCOUNT_COLOR: string = ACCENT_PRESETS.blue;

/** The defaults in the order they are handed out: blue, then the other presets. */
export const DEFAULT_ORDER: readonly string[] = Object.values(ACCENT_PRESETS);

/** The installation's setting: `{account: index into DEFAULT_ORDER}` as JSON, each account's default once given. */
export const ACCOUNT_SLOTS = 'account_color_slots';

type Slots = Record<string, number>;

function slotKey(acc: string): string {
    return acc.trim().toLowerCase();
}

function parseSlots(raw: string): Slots {
    try {
        const v = JSON.parse(raw) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        const out: Slots = {};
        for (const [k, i] of Object.entries(v as Record<string, unknown>)) {
            if (typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < DEFAULT_ORDER.length) out[k] = i;
        }
        return out;
    } catch {
        return {};
    }
}

/**
 * `slots` with every account of `accounts` (in the order they were added)
 * that has none given one: the first index no other listed account holds,
 * or, all taken, the next round by how many were ever given. Pure; the
 * slots already given never change.
 */
export function assignSlots(slots: Readonly<Slots>, accounts: readonly string[]): Slots {
    const out: Slots = { ...slots };
    const keys = accounts.map(slotKey);
    for (const k of keys) {
        if (k in out) continue;
        const used = new Set(keys.filter((x) => x in out).map((x) => out[x]));
        let i = DEFAULT_ORDER.findIndex((_, n) => !used.has(n));
        if (i < 0) i = Object.keys(out).length % DEFAULT_ORDER.length;
        out[k] = i;
    }
    return out;
}

/** Each account's default colour on this device (`accountDefaults`). */
export class AccountDefaults extends Observable {
    #store: Store;
    #slots: Slots = {};
    #loaded = false;

    constructor(store: Store) {
        super();
        this.#store = store;
        void store.settings.read(ACCOUNT_SLOTS).then(
            (raw) => {
                this.#slots = parseSlots(raw);
                this.#loaded = true;
                this.#assign();
                this.changed();
            },
            () => undefined,
        );
        // Another frontend on the same store gave one.
        store.settings.subscribe((key, value) => {
            if (key !== ACCOUNT_SLOTS || !this.#loaded) return;
            const next = parseSlots(value);
            if (JSON.stringify(next) === JSON.stringify(this.#slots)) return;
            this.#slots = next;
            this.changed();
        });
        store.subscribe(() => this.#assign());
    }

    /** The index of `acc`'s default in `DEFAULT_ORDER`; before the setting is read, the one it would get. */
    slot(acc: string): number {
        const k = slotKey(acc);
        const given = this.#slots[k];
        if (given !== undefined) return given;
        const { accounts } = this.#store.state;
        return assignSlots(this.#slots, accounts.some((a) => slotKey(a) === k) ? accounts : [...accounts, acc])[k] ?? 0;
    }

    /** `acc`'s default colour, `#rrggbb`. */
    color(acc: string): string {
        return DEFAULT_ORDER[this.slot(acc)] ?? DEFAULT_ACCOUNT_COLOR;
    }

    /** Every account listed gets its default once the setting is read; only a new one is written. */
    #assign(): void {
        const { accounts, accountsKnown } = this.#store.state;
        if (!this.#loaded || !accountsKnown) return;
        const next = assignSlots(this.#slots, accounts);
        if (Object.keys(next).length === Object.keys(this.#slots).length) return;
        this.#slots = next;
        try {
            this.#store.settings.set(ACCOUNT_SLOTS, JSON.stringify(next));
        } catch {
            // A backend gone: given again from the same order at the next start.
        }
        this.changed();
    }
}

export function accountDefaults(store: Store): AccountDefaults {
    return store.feature('account-defaults', (s) => new AccountDefaults(s));
}

/** The colour `acc` takes on this device while it has none chosen (local, never synced or published). */
export function defaultAccountColor(store: Store, acc: string): string {
    return acc ? accountDefaults(store).color(acc) : DEFAULT_ACCOUNT_COLOR;
}

/** `#rgb` or `#rrggbb` as `#rrggbb`; null for anything else. */
export function hexColour(v: unknown): string | null {
    const s = String(v ?? '').trim().toLowerCase();
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
    return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : customColour(s);
}

/** The colour the user chose for `acc`, '' when none. */
export function chosenAccountColor(store: Store, acc: string): string {
    const hex = hexColour(chatStyles(store).own(acc, null)?.color);
    // An old pastel preset is drawn as its preset is now (2026-12-14).
    return hex ? renewedPreset(hex) : '';
}

/** The accent `acc` is drawn in among the user's accounts: the one chosen, else its default here; '' for no account. */
export function accountColor(store: Store, acc: string): string {
    if (!acc) return '';
    return chosenAccountColor(store, acc) || defaultAccountColor(store, acc);
}

/** Choose `acc`'s colour, or '' for the default; resolves to '' or the refusal in words. */
export async function setAccountColor(store: Store, acc: string, hex: string): Promise<string> {
    try {
        await chatStyles(store).setDefault(acc, { color: hexColour(hex) ?? '' });
        return '';
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

/**
 * An account's name among the user's accounts, editable: the label after a chat's name in the
 * list, the "sending as" chip, the drawer's and Settings' account rows.
 * Kept beside the colour on the account's default chat style (`label` of
 * the sync store's `chatstyle`), synced sealed to the account's
 * devices and never published -- not the nickname, not the vCard. Empty,
 * each place draws what it drew before (`fallback`).
 */
export const LABEL_MAX = 64;

/** A label as kept: control characters out, white space runs one space, trimmed, at most LABEL_MAX characters. */
export function labelNorm(v: string): string {
    // eslint-disable-next-line no-control-regex
    return [...v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, LABEL_MAX).join('');
}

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
        await chatStyles(store).setDefault(acc, { label: labelNorm(label) });
        return '';
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}
