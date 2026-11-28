/**
 * Which pictures are on screen, told by the rows that draw them
 * (`views/message-row.ts`) to whoever orders the fetches
 * (`Attachments.inView`, wired by the store): a picture the reader is
 * looking at is fetched before the rest of the page.
 *
 * Each picture's box still waiting for its bytes is watched. An
 * IntersectionObserver says when one comes into view (Chromium; WebKitGTK
 * here never called it back), and `mediaOnScreen` measures them all when
 * the fetches are about to be ordered, which needs no observer at all.
 */
type Listener = (url: string) => void;

let listener: Listener | null = null;
let drawn: (() => void) | null = null;
let observer: IntersectionObserver | null = null;
const watched = new Map<Element, string>();

/**
 * Who hears that a picture is on screen (the store's `Attachments`), and
 * that a row has drawn a picture's box to measure; null for nobody.
 */
export function onMediaInView(fn: Listener | null, onDrawn: (() => void) | null = null): void {
    listener = fn;
    drawn = onDrawn;
}

function seen(entries: IntersectionObserverEntry[]): void {
    for (const e of entries) {
        if (!e.isIntersecting) continue;
        const url = watched.get(e.target);
        if (url) listener?.(url);
    }
}

/** Watch `el`, the box of the picture behind `url`, while it waits for its bytes. */
export function watchMediaInView(el: Element, url: string): void {
    if (!url || watched.get(el) === url) return;
    const first = watched.size === 0;
    watched.set(el, url);
    if (first) queueMicrotask(() => drawn?.());
    if (typeof IntersectionObserver === 'undefined') return;
    observer ??= new IntersectionObserver(seen);
    observer.observe(el);
}

/** Stop watching `el` (its picture is drawn, or its row went). */
export function unwatchMediaInView(el: Element): void {
    if (!watched.delete(el)) return;
    observer?.unobserve(el);
}

/**
 * The urls of the watched pictures whose box is on screen now: inside the
 * window and every box that clips it; null while no row has drawn a box to
 * measure yet (the rows asking are still being drawn).
 */
export function mediaOnScreen(): string[] | null {
    if (typeof window === 'undefined') return [];
    if (!watched.size) return null;
    const out: string[] = [];
    for (const [el, url] of watched) {
        if (!el.isConnected) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        let top = Math.max(r.top, 0);
        let bottom = Math.min(r.bottom, window.innerHeight);
        // Up through the boxes that clip it (the chat's scroller), across shadow roots.
        for (let p = parentOf(el); p && bottom > top; p = parentOf(p)) {
            const oy = getComputedStyle(p).overflowY;
            if (oy === 'visible') continue;
            const c = p.getBoundingClientRect();
            top = Math.max(top, c.top);
            bottom = Math.min(bottom, c.bottom);
        }
        // A sliver at the scroller's edge is not a picture the reader sees.
        if (bottom - top >= Math.min(24, r.height)) out.push(url);
    }
    return out;
}

function parentOf(el: Element): Element | null {
    return el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null);
}
