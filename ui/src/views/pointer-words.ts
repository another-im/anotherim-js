/**
 * Whether a hint should speak of a finger ("tap", "hold") rather than a
 * mouse ("click", "right-click"): a touch screen with no fine pointer
 * beside it. A desktop with a touch screen and a mouse gets the mouse's
 * words, as its right click is what a hold does there (issue #220).
 */
export function touchWords(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
}
