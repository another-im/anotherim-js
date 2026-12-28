import { APP_CSP, FRAME_SANDBOX, isInstance } from './webxdc.js';

/*
 * A webxdc app's own origin in a browser tab (docs/webxdc.md "An origin of
 * its own"): `https://<name>.<apps host>`, where the deployment has such a
 * host (`apps` in its site.json, state/site.ts).
 */

/** The page of ours that frames the app's origin (ui/public/xdc-relay.html). */
export const XDC_RELAY_PAGE = 'xdc-relay.html';

/** What the relay page is served with (tools/serve.py, docker/web-image.nginx.conf); its script narrows `frame-src` to the one origin. */
export const XDC_RELAY_CSP =
    "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/** What the loader on the app's origin is served with (tools/serve.py, docker/web-image.apps.conf); the sites that may frame it follow. */
export const XDC_BOOT_CSP = "default-src 'none'; script-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ";

/** What the app's files are served with (ui/public/xdc-app/sw.js); `frame-ancestors` is added there. */
export const XDC_ORIGIN_CSP = `${APP_CSP}; object-src 'none'; base-uri 'self'; form-action 'self'; sandbox ${FRAME_SANDBOX} allow-same-origin`;

/** The host apps have their origins under, as a site.json may give it, else ''. */
export function appsHost(value: unknown): string {
    if (typeof value !== 'string' || value.length > 200) return '';
    const host = value.toLowerCase();
    return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z][a-z0-9-]*(:\d{1,5})?$/.test(host) ? host : '';
}

/** 32 random hex digits. */
export function randomName(): string {
    return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The origin of that name (`randomName`) under `host`: https, or http on `*.localhost`. */
export function xdcOrigin(name: string, host: string): string {
    const h = appsHost(host);
    if (!h || !isInstance(name)) return '';
    return `${/\.localhost(:\d+)?$/.test(h) ? 'http' : 'https'}://${name}.${h}`;
}

/** Whether `origin` is one `xdcOrigin` makes. */
export function isXdcOrigin(origin: string): boolean {
    const m = /^https?:\/\/([0-9a-f]{32})\.(.+)$/.exec(origin);
    return !!m && xdcOrigin(m[1]!, m[2]!) === origin;
}
