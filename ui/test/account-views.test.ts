// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { deviceLoginFromUri } from '../src/protocol/xmpp-uri.js';
import type { AimQrCode } from '../src/views/qr-code.js';
import { menuItems } from '../src/views/menus.js';
import { setXmlConsoleBacklog, xmlConsoleBacklogOn } from '../src/state/xml-console.js';
import { fakeBackend } from './fake-transport.js';
import { Preferences } from '../src/state/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened(options: ConstructorParameters<typeof MockTransport>[0] = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false, ...options }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return { backend, store, overlays };
}

/** The element a sheet kind drew, rendered. */
async function sheet<T extends HTMLElement>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the account menu', () => {
    it('offers details, connection info, the XML console and a confirmed remove, and no Disable', async () => {
        const { backend, store } = await opened();
        // The rail makes this when it draws; the menu reads it.
        accountsState(store);
        await wait(50);
        const labels = menuItems('account', { acc: ACCOUNT }, store).map((i) => i.label);
        expect(labels).toEqual(['My OMEMO keys', 'Account details…', 'Connection info', 'XML console', 'Keep the last 300 stanzas in memory', 'Remove…']);

        const removed: string[] = [];
        backend.on('account', 'Removed', (a) => removed.push(String(a.acc)));
        menuItems('account', { acc: ACCOUNT }, store)
            .find((i) => i.label === 'Remove…')!
            .run();
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.text).toContain('This deletes its local cache.');
        if (d.type === 'confirm') d.resolve(true);
        await wait(30);
        expect(removed).toEqual([ACCOUNT]);
        await backend.stop();
    });

    it("switches the backend's XML console backlog, for the installation, and shows it as it is", async () => {
        const { backend, store } = await opened();
        accountsState(store);
        await wait(30);
        const item = () => menuItems('account', { acc: ACCOUNT }, store).find((i) => i.label === 'Keep the last 300 stanzas in memory')!;
        expect(item().checked).toBe(false);
        item().run();
        expect(item().checked).toBe(true);
        // Written to the backend's setting table with no account: the installation's.
        expect(await store.api.settingGet('xml_console_backlog')).toBe('300');
        item().run();
        expect(item().checked).toBe(false);
        expect(await store.api.settingGet('xml_console_backlog')).toBe('0');
        await backend.stop();
    });

    it('reads the backlog setting as any other, and follows another writer', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        expect(xmlConsoleBacklogOn(store)).toBe(false);
        transport.event('setting', 'Changed', { key: 'xml_console_backlog', value: '120' });
        expect(xmlConsoleBacklogOn(store)).toBe(true);
        transport.event('setting', 'Changed', { key: 'xml_console_backlog', value: '0' });
        expect(xmlConsoleBacklogOn(store)).toBe(false);
        // The preferences' first read asks for it with the rest.
        void new Preferences(store).refresh().catch(() => undefined);
        expect(transport.calls('setting', 'get').map(([a]) => a.key)).toContain('xml_console_backlog');
        setXmlConsoleBacklog(store, true);
        expect(transport.calls('setting', 'set').map(([a]) => a)).toEqual([{ key: 'xml_console_backlog', value: '300' }]);
    });

    it('offers Enable for a disabled account, and never Disable', async () => {
        const { backend, store } = await opened();
        accountsState(store);
        await wait(30);
        expect(menuItems('account', { acc: ACCOUNT }, store).map((i) => i.label)).not.toContain('Enable');
        store.api.accountDisable(ACCOUNT);
        await wait(30);
        const labels = menuItems('account', { acc: ACCOUNT }, store).map((i) => i.label);
        expect(labels).toContain('Enable');
        expect(labels).not.toContain('Disable');
        await backend.stop();
    });
});

