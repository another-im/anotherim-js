import type { Store } from './store.js';
import { chatSearch } from './chat-search.js';
import { selection } from './selection.js';
import { certificates } from './certificates.js';

/**
 * The Android shell's back gesture (and button), answered by the page.
 *
 * MainActivity.kt owns the gesture: predictive back is on for an app
 * targeting Android 16, and with no handler the system just finishes the
 * activity -- which is what "swipe left in a chat closes the app" was. The
 * shell now calls `window.__anotherBack()` first and only backgrounds the
 * app (`moveTaskToBack`, the backend keeps running) when the page says it
 * had nothing to go back from. What counts as a step back, outermost
 * first, is the order Esc would take: whatever floats on top
 * (`dismissTopLayer`: the menu, the dialog, the certificate question, the
 * topmost sheet, the add-account sheet), the chat's search bar or selection, and at phone width the
 * open chat itself (`app-shell.ts` shows one pane below 720px; wider, both
 * panes stand and a chat is not "gone into"). A boolean comes back so the
 * shell can decide synchronously.
 */
export function installShellBack(store: Store): void {
    const back = (): boolean => {
        if (dismissTopLayer(store)) return true;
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
 * Layers drawn outside `Ui`'s sheet stack that a step back closes, below
 * the stack: the shell's add-account sheet. Each answers whether it was
 * open (and is now closed). Returns the unregistration.
 */
const lowerLayers = new Set<() => boolean>();

export function onDismissLayer(step: () => boolean): () => void {
    lowerLayers.add(step);
    return () => lowerLayers.delete(step);
}

/**
 * Close whatever floats on top, one layer, the way Esc and the Android back
 * gesture both do: the popup menu, the confirm or prompt dialog (answered
 * "cancel"), the certificate question (asked again on the next connect),
 * the topmost sheet, then a layer registered with `onDismissLayer`. False
 * when nothing floated. A call's sheet is minimized by its own close, never
 * hung up.
 */
export function dismissTopLayer(store: Store): boolean {
    const ui = store.ui;
    if (ui.state.menu) {
        ui.closeMenu();
        return true;
    }
    if (ui.cancelDialog()) return true;
    const certs = certificates(store);
    if (certs.pending) {
        certs.dismiss();
        return true;
    }
    if (ui.state.sheets.length) {
        ui.close();
        return true;
    }
    for (const step of [...lowerLayers].reverse()) if (step()) return true;
    return false;
}

/**
 * The Android shell's liveness pokes (MainActivity.kt, LIVENESS §6a and §9
 * for the Qt client's same three): back in front, the session is told
 * whether there is a network (when the shell knows), that the network may
 * have changed -- a reconnect waiting out its backoff dials now, a live
 * stream is probed and replaced if the sleep closed it -- and that the user
 * is looking (XEP-0352); away, that they are not. All of this the shell
 * now tells the backend itself (NetworkWatch.kt), and these hooks run only
 * where its network callback could not be registered. Whether there is a
 * network the shell tells the backend itself too (NetworkWatch.kt, the
 * background included, where the page cannot be relied on to run); the
 * page's `__anotherNetwork(online)` and a resume's flag are kept for a shell
 * whose network callback could not be registered: a session told there is
 * none holds as `offline` instead of counting failures, and one told it is
 * back dials at once. The frames carry no account, so the backend fans them
 * out to every session and remembers the word for the ones built later.
 */
export function installShellLiveness(store: Store): void {
    const g = globalThis as {
        __anotherResumed?: (online?: boolean) => void;
        __anotherPaused?: () => void;
        __anotherNetworkChanged?: () => void;
        __anotherNetwork?: (online: boolean) => void;
    };
    const online = (on: boolean) => store.backend.notify('conn', 'set_online', { online: on ? 1 : 0 });
    g.__anotherNetworkChanged = () => store.backend.notify('conn', 'network_changed', {});
    g.__anotherNetwork = (on: boolean) => {
        online(on);
        if (on) store.backend.notify('conn', 'network_changed', {});
    };
    g.__anotherResumed = (on?: boolean) => {
        if (typeof on === 'boolean') online(on);
        store.backend.notify('conn', 'network_changed', {});
        store.backend.notify('conn', 'set_active', { active: 1 });
    };
    g.__anotherPaused = () => store.backend.notify('conn', 'set_active', { active: 0 });
}

/**
 * What the page's own engine knows about the network, for every host --
 * a browser, the desktop shell, the Android WebView (whose shell says it
 * to the backend itself, set_online being the same word twice): the
 * `online`/`offline` events as they come, and `navigator.onLine` once at
 * boot when it says offline (the default the sessions start from is
 * online, so saying so again would be noise). A browser's "online" can be
 * wrong -- it means an interface is up, not that anything answers -- but
 * its "offline" is reliable, and that is the word that changes anything.
 */
export function installNetworkWatch(store: Store, win: Pick<Window, 'addEventListener'> & { navigator?: { onLine?: boolean } } = globalThis as unknown as Window): void {
    const say = (on: boolean) => {
        store.backend.notify('conn', 'set_online', { online: on ? 1 : 0 });
        if (on) store.backend.notify('conn', 'network_changed', {});
    };
    win.addEventListener('online', () => say(true));
    win.addEventListener('offline', () => say(false));
    if (win.navigator?.onLine === false) say(false);
}
