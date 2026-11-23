import { describe, expect, it } from 'vitest';
import { classify, uriFromHash } from '../src/state/deep-link.js';
import { registerXmppHandler, xmppHandlerUrl } from '../src/state/xmpp-handler.js';

/** A stand-in global: a browser tab (or a Tauri webview) at HREF, with or without registerProtocolHandler. */
function world(href: string, opts: { tauri?: boolean; handler?: boolean; secure?: boolean; throws?: boolean } = {}) {
    const calls: [string, string][] = [];
    const navigator: Record<string, unknown> = {};
    if (opts.handler !== false) {
        navigator.registerProtocolHandler = (scheme: string, url: string) => {
            if (opts.throws) throw new DOMException('refused', 'SecurityError');
            calls.push([scheme, url]);
        };
    }
    const g: Record<string, unknown> = { navigator, location: new URL(href), isSecureContext: opts.secure ?? true };
    if (opts.tauri) g.__TAURI_INTERNALS__ = {};
    return { g: g as unknown as typeof globalThis, calls };
}

describe('the web app as the xmpp: handler', () => {
    it("registers the app's /i/ route, %s in the fragment, beside the page it was opened at", () => {
        expect(xmppHandlerUrl('https://web.example/')).toBe('https://web.example/i/#%s');
        expect(xmppHandlerUrl('https://web.example/app/#chat')).toBe('https://web.example/app/i/#%s');
        const { g, calls } = world('https://web.example/');
        expect(registerXmppHandler(g)).toBe(true);
        expect(calls).toEqual([['xmpp', 'https://web.example/i/#%s']]);
    });

    it('offers nothing from the desktop or Android app, an insecure page, or a browser without the call', () => {
        for (const o of [{ tauri: true }, { secure: false }, { handler: false }]) {
            const { g, calls } = world('https://web.example/', o);
            expect(registerXmppHandler(g)).toBe(false);
            expect(calls).toEqual([]);
        }
        expect(registerXmppHandler(world('https://web.example/', { throws: true }).g)).toBe(false);
    });

    it('reads the invite link the browser hands the route back, encoded whole, as the join with its token', () => {
        const uri = 'xmpp:pond@mux.another.im?join;password=Zk3vQm9xT1bR4yW8nA2cEg';
        // What the browser puts for %s: the whole link percent-encoded.
        const hash = `#${encodeURIComponent(uri)}`;
        expect(uriFromHash(hash)).toBe(uri);
        expect(classify(uriFromHash(hash)!)).toMatchObject({ kind: 'join', jid: 'pond@mux.another.im', password: 'Zk3vQm9xT1bR4yW8nA2cEg' });
    });
});
