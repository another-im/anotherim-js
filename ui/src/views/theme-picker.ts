/*
 * The words for an accent, for the pickers that draw them (the chat's
 * wallpaper sheet, the account's Appearance card).
 */
import type { AccentPick } from '../state/accent.js';
import { t } from '../i18n/index.js';

/** A preset's name as a word. */
export function accentName(p: AccentPick): string {
    const names: Record<AccentPick, () => string> = {
        theme: () => t('Theme default'),
        auto: () => t('Auto'),
        custom: () => t('Custom…'),
        blue: () => t('Blue'),
        teal: () => t('Teal'),
        green: () => t('Green'),
        amber: () => t('Amber'),
        orange: () => t('Orange'),
        pink: () => t('Pink'),
        purple: () => t('Purple'),
        graphite: () => t('Graphite'),
    };
    return names[p]();
}
