import { certificatesByBrowser } from './certificates.js';
import { wireBool } from '../protocol/coerce.js';
import { t } from '../i18n/index.js';

/**
 * An account's route to its server, as libtacky stores it (`account add`,
 * `account set`, `register connect`, AccountInfo): `proxy` a SOCKS5 URL,
 * `socks5://[user:pass@]host:port`, or "" to dial directly; `tor` through
 * Tor at `proxy`, or at 127.0.0.1:9050 when it is ""; `i2p` through I2P's
 * SOCKS proxy at `proxy`, or at 127.0.0.1:4447 when it is "". `tor` and
 * `i2p` are never both true.
 *
 * Under any route the XMPP link names the server to the proxy and looks
 * nothing up itself, every HTTP transfer of the account goes the same way,
 * nothing falls back to a direct connection, and calls, group calls and
 * direct file transfers are refused. The web twin of what anotherim-qt's
 * RouteChooser and `AccountsModel::routeOf` do, with I2P beside Tor.
 */
export interface Route {
    proxy: string;
    tor: boolean;
    i2p: boolean;
}

/** The choice a route is drawn as. */
export type RouteKind = 'direct' | 'tor' | 'i2p' | 'proxy';

export const DIRECT: Route = Object.freeze({ proxy: '', tor: false, i2p: false });

/**
 * A proxy chosen with no address yet: a URL libtacky refuses ("Invalid proxy:
 * no port"), never '', which is how it stores a direct connection. So a choice
 * left half made stays a proxy's wherever the route is handed on, and what
 * nobody checked is refused instead of connecting directly.
 */
export const NO_ADDRESS = 'socks5://';

/** Where Tor and I2P listen when the route names no address: libtacky's defaults. */
export const TOR_DEFAULT = '127.0.0.1:9050';
export const I2P_DEFAULT = '127.0.0.1:4447';

/** A stored row's or a wire answer's route; absent columns are direct. */
export function routeOf(row: { proxy?: unknown; tor?: unknown; i2p?: unknown } | null | undefined): Route {
    if (!row) return DIRECT;
    const tor = wireBool(row.tor);
    return { proxy: String(row.proxy ?? '').trim(), tor, i2p: !tor && wireBool(row.i2p) };
}

/** Which choice a route is: Tor, I2P, a proxy of its own, or none. */
export function routeKind(r: Route): RouteKind {
    if (r.tor) return 'tor';
    if (r.i2p) return 'i2p';
    return r.proxy !== '' ? 'proxy' : 'direct';
}

export function sameRoute(a: Route, b: Route): boolean {
    return a.proxy === b.proxy && a.tor === b.tor && a.i2p === b.i2p;
}

/**
 * Where the route goes, as the account page names it: host:port with the
 * scheme and any login dropped, Tor's or I2P's default when no address is
 * given; "" when direct (`AccountsModel::routeOf`).
 */
export function routeAddress(r: Route): string {
    let url = r.proxy;
    if (url === '') return r.tor ? TOR_DEFAULT : r.i2p ? I2P_DEFAULT : '';
    url = url.replace(/^socks5:\/\//i, '');
    const at = url.lastIndexOf('@');
    return at < 0 ? url : url.slice(at + 1);
}

/**
 * The route as one SOCKS5 URL, for a request of no account (`http request`'s
 * `proxy`), which knows neither Tor nor I2P by name; "" when direct.
 */
export function routeProxy(r: Route): string {
    return routeKind(r) === 'direct' ? '' : r.proxy || `socks5://${routeAddress(r)}`;
}

/**
 * The fields `account add` and `register connect` take for a route, only
 * those that differ from direct: an account made without them dials
 * directly, and a backend that does not know a field never sees it.
 */
export function routeFields(r: Route): { proxy?: string; tor?: boolean; i2p?: boolean } {
    const out: { proxy?: string; tor?: boolean; i2p?: boolean } = {};
    if (r.proxy) out.proxy = r.proxy;
    if (r.tor) out.tor = true;
    else if (r.i2p) out.i2p = true;
    return out;
}

/**
 * What keeps a chosen route from being set, in words, '' for nothing: the
 * address missing under a proxy, or one libtacky would refuse
 * (`tacky::xmpp::proxy::parse`: `socks5://[user[:password]@]host:port`).
 */
export function routeProblem(r: Route, kind: RouteKind | 'choose' = routeKind(r)): string {
    if (kind === 'choose') return t('Choose how to connect.');
    if (kind === 'direct' || (r.proxy === '' && kind !== 'proxy')) return '';
    if (r.proxy === '' || r.proxy === NO_ADDRESS) return t('Enter the address, as socks5://host:port.');
    const at = r.proxy.lastIndexOf('@');
    const host = /^socks5:\/\//.test(r.proxy) ? (at < 0 ? r.proxy.slice('socks5://'.length) : r.proxy.slice(at + 1)) : '';
    const port = /^(?:\[[^\]]+\]|[^:/?#[\]]+):(\d+)$/.exec(host)?.[1];
    return port && Number(port) >= 1 && Number(port) <= 65535 ? '' : t('Write the address as socks5://host:port.');
}

/**
 * Whether no route can be chosen here: the browser tab, whose backend has
 * no sockets -- the page's own WebSocket dials, and no proxy applies. The
 * same test as the certificates' (`certificatesByBrowser`): only Tacky in
 * the desktop or Android shell dials for itself.
 */
export function routesByBrowser(g: object = globalThis): boolean {
    return certificatesByBrowser(g);
}

/**
 * Whether the account reaches its server only by a WebSocket (RFC 7395):
 * the browser tab again, the same test. There no host, port or TLS mode
 * applies -- libtacky dials the WebSocket URL given, or the one the
 * domain's host-meta names -- so the forms ask for the URL alone and keep
 * whatever host, port and mode an account has stored as they are.
 */
export function webSocketOnly(g: object = globalThis): boolean {
    return certificatesByBrowser(g);
}

