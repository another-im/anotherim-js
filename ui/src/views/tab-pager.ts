/**
 * The chat list's tab swipe as a pager (the user, 2026-11-21: "swipe in
 * android is missing animation … when you swipe groups in Telegram it is
 * animation like you really swiping it on screen"): while the finger
 * drags, the list follows it and the next tab's page slides in beside it
 * from the side the finger left; let go, both glide on to the new page or
 * back to the old one, Android's ViewPager's and Telegram's way.
 *
 * Only transforms are written, once a frame (`requestAnimationFrame`), so
 * nothing is laid out again while it moves, at 60 Hz or 120; the glide is
 * timed by the frames' clock, not counted in frames, and starts at the
 * finger's own speed (an ease out whose first slope is the fling's). The
 * gesture is row-swipe.ts's; the pages, and what landing means, are the
 * list's (chat-list.ts).
 */

/** A glide never takes less than this, nor more ... */
export const GLIDE_MIN_MS = 120;
/** ... than this (a whole width at rest). */
export const GLIDE_MAX_MS = 280;

/** The ease out (cubic): fast at first, settling softly; its slope at 0 is 3. */
export function easeOut(t: number): number {
    const u = 1 - Math.min(1, Math.max(0, t));
    return 1 - u * u * u;
}

/**
 * How long a glide over `remaining` px of a page `width` wide takes, let go
 * moving `speed` px/ms its way (0 or less: at rest): its share of the full
 * glide, shorter when flung so the page goes on at the finger's speed.
 */
export function glideMs(remaining: number, width: number, speed: number): number {
    if (!(remaining > 0)) return 0;
    let ms = GLIDE_MAX_MS * Math.min(1, width > 0 ? remaining / width + 0.25 : 1);
    if (speed > 0) ms = Math.min(ms, (3 * remaining) / speed);
    return Math.round(Math.min(GLIDE_MAX_MS, Math.max(GLIDE_MIN_MS, ms)));
}

/**
 * Where the two pages are drawn with the drag `offset` px forward on a page
 * `width` wide, the finger going `way` (1 rightward, -1 leftward): the list
 * moved the finger's way, the other tab's page a width behind it, coming in.
 */
export function pageShift(offset: number, width: number, way: 1 | -1): { page: number; peek: number } {
    return { page: way * offset, peek: way * (offset - width) };
}

export interface TabPagerHost {
    /** The list's page and the next tab's (null until drawn). */
    page(): HTMLElement | null;
    peek(): HTMLElement | null;
    /** The glide is over, the pages back in place: on to the next tab, or not. */
    landed(next: boolean): void;
}

interface Glide {
    from: number;
    to: number;
    ms: number;
    start: number;
    next: boolean;
}

export class TabPager {
    #on = false;
    #width = 0;
    #offset = 0;
    #way: 1 | -1 = 1;
    #frame = 0;
    #glide: Glide | null = null;

    constructor(private readonly host: TabPagerHost) {}

    /** A drag or its glide is going on. */
    get busy(): boolean {
        return this.#on;
    }

    /** A drag began on a page `width` wide, going `way` (1 rightward, -1 leftward); a glide still going lands first. */
    start(width: number, way: 1 | -1 = 1) {
        this.land();
        this.#on = true;
        this.#way = way;
        this.#width = width;
        this.#offset = 0;
        this.#glide = null;
        this.#schedule();
    }

    /** The finger is `offset` px forward. */
    follow(offset: number) {
        if (!this.#on || this.#glide) return;
        this.#offset = Math.min(this.#width, Math.max(0, offset));
        this.#schedule();
    }

    /** Let go: glide on to the next page, or back, going at `velocity` px/ms forward. */
    release(next: boolean, velocity: number) {
        if (!this.#on) return;
        const to = next ? this.#width : 0;
        const ms = glideMs(Math.abs(to - this.#offset), this.#width, next ? velocity : -velocity);
        if (!ms) {
            this.#finish(next);
            return;
        }
        this.#glide = { from: this.#offset, to, ms, start: -1, next };
        this.#schedule();
    }

    /** Whatever is going on ends now, where it was going (a new drag, the list gone). */
    land() {
        if (!this.#on) return;
        const g = this.#glide;
        this.#finish(g ? g.next : false);
    }

    #schedule() {
        if (this.#frame || typeof requestAnimationFrame !== 'function') {
            if (typeof requestAnimationFrame !== 'function') this.#draw(0);
            return;
        }
        this.#frame = requestAnimationFrame((now) => {
            this.#frame = 0;
            this.#draw(now);
        });
    }

    #draw(now: number) {
        if (!this.#on) return;
        const g = this.#glide;
        if (g) {
            if (g.start < 0) g.start = now;
            const t = g.ms > 0 ? (now - g.start) / g.ms : 1;
            if (t >= 1) {
                this.#finish(g.next);
                return;
            }
            this.#offset = g.from + (g.to - g.from) * easeOut(t);
        }
        this.#paint();
        if (g) this.#schedule();
    }

    #paint() {
        const page = this.host.page();
        const peek = this.host.peek();
        const at = pageShift(this.#offset, this.#width, this.#way);
        if (page) {
            page.style.willChange = 'transform';
            page.style.transform = `translate3d(${at.page}px, 0, 0)`;
        }
        if (peek) {
            peek.style.willChange = 'transform';
            peek.style.transform = `translate3d(${at.peek}px, 0, 0)`;
        }
    }

    #finish(next: boolean) {
        if (this.#frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.#frame);
        this.#frame = 0;
        this.#on = false;
        this.#glide = null;
        this.#offset = 0;
        for (const el of [this.host.page(), this.host.peek()]) {
            if (!el) continue;
            el.style.transform = '';
            el.style.willChange = '';
        }
        this.host.landed(next);
    }
}
