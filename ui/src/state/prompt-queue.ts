/**
 * Questions shown one at a time: `pending` heads the queue. A question
 * offered again (`same`) replaces the waiting one, in its place or, with
 * `requeue`, at the end.
 */
export class PromptQueue<T> {
    #items: T[] = [];
    readonly #same: (a: T, b: T) => boolean;
    readonly #requeue: boolean;

    constructor(same: (a: T, b: T) => boolean, opts: { requeue?: boolean } = {}) {
        this.#same = same;
        this.#requeue = opts.requeue ?? false;
    }

    get pending(): T | null {
        return this.#items[0] ?? null;
    }

    get waiting(): number {
        return this.#items.length;
    }

    offer(item: T): void {
        const at = this.#items.findIndex((q) => this.#same(q, item));
        if (at >= 0 && !this.#requeue) {
            this.#items[at] = item;
            return;
        }
        if (at >= 0) this.#items.splice(at, 1);
        this.#items.push(item);
    }

    /** The first question `which` names, waiting or shown, or null. */
    find(which: (q: T) => boolean): T | null {
        return this.#items.find(which) ?? null;
    }

    /** Takes out every question `gone` names; whether there was one. */
    drop(gone: (q: T) => boolean): boolean {
        const before = this.#items.length;
        this.#items = this.#items.filter((q) => !gone(q));
        return this.#items.length !== before;
    }

    shift(): void {
        this.#items.shift();
    }
}
