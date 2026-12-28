/**
 * Work done once per burst of backend events rather than once per event.
 *
 * The backend coalesces a presence flood, but one flush still emits one
 * `chatlist <Item>` per contact that changed: 500 changed contacts are 500
 * events, and filtering, re-sorting and publishing the store's whole list
 * for each of them is too slow. Here the events only note what changed, and the expensive
 * part runs once for all of them.
 *
 * **When the batch runs.** A transport hands the page a frame or a short
 * run of them per task: the worker posts each frame on its own
 * (`tacky_post` in worker/src/tacky.c, one `postMessage` per frame) and
 * the Tauri shell the frames that came within 4 ms of each other
 * (src-tauri/src/frame_batch.rs), a stanza's few. A microtask would
 * therefore run after every stanza and batch little. `frameTimer` waits `BATCH_MS`, one frame at 60 Hz, from the
 * first event of a burst -- a deadline, not a debounce, so a steady stream
 * is still published every frame. A timer rather than
 * `requestAnimationFrame` because the counts must move while no frame is
 * drawn: rAF does not fire in a hidden or minimised window, and a window
 * closed to the tray is exactly when the tray's count and the launcher
 * badge are read. A hidden page's timers are throttled, not stopped.
 *
 * **Under test** the default is a microtask (`import.meta.env.MODE` is
 * `test` under vitest): one test delivers its burst in one task, so it
 * still batches, and `await Promise.resolve()` -- or any later await --
 * sees the result without timers to drive. `setBatchSchedule` swaps the
 * default; a test of the timer itself passes `frameTimer` to its batch.
 */

/** Runs `run` later, once; what a batch is scheduled with. */
export type Schedule = (run: () => void) => void;

/** How long a burst gathers before it runs: one frame. */
export const BATCH_MS = 16;

/** After `BATCH_MS`: the production default (see above for why not rAF). */
export const frameTimer: Schedule = (run) => {
    setTimeout(run, BATCH_MS);
};

/** How far apart the runs of a steady stream's batches are kept (`steadyTimer`). */
export const STEADY_MS = 250;

/**
 * `frameTimer` for a burst that comes after a quiet spell, and no more than
 * one run every `gapMs` while the events keep coming: a catch-up that
 * arrives slower than one event a frame -- thousands of stanzas over
 * minutes, one every 70 ms -- would otherwise have a batch of its own for
 * every message, each redrawing the chat list and everything else that
 * listens to the store. A message after a quiet spell still
 * lands within a frame.
 *
 * One lane for everything scheduled on it: what is waiting runs together,
 * in the order it was asked for, in one task -- the chat list's rows, the
 * unread recount and the console's traffic then make one redraw between
 * them, where timers of their own made one each. Each call makes a lane
 * with its own clock.
 */
export function steadyTimer(gapMs = STEADY_MS): Schedule {
    let last = -Infinity;
    let waiting: Array<() => void> = [];
    return (run) => {
        waiting.push(run);
        if (waiting.length > 1) return;
        setTimeout(() => {
            last = Date.now();
            const runs = waiting;
            waiting = [];
            for (const r of runs) {
                try {
                    r();
                } catch (err) {
                    console.error('anotherim: a batch threw', err);
                }
            }
        }, Math.max(BATCH_MS, last + gapMs - Date.now()));
    };
}

let steadyLane: Schedule | null = null;

/**
 * The app's one `steadyTimer` lane where batches run on `frameTimer`
 * (production), else the schedule in force (a test's microtask, or its
 * own).
 */
export function steadySchedule(): Schedule {
    if (current !== frameTimer) return current;
    steadyLane ??= steadyTimer();
    return steadyLane;
}

/**
 * `fn` as a listener for what tells of every room or chat of a start by
 * itself (60 rooms joined were 160 encryption words, each a redraw of the
 * chat list and of the open chat): at most one run each STEADY_MS while they
 * come, on the lane the list's rows land on, and one word after a quiet spell
 * within a frame. For a redraw alone: what is shown is read as it runs.
 */
