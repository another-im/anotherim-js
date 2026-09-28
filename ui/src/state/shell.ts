import type { Store } from './store.js';
import { chatSearch } from './chat-search.js';
import { selection } from './selection.js';

/**
 * The Android shell's back gesture (and button), answered by the page.
 *
 * MainActivity.kt owns the gesture: predictive back is on for an app
 * targeting Android 16, and with no handler the system just finishes the
 * activity -- which is what "swipe left in a chat closes the app" was. The
 * shell now calls `window.__anotherBack()` first and only backgrounds the
 * app (`moveTaskToBack`, the backend keeps running) when the page says it
 * had nothing to go back from. What counts as a step back, outermost
 * first, is the order Esc would take: the popup menu, the dialog, the
 * topmost sheet, the chat's search bar or selection, and at phone width the
 * open chat itself (`app-shell.ts` shows one pane below 720px; wider, both
 * panes stand and a chat is not "gone into"). A boolean comes back so the
 * shell can decide synchronously.
 */
export function installShellBack(store: Store): void {
    const back = (): boolean => {
        const ui = store.ui;
        if (ui.state.menu) {
            ui.closeMenu();
            return true;
        }
        if (ui.cancelDialog()) return true;
        if (ui.state.sheets.length) {
            ui.close();
            return true;
        }
        if (store.state.openChat) {
            if (chatSearch(store).state.open) {
                chatSearch(store).close();
                return true;
            }
            if (selection(store).count) {
                selection(store).clear();
                return true;
            }
            if (typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches) {
                store.closeChat();
                return true;
            }
        }
        return false;
    };
    (globalThis as { __anotherBack?: () => boolean }).__anotherBack = back;
}

/**
 * The Android shell's liveness pokes (MainActivity.kt, LIVENESS §6 for the
 * Qt client's same three): back in front, the session is told the network
 * may have changed -- a reconnect waiting out its backoff dials now, a live
 * stream is probed and replaced if the sleep closed it -- and that the user
 * is looking (XEP-0352); away, that they are not. The frames carry no
 * account, so the backend fans them out to every session.
 */
export function installShellLiveness(store: Store): void {
    const g = globalThis as {
        __anotherResumed?: () => void;
        __anotherPaused?: () => void;
        __anotherNetworkChanged?: () => void;
    };
    g.__anotherNetworkChanged = () => store.backend.notify('conn', 'networkChanged', {});
    g.__anotherResumed = () => {
        store.backend.notify('conn', 'networkChanged', {});
        store.backend.notify('conn', 'setActive', { active: 1 });
    };
    g.__anotherPaused = () => store.backend.notify('conn', 'setActive', { active: 0 });
}
