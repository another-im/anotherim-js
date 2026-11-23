import { t } from '../i18n/index.js';
import { accountsState } from '../state/accounts.js';
import { ownPresence } from '../state/own-presence.js';
import { openSelfChat, savedMessages } from '../state/self-chat.js';
import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { accountLine } from './account-menu.js';
import { shortJid } from './format.js';

/*
 * The accounts at the foot of the workspaces' rail (the user, 2026-11-23,
 * approving the workspaces: one picture per account the workspace in front
 * takes, each with its dot; a click a small menu of that account's own,
 * a right-click its account actions), and the same from the list header's
 * stack on a phone. The actions are the account menu's, unchanged.
 */

/** An account's name as the rail and its menus write it. */
export function accountName(store: Store, acc: string): string {
    return ownPresence(store).name(acc) || shortJid(acc);
}

/**
 * A click on an account's picture: its status (Set status…, what it says
 * now under it), its chat with itself (Saved messages, or Chat with myself
 * while Appearance draws it as our own contact) and its profile.
 */
export function accountPopoverItems(store: Store, acc: string): MenuItem[] {
    const line = accountLine(store, acc);
    return [
        { label: t('Set status…'), icon: 'edit', subtitle: line.text, run: () => store.ui.open('presence', { acc }) },
        savedMessages(store)
            ? { label: t('Saved messages'), icon: 'bookmark', run: () => void openSelfChat(store, acc) }
            : { label: t('Chat with myself'), icon: 'chatBubble', run: () => void openSelfChat(store, acc) },
        { label: t('Profile'), icon: 'person', run: () => store.ui.open('contact-info', { acc, jid: acc }) },
    ];
}

/**
 * A right-click (a long press) on an account's picture: Edit profile,
 * Disconnect (Reconnect while it is disconnected), a line, Disable… (asked
 * first). Disconnect closes the stream for this run and keeps the
 * picture, greyed (the next start connects it); Disable is kept and takes
 * the picture off the rail (Settings, Accounts enables it again).
 */
export function accountContextItems(store: Store, acc: string): MenuItem[] {
    const accounts = accountsState(store);
    const off = accounts.disconnected(acc);
    // Disabled (Settings, Accounts enables it): neither Reconnect nor Disconnect.
    const disabled = accounts.known(acc) && !accounts.enabled(acc);
    const items: MenuItem[] = [{ label: t('Edit profile'), icon: 'edit', run: () => store.ui.open('profile-edit', { acc }) }];
    if (!disabled)
        items.push(
            off
                ? { label: t('Reconnect'), icon: 'refresh', run: () => void accounts.reconnect(acc) }
                : { label: t('Disconnect'), icon: 'cloudOff', run: () => accounts.disconnect(acc) },
        );
    items.push({ label: t('Disable…'), icon: 'block', danger: true, separator: true, disabled, run: () => void confirmDisable(store, acc) });
    return items;
}

/** Disable an account after asking: it stays on this device with its messages and does not connect. */
export async function confirmDisable(store: Store, acc: string): Promise<boolean> {
    const ok = await store.ui.confirm({
        title: t('Disable {name}?', { name: accountName(store, acc) }),
        text: t('Stays on this device with its messages, but does not connect.'),
        confirm: t('Disable'),
        danger: true,
        safeFocus: true,
    });
    if (ok) accountsState(store).disable(acc);
    return ok;
}

/** The phone's stack in the list header: every account of the workspace, each opening its own menu; a long press its actions. */
export function accountsStackItems(store: Store, accs: readonly string[], at: { x: number; y: number }): MenuItem[] {
    return accs.map((acc) => {
        const line = accountLine(store, acc);
        const name = accountName(store, acc);
        return {
            label: name,
            subtitle: line.text,
            dot: line.tone,
            avatar: { acc, jid: acc, name },
            more: true,
            run: () => store.ui.menu({ ...at, title: name, subtitle: acc, items: accountPopoverItems(store, acc) }),
            context: accountContextItems(store, acc),
        } satisfies MenuItem;
    });
}
