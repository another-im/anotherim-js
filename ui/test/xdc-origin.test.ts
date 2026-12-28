// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { XDC_BOOT_CSP, XDC_ORIGIN_CSP, XDC_RELAY_CSP, appsHost, isXdcOrigin, xdcOrigin } from '../src/protocol/xdc-origin.js';
import { SEAL_SCRIPT, bundleXdc, sealHtml } from '../src/protocol/webxdc.js';
import { directLink, directSession } from '../src/state/apphost-link.js';
import { XDC_ORIGINS_KEY, forgetLocal } from '../src/state/local-keys.js';
import { parseSite } from '../src/state/site.js';
import type { BootAsk } from '../src/state/xdc-origin.js';

const ID = 'a'.repeat(32);
const repo = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
const b64 = (s: string) => btoa(s);

describe('an app’s own origin', () => {
    it('is the instance under the deployment’s host, https but on localhost', () => {
        expect(xdcOrigin(ID, 'Apps.example.org')).toBe(`https://${ID}.apps.example.org`);
        expect(xdcOrigin(ID, 'apps.localhost:8000')).toBe(`http://${ID}.apps.localhost:8000`);
        for (const bad of ['', 'example', 'https://apps.example.org', 'apps.example.org/x', 'a b.example', '*.example.org', '10.0.0.1', "x.example.org;frame-src"]) {
            expect(appsHost(bad), bad).toBe('');
        }
        expect(xdcOrigin('not-an-instance', 'apps.example.org')).toBe('');
        expect(isXdcOrigin(`https://${ID}.apps.example.org`)).toBe(true);
        expect(isXdcOrigin(`http://${ID}.apps.example.org`)).toBe(false);
        expect(isXdcOrigin(`https://${ID}.apps.example.org/x`)).toBe(false);
        expect(isXdcOrigin('https://evil.example')).toBe(false);
    });

    it('is named by the first entry of site.json', () => {
        const entry = { domain: 'a.example', websocket: 'wss://a.example/ws' };
        expect(parseSite(JSON.stringify([{ ...entry, apps: 'apps.example' }]))[0]!.apps).toBe('apps.example');
        expect(parseSite(JSON.stringify([{ ...entry, apps: 'https://x' }]))).toEqual([entry]);
        expect(parseSite(JSON.stringify([entry, { ...entry, domain: 'b.example', apps: 'apps.example' }]))[1]!.apps).toBeUndefined();
    });

    it('has one policy wherever it is written', () => {
        expect(repo('ui/public/xdc-app/sw.js')).toContain(`"${XDC_ORIGIN_CSP}"`);
        expect(repo('docker/web-image.nginx.conf')).toContain(`"${XDC_RELAY_CSP}" always`);
        const said = (name: string) => new RegExp(`^${name} = (?:\\(\\n([^)]*)\\)|(.*))$`, 'm').exec(repo('tools/serve.py'))!;
        const joined = (name: string) => [...(said(name)[1] ?? said(name)[2]!).matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
        expect(joined('XDC_RELAY_CSP')).toBe(XDC_RELAY_CSP);
        expect(joined('XDC_BOOT_CSP')).toBe(XDC_BOOT_CSP);
        expect(repo('ui/public/xdc-app/sw.js')).toContain(`String.raw\`${SEAL_SCRIPT}\``);
        expect(repo('docker/web-image.apps.conf')).toContain(`"${XDC_BOOT_CSP}https://chat.example.org" always`);
    });

    it('has the script first in every page', () => {
        const seal = `<script>${SEAL_SCRIPT}</script>`;
        for (const page of ['<!-- a note --><p>x', '<html><head data-x="1"><title>t</title></head></html>', '<svg xmlns="http://www.w3.org/2000/svg"/>']) {
            expect(sealHtml(page)).toBe(seal + page);
            expect(bundleXdc(new Map([['index.html', new TextEncoder().encode(page)]]), '')).toMatch(/^<script>\(function seal\(/);
        }
        // Behind its doctype, or it would be a quirks page.
        const page = '<!-- a > b -->\n<!DOCTYPE html><p>x';
        expect(sealHtml(page)).toBe(`<!DOCTYPE html>${seal}${page}`);
        // One script: nothing in it ends it early.
        expect(SEAL_SCRIPT).not.toMatch(/<\/script/i);
    });
});

/** The app's origin's worker (ui/public/xdc-app/sw.js) over a cache of `files`. */
function worker(files: Record<string, Response>) {
    const on = new Map<string, (ev: unknown) => void>();
    const self = { location: { origin: `https://${ID}.apps.example.org` }, addEventListener: (k: string, f: (ev: unknown) => void) => on.set(k, f) };
    new Function('self', 'caches', repo('ui/public/xdc-app/sw.js'))(self, { open: async () => ({ match: async (p: string) => files[p]?.clone() }) });
    return async (path: string, mode = 'navigate', origin = self.location.origin): Promise<Response | null> => {
        let out: Promise<Response> | Response | null = null;
        on.get('fetch')!({ request: { url: origin + path, mode, method: 'GET', headers: new Headers() }, respondWith: (r: Promise<Response>) => (out = r) });
        return out;
    };
}

describe('the worker of an app’s own origin', () => {
    const html = (text: string, type = 'text/html') => new Response(text, { headers: { 'Content-Type': type } });
    const get = worker({ '/index.html': html('<!-- a note --><p>x'), '/a.svg': html('<svg/>', 'image/svg+xml'), '/b.xml': html('<a/>', 'application/xhtml+xml'), '/c.html': html('<p>', 'image/png, text/html') });

    it('puts the script first in each page it answers', async () => {
        const res = (await get('/index.html?x=1'))!;
        expect(await res.text()).toBe(`<script>${SEAL_SCRIPT}</script><!-- a note --><p>x`);
        expect(res.headers.get('Content-Security-Policy')).not.toMatch(/, sandbox$/);
        // Read by the app itself, a file is what it is.
        expect(await (await get('/index.html', 'cors'))!.text()).toBe('<!-- a note --><p>x');
    });

    it('gives a document of another kind no script and no origin', async () => {
        for (const p of ['/a.svg', '/b.xml', '/c.html', '/none']) {
            expect((await get(p))!.headers.get('Content-Security-Policy'), p).toMatch(/, sandbox$/);
            expect((await get(p, 'no-cors'))!.headers.get('Content-Security-Policy'), p).not.toMatch(/, sandbox$/);
        }
        expect((await get('/c.html'))!.headers.get('Content-Type')).toBe('image/png');
    });

    it('lets nothing but the loader to the network', async () => {
        for (const p of ['/xdc-app/boot.html', '/xdc-app/boot.js', '/xdc-app/sw.js']) expect(await get(p), p).toBeNull();
        for (const p of ['/xdc-app/x', '/xdc-app/boot.js?x=1']) expect((await get(p))!.status, p).toBe(404);
        expect((await get('/x', 'cors', 'https://evil.example'))!.type).toBe('error');
    });
});

describe('the relay page', () => {
    it('frames the place in the app it is told, on that origin alone', () => {
        const app = `https://${ID}.apps.example.org`;
        const src = (path: unknown): string => {
            document.body.innerHTML = '';
            let hear: ((ev: unknown) => void) | null = null;
            const parent = { postMessage: () => undefined };
            new Function('window', 'parent', 'location', 'document', 'addEventListener', repo('ui/public/xdc-relay.js'))({}, parent, { origin: 'https://web.example' }, document, (_k: string, f: (ev: unknown) => void) => (hear = f));
            const made = vi.spyOn(document.body, 'appendChild').mockImplementation((n) => n);
            hear!({ source: parent, origin: 'https://web.example', data: { xdcRelay: 'open', origin: app, path } });
            const frame = made.mock.calls[0]![0] as HTMLIFrameElement;
            made.mockRestore();
            return frame.getAttribute('src')!;
        };
        expect(src('')).toBe(`${app}/index.html`);
        expect(src('b/page.html?day=5#lunch')).toBe(`${app}/b/page.html?day=5#lunch`);
        for (const bad of ['/evil.example/x', '\\evil.example', 'xdc-app/boot.html', 'a/../xdc-app/boot.html', 7]) expect(src(bad), String(bad)).toBe(`${app}/index.html`);
    });
});

describe('the direct link with an apps host', () => {
    beforeEach(() => localStorage.clear());
    const files = [
        { name: 'index.html', mime: 'text/html', data: b64('<html><head></head></html>') },
        { name: 'webxdc.js', mime: 'text/javascript', data: b64('1') },
    ];
    const rig = (host = 'apps.example.org', ask = vi.fn(async (_o: string, a: BootAsk) => a.xdcBoot === 'install' && !!a.storage)) => ({
        ask,
        link: directLink(() => 'https://web.example/', false, async () => host, ask),
    });
    const known = () => JSON.parse(localStorage.getItem(XDC_ORIGINS_KEY) ?? '{}') as Record<string, string>;
    const silent = () => vi.fn(async () => Promise.reject(new Error('no answer')));

    it('installs the app on an origin of a random name and frames it through the relay page', async () => {
        const { link, ask } = rig();
        expect(await link.ownOrigin!(ID)).toBe(true);
        const origin = known()[ID]!;
        expect(isXdcOrigin(origin)).toBe(true);
        expect(origin).not.toContain(ID);
        const moved = vi.fn();
        const s = directSession(await link.open({ instance: ID, kind: 'xdc', title: 'x', files, storage: { a: '1' }, moved }))!;
        expect(s).toMatchObject({ relay: origin, frame: 'https://web.example/xdc-relay.html', bundle: '' });
        expect(moved).toHaveBeenCalledTimes(1);
        expect(ask.mock.calls.map((c) => [c[0], c[1].xdcBoot])).toEqual([[origin, 'check'], [origin, 'install']]);
        const install = ask.mock.calls[1]![1] as Extract<BootAsk, { xdcBoot: 'install' }>;
        expect(install.storage).toEqual({ a: '1' });
        expect(install.files.map((f) => [f.name, f.mime])).toEqual([['index.html', 'text/html'], ['webxdc.js', 'text/javascript']]);
        // The same one after a reload, whatever host site.json names by then.
        const later = rig('other.example.org');
        expect(await later.link.ownOrigin!(ID)).toBe(true);
        expect(later.ask.mock.calls[0]![0]).toBe(origin);
    });

    it('does not say the page’s copy went over when it did not', async () => {
        const { link } = rig(undefined, vi.fn(async () => false));
        await link.ownOrigin!(ID);
        const moved = vi.fn();
        await link.open({ instance: ID, kind: 'xdc', title: 'x', files, storage: { a: '1' }, moved });
        expect(moved).not.toHaveBeenCalled();
    });

    it('falls back to the one document with no host, one that does not answer, or in Safari', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const vendor = vi.spyOn(navigator, 'vendor', 'get').mockReturnValue('');
        for (const [{ link }, by] of [[rig(''), ''], [rig('apps.example.org', silent()), ''], [rig(), 'Apple Computer, Inc.']] as const) {
            vendor.mockReturnValue(by);
            expect(await link.ownOrigin!(ID)).toBe(false);
            const s = directSession(await link.open({ instance: ID, kind: 'xdc', title: 'x', files }))!;
            expect(s.relay).toBe('');
            expect(s.bundle).not.toBe('');
            expect(known()).toEqual({});
        }
        vendor.mockRestore();
    });

    it('never falls back for an app that lives on its origin', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await rig().link.ownOrigin!(ID);
        await expect(rig('apps.example.org', silent()).link.ownOrigin!(ID)).rejects.toThrow('No answer. Try again.');
        await expect(rig('', silent()).link.ownOrigin!(ID)).rejects.toThrow('No answer. Try again.');
        expect(Object.keys(known())).toEqual([ID]);
    });

    it('forgets the origins that were used, and keeps in mind one that could not be', async () => {
        const { link, ask } = rig();
        await link.forget!(ID);
        expect(ask).not.toHaveBeenCalled();
        await link.ownOrigin!(ID);
        const origin = known()[ID]!;
        // Start over drops the page's own entries first (storage.ts).
        forgetLocal();
        ask.mockRejectedValueOnce(new Error('offline'));
        await expect(link.forgetAll!()).rejects.toThrow('offline');
        expect(known()).toEqual({ [ID]: origin });
        // Where it is, though site.json names another host by now, or none.
        const later = rig('');
        await later.link.forgetAll!();
        expect(later.ask.mock.calls).toEqual([[origin, { xdcBoot: 'forget' }, 'https://web.example/']]);
        expect(known()).toEqual({});
    });
});
