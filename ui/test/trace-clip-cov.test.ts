import { afterEach, describe, expect, it, vi } from 'vitest';
import { report, traceSink } from '../src/trace.js';

/*
 * A detail that cannot be written as JSON (one that refers to itself) still
 * makes a line in the log (trace.ts clip), as its plain string form, rather
 * than throwing out of the failure being reported.
 */

afterEach(() => {
    traceSink(null);
    vi.restoreAllMocks();
});

describe('a trace detail that is not JSON', () => {
    it('is written as its string form', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const lines: string[] = [];
        traceSink((_level, text) => void lines.push(text));
        const loop: Record<string, unknown> = { name: 'loop' };
        loop.self = loop;
        expect(() => report('upload', 'failed', { detail: loop, big: 10n })).not.toThrow();
        expect(lines).toEqual(['failed detail=[object Object] big=10']);
    });
});
