// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MockBroker } from '../src/protocol/mock/sso-broker.js';
import { buildConfig } from '../src/build-config.js';
import { Store } from '../src/state/store.js';
import { ssoLogin, type SsoHost } from '../src/state/sso.js';
import { formatXml } from '../src/views/sheets/message-xml.js';
import { hasTextSelection } from '../src/views/text-selection.js';
import { QrScanner } from '../src/views/qr-scanner.js';
import '../src/views/sso-signin.js';
import '../src/views/relink-sheet.js';
import '../src/views/pane-divider.js';
import '../src/views/sheets/gateway-register.js';
import { fakeBackend, flush } from './fake-transport.js';
import { overlaysFor, rig, sheetEl, until } from './views2-cov-helpers.js';

/*
 * The small views' last corners: a broker that hands back a credential
 * this build cannot use, the Link again sheet's pasted text, a stanza with
 * a comment and loose text laid out, a selection read through the older
 * form of getComposedRanges, the QR scanner's frames the detector refuses
 * and a video it cannot let go of, the chat list divider in a browser that
 * keeps nothing, and a gateway's Link sheet for a network linked already.
 */

const saved = { ...buildConfig };
afterEach(() => {
    Object.assign(buildConfig, saved);
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
});

describe('a broker sign-in', () => {
    it('refuses a credential that is not a password, and signs nothing in', async () => {
        buildConfig.auth = { ...buildConfig.auth, sso: true };
        buildConfig.brokerUrl = 'http://localhost/mock-sso';
        const broker = new MockBroker();
        const host: SsoHost = {
            prepare: async () => 'http://127.0.0.1:43123/callback',
            async open(url) {
                const page = await broker.handle('GET', '/v1/authorize', new URL(url).searchParams, '');
                return /class="go" href="([^"]+)"/.exec(page!.body)![1]!.replace(/&amp;/g, '&');
            },
            cancel() {},
            post: async () => ({ status: 200, text: JSON.stringify({ jid: 'mari@another.im', credential: { type: 'bearer', secret: 'tok' } }) }),
        };
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        const store = new Store(backend);
        ssoLogin(store, host);
        await backend.start();
        await store.begin();
        const signIn = vi.spyOn(store, 'signIn');
        await ssoLogin(store).start();
        await until(() => ssoLogin(store).stage === 'error');
        expect(ssoLogin(store).error).toBe('The sign-in service returned a bearer credential, which this build cannot use yet.');
        expect(signIn).not.toHaveBeenCalled();
        await backend.stop();
    });
});

describe('Link this device again', () => {
    it('takes the pasted text: nothing for blanks, and says so when it is no sign-in code', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('relink-device', { acc: r.acc, code: 'hello there' });
        const el = await sheetEl<HTMLElement & { updateComplete: Promise<unknown>; acc: string }>(overlays, 'aim-relink-sheet');
        const root = el.shadowRoot!;
        expect(el.acc).toBe(r.acc);
        const input = root.querySelector<HTMLInputElement>('#relink-paste')!;
        expect(input.value).toBe('hello there');
        input.value = '   ';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector('form.paste')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root.querySelector('.error')).toBeNull();
        input.value = 'hello there';
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector('form.paste')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        expect(root.querySelector('[role=alert]')!.textContent).toBe('That is not a sign-in code.');
        await r.stop();
    });
});

describe('Link this device again, its one line (issue #251, K19)', () => {
    it('says only paste where there is no scanner, and scan or paste where the camera reads codes', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('relink-device', { acc: r.acc });
        let el = await sheetEl<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-relink-sheet');
        expect(QrScanner.supported).toBe(false);
        expect(el.shadowRoot!.querySelector('.caption')!.textContent!.trim()).toBe(
            'This sign-in expired. On another device choose Link a device, then paste its code here.',
        );
        r.store.ui.close();
        await until(() => !overlays.shadowRoot!.querySelector('aim-relink-sheet'));
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {};
        vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: () => new Promise(() => {}) } });
        expect(QrScanner.supported).toBe(true);
        r.store.ui.open('relink-device', { acc: r.acc });
        el = await sheetEl<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-relink-sheet');
        expect(el.shadowRoot!.querySelector('.caption')!.textContent!.trim()).toBe(
            'This sign-in expired. On another device choose Link a device, then scan or paste its code here.',
        );
        await r.stop();
    });
});

