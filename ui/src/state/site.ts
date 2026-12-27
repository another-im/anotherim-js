import { DEFAULT_SERVER } from '../build-config.js';
import type { DeviceLoginUri } from '../protocol/xmpp-uri.js';
import { appsHost } from '../protocol/xdc-origin.js';
import { Observable } from './observable.js';
import { validServer } from './signin-methods.js';

/**
 * The deployment's own servers, from the `site.json` a web server may keep
 * beside the page (docs/building.md, Serving the browser client): a list of
 * `{"domain", "websocket"}`, the deployment's own domain first.
 *
 * Read in a browser tab alone (boot.ts asks; the apps never do), and for two
 * things:
 *
 * - the first domain stands where DEFAULT_SERVER would (`server`): the
 *   sign-in's and the sign-up's provider, the guest page's own server. The
 *   others are in the provider's list beside it (`servers`);
 * - a new account of exactly one of the domains is given that entry's
 *   WebSocket address (`websocketFor`), where the person, the sign-in link
 *   and the build name none, and keeps it as its own: the file gone or
 *   changed later is nothing to it. An account already here is left alone.
 *
 * The first entry's `apps`, where it has one, is the host webxdc apps have
 * origins of their own under (docs/webxdc.md "An origin of its own").
 *
 * Nothing waits for it at the start. No answer in time, a refusal, a page in
 * its place or a list that is none leaves everything as without it.
 */

export interface SiteEntry {
    domain: string;
    websocket: string;
    apps?: string;
}

/** How long the file may take, its body included. */
export const SITE_TIMEOUT_MS = 3000;
/** Entries read; the rest are ignored. */
export const SITE_MAX_ENTRIES = 20;
/** A longer file is none of ours. */
const SITE_MAX_LENGTH = 64 * 1024;

/** What a server sends JSON as: application/json, text/json, or a type ending in +json. */
const JSON_TYPE = /^(application|text)\/([^\s;]+\+)?json\s*(;|$)/i;

/** A server's name as an entry may give it, lower case, else ''. */
function domainOf(value: unknown): string {
    if (typeof value !== 'string' || value.length > 253) return '';
    const domain = value.toLowerCase();
    return domain === domain.trim() && validServer(domain) ? domain : '';
}

/** An address an entry may give: wss, or ws on `localhost`; no login and no fragment in it. Else ''. */
function websocketOf(value: unknown): string {
    if (typeof value !== 'string' || value.length > 2048 || !/^wss?:\/\/[^\s\\]+$/i.test(value)) return '';
    try {
        const u = new URL(value);
        if (u.username || u.password || u.hash || !u.hostname) return '';
        return u.protocol === 'wss:' || (u.protocol === 'ws:' && u.hostname === 'localhost') ? u.href : '';
    } catch {
        return '';
    }
}

/**
 * The entries of a `site.json`; throws where it is none. An entry with a
 * field amiss is left out, but for the first: which domain is the
 * deployment's own is then unknown, and the whole file goes.
 */
export function parseSite(text: string): SiteEntry[] {
    if (text.length > SITE_MAX_LENGTH) throw new Error('too long');
    let list: unknown;
    try {
        list = JSON.parse(text);
    } catch {
        throw new Error('not JSON');
    }
    if (!Array.isArray(list)) throw new Error('not a list');
    const out: SiteEntry[] = [];
    list.slice(0, SITE_MAX_ENTRIES).forEach((item: unknown, i) => {
        const e = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const domain = domainOf(e.domain);
        const websocket = websocketOf(e.websocket);
        const apps = i === 0 ? appsHost(e.apps) : '';
        if (domain && websocket) {
            if (!out.some((x) => x.domain === domain)) out.push({ domain, websocket, ...(apps ? { apps } : {}) });
        } else if (i === 0) throw new Error('its first entry is not valid');
    });
    if (!out.length) throw new Error('empty');
    return out;
}

export class Site extends Observable {
    #entries: readonly SiteEntry[] = [];
    #asked: Promise<void> | null = null;

    /** The server a sign-in or a sign-up names unless another is chosen. */
    get server(): string {
        return this.#entries[0]?.domain ?? DEFAULT_SERVER;
    }

    /** The servers to choose from by name, `server` first. */
    get servers(): readonly string[] {
        return this.#entries.length ? this.#entries.map((e) => e.domain) : [DEFAULT_SERVER];
    }

    /** The host webxdc apps have their own origins under, '' for none. */
    get apps(): string {
        return this.#entries[0]?.apps ?? '';
    }

    /** The WebSocket address the file gives for exactly this domain (or an account of it), '' for none. */
    websocketFor(address: string): string {
        const domain = address.split('/')[0]!.split('@').pop()!.toLowerCase();
        return this.#entries.find((e) => e.domain === domain)?.websocket ?? '';
    }

    /** Once the file has been read or given up on (at once where nobody asked). */
    get settled(): Promise<void> {
        return this.#asked ?? Promise.resolve();
    }

    /** Ask for the file, once a page. Never rejects. */
    ask(url: URL | string = new URL(`${import.meta.env.BASE_URL}site.json`, location.href), get: typeof fetch = fetch): Promise<void> {
        return (this.#asked ??= this.#read(url, get));
    }

    /** Go by these entries from here on. */
    use(entries: readonly SiteEntry[]): void {
        this.#entries = entries;
        this.changed();
    }

    async #read(url: URL | string, get: typeof fetch): Promise<void> {
        const stop = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const late = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error('no answer in time'));
                    stop.abort();
                }, SITE_TIMEOUT_MS);
            });
            // Never a kept copy; a redirect leads to something else than the file.
            const asked = get(url, { cache: 'no-store', redirect: 'error', signal: stop.signal }).then((res) => {
                if (!res.ok) throw new Error(String(res.status));
                if (!JSON_TYPE.test(res.headers.get('content-type') ?? '')) throw new Error('not sent as JSON');
                return res.text();
            });
            this.use(parseSite(await Promise.race([asked, late])));
        } catch (err) {
            console.info(`anotherim: no site.json used: ${err instanceof Error ? err.message : String(err)}`);
            return;
        } finally {
            clearTimeout(timer);
        }
        console.info(`anotherim: site.json: ${this.servers.join(', ')}`);
    }
}

/** This page's. */
export const site = new Site();

/** A sign-in code for an account new here: one that names no address gets the deployment's own for its domain. */
export function siteLogin(login: DeviceLoginUri, uri: string): DeviceLoginUri & { uri: string } {
    const ws = login.ws ? '' : site.websocketFor(login.jid);
    return ws ? { ...login, ws, uri: `${uri.trim().replace(/#.*$/, '')};ws=${encodeURIComponent(ws)}` } : { ...login, uri };
}
