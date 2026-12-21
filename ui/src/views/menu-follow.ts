import type { MenuSpec, Ui } from '../state/ui.js';

/**
 * A message's menu kept with its message while the page settles (the
 * owner, 2026-12-21, Android with the keyboard up: a long press let go of
 * the field, the keyboard went, the WebView grew, and the feed, kept at its
 * newest, carried the message down from under the menu, which stayed where
 * the finger had been).
 *
 * The menu opens at a point of the message (`x`, `y`); whenever the window
 * or its visible part is resized, or anything round the message scrolls,
 * the point moves by as much as the message did, once a frame. The page
 * cannot keep the message where it was: a feed at its newest that grows by
 * the keyboard's height must show that much more below.
 *
 * It stops when the menu goes or is replaced (an item's submenu drawn in
 * its place, another menu), when the message leaves the page, and at the
 * first press, key or wheel: from then on the menu is the reader's, and a
 * scroll is theirs too. Returns the stop.
 */
export function followMenu(ui: Ui, target: Element): () => void {
    let menu: MenuSpec | null = ui.state.menu;
    if (!menu || typeof window === 'undefined') return () => undefined;
    const from = target.getBoundingClientRect();
    const at = { x: menu.x, y: menu.y };
    let moving = false;
    let frame = 0;
    const roots: Node[] = [];
    const place = () => {
        frame = 0;
        if (!target.isConnected) {
            stop();
            return;
        }
        const now = target.getBoundingClientRect();
        moving = true;
        try {
            menu = ui.moveMenu(at.x + now.left - from.left, at.y + now.top - from.top);
        } finally {
            moving = false;
        }
    };
    const later = () => {
        if (!frame) frame = requestAnimationFrame(place);
    };
    const off = ui.subscribe(() => {
        if (!moving && ui.state.menu !== menu) stop();
    });
    const stop = () => {
        off();
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
        window.removeEventListener('resize', later);
        window.visualViewport?.removeEventListener('resize', later);
        for (const r of roots) r.removeEventListener('scroll', later, true);
        window.removeEventListener('pointerdown', stop, true);
        window.removeEventListener('keydown', stop, true);
        window.removeEventListener('wheel', stop, true);
    };
    window.addEventListener('resize', later);
    window.visualViewport?.addEventListener('resize', later);
    // `scroll` is not composed: heard on the document and on each shadow root up from the message.
    for (let r: Node | null = target.getRootNode(); r; r = (r as ShadowRoot).host?.getRootNode() ?? null) {
        r.addEventListener('scroll', later, { capture: true, passive: true });
        roots.push(r);
        if (!(r as ShadowRoot).host) break;
    }
    window.addEventListener('pointerdown', stop, true);
    window.addEventListener('keydown', stop, true);
    window.addEventListener('wheel', stop, { capture: true, passive: true });
    return stop;
}
