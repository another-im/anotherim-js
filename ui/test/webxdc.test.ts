// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import type { Args, InboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { attachment, media } from '../src/protocol/mock/fixtures.js';
import {
    BUNDLE_CSP,
    MAX_PAYLOAD,
    MAX_SUMMARY,
    WEBXDC_API,
    XDC_FRAME_CSP,
    NO_RTC_SCRIPT,
    SEAL_SCRIPT,
    bundleXdc,
    sealHtml,
    frameInstance,
    instanceId,
    isWebxdc,
    isXdcFile,
    resolveInApp,
    webxdcScript,
    appHref,
} from '../src/protocol/webxdc.js';
import { Joiner, readFrameMessage, readToChrome, readToMain } from '../src/apphost/protocol.js';
import { androidLink, directLink, directSession, fileParts, tauriLink, type AppHostLink, type AppHostSpec } from '../src/state/apphost-link.js';
import { appAllowed, appDigest } from '../src/state/webxdc-consent.js';
import { forgetLocal } from '../src/state/local-keys.js';
import { xdcSwitch } from '../src/state/webxdc-switch.js';
import { Bucket, WebxdcHost, iconUrl, webxdc } from '../src/state/webxdc.js';
import { appCards, cardKey, instanceKey } from '../src/state/webxdc-cards.js';
import { keyOf } from '../src/protocol/message-key.js';
import { sharedTwice } from '../src/state/store.js';
import { Store } from '../src/state/store.js';
import '../src/views/rows/webxdc-card.js';
import type { AimWebxdcCard } from '../src/views/rows/webxdc-card.js';
import '../src/apphost/chrome.js';
import type { AimApphostChrome } from '../src/apphost/chrome.js';
import { waitUntil } from './timing.js';
import { mutes } from '../src/state/mute.js';
import { Notifications } from '../src/state/notifications.js';
import { isNotice } from '../src/protocol/model.js';
import '../src/views/rows/service-row.js';
import type { AimServiceRow } from '../src/views/rows/service-row.js';

/*
 * XEP-0491 apps on the page's side (docs/webxdc.md): webxdc.js as an app
 * meets it, the checks on every message between frame, chrome and page,
 * the three links to a chrome, the controller between a chrome and
 * libtacky, the card and the chrome element.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

// Apps are off in a browser tab until switched on.
beforeEach(() => xdcSwitch.set(true));

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    appCards.clear();
});

// -- webxdc.js ------------------------------------------------------------------

interface FakeWin {
    parent: { postMessage: ReturnType<typeof vi.fn> };
    document: { addEventListener: () => void; createElement: () => unknown; body: { appendChild: () => void } };
    addEventListener: (type: string, fn: (ev: { source: unknown; data: unknown }) => void) => void;
    webxdc?: Record<string, unknown> & {
        selfAddr: string;
        selfName: string;
        sendUpdate(u: unknown, d?: string): void;
        setUpdateListener(cb: (u: unknown) => void, serial?: number): Promise<void>;
        joinRealtimeChannel(): { setListener(cb: (d: Uint8Array) => void): void; send(d: Uint8Array): void; leave(): void };
        sendToChat(m: unknown): Promise<void>;
    };
    localStorage?: unknown;
    open?: unknown;
    /** What the chrome says, as a message event from the parent. */
    hear(data: unknown, source?: unknown): void;
}

/** webxdc.js run in a window of its own, the chrome its parent. */
function runApi(cfg: Parameters<typeof webxdcScript>[0], storageThrows = false): FakeWin {
    const listeners: Array<(ev: { source: unknown; data: unknown }) => void> = [];
    const parent = { postMessage: vi.fn() };
    const win: FakeWin = {
        parent,
        document: { addEventListener: () => undefined, createElement: () => ({}), body: { appendChild: () => undefined } },
        addEventListener: (type, fn) => {
            if (type === 'message') listeners.push(fn);
        },
        hear(data, source = parent) {
            for (const l of listeners) l({ source, data });
        },
    };
    if (storageThrows) {
        Object.defineProperty(win, 'localStorage', {
            configurable: true,
            get() {
                throw new Error('SecurityError');
            },
        });
    }
    const config = JSON.parse(webxdcScript(cfg).replace(/^[\s\S]*\)\(window, /, '').replace(/\);\s*$/, '')) as unknown;
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    (new Function(`return (${WEBXDC_API});`)() as (w: unknown, c: unknown) => void)(win, config);
    return win;
}

const posted = (w: FakeWin) => w.parent.postMessage.mock.calls.map((c) => c[0] as Record<string, unknown>);

/** A file of the repository, by its path in it. */
const repo = (f: string) => readFileSync(resolve(__dirname, '../..', f), 'utf8');

describe('webxdc.js', () => {
    it('has who we are at once, as the spec has it', () => {
        const w = runApi({ selfAddr: 'xmpp:ann@another.im', selfName: 'ann', isAppSender: true });
        expect(w.webxdc!.selfAddr).toBe('xmpp:ann@another.im');
        expect(w.webxdc!.selfName).toBe('ann');
        expect(w.webxdc!.isAppSender).toBe(true);
        expect(w.webxdc!.sendUpdateMaxSize).toBe(MAX_PAYLOAD);
    });

    it('resolves setUpdateListener after the backlog, in serial order, each once', async () => {
        const w = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        const seen: number[] = [];
        let resolved = false;
        const p = w.webxdc!.setUpdateListener((u) => seen.push((u as { serial: number }).serial), 0).then(() => (resolved = true));
        expect(posted(w)).toContainEqual({ webxdc: 'listen', serial: 0 });
        // A live update before the backlog: delivered, the promise still waits.
        w.hear({ webxdc: 'updates', list: [{ serial: 1, max_serial: 1, payload: '{"a":1}' }], backlog: false });
        await Promise.resolve();
        expect(resolved).toBe(false);
        w.hear({ webxdc: 'updates', list: [{ serial: 1, max_serial: 3, payload: '1' }, { serial: 2, max_serial: 3, payload: '2' }, { serial: 3, max_serial: 3, payload: '"x"' }], backlog: true });
        await p;
        expect(resolved).toBe(true);
        expect(seen).toEqual([1, 2, 3]);
    });

    it('parses the payload for the app and keeps the words', async () => {
        const w = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        const got: unknown[] = [];
        void w.webxdc!.setUpdateListener((u) => got.push(u));
        w.hear({ webxdc: 'updates', list: [{ serial: 1, max_serial: 1, payload: '{"add":1}', info: 'i', document: 'd', summary: 's' }], backlog: true });
        expect(got[0]).toEqual({ payload: { add: 1 }, serial: 1, max_serial: 1, info: 'i', document: 'd', summary: 's' });
    });

    it('hands an update’s href and notify on, and a filed one’s href to the app', async () => {
        const w = runApi({ selfAddr: 'a', selfName: 'A', isAppSender: true });
        w.webxdc!.sendUpdate({ payload: 1, info: 'due', href: 'index.html#1', notify: { '*': 'hi', f: () => 1 } });
        expect(posted(w)[0]).toEqual({ webxdc: 'update', payload: '1', info: 'due', href: 'index.html#1', notify: { '*': 'hi' } });
        const got: unknown[] = [];
        void w.webxdc!.setUpdateListener((u) => got.push(u), 0);
        w.hear({ webxdc: 'updates', list: [{ serial: 1, max_serial: 1, payload: '1', info: 'due', href: 'index.html#1' }], backlog: true });
        expect(got).toEqual([{ payload: 1, serial: 1, max_serial: 1, info: 'due', href: 'index.html#1' }]);
    });

    it('ignores what a window other than the chrome says', () => {
        const w = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        const got: unknown[] = [];
        void w.webxdc!.setUpdateListener((u) => got.push(u));
        w.hear({ webxdc: 'updates', list: [{ serial: 1, max_serial: 1, payload: '1' }], backlog: true }, { postMessage() {} });
        expect(got).toEqual([]);
    });

    it('refuses an update over sendUpdateMaxSize and sends one under it as JSON text', () => {
        const w = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        expect(() => w.webxdc!.sendUpdate({ payload: 'x'.repeat(MAX_PAYLOAD) })).toThrow(/sendUpdateMaxSize/);
        w.webxdc!.sendUpdate({ payload: { add: 1 }, info: 'ann counted', summary: 'Count: 1' }, '');
        expect(posted(w).at(-1)).toEqual({ webxdc: 'update', payload: '{"add":1}', info: 'ann counted', summary: 'Count: 1' });
    });

    it('joins one realtime channel, sends bytes, hears them, and leaves', () => {
        const w = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        const ch = w.webxdc!.joinRealtimeChannel();
        expect(() => w.webxdc!.joinRealtimeChannel()).toThrow(/joined/);
        const got: Uint8Array[] = [];
        ch.setListener((d) => got.push(d));
        ch.send(new Uint8Array([1, 2, 3]));
        expect(() => ch.send(new Uint8Array(128_001))).toThrow(/128000/);
        w.hear({ webxdc: 'realtime', data: new Uint8Array([9]) });
        expect([...got[0]!]).toEqual([9]);
        ch.leave();
        expect(posted(w).map((m) => m.webxdc)).toEqual(['realtime-join', 'realtime', 'realtime-leave']);
    });

    it('answers sendToChat when the host says it went', async () => {
        const w = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        const p = w.webxdc!.sendToChat({ text: 'hello' });
        await Promise.resolve();
        await Promise.resolve();
        const m = posted(w).at(-1)!;
        expect(m).toMatchObject({ webxdc: 'send-to-chat', text: 'hello', name: '' });
        w.hear({ webxdc: 'sent', id: m.id, ok: true });
        await expect(p).resolves.toBeUndefined();
        await expect(w.webxdc!.sendToChat({})).rejects.toThrow(/nothing/);
    });

    it('stands a storage in only where the frame has none, its changes posted', () => {
        const shells = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false });
        expect(shells.localStorage).toBeUndefined();
        const tab = runApi({ selfAddr: 'a', selfName: 'n', isAppSender: false, storage: { k: 'v' } }, true);
        const ls = tab.localStorage as Storage;
        expect(ls.getItem('k')).toBe('v');
        ls.setItem('n', '1');
        expect(posted(tab).at(-1)).toEqual({ webxdc: 'storage', data: { k: 'v', n: '1' } });
    });

    it('writes the configuration safely into a script', () => {
        const s = webxdcScript({ selfAddr: '</script><script>alert(1)</script>', selfName: ' ', isAppSender: false });
        expect(s).not.toContain('</script>');
        expect(s).not.toContain(' ');
    });
});

