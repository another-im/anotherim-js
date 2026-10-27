import type { Store } from '../state/store.js';
import type { MenuItem } from '../state/ui.js';
import { offlineMode } from '../state/offline.js';
import { t } from '../i18n/index.js';
import { contribute } from './menus.js';

/** The menus' switch for offline mode (state/offline.ts): "Offline mode", ticked while on. */
export function offlineMenuItem(store: Store): MenuItem {
    const mode = offlineMode(store);
    return { label: t('Offline mode'), icon: 'cloudOff', toggle: true, checked: mode.offline, run: () => mode.toggleOffline() };
}

// Right after New window, in the aux account menu and in the list header's "…" (account-menu.ts appMenuItems, headerMenuItems).
contribute('settings', 100, (_ctx, store) => [offlineMenuItem(store)]);
