/**
 * A long list drawn by the run of rows near the view: a redraw comes with
 * every change in the store, and drawing every row of 2000 chats (and the
 * search's Contacts under them) each time is too slow
 * (tools/perf/bench-lists-webkit.py). Past `WINDOW_FROM` rows only the
 * rows in view are drawn, with `OVERSCAN` more on either side, and the rest
 * stand as the list's padding at their own heights, so the scroller keeps
 * its height and its thumb; a list shorter than that is drawn whole.
 *
 * Heights are each row's own as last drawn, else the run's most common one;
 * a row drawn above the view taller or shorter than it was taken to be
 * moves the scroller by the difference, so what is in view stays put. The
 * drawn run moves in steps of `STEP` rows, so a scroll redraws the list once
 * every `STEP` rows rather than on every frame.
 */

/** Rows from which a list is drawn by its window. */
export const WINDOW_FROM = 200;
/** Rows drawn past either edge of the view. */
export const OVERSCAN = 24;
/** The drawn run's edges move in steps of this many rows. */
export const STEP = 16;
/** A row's height before any has been drawn: the chat list's two lines beside a 40 px picture. */
const GUESS = 52;

export interface WindowSlice<T> {
    rows: T[];
    /** The index of `rows[0]` in the whole list. */
    first: number;
    /** Padding above and below the drawn rows, in px: the rows not drawn. */
    before: number;
    after: number;
    /** Whether the list is drawn by its window at all. */
    windowed: boolean;
}

export class RowWindow {
    /** Heights of rows as last drawn, by key; bounded by the keys of the list as it last was. */
    #heights = new Map<string, number>();
    #guess = GUESS;
    /** The view over the list: its top in the list's own px, and its height. */
    #viewTop = 0;
    #viewHeight = 1000;
    /** What the last slice drew. */
    #keys: string[] = [];
    #prefix: number[] = [0];
    #first = 0;
    #last = 0;
    #windowed = false;
    /** Heights the last slice took for its drawn rows, for the correction once they are measured. */
    #used = new Map<string, number>();

    get windowed(): boolean {
        return this.#windowed;
    }

    /** The run of `rows` to draw now, keyed by `keyOf`. */
    slice<T>(rows: readonly T[], keyOf: (row: T) => string): WindowSlice<T> {
        const n = rows.length;
        if (n < WINDOW_FROM) {
            this.#windowed = false;
            this.#keys = [];
            this.#prefix = [0];
            this.#heights.clear();
            return { rows: rows as T[], first: 0, before: 0, after: 0, windowed: false };
        }
        const keys = rows.map(keyOf);
        const prefix = new Array<number>(n + 1);
        prefix[0] = 0;
        for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + (this.#heights.get(keys[i]!) ?? this.#guess);
        // Heights of rows gone from the list are dropped: the cache is never
        // larger than the list it was measured for.
        if (this.#heights.size > n) {
            const live = new Set(keys);
            for (const k of this.#heights.keys()) if (!live.has(k)) this.#heights.delete(k);
        }
        this.#windowed = true;
        this.#keys = keys;
        this.#prefix = prefix;
        [this.#first, this.#last] = this.#range();
        this.#used.clear();
        for (let i = this.#first; i < this.#last; i++) this.#used.set(keys[i]!, prefix[i + 1]! - prefix[i]!);
        return {
            rows: rows.slice(this.#first, this.#last),
            first: this.#first,
            before: prefix[this.#first]!,
            after: prefix[n]! - prefix[this.#last]!,
            windowed: true,
        };
    }

    /** The drawn run for the view as it now is: snapped to `STEP`, `OVERSCAN` past each edge. */
    #range(): [number, number] {
        const prefix = this.#prefix;
        const n = prefix.length - 1;
        const top = Math.max(0, this.#viewTop);
        const bottom = top + Math.max(this.#viewHeight, 1);
        // The first row whose bottom is below the view's top, and the first whose top is at or past its bottom.
        const seen = lowerBound(prefix, top + 0.5) - 1;
        const past = lowerBound(prefix, bottom);
        const first = Math.max(0, Math.floor((Math.max(0, seen) - OVERSCAN) / STEP) * STEP);
        const last = Math.min(n, Math.ceil((past + OVERSCAN) / STEP) * STEP);
        return [first, Math.max(first, last)];
    }

    /**
     * The view moved or changed size: `scroller` is the list's scroller,
     * `list` the element whose children are the drawn rows. Whether the
     * drawn run must change, for the host to draw again.
     */
    viewChanged(scroller: HTMLElement, list: HTMLElement | null): boolean {
        if (!this.#windowed || !list) return false;
        const offset = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        this.#viewTop = scroller.scrollTop - offset;
        this.#viewHeight = scroller.clientHeight;
        const [first, last] = this.#range();
        return first !== this.#first || last !== this.#last;
    }

    /**
     * After a draw: each drawn row's height, kept by its key (`list`'s
     * element children are the drawn rows in order), and the scroller moved
     * by the error in the heights taken for the rows drawn above the view,
     * so the rows in view do not move. Whether the guess for the rows not
     * drawn changed, which changes the padding: the host draws again then.
     */
    measure(scroller: HTMLElement, list: HTMLElement | null): boolean {
        if (!this.#windowed || !list) return false;
        const rows = list.children;
        let changed = false;
        let shift = 0;
        const offset = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        const viewTop = scroller.scrollTop - offset;
        for (let i = 0; i < rows.length && this.#first + i < this.#last; i++) {
            const el = rows[i] as HTMLElement;
            const key = this.#keys[this.#first + i];
            if (key === undefined) break;
            const h = el.offsetHeight;
            if (!h) continue;
            this.#heights.set(key, h);
            // Above the view as drawn: its bottom, by the heights the slice took, at or over the view's top.
            const used = this.#used.get(key);
            if (used !== undefined && used !== h && this.#prefix[this.#first + i + 1]! <= viewTop) shift += h - used;
            this.#used.set(key, h);
        }
        // The guess for rows never drawn: the commonest height among every
        // row measured so far, not only the ones just drawn. By the drawn
        // ones alone, two runs whose commonest heights differ took turns
        // for ever: the guess moved the padding above, the padding moved
        // the run to the other one, whose commonest height moved the guess
        // back -- the list drawn again every frame. The rows measured only
        // grow, so the guess settles.
        const count = new Map<number, number>();
        for (const h of this.#heights.values()) count.set(h, (count.get(h) ?? 0) + 1);
        let best = 0;
        for (const [h, c] of count) if (c > (count.get(best) ?? 0)) best = h;
        if (best && best !== this.#guess) {
            this.#guess = best;
            changed = true;
        }
        if (shift) scroller.scrollTop += shift;
        return changed;
    }
}

/** The first index whose value is >= `x` in an ascending array (its length when none is). */
function lowerBound(a: readonly number[], x: number): number {
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (a[mid]! < x) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}