// -- helpers ------------------------------------------------------------------

describe('the app helpers', () => {
    it('knows an app by its type or name and its thread', () => {
        expect(isWebxdc({ thread: 't' }, { mime: 'application/webxdc+zip', name: 'x' })).toBe(true);
        expect(isWebxdc({ thread: 't' }, { mime: '', name: 'poll.XDC' })).toBe(true);
        expect(isWebxdc({ thread: '' }, { mime: 'application/webxdc+zip', name: 'x.xdc' })).toBe(false);
        expect(isWebxdc({ thread: 't' }, { mime: 'image/png', name: 'x.png' })).toBe(false);
        // A .xdc with no thread is still a .xdc file: never opened by another app.
        expect(isXdcFile({ mime: 'application/zip', name: 'poll.xdc' })).toBe(true);
        expect(isXdcFile({ mime: 'application/webxdc+zip', name: 'x' })).toBe(true);
        expect(isXdcFile({ mime: 'application/zip', name: 'notes.zip' })).toBe(false);
        expect(isXdcFile({})).toBe(false);
    });

    it('makes one instance per account, chat and app, a room with or without ?join', async () => {
        const a = await instanceId(ACC, 'room@muc.example?join', 'app1');
        expect(a).toMatch(/^[0-9a-f]{32}$/);
        expect(await instanceId(ACC, 'room@muc.example', 'app1')).toBe(a);
        expect(await instanceId(ACC, 'room@muc.example', 'app2')).not.toBe(a);
        expect(await instanceId('bob@x', 'room@muc.example', 'app1')).not.toBe(a);
    });

    it('takes a frame address only when it is an instance’s', () => {
        const id = 'a'.repeat(32);
        const page = 'https://web.example/app/index.html?x#y';
        expect(frameInstance(`webxdc://${id}.localhost/index.html`, page)).toBe(id);
        expect(frameInstance(`http://webxdc.${id}.localhost/index.html`, page)).toBe(id);
        expect(frameInstance(`https://${id}.xdc.localhost/index.html`, page)).toBe(id);
        expect(frameInstance(`https://web.example/app/xdc-frame.html#${id}`, page)).toBe(id);
        expect(frameInstance(`https://web.example/app/index.html#${id}`, page)).toBeNull();
        expect(frameInstance(`https://evil.example/app/xdc-frame.html#${id}`, page)).toBeNull();
        expect(frameInstance(`https://${id}.xdc.localhost.evil.example/`, page)).toBeNull();
        expect(frameInstance(`webxdc://${'b'.repeat(31)}.localhost/`, page)).toBeNull();
    });

    it('resolves paths inside the app and never out of it', () => {
        expect(resolveInApp('img/a.png', 'css')).toBe('css/img/a.png');
        expect(resolveInApp('../a.png', 'css')).toBe('a.png');
        expect(resolveInApp('../../a.png', 'css')).toBeNull();
        expect(resolveInApp('https://x/a.png')).toBeNull();
        expect(resolveInApp('//x/a.png')).toBeNull();
    });

    it('takes a place in the app alone for an update’s href', () => {
        const files = new Set(['index.html', 'sub/a b.html']);
        for (const [href, at] of [
            ['index.html#about', 'index.html#about'],
            ['#about', 'index.html#about'],
            ['?d=1', 'index.html?d=1'],
            ['/index.html?d=1#x', 'index.html?d=1#x'],
            ['sub/a%20b.html', 'sub/a%20b.html'],
            ['', ''],
            ['gone.html#x', ''],
            ['//evil.example/index.html', ''],
            ['https://evil.example/', ''],
            ['javascript:alert(1)', ''],
            ['%2e%2e/index.html', ''],
            ['\\\\evil.example', ''],
            ['%zz', ''],
            ['?q=a b#c d', 'index.html?q=a%20b#c%20d'],
            [`#${'x'.repeat(2048)}`, ''],
        ] as const) expect(appHref(href, files), href).toBe(at);
    });

    it('bundles the app into one document, our webxdc.js first and theirs gone', () => {
        const enc = (s: string) => new TextEncoder().encode(s);
        const files = new Map([
            ['index.html', enc('<html><head><script src="webxdc.js"></script><link rel="stylesheet" href="s.css"></head><body><img src="i.png"><script src="app.js"></script></body></html>')],
            ['s.css', enc('body{background:url(i.png)}')],
            ['i.png', new Uint8Array([137, 80])],
            ['app.js', enc('window.x = 1; // </script>')],
            ['webxdc.js', enc('THEIRS')],
        ]);
        const html = bundleXdc(files, 'OURS();');
        expect(html.indexOf('OURS();')).toBeLessThan(html.indexOf('window.x = 1'));
        expect(html.startsWith(`<script>${SEAL_SCRIPT}</script>`)).toBe(true);
        expect(html).not.toContain('THEIRS');
        expect(html).not.toContain('src="webxdc.js"');
        expect(html).toContain('<\\/script>');
        expect(html).toContain('data:image/png;base64,');
        expect(() => bundleXdc(new Map(), '')).toThrow(/index.html/);
    });

    it('has the script first in every page', () => {
        const seal = `<script>${SEAL_SCRIPT}</script>`;
        for (const page of ['<!-- a note --><p>x', '<html><head data-x="1"><title>t</title></head></html>']) {
            expect(sealHtml(page)).toBe(seal + page);
            expect(bundleXdc(new Map([['index.html', new TextEncoder().encode(page)]]), '').startsWith(seal)).toBe(true);
        }
        // Behind its doctype, or it would be a quirks page.
        const page = '<!-- a > b -->\n<!DOCTYPE html><p>x';
        expect(sealHtml(page)).toBe(`<!DOCTYPE html>${seal}${page}`);
        // One script: nothing in it ends it early.
        expect(SEAL_SCRIPT).not.toMatch(/<\/script/i);
    });

    it('takes WebRTC off the app\u2019s window, by the shells\u2019 own words', () => {
        const shell = repo('src-tauri/src/apphost_logic.rs');
        expect(shell).toContain(`NO_RTC_SCRIPT: &str = r#"${NO_RTC_SCRIPT}"#`);
        const win = { RTCPeerConnection: class {}, webkitRTCPeerConnection: class {} } as Record<string, unknown>;
        new Function('window', 'Navigator', NO_RTC_SCRIPT)(win, class {});
        expect([win.RTCPeerConnection, win.webkitRTCPeerConnection]).toEqual([undefined, undefined]);
        expect(() => Object.defineProperty(win, 'RTCPeerConnection', { value: 1 })).toThrow();
    });

    it('is served under one policy by the web image and make web-serve', () => {
        expect(XDC_FRAME_CSP).toContain("webrtc 'block'");
        expect(repo('docker/web-image.nginx.conf')).toContain(`"${XDC_FRAME_CSP}" always`);
        const [, py] = /^XDC_FRAME_CSP = \(\n([^)]*)\)/m.exec(repo('tools/serve.py'))!;
        expect([...py!.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('')).toBe(XDC_FRAME_CSP);
    });

    it('serves the loader page sandboxed, framed by the site alone', () => {
        expect(BUNDLE_CSP).toMatch(/sandbox allow-scripts allow-forms allow-modals$/);
        expect(BUNDLE_CSP).not.toMatch(/allow-same-origin|connect-src[^;]*https/);
        expect(XDC_FRAME_CSP).toContain("frame-ancestors 'self'");
    });

    it('takes a PNG, JPEG, WebP or GIF icon, nothing else', () => {
        expect(iconUrl({ icon: 'iVBO', icon_mime: 'image/png' })).toBe('data:image/png;base64,iVBO');
        expect(iconUrl({ icon: 'PHN2Zz4=', icon_mime: 'image/svg+xml' })).toBe('');
        expect(iconUrl({ icon: 'a"b', icon_mime: 'image/png' })).toBe('');
    });

    it('lets a burst through and then one per interval', () => {
        let now = 0;
        const b = new Bucket(3, 1000, () => now);
        expect([b.take(), b.take(), b.take(), b.take()]).toEqual([true, true, true, false]);
        now = 1000;
        expect([b.take(), b.take()]).toEqual([true, false]);
    });
});

// -- the messages ---------------------------------------------------------------

