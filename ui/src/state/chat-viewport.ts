/**
 * Where the reader was in the open chat, carried over the page's reload at
 * the phone's lock (state/device-lock.ts `keepLockChat`): the row at the
 * top of the viewport and how far below the top it sat. The unlock
 * reopened the chat at its newest messages, so a reader up in what had
 * just arrived was thrown to the end at every lock (tester og9jcr2gy,
 * 2026-11-18: "I lock the phone; I unlock it — and I'm thrown to the
 * latest messages of the chat"). A reader at the bottom keeps nothing:
 * the chat opens at its newest messages as before.
 *
 * The chat view on the page answers `readViewport` (`provideViewport`);
 * the reloaded page hands the kept place over with `restoreViewport`
 * before it opens the chat again, and the view takes it as it opens that
 * chat (`takeViewport`), once.
 */

/** A row's key, its stamp (for the archive's jump when the newest page lacks it), and its distance below the viewport's top. */
export interface Viewport {
    key: string;
    ts: number;
    offset: number;
}

interface Kept {
    acc: string;
    jid: string;
    view: Viewport;
    at: number;
}

/** How long a handed-over place waits for its chat to open: the reopen follows the store's open within moments. */
const KEEP_MS = 60_000;

let probe: (() => { acc: string; jid: string; view: Viewport | null } | null) | null = null;
let pending: Kept | null = null;

/** The chat view's answer to "where is the reader"; the returned function lets go. */
export function provideViewport(fn: () => { acc: string; jid: string; view: Viewport | null } | null): () => void {
    probe = fn;
    return () => {
        if (probe === fn) probe = null;
    };
}

/** Where the reader is in `jid`'s chat; null at the bottom, or for a chat not on screen. */
export function readViewport(acc: string, jid: string): Viewport | null {
    let now: ReturnType<NonNullable<typeof probe>> = null;
    try {
        now = probe?.() ?? null;
    } catch {
        return null;
    }
    if (!now || !now.view || now.jid !== jid || (acc && now.acc && now.acc !== acc)) return null;
    return now.view;
}

/** Whether a kept place is well formed, as read back from sessionStorage. */
export function isViewport(v: unknown): v is Viewport {
    if (!v || typeof v !== 'object') return false;
    const o = v as Record<string, unknown>;
    return typeof o.key === 'string' && !!o.key && typeof o.ts === 'number' && typeof o.offset === 'number' && Number.isFinite(o.offset);
}

/** The place the chat `jid` is to open at, the next time it opens. */
export function restoreViewport(acc: string, jid: string, view: Viewport): void {
    pending = { acc, jid, view, at: Date.now() };
}

/**
 * The place kept for the chat being opened, taken once. Any chat opened
 * takes it: a place kept for one chat is no longer the reader's once
 * another opened first (a notice tapped meanwhile).
 */
export function takeViewport(acc: string, jid: string): Viewport | null {
    const kept = pending;
    pending = null;
    if (!kept || Date.now() - kept.at > KEEP_MS) return null;
    if (kept.jid !== jid) return null;
    // A notice's account is written lower case (push/notice.ts).
    if (kept.acc && acc && kept.acc.toLowerCase() !== acc.toLowerCase()) return null;
    return kept.view;
}
