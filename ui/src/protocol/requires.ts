import type { ChatEntry } from './model.js';
import { MM_NS } from './mux-megolm.js';

/*
 * What a MUX channel requires of a client (the channel's `requires`, feature
 * vars; the row's and the room's channel list's alike), and the refusals
 * that name them: a channel this app cannot open is drawn dimmed with why,
 * never joined.
 */

export function requiresOf(c: { requires?: readonly string[] | null } | undefined | null): readonly string[] {
    return Array.isArray(c?.requires) ? c!.requires! : [];
}

/** The features this app knows by name: the word "Needs an app with {X}" names. */
export const FEATURE_NAMES: Readonly<Record<string, string>> = { [MM_NS]: 'Matrix encryption' };

/**
 * The features a refusal names, or null for any other refusal: libtacky's
 * `missing_features` (mux join: the service's not-acceptable with
 * `<requires/>`) and `no_muc_face` (muc join of a channel with
 * requirements, refused locally), each the word then one feature var per
 * line; a room row's `room_error` / `room_reason` the same.
 */
export function featuresOfRefusal(text: string | undefined): string[] | null {
    const lines = (text ?? '').split('\n').map((x) => x.trim());
    const word = lines[0]?.split(/[\s:]/)[0] ?? '';
    return word === 'missing_features' || word === 'no_muc_face' ? lines.slice(1).filter(Boolean) : null;
}

export function refusalRequires(c: Pick<ChatEntry, 'room_error' | 'room_reason'>): string[] | null {
    return featuresOfRefusal(c.room_error) ?? (c.room_error === 'not-acceptable' || /^(missing_features|no_muc_face)/.test(c.room_reason ?? '') ? featuresOfRefusal(c.room_reason) : null);
}