describe('the frame’s and the chrome’s messages', () => {
    it('reads an update, cutting the words and refusing an oversized or broken payload', () => {
        expect(readFrameMessage({ webxdc: 'update', payload: '{"a":1}', info: 'x'.repeat(5000), summary: 'a\u0000b' })).toEqual({
            kind: 'update',
            payload: '{"a":1}',
            info: 'x'.repeat(1000),
            document: '',
            summary: 'ab',
            href: '',
            notify: '',
        });
        expect(readFrameMessage({ webxdc: 'update', payload: JSON.stringify('é'.repeat(64_000)) })).toBeNull();
        expect(readFrameMessage({ webxdc: 'update', payload: '{oops' })).toBeNull();
        expect(readFrameMessage({ webxdc: 'update', payload: 1 })).toBeNull();
    });

    it('reads whom an update notifies: one line each, bounded, texts alone', () => {
        const read = (notify: unknown) => (readFrameMessage({ webxdc: 'update', payload: '1', notify }) as { notify: string }).notify;
        expect(read({ '*': 'Your\n turn', a: 1, b: '', c: 'x'.repeat(300) })).toBe(JSON.stringify({ '*': 'Your turn', c: 'x'.repeat(200) }));
        for (const none of [undefined, 'words', ['x'], {}, Object.fromEntries(Array.from({ length: 400 }, (_, i) => [i, 'x'.repeat(200)]))]) expect(read(none)).toBe('');
        // The page checks the chrome's text again.
        expect(readToMain(JSON.stringify({ t: 'update', payload: '1', href: '#a', notify: '{"*":"hi","b":2}' }))).toMatchObject({ href: 'index.html#a', notify: '{"*":"hi"}' });
        // One libtacky would refuse the update for goes, the rest stays.
        expect(readFrameMessage({ webxdc: 'update', payload: '1', info: 'hi', href: 'https://evil.example/', notify: 'x' })).toMatchObject({ payload: '1', info: 'hi', href: '', notify: '' });
    });

    it('takes links to the web, mail and xmpp alone', () => {
        expect(readFrameMessage({ webxdc: 'link', url: 'https://example.org/x' })).toEqual({ kind: 'link', url: 'https://example.org/x' });
        expect(readFrameMessage({ webxdc: 'link', url: 'xmpp:a@b?join' })).not.toBeNull();
        expect(readFrameMessage({ webxdc: 'link', url: 'javascript:alert(1)' })).toBeNull();
        expect(readFrameMessage({ webxdc: 'link', url: 'file:///etc/passwd' })).toBeNull();
    });

    it('bounds realtime data, storage and a file for the chat', () => {
        expect(readFrameMessage({ webxdc: 'realtime', data: new Uint8Array(128_001) })).toBeNull();
        expect(readFrameMessage({ webxdc: 'realtime', data: [1, 2] })).toBeNull();
        expect(readFrameMessage({ webxdc: 'storage', data: { k: 'x'.repeat(600_000) } })).toBeNull();
        expect(readFrameMessage({ webxdc: 'storage', data: { k: 1 } })).toBeNull();
        expect(readFrameMessage({ webxdc: 'send-to-chat', id: 1, text: '', name: '../../x.txt', base64: 'aGk=' })).toEqual({
            kind: 'send-to-chat',
            id: 1,
            text: '',
            name: 'x.txt',
            base64: 'aGk=',
        });
        expect(readFrameMessage({ webxdc: 'send-to-chat', id: 1, text: '', name: 'x', base64: 'not base64!' })).toBeNull();
        expect(readFrameMessage({ webxdc: 'nonsense' })).toBeNull();
    });

    it('reads the chrome’s and the page’s JSON, dropping what does not fit', () => {
        expect(readToMain('{"t":"listen","serial":4}')).toEqual({ t: 'listen', serial: 4 });
        expect(readToMain('{"t":"listen","serial":-1}')).toEqual({ t: 'listen', serial: 0 });
        expect(readToMain('nope')).toBeNull();
        const init = readToChrome(
            JSON.stringify({ t: 'init', name: 'N', icon: 'data:text/html;base64,PGI+', source: 'javascript:x', labels: {}, theme: { '--bg': 'red', '--x': 'a;b', color: 'red' } }),
        );
        expect(init).toMatchObject({ t: 'init', name: 'N', icon: '', source: '', theme: { '--bg': 'red' } });
    });
});

// -- the links ----------------------------------------------------------------

const spec = (files: AppHostSpec['files'] = [{ name: 'index.html', mime: 'text/html', data: btoa('<p>hi</p>') }]): AppHostSpec => ({
    instance: 'c'.repeat(32),
    kind: 'xdc',
    title: 'Counter',
    files,
});

describe('the links to a chrome', () => {
    it('hands a big app to the desktop shell in parts', () => {
        const big = 'x'.repeat(5 * 1024 * 1024);
        const parts = fileParts([
            { name: 'a', mime: '', data: big },
            { name: 'b', mime: '', data: big },
            { name: 'c', mime: '', data: 'y' },
        ]);
        expect(parts.map((p) => p.map((f) => f.name))).toEqual([['a'], ['b', 'c']]);
    });

    it('desktop: files, then the window; the events by label', async () => {
        const calls: Array<[string, Record<string, unknown> | undefined]> = [];
        const handlers = new Map<string, (e: { payload: unknown }) => void>();
        const link = tauriLink(async () => ({
            invoke: async (cmd, args) => {
                calls.push([cmd, args]);
                return cmd === 'apphost_open' ? 'app-1' : null;
            },
            listen: async (event, cb) => {
                handlers.set(event, cb);
                return () => undefined;
            },
        }));
        const label = await link.open(spec());
        expect(label).toBe('app-1');
        expect(calls.map((c) => c[0])).toEqual(['apphost_files', 'apphost_open']);
        const got: string[] = [];
        let closed = false;
        link.onMessage('app-1', (m) => got.push(m));
        link.onMessage('app-2', () => got.push('wrong'));
        link.onClosed('app-1', () => (closed = true));
        handlers.get('apphost://message')!({ payload: { label: 'app-1', message: '{"t":"ready"}' } });
        handlers.get('apphost://closed')!({ payload: { label: 'app-1' } });
        expect(got).toEqual(['{"t":"ready"}']);
        expect(closed).toBe(true);
        link.send('app-1', 'x');
        await waitUntil(() => calls.some((c) => c[0] === 'apphost_send'));
        expect(calls.find((c) => c[0] === 'apphost_send')![1]).toEqual({ label: 'app-1', message: 'x' });
    });

    it('desktop: Open on an app that runs in its window brings that window to the front', async () => {
        // Before 0.10.0-rc2 the desktop link had no focus: a window that
        // opened behind the page stayed there and Open did nothing at all.
        const { store, m, a } = await onMock();
        const calls: Array<[string, Record<string, unknown> | undefined]> = [];
        const link = tauriLink(async () => ({
            invoke: async (cmd, args) => {
                calls.push([cmd, args]);
                if (cmd === 'apphost_docks') return false;
                return cmd === 'apphost_open' ? 'app-1' : null;
            },
            listen: async () => () => undefined,
        }));
        const host = new WebxdcHost(store, link);
        await host.open(ACC, PAVEL, m, a);
        expect(calls.filter((c) => c[0] === 'apphost_open').map((c) => !!c[1]?.attach)).toEqual([false]);
        await host.open(ACC, PAVEL, m, a);
        await waitUntil(() => calls.some((c) => c[0] === 'apphost_focus'));
        expect(calls.find((c) => c[0] === 'apphost_focus')![1]).toEqual({ label: 'app-1' });
        expect(calls.filter((c) => c[0] === 'apphost_open')).toHaveLength(1);
    });

    it('desktop: a window label that is not an app window is refused', async () => {
        const link = tauriLink(async () => ({ invoke: async () => 'main', listen: async () => () => undefined }));
        await expect(link.open(spec())).rejects.toThrow(/no app window/);
    });

    it('Android: the shell’s calls and its two callbacks', async () => {
        const shell = { appHostFiles: vi.fn(), appHostOpen: vi.fn(() => JSON.stringify({ label: 'apphost-7' })), appHostSend: vi.fn(), appHostClose: vi.fn() };
        const cb: Record<string, unknown> = {};
        const link = androidLink(shell, cb);
        expect(await link.open(spec())).toBe('apphost-7');
        expect(JSON.parse(shell.appHostFiles.mock.calls[0]![0] as string)).toMatchObject({ instance: 'c'.repeat(32) });
        const got: string[] = [];
        link.onMessage('apphost-7', (m) => got.push(m));
        (cb.__anotherAppHostMessage as (l: string, m: string) => void)('apphost-7', 'hello');
        expect(got).toEqual(['hello']);
        link.send('apphost-7', 'down');
        expect(shell.appHostSend).toHaveBeenCalledWith('apphost-7', 'down');
        shell.appHostOpen.mockReturnValueOnce(JSON.stringify({ error: 'no room' }));
        await expect(link.open(spec())).rejects.toThrow(/no room/);
    });

    it('both shells: a message past their cap goes in pieces, one after the other, and is whole again', async () => {
        // The shells refuse one over 512 KiB (apphost.rs, AppHosts.kt): an app's
        // history went nowhere and it opened empty, a shared file said nothing.
        const CAP = 512 * 1024;
        const long = JSON.stringify({ t: 'updates', text: `${'я'.repeat(400_000)}${'😀'.repeat(200_000)}` });
        const carried: string[] = [];
        const handlers = new Map<string, (e: { payload: unknown }) => void>();
        const desktop = tauriLink(async () => ({
            invoke: async (_cmd, args) => {
                // The first of them slow: a shell that runs them side by side.
                if (!carried.length) await new Promise((r) => setTimeout(r, 20));
                carried.push(String(args?.message));
            },
            listen: async (event, cb) => {
                handlers.set(event, cb);
                return () => undefined;
            },
        }));
        desktop.send('app-1', long);
        desktop.send('app-1', '{"t":"after"}');
        await waitUntil(() => carried.at(-1) === '{"t":"after"}');
        const all = carried.splice(0);
        expect(all.length).toBeGreaterThan(2);
        for (const piece of all) {
            expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(CAP);
            expect(new TextDecoder().decode(new TextEncoder().encode(piece))).toBe(piece);
        }
        const chrome = new Joiner();
        expect(all.map((p) => chrome.take(p)).filter((m) => m !== null)).toEqual([long, '{"t":"after"}']);

        const shell = { appHostFiles: vi.fn(), appHostOpen: vi.fn(() => ''), appHostSend: vi.fn(), appHostClose: vi.fn() };
        const cb: Record<string, unknown> = {};
        const android = androidLink(shell, cb);
        android.send('a-1', long);
        expect(shell.appHostSend.mock.calls.map((c) => c[1])).toEqual(all.slice(0, -1));

        // And up, from a chrome.
        const got: string[] = [];
        android.onMessage('a-1', (m) => got.push(m));
        desktop.onMessage('app-1', (m) => got.push(m));
        for (const p of all) (cb.__anotherAppHostMessage as (l: string, m: string) => void)('a-1', p);
        for (const p of all) handlers.get('apphost://message')!({ payload: { label: 'app-1', message: p } });
        expect(got).toEqual([long, '{"t":"after"}', long, '{"t":"after"}']);
    });

    it("words are never cut inside an emoji, which the shell's frames cannot hold", () => {
        const update = readFrameMessage({ webxdc: 'update', payload: '1', info: '', document: '', summary: `${'x'.repeat(MAX_SUMMARY - 1)}😀` });
        expect(update).toMatchObject({ summary: 'x'.repeat(MAX_SUMMARY - 1) });
    });

    it('pieces past the bound, or without a first one, are dropped, and the next message is not', () => {
        const j = new Joiner(10);
        expect(['(123456', '+789012', ')3'].map((p) => j.take(p))).toEqual([null, null, null]);
        expect(j.take(')4')).toBeNull();
        expect(j.take('{}')).toBe('{}');
        expect(['(12', ')34'].map((p) => j.take(p))).toEqual([null, '1234']);
    });

    it('a browser tab: the loader page as the frame, what was sent before the chrome kept for it', async () => {
        const link = directLink(() => 'https://web.example/app/');
        const script = btoa(webxdcScript({ selfAddr: 'a', selfName: 'n', isAppSender: false, storage: {} }));
        const label = await link.open(spec([...spec().files!, { name: 'webxdc.js', mime: 'text/javascript', data: script }]));
        const s = directSession(label)!;
        // A new name each opening.
        expect(s.frame).toMatch(/^https:\/\/web\.example\/app\/xdc-frame\.html#[0-9a-f]{32}$/);
        expect(s.frame).not.toContain('c'.repeat(32));
        expect(s.bundle).toContain('<p>hi</p>');
        expect(s.bundle).toContain('window.webxdc');
        link.send(label, 'early');
        const got: string[] = [];
        s.attach((m) => got.push(m));
        link.send(label, 'late');
        expect(got).toEqual(['early', 'late']);
        let closed = false;
        link.onClosed(label, () => (closed = true));
        link.close(label);
        expect(closed).toBe(true);
        expect(directSession(label)).toBeUndefined();
        await expect(link.open({ ...spec(), instance: 'nope' })).rejects.toThrow();
    });
});

// -- the controller -------------------------------------------------------------

/** A link that records, its chrome played by the test. */
function fakeLink(kind: AppHostLink['kind'] = 'android', opts: { unsupported?: boolean } = {}) {
    const opened: AppHostSpec[] = [];
    const sent: string[] = [];
    const placed: Array<[string, { x: number; y: number; width: number; height: number }, boolean]> = [];
    const moved: Array<[string, string]> = [];
    const msgs = new Map<string, (m: string) => void>();
    const closes = new Map<string, () => void>();
    let n = 0;
    const link: AppHostLink = {
        kind,
        open: async (s) => {
            opened.push(s);
            return `app-${++n}`;
        },
        ...(kind === 'tauri'
            ? {
                  docks: async () => !opts.unsupported,
                  place: (l: string, r: { x: number; y: number; width: number; height: number }, v: boolean) => void placed.push([l, r, v]),
                  detach: async (l: string) => void moved.push(['window', l]),
                  reattach: async (l: string) => void moved.push(['pane', l]),
              }
            : {}),
        send: (_l, m) => sent.push(m),
        close: (l) => closes.get(l)?.(),
        onMessage: (l, cb) => (msgs.set(l, cb), () => msgs.delete(l)),
        onClosed: (l, cb) => (closes.set(l, cb), () => closes.delete(l)),
        focus: vi.fn(),
    };
    const chrome = (label: string, m: unknown) => msgs.get(label)!(JSON.stringify(m));
    const last = (t: string) => sent.map((x) => JSON.parse(x) as Record<string, unknown>).filter((x) => x.t === t).at(-1);
    return { link, opened, sent, chrome, last, placed, moved, msgs, closes };
}

async function onMock() {
    const transport = new MockTransport({ autoScript: false });
    let frame: (f: InboundFrame) => void = () => {};
    const start = transport.start.bind(transport);
    transport.start = (f) => start((frame = f));
    const event = (module: string, name: string, args: Args) => frame(['event', module, name, args] as unknown as InboundFrame);
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const appId = await backend.request<string>('mock', 'webxdc', { jid: PAVEL });
    const m = (((store as unknown as { state: { messages?: Message[] } }).state.messages ?? []) as Message[]).find((x) => x.thread === appId) ?? ({
        timestamp: 1,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: PAVEL,
        nick: 'Pavel',
        thread: appId,
        content: media('', [attachment({ url: 'https://x/counter.xdc', name: 'counter.xdc', mime: 'application/webxdc+zip', downloaded: true })]),
    } as Message);
    const a = m.content!.attachments![0]!;
    const calls: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((mod: string, n: string, args?: Args) => {
        calls.push([mod, n, args ?? {}]);
        return request(mod, n, args);
    }) as typeof backend.request);
    return { backend, store, appId, m, a, calls, event };
}

