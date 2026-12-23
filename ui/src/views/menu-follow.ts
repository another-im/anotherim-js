import type { MsgKey } from '../protocol/message-key.js';
import type { Ui } from '../state/ui.js';

/** How long after the menu opened, or after the page's last resize, it is still kept with its message. */
export const SETTLE_MS = 1000;

/**
 * The menu just opened on message `key` of the feed in `root`, kept with
 * its message while the page settles (the owner, 2026-12-21, Android with
 * the keyboard up: a long press let go of the field, the keyboard went, the
 * WebView grew, and the feed, kept at its newest, carried the message down
 * from under the menu, which stayed where the finger had been).
 *
 * Whenever the window or its visible part is resized, or anything round the
 * message scrolls, the menu's point moves by as much as the message did,
 * once a frame. The page cannot keep the message where it was: a feed at its
 * newest that grows by the keyboard's height must show that much more below.
 *
 * It stops `SETTLE_MS` after the last resize, so a live message that
 * scrolls the feed later moves no menu under a finger about to press it; and
 * when the menu goes or is replaced (an item's submenu drawn in its place),
 * when the message leaves the page, and at the first press, key or wheel.
 * On a touch screen alone: elsewhere no keyboard comes and goes, and a
 * resize closes the menu (overlays.ts `#onResize`).
 */
export function followMenu(ui: Ui, root: ParentNode, key: MsgKey): void {
    const opened = ui.state.menu;
    if (!opened || typeof matchMedia !== 'function' || !matchMedia('(pointer: coarse)').matches) return;
    const row = [...root.querySelectorAll<HTMLElement>('[data-key]')].find((r) => r.dataset.key === key);
    const target = row?.shadowRoot?.querySelector('.bubble') ?? row;
    if (!target) return;
    const from = target.getBoundingClientRect();
    const heard = new AbortController();
    const { signal } = heard;
    let frame = 0;
    let settled: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
        heard.abort();
        off();
        cancelAnimationFrame(frame);
        clearTimeout(settled);
    };
    const off = ui.subscribe(() => {
        if (ui.state.menu?.items !== opened.items) stop();
    });
    const place = () => {
        frame = 0;
        if (!target.isConnected) return stop();
        const now = target.getBoundingClientRect();
        ui.amendMenu({ x: opened.x + now.left - from.left, y: opened.y + now.top - from.top });
    };
    const later = () => {
        frame ||= requestAnimationFrame(place);
    };
    const settle = () => {
        clearTimeout(settled);
        settled = setTimeout(stop, SETTLE_MS);
    };
    const resized = () => {
        settle();
        later();
    };
    settle();
    window.addEventListener('resize', resized, { signal });
    window.visualViewport?.addEventListener('resize', resized, { signal });
    // `scroll` is not composed: heard on the document and on each shadow root up from the message.
    for (let r: Node | undefined = target.getRootNode(); r; r = (r as ShadowRoot).host?.getRootNode()) {
        r.addEventListener('scroll', later, { capture: true, passive: true, signal });
    }
    for (const type of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(type, stop, { capture: true, passive: true, signal });
}
