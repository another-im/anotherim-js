import { afterEach, describe, expect, it, vi } from 'vitest';
import { BURST, EARLY_MAX, WINDOW_MS, consoleSink, forwardConsole, render, restoreConsole, unforwarded } from '../src/console-sink.js';

describe('console-sink: the page console into the backend log (interop #40)', () => {
    afterEach(() => {
        restoreConsole();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    function silenced() {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
    }

    it('writes warn and error lines, still saying them to the console, and holds the early ones', () => {
        silenced();
        const said = console.warn as unknown as ReturnType<typeof vi.fn>;
        forwardConsole();
        forwardConsole(); // once
        console.warn('early', 1);
        const lines: Array<[string, string]> = [];
        consoleSink((level, text) => lines.push([level, text]));
        console.error('anotherim: chat list', new Error('gone'));
        console.warn({ a: 1 });
        expect(said).toHaveBeenCalledWith('early', 1);
        expect(lines[0]).toEqual(['warning', 'early 1']);
        expect(lines[1][0]).toBe('error');
        expect(lines[1][1]).toMatch(/^anotherim: chat list Error: gone/);
        expect(lines[2]).toEqual(['warning', '{"a":1}']);
    });

    it('keeps at most EARLY_MAX lines before a sink, and nothing said while unforwarded', () => {
        silenced();
        forwardConsole();
        for (let i = 0; i < EARLY_MAX + 5; i++) console.warn(`l${i}`);
        unforwarded(() => console.warn('already logged'));
        const lines: string[] = [];
        consoleSink((_l, text) => lines.push(text));
        expect(lines).toHaveLength(EARLY_MAX);
        expect(lines).not.toContain('already logged');
    });

    it('drops a burst past BURST lines a window, says how many once the window turns, and survives a sink that throws or warns', () => {
        vi.useFakeTimers();
        silenced();
        forwardConsole();
        const lines: string[] = [];
        consoleSink((_l, text) => {
            lines.push(text);
            console.warn('the sink itself warned');
        });
        for (let i = 0; i < BURST + 7; i++) console.warn(`x${i}`);
        expect(lines).toHaveLength(BURST);
        vi.advanceTimersByTime(WINDOW_MS);
        console.error('after');
        expect(lines.slice(BURST)).toEqual([`7 console lines not logged (more than ${BURST} in ${WINDOW_MS / 1000} s)`, 'after']);
        consoleSink(() => {
            throw new Error('backend not started');
        });
        expect(() => console.error('still fine')).not.toThrow();
    });

    it('renders arguments as one clipped line', () => {
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(render(['a\n b', 3, undefined])).toBe('a b 3 undefined');
        expect(render([cyclic])).toBe('[object Object]');
        expect(render(['y'.repeat(3000)])).toHaveLength(2003);
        const bare = new Error('m');
        bare.stack = undefined;
        expect(render([bare])).toBe('Error: m');
    });
});
