import { t } from '../i18n/index.js';
import { asciiDomain } from '../protocol/jid.js';
import { parseXmppUri } from '../protocol/xmpp-uri.js';
import { androidShell } from './android-shell.js';
import type { Store } from './store.js';

/**
 * Following a link out of the app, and never navigating the app's own page.
 *
 * A message's addresses are links (`views/linkify.ts`), and a few views put
 * their own (the welcome screen's site, the distributor list, the shared
 * links of a chat). What a click on one may do depends on the host:
 *
 * - **the desktop shell** (Tauri over WebKitGTK): `target="_blank"` does
 *   nothing -- WebKitGTK answers a new window with null unless the embedder
 *   handles its `create` signal, and `app.rs` does not -- and a link
 *   without one would load the address *in the app's window*, the page and
 *   its backend gone. So every click on an `<a>` is taken here, and an
 *   http, https or mailto address goes to the shell's `link_open`, which
 *   hands it to the platform's opener (src-tauri/src/links.rs);
 * - **the Android app**: the same, through `AndroidShell.openLink`, an
 *   ACTION_VIEW intent for the browser (or the mail app) the user chose;
 *   an Android WebView with no multiple-window support loads a `_blank`
 *   link in itself, which is the same page lost;
 * - **a browser tab**: an http or https link with `target="_blank"` and
 *   `rel="noopener noreferrer"` is the browser's own to open, and a mailto
 *   link goes to the mail handler without the tab unloading; anything else
 *   that would load into this tab is opened in a new one, or not at all.
 *
 * An `xmpp:` link is the app's, and so is a Telegram link while a gateway
 * can open it (`takes`, telegram-open.ts): it goes to `onXmpp` (the shell's deep-link
 * path, `app-shell.ts`), which opens the chat or asks before joining.
 * Every other scheme -- `javascript:`, `file:`, `data:`, a relative path
 * into the app -- is refused where it would navigate: nothing builds one,
 * and nothing should follow one if something did.
 *
 * `window.open` is guarded the same way in the shells, for code that would
 * reach for it: an address goes out, and nothing loads in the window.
 */

export interface LinkHost {
    /** Open an http, https or mailto address outside the app; false when it could not be. */
    open(url: string): Promise<boolean>;
    /** An `xmpp:` URI, for the app itself. */
    onXmpp(uri: string): void;
    /**
     * Whether an address that is no `xmpp:` URI is the app's all the same: a
     * Delta Chat invite, while an account has it on (app-shell.ts), or a
     * Telegram link, while one is linked to it (telegram-open.ts). It goes
     * to `onXmpp` as an `xmpp:` link does; otherwise it is the browser's.
     */
    takes?: (url: string) => boolean;
    /** Whether the page runs inside one of the shells, where nothing may load in the window. */
    shell: boolean;
    /**
     * The question before a link marked `data-ask` (a web address in a
     * message, `views/linkify.ts`) leaves the app; true to go. Without one
     * such a link opens as any other.
     */
    ask?: (url: string) => Promise<boolean>;
}

/** A geo: URI of coordinates alone (RFC 5870, as `mapsUrl` writes it): the one other scheme the Android shell opens. */
export function isGeo(url: string): boolean {
    return /^geo:-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?(?:\?q=-?\d{1,3}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?)?$/i.test(url);
}

/** A tel: URI of digits alone, a + in front at most (RFC 3966's global or local number, no separators): what the shells open. */
export function isTel(url: string): boolean {
    return /^tel:\+?[0-9]{1,32}$/i.test(url);
}

/** The schemes that leave the app. */
const OUT = new Set(['http:', 'https:', 'mailto:']);

/** The address an anchor goes to, resolved; null for one with none. */
function targetOf(a: HTMLAnchorElement): URL | null {
    const raw = a.getAttribute('href');
    if (raw === null || raw === '') return null;
    try {
        return new URL(a.href || raw, location.href);
    } catch {
        return null;
    }
}

/** The anchor a click landed in, through shadow roots. */
function anchorOf(e: Event): HTMLAnchorElement | null {
    for (const node of e.composedPath()) {
        if (node instanceof HTMLAnchorElement && node.hasAttribute('href')) return node;
    }
    return null;
}

/** A download the page made itself (a backup, a saved file): left to the browser. */
function isOwnDownload(a: HTMLAnchorElement, url: URL): boolean {
    return a.hasAttribute('download') || url.protocol === 'blob:' || url.protocol === 'data:';
}

