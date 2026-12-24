// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The start's own watch (src/boot-watch.ts), for the black window of
 * 2026-12-17: a notice tapped on Android after a push had woken the app, the
 * backend switching the store's tiers in the log, and the page silent and
 * blank. A start that waits on something that never answers says so in the
 * page with Retry, its phases are in the log, and the next start says where
 * the previous one stopped.
 */

const { invoke, never } = vi.hoisted(() => {
    // The backend's side of the start that never answers: a tier switch
    // under way that holds `tacky_ready` (the page's first word to the shell).
    const never = new Promise<unknown>(() => undefined);
    return {
        never,
        invoke: vi.fn(async (cmd: string): Promise<unknown> => {
            if (cmd === 'tacky_ready') return never;
            if (cmd === 'unifiedpush_status') return { available: false };
            if (cmd === 'tray_status') return { show_icon: true, stay_connected: false };
            return undefined;
        }),
    };
});
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined, emit: async () => undefined }));
vi.mock('@tauri-apps/api/window', () => {
    const win = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : async () => () => undefined) });
    return { getCurrentWindow: () => win };
});

import { BOOT_KEY, BOOT_STALL_MS, RELOAD_KEY, noteReload, bootPhase, bootReady, bootSink, bootState, resetBootWatch, watchBoot, type BootWatchEnv } from '../src/boot-watch.js';
import { BOOT_RETRY_KEY, showBootStall } from '../src/state/boot-failure.js';
import { BEAT_KEY, reportPreviousBeat } from '../src/long-tasks.js';
import { main } from '../src/boot.js';
import { useTrayShell } from '../src/state/tray.js';
import { useWindowShell } from '../src/state/window-frame.js';
import { restoreConsole } from '../src/console-sink.js';
import { traceSink, traceTopics } from '../src/trace.js';

/** A storage of the test's own, as localStorage and sessionStorage are to the page. */
function memory() {
    const kept = new Map<string, string>();
    return {
        kept,
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => void kept.set(k, v),
        removeItem: (k: string) => void kept.delete(k),
    };
}

/** The watch's surroundings, its clock and timers in the test's hands. */
function harness(opts: { storage?: ReturnType<typeof memory>; session?: ReturnType<typeof memory> } = {}) {
    let now = 0;
    let visible = true;
    const timers = new Map<number, { fn: () => void; at: number }>();
    let next = 1;
    const onVis: Array<() => void> = [];
    const onHide: Array<() => void> = [];
    const reloads: number[] = [];
    const phases: string[] = [];
    const storage = opts.storage ?? memory();
    const session = opts.session ?? memory();
    const failEnv = {
        doc: document,
        reload: () => void reloads.push(now),
        storage: () => session,
        setTimeout: (fn: () => void, ms: number) => {
            const id = next++;
            timers.set(id, { fn, at: now + ms });
            return id;
        },
    };
    const env: BootWatchEnv = {
        now: () => now,
        storage: () => storage,
        setTimeout: failEnv.setTimeout,
        clearTimeout: (id) => void timers.delete(id as number),
        visible: () => visible,
        onVisibility: (fn) => void onVis.push(fn),
        onPageHide: (fn) => void onHide.push(fn),
        stalled: (phase) => showBootStall(phase, failEnv, () => bootState() === 'ready'),
        shell: () => ({ bootPhase: (p: string) => void phases.push(p) }),
    };
    /** The clock on by `ms`, the timers due run. */
    const advance = (ms: number) => {
        now += ms;
        for (const [id, t] of [...timers]) {
            if (t.at <= now && timers.has(id)) {
                timers.delete(id);
                t.fn();
            }
        }
    };
    const setVisible = (v: boolean) => {
        visible = v;
        for (const fn of onVis) fn();
    };
    const hide = () => onHide.forEach((fn) => fn());
    return { env, advance, setVisible, hide, reloads, phases, storage, session };
}

const stallBox = () => document.getElementById('boot-stall');

