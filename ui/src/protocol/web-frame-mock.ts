/*
 * The mock and dev builds' copy of the web build's relay page
 * (public/web-frame.html and web-frame.js, docs/webapps.md): the same page,
 * which also frames the mock's demo web app on loopback http. A release
 * ships public/'s copy untouched, https alone, no loopback named anywhere
 * (test/web-frame-build.test.ts). Used by vite.config.ts alone; never in
 * the page's bundle.
 */

/** The loopback hosts the mock's demo app answers on. */
export const MOCK_HTTP_HOSTS = ['localhost', '127.0.0.1'];

const HTML_FROM = 'frame-src https:;';
const JS_FROM = 'var HTTP_HOSTS = [];';

/** web-frame.html for the mock and dev builds: its policy frames loopback http too. */
export function mockWebFrameHtml(html: string): string {
    if (!html.includes(HTML_FROM)) throw new Error(`web-frame.html has no "${HTML_FROM}" to widen`);
    return html.replace(HTML_FROM, `frame-src https: ${MOCK_HTTP_HOSTS.map((h) => `http://${h}:*`).join(' ')};`);
}

/** web-frame.js for the mock and dev builds: plain http to the loopback hosts taken when the chrome says so. */
export function mockWebFrameJs(js: string): string {
    if (!js.includes(JS_FROM)) throw new Error(`web-frame.js has no "${JS_FROM}" to fill`);
    return js.replace(JS_FROM, `var HTTP_HOSTS = ${JSON.stringify(MOCK_HTTP_HOSTS)};`);
}
