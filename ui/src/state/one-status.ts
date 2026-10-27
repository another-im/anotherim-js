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
 * characters, holding a pictographic character.
 */

import { t } from '../i18n/index.js';

export interface OneStatus {
    emoji: string;
    text: string;
}

const PICTO = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;
const WORDY = /[\p{L}\p{N}\s]/u;

/** Whether `s` is one emoji token, as libtacky's status.tcl IsEmoji has it. */
export function isEmoji(s: string): boolean {
    if (!s || [...s].length > 16 || WORDY.test(s)) return false;
    return PICTO.test(s);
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

/**
 * A person's status as their own words, in the reader's typographic quotes
 * (“…” en, «…» ru, uk and es, „…“ et): a status is whatever they typed,
 * and one that reads like ours ("You have blocked this contact and cannot
 * receive messages from them.") must not pass for the app speaking.
 * Wherever a person's status is shown (the chat header, the contact page,
 * the Contacts window, the devices popover and "Online on", a room
 * member's) it goes through this; '' stays ''.
 */
export function quotedStatus(text: string): string {
    const words = text.trim();
    return words ? t('“{text}”', { text: words }) : '';
}