/** A click on a link inside the same page (`#top`): harmless anywhere. */
function isSamePage(url: URL): boolean {
    return url.origin === location.origin && url.pathname === location.pathname && url.search === location.search && url.hash !== '';
}

/**
 * What a click on `a` should do: `native` (let it be), `xmpp`, `open` (the
 * host's opener), or `block` (nothing, and nothing navigates).
 */
export function decide(a: HTMLAnchorElement, shell: boolean, takes?: (url: string) => boolean): { what: 'native' | 'xmpp' | 'open' | 'block'; url: string } {
    const url = targetOf(a);
    if (!url) return { what: 'native', url: '' };
    if (isOwnDownload(a, url) || isSamePage(url)) return { what: 'native', url: url.href };
    if (url.protocol === 'xmpp:') return { what: 'xmpp', url: a.getAttribute('href') ?? url.href };
    if (takes?.(a.getAttribute('href') ?? url.href)) return { what: 'xmpp', url: a.getAttribute('href') ?? url.href };
    // A place's "Open in maps" on Android (state/content.ts mapsUrl): the
    // shell's opener takes a geo: URI of numbers alone (Links.kt).
    if (url.protocol === 'geo:') return { what: shell && isGeo(url.href) ? 'open' : 'block', url: url.href };
    // A phone number of a profile card (views/contact-info.ts, state/vcard-profiles.ts telHref):
    // the dialer, or whatever the system has for tel:; digits alone, a + in front at most.
    // One marked `data-ask` (a vCard's number, a contact's word) asks first in a tab too.
    if (url.protocol === 'tel:') {
        return { what: !isTel(url.href) ? 'block' : shell || a.hasAttribute('data-ask') ? 'open' : 'native', url: url.href };
    }
    if (!OUT.has(url.protocol)) return { what: 'block', url: url.href };
    if (shell) return { what: 'open', url: url.href };
    // A link that asks first is never the browser's to follow at once.
    if (a.hasAttribute('data-ask')) return { what: 'open', url: url.href };
    // A tab: the browser opens a `_blank` web link itself, and a mailto
    // link without leaving the page.
    if (url.protocol === 'mailto:' || a.target === '_blank') return { what: 'native', url: url.href };
    return { what: 'open', url: url.href };
}

/**
 * Take every link click in `win` (and, in the shells, `window.open`); the
 * remover. A click is decided in the capture phase -- so no handler that
 * stops it on the way can let the window navigate -- and acted on when it
 * comes back up: a row in selection mode (`message-row.ts`) stops its tap
 * there, and a link tapped to select a message is not followed.
 */
export function installLinkGuard(win: Window, host: LinkHost): () => void {
    const pending = new WeakSet<Event>();
    const capture = (e: MouseEvent) => {
        if (e.type === 'auxclick' && e.button !== 1) return;
        const a = anchorOf(e);
        if (!a) return;
        const d = decide(a, host.shell, host.takes);
        if (d.what === 'native') return;
        e.preventDefault();
        pending.add(e);
    };
    const bubble = (e: MouseEvent) => {
        if (!pending.has(e)) return;
        pending.delete(e);
        const a = anchorOf(e);
        if (!a) return;
        const d = decide(a, host.shell, host.takes);
        if (d.what === 'xmpp') {
            // Words standing for an xmpp: address (a hidden link) ask first,
            // the address in the question.
            // An invite is asked about by the sheet it opens; a Telegram
            // link opens a chat and sends nothing.
            if (host.ask && a.hasAttribute('data-ask') && !host.takes?.(d.url)) {
                void host.ask(d.url).then((go) => {
                    if (go) host.onXmpp(d.url);
                });
            } else host.onXmpp(d.url);
        } else if (d.what === 'open' && host.ask && a.hasAttribute('data-ask')) {
            // The answer is the user's click on the dialog's button, so a
            // browser still counts the `window.open` behind it as theirs.
            void host.ask(d.url).then((go) => {
                if (go) void host.open(d.url);
            });
        } else if (d.what === 'open') void host.open(d.url);
    };
    win.addEventListener('click', capture, true);
    win.addEventListener('click', bubble);
    // A middle click opens a new window: in the shells there is none to be
    // had, in a tab the browser's own default is right for a web link.
    if (host.shell) {
        win.addEventListener('auxclick', capture, true);
        win.addEventListener('auxclick', bubble);
    }
    let restore = () => {};
    if (host.shell) {
        const original = win.open;
        win.open = function (url?: string | URL, target?: string, features?: string): Window | null {
            const href = url === undefined ? '' : String(url);
            if (href !== '') {
                let parsed: URL | null = null;
                try {
                    parsed = new URL(href, location.href);
                } catch {
                    parsed = null;
                }
                if (parsed && (parsed.protocol === 'xmpp:' || (parsed.protocol === 'tg:' && host.takes?.(href)))) {
                    host.onXmpp(href);
                    return null;
                }
                if (parsed && OUT.has(parsed.protocol)) {
                    void host.open(parsed.href);
                    return null;
                }
                if (!parsed || (parsed.protocol !== 'blob:' && parsed.protocol !== 'data:')) return null;
            }
            return original.call(win, url, target, features);
        };
        restore = () => {
            win.open = original;
        };
    }
    return () => {
        win.removeEventListener('click', capture, true);
        win.removeEventListener('click', bubble);
        win.removeEventListener('auxclick', capture, true);
        win.removeEventListener('auxclick', bubble);
        restore();
    };
}

