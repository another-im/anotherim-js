import { androidShell } from './android-shell.js';
import { onStoreOpen, type Store } from './store.js';

/**
 * A keyboard that is also a touchpad (the BlackBerry KEY2's), kept from
 * scrolling the chat while the person types (the user, 2026-11-27). The
 * Android shell drops the pad's motion while typing (KeyboardTouchpad.kt);
 * the page tells it the switch, "Ignore keyboard touchpad while typing"
 * ('1' on, the default; '0' off), and when a text field is focused or
 * typed into -- a keyboard IME that takes the hardware keys itself sends
 * the activity no key events. The switch is shown only where the shell
 * found such a pad (`keyboardPad`).
 */
export const KEYBOARD_PAD_GUARD = 'keyboard_pad_guard';

/** Whether this device has a keyboard touchpad: the switch is shown only then. */
export function keyboardPadPresent(): boolean {
    try {
        return androidShell()?.keyboardPad?.() === true;
    } catch {
        return false;
    }
}

/** The switch as it stands: on unless switched off. */
export function keyboardPadGuarded(store: Pick<Store, 'settings'>): boolean {
    return store.settings.get(KEYBOARD_PAD_GUARD) !== '0';
}

export function setKeyboardPadGuarded(store: Store, on: boolean): void {
    store.settings.set(KEYBOARD_PAD_GUARD, on ? '1' : '0');
}

/** Whether `el` takes typed text: a text area, a text-like input, an editable element. */
export function takesText(el: EventTarget | null | undefined): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
    if (el instanceof HTMLInputElement) {
        return !el.readOnly && !el.disabled && /^(text|search|email|url|tel|password|number|)$/.test(el.type);
    }
    return el.isContentEditable;
}

/** At most one `typed` to the shell in this long. */
const TYPED_EVERY_MS = 250;

let watching = false;

/** Focus and typing in the page's fields, told to the shell; once a page. */
export function watchTyping(win: Window = window): void {
    if (watching) return;
    const shell = androidShell();
    if (!shell?.setTyping) return;
    watching = true;
    let lastTyped = -Infinity;
    const target = (e: Event) => e.composedPath()[0] ?? e.target;
    const tell = (f: () => void) => {
        try {
            f();
        } catch {
            // A shell gone with its window: nothing to tell.
        }
    };
    win.addEventListener('focusin', (e) => tell(() => shell.setTyping!(takesText(target(e)))), true);
    win.addEventListener('focusout', () => tell(() => shell.setTyping!(false)), true);
    win.addEventListener(
        'input',
        (e) => {
            if (!shell.typed || !takesText(target(e))) return;
            const now = performance.now();
            if (now - lastTyped < TYPED_EVERY_MS) return;
            lastTyped = now;
            tell(() => shell.typed!());
        },
        true,
    );
}

/** The switch told to the shell as the store opens and whenever it moves. */
function watchSwitch(store: Store): void {
    const shell = androidShell();
    if (!shell?.setKeyboardPadGuard) return;
    let told: boolean | null = null;
    const apply = () => {
        const on = keyboardPadGuarded(store);
        if (on === told) return;
        told = on;
        try {
            shell.setKeyboardPadGuard!(on);
        } catch {
            told = null;
        }
    };
    store.settings.subscribe((key) => key === KEYBOARD_PAD_GUARD && apply());
    void store.settings
        .read(KEYBOARD_PAD_GUARD)
        .catch(() => '')
        .then(apply);
}

onStoreOpen((store) => {
    watchTyping();
    watchSwitch(store);
});

/** For the tests: forget the page's watch. */
export function resetKeyboardPadWatch(): void {
    watching = false;
}
