/**
 * Whether putting the caret in a field may raise an on-screen keyboard:
 * a page laid out for a phone (under 600px, chat-view.ts's `phoneLayout`),
 * or a touch screen with no mouse at all -- a tablet, a phone on its side,
 * a foldable -- whatever its width. There nothing puts the caret in the
 * composer uninvited (the user, 2026-10-30: "keyboard popping up in
 * scrolled chats"): only a tap in the field itself, or an ask to write
 * (Reply, Edit, a mention), raises the keyboard.
 */
export function keyboardPops(): boolean {
    if (typeof window === 'undefined') return false;
    if (window.innerWidth < 600) return true;
    if (typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
}
