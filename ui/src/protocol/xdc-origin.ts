import { APP_CSP, FRAME_SANDBOX, NO_RTC_SCRIPT, isInstance } from './webxdc.js';

/*
 * A webxdc app's own origin in a browser tab (docs/webxdc.md "An origin of
 * its own"): `https://<instance>.<apps host>`, where the deployment has such
 * a host (`apps` in its site.json, state/site.ts).
 */

/** The page of ours that frames the app's origin (ui/public/xdc-relay.html). */
export const XDC_RELAY_PAGE = 'xdc-relay.html';

/** What the relay page is served with (tools/serve.py, docker/web-image.nginx.conf); its script narrows `frame-src` to the one origin. */
export const XDC_RELAY_CSP =
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** What the app's files are served with (ui/public/xdc-app/sw.js); `frame-ancestors` is added there. */
export const XDC_ORIGIN_CSP = `${APP_CSP}; object-src 'none'; base-uri 'self'; form-action 'self'; sandbox ${FRAME_SANDBOX} allow-same-origin`;

/** The host apps have their origins under, as a site.json may give it, else ''. */
export function appsHost(value: unknown): string {
    if (typeof value !== 'string' || value.length > 200) return '';
    const host = value.toLowerCase();
    return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*(:\d{1,5})?$/.test(host) ? host : '';
}

/** An instance's origin under `host`: https, or http on `*.localhost`. */
export function xdcOrigin(instance: string, host: string): string {
    const h = appsHost(host);
    if (!h || !isInstance(instance)) return '';
    return `${/\.localhost(:\d+)?$/.test(h) ? 'http' : 'https'}://${instance}.${h}`;
}

/** Whether `origin` is one `xdcOrigin` makes. */
export function isXdcOrigin(origin: string): boolean {
    const m = /^https?:\/\/([0-9a-f]{32})\.(.+)$/.exec(origin);
    return !!m && xdcOrigin(m[1]!, m[2]!) === origin;
}

/** A page of the app with NO_RTC_SCRIPT first; its other bytes as they are, whatever their encoding. */
export function sealPage(page: Uint8Array): Uint8Array {
    let text = '';
    for (let i = 0; i < page.length; i += 0x8000) text += String.fromCharCode(...page.subarray(i, i + 0x8000));
    const at = (/<head(\s[^>]*)?>/i.exec(text) ?? /<html(\s[^>]*)?>/i.exec(text) ?? /^[^<]*<!doctype[^>]*>/i.exec(text)) as RegExpExecArray | null;
    const cut = at ? at.index + at[0].length : 0;
    const script = new TextEncoder().encode(`<script>${NO_RTC_SCRIPT}</script>`);
    const out = new Uint8Array(page.length + script.length);
    out.set(page.subarray(0, cut));
    out.set(script, cut);
    out.set(page.subarray(cut), cut + script.length);
    return out;
}
