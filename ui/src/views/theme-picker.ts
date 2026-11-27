/*
 * The words for a theme and an accent, for the pickers that draw them (the
 * chat's wallpaper sheet, the account's Appearance card). The device-wide
 * accent picker that lived here left Settings › Appearance on 2026-11-28:
 * the accent is the account's (state/account-appearance.ts).
 */
import type { Theme } from '../state/theme.js';
import type { AccentPick } from '../state/accent.js';
import { t } from '../i18n/index.js';

/** A theme's name as a word. */
export function themeName(p: Theme): string {
    return p === 'day' ? t('Day') : t('Night');
}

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
    };
    return names[p]();
}
