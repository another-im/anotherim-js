import type { Store } from './store.js';
import { chatSearch } from './chat-search.js';
import { selection } from './selection.js';
import { certificates } from './certificates.js';
import { xmlConsoleDock } from './xml-console-dock.js';
import { details } from './details.js';
import { threads } from './threads.js';
import { modules } from '../build-config.js';
import { androidShell, type AndroidShell } from './android-shell.js';
import { clearTextSelection } from '../views/text-selection.js';
import { topLayerElement } from '../views/modal-layer.js';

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
 * topmost sheet, the add-account sheet), the chat's selection, then its search bar, its open thread
 * (at any width: chat list -> chat -> thread are three levels, issue #233), and at phone width the
 * open chat itself (`app-shell.ts` shows one pane below 720px; wider, both
 * panes stand and a chat is not "gone into"), and last the chat list's
 * search (`onRootLayer`), before the app itself. A boolean comes back so the shell can decide
 * synchronously.
 */
export function installShellBack(store: Store): void {
    installBackHandled(store);
    const step = (): boolean => {
        if (dismissTopLayer(store)) return true;
        if (store.state.openChat) {
            if (selection(store).count) {
                selection(store).clear();
                return true;
            }
            if (chatSearch(store).state.open) {
                chatSearch(store).close();
                return true;
            }
            if (modules.threads && threads(store).pane) {
                threads(store).close();
                return true;
            }
            if (typeof matchMedia === 'function' && matchMedia('(max-width: 720px)').matches) {
                store.closeChat();
                return true;
            }
        }
        return dismissRootLayer();
    };
    const back = (): boolean => {
        const took = step();
        backMayChange(store);
        return took;
    };
    (globalThis as { __anotherBack?: () => boolean }).__anotherBack = back;
}

/**
 * Layers drawn outside `Ui`'s sheet stack that a step back closes, below
 * the stack: the shell's add-account sheet. Each answers whether it was
 * open (and is now closed); `open`, without closing anything, whether a
 * step back would close something of it -- true when not given, so a
 * layer that cannot say keeps the shell asking (`backAtRoot`). Returns the
 * unregistration.
 */
const lowerLayers = new Map<() => boolean, () => boolean>();

export function onDismissLayer(step: () => boolean, open: () => boolean = () => true): () => void {
    lowerLayers.set(step, open);
    return () => lowerLayers.delete(step);
}

/**
 * Layers of the screen under everything else that a step back closes last,
 * after the open chat: the chat list's search (`chat-list.ts`). Esc reaches
 * them too once no chat is open (`views/chat-actions.ts`). `step` answers
 * whether it closed something; `open`, without closing, whether it would.
 * Returns the unregistration.
 */
const rootLayers = new Map<() => boolean, () => boolean>();

export function onRootLayer(step: () => boolean, open: () => boolean): () => void {
    rootLayers.set(step, open);
    return () => rootLayers.delete(step);
}

/** Close the last-registered root layer that is open (the chat list's search); false when none was. */
export function dismissRootLayer(): boolean {
    for (const step of [...rootLayers.keys()].reverse()) if (step()) return true;
    return false;
}

/**
 * Whether a step back has nothing to close in the page: no chat open, nothing floating, no sheet, no
 * column beside the chat, no certificate question, and every lower layer
 * saying it is shut. Conservative: whatever may be open counts as open, so
 * the worst a mistake does is what the shell did before -- ask the page,
 * then move the app to the background.
 */
export function backAtRoot(store: Store): boolean {
    if (store.state.openChat) return false;
    const ui = store.ui.state;
    if (ui.menu || ui.dialog || ui.sheets.length || ui.attached.length || store.ui.shellModal) return false;
    if (certificates(store).pending) return false;
    for (const open of lowerLayers.values()) if (open()) return false;
    for (const open of rootLayers.values()) if (open()) return false;
    return true;
}

let backHandledSaid: boolean | undefined;

/**
 * Tell the Android shell whether the page takes a step back now
 * (`setBackHandled`), so at the chat list's root the system's own back
 * applies: Android 15/16's predictive back-to-home, and the app moved to
 * the background as a root launcher activity is. Said again whenever it may
 * have changed; only a change goes over the bridge. Safe to call anywhere,
 * on any host.
 */
export function backMayChange(store: Store): void {
    const shell = androidShell();
    if (!shell?.setBackHandled) return;
    const handled = !backAtRoot(store);
    if (handled === backHandledSaid) return;
    backHandledSaid = handled;
    try {
        shell.setBackHandled(handled);
    } catch (err) {
        console.warn('anotherim: setBackHandled', err);
    }
}

/** For the tests: forget what was said. */
export function resetBackHandled(): void {
    backHandledSaid = undefined;
}

function installBackHandled(store: Store): void {
    if (!androidShell()?.setBackHandled) return;
    const again = () => backMayChange(store);
    store.subscribe(again);
    store.ui.subscribe(again);
    certificates(store).subscribe(again);
    xmlConsoleDock(store).subscribe(again);
    details(store).subscribe(again);
    again();
}

/**
 * Close whatever floats on top, one layer, the way Esc and the Android back
 * gesture both do: the popup menu, the confirm or prompt dialog (answered
 * "cancel"), the certificate question (asked again on the next connect),
 * the words selected (the selection only, `clearTextSelection`), the
 * topmost sheet's page back to its first (`Ui.back`: settings' category
 * to the list), else the topmost sheet, then a layer registered
 * with `onDismissLayer` (the add-account sheet's screen back to its menu
 * first, `app-shell.ts`). False when nothing floated. A call's sheet is minimized by its own close, never
 * hung up.
 */
export function dismissTopLayer(store: Store): boolean {
    const ui = store.ui;
    // A question the shell draws (the new-device prompt, the verify window,
    // the Matrix emoji, the certificate) in front (views/modal-layer.ts) is
    // the one put away, as Esc in it does, before anything under it; a
    // sticky one (the Matrix emoji while asked) is left up, and nothing
    // under it put away either (issue #241). The overlays' own go by their
    // state, below.
    const top = topLayerElement();
    if (top?.localName === 'aim-sheet' && !inOverlays(top)) {
        if (clearTextSelection()) return true;
        if (!(top as HTMLElement & { sticky?: boolean }).sticky) {
            top.dispatchEvent(new CustomEvent('close', { bubbles: true, composed: true, detail: { back: true } }));
        }
        return true;
    }
    if (ui.state.menu) {
        ui.closeMenu();
        return true;
    }
    if (ui.cancelDialog()) return true;
    // The certificate question by its state only when nothing is drawn in
    // front: drawn and in front it went above; drawn under another layer it
    // waits there (views/modal-layer.ts), and that layer goes first.
    const certs = certificates(store);
    if (certs.pending && !top) {
        certs.dismiss();
        return true;
    }
    // Words selected (in a bubble, a panel) go before anything closes: the
    // panel and the chat stay for the next Esc.
    if (clearTextSelection()) return true;
    if (ui.back()) return true;
    for (const step of [...lowerLayers.keys()].reverse()) if (step()) return true;
    return false;
}

/** Whether `el` is drawn by the overlays (`<aim-overlays>`), through the shadow roots on its way up. */
function inOverlays(el: Element): boolean {
    for (let n: Node | null = el; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) if ((n as Element).localName === 'aim-overlays') return true;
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
 * background included, where the page cannot be relied on to run); a
 * resume's flag is kept for a shell whose network callback could not be
 * registered: a session told there is none holds as `offline` instead of
 * counting failures. The frames carry no account, so the backend fans them
 * out to every session and remembers the word for the ones built later.
 */
export function installShellLiveness(store: Store): void {
    const g = globalThis as {
        __anotherResumed?: (online?: boolean) => void;
        __anotherPaused?: () => void;
    };
    // Defined at boot, before the backend is up, since the shell may call
    // them any time: what they say then waits for it (Backend.notify), and
    // nothing they say ever throws into the shell's evaluateJavascript.
    g.__anotherResumed = (on?: boolean) =>
        tell(() => {
            if (typeof on === 'boolean') store.backend.notify('conn', 'set_online', { online: on ? 1 : 0 });
            store.backend.notify('conn', 'network_changed', {});
            store.backend.notify('conn', 'set_active', { active: 1 });
        });
    g.__anotherPaused = () => tell(() => store.backend.notify('conn', 'set_active', { active: 0 }));
}

/** Say something to the backend from an event handler or a shell hook: a failure is logged, never thrown. */
function tell(say: () => void): void {
    try {
        say();
    } catch (err) {
        console.warn('anotherim: a network word could not be said', err);
    }
}

/**
 * Whether the page's own `online`/`offline` (installNetworkWatch) is to be
 * said to the backend: not in the Android app whose shell watches the
 * network itself (NetworkWatch.kt, `networkWatched`). There the WebView's
 * word was a second sender of the same `set_online`, from an engine
 * Android pauses in the background, so its events came late and out of
 * step with the shell's: an `offline` arriving after the shell's `online`
 * holds a session that has just reconnected.
 * A shell whose callback could not be registered still has the page's.
 */
export function pageWatchesNetwork(shell: Pick<AndroidShell, 'networkWatched'> | null): boolean {
    try {
        return shell?.networkWatched?.() !== true;
    } catch {
        return true;
    }
}

/**
 * What the page's own engine knows about the network, for every host --
 * a browser, the desktop shell, and the Android WebView only where its
 * shell's network callback is not registered (pageWatchesNetwork): the
 * `online`/`offline` events as they come, and `navigator.onLine` once at
 * boot when it says offline (the default the sessions start from is
 * online, so saying so again would be noise). A browser's "online" can be
 * wrong -- it means an interface is up, not that anything answers -- but
 * its "offline" is reliable, and that is the word that changes anything.
 * Installed once the backend is up (boot.ts), so `navigator.onLine` is
 * read then; a handler never throws.
 */
export function installNetworkWatch(store: Store, win: Pick<Window, 'addEventListener'> & { navigator?: { onLine?: boolean } } = globalThis as unknown as Window): void {
    const say = (on: boolean) =>
        tell(() => {
            store.backend.notify('conn', 'set_online', { online: on ? 1 : 0 });
            if (on) store.backend.notify('conn', 'network_changed', {});
        });
    win.addEventListener('online', () => say(true));
    win.addEventListener('offline', () => say(false));
    if (win.navigator?.onLine === false) say(false);
}

/** How long the page must stay hidden before the session is told the user is away (XEP-0352). */
export const CSI_HIDDEN_MS = 10_000;
/** How long the desktop window must stay unfocused, though visible, before the same. */
export const CSI_UNFOCUSED_MS = 60_000;

/** What `installCsiWatch` listens to and times with, apart for the tests. */
export interface CsiEnv {
    doc: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'> & { hasFocus?: () => boolean };
    win: Pick<Window, 'addEventListener' | 'removeEventListener'>;
    /** The desktop shell: its window's focus counts as well as its visibility. */
    desktop: boolean;
    now: () => number;
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (t: unknown) => void;
}

/**
 * XEP-0352 for the hosts whose shell does not say it: the browser and the
 * desktop app. Android's shell tells the backend itself (NetworkWatch.kt,
 * with `__anotherResumed`/`__anotherPaused` above as the fallback), but
 * nothing here ever did, so a desktop or browser session stayed "active"
 * for good and the server never held back presence for it -- which is what
 * let a transport's flood of presence reach a window nobody was looking at.
 *
 * The page hidden (a background tab, a minimised or tray-hidden window)
 * for `CSI_HIDDEN_MS`, or, on the desktop, the window unfocused for
 * `CSI_UNFOCUSED_MS`, sends `conn set_active 0`; back in view (and, on the
 * desktop, focused) sends `conn set_active 1` at once. The delays keep a
 * quick alt-tab from flipping the state. Only a change is said: the
 * sessions start active. The frame is Android's fallback's, without an
 * account, so the backend fans it out and remembers it for sessions built
 * later; a session keeps it across its own reconnects (connection.tcl's
 * `set_active`), so nothing is said again after a reconnect.
 *
 * @returns the uninstall.
 */
export function installCsiWatch(store: Store, opts: Partial<CsiEnv> & { desktop: boolean }): () => void {
    const env: CsiEnv = {
        doc: opts.doc ?? document,
        win: opts.win ?? window,
        desktop: opts.desktop,
        now: opts.now ?? (() => Date.now()),
        setTimeout: opts.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
        clearTimeout: opts.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)),
    };
    let active = true;
    let awaySince = 0;
    let timer: unknown;
    const say = (on: boolean) => {
        active = on;
        store.backend.notify('conn', 'set_active', { active: on ? 1 : 0 });
    };
    const hidden = () => env.doc.visibilityState === 'hidden';
    const unfocused = () => env.desktop && typeof env.doc.hasFocus === 'function' && !env.doc.hasFocus();
    const check = () => {
        if (timer !== undefined) env.clearTimeout(timer);
        timer = undefined;
        const isHidden = hidden();
        if (!isHidden && !unfocused()) {
            awaySince = 0;
            if (!active) say(true);
            return;
        }
        if (!active) return;
        const now = env.now();
        if (!awaySince) awaySince = now;
        const wait = Math.max(0, (isHidden ? CSI_HIDDEN_MS : CSI_UNFOCUSED_MS) - (now - awaySince));
        timer = env.setTimeout(() => {
            timer = undefined;
            if (active && (hidden() || unfocused())) say(false);
        }, wait);
    };
    // Focus and blur fire before the document's focus has settled in some
    // engines; a turn later reads it right.
    const later = () => void env.setTimeout(check, 0);
    env.doc.addEventListener('visibilitychange', check);
    if (env.desktop) {
        env.win.addEventListener('focus', later);
        env.win.addEventListener('blur', later);
    }
    check();
    return () => {
        if (timer !== undefined) env.clearTimeout(timer);
        timer = undefined;
        env.doc.removeEventListener('visibilitychange', check);
        env.win.removeEventListener('focus', later);
        env.win.removeEventListener('blur', later);
    };
}