describe('the controller', () => {
    it('opens an app: its files out of libtacky, our webxdc.js with who we are, one window per instance', async () => {
        const { store, m, a, calls } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await host.open(ACC, PAVEL, m, a);
        expect(f.opened).toHaveLength(1);
        const files = f.opened[0]!.files!;
        expect(files.map((x) => x.name).sort()).toEqual(['app.js', 'icon.png', 'index.html', 'manifest.toml', 'style.css', 'webxdc.js']);
        const script = atob(files.find((x) => x.name === 'webxdc.js')!.data);
        expect(script).toContain('"selfAddr":"xmpp:ann@another.im"');
        // The desktop's frame has its own origin: no stand-in storage.
        expect(script).toContain('"storage":null');
        expect(calls.filter((c) => c[1] === 'file')).toHaveLength(5);
        await host.open(ACC, PAVEL, m, a);
        expect(f.opened).toHaveLength(1);
        expect(f.link.focus).toHaveBeenCalledWith('app-1');
    });

    it('answers ready, hands the backlog down and then each new update, and sends the app’s', async () => {
        const { store, m, a, calls } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await host.open(ACC, PAVEL, m, a);
        f.chrome('app-1', { t: 'ready' });
        expect(f.last('init')).toMatchObject({ name: 'Counter', sender: 'Pavel', source: 'https://example.org/counter' });
        expect(String(f.last('init')!.icon)).toMatch(/^data:image\/png;base64,/);
        f.chrome('app-1', { t: 'listen', serial: 1 });
        await waitUntil(() => !!f.last('updates'));
        expect(f.last('updates')).toMatchObject({ backlog: true });
        expect((f.last('updates')!.list as Array<{ serial: number; max_serial: number }>).map((u) => [u.serial, u.max_serial])).toEqual([
            [2, 3],
            [3, 3],
        ]);
        f.chrome('app-1', { t: 'update', payload: '{"add":1,"name":"ann"}', info: 'ann counted to 4' });
        await waitUntil(() => f.sent.map((x) => JSON.parse(x) as { t: string; list?: unknown[]; backlog?: boolean }).some((x) => x.t === 'updates' && !x.backlog));
        expect(calls.find((c) => c[1] === 'send_update')![2]).toMatchObject({ acc: ACC, jid: PAVEL, payload: '{"add":1,"name":"ann"}', info: 'ann counted to 4' });
        expect((f.last('updates')!.list as Array<{ serial: number }>).map((u) => u.serial)).toEqual([4]);
        host.closeAll();
        expect(host.running).toBe(0);
    });

    it('opens the app from its info line where the line leads, and one that runs is only brought to the front', async () => {
        const { store, backend, appId, calls } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await backend.request('mock', 'webxdc_update', { jid: PAVEL, app_id: appId, info: 'Lunch added', href: 'index.html#lunch' });
        const line = () => store.state.messages.find((x) => x.content?.body === 'Lunch added');
        await waitUntil(() => !!line());
        expect(isNotice(line()!)).toBe(true);
        const el = document.createElement('aim-service-row') as AimServiceRow;
        el.message = line()!;
        const asked = vi.fn();
        el.addEventListener('card-action', (e) => asked((e as CustomEvent<{ action: string }>).detail.action));
        document.body.append(el);
        await el.updateComplete;
        const b = el.shadowRoot!.querySelector<HTMLButtonElement>('button.pill')!;
        expect(b.textContent!.trim()).toBe('Lunch added');
        b.click();
        expect(asked).toHaveBeenCalledWith('app-open-at');
        await host.openAt(ACC, PAVEL, appId, 'index.html#lunch');
        f.chrome('app-1', { t: 'ready' });
        expect(f.last('init')).toMatchObject({ href: 'index.html#lunch' });
        await host.openAt(ACC, PAVEL, appId, 'index.html#other');
        expect(f.opened).toHaveLength(1);
        expect(f.link.focus).toHaveBeenCalledWith('app-1');
        // The app's own update carries both on.
        f.chrome('app-1', { t: 'update', payload: '1', href: '#x', notify: { '*': 'hi' } });
        expect(calls.find((c) => c[1] === 'send_update')![2]).toMatchObject({ href: 'index.html#x', notify: '{"*":"hi"}' });
    });

    it('shows the card for an app not here, and finds one whose message is not on the page', async () => {
        const { store, backend, appId } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        const away = await backend.request<string>('mock', 'webxdc', { jid: PAVEL, app_id: 'away' });
        const goto = vi.spyOn(store.history, 'gotoTimestamp').mockImplementation(() => undefined);
        const describe = store.api.wire.webxdc.describe.bind(store.api.wire.webxdc);
        vi.spyOn(store.api.wire.webxdc, 'describe').mockImplementation(((args: { app_id: string }) =>
            args.app_id === away ? Promise.reject(new Error('webxdc describe: not downloaded')) : describe(args as Parameters<typeof describe>[0])) as typeof describe);
        await host.openAt(ACC, PAVEL, away, '');
        expect(goto).toHaveBeenCalledTimes(1);
        expect(f.opened).toHaveLength(0);
        const media = vi.spyOn(store.api.wire.message, 'media').mockResolvedValue(store.state.messages.filter((x) => x.thread === appId));
        store.state.messages = [];
        await host.openAt(ACC, PAVEL, appId, '');
        expect(media).toHaveBeenCalledWith(expect.objectContaining({ kind: 'webxdc' }));
        expect(f.opened).toHaveLength(1);
    });

    it('tells an app’s notice under its name, and not while that app is in sight', async () => {
        const { store, backend, m, a, appId } = await onMock();
        const shown: string[] = [];
        const withdraw = vi.fn();
        let looking = true;
        const notices = new Notifications(store, { ready: () => true, show: (_k, al) => void shown.push(`${al.title}|${al.body}`), withdraw }, () => looking, { screen: () => false });
        const say = (notify: Record<string, string>) => backend.request('mock', 'webxdc_update', { jid: PAVEL, app_id: appId, notify: JSON.stringify(notify) });
        await say({ '*': 'Your\nturn', 'xmpp:ann@another.im': 'Your move, ann' });
        await waitUntil(() => shown.length === 1);
        await webxdc(store).describe(ACC, PAVEL, m, a);
        await say({ '*': 'Your\nturn' });
        await waitUntil(() => shown.length === 2);
        expect(shown.map((x) => x.split('|')[1])).toEqual(['App: Your move, ann', 'Counter: Your turn']);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        await webxdc(store).open(ACC, PAVEL, m, a);
        expect(webxdc(store).running).toBe(1);
        await say({ '*': 'seen' });
        looking = false;
        await say({ '*': 'unseen' });
        await waitUntil(() => shown.length === 3);
        expect(shown[2]).toContain('Counter: unseen');
        // No message stands behind it: a read of an old one, takes the notice,
        store.api.chatMarkRead(ACC, PAVEL, keyOf(store.state.messages[0]!));
        await waitUntil(() => withdraw.mock.calls.length > 0);
        expect(withdraw).toHaveBeenCalledTimes(1);
        // and so does the chat on screen with nothing unread, which no read would come for.
        const row = store.state.chats.find((c) => c.jid === PAVEL)!;
        row.unread = 1;
        notices.onScreen(ACC, PAVEL);
        expect(withdraw).toHaveBeenCalledTimes(1);
        row.unread = 0;
        notices.onScreen(ACC, PAVEL);
        expect(withdraw).toHaveBeenCalledTimes(2);
        webxdc(store).closeAll();
    });

    it('tells an app’s notice missed while away once, by the chat’s mute, and the reads a catch-up tells before it leave it', async () => {
        const { store, backend, event, appId } = await onMock();
        const shown: string[] = [];
        const withdrawn: string[] = [];
        new Notifications(store, { ready: () => true, show: (_k, al) => void shown.push(al.body), withdraw: (k) => void withdrawn.push(k) }, () => false, { screen: () => false });
        // As libtacky orders a catch-up: the read point, the chat's end, then what was missed.
        const old = (Date.now() - 3_600_000) * 1000;
        const missed = { acc: ACC, jid: PAVEL, nick: 'Pavel', body: 'Your turn', timestamp: old, unread: 0, mention: false, app_id: appId, id: 'u1' };
        event('message', 'OwnRead', { acc: ACC, jid: PAVEL, timestamp: old - 1 });
        event('message', 'CatchupDone', { acc: ACC, jid: PAVEL, count: 0 });
        event('notify', 'Notify', missed);
        await waitUntil(() => shown.length === 1);
        const gone = withdrawn.length;
        event('message', 'CatchupDone', { acc: ACC, jid: '', count: 0 });
        await new Promise((r) => setTimeout(r, 30));
        expect(shown).toEqual(['App: Your turn']);
        expect(withdrawn.length).toBe(gone);
        // Muted: naming us is no mention in a one-to-one chat.
        mutes(store).mute(ACC, PAVEL, 'never');
        await waitUntil(() => mutes(store).silences(ACC, PAVEL, false));
        await backend.request('mock', 'webxdc_update', { jid: PAVEL, app_id: appId, notify: JSON.stringify({ [`xmpp:${ACC}`]: 'Your move, ann' }) });
        await new Promise((r) => setTimeout(r, 30));
        expect(shown).toHaveLength(1);
    });

    it('a browser tab: the place is index.html’s query and fragment, written into webxdc.js', async () => {
        const { store, m, a } = await onMock();
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const start = async (href: string) => {
            const f = fakeLink('direct');
            const host = new WebxdcHost(store, f.link);
            await host.open(ACC, PAVEL, m, a, href);
            host.closeAll();
            return /"start":"([^"]*)"/.exec(atob(f.opened[0]!.files!.find((x) => x.name === 'webxdc.js')!.data))![1];
        };
        expect(await start('index.html?a=1#b')).toBe('?a=1#b');
        expect(await start('app.js#b')).toBe('#');
        expect(await start('')).toBe('#');
    });

    it('carries realtime data only while the app has joined', async () => {
        const { store, m, a, calls } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await host.open(ACC, PAVEL, m, a);
        f.chrome('app-1', { t: 'realtime', data: 'AQI=' });
        expect(calls.some((c) => c[1] === 'send_realtime')).toBe(false);
        f.chrome('app-1', { t: 'realtime-join' });
        f.chrome('app-1', { t: 'realtime', data: 'AQI=' });
        // The mock's peer echoes it back.
        await waitUntil(() => !!f.last('realtime'));
        expect(f.last('realtime')).toEqual({ t: 'realtime', data: 'AQI=' });
    });

    it('drops a flood of updates past the allowance', async () => {
        const { store, m, a, calls } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await host.open(ACC, PAVEL, m, a);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        for (let i = 0; i < 40; i++) f.chrome('app-1', { t: 'update', payload: String(i) });
        expect(calls.filter((c) => c[1] === 'send_update').length).toBe(20);
    });

    it('asks before putting what the app gives into the message box', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink();
        let now = 0;
        const host = new WebxdcHost(store, f.link, () => now);
        await host.open(ACC, PAVEL, m, a);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        f.chrome('app-1', { t: 'send-to-chat', id: 1, text: 'my score', name: '', base64: '' });
        await waitUntil(() => !!f.last('sent'));
        expect(f.last('sent')).toMatchObject({ id: 1, ok: false });
        // After the No, quiet for a few seconds (the next test says more).
        now += 6000;
        f.chrome('app-1', { t: 'send-to-chat', id: 2, text: 'my score', name: '', base64: '' });
        await waitUntil(() => (f.last('sent')?.id as number) === 2);
        expect(f.last('sent')).toMatchObject({ id: 2, ok: true });
        expect(confirm).toHaveBeenCalledTimes(2);
        const { drafts } = await import('../src/state/drafts.js');
        expect(drafts(store).get(ACC, PAVEL).text).toBe('my score');
    });

    it('puts what the app gives after the words typed, never over them (never lose a draft)', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link, () => 0);
        await host.open(ACC, PAVEL, m, a);
        const { drafts } = await import('../src/state/drafts.js');
        drafts(store).setText(ACC, PAVEL, 'half a thought');
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        f.chrome('app-1', { t: 'send-to-chat', id: 1, text: 'my score', name: '', base64: '' });
        await waitUntil(() => !!f.last('sent'));
        expect(drafts(store).get(ACC, PAVEL).text).toBe('half a thought\nmy score');
    });

    it('asks one question at a time per app, and none for a while after a No', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink();
        let now = 1_000_000;
        const host = new WebxdcHost(store, f.link, () => now);
        await host.open(ACC, PAVEL, m, a);
        let answer: (v: boolean) => void = () => undefined;
        const confirm = vi.spyOn(store.ui, 'confirm').mockImplementation(() => new Promise<boolean>((r) => (answer = r)));
        f.chrome('app-1', { t: 'send-to-chat', id: 1, text: 'one', name: '', base64: '' });
        // While that question is open, more of the same app's are not asked.
        f.chrome('app-1', { t: 'send-to-chat', id: 2, text: 'two', name: '', base64: '' });
        f.chrome('app-1', { t: 'link', url: 'https://example.org/' });
        await waitUntil(() => (f.last('sent')?.id as number) === 2);
        expect(f.last('sent')).toMatchObject({ id: 2, ok: false, error: 'busy' });
        expect(confirm).toHaveBeenCalledTimes(1);
        answer(false);
        await waitUntil(() => (f.last('sent')?.id as number) === 1);
        expect(f.last('sent')).toMatchObject({ id: 1, ok: false, error: 'declined' });
        // A No: quiet for a while.
        f.chrome('app-1', { t: 'send-to-chat', id: 3, text: 'three', name: '', base64: '' });
        await waitUntil(() => (f.last('sent')?.id as number) === 3);
        expect(f.last('sent')).toMatchObject({ ok: false, error: 'busy' });
        expect(confirm).toHaveBeenCalledTimes(1);
        now += 5001;
        f.chrome('app-1', { t: 'send-to-chat', id: 4, text: 'four', name: '', base64: '' });
        await waitUntil(() => confirm.mock.calls.length === 2);
        answer(true);
        await waitUntil(() => (f.last('sent')?.id as number) === 4);
        expect(f.last('sent')).toMatchObject({ id: 4, ok: true });
    });

    it('warns that a link the app opens leads to an external website', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await host.open(ACC, PAVEL, m, a);
        const confirm = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        f.chrome('app-1', { t: 'link', url: 'https://example.org/x?y=1' });
        await waitUntil(() => confirm.mock.calls.length === 1);
        expect(confirm.mock.calls[0]![0].text).toBe('This opens https://example.org/x?y=1 on example.org, an external website. It may compromise your privacy.');
    });

    it('keeps a browser tab’s app storage per instance', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink('direct');
        const host = new WebxdcHost(store, f.link);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        await host.open(ACC, PAVEL, m, a);
        expect(atob(f.opened[0]!.files!.find((x) => x.name === 'webxdc.js')!.data)).toContain('"storage":{}');
        f.chrome('app-1', { t: 'storage', data: { pressed: '2' } });
        const key = Object.keys(localStorage).find((k) => k.startsWith('anotherim.xdc.'))!;
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ pressed: '2' });
        f.chrome('app-1', { t: 'close' });
        await host.open(ACC, PAVEL, m, a);
        expect(atob(f.opened[1]!.files!.find((x) => x.name === 'webxdc.js')!.data)).toContain('"storage":{"pressed":"2"}');
    });

    it('describes an app for its card, and a failure says why', async () => {
        const { store, m, a, appId } = await onMock();
        const host = new WebxdcHost(store, fakeLink().link);
        await host.describe(ACC, PAVEL, m, a);
        expect(appCards.get(cardKey(ACC, PAVEL, appId, keyOf(m)))).toMatchObject({ state: 'ready', name: 'Counter', summary: 'Count: 3', info: 'ann counted to 3' });
        vi.spyOn(store.backend, 'request').mockRejectedValueOnce(new Error('WEBXDC NOT_DOWNLOADED'));
        await host.describe(ACC, PAVEL, { ...m, thread: 'other' }, a);
        expect(appCards.get(cardKey(ACC, PAVEL, 'other', keyOf(m)))).toMatchObject({ state: 'failed', error: expect.stringContaining('NOT_DOWNLOADED') });
    });
});

