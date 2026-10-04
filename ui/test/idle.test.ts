// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTIVE_MS, AWAY_MS, IdleReport, SEND_IDLE, seenShow, seenText } from '../src/state/idle.js';
import type { Store } from '../src/state/store.js';

/*
 * XEP-0319 (the user, 2026-10-05): a contact is Online only while their
 * presence says so and they did something in the last five minutes, away
 * from then for a day, extended away after; the words are their status
 * text first, else "Online", "Last seen …", "Away since …".
 */
const NOW = Date.UTC(2026, 9, 5, 12, 0, 0);
const ago = (ms: number) => (NOW - ms) * 1000;

describe('the colour a contact is drawn in', () => {
    it('follows the presence alone when no idle time is reported', () => {
        expect(seenShow('available', 0, NOW)).toBe('available');
        expect(seenShow('away', undefined, NOW)).toBe('away');
    });

    it('is online only while the presence is and the idle time is under five minutes', () => {
        expect(seenShow('available', ago(ACTIVE_MS - 1000), NOW)).toBe('available');
        expect(seenShow('available', ago(ACTIVE_MS), NOW)).toBe('away');
        expect(seenShow('chat', ago(AWAY_MS - 1000), NOW)).toBe('away');
        expect(seenShow('available', ago(AWAY_MS), NOW)).toBe('xa');
        expect(seenShow('away', ago(1000), NOW)).toBe('away');
    });

    it('keeps do not disturb and offline', () => {
        expect(seenShow('dnd', ago(AWAY_MS * 2), NOW)).toBe('dnd');
        expect(seenShow('', ago(AWAY_MS * 2), NOW)).toBe('');
    });
});

describe('the words under their name', () => {
    it('are their status text first', () => {
        expect(seenText('available', 'at work', ago(AWAY_MS * 2), NOW)).toBe('at work');
    });

    it('are the idle time without one', () => {
        expect(seenText('available', '', ago(60_000), NOW)).toBe('Online');
        expect(seenText('available', '', ago(12 * 60_000), NOW)).toBe('Last seen 12 minutes ago');
        expect(seenText('available', '', ago(3 * 3600_000), NOW)).toBe('Last seen 3 hours ago');
        expect(seenText('available', '', ago(AWAY_MS + 60_000), NOW)).toMatch(/^Away since /);
        expect(seenText('away', '', 0, NOW)).toBe('Away');
    });
});

describe('our own idle time', () => {
    const ACC = 'ann@another.im';
    let sent: number[];
    let setting: string;
    let report: IdleReport;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        sent = [];
        setting = '';
        const store = {
            state: { accounts: [ACC] },
            subscribe: () => () => {},
            settings: {
                get: (key: string, fallback: string) => (key === SEND_IDLE && setting ? setting : fallback),
                read: async () => setting,
                subscribe: () => () => {},
            },
            backend: { notify: (_m: string, _f: string, a: { since: number }) => sent.push(a.since) },
        } as unknown as Store;
        report = new IdleReport(store, window);
    });

    afterEach(() => vi.useRealTimers());

    it('is sent once nothing happened for five minutes, and cleared on the next touch', () => {
        vi.advanceTimersByTime(ACTIVE_MS + 30_000);
        expect(sent).toEqual([NOW * 1000]);
        window.dispatchEvent(new Event('keydown'));
        expect(sent).toEqual([NOW * 1000, 0]);
    });

    it('is sent at once when the page goes to the background', () => {
        vi.advanceTimersByTime(10_000);
        report.check(true);
        expect(sent).toEqual([NOW * 1000]);
    });

    it('is not sent with the setting off', () => {
        setting = '0';
        report.check(true);
        expect(sent).toEqual([]);
    });
});
