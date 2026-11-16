import type { Settings } from './settings.js';

/*
 * What the reaction picker remembers, in the profile's settings (as the
 * sticker picker's recents are): the emoji picked there last and the skin
 * tone. Apart from state/emoji.ts so the sheet that remembers a pick
 * (views/sheets/reaction-picker.ts) loads none of the picker with the page.
 */

/** The setting that keeps the emoji picked last in the picker, newest first (a JSON list). */
export const EMOJI_RECENTS = 'emoji_recents';
/** The setting that keeps the skin tone picked, 0 (none) to 5. */
export const EMOJI_TONE = 'emoji_tone';
/** How many the clock tab keeps. */
export const EMOJI_RECENTS_MAX = 32;

export function emojiRecents(settings: Pick<Settings, 'get'>): string[] {
    try {
        const got: unknown = JSON.parse(settings.get(EMOJI_RECENTS, '[]'));
        return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string' && x !== '') : [];
    } catch {
        return [];
    }
}

export function rememberEmoji(settings: Pick<Settings, 'get' | 'set'>, e: string): void {
    const list = [e, ...emojiRecents(settings).filter((x) => x !== e)].slice(0, EMOJI_RECENTS_MAX);
    settings.set(EMOJI_RECENTS, JSON.stringify(list));
}

export function emojiTone(settings: Pick<Settings, 'get'>): number {
    const n = Number(settings.get(EMOJI_TONE, '0'));
    return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 0;
}

/**
 * The setting that keeps the reactions picked from the picker that are not
 * among the quick six, oldest first (a JSON list): the message menu's
 * reaction bar shows them after the six (views/chat-actions.ts `reactionBar`).
 */
export const REACTION_EXTRAS = 'reaction_extras';
/** How many the bar keeps beside the quick six. */
export const REACTION_EXTRAS_MAX = 5;

/** One emoji, its variation selectors aside: ❤️ and ❤ are the same reaction. */
export function sameEmoji(a: string, b: string): boolean {
    const bare = (s: string) => s.replace(/️/g, '');
    return bare(a) === bare(b);
}

export function reactionExtras(settings: Pick<Settings, 'get'>): string[] {
    try {
        const got: unknown = JSON.parse(settings.get(REACTION_EXTRAS, '[]'));
        return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string' && x !== '').slice(-REACTION_EXTRAS_MAX) : [];
    } catch {
        return [];
    }
}

/**
 * A reaction picked from the picker joins the bar's extras at the newest
 * end (moved there when it is one already); the oldest drops out past five.
 * One of the quick six (`quick`) never enters the list.
 */
export function rememberReaction(settings: Pick<Settings, 'get' | 'set'>, e: string, quick: readonly string[]): void {
    if (!e || quick.some((q) => sameEmoji(q, e))) return;
    const before = reactionExtras(settings);
    const list = [...before.filter((x) => !sameEmoji(x, e)), e].slice(-REACTION_EXTRAS_MAX);
    if (list.length === before.length && list.every((x, i) => x === before[i])) return;
    settings.set(REACTION_EXTRAS, JSON.stringify(list));
}
