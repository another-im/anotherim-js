// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/*
 * The start's watch (src/boot-watch.ts) beside the store's slow first open
 * (test/store-slow-open.test.ts): after an update libtacky rebuilds its
 * indexes before it answers the first `storage status`, and says so with
 * `storage <Upgrading>`. The page then shows "Updating your messages…" and
 * waits; the watch must not call that a stalled start, put "another.im is
 * taking too long to start." over it and reload the page (in the browser the
 * reload ends the worker in the middle of the update). A start with no word
 * from the store still stalls after BOOT_STALL_MS, as before.
 */

const { invoke, frames } = vi.hoisted(() => {
    const frames: { give: ((run: unknown) => void) | null } = { give: null };
    return {
        frames,
        invoke: vi.fn(async (cmd: string): Promise<unknown> => {
            if (cmd === 'tacky_ready') return true;
            if (cmd === 'unifiedpush_status') return { available: false };
            if (cmd === 'tray_status') return { show_icon: true, stay_connected: false };
            return undefined;
        }),
    };
});
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, fn: (ev: { payload: unknown }) => void) => {
        if (name === 'tacky://frames') frames.give = (run) => fn({ payload: run });
        return () => undefined;
    },
    emit: async () => undefined,
}));
vi.mock('@tauri-apps/api/window', () => {
    const win = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : async () => () => undefined) });
    return { getCurrentWindow: () => win };
});

import { BOOT_STALL_MS, bootPhase, bootState, resetBootWatch, watchBoot, type BootWatchEnv } from '../src/boot-watch.js';
import { showBootStall } from '../src/state/boot-failure.js';
import { main } from '../src/boot.js';
import { useTrayShell } from '../src/state/tray.js';
import { useWindowShell } from '../src/state/window-frame.js';
import { restoreConsole } from '../src/console-sink.js';
import { traceSink, traceTopics } from '../src/trace.js';

function memory() {
    const kept = new Map<string, string>();
    return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
}

/** The watch's surroundings, its clock and timers in the test's hands (as test/boot-watch.test.ts has them). */
function harness() {
    let now = 0;
    const timers = new Map<number, { fn: () => void; at: number }>();
    let next = 1;
    const reloads: number[] = [];
    const session = memory();
    const setTimeout = (fn: () => void, ms: number) => {
        const id = next++;
        timers.set(id, { fn, at: now + ms });
        return id;
    };
    const failEnv = { doc: document, reload: () => void reloads.push(now), storage: () => session, setTimeout };
    const env: BootWatchEnv = {
        now: () => now,
        storage: () => memory(),
        setTimeout,
        clearTimeout: (id) => void timers.delete(id as number),
        visible: () => true,
        onVisibility: () => undefined,
        onPageHide: () => undefined,
        stalled: (phase) => showBootStall(phase, failEnv, () => bootState() === 'ready'),
        shell: () => null,
    };
    const advance = (ms: number) => {
        now += ms;
        for (const [id, t] of [...timers]) {
            if (t.at <= now && timers.has(id)) {
                timers.delete(id);
                t.fn();
            }
        }
    };
    return { env, advance, reloads };
}

const stallBox = () => document.getElementById('boot-stall');
const asked = (module: string, method: string) =>
    invoke.mock.calls.some((c) => c[0] === 'tacky_send' && String((c as unknown[])[1] && ((c as unknown[])[1] as { frame?: string }).frame).includes(`"${module}","${method}"`));

/** The real start over a shell whose backend is up and whose store has not answered its first status. */
async function startWaitingForTheStore() {
    const h = harness();
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
        invoke: (cmd: string, args?: unknown) => (invoke as unknown as (c: string, a?: unknown) => Promise<unknown>)(cmd, args),
        transformCallback: () => 1,
        unregisterCallback: () => undefined,
    };
    history.replaceState(null, '', '/');
    watchBoot(h.env);
    bootPhase('script');
    void main();
    await vi.waitFor(() => expect(asked('storage', 'status')).toBe(true));
    expect(bootState()).toBe('boot:traces');
    return h;
}

beforeEach(() => {
    resetBootWatch();
    invoke.mockClear();
    frames.give = null;
});
afterEach(async () => {
    await vi.dynamicImportSettled();
    resetBootWatch();
    stallBox()?.remove();
    document.body.replaceChildren();
    useTrayShell(null);
    useWindowShell(null);
    traceSink(null);
    traceTopics('');
    restoreConsole();
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (globalThis as { anotherim?: unknown }).anotherim;
    history.replaceState(null, '', '/');
});

describe("the start's watch while the store opens slowly", () => {
    it('a store that says it is updating is not a stalled start: no "taking too long", no reload', async () => {
        const h = await startWaitingForTheStore();
        frames.give!(['["event","storage","Upgrading",{"acc":"ann@another.im"}]']);
        h.advance(BOOT_STALL_MS + 10_000);
        expect(stallBox()).toBeNull();
        expect(h.reloads).toEqual([]);
        expect(bootState()).toBe('ready');
    });

    it('a store that says nothing still stalls, with Retry', async () => {
        const h = await startWaitingForTheStore();
        h.advance(BOOT_STALL_MS);
        expect(stallBox()?.textContent).toContain('another.im is taking too long to start.');
        expect(bootState()).toBe('stalled:traces');
    });
});
