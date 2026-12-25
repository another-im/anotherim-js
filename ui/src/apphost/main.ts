import './chrome.js';
import type { AimApphostChrome } from './chrome.js';
import { Joiner, pieces } from './protocol.js';
import { appWindowShell } from './window-shell.js';
import { useWindowShell } from '../state/window-frame.js';
import { installWindowFrame } from '../views/window-controls.js';

/*
 * ui/apphost.html's script: the chrome in a window of its own, the desktop
 * shell's `app-N` window or the Android shell's AppHostActivity. Its query
 * says `kind`, `label` and (desktop) `frame`; everything else comes from
 * the main page through the shell:
 *
 * - desktop: `apphost_post({message})` up, and the messages down through a
 *   Channel handed over once by `apphost_attach` (an `app-*` window has no
 *   event permission at all: `listen` would hear every window's traffic);
 * - Android: the `AppHostNative` object `addWebMessageListener` put in
 *   this page alone (`postMessage` up, `onmessage` down).
 *
 * On the desktop the chrome is its window's title bar too, as the main
 * page is (window-shell.ts, `apphost_window`).
 *
 * No store, no catalogue, no libtacky: this page is the chrome and nothing more.
 */

interface NativeLink {
    post(message: string): void;
    start(receive: (message: string) => void): Promise<void>;
    /** The desktop: an act on the chrome's own window (`apphost_window`). */
    window?(act: string): Promise<unknown>;
}

interface AndroidPort {
    postMessage(message: string): void;
    onmessage: ((ev: { data: unknown }) => void) | null;
}

function android(): NativeLink | null {
    const port = (globalThis as { AppHostNative?: AndroidPort }).AppHostNative;
    if (!port || typeof port.postMessage !== 'function') return null;
    return {
        post: (m) => port.postMessage(m),
        start: async (receive) => {
            port.onmessage = (ev) => {
                if (typeof ev.data === 'string') receive(ev.data);
            };
        },
    };
}

/**
 * The desktop shell's per-window secret, in this page's own query: every
 * call of the chrome carries it, and the frame never learns it (the iframe
 * sends no referrer).
 */
function token(): Record<string, string> {
    const t = new URLSearchParams(location.search).get('token');
    return t ? { token: t } : {};
}

function tauri(): NativeLink | null {
    if (!('__TAURI_INTERNALS__' in globalThis)) return null;
    const core = import('@tauri-apps/api/core');
    // One call at a time: the shell runs each on a thread of its own, and two at once could overtake.
    let posting: Promise<unknown> = Promise.resolve();
    return {
        post: (m) => {
            posting = posting
                .then(() => core)
                .then(({ invoke }) => invoke('apphost_post', { message: m, ...token() }))
                .catch((err: unknown) => console.error('apphost: post failed', err));
        },
        start: async (receive) => {
            const { invoke, Channel } = await core;
            const events = new Channel<string>();
            events.onmessage = (m) => {
                if (typeof m === 'string') receive(m);
            };
            await invoke('apphost_attach', { events, ...token() });
        },
        window: async (act) => (await core).invoke('apphost_window', { act, ...token() }),
    };
}

/**
 * The page's own layout, apphost.html's <style>, set from here as well: a
 * policy that refuses that element (Android served the page under another
 * read's style nonce, #245) must not leave the chrome its content's height
 * and the app's frame the 150 px a frame has by default.
 */
function fillWindow(doc: Document): void {
    for (const el of [doc.documentElement, doc.body]) {
        el.style.margin = '0';
        el.style.height = '100%';
        el.style.overflow = 'hidden';
    }
    doc.body.style.display = 'flex';
}

async function boot(): Promise<void> {
    fillWindow(document);
    const q = new URLSearchParams(location.search);
    const native = android() ?? tauri();
    const act = native?.window;
    // Before the chrome is made: it asks for the frame as it is drawn.
    if (act) useWindowShell(() => appWindowShell(act, () => chrome.requestClose()));
    const chrome = document.createElement('aim-apphost-chrome') as AimApphostChrome;
    chrome.frame = q.get('frame') ?? '';
    // A gateway's web app: an https page whose frame waits for the bridge (telegram-bridge.ts).
    chrome.kind = q.get('kind') === 'web' ? 'web' : 'xdc';
    // Over the side pane, whose header is the page's (state/apphost-pane.ts).
    chrome.noHeader = q.get('header') === '0';
    if (!native) {
        document.body.textContent = 'This page is opened by another.im only.';
        return;
    }
    // Down first, so nothing the main page answers to `ready` is missed.
    // Both ways a long message goes in pieces (protocol.ts `pieces`).
    const joiner = new Joiner();
    await native.start((m) => {
        const whole = joiner.take(m);
        if (whole !== null) chrome.receive(whole);
    });
    chrome.link = {
        post: (m) => {
            for (const piece of pieces(m)) native.post(piece);
        },
    };
    if (act) installWindowFrame();
    document.body.append(chrome);
}

void boot();
