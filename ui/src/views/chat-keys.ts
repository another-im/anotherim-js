import { chatKeys } from '../state/keys.js';
import { chatActions } from '../state/chat-actions.js';
import { withSelfRow } from '../state/self-chat.js';
import { withPmRow } from '../state/muc-pm.js';
import { withGatewayRow } from '../state/gateway-contacts.js';
import { sameChat } from '../protocol/model.js';
import { shortcut } from './shortcuts.js';
import { tabs } from '../state/tabs.js';

/*
 * The chat list's keys (`ShellWindow.qml`), bound through the shell's one
 * keydown listener. A browser may keep Ctrl+Tab and Alt+digit for its own
 * tabs and never deliver them; the desktop shell has no tabs and does.
 *
 * A handler that opened nothing lets the key through, so an empty list
 * does not swallow it.
 */

// With the tab bar out (state/tabs.ts) Ctrl+Tab walks its tabs; without it, the chats.
shortcut('Ctrl+Tab', (_e, store) => tabs(store).step(1) || chatKeys(store).cycle(1) || false);
shortcut('Ctrl+Shift+Tab', (_e, store) => tabs(store).step(-1) || chatKeys(store).cycle(-1) || false);

for (let n = 1; n <= 9; n++) {
    shortcut(`Alt+${n}`, (_e, store) => chatKeys(store).openNth(n - 1) || false);
}

/*
 * Ctrl+W closes the open chat, as the menus' "Close chat" does, and asks
 * first for a room we are in ("Leave and close…"). A browser keeps Ctrl+W
 * for closing its tab; the desktop shell has none and delivers it. With no
 * chat open, or the self chat open, the key is let through.
 */
shortcut('Ctrl+W', (_e, store) => {
    const { activeAccount: acc, openChat } = store.state;
    if (!acc || !openChat) return false;
    const chat = withGatewayRow(store, withPmRow(withSelfRow(store.state.chats, acc, openChat), acc, openChat), acc, openChat).find((c) => sameChat(c, acc, openChat));
    const item = chat && chatActions(store).closeEntry(acc, chat);
    if (!item) return false;
    item.run();
});
