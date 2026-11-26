/**
 * The page's `console.warn` and `console.error` into the backend's log.
 *
 * A release desktop or Android build has no devtools, so a page warning --
 * a chat list that could not be read again, a failed decrypt's detail, about
 * eighty others -- went nowhere a report could carry (interop #40). Each is
 * still said to the console as before, and also written through `logWrite`,
 * under `frontend.console`, at `warning` or `error`: levels the default log
 * keeps, so "View log" shows them.
 *
 * Only where the backend's stderr is not the page's console (the Tauri
 * shells): in the worker build Emscripten prints the backend's stderr to
 * the console, and forwarding there would say every line twice, or loop.
 *
 * Rate-limited: a burst past `BURST` lines in `WINDOW_MS` is counted, not
 * written, and the count is said once the window turns. Lines said before
 * a sink is installed wait, at most `EARLY_MAX` of them, and are written
 * whole when it is.
 */

type Sink = (level: 'warning' | 'error', text: string) => void;

export const BURST = 30;
export const WINDOW_MS = 10_000;
export const EARLY_MAX = 50;
const LINE_MAX = 2000;

let sink: Sink | null = null;
let installed: { warn: typeof console.warn; error: typeof console.error } | null = null;
let early: Array<[level: 'warning' | 'error', text: string]> = [];
let windowStart = 0;
let inWindow = 0;
let dropped = 0;
let quiet = 0;
let busy = false;

/**
 * Wrap `console.warn` and `console.error` (once). What is said before
 * `consoleSink` points them somewhere waits for it.
 */
export function forwardConsole(): void {
    if (installed) return;
    const warn = console.warn.bind(console);
    const error = console.error.bind(console);
    installed = { warn, error };
    console.warn = (...args: unknown[]) => {
        warn(...args);
        forward('warning', args);
    };
    console.error = (...args: unknown[]) => {
        error(...args);
        forward('error', args);
    };
}

/** Where the lines go: the backend's log. `null` stops forwarding (lines wait again). */
export function consoleSink(s: Sink | null): void {
    sink = s;
    if (!s) return;
    const waiting = early;
    early = [];
    // Bounded already (EARLY_MAX): written whole, outside the rate.
    for (const [level, text] of waiting) emit(level, text);
}

/** Run `fn` without forwarding what it says to the console: a line that already went to the log its own way. */
export function unforwarded(fn: () => void): void {
    quiet++;
    try {
        fn();
    } finally {
        quiet--;
    }
}

/** Put the console back as it was. For the tests. */
export function restoreConsole(): void {
    if (installed) {
        console.warn = installed.warn;
        console.error = installed.error;
    }
    installed = null;
    sink = null;
    early = [];
    windowStart = 0;
    inWindow = 0;
    dropped = 0;
    quiet = 0;
    busy = false;
}

function forward(level: 'warning' | 'error', args: unknown[]): void {
    // A line said while writing one (a sink that warns) is not forwarded again.
    if (quiet > 0 || busy) return;
    const text = render(args);
    if (!sink) {
        if (early.length < EARLY_MAX) early.push([level, text]);
        return;
    }
    write(level, text);
}

function write(level: 'warning' | 'error', text: string): void {
    const now = Date.now();
    if (now - windowStart >= WINDOW_MS) {
        const lost = dropped;
        windowStart = now;
        inWindow = 0;
        dropped = 0;
        if (lost > 0) emit('warning', `${lost} console lines not logged (more than ${BURST} in ${WINDOW_MS / 1000} s)`);
    }
    if (inWindow >= BURST) {
        dropped++;
        return;
    }
    inWindow++;
    emit(level, text);
}

function emit(level: 'warning' | 'error', text: string): void {
    busy = true;
    try {
        sink?.(level, text);
    } catch {
        /* a backend gone or not started: the console has the line */
    } finally {
        busy = false;
    }
}

/** The arguments as one line: strings as they are, an error by its name, message and first frame. */
export function render(args: unknown[]): string {
    const parts = args.map((a) => {
        if (typeof a === 'string') return a;
        if (a instanceof Error) {
            const frame = a.stack
                ?.split('\n')
                .map((l) => l.trim())
                .find((l) => l.startsWith('at ') || l.includes('@'));
            return frame ? `${a.name}: ${a.message} (${frame})` : `${a.name}: ${a.message}`;
        }
        try {
            return JSON.stringify(a) ?? String(a);
        } catch {
            return String(a);
        }
    });
    const line = parts.join(' ').replace(/\s+/g, ' ').trim();
    return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}...` : line;
}