export function steadily(fn: () => void): () => void {
    const soon = new Coalesced(fn, steadySchedule());
    return () => soon.request();
}

/** At the end of the current task: the default under test. */
export const microtask: Schedule = (run) => queueMicrotask(run);

let current: Schedule = import.meta.env?.MODE === 'test' ? microtask : frameTimer;

/** The schedule batches made from now on use, unless given their own. */
export function batchSchedule(): Schedule {
    return current;
}

/** Swap the default schedule; returns the one it replaced. */
export function setBatchSchedule(s: Schedule): Schedule {
    const was = current;
    current = s;
    // Batches made from now on get a lane of their own (`steadySchedule`).
    steadyLane = null;
    return was;
}

/**
 * Run `fn` at most once per batch, however often it is asked for: for work
 * that reads everything anyway (a recount), where only "something changed"
 * needs remembering.
 */
export class Coalesced {
    #fn: () => void;
    #schedule: Schedule;
    /** Bumped by every run and cancel, so a run already scheduled for an older round does nothing. */
    #round = 0;
    #pending = false;

    constructor(fn: () => void, schedule: Schedule = batchSchedule()) {
        this.#fn = fn;
        this.#schedule = schedule;
    }

    get pending(): boolean {
        return this.#pending;
    }

    /** Ask for a run; the first ask of a round schedules it. */
    request(): void {
        if (this.#pending) return;
        this.#pending = true;
        const round = this.#round;
        this.#schedule(() => {
            if (round === this.#round) this.flush();
        });
    }

    /** Run now if a run is pending; the scheduled one then does nothing. */
    flush(): void {
        if (!this.#pending) return;
        this.#pending = false;
        this.#round++;
        this.#fn();
    }

    /** Forget a pending run. */
    cancel(): void {
        this.#pending = false;
        this.#round++;
    }
}

/**
 * Values gathered by key until the batch runs, then handed over at once:
 * the last value per key wins, and a key deleted before the run is not
 * handed over at all.
 */
export class Batcher<K, V> {
    #onFlush: (batch: Map<K, V>) => void;
    #buffer = new Map<K, V>();
    #run: Coalesced;

    constructor(onFlush: (batch: Map<K, V>) => void, schedule: Schedule = batchSchedule()) {
        this.#onFlush = onFlush;
        this.#run = new Coalesced(() => this.#flushNow(), schedule);
    }

    get size(): number {
        return this.#buffer.size;
    }

    has(key: K): boolean {
        return this.#buffer.has(key);
    }

    get(key: K): V | undefined {
        return this.#buffer.get(key);
    }

    /** Note `value` under `key`, in place of any value noted before. */
    add(key: K, value: V): void {
        // Deleted and set again, so the batch keeps the order of the last notes.
        this.#buffer.delete(key);
        this.#buffer.set(key, value);
        this.#run.request();
    }

    /** Take `key` out of the batch. */
    delete(key: K): boolean {
        const had = this.#buffer.delete(key);
        if (!this.#buffer.size) this.#run.cancel();
        return had;
    }

    /** Take every key `drop` says out of the batch. */
    deleteWhere(drop: (key: K, value: V) => boolean): void {
        for (const [k, v] of [...this.#buffer]) if (drop(k, v)) this.#buffer.delete(k);
        if (!this.#buffer.size) this.#run.cancel();
    }

    /** Hand the batch over now, if there is one; the scheduled run then does nothing. */
    flush(): void {
        this.#run.flush();
    }

    /** Drop the batch unhanded. */
    clear(): void {
        this.#buffer.clear();
        this.#run.cancel();
    }

    #flushNow(): void {
        if (!this.#buffer.size) return;
        const batch = this.#buffer;
        this.#buffer = new Map();
        this.#onFlush(batch);
    }
}
