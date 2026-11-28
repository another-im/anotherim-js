/**
 * When each stage of a picture's first load happened, per url: the row
 * asking (`want`), the store's kept thumbnail asked and answered, the
 * cache read, the download, the decryption, the wait for a decode slot,
 * the decode, the transfer `done`, and the row's <img> painted.
 *
 * Kept for the last `KEEP` urls only, a few numbers each, so it costs
 * nothing worth switching off. Read by the rig's timing script
 * (tools/perf/first-picture) through `Store.mediaTimings`, and written to
 * the log as one line per picture painted, at `info` (`anotherim
 * --debug-level info`), so a user's own slow chat can be captured without
 * a build of ours.
 */
import { inform, trace, tracing } from '../trace.js';

export type MediaStage =
    | 'want'
    | 'kept-ask'
    | 'kept-answer'
    | 'cache-read'
    | 'download-start'
    | 'download-done'
    | 'decrypt-done'
    | 'decode-wait'
    | 'decode-start'
    | 'decode-done'
    | 'preview'
    | 'done'
    | 'paint';

export interface MediaTiming {
    url: string;
    /** Stage -> ms (performance.now()) of its first time. */
    at: Partial<Record<MediaStage, number>>;
    /** Bytes as fetched, when known. */
    bytes?: number;
    /** How it ended: 'kept' (store thumbnail), 'cache', 'download', 'memory'. */
    via?: string;
    /** Its `painted` line is written. */
    told?: boolean;
}

const KEEP = 400;
const timings = new Map<string, MediaTiming>();

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Stage `stage` of `url` happened now (only its first time counts). */
export function markMedia(url: string, stage: MediaStage, extra: { bytes?: number; via?: string } = {}): void {
    if (!url) return;
    let t = timings.get(url);
    if (!t) {
        if (stage !== 'want') return; // a url this run never asked for
        t = { url, at: {} };
        timings.set(url, t);
        if (timings.size > KEEP) timings.delete(timings.keys().next().value as string);
    }
    if (t.at[stage] === undefined) t.at[stage] = now();
    if (extra.bytes !== undefined) t.bytes = extra.bytes;
    if (extra.via !== undefined && t.via === undefined) t.via = extra.via;
    // One line per picture when it is first painted, at `info` (so a log
    // at `--debug-level info` holds them, and a default one drops them);
    // its `done` under the `media` trace only. A picture drawn from memory
    // says nothing: there was nothing to time.
    if (stage === 'paint' ? t.via !== 'memory' && !t.told : stage === 'done' && tracing('media')) {
        if (stage === 'paint') t.told = true;
        const w = t.at.want ?? 0;
        const rel: Record<string, unknown> = { pic: shortUrl(url), via: t.via, bytes: t.bytes, at: Math.round(w) };
        for (const [k, v] of Object.entries(t.at)) if (k !== 'want' && v !== undefined) rel[k] = Math.round(v - w);
        if (stage === 'paint') inform('media', 'timing: painted', rel);
        else trace('media', 'timing: done', rel);
    }
}

/** A copy of what is kept, oldest first. */
export function mediaTimings(): MediaTiming[] {
    return [...timings.values()].map((t) => ({ ...t, at: { ...t.at } }));
}

/** Forget everything (a test, or the rig between scenarios). */
export function clearMediaTimings(): void {
    timings.clear();
}

/** A short tag for the url, the same for one picture all run long: no name, host or key in a log a reader may send. */
function shortUrl(url: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, '0');
}