describe('the account settings sheet', () => {
    it('loads the account, saves a changed nick and closes when the save is through', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-account-settings');
        const root = el.shadowRoot!;
        expect(root.querySelector('.jid')?.textContent).toBe(ACCOUNT);
        expect(root.querySelector<HTMLInputElement>('#password')!.value).toBe('hunter2');
        expect(root.querySelector('.nick-text')?.textContent).toBe('ann');
        const save = () => root.querySelector<HTMLButtonElement>('.save')!;
        expect(save().disabled).toBe(true);

        root.querySelector<HTMLButtonElement>('.pencil')!.click();
        await el.updateComplete;
        const nick = root.querySelector<HTMLInputElement>('#nick')!;
        nick.value = 'Ann the Duck';
        nick.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(save().disabled).toBe(false);

        const sent: unknown[] = [];
        backend.on('nick', 'Changed', (a) => sent.push(a));
        save().click();
        await el.updateComplete;
        expect(root.querySelector('.status')?.textContent).toBe('Saving');
        await wait(50);
        expect(store.ui.state.sheets).toHaveLength(0);
        await expect(store.api.nickGet(ACCOUNT, ACCOUNT)).resolves.toBe('Ann the Duck');
        await backend.stop();
    });

    it('says a changed credential waits for the next connect', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-account-settings');
        const root = el.shadowRoot!;
        expect(root.querySelector('.next-connect')).toBeFalsy();
        // The URL sits under the Advanced fold, closed for an account without one.
        expect(root.querySelector('#websocket-url')).toBeNull();
        root.querySelector<HTMLButtonElement>('#advanced')!.click();
        await el.updateComplete;
        const url = root.querySelector<HTMLInputElement>('#websocket-url')!;
        url.value = 'wss://another.im/ws';
        url.dispatchEvent(new Event('input'));
        await el.updateComplete;
        expect(root.querySelector('.next-connect')?.textContent).toContain('next time this account connects');
        root.querySelector<HTMLButtonElement>('.save')!.click();
        await wait(30);
        expect((await store.api.accountGet(ACCOUNT)).websocket_url).toBe('wss://another.im/ws');
        await backend.stop();
    });

    it('saves the custom server: host, port and direct TLS reach the account row', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-account-settings');
        const root = el.shadowRoot!;
        const host = root.querySelector<HTMLInputElement>('#host')!;
        host.value = 'xmpp.another.im';
        host.dispatchEvent(new Event('input'));
        const tls = root.querySelector<HTMLSelectElement>('#tls')!;
        tls.value = 'direct';
        tls.dispatchEvent(new Event('change'));
        await el.updateComplete;
        // The port's placeholder follows the mode: direct TLS is 5223 by convention.
        expect(root.querySelector<HTMLInputElement>('#port')!.placeholder).toBe('5223');
        expect(root.querySelector('.next-connect')).toBeTruthy();
        root.querySelector<HTMLButtonElement>('.save')!.click();
        await wait(30);
        const info = await store.api.accountGet(ACCOUNT);
        expect([info.host, info.port, info.tls]).toEqual(['xmpp.another.im', null, 'direct']);
        await backend.stop();
    });

    it('links a device: the button asks the backend and the code shows as a QR with its text', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-account-settings');
        const root = el.shadowRoot!;
        expect(root.querySelector('aim-qr-code')).toBeNull();
        root.querySelector<HTMLButtonElement>('.make-link')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.make-link')!.disabled).toBe(true);
        await wait(30);
        await el.updateComplete;
        const qr = root.querySelector<AimQrCode>('aim-qr-code')!;
        expect(qr).not.toBeNull();
        const uri = root.querySelector<HTMLInputElement>('#link-device-uri')!.value;
        expect(qr.value).toBe(uri);
        expect(deviceLoginFromUri(uri)).toMatchObject({ jid: ACCOUNT, mech: 'HT-SHA-256-NONE' });
        await qr.updateComplete;
        expect(qr.shadowRoot!.querySelector('path')!.getAttribute('d')).toMatch(/^M\d+,\d+h1v1h-1z/);
        expect(root.querySelector('.link-note')?.textContent).toContain('within five minutes');
        expect(root.querySelector('.link-error')).toBeNull();
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        root.querySelector<HTMLButtonElement>('.copy-link')!.click();
        expect(copy).toHaveBeenCalledWith(uri, 'Link copied');

        // The code is dropped from view with the sheet: reopening starts over.
        store.ui.close();
        await wait(10);
        expect(overlays.shadowRoot!.querySelector('aim-account-settings')).toBeNull();
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const again = await sheet<HTMLElement>(overlays, 'aim-account-settings');
        expect(again.shadowRoot!.querySelector('aim-qr-code')).toBeNull();
        expect(again.shadowRoot!.querySelector('.make-link')).not.toBeNull();
        await backend.stop();
    });

    it('shows the server\'s refusal to link inline, in its own words', async () => {
        const { backend, store, overlays } = await opened({ fastTokens: false });
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-account-settings');
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>('.make-link')!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('aim-qr-code')).toBeNull();
        expect(root.querySelector('.link-error')?.textContent).toBe(
            'the server offers no FAST token for HT-SHA-256-NONE (XEP-0484); the device cannot be linked this way',
        );
        // Still there to try again with.
        expect(root.querySelector<HTMLButtonElement>('.make-link')!.disabled).toBe(false);
        await backend.stop();
    });

    it('carries the account\'s own trust list', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(30);
        const el = await sheet<HTMLElement>(overlays, 'aim-account-settings');
        const list = el.shadowRoot!.querySelector('aim-trust-list')!;
        expect(list.own).toBe(true);
        expect(list.jid).toBe(ACCOUNT);
        await backend.stop();
    });

    it('is one column of cards: profile, account, encryption, certificates, link a device, the danger zone', async () => {
        const { backend, store, overlays } = await opened();
        accountsState(store);
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(50);
        const el = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-account-settings');
        const root = el.shadowRoot!;
        expect([...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'))).toEqual([
            'Profile',
            'Account',
            'Encryption',
            'Certificates',
            'Link a device',
            'Danger zone',
        ]);
        // The trust list sits in the Encryption card, the picture in Profile.
        expect(root.querySelector('.encryption aim-trust-list')).not.toBeNull();
        expect(root.querySelector('.profile .picture .tap')).not.toBeNull();

        // Disable from the danger zone, then Enable is offered.
        const toggle = () => root.querySelector<HTMLButtonElement>('.toggle-enabled')!;
        expect(toggle().textContent).toContain('Disable account');
        toggle().click();
        await wait(30);
        await el.updateComplete;
        expect(toggle().textContent).toContain('Enable account');
        expect(accountsState(store).enabled(ACCOUNT)).toBe(false);

        // Remove asks first, then drops the account and closes the sheet.
        const removed: string[] = [];
        backend.on('account', 'Removed', (a) => removed.push(String(a.acc)));
        root.querySelector<HTMLButtonElement>('.remove-account')!.click();
        await wait(10);
        const d = store.ui.state.dialog!;
        expect(d.type === 'confirm' && d.text).toContain('This deletes its local cache.');
        if (d.type === 'confirm') d.resolve(true);
        await wait(30);
        expect(removed).toEqual([ACCOUNT]);
        expect(store.ui.state.sheets).toHaveLength(0);
        await backend.stop();
    });
});
