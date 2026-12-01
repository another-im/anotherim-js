/**
 * Scroll bars as Telegram for macOS has them: it forces the system's
 * overlay style on every scroll view (TGUIKit ScrollView, `scrollerStyle =
 * .overlay`, the track left clear), so the bar is a thin, faint thumb that
 * shows while something scrolls and fades a moment after it stops.
 *
 * The look is shared-styles.ts's (thin, no track, the thumb's colour from
 * `--scroll-thumb`); this shows the thumb, setting `--scroll-thumb` on the
 * root (custom properties reach into every shadow root), while the reader
 * scrolls -- a wheel, a scrolling key, a finger, a drag with the button held --
 * and clears it a second after the last. Only the look: nothing scrolls, or
 * is kept, because of it.
 */

/** How long the thumb stays after the last scroll, as the system's overlay bars linger. */
const LINGER_MS = 1000;

/** The thumb while shown: the dim text colour, faint (Telegram's knob is the system's, half see-through). */
const THUMB = 'color-mix(in srgb, var(--text-dim) 40%, transparent)';

const KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

let shown = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function reveal(): void {
    if (!shown) {
        shown = true;
        document.documentElement.style.setProperty('--scroll-thumb', THUMB);
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
        shown = false;
        document.documentElement.style.removeProperty('--scroll-thumb');
    }, LINGER_MS);
}

if (typeof window !== 'undefined') {
    const opts = { capture: true, passive: true } as const;
    window.addEventListener('wheel', reveal, opts);
    window.addEventListener('touchmove', reveal, opts);
    window.addEventListener('keydown', (e) => KEYS.has(e.key) && reveal(), opts);
    // A thumb dragged: the pointer moving with its button held.
    window.addEventListener('pointermove', (e) => e.buttons && reveal(), opts);
}