describe('the app per message (libtacky#85)', () => {
    /** The host's subscriptions caught, to say what the backend would. */
    function caught(store: Store) {
        const handlers = new Map<string, Array<(a: Record<string, unknown>) => void>>();
        const on = store.backend.on.bind(store.backend);
        vi.spyOn(store.backend, 'on').mockImplementation(((mod: string | null, name: string | null, fn: (a: Record<string, unknown>) => void) => {
            const k = `${mod}/${name}`;
            handlers.set(k, [...(handlers.get(k) ?? []), fn]);
            return on(mod, name, fn as never);
        }) as typeof store.backend.on);
        return (ev: string, args: Record<string, unknown>) => {
            for (const fn of handlers.get(ev) ?? []) fn(args);
        };
    }

    it('keys a card per message and names the message: a later .xdc of the thread says no app, never the first one’s name', async () => {
        const { store, m, a, appId, calls } = await onMock();
        const host = new WebxdcHost(store, fakeLink().link);
        const later = { ...m, id: 'later-1', timestamp: m.timestamp + 10 } as Message;
        await host.describe(ACC, PAVEL, m, a);
        vi.spyOn(store.backend, 'request').mockRejectedValueOnce(new Error('webxdc describe: no app: that message is not the app (WEBXDC NO_APP)'));
        await host.describe(ACC, PAVEL, later, a);
        expect(appCards.get(cardKey(ACC, PAVEL, appId, keyOf(m)))).toMatchObject({ state: 'ready', name: 'Counter' });
        expect(appCards.get(cardKey(ACC, PAVEL, appId, 'later-1'))).toMatchObject({ state: 'none', name: '', icon: '' });
        if (m.id) expect(calls.find((c) => c[1] === 'describe')![2]).toMatchObject({ id: m.id });
    });

    it('draws a no-app card with one short line and nothing to open', async () => {
        const msg = {
            id: 'x-2', timestamp: 7, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: PAVEL, thread: 'app-y',
            content: media('', [attachment({ url: 'https://x/y.xdc', name: 'y.xdc', mime: 'application/webxdc+zip', size: 10, downloaded: true })]),
        } as Message;
        appCards.set(cardKey(ACC, PAVEL, 'app-y', 'x-2'), { state: 'none', name: '', icon: '', source: '', document: '', summary: '', info: '', opening: false, error: '' });
        const el = document.createElement('aim-webxdc-card') as AimWebxdcCard;
        el.message = msg;
        el.attachment = msg.content!.attachments![0]!;
        el.acc = ACC;
        el.chat = PAVEL;
        el.transfer = 'done';
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('button.open')).toBeNull();
        expect(root.querySelector('button.save')).toBeNull();
        expect(root.querySelector('.line.none')!.textContent!.trim()).toBe('This app cannot be opened here.');
        expect(root.querySelector('.title')!.textContent!.trim()).toBe('y');
    });

    it('describes the instance’s cards anew on <Edited> of a widget row, and closes an app libtacky no longer serves', async () => {
        const { store, m, a, appId } = await onMock();
        const fire = caught(store);
        const f = fakeLink();
        const host = new WebxdcHost(store, f.link);
        await host.describe(ACC, PAVEL, m, a);
        await host.open(ACC, PAVEL, m, a);
        expect(host.running).toBe(1);
        const told: string[] = [];
        appCards.subscribe((k) => told.push(k));
        fire('message/Edited', { acc: ACC, jid: PAVEL, message: { ...m } });
        expect(appCards.get(cardKey(ACC, PAVEL, appId, keyOf(m)))).toBeUndefined();
        expect(told).toContain(cardKey(ACC, PAVEL, appId, keyOf(m)));
        // Still served: the app stays open.
        await new Promise((r) => setTimeout(r, 20));
        expect(host.running).toBe(1);
        vi.spyOn(store.backend, 'request').mockRejectedValue(new Error('webxdc: no app (WEBXDC NO_APP)'));
        fire('message/Edited', { acc: ACC, jid: PAVEL, message: { ...m } });
        await waitUntil(() => host.running === 0);
    });

    it('on a retraction forgets that message’s card and closes the app it opened, and leaves the other cards', async () => {
        const { store, m, a, appId } = await onMock();
        const fire = caught(store);
        const host = new WebxdcHost(store, fakeLink().link);
        await host.open(ACC, PAVEL, m, a);
        const other = 'other-9';
        const card = { icon: '', source: '', document: '', summary: '', info: '', opening: false, error: '' };
        appCards.set(cardKey(ACC, PAVEL, appId, keyOf(m)), { ...card, state: 'ready', name: 'Counter' });
        appCards.set(cardKey(ACC, PAVEL, appId, other), { ...card, state: 'none', name: '' });
        fire('message/Retracted', { acc: ACC, jid: PAVEL, id: other });
        expect(host.running).toBe(1);
        expect(appCards.get(cardKey(ACC, PAVEL, appId, other))).toBeUndefined();
        expect(appCards.get(cardKey(ACC, PAVEL, appId, keyOf(m)))).toMatchObject({ state: 'ready' });
        fire('message/Retracted', { acc: ACC, jid: PAVEL, ...(m.id ? { id: m.id } : { timestamp: m.timestamp }) });
        expect(host.running).toBe(0);
        expect(appCards.keysOf(instanceKey(ACC, PAVEL, appId))).toEqual([]);
    });

    it('closes a chat’s running apps only when its encryption really changes', async () => {
        const { store, m, a } = await onMock();
        const fire = caught(store);
        const host = new WebxdcHost(store, fakeLink().link);
        await host.open(ACC, PAVEL, m, a);
        expect(host.running).toBe(1);
        fire('omemo/Enabled', { acc: ACC, jid: 'someone@else.example', value: true });
        fire('omemo/Enabled', { acc: ACC, jid: PAVEL, value: true });
        // Set again to what it was (a repeated set, another device's choice): nothing closes.
        fire('omemo/Enabled', { acc: ACC, jid: PAVEL, value: true });
        expect(host.running).toBe(1);
        fire('omemo/Enabled', { acc: ACC, jid: PAVEL, value: false });
        expect(host.running).toBe(0);
        // OpenPGP chosen for a chat that was in the clear is a change of the same kind; given up with OMEMO on, it is none.
        await host.open(ACC, PAVEL, m, a);
        fire('omemo/Enabled', { acc: ACC, jid: PAVEL, value: false });
        await host.open(ACC, PAVEL, m, a);
        fire('ox/Enabled', { acc: ACC, jid: PAVEL, value: true });
        expect(host.running).toBe(0);
        await host.open(ACC, PAVEL, m, a);
        fire('ox/Enabled', { acc: ACC, jid: PAVEL, value: false });
        expect(host.running).toBe(1);
    });

    it.each([
        ['by its words', (n: string) => new Error(n === 'NO_APP' ? 'webxdc describe: no app (WEBXDC NO_APP)' : 'webxdc describe: not downloaded (WEBXDC NOT_DOWNLOADED)')],
        ['by its code', (n: string) => new BackendError('webxdc', 'describe', 'не вышло', `WEBXDC ${n}`)],
    ])('in a browser tab asks without the bytes first, hands over only the served message’s, and keeps them per card (refused %s)', async (_how, refusal) => {
        const { store, m, a, appId, calls } = await onMock();
        Object.defineProperty(store.backend, 'browser', { configurable: true, get: () => true });
        const bytes = vi.spyOn(store, 'attachmentBytes').mockResolvedValue(new Uint8Array([1, 2, 3]));
        const request = store.backend.request;
        let refusing = true;
        vi.spyOn(store.backend, 'request').mockImplementation(((mod: string, n: string, args?: Args) => {
            if (mod === 'webxdc' && n === 'describe' && !args?.data && !args?.path) {
                calls.push([mod, n, args ?? {}]);
                return Promise.reject(refusal(refusing ? 'NO_APP' : 'NOT_DOWNLOADED'));
            }
            return (request as (m: string, n: string, a?: Args) => Promise<unknown>)(mod, n, args);
        }) as typeof store.backend.request);
        const clear = { ...m, id: 'clear-1' } as Message;
        await new WebxdcHost(store, fakeLink().link).describe(ACC, PAVEL, clear, a);
        expect(bytes).not.toHaveBeenCalled();
        expect(appCards.get(cardKey(ACC, PAVEL, appId, 'clear-1'))).toMatchObject({ state: 'none' });
        refusing = false;
        const host = new WebxdcHost(store, fakeLink().link);
        await host.describe(ACC, PAVEL, m, a).catch(() => undefined);
        await host.describe(ACC, PAVEL, { ...m, id: 'other-2' } as Message, a).catch(() => undefined);
        // One fetch of the bytes per card, not one per url.
        expect(bytes).toHaveBeenCalledTimes(2);
    });
});

