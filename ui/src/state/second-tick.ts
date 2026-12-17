/*
 * The calls' one clock (issue #254): every view that shows a call's time
 * (the call window, the dock's strip, a group call's grid and its bar)
 * redraws on this one tick and reads the time from it, so two views of one
 * call say the same at any instant -- with a timer of their own each, one
 * read 0:01 while the other already read 0:02. One interval while anyone
 * listens, none after.
 */

type Listener = () => void;

const listeners = new Set<Listener>();
let timer: ReturnType<typeof setInterval> | undefined;
let last = 0;

/**
 * The time of the last tick, ms: what a call's clock is read against. The
 * time now when no tick runs, or when the last is over a second late (a
 * throttled background window): a clock never shows a stale time.
 */
export function tickNow(): number {
    const now = Date.now();
    return timer !== undefined && now >= last && now - last < 1500 ? last : now;
}

/** Call `fn` on every second's tick until the returned function is called. */
export function onSecond(fn: Listener): () => void {
    listeners.add(fn);
    if (timer === undefined) {
        last = Date.now();
        timer = setInterval(() => {
            last = Date.now();
            for (const l of [...listeners]) l();
        }, 1000);
    }
    return () => {
        listeners.delete(fn);
        if (listeners.size || timer === undefined) return;
        clearInterval(timer);
        timer = undefined;
    };
}
