import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOCK_HTTP_HOSTS, mockWebFrameHtml, mockWebFrameJs } from '../src/protocol/web-frame-mock.js';

/*
 * The web build's relay page for a gateway's web app (public/web-frame.html
 * and .js, docs/webapps.md): what a release ships frames https alone and
 * names no loopback host; only the mock and dev builds' copy
 * (vite.config.ts mockMiniApp, src/protocol/web-frame-mock.ts) frames the
 * mock's demo app on loopback http. The servers' header copies of its policy
 * say the same as the release's.
 */

const ui = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ui, p), 'utf8');
const HTML = read('public/web-frame.html');
const JS = read('public/web-frame.js');
const LOOPBACK = /localhost|127\.0\.0\.1/;

/** web-frame.js run in a pretend window: which address it frames for a parent's `open`. */
function framed(js: string, url: string, loopback: boolean): string | null {
    const listeners: Array<(ev: { source: unknown; origin: string; data: unknown }) => void> = [];
    const parent = { postMessage: () => undefined };
    let src: string | null = null;
    const doc = {
        createElement: () => ({ setAttribute: () => undefined, set src(v: string) { src = v; }, contentWindow: {} }),
        body: { appendChild: () => undefined },
    };
    const win = { addEventListener: (_t: string, fn: (typeof listeners)[number]) => listeners.push(fn) };
    new Function('addEventListener', 'location', 'parent', 'window', 'document', 'URL', js)(
        win.addEventListener, { origin: 'https://web.example' }, parent, win, doc, URL,
    );
    for (const l of listeners) l({ source: parent, origin: 'https://web.example', data: { webFrame: 'open', url, loopback } });
    return src;
}

describe("the web build's relay page", () => {
    it('as a release ships it: https alone, no loopback host named anywhere', () => {
        expect(HTML).not.toMatch(LOOPBACK);
        expect(JS).not.toMatch(LOOPBACK);
        expect(/content="[^"]*frame-src ([^;"]*);/.exec(HTML)![1]).toBe('https:');
    });

    it('refuses any http page, whatever the chrome says', () => {
        expect(framed(JS, 'https://shop.example/app', false)).toBe('https://shop.example/app');
        expect(framed(JS, 'http://localhost:8000/mock-miniapp.html', true)).toBeNull();
        expect(framed(JS, 'http://127.0.0.1:8000/mock-miniapp.html', true)).toBeNull();
        expect(framed(JS, 'http://shop.example/', true)).toBeNull();
    });

    it("the mock and dev builds' copy also frames the demo app on loopback http, when the chrome says so", () => {
        const html = mockWebFrameHtml(HTML);
        const js = mockWebFrameJs(JS);
        expect(/content="[^"]*frame-src ([^;"]*);/.exec(html)![1]).toBe(`https: ${MOCK_HTTP_HOSTS.map((h) => `http://${h}:*`).join(' ')}`);
        expect(framed(js, 'http://localhost:8000/mock-miniapp.html', true)).toBe('http://localhost:8000/mock-miniapp.html');
        expect(framed(js, 'http://127.0.0.1:8000/mock-miniapp.html', true)).toBe('http://127.0.0.1:8000/mock-miniapp.html');
        expect(framed(js, 'http://localhost:8000/mock-miniapp.html', false)).toBeNull();
        expect(framed(js, 'http://shop.example/', true)).toBeNull();
    });

    it('fails loudly when the release copy no longer has what the mock copy rewrites', () => {
        expect(() => mockWebFrameHtml(HTML.replace('frame-src https:;', 'frame-src https: x;'))).toThrow();
        expect(() => mockWebFrameJs(JS.replace('var HTTP_HOSTS = [];', ''))).toThrow();
    });

    it("the servers' header copies of its policy frame https alone", () => {
        const nginx = read('../docker/web-image.nginx.conf');
        const block = /location = \/web-frame\.html \{[\s\S]*?\n {8}\}/.exec(nginx)![0];
        expect(block).toContain('frame-src https:;');
        expect(block).not.toMatch(LOOPBACK);
        const serve = read('../tools/serve.py');
        const csp = /WEB_FRAME_CSP = \(([\s\S]*?)\n\)/.exec(serve)![1]!;
        expect(csp).toContain('frame-src https:;');
        expect(csp).not.toMatch(LOOPBACK);
    });
});