describe('automatic fetches (libtacky#85)', () => {
    const msgOf = (atts: ReturnType<typeof attachment>[], thread = '') =>
        ({ timestamp: 1, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, thread, content: media('', atts) }) as Message;

    it('never fetches by itself a url a message offers twice under different media types, or also as an app', () => {
        const pic = attachment({ url: 'aescbc://up/x', name: 'x.png', mime: 'image/png' });
        const app = attachment({ url: 'aescbc://up/x', name: 'x.xdc', mime: 'application/webxdc+zip' });
        expect(sharedTwice(msgOf([pic, app], 'T'), pic)).toBe(true);
        const other = attachment({ url: 'aescbc://up/x', name: 'x.jpg', mime: 'image/jpeg' });
        expect(sharedTwice(msgOf([pic, other]), pic)).toBe(true);
    });

    it('still fetches a plain picture, a sticker’s and an album’s pictures', () => {
        const pic = attachment({ url: 'https://up/a.png', name: 'a.png', mime: 'image/png' });
        const pic2 = attachment({ url: 'https://up/b.png', name: 'b.png', mime: 'image/png' });
        expect(sharedTwice(msgOf([pic]), pic)).toBe(false);
        expect(sharedTwice(msgOf([pic, pic2]), pic)).toBe(false);
        expect(sharedTwice(msgOf([pic, { ...pic }]), pic)).toBe(false);
    });
});