describe("a stanza's XML laid out", () => {
    it('keeps a comment on its own line and trims loose text between elements', () => {
        expect(formatXml('<a><!-- note --><b/>  loose  <c/></a>')).toBe('<a>\n  <!-- note -->\n  <b/>\n  loose\n  <c/>\n</a>');
    });
});

describe('a selection across shadow trees', () => {
    it('is read through the older one-argument form where the spec form throws', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<p>words</p>';
        const sel = document.getSelection()!;
        sel.removeAllRanges();
        const ranges = [{ collapsed: false }];
        const asked: unknown[][] = [];
        Object.defineProperty(sel, 'getComposedRanges', {
            configurable: true,
            value: (...args: unknown[]) => {
                asked.push(args);
                if (args[0] && typeof args[0] === 'object' && 'shadowRoots' in (args[0] as object)) throw new TypeError('older form');
                return ranges;
            },
        });
        try {
            expect(hasTextSelection()).toBe(true);
            expect(asked.at(-1)).toEqual([shadow]);
        } finally {
            delete (sel as { getComposedRanges?: unknown }).getComposedRanges;
        }
    });
});

describe('the QR scanner', () => {
    it('lets a frame the detector refuses go by and reads the next; a video that will not let go is no matter', async () => {
        vi.useFakeTimers();
        let refuse = true;
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
            detect = async () => {
                if (refuse) throw new Error('bad frame');
                return [{ rawValue: 'xmpp:ann@another.im' }];
            };
        };
        const stop = vi.fn();
        Object.defineProperty(navigator, 'mediaDevices', {
            value: { getUserMedia: async () => ({ getTracks: () => [{ stop }] }) },
            configurable: true,
        });
        const video = { readyState: 4 } as unknown as HTMLVideoElement;
        Object.defineProperty(video, 'srcObject', {
            set: () => {
                throw new Error('no media here');
            },
        });
        const seen: string[] = [];
        const scanner = new QrScanner((text) => seen.push(text), () => video);
        expect(await scanner.start()).toBe('on');
        await vi.advanceTimersByTimeAsync(1000);
        expect(seen).toEqual([]);
        refuse = false;
        await vi.advanceTimersByTimeAsync(1000);
        expect(seen[0]).toBe('xmpp:ann@another.im');
        expect(() => scanner.stop()).not.toThrow();
        expect(stop).toHaveBeenCalled();
        vi.useRealTimers();
    });
});

describe('the chat list divider where the browser keeps nothing', () => {
    it('starts with no remembered width and still resizes, with nothing kept', async () => {
        vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
            throw new DOMException('blocked', 'SecurityError');
        });
        const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
            throw new DOMException('blocked', 'SecurityError');
        });
        const shell = document.createElement('div');
        Object.defineProperty(shell, 'offsetWidth', { configurable: true, get: () => 1200 });
        const root = shell.attachShadow({ mode: 'open' });
        const list = document.createElement('div');
        Object.defineProperty(list, 'offsetWidth', { configurable: true, get: () => 300 });
        root.appendChild(list);
        const divider = document.createElement('aim-pane-divider') as HTMLElement & { updateComplete: Promise<unknown> };
        root.appendChild(divider);
        document.body.appendChild(shell);
        await divider.updateComplete;
        expect(shell.style.getPropertyValue('--list-width')).toBe('');
        divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        expect(shell.style.getPropertyValue('--list-width')).not.toBe('');
        expect(setItem).toHaveBeenCalled();
    });
});

describe("a gateway's Link sheet", () => {
    it('says the network is linked already, in the gateway\'s words or its own, and Close closes it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const overlays = await overlaysFor(store);
        store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'tg.x', name: 'Telegram' });
        let el = await sheetEl<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-gateway-register');
        transport.answer('gateway', 'registration', { registered: true, instructions: '' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.linked')!.textContent).toBe('Telegram is linked already.');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.dismiss')!.click();
        await until(() => store.ui.state.sheets.length === 0);
        expect(store.ui.state.sheets).toEqual([]);

        store.ui.open('gateway-register', { acc: 'ann@another.im', jid: 'tg.y', name: 'Telegram' });
        el = await sheetEl<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-gateway-register');
        transport.answer('gateway', 'registration', { registered: true, instructions: 'Linked to Telegram as Ann.' });
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.linked')!.textContent).toBe('Linked to Telegram as Ann.');
    });
});
