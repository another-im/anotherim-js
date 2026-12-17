/**
 * The page's long tasks into the log, with what the page was doing then.
 *
 * 0.10.0 froze on the owner's phone opening a big public room (2026-12-17)
 * and the log could not say why: a frozen page writes nothing, and the
 * backend's lines around it are the backend's. Chromium (Android's WebView,
 * the Windows shell's WebView2) tells a `PerformanceObserver` of every task
 * that held the main thread 50 ms or more; each of `LONG_TASK_MS` or more is
 * written under `frontend.perf` with the phases noted (`notePhase`) during
 * it and just before -- a chat opened, a page of history landed, a burst of
 * room presences applied -- and the JS heap where the engine says it.
 *
 * A freeze the user ends by swiping the app away is never reported: the
 * engine tells of a long task once it is over. So, while tracing, the page
 * also leaves a heartbeat every `BEAT_MS` in localStorage -- the time and
 * the phases noted last -- and the next start writes the last one the
 * previous page left (`previous page last heard`): the backend's own lines,
 * which go on while the page is stuck, show how long it was silent after it
 * and what it was doing.
 *
 * Always, whatever the log's level and the trace topics: the owner's next
 * freeze came with logging at its default, and the log said nothing of the
 * page (2026-12-17). The lines go at `warning`, the level a default log
 * keeps; a phase noted is one entry in a ring of `KEPT`, a beat one small
 * localStorage write every `BEAT_MS`, a long task's line at most
 * `PER_MINUTE` a minute. WebKit has no long-task entries; there the
 * heartbeat alone is left.
 */

import { inform, report } from './trace.js';

/** A task at least this long is written. */
export const LONG_TASK_MS = 200;
/** Phases this long before a task began still count as its cause. */
const LEAD_MS = 500;
const KEPT = 64;
/** At most this many lines a minute; the rest are counted. */
const PER_MINUTE = 30;
/** How often the heartbeat is left, and where. */
export const BEAT_MS = 2000;
export const BEAT_KEY = 'anotherim.perf.beat';

const phases: Array<{ at: number; what: string }> = [];
let observer: PerformanceObserver | null = null;
let minute = 0;
let written = 0;
let skipped = 0;

/** What the page is doing now, for a long task's line: `open chat`, `history older 50`. One entry in a ring. */
export function notePhase(what: string): void {
    phases.push({ at: performance.now(), what });
    if (phases.length > KEPT) phases.splice(0, phases.length - KEPT);
}

/** The phases noted from `LEAD_MS` before `start` to `end`, each with how often. */
export function phasesDuring(start: number, end: number): string {
    const seen = new Map<string, number>();
    for (const p of phases) if (p.at >= start - LEAD_MS && p.at <= end) seen.set(p.what, (seen.get(p.what) ?? 0) + 1);
    return [...seen].map(([w, n]) => (n > 1 ? `${w} x${n}` : w)).join('; ') || 'none noted';
}

/** One long task's line, if the minute's share is not spent. */
export function longTask(start: number, duration: number, now = Date.now()): void {
    if (duration < LONG_TASK_MS) return;
    const m = Math.floor(now / 60_000);
    if (m !== minute) {
        if (skipped) report('perf', 'long tasks not written', { count: skipped });
        minute = m;
        written = 0;
        skipped = 0;
    }
    if (++written > PER_MINUTE) {
        skipped++;
        return;
    }
    const heap = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory?.usedJSHeapSize;
    report('perf', 'long task', {
        ms: Math.round(duration),
        phases: phasesDuring(start, start + duration),
        heap_mb: heap ? Math.round(heap / 1_048_576) : undefined,
    });
}

let beat: ReturnType<typeof setInterval> | undefined;
let toldPrevious = false;

type BeatStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Whether the page is out of sight (Android's WebView behind a stopped activity, a hidden tab). */
function outOfSight(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/**
 * One heartbeat left: the time, the phases noted last and whether the page
 * was in sight. The previous page's is told first if nothing has yet
 * (`reportPreviousBeat`, which boot.ts calls as soon as the log is
 * reachable), so this page's never takes its place unread.
 */
export function heartbeat(storage: BeatStorage = localStorage, now = Date.now(), hidden = outOfSight()): void {
    try {
        if (!toldPrevious) reportPreviousBeat((level, text) => (level === 'info' ? inform : report)('perf', text), storage);
        // The last phases noted, however long ago: what began a freeze may be the last thing noted before it.
        const t = performance.now();
        const last = phases.slice(-8).map((p) => `${p.what} (${Math.round((t - p.at) / 1000)} s before)`).join('; ');
        storage.setItem(BEAT_KEY, JSON.stringify({ at: now, phases: last, hidden }));
    } catch {
        // No storage (a private window): no heartbeat.
    }
}

/** The page closed as it should: no heartbeat left to read as a stop. */
function clean(): void {
    try {
        localStorage.removeItem(BEAT_KEY);
    } catch {
        // Nothing kept.
    }
}

/** Watch the main thread's long tasks where the engine reports them, and leave the heartbeat (once). */
export function watchLongTasks(): void {
    if (beat === undefined && typeof setInterval === 'function') {
        beat = setInterval(() => heartbeat(), BEAT_MS);
        if (typeof addEventListener === 'function') addEventListener('pagehide', clean);
        // Out of sight Android's WebView runs its timers late or not at all:
        // the beat left as the page goes says it was hidden from then on.
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => heartbeat());
    }
    if (observer || typeof PerformanceObserver === 'undefined') return;
    if (!(PerformanceObserver.supportedEntryTypes ?? []).includes('longtask')) return;
    observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) longTask(e.startTime, e.duration);
    });
    try {
        observer.observe({ type: 'longtask', buffered: true });
    } catch {
        observer = null;
    }
}

/**
 * The last heartbeat the previous page left, written once as soon as the
 * log is reachable (boot.ts): a page that stops before its own first beat
 * never wrote it (the black window of 2026-12-17). At `warning` when that
 * page was in sight at its last beat -- it froze, died or was swiped away
 * under the reader's eyes -- and at `info` when it was hidden, as a page
 * the system ends in the background is every day. Nothing when the
 * previous page went as a page goes (`pagehide` takes its beat).
 */
export function reportPreviousBeat(
    write: (level: string, text: string, obj: string) => void,
    storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null,
): void {
    if (toldPrevious) return;
    toldPrevious = true;
    try {
        const was = storage?.getItem(BEAT_KEY);
        if (!was) return;
        const b = JSON.parse(was) as { at?: number; phases?: string; hidden?: boolean };
        write(
            b.hidden ? 'info' : 'warning',
            `previous page last heard at=${new Date(Number(b.at) || 0).toISOString()} ${b.hidden ? 'hidden' : 'in sight'} phases=${b.phases || 'none noted'}`,
            'frontend.perf',
        );
    } catch {
        // No storage, or a beat that is not ours: nothing to say.
    }
}

/** The module as a fresh page has it (the tests). */
export function resetLongTasks(): void {
    phases.length = 0;
    minute = 0;
    written = 0;
    skipped = 0;
    toldPrevious = false;
}
