/**
 * One status per person (the user, 2026-10-27: "there is only one status
 * ... the pubsub announced one; maybe with some emoji"): an emoji and a
 * text, published as our XEP-0107 mood and mirrored by libtacky into every
 * device's presence <status/>, which is all Gajim, Conversations, Monal,
 * Movim and converse.js read (libtacky's status module, 1.1.7).
 *
 * The line as it travels is "EMOJI TEXT"; libtacky's `status get` gives
 * the two apart, and `splitStatus` does the same here for a line that came
 * whole (our own presence's <status/>, a chat row's `status`), by the same
 * rule: a first word with no letter, digit or space, at most 16
 * characters, holding a pictographic character. A keycap (1️⃣, #️⃣) is
 * one too: its digit is part of the emoji, not a word.
 */

import type { Settings } from './settings.js';

export interface OneStatus {
    emoji: string;
    text: string;
}

const PICTO = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;
const WORDY = /[\p{L}\p{N}\s]/u;
/** A keycap: a digit, # or *, the emoji selector maybe, and the enclosing keycap. */
const KEYCAP = /[0-9#*]\uFE0F?\u20E3/gu;

/**
 * Whether `s` is one emoji token, as libtacky's status.tcl IsEmoji has it,
 * and a keycap as well (which IsEmoji does not take; `tackyEmoji`).
 */
export function isEmoji(s: string): boolean {
    if (!s || [...s].length > 16) return false;
    const rest = s.replace(KEYCAP, '');
    if (WORDY.test(rest)) return false;
    return rest !== s || PICTO.test(rest);
}

/**
 * Whether libtacky's `status set -emoji` takes `s` (status.tcl IsEmoji):
 * every emoji but one with a keycap, whose digit it reads as a word. Such
 * a one goes out in the text instead, which makes the same line.
 */
export function tackyEmoji(s: string): boolean {
    return isEmoji(s) && !new RegExp(KEYCAP.source, 'u').test(s);
}

/** A status line apart: a leading emoji token, and the rest. */
export function splitStatus(line: string): OneStatus {
    const trimmed = line.trim();
    const m = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed);
    if (m && isEmoji(m[1]!)) return { emoji: m[1]!, text: (m[2] ?? '').trim() };
    return { emoji: '', text: trimmed };
}

/** The line that travels: the emoji, a space, the text; '' for neither. */
export function joinStatus(emoji: string, text: string): string {
    return `${emoji.trim()} ${text.trim()}`.trim();
}

/** The emoji the Set status sheet offers, in the order it shows them. */
export const STATUS_EMOJI: readonly string[] = [
    '🙂', '😎', '🤔', '😴', '🤒', '🎉',
    '💼', '🏠', '🚗', '✈️', '🌴', '🏖️',
    '🍽️', '☕', '🎧', '📚', '🎮', '🏃',
    '🎄', '❤️', '🔕', '📵', '🚧', '🗓️',
];

/** The setting that keeps the status emoji set last, newest first (a JSON list). */
export const STATUS_RECENTS = 'status_emoji_recents';
/** How many of them lead the sheet's row. */
export const STATUS_RECENTS_MAX = 6;

export function statusRecents(settings: Pick<Settings, 'get'>): string[] {
    try {
        const got: unknown = JSON.parse(settings.get(STATUS_RECENTS, '[]'));
        return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string' && isEmoji(x)).slice(0, STATUS_RECENTS_MAX) : [];
    } catch {
        return [];
    }
}

export function rememberStatusEmoji(settings: Pick<Settings, 'get' | 'set'>, e: string): void {
    if (!isEmoji(e)) return;
    const before = statusRecents(settings);
    if (before[0] === e) return;
    settings.set(STATUS_RECENTS, JSON.stringify([e, ...before.filter((x) => x !== e)].slice(0, STATUS_RECENTS_MAX)));
}

/** How many emoji the sheet's quick row holds: with More emoji after them, three rows of eight. */
export const QUICK_STATUS_EMOJI = 23;

/**
 * The sheet's quick row: the emoji we have now when it is none of the
 * rest, the ones set last, then STATUS_EMOJI, each once, QUICK_STATUS_EMOJI
 * of them. Any other emoji is in the full picker behind it.
 */
export function quickStatusEmoji(recents: readonly string[], current = ''): string[] {
    const all = [...new Set([...recents, ...STATUS_EMOJI])].slice(0, QUICK_STATUS_EMOJI);
    return current && !all.includes(current) ? [current, ...all.slice(0, -1)] : all;
}

/**
 * A person's status as it is shown wherever it is (the chat header, the
 * contact page, the Contacts window, the devices popover and "Devices",
 * a room member's line): their words, plain, with no quotes around them
 * (the user, 2026-10-29: the header's "This is my status" in quotes is a
 * bug); '' stays ''.
 */
export function statusText(text: string): string {
    return text.trim();
}
