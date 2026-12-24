/**
 * The start's own watch: how far it got, in the log and for the Android
 * shell, and an error with Retry where it stops.
 *
 * 0.10.1 on the owner's phone (2026-12-17): a notice tapped after a push had
 * woken the app showed a black window with no sign of life, and the log
 * could not say where the page stood -- the backend's lines went on, the
 * page wrote nothing, since its lines reach the log only once the backend is
 * up and its traces are on. Now:
 *
 * - each phase of the start (`bootPhase`: `script`, `language`, `views`,
 *   `transport`, `shell`, `backend`, `traces`, `ready`) is a `frontend.boot`
 *   line at `debug`, the ones before the log is reachable held and written
 *   once it is (`bootSink`), each with the milliseconds since the script began;
 * - the phase is kept in localStorage as it is reached, and the next start
 *   writes where the previous one stopped (`previous start stopped at`, at
 *   `warning`) when it never reached `ready` and the page did not go as a
 *   page goes (`pagehide`: a reload, a close) -- a page killed, frozen or
 *   never drawn;
 * - the Android shell is told each phase (`AndroidShell.bootPhase`, BootWatch.kt),
 *   so it can take its spinner away once something is drawn, and it can ask
 *   (`__anotherBoot()`: `ready`, `boot:<phase>`, `stalled:<phase>`) to reload
 *   a page that never came up;
 * - a start that has not reached `ready` `BOOT_STALL_MS` after it began (the
 *   time the page is out of sight not counted: a WebView in the background
 *   runs no timer anyway) says so in the page, with Retry and one reload of
 *   its own per launch (state/boot-failure.ts `showBootStall`), and in the log.
 *
 * `ready` is the store's first answer (`storage status`), or its word that
 * it is updating (`storage <Upgrading>`, which comes before that answer and
 * may take minutes): from there the page draws the gate or the chats,
 * whatever it waits for next (the fingerprint, a tier switch, the update)
 * is drawn as a wait of its own.
 */

import { hideBootStall, showBootStall } from './state/boot-failure.js';

/** How long a start may take to reach `ready`, in sight, before the page says it stalled. */
export const BOOT_STALL_MS = 20_000;
/** Where the phase reached is kept, for the next start. */
export const BOOT_KEY = 'anotherim.boot.last';
/**
 * A reload the page asked of itself (the lock's, state/device-lock.ts):
 * when, why and whether the page was in sight. Not taken away by
 * `pagehide`, which a reload fires: the page that comes back, or the next
 * process's if none did, writes how long after it started.
 */
export const RELOAD_KEY = 'anotherim.reload.last';

/** A reload is about to be asked for `why` (left for the next page, `RELOAD_KEY`). */
export function noteReload(why: string, storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage ?? null, now = Date.now()): void {
    try {
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        storage?.setItem(RELOAD_KEY, JSON.stringify({ at: now, why, hidden }));
    } catch {
        // No storage: the reload goes unsaid.
    }
}

type Sink = (level: string, text: string, obj: string) => void;

export interface BootWatchEnv {
    now: () => number;
    storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (id: unknown) => void;
    /** Whether the page is in sight. */
    visible: () => boolean;
    /** Be told when it comes into sight or goes out of it. */
    onVisibility: (fn: () => void) => void;
    /** Be told when the page goes as a page goes (a reload, a close). */
    onPageHide: (fn: () => void) => void;
    /** The stall, said in the page. */
    stalled: (phase: string) => void;
    /** The Android shell's bridge, where there is one. */
    shell: () => { bootPhase?: (phase: string) => void } | null;
}

const defaultEnv = (): BootWatchEnv => ({
    now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
    storage: () => globalThis.localStorage ?? null,
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
    visible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
    onVisibility: (fn) => {
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', fn);
    },
    onPageHide: (fn) => {
        if (typeof addEventListener === 'function') addEventListener('pagehide', fn);
    },
    stalled: (phase) => showBootStall(phase, undefined, () => done),
    shell: () => (globalThis as { AndroidShell?: { bootPhase?: (phase: string) => void } }).AndroidShell ?? null,
});

let env: BootWatchEnv | null = null;
let began = 0;
let phase = '';
let done = false;
let stalled = false;
let timer: unknown;
let sink: Sink | null = null;
/** Lines held until the log is reachable. */
let held: Array<[string, string]> = [];
/** Where the previous page's start stopped, read before this one wrote its own. */
let previous: { at?: number; phase?: string } | null = null;
let readPrevious = false;
/** The phases reached, for the one line a default log keeps. */
let marks: string[] = [];

/**
 * The reload this page follows, if one was noted: said at `warning`, with
 * how long the page took to start after it. Seconds mean the reload
 * worked; minutes, or a line that only comes after the app was started
 * again, mean no page came of it (2026-12-17: the lock's reload into a
 * stopped activity's WebView, 14:25 and 15:01).
 */
