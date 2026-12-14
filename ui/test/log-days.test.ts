import { describe, expect, it } from 'vitest';
import { LOG_KEEP_DAYS, dailyLogName, dailyLogPath, isDailyLog, msToMidnight } from '../src/state/log-days.js';

/* A day's log file (the owner, 2026-12-14): named by the local date beside the backend's own, a week kept. */

describe('a day’s log file', () => {
    const day = new Date(2026, 11, 4, 23, 59, 30);

    it('is named by the local date', () => {
        expect(dailyLogName(day)).toBe('anotherim-2026-12-04.log');
        expect(LOG_KEEP_DAYS).toBe(7);
    });

    it('sits beside the backend’s own file, with its separator', () => {
        expect(dailyLogPath('/home/a/.cache/x/tacky.log', day)).toBe('/home/a/.cache/x/anotherim-2026-12-04.log');
        expect(dailyLogPath('C:\\Users\\a\\x\\tacky.log', day)).toBe('C:\\Users\\a\\x\\anotherim-2026-12-04.log');
        expect(dailyLogPath('/c/anotherim-2026-12-03.log', day)).toBe('/c/anotherim-2026-12-04.log');
    });

    it('is told from any other path', () => {
        expect(isDailyLog('/c/anotherim-2026-12-04.log')).toBe(true);
        expect(isDailyLog('/c/tacky.log')).toBe(false);
        expect(isDailyLog('/c/anotherim-2026-12-04.log.1')).toBe(false);
        expect(isDailyLog('/c/anotherim-2026-12-04.log/../x')).toBe(false);
    });

    it('turns over a second past midnight', () => {
        expect(msToMidnight(day)).toBe(31_000);
    });
});
