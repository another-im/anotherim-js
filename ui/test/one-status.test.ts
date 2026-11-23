import { describe, expect, it } from 'vitest';
import { QUICK_STATUS_EMOJI, STATUS_EMOJI, STATUS_RECENTS, isEmoji, joinStatus, quickStatusEmoji, rememberStatusEmoji, splitStatus, statusRecents, tackyEmoji } from '../src/state/one-status.js';
import { activeAgo, deviceSeen } from '../src/state/idle.js';

/*
 * One status per person (the user, 2026-10-27): an emoji and a text that
 * travel as one line, "EMOJI TEXT", in our mood and every device's
 * presence <status/>; libtacky's status.tcl takes them apart by the same
 * rule as splitStatus here.
 */
describe('a status line apart and together (state/one-status.ts)', () => {
    it('takes a leading emoji token apart from the text', () => {
        expect(splitStatus('🌴 On vacation')).toEqual({ emoji: '🌴', text: 'On vacation' });
        expect(splitStatus('  ☕  ')).toEqual({ emoji: '☕', text: '' });
        expect(splitStatus('In a meeting')).toEqual({ emoji: '', text: 'In a meeting' });
        expect(splitStatus('')).toEqual({ emoji: '', text: '' });
    });

    it('takes a joined family, a flag and a selector whole, and no word, digit or plain punctuation', () => {
        expect(splitStatus('👨‍👩‍👧 home').emoji).toBe('👨‍👩‍👧');
        expect(splitStatus('🇪🇪 Tallinn').emoji).toBe('🇪🇪');
        expect(splitStatus('✈️ Flying').emoji).toBe('✈️');
        expect(splitStatus('-- at lunch')).toEqual({ emoji: '', text: '-- at lunch' });
        expect(splitStatus('1 first').emoji).toBe('');
        expect(splitStatus('ok👍 fine').emoji).toBe('');
        expect(isEmoji('🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧🎧')).toBe(false);
    });

    it('takes any emoji, not only the sheet\'s: joined with tones, tag flags, keycaps, presentation selectors (beta7 STE)', () => {
        for (const e of ['👩🏻‍❤️‍💋‍👨🏼', '🧑🏽‍💻', '👍🏿', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '🇺🇦', '🏳️‍🌈', '1️⃣', '#️⃣', '*⃣', '©️', '‼️', '〰️', '🫠', '🪿', '❤️‍🔥']) {
            expect(splitStatus(`${e} words here`), e).toEqual({ emoji: e, text: 'words here' });
        }
        expect(splitStatus('12 apples').emoji).toBe('');
        expect(splitStatus('1️⃣a b').emoji).toBe('');
        expect(splitStatus('# heading').emoji).toBe('');
    });

    it('knows which libtacky takes as -emoji: every one but a keycap', () => {
        expect(tackyEmoji('🦄')).toBe(true);
        expect(tackyEmoji('🏴󠁧󠁢󠁳󠁣󠁴󠁿')).toBe(true);
        expect(tackyEmoji('1️⃣')).toBe(false);
        expect(tackyEmoji('#️⃣')).toBe(false);
        expect(tackyEmoji('word')).toBe(false);
    });

    it('leads the quick row with the emoji we have and the ones set last, each once, 23 of them: with More emoji three rows of eight', () => {
        expect(QUICK_STATUS_EMOJI).toBe(23);
        expect(quickStatusEmoji([])).toEqual(STATUS_EMOJI.slice(0, 23));
        const row = quickStatusEmoji(['🦄', '☕'], '🫠');
        expect(row.slice(0, 3)).toEqual(['🫠', '🦄', '☕']);
        expect(row).toHaveLength(23);
        expect(new Set(row).size).toBe(row.length);
        expect(quickStatusEmoji([], '☕')).toEqual(STATUS_EMOJI.slice(0, 23));
        const kept = new Map<string, string>();
        const settings = { get: (k: string, d: string) => kept.get(k) ?? d, set: (k: string, v: string) => void kept.set(k, v) };
        for (const e of ['🦄', '☕', '🦄', 'nope', '1️⃣', 'a', 'b', 'c', 'd', 'e']) rememberStatusEmoji(settings, e);
        expect(statusRecents(settings)).toEqual(['1️⃣', '🦄', '☕']);
        for (const e of ['🎉', '🎧', '📚', '🎮', '🏃']) rememberStatusEmoji(settings, e);
        expect(statusRecents(settings)).toEqual(['🏃', '🎮', '📚', '🎧', '🎉', '1️⃣']);
        expect(kept.has(STATUS_RECENTS)).toBe(true);
    });

    it('joins the two with one space and nothing for neither', () => {
        expect(joinStatus(' 🎧 ', ' Music ')).toBe('🎧 Music');
        expect(joinStatus('', 'Music')).toBe('Music');
        expect(joinStatus('🎧', '')).toBe('🎧');
        expect(joinStatus('', '')).toBe('');
    });

    it('offers only emoji in the sheet, each taken apart as one', () => {
        expect(STATUS_EMOJI.length).toBeGreaterThan(12);
        for (const e of STATUS_EMOJI) expect(splitStatus(`${e} x`)).toEqual({ emoji: e, text: 'x' });
    });
});

const NOW = Date.UTC(2026, 9, 27, 12, 0, 0);
const ago = (ms: number) => (NOW - ms) * 1000;

/*
 * The devices popover and "Devices", one row per device (the user,
 * 2026-10-27: "the presence (online/away/xa) - then presence status - then
 * last interaction - then just Online/Away").
 */
describe("a device's words (state/idle.ts deviceSeen)", () => {
    it('says the state, the status and the last interaction, and only what is there', () => {
        expect(deviceSeen('away', 'On the bus', ago(3 * 60_000), NOW).text).toBe('Away · On the bus · active 3 minutes ago');
        expect(deviceSeen('available', '', ago(2 * 3600_000), NOW).text).toBe('Online · active 2 hours ago');
        expect(deviceSeen('dnd', 'Recording', 0, NOW).text).toBe('Do not disturb · Recording');
        expect(deviceSeen('', '', 0, NOW).text).toBe('Online');
        expect(deviceSeen('xa', '', 0, NOW).text).toBe('Extended away');
    });

    it('keeps the colour by the idle time', () => {
        expect(deviceSeen('available', '', ago(60_000), NOW).tone).toBe('good');
        expect(deviceSeen('available', '', ago(2 * 3600_000), NOW).tone).not.toBe(deviceSeen('available', '', ago(60_000), NOW).tone);
    });

    it('words a minute, an hour and past a day', () => {
        expect(activeAgo(10_000, NOW)).toBe('active 1 minute ago');
        expect(activeAgo(90 * 60_000, NOW)).toBe('active 1 hour ago');
        expect(activeAgo(3 * 24 * 3600_000, NOW)).toMatch(/^active .*24/);
    });
});
