import { BackendError } from '../protocol/backend.js';

/**
 * The words to show for a failed request: the backend's own, without what
 * is put in front of them for the console -- the `module.method:` of a
 * `BackendError`, and the backend's own echo of the method's name after it
 * (`calls.start: start: calls are unavailable`). A prefix stays when nothing
 * would be left after it. An XMPP condition in front (`not-allowed: ...`)
 * stays: callers tell a refusal's kind by it. The Qt sheets show the error
 * reply's text, and so do these.
 */
export function reason(err: unknown): string {
    if (!(err instanceof BackendError)) return err instanceof Error ? err.message : String(err);
    let text = err.message;
    for (const prefix of [`${err.module}.${err.method}: `, `${err.method}: `]) {
        if (text.startsWith(prefix) && text.length > prefix.length) text = text.slice(prefix.length);
    }
    return text;
}
