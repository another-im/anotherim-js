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
