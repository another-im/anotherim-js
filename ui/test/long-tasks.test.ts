import { afterEach, describe, expect, it } from 'vitest';
import { BEAT_KEY, LONG_TASK_MS, heartbeat, longTask, notePhase, phasesDuring } from '../src/long-tasks.js';
import { traceSink, traceTopics } from '../src/trace.js';

/*
 * The page's long tasks into the log with what it was doing then
 * (src/long-tasks.ts; 2026-12-17's freeze opening a big room on Android):
 * only while tracing is on, which the Debug and Verbose log levels turn on.
 */

afterEach(() => {
    traceTopics('');
    traceSink(null);
});

describe('long tasks in the log', () => {
    it('writes a long task with the phases noted during it and just before, while tracing is on', () => {
        const lines: string[] = [];
        traceSink((_level, text, obj) => lines.push(`${obj} ${text}`));
        traceTopics('perf');
        const t0 = performance.now();
        notePhase('open chat');
        notePhase('room presences 500');
        notePhase('room presences 500');
        longTask(t0, LONG_TASK_MS + 50);
        const line = lines.find((l) => l.includes('long task'))!;
        expect(line).toContain('frontend.perf');
        expect(line).toContain(`ms=${LONG_TASK_MS + 50}`);
        expect(line).toContain('open chat; room presences 500 x2');
        // A short one is none.
        const n = lines.length;
        longTask(performance.now(), LONG_TASK_MS - 1);
        expect(lines).toHaveLength(n);
    });

    it('writes and notes nothing with tracing off', () => {
        const lines: string[] = [];
        traceSink((_level, text) => lines.push(text));
        const t0 = performance.now() + 10_000;
        notePhase('history older 50');
        longTask(t0, 5000);
        expect(lines.filter((l) => l.includes('long task'))).toEqual([]);
        expect(phasesDuring(t0, t0 + 1)).toBe('none noted');
    });
});

describe('the heartbeat a frozen page leaves', () => {
    it("writes the previous page's last beat once, then leaves its own with the last phases noted", () => {
        const lines: string[] = [];
        traceSink((_level, text) => lines.push(text));
        traceTopics('perf');
        const kept = new Map<string, string>([[BEAT_KEY, JSON.stringify({ at: Date.UTC(2026, 11, 17, 8, 36), phases: 'open chat (1 s before)' })]]);
        const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
        notePhase('room presences 500');
        heartbeat(storage, 1000);
        heartbeat(storage, 3000);
        expect(lines.filter((l) => l.startsWith('previous page last heard'))).toEqual(['previous page last heard at=2026-12-17T08:36:00.000Z phases=open chat (1 s before)']);
        const now = JSON.parse(kept.get(BEAT_KEY)!) as { at: number; phases: string };
        expect(now.at).toBe(3000);
        expect(now.phases).toContain('room presences 500');
    });
});
