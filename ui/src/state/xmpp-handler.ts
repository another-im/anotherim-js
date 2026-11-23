import { certificatesByBrowser } from './certificates.js';

/*
 * The web app as the browser's `xmpp:` handler (the user's ruling of
 * 2026-11-23: invite links are `xmpp:` URIs only, never https ones). A
 * browser tab registers the page's `/i/` route, whose fragment carries the
 * link (`/i/#xmpp%3Aroom%40mux.example%3Fjoin%3Bpassword%3D…`): the web
 * servers send `/i/` to the app with the fragment kept, and the shell's
 * deep link (state/deep-link.ts, `uriFromHash`) reads it, decoded once.
 * The desktop and Android apps have their own scheme handlers.
 */

/** The handler's URL template: the app's `i/` route beside the page, `%s` in the fragment. */
export function xmppHandlerUrl(page: string): string {
    return `${new URL('i/', page).href}#%s`;
}

/**
 * Offer the browser this page as the `xmpp:` handler: a browser tab in a
 * secure context only, once per start (the browser asks the user, and
 * keeps the answer). False when nothing was offered.
 */
export function registerXmppHandler(g: typeof globalThis = globalThis): boolean {
    if (!certificatesByBrowser(g)) return false;
    const nav = g.navigator as Navigator | undefined;
    const loc = g.location as Location | undefined;
    if (!nav || !loc || typeof nav.registerProtocolHandler !== 'function') return false;
    if (g.isSecureContext === false) return false;
    if (!/^https?:$/.test(loc.protocol)) return false;
    try {
        nav.registerProtocolHandler('xmpp', xmppHandlerUrl(loc.href));
        return true;
    } catch {
        return false;
    }
}