function takeReload(e: BootWatchEnv): void {
    try {
        const st = e.storage();
        const was = st?.getItem(RELOAD_KEY);
        if (!was) return;
        st?.removeItem(RELOAD_KEY);
        const r = JSON.parse(was) as { at?: number; why?: string; hidden?: boolean };
        const at = Number(r.at) || 0;
        line('warning', `this page follows a reload for '${r.why || 'unknown'}' asked ${r.hidden ? 'out of sight' : 'in sight'} at ${new Date(at).toISOString()}, ms=${Math.max(0, Date.now() - at)}`);
    } catch {
        // Not ours, or no storage.
    }
}

function line(level: string, text: string): void {
    if (sink) sink(level, text, 'frontend.boot');
    else held.push([level, text]);
}

function keep(): void {
    try {
        env?.storage()?.setItem(BOOT_KEY, JSON.stringify({ at: Date.now(), phase }));
    } catch {
        // No storage: nothing kept for the next start.
    }
}

function takePrevious(e: BootWatchEnv): void {
    if (readPrevious) return;
    readPrevious = true;
    try {
        const was = e.storage()?.getItem(BOOT_KEY);
        previous = was ? (JSON.parse(was) as { at?: number; phase?: string }) : null;
    } catch {
        previous = null;
    }
}

/** What the Android shell is answered (`__anotherBoot()`, BootWatch.kt). */
export function bootState(): string {
    if (done) return 'ready';
    return `${stalled ? 'stalled' : 'boot'}:${phase || 'none'}`;
}

/** The start began: watched from here (main.ts, first of all). */
export function watchBoot(e: BootWatchEnv = defaultEnv()): void {
    if (env) return;
    env = e;
    began = e.now();
    takePrevious(e);
    takeReload(e);
    (globalThis as { __anotherBoot?: () => string }).__anotherBoot = bootState;
    // A page that goes as a page goes (a reload, a close) leaves no stop to report.
    e.onPageHide(() => {
        try {
            e.storage()?.removeItem(BOOT_KEY);
        } catch {
            // Nothing kept.
        }
    });
    e.onVisibility(() => arm());
    arm();
}

/** The stall timer: running while the page is in sight and the start is not done. */
function arm(): void {
    const e = env;
    if (!e) return;
    if (timer !== undefined) {
        e.clearTimeout(timer);
        timer = undefined;
    }
    if (done || stalled || !e.visible()) return;
    timer = e.setTimeout(() => {
        timer = undefined;
        if (done || stalled) return;
        stalled = true;
        line('warning', `the start stalled at '${phase || 'none'}' for ${BOOT_STALL_MS} ms in sight; shown with Retry`);
        tellShell('stalled');
        e.stalled(phase || 'none');
    }, BOOT_STALL_MS);
}

function tellShell(name: string): void {
    try {
        env?.shell()?.bootPhase?.(name);
    } catch {
        // An older shell, or none.
    }
}

/** A phase of the start reached. */
export function bootPhase(name: string): void {
    if (done) return;
    const e = env;
    phase = name;
    const ms = e ? Math.round(e.now() - began) : 0;
    line('debug', `start: ${name} ms=${ms}`);
    marks.push(`${name}=${ms}`);
    keep();
    tellShell(name);
}

/** The start is through (`ready`): the watch stops, the spinner index.html drew goes, nothing is left to report. */
export function bootReady(): void {
    if (done) return;
    bootPhase('ready');
    // The whole start on one line at the level a default log keeps.
    line('warning', `started (ms): ${marks.join(' ')}`);
    done = true;
    if (timer !== undefined) {
        env?.clearTimeout(timer);
        timer = undefined;
    }
    try {
        env?.storage()?.removeItem(BOOT_KEY);
    } catch {
        // Nothing kept.
    }
    if (typeof document !== 'undefined') {
        document.getElementById('boot-splash')?.remove();
        hideBootStall(document);
    }
}

/**
 * The log is reachable (boot.ts, once the backend is up): what was held is
 * written, and where the previous start stopped, if it did.
 */
export function bootSink(s: Sink): void {
    sink = s;
    if (env) takePrevious(env);
    const p = previous;
    previous = null;
    if (p && p.phase && p.phase !== 'ready') {
        s('warning', `previous start stopped at '${p.phase}' (${new Date(Number(p.at) || 0).toISOString()})`, 'frontend.boot');
    }
    const lines = held;
    held = [];
    for (const [level, text] of lines) s(level, text, 'frontend.boot');
}

/** The module as a fresh page has it (the tests). */
export function resetBootWatch(): void {
    if (env && timer !== undefined) env.clearTimeout(timer);
    env = null;
    began = 0;
    phase = '';
    done = false;
    stalled = false;
    timer = undefined;
    sink = null;
    held = [];
    previous = null;
    readPrevious = false;
    marks = [];
    delete (globalThis as { __anotherBoot?: () => string }).__anotherBoot;
}