describe('the side pane', () => {
    const R = { x: 700, y: 60, width: 400, height: 600 };

    async function openAttached() {
        const { store, m, a } = await onMock();
        const f = fakeLink('tauri');
        const host = new WebxdcHost(store, f.link);
        const { paneModel } = await import('../src/state/apphost-pane.js');
        const instance = await instanceId(ACC, PAVEL, m.thread!);
        const opening = host.open(ACC, PAVEL, m, a);
        await waitUntil(() => !!paneModel(instance));
        paneModel(instance)!.rect(R);
        await opening;
        return { store, host, f, instance, paneModel, m, a };
    }

    it('desktop: the app is a webview laid over the pane, placed as the page changes', async () => {
        const { store, f, instance, paneModel } = await openAttached();
        expect(f.opened[0]!.attach).toEqual(R);
        expect(paneModel(instance)).toMatchObject({ holds: 'place', detachable: true, title: 'Counter', from: 'from Pavel' });
        expect(store.ui.state.attached.some((x) => x.kind === 'apphost') || store.ui.state.sheets.some((x) => x.kind === 'apphost')).toBe(true);
        expect(f.placed.at(-1)).toEqual(['app-1', R, true]);
        paneModel(instance)!.rect({ ...R, height: 300 });
        expect(f.placed.at(-1)).toEqual(['app-1', { ...R, height: 300 }, true]);
    });

    it('desktop: Open in a window moves the app as it is, its header drawn there; Dock window brings it back over the pane', async () => {
        const { store, f, instance, paneModel } = await openAttached();
        f.chrome('app-1', { t: 'ready' });
        expect(f.last('init')).toMatchObject({ attachable: false });
        f.chrome('app-1', { t: 'listen', serial: 0 });
        paneModel(instance)!.detach();
        await waitUntil(() => !paneModel(instance));
        expect(store.ui.state.attached.some((x) => x.kind === 'apphost') || store.ui.state.sheets.some((x) => x.kind === 'apphost')).toBe(false);
        expect(f.last('place')).toEqual({ t: 'place', windowed: true, attachable: true });
        // The same chrome goes on: it is heard, and opened once.
        f.chrome('app-1', { t: 'attach' });
        await waitUntil(() => !!paneModel(instance));
        paneModel(instance)!.rect(R);
        await waitUntil(() => f.placed.at(-1)?.[2] === true && f.moved.length === 2);
        expect(f.moved).toEqual([['window', 'app-1'], ['pane', 'app-1']]);
        await waitUntil(() => f.last('place')?.windowed === false);
        expect(f.opened).toHaveLength(1);
    });

    it('tells the shell window pixels, whatever the interface scale', async () => {
        const { instance, paneModel } = await openAttached();
        await import('../src/views/apphost-pane.js');
        const told: unknown[] = [];
        paneModel(instance)!.rect = (r) => void told.push(r);
        const at = (x: number, y: number, width: number, height: number) => ({ left: x, top: y, right: x + width, bottom: y + height, width, height }) as DOMRect;
        vi.spyOn(document.documentElement, 'getBoundingClientRect').mockReturnValue(at(0, 0, window.innerWidth / 1.25, 500));
        const el = document.createElement('aim-apphost-pane') as HTMLElement & { instance: string; updateComplete: Promise<unknown> };
        el.instance = instance;
        document.body.append(el);
        await el.updateComplete;
        vi.spyOn(el.shadowRoot!.querySelector('.place')!, 'getBoundingClientRect').mockReturnValue(at(400, 40, 200, 300));
        window.dispatchEvent(new Event('resize'));
        await waitUntil(() => told.length > 0);
        expect(told.at(-1)).toEqual({ x: 500, y: 50, width: 250, height: 375 });
        // What the page's own cards and toast keep clear of is a length in its style: CSS pixels.
        Object.defineProperty(el.shadowRoot!.querySelector('.place')!, 'offsetWidth', { configurable: true, value: 160 });
        (el as unknown as { inline: boolean }).inline = true;
        window.dispatchEvent(new Event('resize'));
        const cssLeft = (window.innerWidth / 1.25 - 400) * (160 / 200);
        await waitUntil(() => parseFloat(document.documentElement.style.getPropertyValue('--app-column')) === cssLeft);
        el.remove();
    });

    it('desktop: closing the pane closes the app', async () => {
        const { store, host, f, instance } = await openAttached();
        const closed: string[] = [];
        f.link.close = (l) => void closed.push(l);
        const col = store.ui.state.attached.find((x) => x.kind === 'apphost');
        if (col) store.ui.detach(col.id);
        else store.ui.close(store.ui.state.sheets.find((x) => x.kind === 'apphost')!.id);
        expect(closed).toEqual(['app-1']);
        expect(host.running).toBe(0);
        void instance;
    });

    it('desktop: where no webview can be laid over the page, the app opens in a window at once, with no Dock button', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink('tauri', { unsupported: true });
        const { onPaneModel } = await import('../src/state/apphost-pane.js');
        const panes: string[] = [];
        const off = onPaneModel((i) => panes.push(i));
        await new WebxdcHost(store, f.link).open(ACC, PAVEL, m, a);
        off();
        expect(f.opened.map((o) => !!o.attach)).toEqual([false]);
        expect(panes).toEqual([]);
        f.chrome('app-1', { t: 'ready' });
        expect(f.last('init')).toMatchObject({ attachable: false });
    });

    it('a browser tab: asks before an app runs for the first time, once for the account, until it is logged out', async () => {
        const { store, m, a, backend } = await onMock();
        forgetLocal(ACC);
        const f = fakeLink('direct');
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        const open = async () => {
            const host = new WebxdcHost(store, f.link);
            await host.open(ACC, PAVEL, m, a);
            host.closeAll();
        };
        await open();
        expect(ask.mock.calls[0]![0]).toMatchObject({ text: 'This app may learn your IP address and send data out.', confirm: 'Open' });
        expect(f.opened).toHaveLength(0);
        ask.mockResolvedValue(true);
        await open();
        await open();
        expect([f.opened.length, ask.mock.calls.length]).toEqual([2, 2]);
        // Another content under the same message, or another account, is asked about.
        const [, line] = JSON.parse(localStorage.getItem('aim.xdc.allowed')!)[0].split('\u001f');
        expect(await appDigest([{ name: 'index.html', mime: '', data: 'YQ==' }])).not.toBe(line);
        expect([appAllowed(ACC, line), appAllowed('bob@another.im', line)]).toEqual([true, false]);
        // Asked anew where the answer was to other words.
        localStorage.setItem('aim.xdc.allowed', JSON.stringify([`${ACC}\u001f${line}`]));
        await open();
        expect(ask).toHaveBeenCalledTimes(3);
        forgetLocal(ACC);
        await open();
        expect(ask).toHaveBeenCalledTimes(4);
        await backend.stop();
    });

    it('a browser tab with apps switched off, as it is until somebody switches them on: none runs, by the card or by a line, and each way leads to the switch', async () => {
        const { store, m, a, appId } = await onMock();
        const f = fakeLink('direct');
        const host = new WebxdcHost(store, f.link);
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const settings = vi.spyOn(store.ui, 'open').mockImplementation(() => undefined as never);
        localStorage.removeItem('aim.xdc.on');
        await host.open(ACC, PAVEL, m, a);
        await host.open(ACC, PAVEL, m, a, 'index.html#x');
        await host.openAt(ACC, PAVEL, appId, 'index.html#x');
        expect([f.opened.length, ask.mock.calls.length]).toEqual([0, 0]);
        expect(settings.mock.calls).toEqual(Array(3).fill(['preferences', { section: 'expert', row: '.webxdc-on' }]));
        // The card is told of all the same.
        await host.describe(ACC, PAVEL, m, a);
        expect(appCards.get(cardKey(ACC, PAVEL, appId, keyOf(m)))).toMatchObject({ state: 'ready', name: 'Counter' });
        xdcSwitch.set(true);
        await host.open(ACC, PAVEL, m, a);
        expect(f.opened).toHaveLength(1);
    });

    it('a browser tab: apps switched off, the one open closes and one on its way does not open; what they keep stays', async () => {
        const { store, m, a } = await onMock();
        const f = fakeLink('direct');
        const host = new WebxdcHost(store, f.link);
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        const close = vi.spyOn(f.link, 'close');
        await host.open(ACC, PAVEL, m, a);
        f.chrome('app-1', { t: 'storage', data: { pressed: '2' } });
        xdcSwitch.set(false);
        expect(close.mock.calls).toEqual([['app-1']]);
        const key = `anotherim.xdc.${await instanceId(ACC, PAVEL, m.thread!)}`;
        expect(localStorage.getItem(key)).toBe('{"pressed":"2"}');
        xdcSwitch.set(true);
        forgetLocal(ACC);
        ask.mockImplementation(async () => {
            xdcSwitch.set(false);
            return true;
        });
        await host.open(ACC, PAVEL, m, a);
        expect(f.opened).toHaveLength(1);
        localStorage.removeItem(key);
    });

    it('the shells have no such switch: their apps run whatever this browser keeps', async () => {
        xdcSwitch.set(false);
        for (const kind of ['tauri', 'android'] as const) {
            const { store, m, a } = await onMock();
            const f = fakeLink(kind);
            const close = vi.spyOn(f.link, 'close');
            await new WebxdcHost(store, f.link).open(ACC, PAVEL, m, a);
            xdcSwitch.set(false);
            expect([f.opened.length, close.mock.calls.length]).toEqual([1, 0]);
        }
    });

    it('Start over switches apps off again, a logout does not', () => {
        forgetLocal(ACC);
        expect(xdcSwitch.on).toBe(true);
        forgetLocal();
        expect(xdcSwitch.on).toBe(false);
    });

    it('the shells never ask', async () => {
        for (const kind of ['tauri', 'android'] as const) {
            const { store, m, a } = await onMock();
            const f = fakeLink(kind);
            const ask = vi.spyOn(store.ui, 'confirm');
            await new WebxdcHost(store, f.link).open(ACC, PAVEL, m, a);
            expect([f.opened.length, ask.mock.calls.length]).toEqual([1, 0]);
        }
    });

    it('a browser tab: the pane holds the chrome itself, no Open in a window', async () => {
        const { store, m, a } = await onMock();
        const host = new WebxdcHost(store, fakeLink('direct').link);
        vi.spyOn(store.ui, 'confirm').mockResolvedValue(true);
        await host.open(ACC, PAVEL, m, a);
        const { paneModel } = await import('../src/state/apphost-pane.js');
        expect(paneModel(await instanceId(ACC, PAVEL, m.thread!))).toMatchObject({ holds: 'direct', label: 'app-1', detachable: false });
    });
});

