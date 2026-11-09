import { contribute } from './menus.js';
import { t } from '../i18n/index.js';
import './join-room-sheet.js';
import './create-room-sheet.js';
import './muc-details.js';

/*
 * Group chats: joining one (`JoinRoomSheet.qml`) and, from the chat header,
 * everything one room is (`MucDetailsPage.qml`, opened by contacts.ts's
 * header entry). The row menu's bookmark verbs are contacts.ts's, since the
 * Tk list that menu comes from puts rooms and contacts in one list.
 */

contribute('compose', 110, (_ctx, store) => {
    const acc = store.state.activeAccount;
    return [{ label: t('Join room…'), icon: 'group', disabled: !acc, run: () => store.ui.open('join-room', { acc }) }];
});
