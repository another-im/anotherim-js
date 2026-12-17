import { afterEach, describe, expect, it } from 'vitest';
import { BEAT_KEY, LONG_TASK_MS, heartbeat, longTask, notePhase, phasesDuring, reportPreviousBeat, resetLongTasks } from '../src/long-tasks.js';
import { traceSink, traceTopics } from '../src/trace.js';

/*
 * The page's long tasks into the log with what it was doing then
 * (src/long-tasks.ts; 2026-12-17's freezes on Android): always, at the
 * level a default log keeps, whatever the trace topics.
 */

afterEach(() => {
    traceTopics('');
    traceSink(null);
    resetLongTasks();
});

const store = (first?: string) => {
    const kept = new Map<string, string>(first ? [[BEAT_KEY, first]] : []);
    return { kept, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
};

describe('long tasks in the log', () => {
    it('writes a long task at warning with the phases noted during it and just before, with no trace topic on', () => {
        const lines: string[] = [];
        traceSink((level, text, obj) => lines.push(`${level} ${obj} ${text}`));
        const t0 = performance.now();
        notePhase('open chat');
        notePhase('room presences 500');
        notePhase('room presences 500');
        longTask(t0, LONG_TASK_MS + 50);
        const line = lines.find((l) => l.includes('long task'))!;
        expect(line).toContain('warning frontend.perf');
        expect(line).toContain(`ms=${LONG_TASK_MS + 50}`);
        expect(line).toContain('open chat; room presences 500 x2');
        // A short one is none.
        const n = lines.length;
        longTask(performance.now(), LONG_TASK_MS - 1);
        expect(lines).toHaveLength(n);
    });

    it('writes at most thirty a minute and says how many it left out', () => {
        const lines: string[] = [];
        traceSink((_level, text) => lines.push(text));
        const minute = 60_000 * 1000;
        for (let i = 0; i < 40; i++) longTask(performance.now(), 300, minute + i);
        expect(lines.filter((l) => l.startsWith('long task '))).toHaveLength(30);
        longTask(performance.now(), 300, minute + 60_000);
        expect(lines).toContain('long tasks not written count=10');
    });

    it('keeps the last phases only (a ring)', () => {
        const t0 = performance.now();
        for (let i = 0; i < 200; i++) notePhase(`p${i}`);
        const said = phasesDuring(t0, performance.now() + 1);
        expect(said).toContain('p199');
        expect(said).not.toContain('p100;');
        expect(said.split('; ').length).toBeLessThanOrEqual(64);
    });
});

describe('the heartbeat a frozen page leaves', () => {
    it("writes the previous page's last beat once at warning with no trace topic on, then leaves its own with the last phases noted", () => {
        const lines: string[] = [];
        traceSink((level, text) => lines.push(`${level} ${text}`));
        const storage = store(JSON.stringify({ at: Date.UTC(2026, 11, 17, 8, 36), phases: 'open chat (1 s before)' }));
        notePhase('room presences 500');
        heartbeat(storage, 1000, false);
        heartbeat(storage, 3000, false);
        expect(lines.filter((l) => l.includes('previous page last heard'))).toEqual(['warning previous page last heard at=2026-12-17T08:36:00.000Z in sight phases=open chat (1 s before)']);
        const now = JSON.parse(storage.kept.get(BEAT_KEY)!) as { at: number; phases: string; hidden: boolean };
        expect(now.at).toBe(3000);
        expect(now.hidden).toBe(false);
        expect(now.phases).toContain('room presences 500');
    });

    it('a page last heard out of sight is said at info: the system ends those every day', () => {
        const lines: string[] = [];
        const storage = store();
        heartbeat(storage, 5000, true);
        resetLongTasks();
        reportPreviousBeat((level, text, obj) => lines.push(`${level} ${obj} ${text}`), storage);
        expect(lines).toEqual(['info frontend.perf previous page last heard at=1970-01-01T00:00:05.000Z hidden phases=none noted']);
        // Once.
        reportPreviousBeat((level, text) => lines.push(`${level} ${text}`), storage);
        expect(lines).toHaveLength(1);
    });
});