// -- the card and the chrome -------------------------------------------------------------

describe('the card', () => {
    const appMsg = (over: Partial<Message> = {}) =>
        ({
            timestamp: 5,
            is_outgoing: false,
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            from_jid: PAVEL,
            thread: 'app-x',
            content: media('', [attachment({ url: 'https://x/c.xdc', name: 'c.xdc', mime: 'application/webxdc+zip', size: 2048 })]),
            ...over,
        }) as Message;

    async function card(transfer = '', m = appMsg()) {
        const el = document.createElement('aim-webxdc-card') as AimWebxdcCard;
        el.message = m;
        el.attachment = m.content!.attachments![0]!;
        el.acc = ACC;
        el.chat = PAVEL;
        el.transfer = transfer;
        const actions: unknown[] = [];
        const loads: unknown[] = [];
        el.addEventListener('card-action', (e) => actions.push((e as CustomEvent).detail));
        el.addEventListener('want-load', () => loads.push(1));
        document.body.append(el);
        await el.updateComplete;
        return { el, actions, loads, root: el.shadowRoot! };
    }

    it('says in Open’s place that apps are off in the browser, its press on the way to the switch; Save app stays', async () => {
        const { el, root, actions } = await card('done');
        xdcSwitch.set(false);
        await el.updateComplete;
        expect(root.querySelector('button.open')).toBeNull();
        const off = root.querySelector<HTMLButtonElement>('button.off')!;
        expect(off.textContent!.trim()).toBe('Apps are off in the browser');
        off.click();
        expect(actions.at(-1)).toMatchObject({ action: 'app-open' });
        expect(root.querySelector('button.save')).not.toBeNull();
        xdcSwitch.set(true);
        await el.updateComplete;
        expect(root.querySelector('button.open')).not.toBeNull();
    });

    it('offers Download for an app not here, never Open, and only asks whether this device has it', async () => {
        const { root, actions, loads } = await card();
        expect(root.querySelector('button.open')).toBeNull();
        (root.querySelector('button.download') as HTMLButtonElement).click();
        expect(loads).toHaveLength(1);
        expect(actions.map((x) => (x as { action: string }).action)).toEqual(['app-look']);
        expect(root.querySelector('.title')!.textContent!.trim()).toBe('c');
    });

    it('once here asks to be described, then draws the app and opens on a tap', async () => {
        const { el, root, actions } = await card('done');
        expect(actions).toContainEqual(expect.objectContaining({ action: 'app-describe' }));
        appCards.set(cardKey(ACC, PAVEL, 'app-x', '@5'), {
            state: 'ready',
            name: 'Counter',
            icon: 'data:image/png;base64,iVBO',
            source: '',
            document: 'Counter',
            summary: 'Count: 3',
            info: 'ann counted to 3',
            opening: false,
            error: '',
        });
        await el.updateComplete;
        expect(root.querySelector('.title')!.textContent!.trim()).toBe('Counter');
        expect(root.querySelector('.doc')!.textContent).toContain('Count: 3');
        expect(root.querySelector('.info')!.textContent!.trim()).toBe('ann counted to 3');
        (root.querySelector('button.open') as HTMLButtonElement).click();
        (root.querySelector('button.save') as HTMLButtonElement).click();
        expect(actions.map((x) => (x as { action: string }).action)).toEqual(['app-describe', 'app-open', 'app-save']);
    });
});

describe('the chrome', () => {
    const INIT = JSON.stringify({ t: 'init', name: 'Counter', icon: '', sender: 'Pavel', source: '', labels: {} });
    // happy-dom says on stderr that it cannot load a shell's scheme into the frame: it need not.
    async function chrome(frame = `webxdc://${'d'.repeat(32)}.localhost/index.html`) {
        const el = document.createElement('aim-apphost-chrome') as AimApphostChrome;
        const up: string[] = [];
        el.link = { post: (m) => up.push(m) };
        el.frame = frame;
        document.body.append(el);
        await el.updateComplete;
        return { el, up };
    }

    it('says ready, frames an instance’s address alone, with its own origin allowed only there', async () => {
        const { el, up } = await chrome();
        expect(JSON.parse(up[0]!)).toEqual({ t: 'ready' });
        // Where the app starts is the init's to say: no frame before it.
        expect(el.shadowRoot!.querySelector('iframe')).toBeNull();
        el.receive(INIT);
        await el.updateComplete;
        const f = el.shadowRoot!.querySelector('iframe')!;
        expect(f.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-modals allow-same-origin');
        expect(f.getAttribute('allow')).toBe('');
        expect(f.getAttribute('src')).toBe(`webxdc://${'d'.repeat(32)}.localhost/index.html`);
        const bad = await chrome('https://evil.example/');
        bad.el.receive(INIT);
        await bad.el.updateComplete;
        expect(bad.el.shadowRoot!.querySelector('iframe')).toBeNull();
    });

    it('starts the app where the init says, inside the app’s own origin whatever it says', async () => {
        const src = async (href: string) => {
            const { el } = await chrome();
            el.receive(JSON.stringify({ ...(JSON.parse(INIT) as object), href }));
            await el.updateComplete;
            return el.shadowRoot!.querySelector('iframe')!.getAttribute('src');
        };
        const root = `webxdc://${'d'.repeat(32)}.localhost`;
        expect(await src('sub/day.html?d=1#x')).toBe(`${root}/sub/day.html?d=1#x`);
        for (const out of ['//evil.example/', 'https://evil.example/', '\\\\evil.example/', '../../x']) expect(await src(out)).toBe(`${root}/index.html`);
    });

    it('hears the frame’s window alone, and passes on what it checked', async () => {
        const { el, up } = await chrome();
        el.receive(INIT);
        await el.updateComplete;
        const win = el.shadowRoot!.querySelector('iframe')!.contentWindow;
        window.dispatchEvent(new MessageEvent('message', { data: { webxdc: 'update', payload: '1' }, source: window }));
        expect(up).toHaveLength(1);
        window.dispatchEvent(new MessageEvent('message', { data: { webxdc: 'update', payload: '1', info: 'hi' }, source: win as unknown as Window }));
        window.dispatchEvent(new MessageEvent('message', { data: { webxdc: 'link', url: 'javascript:1' }, source: win as unknown as Window }));
        expect(up.slice(1).map((x) => JSON.parse(x) as unknown)).toEqual([{ t: 'update', payload: '1', info: 'hi', href: '', document: '', summary: '', notify: '' }]);
        el.receive(JSON.stringify({ t: 'init', name: 'Counter', icon: '', sender: 'Pavel', source: '', labels: { close: 'Close', menu: 'Menu', source: 'Source', from: 'from Pavel', failed: '' } }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.name')!.textContent).toBe('Counter');
        (el.shadowRoot!.querySelector('button.close') as HTMLButtonElement).click();
        expect(JSON.parse(up.at(-1)!)).toEqual({ t: 'close' });
    });

    it('in a window of its own on the desktop, is the window’s title bar: it drags, ends in the window’s buttons, and draws no second close', async () => {
        const acts: string[] = [];
        const { appWindowShell } = await import('../src/apphost/window-shell.js');
        const { useWindowShell, windowFrame } = await import('../src/state/window-frame.js');
        const frame = { available: true, platform: 'linux', csd: true, system_title_bar: false };
        let el!: AimApphostChrome;
        const act = async (what: string) => {
            acts.push(what);
            if (what === 'status') return { frame, maximized: false, fullscreen: false };
            if (what === 'desktop') return { button_layout: ':minimize,maximize,close', double_click: 'toggle-maximize' };
            return null;
        };
        useWindowShell(() => appWindowShell(act, () => el.requestClose()));
        try {
            const c = await chrome();
            el = c.el;
            await waitUntil(() => acts.includes('desktop'));
            await windowFrame()!.refresh();
            el.receive(
                JSON.stringify({ t: 'init', name: 'Chess', icon: '', sender: 'Pavel', source: '', labels: { close: 'Закрыть', menu: 'Меню', source: '', from: '', failed: '', attach: '', minimize: 'Свернуть', maximize: 'Развернуть', restore: 'Восстановить' } }),
            );
            await el.updateComplete;
            const root = el.shadowRoot!;
            expect(root.querySelector('header')!.hasAttribute('data-window-drag')).toBe(true);
            expect(root.querySelector('button.close')).toBeNull();
            const end = root.querySelector('aim-window-controls[side=end]') as HTMLElement & { updateComplete: Promise<unknown>; requestUpdate(): void };
            end.requestUpdate();
            await end.updateComplete;
            const buttons = [...end.shadowRoot!.querySelectorAll('button')];
            expect(buttons.map((b) => b.title)).toEqual(['Свернуть', 'Развернуть', 'Закрыть']);
            buttons[0]!.click();
            buttons[1]!.click();
            expect(acts.slice(-2)).toEqual(['minimize', 'maximize']);
            await windowFrame()!.startResizeDragging('SouthEast');
            expect(acts.at(-1)).toBe('resize:SouthEast');
            buttons[2]!.click();
            expect(JSON.parse(c.up.at(-1)!)).toEqual({ t: 'close' });
        } finally {
            useWindowShell(null);
            document.documentElement.removeAttribute('data-csd');
        }
    });

    it('draws its header once it is told it has a window, and none over the pane', async () => {
        const { el } = await chrome();
        el.noHeader = true;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('header')).toBeNull();
        el.receive(JSON.stringify({ t: 'place', windowed: true, attachable: true }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('header button.attach')).not.toBeNull();
        el.receive(JSON.stringify({ t: 'place', windowed: false, attachable: false }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('header')).toBeNull();
    });
});
