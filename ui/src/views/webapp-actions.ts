import { t } from '../i18n/index.js';
import type { MenuItem } from '../state/ui.js';
import type { Store } from '../state/store.js';
import type { ChatEntry } from '../protocol/model.js';
import type { MtprotoWebAppOffer } from '../protocol/generated/api.js';
import { WebAppsHost, webapps } from '../state/webapps.js';
import { contribute } from './menus.js';

/**
 * A gateway bot's own web apps in its chat's header menu (state/webapps.ts):
 * "Open app" for its main app, the menu button's own label for its menu
 * app. Asked of the contact (`mtproto webapp_list`) once a session, when its
 * chat opens (the composer's app button, views/webapp-button.ts) or the menu
 * first opens on it; while the answer is on its way the menu shows
 * "Loading…" in their place, and the entries take it when it comes, if the
 * menu is still open.
 */
export function webAppEntries(acc: string, chat: ChatEntry, store: Store): MenuItem[] {
    if (!WebAppsHost.offersApps(chat)) return [];
    const host = webapps(store);
    const items = (list: MtprotoWebAppOffer[]): MenuItem[] =>
        list.map((o) => ({
            label: o.kind === 'main' ? t('Open app') : o.label || t('Open app'),
            icon: 'apps' as const,
            run: () => void host.open({ acc, chat: chat.jid, title: chat.name || chat.jid, kind: o.kind as 'menu' | 'main' }),
        }));
    const known = host.knownList(acc, chat.jid);
    if (known) return items(known);
    const loading: MenuItem = { label: t('Loading…'), icon: 'apps', disabled: true, run: () => undefined };
    void host.list(acc, chat.jid).then((list) => {
        const m = store.ui.state.menu;
        if (!m || !m.items.includes(loading)) return;
        store.ui.menu({ ...m, items: m.items.flatMap((i) => (i === loading ? items(list) : [i])) });
    });
    return [loading];
}

contribute('chat-header', 60, ({ acc, chat }, store) => webAppEntries(acc, chat, store));
