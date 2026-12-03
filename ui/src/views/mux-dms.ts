import { t } from '../i18n/index.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { dmMembers } from '../state/mux-dms.js';

/*
 * The room page's Direct messages "+" (the owner, 2026-12-03): the room's
 * members we may write to, in a menu with its search (our member picker),
 * a pick opening the one-to-one chat with them -- the chat list's own, made
 * when there is none yet (store.openChat), never a MUC private message.
 */

/** The picker's rows: each member with a real JID, their picture, nick and address. */
export function dmPickerItems(store: Store, acc: string, room: string): MenuItem[] {
    return dmMembers(store, acc, room).map((p) => ({
        label: p.nick || p.jid,
        subtitle: p.jid,
        avatar: { acc, jid: p.jid, name: p.nick || p.jid },
        run: () => void store.openChat(p.jid, acc),
    }));
}

/** Open the picker at `at`; with nobody to write to, a line saying so. */
export function openDmPicker(store: Store, acc: string, room: string, at: { x: number; y: number; above?: number }): void {
    const items = dmPickerItems(store, acc, room);
    store.ui.menu({
        ...at,
        title: t('Direct message'),
        search: t('Find people'),
        items: items.length ? items : [{ label: t('No members to message'), disabled: true, run: () => undefined }],
    });
}
