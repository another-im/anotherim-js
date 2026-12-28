/**
 * Scroll bars as Telegram for macOS has them: it forces the system's
 * overlay style on every scroll view (TGUIKit ScrollView, `scrollerStyle =
 * .overlay`, the track left clear), so the bar is a thin, faint thumb that
 * shows while something scrolls and fades a moment after it stops.
 *
 * The look is shared-styles.ts's (thin, no track, the thumb clear); this
 * shows the thumb of the one view being scrolled -- by a wheel, a scrolling
 * key, a finger, a drag with the button held -- with an inline
 * `scrollbar-color` on that element alone, and clears it a second after
 * the last. Not a custom property on the root: every element of every
 * shadow root would be styled again at each start and stop (WebKitGTK
 * took ~38 ms for a chat on the mock, the element alone ~2 ms). Only the
 * look: nothing scrolls, or is kept, because of it.
 *
 * WebKitGTK draws the overlay bars last of all in the page, over whatever
 * covers the view they belong to, and an outline round the thumb whatever
 * its colour is: the chat's bar showed over a sheet that fills the window
 * whenever the chat behind it scrolled or grew (issue #327; seen where the
 * page is drawn without layers of its own, as with no GPU). What lies
 * behind a layer (modal-layer.ts) has none there (`hideBars`).
 */

import { webKitGtk } from './no-zoom.js';

/** How long the thumb stays after the last scroll, as the system's overlay bars linger. */
export const LINGER_MS = 1000;

/** The thumb while shown: the dim text colour, faint (Telegram's knob is the system's, half see-through), no track. */
export const THUMB = 'color-mix(in srgb, var(--text-dim) 40%, transparent) transparent';

const KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

type Axis = 'y' | 'x' | 'any';

const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
let last: { target: EventTarget | null; axis: Axis; el: HTMLElement | null } = { target: null, axis: 'any', el: null };

/**
 * `el` lies behind a layer, or no more: no scroll bar in it meanwhile. On
 * WebKitGTK alone, where the bar takes no room of the view: a classic bar
 * gone would lay the chat out anew. Set where `inert` is, which styles the
 * same elements again anyway.
 */
export function hideBars(el: HTMLElement, hidden: boolean): void {
    if (!hidden) el.style.removeProperty('--scrollbars');
    else if (webKitGtk(navigator.userAgent)) el.style.setProperty('--scrollbars', 'none');
}

function scrolls(el: HTMLElement, axis: Axis): boolean {
    const y = axis !== 'x' && el.scrollHeight > el.clientHeight + 1;
    const x = axis !== 'y' && el.scrollWidth > el.clientWidth + 1;
    if (!y && !x) return false;
    const s = getComputedStyle(el);
    return (y && /auto|scroll/.test(s.overflowY)) || (x && /auto|scroll/.test(s.overflowX));
}

/** The nearest element on the event's way, through the shadow roots, that scrolls along `axis`; the last one found while the target stays. */
export function scrollerOf(e: Event, axis: Axis): HTMLElement | null {
    const path = e.composedPath();
    const target = path[0] ?? null;
    if (target === last.target && axis === last.axis && last.el?.isConnected) return last.el;
    const el = (path.find((n) => n instanceof HTMLElement && scrolls(n, axis)) as HTMLElement | undefined) ?? null;
    last = { target, axis, el };
    return el;
}

function reveal(e: Event, axis: Axis): void {
    const el = scrollerOf(e, axis);
    if (!el) return;
    const t = timers.get(el);
    if (t === undefined) el.style.setProperty('scrollbar-color', THUMB);
    else clearTimeout(t);
    timers.set(
        el,
        setTimeout(() => {
            timers.delete(el);
            el.style.removeProperty('scrollbar-color');
        }, LINGER_MS),
    );
}

if (typeof window !== 'undefined') {
    const opts = { capture: true, passive: true } as const;
    window.addEventListener('wheel', (e) => reveal(e, Math.abs(e.deltaX) > Math.abs(e.deltaY) ? 'x' : 'y'), opts);
    window.addEventListener('touchmove', (e) => reveal(e, 'any'), opts);
    window.addEventListener('keydown', (e) => KEYS.has(e.key) && reveal(e, 'y'), opts);
    // A thumb dragged: the pointer moving with its button held.
    window.addEventListener('pointermove', (e) => e.buttons && reveal(e, 'any'), opts);
}
