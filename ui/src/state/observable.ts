import { BackendError } from '../protocol/backend.js';
import { t } from '../i18n/index.js';

/**
 * The smallest "tell me when you change" a feature controller needs: views
 * subscribe in `connectedCallback`, drop it in `disconnectedCallback`, and
 * read the controller's getters when told. A listener that throws is
 * reported and does not stop the others.
 */
export class Observable {
    #listeners = new Set<() => void>();

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    protected changed(): void {
        for (const fn of [...this.#listeners]) {
            try {
                fn();
            } catch (err) {
                console.error('anotherim: a listener threw', err);
            }
        }
    }
}

/**
 * A failure in the words the backend used, for a status line. The Qt client
 * shows the reply's error text as it came; a `BackendError` carries it behind
 * "module.method: ", which is for the console and not for the reader.
 */
export function errorText(err: unknown): string {
    let text: string;
    if (err instanceof BackendError) {
        const prefix = `${err.module}.${err.method}: `;
        text = err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
    } else text = err instanceof Error ? err.message : String(err);
    // libtacky's and protocol/http.ts's word for a request offline mode held (state/offline.ts).
    return text === 'offline' ? t('Offline mode is on.') : text;
}
