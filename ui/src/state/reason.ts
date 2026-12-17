/**
 * One prefix the reader has no use for: a lower-case word with no spaces
 * and a colon -- the `module.method:` a `BackendError` puts in front for the
 * console, the backend's own `start:`, an XMPP condition (`not-allowed:`).
 */
const PREFIX = /^[a-z][a-z0-9_.-]*: /;

/**
 * The words to show for a failed request: the backend's own, without the
 * prefixes in front of them (`calls.start: start: not-allowed: ...`). A
 * prefix stays when nothing would be left after it, so a bare condition is
 * still said. The Qt sheets show the error reply's text, and so do these.
 */
export function reason(err: unknown): string {
    let text = err instanceof Error ? err.message : String(err);
    for (let m = PREFIX.exec(text); m && text.length > m[0].length; m = PREFIX.exec(text)) {
        text = text.slice(m[0].length);
    }
    return text;
}
