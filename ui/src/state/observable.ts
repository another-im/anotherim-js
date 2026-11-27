import { BackendError } from '../protocol/backend.js';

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

    /** Whether anyone is listening. */
    protected get watched(): boolean {
        return this.#listeners.size > 0;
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
 * A controller whose whole state is one immutable object: views read
 * `state`, subscribe for each new one, and the controller `patch`es it.
 * A listener that throws is reported and does not stop the others.
 */
export class Stateful<S extends object> {
    #state: S;
    #listeners = new Set<(s: S) => void>();

    constructor(init: S) {
        this.#state = init;
    }

    get state(): S {
        return this.#state;
    }

    subscribe(fn: (s: S) => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    /** Merges `part` into the state and tells every listener; the new state. */
    protected patch(part: Partial<S>): S {
        this.#state = { ...this.#state, ...part };
        for (const fn of [...this.#listeners]) {
            try {
                fn(this.#state);
            } catch (err) {
                console.error('anotherim: a listener threw', err);
            }
        }
        return this.#state;
    }

    /** Forgets every listener (the controller is done). */
    protected dropListeners(): void {
        this.#listeners.clear();
    }
}

/** A module's own "tell me when you change": `on` subscribes, `emit` tells everyone (as Observable does). */
export interface Signal {
    on(fn: () => void): () => void;
    emit(): void;
}

class Emitter extends Observable {
    emit(): void {
        this.changed();
    }
}

export function signal(): Signal {
    const e = new Emitter();
    return { on: (fn) => e.subscribe(fn), emit: () => e.emit() };
}

/**
 * A failure in the words the backend used, for a status line. The Qt client
 * shows the reply's error text as it came; a `BackendError` carries it behind
 * "module.method: ", which is for the console and not for the reader.
 */
export function errorText(err: unknown): string {
    if (err instanceof BackendError) {
        const prefix = `${err.module}.${err.method}: `;
        return err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message;
    }
    return err instanceof Error ? err.message : String(err);
}