beforeEach(() => {
    resetBootWatch();
});
afterEach(() => {
    resetBootWatch();
    stallBox()?.remove();
    document.body.replaceChildren();
});

describe('a start that waits on a tier switch that never answers', () => {
    afterEach(async () => {
        // The start's own imports still on their way (tray.ts, windows.ts, call-window.ts listen once theirs is in): on a
        // loaded machine they came after the test, unmocked and with no shell to listen to, four rejections nobody caught.
        await vi.dynamicImportSettled();
        useTrayShell(null);
        useWindowShell(null);
        traceSink(null);
        traceTopics('');
        restoreConsole();
        delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
        delete (globalThis as { anotherim?: unknown }).anotherim;
        history.replaceState(null, '', '/');
    });

    it('fires the watch: the page says it is taking too long, with Retry, and the shell hears where it stopped', async () => {
        const h = harness();
        (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
            invoke: (cmd: string, args?: unknown) => (invoke as unknown as (c: string, a?: unknown) => Promise<unknown>)(cmd, args),
            transformCallback: () => 1,
            unregisterCallback: () => undefined,
        };
        history.replaceState(null, '', '/');
        watchBoot(h.env);
        bootPhase('script');
        // The real second half of the start, over a shell whose backend never says it is ready.
        void main();
        await vi.waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'tacky_ready')).toBe(true));
        // The shell is in; the store's first answer never comes.
        expect(bootState()).toBe('boot:shell');
        expect(h.phases).toEqual(['script', 'transport', 'shell']);
        expect(stallBox()).toBeNull();
        h.advance(BOOT_STALL_MS - 1);
        expect(stallBox()).toBeNull();
        h.advance(1);
        // The error, in sight, with a way on.
        const box = stallBox()!;
        expect(box).not.toBeNull();
        expect(box.textContent).toContain('another.im is taking too long to start.');
        expect(box.textContent).toContain('shell');
        const retry = box.querySelector('button')!;
        expect(retry.textContent).toBe('Retry');
        retry.click();
        expect(h.reloads).toHaveLength(1);
        // Once per launch it reloads by itself too.
        h.advance(3000);
        expect(h.reloads).toHaveLength(2);
        expect(bootState()).toBe('stalled:shell');
        expect(h.phases.at(-1)).toBe('stalled');
        // Kept for the next start to report.
        expect(JSON.parse(h.storage.kept.get(BOOT_KEY)!).phase).toBe('shell');
    });
});

