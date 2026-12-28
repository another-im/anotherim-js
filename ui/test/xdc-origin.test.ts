// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { XDC_ORIGIN_CSP, XDC_RELAY_CSP, appsHost, isXdcOrigin, sealPage, xdcOrigin } from '../src/protocol/xdc-origin.js';
import { NO_RTC_SCRIPT } from '../src/protocol/webxdc.js';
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
        expect(repo('docker/web-image.apps.conf')).toContain(`"${joined('XDC_BOOT_CSP')}https://chat.example.org" always`);
    });

    it('takes WebRTC off a page before its own scripts, its bytes else unchanged', () => {
        const page = new Uint8Array([...new TextEncoder().encode('<!doctype html><html><head data-x="1"><title>'), 0xe9, 0xff, ...new TextEncoder().encode('</title></head></html>')]);
        const out = sealPage(page);
        const script = `<script>${NO_RTC_SCRIPT}</script>`;
        const text = Array.from(out, (b) => String.fromCharCode(b)).join('');
        expect(text).toContain(`<head data-x="1">${script}<title>`);
        expect(text.replace(script, '')).toBe(Array.from(page, (b) => String.fromCharCode(b)).join(''));
        // Never before the doctype: that would be quirks mode.
        expect(new TextDecoder().decode(sealPage(new TextEncoder().encode('<!DOCTYPE html><p>x')))).toMatch(/^<!DOCTYPE html><script>/);
    });
});

describe('the direct link with an apps host', () => {
    beforeEach(() => localStorage.clear());
    const files = [
        { name: 'index.html', mime: 'text/html', data: b64('<html><head></head></html>') },
        { name: 'webxdc.js', mime: 'text/javascript', data: b64('1') },
    ];
    const rig = (host = 'apps.example.org', ask = vi.fn(async (_o: string, _a: BootAsk) => undefined)) => ({
        ask,
        link: directLink(() => 'https://web.example/', false, async () => host, ask),
    });

    it('installs the app on its origin and frames it through the relay page', async () => {
        const { link, ask } = rig();
        expect(await link.ownOrigin!(ID)).toBe(true);
        const s = directSession(await link.open({ instance: ID, kind: 'xdc', title: 'x', files, storage: { a: '1' } }))!;
        expect(s).toMatchObject({ relay: `https://${ID}.apps.example.org`, frame: 'https://web.example/xdc-relay.html', bundle: '' });
        expect(ask.mock.calls.map((c) => c[1].xdcBoot)).toEqual(['check', 'install']);
        const install = ask.mock.calls[1]![1] as Extract<BootAsk, { xdcBoot: 'install' }>;
        expect(install.storage).toEqual({ a: '1' });
        expect(new TextDecoder().decode(install.files[0]!.bytes)).toContain(NO_RTC_SCRIPT);
        expect(install.files[1]).toMatchObject({ name: 'webxdc.js', mime: 'text/javascript; charset=utf-8' });
    });

    it('falls back to the one document with no host, or one that does not answer', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const silent = vi.fn(async () => Promise.reject(new Error('no answer')));
        for (const { link } of [rig(''), rig('apps.example.org', silent)]) {
            expect(await link.ownOrigin!(ID)).toBe(false);
            const s = directSession(await link.open({ instance: ID, kind: 'xdc', title: 'x', files }))!;
            expect(s.relay).toBe('');
            expect(s.frame).toBe(`https://web.example/xdc-frame.html#${ID}`);
            expect(s.bundle).not.toBe('');
        }
    });

    it('forgets the origins that were used, and keeps in mind one that could not be', async () => {
        const { link, ask } = rig();
        await link.forget!(ID);
        expect(ask).not.toHaveBeenCalled();
        await link.ownOrigin!(ID);
        await link.open({ instance: ID, kind: 'xdc', title: 'x', files });
        // Start over drops the page's own entries first (storage.ts).
        forgetLocal();
        ask.mockRejectedValueOnce(new Error('offline'));
        await expect(link.forgetAll!()).rejects.toThrow('offline');
        expect(JSON.parse(localStorage.getItem(XDC_ORIGINS_KEY)!)).toEqual([ID]);
        await link.forgetAll!();
        expect(ask.mock.calls.at(-1)![1]).toEqual({ xdcBoot: 'forget' });
        expect(JSON.parse(localStorage.getItem(XDC_ORIGINS_KEY) ?? '[]')).toEqual([]);
    });
});
