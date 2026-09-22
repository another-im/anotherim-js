import { BackendError } from '../protocol/backend.js';

/**
 * The words to show for a failed request: the backend's own, without the
 * `module.method:` a `BackendError` puts in front for the console. The Qt
 * sheets show the error reply's text as it came, and so do these.
 */
export function reason(err: unknown): string {
    if (err instanceof BackendError) {
        const prefix = `${err.module}.${err.method}: `;
        return err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
    }
    return err instanceof Error ? err.message : String(err);
}