describe('the watch', () => {
    it('counts only the time in sight', () => {
        const h = harness();
        watchBoot(h.env);
        bootPhase('script');
        h.advance(BOOT_STALL_MS - 1000);
        h.setVisible(false);
        h.advance(10 * BOOT_STALL_MS);
        expect(stallBox()).toBeNull();
        h.setVisible(true);
        h.advance(BOOT_STALL_MS - 1);
        expect(stallBox()).toBeNull();
        h.advance(1);
        expect(stallBox()).not.toBeNull();
    });

    it('a start that gets there takes the stall away and is not reloaded under the person', () => {
        const h = harness();
        h.session.setItem(BOOT_RETRY_KEY, '');
        watchBoot(h.env);
        bootPhase('backend');
        h.advance(BOOT_STALL_MS);
        expect(stallBox()).not.toBeNull();
        bootReady();
        expect(stallBox()).toBeNull();
        h.advance(5000);
        expect(h.reloads).toEqual([]);
        expect(bootState()).toBe('ready');
        expect(h.storage.kept.has(BOOT_KEY)).toBe(false);
    });

    it('a ready start never stalls, and takes the spinner index.html drew', () => {
        const h = harness();
        const splash = document.createElement('div');
        splash.id = 'boot-splash';
        document.body.append(splash);
        watchBoot(h.env);
        bootPhase('script');
        bootReady();
        expect(document.getElementById('boot-splash')).toBeNull();
        h.advance(10 * BOOT_STALL_MS);
        expect(stallBox()).toBeNull();
        expect((globalThis as { __anotherBoot?: () => string }).__anotherBoot?.()).toBe('ready');
    });

    it('writes its phases into the log once it is reachable, and where the previous start stopped', () => {
        const storage = memory();
        storage.setItem(BOOT_KEY, JSON.stringify({ at: Date.UTC(2026, 11, 17, 12, 28, 59), phase: 'transport' }));
        const h = harness({ storage });
        watchBoot(h.env);
        bootPhase('script');
        h.advance(40);
        bootPhase('transport');
        const lines: string[] = [];
        bootSink((level, text, obj) => lines.push(`${level} ${obj} ${text}`));
        expect(lines).toEqual([
            "warning frontend.boot previous start stopped at 'transport' (2026-12-17T12:28:59.000Z)",
            'debug frontend.boot start: script ms=0',
            'debug frontend.boot start: transport ms=40',
        ]);
        bootPhase('backend');
        expect(lines.at(-1)).toBe('debug frontend.boot start: backend ms=40');
    });

    it('says the whole start on one line at warning, which a default log keeps', () => {
        const h = harness({ storage: memory() });
        watchBoot(h.env);
        bootPhase('script');
        h.advance(30);
        bootPhase('backend');
        h.advance(70);
        const lines: string[] = [];
        bootSink((level, text) => lines.push(`${level} ${text}`));
        bootReady();
        expect(lines.at(-1)).toBe('warning started (ms): script=0 backend=30 ready=100');
    });

    it("a reload the page asked for is said by the page that follows it, with how long that took; pagehide does not take it", () => {
        const storage = memory();
        const h = harness({ storage });
        watchBoot(h.env);
        bootPhase('shell');
        // The lock's reload, asked seven minutes before the next page ran (2026-12-17, 15:01:55 to 15:09).
        noteReload('lock', storage, Date.now() - 7 * 60_000);
        h.hide();
        expect(storage.kept.has(RELOAD_KEY)).toBe(true);
        resetBootWatch();
        const lines: string[] = [];
        watchBoot(harness({ storage }).env);
        bootSink((level, text, obj) => lines.push(`${level} ${obj} ${text}`));
        const line = lines.find((l) => l.includes('follows a reload'))!;
        expect(line).toMatch(/^warning frontend\.boot this page follows a reload for 'lock' asked in sight at \S+, ms=(\d+)$/);
        expect(Number(/ms=(\d+)/.exec(line)![1])).toBeGreaterThanOrEqual(7 * 60_000);
        // Said once.
        expect(storage.kept.has(RELOAD_KEY)).toBe(false);
    });

    it('a start that went as a page goes leaves nothing to report', () => {
        const storage = memory();
        const h = harness({ storage });
        watchBoot(h.env);
        bootPhase('shell');
        h.hide();
        expect(storage.kept.has(BOOT_KEY)).toBe(false);
        resetBootWatch();
        const lines: string[] = [];
        watchBoot(harness({ storage }).env);
        bootSink((level, text) => lines.push(`${level} ${text}`));
        expect(lines.filter((l) => l.includes('previous start'))).toEqual([]);
    });
});

describe("the previous page's last heartbeat", () => {
    it('is written as soon as the log is reachable, whatever the topics, and once', () => {
        const storage = memory();
        storage.setItem(BEAT_KEY, JSON.stringify({ at: Date.UTC(2026, 11, 17, 12, 6, 24), phases: 'chats show (1 s before)' }));
        const lines: string[] = [];
        const write = (level: string, text: string, obj: string) => void lines.push(`${level} ${obj} ${text}`);
        reportPreviousBeat(write, storage);
        reportPreviousBeat(write, storage);
        expect(lines).toEqual(['warning frontend.perf previous page last heard at=2026-12-17T12:06:24.000Z in sight phases=chats show (1 s before)']);
    });
});

void never;
