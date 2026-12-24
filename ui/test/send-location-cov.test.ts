// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { canLocate, locate } from '../src/views/sheets/send-location.js';
import type { AimSendLocation } from '../src/views/sheets/send-location.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { calls, overlaysFor, rig, sheetEl, shadow, tick, type, until } from './views2-cov-helpers.js';

/*
 * The attach menu's Location sheet: a fix from the page's geolocation or the
 * Android shell, shown with its accuracy, a name and an address for the
 * place, and Send through message send_location.
 */

const PAVEL = 'pavel@another.im';

afterEach(() => {
    document.body.innerHTML = '';
    delete (globalThis as { AndroidShell?: unknown }).AndroidShell;
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

type Geo = Pick<Navigator, 'geolocation'>;

function geoAnswering(answer: (ok: PositionCallback, fail: PositionErrorCallback) => void): Geo {
    return { geolocation: { getCurrentPosition: (ok: PositionCallback, fail?: PositionErrorCallback | null) => answer(ok, fail!) } as unknown as Geolocation };
}

function position(lat: number, lon: number, accuracy: number): GeolocationPosition {
    return { coords: { latitude: lat, longitude: lon, accuracy } } as GeolocationPosition;
}

describe("the page's geolocation", () => {
    it('is offered only where the browser has one, or the Android shell can locate', () => {
        expect(canLocate({}, null)).toBe(false);
        expect(canLocate(geoAnswering(() => {}), null)).toBe(true);
        expect(canLocate({ geolocation: {} as Geolocation }, null)).toBe(false);
        // The shell decides on Android, whatever the page has.
        expect(canLocate(geoAnswering(() => {}), {})).toBe(false);
    });

    it('is not offered in the Linux app, whose shell grants no page a location', () => {
        const nav = (userAgent: string) => ({ ...geoAnswering(() => {}), userAgent });
        const gtk = nav('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15');
        expect(canLocate(gtk, null, true)).toBe(false);
        expect(canLocate(gtk, null, false)).toBe(true);
        expect(canLocate(nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/140.0'), null, true)).toBe(true);
    });

    it('a fix is rounded to whole metres; each refusal is said in words', async () => {
        await expect(locate(geoAnswering((ok) => ok(position(59.4, 24.7, 12.6))))).resolves.toEqual({ lat: 59.4, lon: 24.7, accuracy: 13 });
        await expect(locate(geoAnswering((ok) => ok(position(1, 2, 0))))).resolves.toEqual({ lat: 1, lon: 2, accuracy: 0 });
        const fail = (code: number) => locate(geoAnswering((_ok, err) => err({ code } as GeolocationPositionError)));
        await expect(fail(1)).rejects.toThrow('Location is turned off for this app.');
        await expect(fail(3)).rejects.toThrow('Finding your location took too long.');
        await expect(fail(2)).rejects.toThrow('Your location could not be found.');
    });

    it('goes to the Android shell when it can locate, and a fix that is no number is not found', async () => {
        const win = window as unknown as { __anotherLocation?: (a: Record<string, unknown>) => void };
        (globalThis as { AndroidShell?: unknown }).AndroidShell = fakeAndroidShell({
            locate: () => setTimeout(() => win.__anotherLocation?.({ lat: 'north', lon: 1 }), 1),
        });
        await expect(locate(geoAnswering(() => {}))).rejects.toThrow('Your location could not be found.');
        (globalThis as { AndroidShell?: unknown }).AndroidShell = fakeAndroidShell({
            locate: () => setTimeout(() => win.__anotherLocation?.({ error: 'off' }), 1),
        });
        await expect(locate(geoAnswering(() => {}))).rejects.toThrow('Your location could not be found.');
        (globalThis as { AndroidShell?: unknown }).AndroidShell = fakeAndroidShell({
            locate: () => setTimeout(() => win.__anotherLocation?.({ lat: 3, lon: 4 }), 1),
        });
        await expect(locate(geoAnswering(() => {}))).resolves.toEqual({ lat: 3, lon: 4, accuracy: 0 });
    });
});

describe('the Send location sheet', () => {
    it('shows the fix it was given and sends it with a name and an address, then closes', async () => {
        const r = await rig();
        await r.store.openChat(PAVEL);
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('send-location', { acc: r.acc, jid: PAVEL, fix: { lat: 59.437, lon: 24.7536, accuracy: 15 } });
        const el = await sheetEl<AimSendLocation>(overlays, 'aim-send-location');
        const root = await shadow(el);
        expect(root.querySelector('.coords')!.textContent).toContain('59.437');
        expect(root.textContent).toContain('within 15 m');
        expect(root.querySelector('.finding')).toBeNull();
        type(root.querySelector('input.name'), '  Office  ');
        type(root.querySelector('input.address'), ' Main street 1 ');
        await el.updateComplete;
        const send = root.querySelector('button.send') as HTMLButtonElement;
        expect(send.disabled).toBe(false);
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        expect(calls(r, 'message', 'send_location')[0]!.a).toEqual({ acc: r.acc, jid: PAVEL, lat: 59.437, lon: 24.7536, accuracy: 15, name: 'Office', address: 'Main street 1' });
        await until(() => r.store.state.messages.some((m: Message) => m.content?.type === 'location' && m.content.name === 'Office'));
        expect(r.store.state.messages.some((m) => m.content?.type === 'location' && m.content.name === 'Office')).toBe(true);
        await r.stop();
    });

    it('a fix without accuracy sends only where; Cancel closes without sending', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('send-location', { jid: PAVEL, fix: { lat: 1, lon: 2, accuracy: 0 } });
        let el = await sheetEl<AimSendLocation>(overlays, 'aim-send-location');
        let root = await shadow(el);
        expect(el.acc).toBe(r.store.state.activeAccount);
        expect(root.textContent).not.toContain('within');
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(calls(r, 'message', 'send_location').at(-1)!.a).toEqual({ acc: r.acc, jid: PAVEL, lat: 1, lon: 2 });

        const before = r.sent.length;
        r.store.ui.open('send-location', { jid: PAVEL, fix: { lat: 1, lon: 2, accuracy: 0 } });
        el = await sheetEl<AimSendLocation>(overlays, 'aim-send-location');
        root = await shadow(el);
        (root.querySelector('button.btn--quiet') as HTMLButtonElement).click();
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        expect(r.sent.slice(before).some((s) => s.n === 'send_location')).toBe(false);
        await r.stop();
    });

    it('a send the backend refuses stays open with the reason; Send again works', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        const request = r.backend.request.bind(r.backend);
        let refuse = true;
        r.backend.request = ((m: string, n: string, a?: Record<string, unknown>) =>
            refuse && n === 'send_location' ? Promise.reject(new Error('the server is away')) : request(m, n, a as never)) as typeof r.backend.request;
        r.store.ui.open('send-location', { jid: PAVEL, fix: { lat: 1, lon: 2, accuracy: 3 } });
        const el = await sheetEl<AimSendLocation>(overlays, 'aim-send-location');
        const root = await shadow(el);
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => !!root.querySelector('.error'));
        expect(root.querySelector('[role=alert]')!.textContent).toBe('the server is away');
        expect(r.store.ui.state.sheets.length).toBe(1);
        expect((root.querySelector('button.send') as HTMLButtonElement).disabled).toBe(false);
        refuse = false;
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        await r.stop();
    });

    it('asks the platform when given no fix: "Finding…", then the fix, or the reason with nothing to send', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        let answer: PositionCallback | null = null;
        let refuse: PositionErrorCallback | null = null;
        vi.stubGlobal('navigator', {
            ...geoAnswering((ok, fail) => {
                answer = ok;
                refuse = fail;
            }),
        });
        r.store.ui.open('send-location', { jid: PAVEL, fix: 'not a fix' });
        const el = await sheetEl<AimSendLocation>(overlays, 'aim-send-location');
        const root = await shadow(el);
        expect(root.querySelector('.finding')!.textContent).toContain('Finding where you are');
        expect((root.querySelector('button.send') as HTMLButtonElement).disabled).toBe(true);
        expect(root.querySelector('input.name')).toBeNull();
        // Submitting with nothing found does nothing.
        root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await tick(5);
        expect(calls(r, 'message', 'send_location')).toEqual([]);
        answer!(position(10, 20, 4));
        await until(() => !!root.querySelector('.coords'));
        expect(root.querySelector('.coords')!.textContent).toContain('10');
        expect(root.querySelector('.finding')).toBeNull();
        r.store.ui.closeAll();
        await overlays.updateComplete;

        r.store.ui.open('send-location', { jid: PAVEL });
        const el2 = await sheetEl<AimSendLocation>(overlays, 'aim-send-location');
        const root2 = await shadow(el2);
        refuse!({ code: 1 } as GeolocationPositionError);
        await until(() => !!root2.querySelector('.error'));
        expect(root2.querySelector('.error')!.textContent).toBe('Location is turned off for this app.');
        expect(root2.querySelector('.finding')).toBeNull();
        expect(root2.querySelector('.coords')).toBeNull();
        expect((root2.querySelector('button.send') as HTMLButtonElement).disabled).toBe(true);
        await r.stop();
    });
});
