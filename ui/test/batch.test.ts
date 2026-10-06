import { afterEach, describe, expect, it, vi } from 'vitest';
import { BATCH_MS, Batcher, Coalesced, frameTimer, microtask, type Schedule } from '../src/state/batch.js';

/** A schedule the test runs by hand. */
function manual() {
    const queue: Array<() => void> = [];
    const schedule: Schedule = (run) => void queue.push(run);
    return { queue, schedule, runAll: () => queue.splice(0).forEach((r) => r()) };
}

describe('Batcher', () => {
    afterEach(() => vi.useRealTimers());

    it('hands over every key once, the last value each, in one call per batch', () => {
        const m = manual();
        const got: Array<Array<[string, number]>> = [];
        const b = new Batcher<string, number>((batch) => got.push([...batch]), m.schedule);
        b.add('a', 1);
        b.add('b', 2);
        b.add('a', 3);
        expect(m.queue).toHaveLength(1);
        expect(b.size).toBe(2);
        m.runAll();
        // `a` noted last, so it comes last.
        expect(got).toEqual([[['b', 2], ['a', 3]]]);
        expect(b.size).toBe(0);
        b.add('c', 4);
        m.runAll();
        expect(got).toHaveLength(2);
    });

    it('leaves out a key deleted before the run, and runs nothing for an emptied batch', () => {
        const m = manual();
        const got: string[][] = [];
        const b = new Batcher<string, number>((batch) => got.push([...batch.keys()]), m.schedule);
        b.add('a', 1);
        b.add('b', 2);
        expect(b.delete('a')).toBe(true);
        expect(b.delete('zz')).toBe(false);
        m.runAll();
        expect(got).toEqual([['b']]);
        b.add('c', 1);
        b.deleteWhere((k) => k === 'c');
        m.runAll();
        expect(got).toHaveLength(1);
    });

    it('flushes at once on asking, and the scheduled run then does nothing', () => {
        const m = manual();
        const got: string[][] = [];
        const b = new Batcher<string, number>((batch) => got.push([...batch.keys()]), m.schedule);
        b.add('a', 1);
        b.flush();
        expect(got).toEqual([['a']]);
        // A new note after the flush schedules a run of its own.
        b.add('b', 1);
        m.runAll();
        expect(got).toEqual([['a'], ['b']]);
    });

    it('drops the batch on clear', () => {
        const m = manual();
        const onFlush = vi.fn();
        const b = new Batcher<string, number>(onFlush, m.schedule);
        b.add('a', 1);
        b.clear();
        m.runAll();
        expect(onFlush).not.toHaveBeenCalled();
    });

    it('runs at the end of the task with the microtask schedule', async () => {
        const onFlush = vi.fn();
        const b = new Batcher<string, number>(onFlush, microtask);
        b.add('a', 1);
        b.add('b', 1);
        expect(onFlush).not.toHaveBeenCalled();
        await Promise.resolve();
        expect(onFlush).toHaveBeenCalledTimes(1);
    });

    it('runs one frame after the first note with the frame timer, however many follow', () => {
        vi.useFakeTimers();
        const onFlush = vi.fn();
        const b = new Batcher<number, number>(onFlush, frameTimer);
        b.add(0, 0);
        for (let i = 1; i < BATCH_MS; i++) {
            vi.advanceTimersByTime(1);
            b.add(i, i);
        }
        expect(onFlush).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(onFlush).toHaveBeenCalledTimes(1);
        expect((onFlush.mock.calls[0]![0] as Map<number, number>).size).toBe(BATCH_MS);
    });
});

describe('Coalesced', () => {
    it('runs once per batch, not after a cancel, and at once on flush', () => {
        const m = manual();
        const fn = vi.fn();
        const c = new Coalesced(fn, m.schedule);
        c.request();
        c.request();
        expect(c.pending).toBe(true);
        m.runAll();
        expect(fn).toHaveBeenCalledTimes(1);
        c.request();
        c.cancel();
        m.runAll();
        expect(fn).toHaveBeenCalledTimes(1);
        c.request();
        c.flush();
        expect(fn).toHaveBeenCalledTimes(2);
        m.runAll();
        expect(fn).toHaveBeenCalledTimes(2);
    });
});
