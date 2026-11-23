import { Observable } from './observable.js';
import type { Store } from './store.js';

/** Profile covers (stub until the libtacky API is settled). */
export class Covers extends Observable {
    constructor(_store: Store) {
        super();
    }

    /** The cover of `jid` as seen from `acc`, as a URL; '' while there is none. */
    url(_acc: string, _jid: string): string {
        return '';
    }
}

export function covers(store: Store): Covers {
    return store.feature('covers', (s) => new Covers(s));
}
