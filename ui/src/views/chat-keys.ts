import { chatKeys } from '../state/keys.js';
import { shortcut } from './shortcuts.js';

/*
 * The chat list's keys (`ShellWindow.qml`), bound through the shell's one
 * keydown listener. A browser may keep Ctrl+Tab and Alt+digit for its own
 * tabs and never deliver them; the desktop shell has no tabs and does.
 *
 * A handler that opened nothing lets the key through, so an empty list
 * does not swallow it.
 */

shortcut('Ctrl+Tab', (_e, store) => chatKeys(store).cycle(1) || false);
shortcut('Ctrl+Shift+Tab', (_e, store) => chatKeys(store).cycle(-1) || false);

for (let n = 1; n <= 9; n++) {
    shortcut(`Alt+${n}`, (_e, store) => chatKeys(store).openNth(n - 1) || false);
}
