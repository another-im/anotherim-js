/**
 * What the console (and so the shells' log file, console-sink.ts) may say of
 * a frame from the backend: its shape, never its content. A frame carries
 * message bodies, names and addresses, and the log is a file made to be
 * shared (AUD-J B-2). The frame's kind and its token or module and name,
 * when they are short words, and how long it is.
 */
const WORD = /^<?[A-Za-z][A-Za-z0-9_.-]{0,31}>?$/;

export function frameShape(frame: unknown): string {
    if (typeof frame === 'string') return `a text of ${frame.length} characters`;
    if (!Array.isArray(frame)) return frame === null ? 'null' : typeof frame === 'object' || typeof frame === 'undefined' ? `an ${typeof frame}` : `a ${typeof frame}`;
    const head = frame
        .slice(0, 3)
        .map((x) => (typeof x === 'number' && Number.isSafeInteger(x) ? String(x) : typeof x === 'string' && WORD.test(x) ? x : '…'));
    return `[${head.join(', ')}${frame.length > 3 ? ', …' : ''}] of ${frame.length} items`;
}
