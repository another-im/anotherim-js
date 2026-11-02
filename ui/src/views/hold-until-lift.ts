/**
 * The finger whose long press just opened a menu is still down, and the
 * menu opened where it rests (the tester, 0.7.17: "a long press on a
 * message brings up the reactions, but they vanish abruptly"). Until it
 * lifts, two things the engine still makes of that same touch would land on
 * the menu: its own long press at the system's touch-and-hold delay, a
 * contextmenu hit-tested under the finger, on which the menu's scrim closes
 * it; and, when the hold was shorter than that delay, the tap the engine
 * makes of the release, whose click picks the menu entry under the finger.
 * So the contextmenu is swallowed before anything sees it, and the
 * touchend is cancelled, which takes the tap's mouse events and click with
 * it. Over once the finger is up: the contextmenu at its pointerup, the
 * touchend at itself (it comes right after the pointerup), and whatever is
 * left at the next press, so an engine that sends no touch events (or a
 * lost touchend) leaves no tap of a later touch cancelled.
 *
 * `held` is the element the finger went down on when the menu that opened
 * takes it out of the page (a menu item whose own menu is drawn in its
 * menu's place, overlays.ts): touch events keep going to it, and from a
 * node out of the page they never reach the window, so they are heard on
 * it as well.
 */
export function holdUntilLift(held?: EventTarget): void {
    const swallow = (e: Event) => {
        e.preventDefault();
        e.stopImmediatePropagation();
    };
    const end = (e: Event) => {
        if (e.type === 'touchend' && e.cancelable) e.preventDefault();
        letGo();
    };
    const up = (e: Event) => {
        if ((e as PointerEvent).pointerType === 'touch') removeEventListener('contextmenu', swallow, true);
    };
    const letGo = () => {
        removeEventListener('contextmenu', swallow, true);
        removeEventListener('touchend', end, true);
        removeEventListener('touchcancel', end, true);
        held?.removeEventListener('touchend', end, true);
        held?.removeEventListener('touchcancel', end, true);
        removeEventListener('pointerup', up, true);
        removeEventListener('pointercancel', up, true);
        removeEventListener('pointerdown', letGo, true);
    };
    addEventListener('contextmenu', swallow, true);
    addEventListener('touchend', end, { capture: true, passive: false });
    addEventListener('touchcancel', end, true);
    held?.addEventListener('touchend', end, { capture: true, passive: false });
    held?.addEventListener('touchcancel', end, true);
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', up, true);
    addEventListener('pointerdown', letGo, true);
}
