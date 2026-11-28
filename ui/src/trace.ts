/**
 * Topic-gated tracing for the page's own half of the work.
 *
 * `main.ts` says why the backend has a log switch: "it is doing nothing" and
 * "it is doing something that fails quietly" look identical from outside. That
 * is just as true of the page, and the page is where attachments, uploads and
 * the transport live -- none of which the backend can see, so its log goes
 * quiet exactly where these traces begin.
 *
 * Every line also goes into the backend's log through `logWrite`, and that is
 * the point rather than a nicety. The desktop shell is a release webview: no
 * devtools, no address bar, no query string, so `console` is not reachable
 * there at all. Routed through the backend, a trace leaves by the same stderr
 * as everything else and interleaves with it in order, which is what makes a
 * packaged build debuggable:
 *
 *     anotherim --debug-level 3            # the backend, and the page with it
 *
 * In a browser tab, `?trace=media` at load, or from the console at any time:
 *
 *     anotherim.trace('media')             // one topic
 *     anotherim.trace('media,http')        // several
 *     anotherim.trace('all')               // everything
 *     anotherim.trace('')                  // stop
 */

import { unforwarded } from './console-sink.js';

/** Where a trace goes besides the console. `main.ts` points this at the API. */
type Sink = (level: string, text: string, obj: string) => void;

let sink: Sink | null = null;
const topics = new Set<string>();
let all = false;

/** Install the backend sink. Traces before this land in the console only. */
export function traceSink(s: Sink | null): void {
    sink = s;
}

/**
 * Turn topics on. Comma-separated, `all` for every topic, `''` for none.
 * Returns what is now on, so the console switch can answer for itself.
 */
export function traceTopics(spec: string): string {
    topics.clear();
    all = false;
    for (const raw of spec.split(',')) {
        const t = raw.trim();
        if (!t) continue;
        if (t === 'all') all = true;
        else topics.add(t);
    }
    const on = all ? 'all' : [...topics].join(',');
    /*
     * Say so, through the sink as well as the console. Tracing is switched on
     * precisely when something is already wrong, and "no output" then has two
     * meanings -- the code never ran, or the switch never took. One line at the
     * top tells those apart before any of the others are waited for.
     */
    if (on) {
        // eslint-disable-next-line no-console
        console.debug(`[trace] on: ${on}`);
        sink?.('debug', `tracing on: ${on}`, 'frontend.trace');
    }
    return on;
}

/** Whether `topic` is on. For call sites whose detail costs something to build. */
export function tracing(topic: string): boolean {
    return all || topics.has(topic);
}

/**
 * One line, if `topic` is on.
 *
 * `detail` is rendered as `key=value` pairs rather than an object, because the
 * backend's log is text and the whole line has to survive being grepped out of
 * a terminal. Long values are clipped for the same reason -- a URL with a
 * hundred-character fragment would otherwise bury the fields around it.
 */
export function trace(topic: string, msg: string, detail?: Record<string, unknown>): void {
    if (!tracing(topic)) return;
    const line = format(msg, detail);
    // eslint-disable-next-line no-console
    console.debug(`[${topic}] ${line}`);
    sink?.('debug', line, `frontend.${topic}`);
}

/**
 * One line that is always written, whatever topics are on: a failure the
 * reader will come asking about. It goes to the backend's log at `warning`,
 * the level a default log keeps, so Preferences → Diagnostics → "View log…"
 * shows it without anyone having known to switch tracing on first -- the
 * "nothing in log" a failed decryption used to leave. The same `key=value`
 * shape as `trace`, and the same rule for the caller: nothing secret in it.
 */
export function report(topic: string, msg: string, detail?: Record<string, unknown>): void {
    const line = format(msg, detail);
    // Not forwarded by console-sink.ts as well: the sink below writes it.
    // eslint-disable-next-line no-console
    unforwarded(() => console.warn(`[${topic}] ${line}`));
    sink?.('warning', line, `frontend.${topic}`);
}

/**
 * One line at `info`, whatever topics are on: a measurement a reader may be
 * asked to send (`anotherim --debug-level info`), cheap enough to write
 * always and dropped by the backend at its default level.
 */
export function inform(topic: string, msg: string, detail?: Record<string, unknown>): void {
    const line = format(msg, detail);
    if (tracing(topic)) {
        // eslint-disable-next-line no-console
        console.debug(`[${topic}] ${line}`);
    }
    sink?.('info', line, `frontend.${topic}`);
}

function format(msg: string, detail?: Record<string, unknown>): string {
    if (!detail) return msg;
    const parts: string[] = [];
    for (const [k, v] of Object.entries(detail)) {
        if (v === undefined) continue;
        parts.push(`${k}=${clip(v)}`);
    }
    return parts.length ? `${msg} ${parts.join(' ')}` : msg;
}

/** A value as one short field: no newlines, no unbounded length. */
function clip(v: unknown, max = 120): string {
    let s: string;
    if (typeof v === 'string') s = v;
    else if (v instanceof Error) s = `${v.name}: ${v.message}`;
    else {
        try {
            s = JSON.stringify(v) ?? String(v);
        } catch {
            s = String(v);
        }
    }
    s = s.replace(/\s+/g, ' ');
    return s.length > max ? `${s.slice(0, max)}...` : s;
}
