/**
 * The start's own timeline, for measuring it (tools/perf/startup-webkit.py):
 * when the page's script ran, when the language pack and the views were in,
 * when the shell was first drawn, the store open, the chat list drawn and the
 * first chat opened drawn -- `performance.mark`s named `aim:<step>`, and one
 * line with all of them once the list is drawn and again once a chat is.
 *
 * Off unless asked, so a start that is not being measured does none of it:
 * the dev server, `?trace=start` in a browser, or the desktop shell started
 * with `ANOTHERIM_TRACE_START=1`, which puts its own start time in the page
 * (`__ANOTHERIM_TRACE_START__`, epoch milliseconds, src-tauri/src/app.rs) so
 * the line counts from the process's start rather than the page's, and says
 * its own steps on stderr beside it.
 */

import type { InboundFrame, OutboundFrame } from './protocol/frames.js';
import type { Transport } from './protocol/transport.js';

type Sink = (line: string) => void;

const shellStart = (globalThis as { __ANOTHERIM_TRACE_START__?: unknown }).__ANOTHERIM_TRACE_START__;

/** Whether the start is being measured: see the header. */
export const tracingStart: boolean =
    typeof shellStart === 'number' ||
    import.meta.env.DEV ||
    (typeof location !== 'undefined' && (new URLSearchParams(location.search).get('trace') ?? '').split(',').includes('start'));

const PREFIX = 'aim:';
let sink: Sink | null = null;
const said = new Set<string>();

/** One step of the start, once. */
export function startMark(step: string): void {
    if (!tracingStart || said.has(step)) return;
    said.add(step);
    performance.mark(PREFIX + step);
}

/** Where the line goes besides the console: the backend's log, in the shells (boot.ts). */
export function startSink(s: Sink): void {
    sink = s;
}

/**
 * The marks so far as `step=ms` pairs, counted from the shell's start where
 * it said one, else from the page's navigation.
 */
export function startLine(): string {
    const origin = typeof shellStart === 'number' ? shellStart : performance.timeOrigin;
    const shift = performance.timeOrigin - origin;
    const parts = [`page=${Math.round(shift)}`];
    for (const m of performance.getEntriesByType('mark')) {
        if (m.name.startsWith(PREFIX)) parts.push(`${m.name.slice(PREFIX.length)}=${Math.round(m.startTime + shift)}`);
    }
    return parts.join(' ');
}

/** The requests sent so far: `module.method`, when sent, when answered (page milliseconds, -1 unanswered). */
const requests = new Map<number, [string, number, number]>();

/**
 * Note every request the transport carries and its answer, for the line
 * (`requests=`): what the start waited for, and in what order.
 */
export function traceRequests(transport: Transport): void {
    if (!tracingStart) return;
    const send = transport.send.bind(transport);
    transport.send = (frame: OutboundFrame) => {
        if (frame.length === 4) requests.set(frame[3], [`${frame[0]}.${frame[1]}`, performance.now(), -1]);
        send(frame);
    };
    const start = transport.start.bind(transport);
    transport.start = (onFrame, onClosed) =>
        start((frame: InboundFrame) => {
            if (frame[0] === 'result' || frame[0] === 'error') {
                const r = requests.get(frame[1]);
                if (r && r[2] < 0) r[2] = performance.now();
            }
            onFrame(frame);
        }, onClosed);
}

function requestLine(before: number): string {
    const shift = performance.timeOrigin - (typeof shellStart === 'number' ? shellStart : performance.timeOrigin);
    const rows = [...requests.values()].filter(([, at]) => at <= before);
    const waited = rows.map(([name, at, done]) => `${name}@${Math.round(at + shift)}+${done < 0 ? '?' : Math.round(done - at)}`);
    return `n=${rows.length} ${waited.join(' ')}`;
}

function say(): void {
    const line = `start: ${startLine()}`;
    // eslint-disable-next-line no-console
    console.info(line);
    sink?.(line);
    const asked = `start requests: ${requestLine(performance.now())}`;
    (globalThis as { __aimStartRequests?: string }).__aimStartRequests = asked;
    // eslint-disable-next-line no-console
    console.info(asked);
    sink?.(asked);
}

/** What the watch below reads off the page and the store. */
export interface StartProbe {
    /** The store is open: not behind the storage gate. */
    open(): boolean;
    /** Rows of the chat list in the document. */
    listRows(): number;
    /** A chat is on screen, and rows of its messages in the document. */
    chatRows(): number;
    /** The storage gate's status; a phone's start goes `locked`, `call`, `unlocked`. */
    storage?(): string;
    /** Some account's session is up. */
    connected?(): boolean;
}

/** The storage statuses a start passes through, marked as `storage-<status>`. */
const GATE = new Set(['locked', 'call', 'unlocked']);

/**
 * Mark the drawn steps -- `paint` (the shell's first frame), the storage
 * gate's statuses, `open`, `list`, `connected` and `chat` -- in the first
 * animation frame they are in the document, which is the frame that shows
 * them. A frame at a time until a chat is drawn, or the list is and the
 * account has caught up (`startSynced`), for two minutes at the most: a
 * phone's start waits on a fingerprint and a network.
 */
export function watchStart(probe: StartProbe): void {
    if (!tracingStart) return;
    const until = performance.now() + 120_000;
    let listed = false;
    const frame = (): void => {
        startMark('paint');
        const status = probe.storage?.() ?? '';
        if (GATE.has(status)) startMark(`storage-${status}`);
        if (probe.open() && !said.has('open')) {
            startMark('open');
            say();
        }
        if (!listed && probe.listRows() > 0) {
            listed = true;
            startMark('list');
            say();
        }
        if (probe.connected?.() && !said.has('connected')) {
            startMark('connected');
            say();
        }
        if (probe.chatRows() > 0) {
            startMark('chat');
            say();
            return;
        }
        if (listed && said.has('synced')) return;
        if (performance.now() < until) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
}

/** An account's catch-up is done (its `<CatchupDone>`): marked and said, once. */
export function startSynced(): void {
    if (!tracingStart || said.has('synced')) return;
    startMark('synced');
    say();
}
