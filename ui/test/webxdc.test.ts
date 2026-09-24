// @vitest-environment happy-dom
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { drafts } from '../src/state/drafts.js';
import '../src/protocol/mock/features.js';
import { Store } from '../src/state/store.js';
import { WebxdcApps, type FrameHost } from '../src/state/webxdc.js';
import { BUNDLE_CSP, FRAME_SANDBOX, WEBXDC_API, appIdOf, bundleXdc, isWebxdc, parseToml, readXdc, resolveInApp } from '../src/protocol/webxdc.js';
import { readZip } from '../src/protocol/zip.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import '../src/views/webxdc-card.js';
import type { AimWebxdcCard } from '../src/views/webxdc-card.js';
import '../src/views/webxdc.js';
import type { AimWebxdcSheet } from '../src/views/webxdc.js';

/*
 * XEP-0491 WebXDC on the page (WEBXDC.md §4): the zip reader and the
 * manifest, the bundle a browser runs the app as, and the controller between
 * the frame and tacky's `webxdc` module.
 */

const inflate = async (b: Uint8Array) => new Uint8Array(inflateRawSync(b));

// A zip writer just big enough for these tests: stored entries, no compression.
function crc32(bytes: Uint8Array): number {
    let c = ~0;
    for (const b of bytes) {
        c ^= b;
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
}

function zip(files: Record<string, string | Uint8Array>): Uint8Array {
    const enc = new TextEncoder();
    const locals: Uint8Array[] = [];
    const dirs: Uint8Array[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const data = typeof content === 'string' ? enc.encode(content) : content;
        const nameBytes = enc.encode(name);
        const local = new Uint8Array(30 + nameBytes.length + data.length);
        const dv = new DataView(local.buffer);
        dv.setUint32(0, 0x04034b50, true);
        dv.setUint16(4, 20, true);
        dv.setUint16(8, 0, true);
        dv.setUint32(14, crc32(data), true);
        dv.setUint32(18, data.length, true);
        dv.setUint32(22, data.length, true);
        dv.setUint16(26, nameBytes.length, true);
        local.set(nameBytes, 30);
        local.set(data, 30 + nameBytes.length);
        const dir = new Uint8Array(46 + nameBytes.length);
        const dd = new DataView(dir.buffer);
        dd.setUint32(0, 0x02014b50, true);
        dd.setUint16(4, 20, true);
        dd.setUint16(6, 20, true);
        dd.setUint16(10, 0, true);
        dd.setUint32(16, crc32(data), true);
        dd.setUint32(20, data.length, true);
        dd.setUint32(24, data.length, true);
        dd.setUint16(28, nameBytes.length, true);
        dd.setUint32(42, offset, true);
        dir.set(nameBytes, 46);
        locals.push(local);
        dirs.push(dir);
        offset += local.length;
    }
    const dirSize = dirs.reduce((n, d) => n + d.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, dirs.length, true);
    ev.setUint16(10, dirs.length, true);
    ev.setUint32(12, dirSize, true);
    ev.setUint32(16, offset, true);
    const out = new Uint8Array(offset + dirSize + 22);
    let at = 0;
    for (const part of [...locals, ...dirs, eocd]) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

const APP = zip({
    'index.html': '<!doctype html><html><head><link rel="stylesheet" href="style.css"><script src="webxdc.js"></script></head><body><img src="./img/a.png"><script src="app.js"></script><a href="https://example.com">out</a></body></html>',
    'style.css': 'body { background: url(img/a.png); }',
    'app.js': 'fetch("data.json")',
    'data.json': '{"a":1}',
    'img/a.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    'manifest.toml': 'name = "Our Poll"\nsource_code_url = "https://example.com/src"\n[ignored]\nname = "no"',
    'icon.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
});

describe('the zip reader and the manifest', () => {
    it('lists the entries and reads their bytes', async () => {
        const entries = readZip(APP, inflate);
        expect(entries.map((e) => e.name).sort()).toEqual(['app.js', 'data.json', 'icon.png', 'img/a.png', 'index.html', 'manifest.toml', 'style.css']);
        expect(new TextDecoder().decode(await entries.find((e) => e.name === 'data.json')!.read())).toBe('{"a":1}');
        expect(() => readZip(new Uint8Array([1, 2, 3]), inflate)).toThrow(/not a zip/);
    });

    it('reads the manifest and the icon, and knows an app by its attachment', async () => {
        const xdc = await readXdc(APP, inflate);
        expect(xdc.manifest).toEqual({ name: 'Our Poll', source_code_url: 'https://example.com/src' });
        expect(xdc.icon.startsWith('data:image/png;base64,')).toBe(true);
        expect(xdc.hasIndex).toBe(true);
        expect(parseToml('a = "x\\"y"\nb = \'z\'\nc = true\nd = 3')).toEqual({ a: 'x"y', b: 'z', c: 'true' });
        expect(isWebxdc(attachment({ url: 'u', name: 'a.xdc', mime: '' }))).toBe(true);
        expect(isWebxdc(attachment({ url: 'u', name: 'a.zip', mime: 'application/webxdc+zip' }))).toBe(true);
        expect(isWebxdc(attachment({ url: 'u', name: 'a.zip', mime: '' }))).toBe(false);
        expect(resolveInApp('../x')).toBeNull();
        expect(resolveInApp('./a/../b.js?x#y', 'c')).toBe('c/b.js');
        expect(resolveInApp('https://x/y')).toBeNull();
    });

    it('bundles the app into one document with its files inlined and the API first', async () => {
        const xdc = await readXdc(APP, inflate);
        const html = bundleXdc(xdc, WEBXDC_API);
        expect(html).toContain('window.webxdc = {');
        expect(html).not.toMatch(/src="webxdc\.js"/);
        expect(html).not.toMatch(/src="app\.js"/);
        expect(html).toContain('<script>fetch("data.json")</script>');
        expect(html).not.toMatch(/<link[^>]*stylesheet/);
        expect(html).toContain('<style>body { background: url(data:image/png;base64,');
        expect(html).toContain('<img src="data:image/png;base64,');
        // What fetch() answers from, and a link out untouched for the host to ask about.
        expect(html).toContain('"data.json":"');
        expect(html).toContain('href="https://example.com"');
        expect(BUNDLE_CSP).toContain("connect-src 'none'");
        expect(BUNDLE_CSP).toContain('sandbox allow-scripts');
        expect(BUNDLE_CSP).not.toContain('allow-same-origin');
    });
});

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const INST = '018fe972-ea89-7f4b-90f8-729b85b7f32d';

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** The store on the mock, the app row pavel's fixture chat carries, and a frame that records what it is told. */
async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    const asked: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation((m, n, a) => {
        asked.push([m, n, a ?? {}]);
        return request(m, n, a);
    });
    store.attachmentBytes = async () => APP;
    const posted: Array<Record<string, unknown>> = [];
    const mounted: string[] = [];
    const host: FrameHost = {
        mode: 'browser',
        async mount(id) {
            mounted.push(id);
            return `xdc/${id}/index.html`;
        },
        async unmount() {},
    };
    const apps = new WebxdcApps(store, host, inflate);
    apps.attachFrame({ postMessage: (m: Record<string, unknown>) => posted.push(m) } as unknown as Window);
    await store.openChat(PAVEL);
    const row = store.state.messages.find((m) => m.content?.attachments?.some((a) => a.webxdc === INST))!;
    return { backend, store, apps, posted, mounted, sent, asked, row };
}

describe('the controller', () => {
    it('starts an app: the file read, tacky asked who we are and what happened, the frame mounted', async () => {
        const { backend, store, apps, posted, mounted, sent, asked, row } = await onMock();
        expect(row).toBeTruthy();
        await apps.start(row, row.content!.attachments![0]!);
        expect(asked.filter((f) => f[0] === 'webxdc').map((f) => [f[1], f[2]])).toEqual([
            ['self', { acc: ACC, chat: PAVEL }],
            ['updates', { acc: ACC, chat: PAVEL, instance: INST, since: 0 }],
        ]);
        expect(mounted).toHaveLength(1);
        expect(apps.run).toMatchObject({ name: 'Our Poll', instance: INST, src: `xdc/${mounted[0]}/index.html`, error: '' });
        expect(apps.info(row.content!.attachments![0]!.url)).toMatchObject({ name: 'Our Poll' });

        // The frame says ready and listens from serial 0: who it is, then what it missed (nothing yet).
        apps.handleFrameMessage({ webxdc: 'ready' });
        expect(posted.at(-1)).toMatchObject({ webxdc: 'init', selfAddr: 'xmpp:ann@another.im', selfName: 'ann' });
        apps.handleFrameMessage({ webxdc: 'listen', serial: 0 });
        expect(posted.at(-1)).toMatchObject({ webxdc: 'updates', max_serial: 0, list: [] });

        // Its own update goes to tacky as text; the event brings it back to
        // the frame and onto the row's card.
        apps.handleFrameMessage({ webxdc: 'sendUpdate', update: { payload: { v: 2 }, summary: '4 votes' } });
        expect(sent.filter((f) => f[0] === 'webxdc' && f[1] === 'send').map((f) => f[2])).toEqual([
            { acc: ACC, chat: PAVEL, instance: INST, payload: '{"v":2}', summary: '4 votes' },
        ]);
        await settle();
        const last = posted.at(-1) as { webxdc: string; max_serial: number; list: Array<{ serial: number; payload: string }> };
        expect(last).toMatchObject({ webxdc: 'updates', max_serial: 1 });
        expect(last.list[0]).toMatchObject({ serial: 1, payload: '{"v":2}', summary: '4 votes' });
        expect(apps.run).toMatchObject({ document: 'Lunch on Friday?', summary: '4 votes' });
        const att = store.state.messages.find((m) => m.timestamp === row.timestamp)!.content!.attachments![0]!;
        expect(att).toMatchObject({ summary: '4 votes', serial: 1 });

        // Another instance's event is not this run's.
        const before = posted.length;
        backend.notify('webxdc', 'send', { acc: ACC, chat: PAVEL, instance: 'other', payload: '9' });
        await settle();
        expect(posted.length).toBe(before);

        await apps.stop();
        expect(apps.run).toBeNull();
        await backend.stop();
    });

    it('sendToChat puts the words and the file into the composer and ends the run', async () => {
        const { backend, store, apps, row } = await onMock();
        await apps.start(row, row.content!.attachments![0]!);
        apps.handleFrameMessage({ webxdc: 'sendToChat', text: 'look at this', name: 'out.txt', base64: 'aGVsbG8=' });
        await settle();
        const d = drafts(store).get(ACC, PAVEL);
        expect(d.text).toBe('look at this');
        expect(d.tray.map((f) => f.name)).toEqual(['out.txt']);
        expect(apps.run).toBeNull();
        await backend.stop();
    });
});

describe('the card', () => {
    it('draws the name, the line and Start, which asks to start the app', async () => {
        const el = document.createElement('aim-webxdc-card') as AimWebxdcCard;
        el.attachment = attachment({ url: 'https://h/poll.xdc', name: 'Poll.xdc', mime: 'application/webxdc+zip', webxdc: INST, document: 'Lunch?', summary: '3 votes' });
        document.body.appendChild(el);
        await el.updateComplete;
        const text = el.shadowRoot!.textContent ?? '';
        expect(text).toContain('Poll.xdc');
        expect(text).toContain('Lunch? · 3 votes');
        let started: unknown = null;
        el.addEventListener('start-webxdc', (e) => (started = (e as CustomEvent).detail.attachment));
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.start')!.click();
        expect(started).toMatchObject({ webxdc: INST });
        el.remove();
    });
});

describe('the frame and its origin', () => {
    it('derives the instance from a host url, and only from the per-instance forms', () => {
        // The shell: one host per instance, on either platform spelling.
        expect(appIdOf('webxdc://m1abc-x9.localhost/index.html')).toBe('m1abc-x9');
        expect(appIdOf('http://webxdc.m1abc-x9.localhost/index.html')).toBe('m1abc-x9');
        expect(appIdOf('WEBXDC://M1ABC-X9.LOCALHOST/')).toBe('m1abc-x9');
        // The browser: the page's own origin under xdc/, sandboxed by its response.
        expect(appIdOf('https://host/app/xdc/m1abc-x9/index.html')).toBe('m1abc-x9');
        expect(appIdOf('xdc/m1abc-x9/index.html')).toBe('m1abc-x9');
        // The shared origin every app once had, and hosts that are not ours.
        expect(appIdOf('webxdc://localhost/m1abc-x9/index.html')).toBeNull();
        expect(appIdOf('webxdc://m1abc-x9.localhost.evil/index.html')).toBeNull();
        expect(appIdOf('https://example.com/index.html')).toBeNull();
        expect(appIdOf('webxdc://other.localhost/index.html')).not.toBe('m1abc-x9');
        // Two instances never share a host.
        const a = 'webxdc://a1.localhost/index.html';
        const b = 'webxdc://a2.localhost/index.html';
        expect(appIdOf(a)).not.toBe(appIdOf(b));
        // The one sandbox both hosts state.
        expect(FRAME_SANDBOX).toBe('allow-scripts allow-forms allow-modals');
        expect(BUNDLE_CSP.endsWith(`sandbox ${FRAME_SANDBOX}`)).toBe(true);
    });

    it('draws the frame sandboxed, without allow-same-origin, at the url the host mounted', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        store.attachmentBytes = async () => APP;
        const host: FrameHost = {
            mode: 'tauri',
            async mount(id) {
                return `webxdc://${id}.localhost/index.html`;
            },
            async unmount() {},
        };
        // The sheet asks the store for the feature's controller; this one is it.
        const apps = store.feature('webxdc', () => new WebxdcApps(store, host, inflate));
        await store.begin();
        await store.openChat(PAVEL);
        const row = store.state.messages.find((m) => m.content?.attachments?.some((a) => a.webxdc === INST))!;
        await apps.start(row, row.content!.attachments![0]!);
        expect(apps.run?.src).toMatch(/^webxdc:\/\/[a-z0-9-]+\.localhost\/index\.html$/);
        expect(appIdOf(apps.run!.src)).toBe(apps.run!.id);

        const el = document.createElement('aim-webxdc-sheet') as AimWebxdcSheet;
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        const frame = el.shadowRoot!.querySelector('iframe')!;
        expect(frame).not.toBeNull();
        expect(frame.getAttribute('src')).toBe(apps.run!.src);
        expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-modals');
        expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
        expect(frame.getAttribute('sandbox')).not.toContain('allow-popups');
        expect(frame.getAttribute('sandbox')).not.toContain('allow-top-navigation');
        expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
        el.remove();
        await apps.stop();
        await backend.stop();
    });

    it('stands its own Storage in whatever the engine offers, and hands the contents to the host', () => {
        // The API run as a frame would run it, with this test as the host window.
        const posted: Array<Record<string, unknown>> = [];
        const host = { postMessage: (m: Record<string, unknown>) => posted.push(m) };
        const hadParent = Object.getOwnPropertyDescriptor(window, 'parent');
        const hadStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
        Object.defineProperty(window, 'parent', { value: host, configurable: true });
        try {
            new Function(WEBXDC_API)();
            expect(posted.at(-1)).toEqual({ webxdc: 'ready' });
            // Not the engine's storage: the shim, whose writes reach the host.
            window.localStorage.setItem('score', '3');
            expect(posted.at(-1)).toEqual({ webxdc: 'storage', data: { score: '3' } });
            expect(window.localStorage.getItem('score')).toBe('3');
            expect(window.sessionStorage.getItem('score')).toBe('3');
            window.localStorage.removeItem('score');
            expect(posted.at(-1)).toEqual({ webxdc: 'storage', data: {} });
            expect(window.localStorage.length).toBe(0);
            // The API no longer asks whether the engine has a localStorage.
            expect(WEBXDC_API).not.toContain('storageOk');
        } finally {
            if (hadParent) Object.defineProperty(window, 'parent', hadParent);
            else delete (window as unknown as Record<string, unknown>).parent;
            if (hadStorage) Object.defineProperty(window, 'localStorage', hadStorage);
            else delete (window as unknown as Record<string, unknown>).localStorage;
            delete (window as unknown as Record<string, unknown>).sessionStorage;
            delete (window as unknown as Record<string, unknown>).webxdc;
        }
    });
});
