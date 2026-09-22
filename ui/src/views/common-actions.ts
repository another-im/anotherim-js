import { contribute } from './menus.js';

/*
 * The chat-row entries every chat has, whatever else contributes: the tail
 * of `ChatRowMenu.qml`. Also the smallest example of a feature module --
 * contribute from here, import it in features.ts, done.
 */

contribute('chat-row', 900, ({ acc, chat }, store) => [
    {
        label: 'Refresh avatar',
        icon: 'refresh',
        separator: true,
        run: () => store.avatars.refresh(acc, chat.jid),
    },
    {
        label: 'Copy address',
        icon: 'contentCopy',
        run: () => void store.ui.copy(chat.jid.replace(/\?join$/, ''), 'Address copied'),
    },
]);
