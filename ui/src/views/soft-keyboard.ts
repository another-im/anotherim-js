/**
 * Whether putting the caret in a field may raise an on-screen keyboard:
 * a page laid out for a phone (under 600px, chat-view.ts's `phoneLayout`),
 * or a touch screen with no mouse at all -- a tablet, a phone on its side,
 * a foldable -- whatever its width. There nothing puts the caret in the
 * composer uninvited (the user, 2026-10-30: "keyboard popping up in
 * scrolled chats"): only a tap in the field itself, or an ask to write
 * (Reply, Edit, a mention), raises the keyboard.
 *
 * Unless the keys are real ones. A phone with a Bluetooth keyboard or a
 * tablet in a keyboard cover raises no on-screen keyboard (Android keeps
 * it down while a hardware keyboard is attached), and taking the caret
 * away there leaves every key typed after a chat switch going nowhere --
 * the reason empty-space.ts keeps the focus in the field at all (the
 * 2026-10-30 audit of 0.7.16, M1). So a key that only a physical keyboard
 * sends -- a printable character, Tab or an arrow, with a real key code --
 * says the keys are real, at any width, until a key from an on-screen
 * keyboard (Chromium's IME key: key code 229, `Unidentified`, or one sent
 * while composing) says otherwise. A soft keyboard sends its characters
 * as the IME key, and only Enter, Backspace and sometimes Space as
 * themselves, none of which count here. The same rule gives a narrow
 * desktop window its caret back once a key was typed in it.
 */

let hardware = false;

/** Keys that a soft keyboard does not send as themselves. */
const HARDWARE_ONLY = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export function keyboardPops(): boolean {
    if (typeof window === 'undefined' || hardware) return false;
    if (window.innerWidth < 600) return true;
    if (typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
}

/** What a key says of the keyboard that sent it: `hardware`, `soft`, or null for nothing. */
export function keyboardOf(e: KeyboardEvent): 'hardware' | 'soft' | null {
    if (e.isComposing || e.keyCode === 229 || e.key === 'Unidentified' || e.key === 'Process') return 'soft';
    if ((e.key.length === 1 && e.key !== ' ') || HARDWARE_ONLY.has(e.key)) return 'hardware';
    return null;
}

/** Listens to the window's keys for which keyboard is in use; returns the removal. */
export function watchKeyboard(win: Window): () => void {
    const key = (e: KeyboardEvent) => {
        const kind = keyboardOf(e);
        if (kind) hardware = kind === 'hardware';
    };
    win.addEventListener('keydown', key, { capture: true, passive: true });
    return () => win.removeEventListener('keydown', key, true);
}

/** Forget what the keys said (tests; a fresh window starts so anyway). */
export function resetKeyboard(): void {
    hardware = false;
}
