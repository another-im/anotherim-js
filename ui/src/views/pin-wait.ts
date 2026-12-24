import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { t } from '../i18n/index.js';
import type { StorageControl } from '../state/storage.js';
import { duration } from './format.js';

/**
 * The wait after wrong PINs as a line that counts down, its host drawn
 * again each second. Always the phone's own word (`pinState().wait`), never
 * the page's, so a reload or a changed clock shortens nothing.
 */
export class PinWait implements ReactiveController {
    #host: ReactiveControllerHost;
    #timer: ReturnType<typeof setTimeout> | undefined;

    constructor(host: ReactiveControllerHost) {
        this.#host = host;
        host.addController(this);
    }

    hostDisconnected(): void {
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }

    /** "Try again in 4:59", or '' when a PIN may be tried now. */
    line(c: StorageControl): string {
        const { wait } = c.pinState;
        if (!(wait > 0)) return '';
        this.#timer ??= setTimeout(() => {
            this.#timer = undefined;
            this.#host.requestUpdate();
        }, Math.min(1000, wait));
        return t('Try again in {time}', { time: duration(Math.ceil(wait / 1000) * 1000) });
    }
}
