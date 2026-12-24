import type { Store } from './store.js';
import { Observable } from './observable.js';
import { t } from '../i18n/index.js';
import { noSuchMessage } from '../protocol/api.js';
import { reasonWords } from './reason.js';
import { maskCodes } from '../log-mask.js';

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
            // A word about a row the store has no more ("no message <id> in
            // <chat>"): moot, the row being gone, and nobody's to act on --
            // the red notice over an unrelated chat said only that (0.9.3).
            if (noSuchMessage(message)) {
                console.debug('anotherim: backend word about a row gone:', message);
                return;
            }
            if (!message) return;
            // The reader is told in their words (issue #250). The backend's own go to the console alone: they may
            // name a call's arguments, and the log is made to be shared (AUD-J B-2). It has a background error's
            // from the backend, redacted, and a method's name from the store.
            console.debug('anotherim: the backend reported:', message);
            // SQLite's or the system's word for a full disk is one the reader can act on.
            const words = /no space left|disk is full/i.test(message) ? t('Not enough free space on the device.') : reasonWords(message);
            this.report(words === message ? t('Something went wrong') : words);
        });
        // A backend that went away stays said until tapped away: nothing
        // will answer again until the page is reloaded.
        const closed = (reason: string) => this.report(t('another.im has stopped working. Restart it. ({reason})', { reason }), true);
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
        this.#message = maskCodes(message);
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
