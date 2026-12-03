import type { Occupant } from '../protocol/model.js';
import { t } from '../i18n/index.js';
import { statusText } from '../state/one-status.js';
import { lastSeen } from './format.js';

/*
 * The line under a person's name in a room's member list (the members
 * pane, a MUX room's Members), by the status line's order: their own
 * words, else their show in a word, else for one not here when they were
 * last seen, else "Offline". Their address is the row's tooltip.
 */

/**
 * The words for a show under a room member's name with no status text of
 * their own, the app's: Online, Away, Extended away, Busy.
 */
export function showWord(show = ''): string {
    switch (show) {
        case 'away':
            return t('Away');
        case 'xa':
            return t('Extended away');
        case 'dnd':
            return t('Busy');
        default:
            return t('Online');
    }
}

/**
 * The line under a room member's name (the status line's order): their
 * status text; else, here, their show in a word; else, absent, when this
 * device last saw them leave, or "Offline".
 */
export function memberLine(o: Pick<Occupant, 'present' | 'status' | 'left'>, show = ''): string {
    if (o.present === false) return o.left && o.left > 0 ? lastSeen(o.left) : t('Offline');
    return statusText(o.status ?? '') || showWord(show === 'offline' ? '' : show);
}
