import { onStoreOpen } from './store.js';
import { accountFiles } from './account-files.js';
import { onAccountRemoved } from './per-account.js';
import { syncStore } from './sync.js';
import { idbShelfCache } from './synced-shelf.js';
import { gifs, gifsToMove } from './gifs.js';
import { pageWindow, secondary } from './windows.js';

/*
 * The saved items' hooks on the store (state/synced-shelf.ts, gifs.ts),
 * kept apart from them: store.ts reaches gifs.ts and apps.ts through
 * content.ts, before its own hooks exist, so they register nothing at
 * load. Imported by boot.ts.
 *
 * - The installation's GIFs of before move into the account in front once
 *   the store is open, and again at each <Synced> while some are left (an
 *   upload that failed offline); nothing once they did or were refused.
 * - What a logged-out account's files left, not deleted yet, goes now
 *   (account-files.ts).
 * - An account removed: its bytes cached here go, whether or not a shelf
 *   was opened this session.
 */
onStoreOpen((store) => {
    syncStore(store);
    // The main window's: another one does not know which account that one is just logging out.
    if (!secondary(pageWindow(new URLSearchParams(location.search)))) void accountFiles(store).sweep();
    onAccountRemoved(store.backend, (acc) => {
        void idbShelfCache()
            ?.clearAccount(acc)
            .catch(() => undefined);
    });
    if (!gifsToMove()) return;
    void gifs(store).migrate();
    store.backend.on('sync', 'Synced', () => {
        if (gifsToMove()) void gifs(store).migrate();
    });
});