/**
 * The question before a message's web address is opened: the whole address,
 * since the text of a link and the place it goes are the same here, but the
 * host is what a reader checks, so it is named apart. `here` for one the
 * app opens itself. `fromApp`: a WebXDC app's link, which leaves the app's
 * seal: the webxdc spec has the question warn of that.
 */
export function askToOpen(store: Pick<Store, 'ui'>, url: string, here = false, fromApp = false): Promise<boolean> {
    // A Telegram link from outside, by its https form, opened here (telegram-open.ts).
    if (here) return store.ui.confirm({ title: t('Open link?'), text: t('This opens {uri} in this app.', { uri: url }), confirm: t('Open') });
    if (/^xmpp:/iu.test(url)) {
        const ascii = asciiDomain(parseXmppUri(url)?.jid ?? '');
        return store.ui.confirm({
            title: t('Open link?'),
            text: t('This opens {uri} in this app.', { uri: ascii ? `${url} (${ascii})` : url }),
            confirm: t('Open'),
        });
    }
    if (/^mailto:/iu.test(url)) {
        return store.ui.confirm({
            title: t('Open link?'),
            text: t('This opens {url} in your mail app.', { url }),
            confirm: t('Open'),
        });
    }
    if (/^tel:/iu.test(url)) {
        // Some desktop handlers dial at once.
        const number = url.slice('tel:'.length);
        return store.ui.confirm({
            title: t('Call {number}?', { number }),
            text: t('This opens {number} in your phone or calling app.', { number }),
            confirm: t('Call'),
        });
    }
    let host = '';
    try {
        host = new URL(url).host;
    } catch {
        return Promise.resolve(false);
    }
    return store.ui.confirm({
        title: t('Open link?'),
        text: fromApp
            ? t('This opens {url} on {host}, an external website. It may compromise your privacy.', { url, host })
            : t('This opens {url} on {host} in your browser.', { url, host }),
        confirm: t('Open'),
    });
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

async function tauriInvoke(): Promise<Invoke> {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke as Invoke;
}

/**
 * The opener for this host: the Android shell's `openLink`, the desktop
 * shell's `link_open`, or a new tab. Tauri's API is imported on first use,
 * so a browser build never loads it.
 */
export function platformOpener(
    env: { tauri: boolean; android: ReturnType<typeof androidShell>; win: Pick<Window, 'open'> } = {
        tauri: '__TAURI_INTERNALS__' in globalThis,
        android: androidShell(),
        win: window,
    },
    load: () => Promise<Invoke> = tauriInvoke,
): (url: string) => Promise<boolean> {
    return async (url) => {
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        const shell = env.android;
        const tel = parsed.protocol === 'tel:' && isTel(parsed.href);
        if (!OUT.has(parsed.protocol) && !tel && !(shell && parsed.protocol === 'geo:' && isGeo(parsed.href))) return false;
        if (shell) {
            const answer = shell.openLink(parsed.href);
            if (answer.startsWith('error:')) {
                console.error('anotherim: could not open the link', answer);
                return false;
            }
            return true;
        }
        if (env.tauri) {
            try {
                await (await load())('link_open', { url: parsed.href });
                return true;
            } catch (err) {
                console.error('anotherim: could not open the link', err);
                return false;
            }
        }
        // `noopener` makes `window.open` answer null even when the tab opened.
        env.win.open(parsed.href, '_blank', 'noopener,noreferrer');
        return true;
    };
}
