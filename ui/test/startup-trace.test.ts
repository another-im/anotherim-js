import { afterEach, describe, expect, it, vi } from 'vitest';

/*
 * The start's timeline (startup-trace.ts) as a phone's start goes: the
 * storage gate's statuses, the session up and the account caught up are
 * marked, and the watch goes on past the list until the catch-up is done
 * (a phone waits on a fingerprint and a network, not on a chat drawn).
 * On only where the shell gave a start time, as the Android shell does
 * under `debug.anotherim.trace`.
 */

type Trace = typeof import('../src/startup-trace.js');

async function traced(): Promise<{ trace: Trace; frames: (() => void)[] }> {
    vi.resetModules();
    (globalThis as { __ANOTHERIM_TRACE_START__?: number }).__ANOTHERIM_TRACE_START__ = Date.now();
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
    performance.clearMarks();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    return { trace: await import('../src/startup-trace.js'), frames };
}

function marks(): string[] {
    return performance.getEntriesByType('mark').map((m) => m.name);
}

afterEach(() => {
    delete (globalThis as { __ANOTHERIM_TRACE_START__?: number }).__ANOTHERIM_TRACE_START__;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the start trace on a phone', () => {
    it('marks the gate, the session and the catch-up, and watches until the catch-up is done', async () => {
        const { trace, frames } = await traced();
        const lines: string[] = [];
        trace.startSink((l) => lines.push(l));
        let status = 'locked';
        let open = false;
        let rows = 0;
        let up = false;
        trace.watchStart({ open: () => open, listRows: () => rows, chatRows: () => 0, storage: () => status, connected: () => up });
        const step = (): void => frames.shift()?.();
        step();
        status = 'call';
        step();
        status = 'unlocked';
        open = true;
        step();
        up = true;
        step();
        rows = 3;
        step();
        // The list is drawn, but the account has not caught up: still watching.
        expect(frames).toHaveLength(1);
        trace.startSynced();
        step();
        expect(frames).toHaveLength(0);
        expect(marks()).toEqual(['aim:paint', 'aim:storage-locked', 'aim:storage-call', 'aim:storage-unlocked', 'aim:open', 'aim:connected', 'aim:list', 'aim:synced']);
        expect(lines.some((l) => /^start: page=-?\d+ .*synced=-?\d+/.test(l))).toBe(true);
    });

    it('says the catch-up once', async () => {
        const { trace } = await traced();
        const lines: string[] = [];
        trace.startSink((l) => lines.push(l));
        trace.startSynced();
        trace.startSynced();
        expect(lines.filter((l) => l.startsWith('start: '))).toHaveLength(1);
    });
});
