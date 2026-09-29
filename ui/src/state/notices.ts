import type { Store } from './store.js';
import { Observable } from './observable.js';
import { t } from '../i18n/index.js';

/** How long an advisory notice stands, as `BackendNotice.qml`'s timer. */
export const NOTICE_MS = 6000;

/**
 * Failures the backend reports with nothing to answer: events on module
 * `error` (`{message}`), from a timer, a socket handler, the stanza loop.
 * Every feature filters on its own module, so without this they land
 * nowhere at all (`AppController::onEvent`). Advisory: the latest one shows
 * for six seconds, or until tapped away.
 */
export class BackendNotices extends Observable {
    #message = '';
    #timer: ReturnType<typeof setTimeout> | undefined;

    constructor(store: Store) {
        super();
        store.backend.on('error', null, (args) => {
            const message = typeof args.message === 'string' ? args.message : '';
            if (message) this.report(message);
        });
        // A backend that went away stays said until tapped away: nothing
        // will answer again until the page is reloaded (review 2026-09-29, M8).
        const closed = (reason: string) => this.report(t('The backend stopped: {reason}', { reason }), true);
        store.backend.onClosed(closed);
        const already = store.backend.closedReason;
        if (already !== null) closed(already);
    }

    get message(): string {
        return this.#message;
    }

    /** Show `message`; for `NOTICE_MS`, or until dismissed when `sticky`. */
    report(message: string, sticky = false): void {
        clearTimeout(this.#timer);
        this.#message = message;
        this.#timer = sticky ? undefined : setTimeout(() => this.dismiss(), NOTICE_MS);
        this.changed();
    }

    dismiss(): void {
        clearTimeout(this.#timer);
        if (!this.#message) return;
        this.#message = '';
        this.changed();
    }
}

export function backendNotices(store: Store): BackendNotices {
    return store.feature('notices', (s) => new BackendNotices(s));
}
