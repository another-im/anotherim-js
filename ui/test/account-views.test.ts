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

/** Contact info about ourselves, which is what Account details became, and its account cards. */
async function own(overlays: AimOverlays) {
    const ci = await sheet<HTMLElement & { updateComplete: Promise<unknown> }>(overlays, 'aim-contact-info');
    const fieldsEl = ci.shadowRoot!.querySelector('aim-account-fields') as HTMLElement & { updateComplete: Promise<unknown> };
    await fieldsEl.updateComplete;
    return { ci, root: ci.shadowRoot!, el: fieldsEl, fields: fieldsEl.shadowRoot! };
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
    it('offers the account (details and keys in one), the connection info, the XML console and a confirmed remove; no Disable', async () => {
        const { backend, store } = await opened();
        // The rail makes this when it draws; the menu reads it.
        accountsState(store);
        await wait(50);
        const items = menuItems('account', { acc: ACCOUNT }, store);
        expect(items.map((i) => i.label)).toEqual(['Account details…', 'Connection info', 'XML console', 'Remove…']);
        items[0]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'contact-info', props: { acc: ACCOUNT, jid: ACCOUNT } });
        items[1]!.run();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'server-info', props: { acc: ACCOUNT } });
        store.ui.closeAll();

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

    it('has no switch for the XML console backlog (gone 2026-10-10)', async () => {
        const { backend, store } = await opened();
        accountsState(store);
        await wait(30);
        const labels = menuItems('account', { acc: ACCOUNT }, store).map((i) => i.label);
        expect(labels.some((l) => /stanzas in memory/.test(l))).toBe(false);
        await backend.stop();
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

describe('contact info about ourselves (Account details)', () => {
    it('loads the account and saves a changed name from the pencil, the page staying up', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { ci, root, fields } = await own(overlays);
        expect(root.querySelector('.fact.address .jid')?.textContent?.trim()).toBe(ACCOUNT);
        expect(fields.querySelector<HTMLInputElement>('#password')!.value).toBe('hunter2');
        expect(root.querySelector('.nick-text')?.textContent).toBe('ann');
        // Nothing edited: no Save.
        expect(fields.querySelector('.save')).toBeNull();

        root.querySelector<HTMLButtonElement>('.pencil')!.click();
        await ci.updateComplete;
        const nick = root.querySelector<HTMLInputElement>('#nick')!;
        nick.value = 'Ann the Duck';
        nick.dispatchEvent(new Event('input'));
        nick.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await ci.updateComplete;
        expect(root.querySelector('.own-name .caption')?.textContent).toBe('Saving');
        await wait(50);
        await ci.updateComplete;
        expect(store.ui.state.sheets).toHaveLength(1);
        expect(root.querySelector('#nick')).toBeNull();
        await expect(store.api.nickGet(ACCOUNT, ACCOUNT)).resolves.toBe('Ann the Duck');
        await backend.stop();
    });

    it('says a changed credential waits for the next connect, and saves it', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { el, fields: root } = await own(overlays);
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

    it('drops the edits on Cancel', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { el, fields: root } = await own(overlays);
        const host = root.querySelector<HTMLInputElement>('#host')!;
        host.value = 'xmpp.another.im';
        host.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.cancel')!.click();
        await el.updateComplete;
        expect(root.querySelector<HTMLInputElement>('#host')!.value).toBe('');
        expect(root.querySelector('.save')).toBeNull();
        await backend.stop();
    });

    it('saves the custom server: host, port and direct TLS reach the account row', async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { el, fields: root } = await own(overlays);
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
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { el, fields: root } = await own(overlays);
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

        // The code is dropped from view with the page: reopening starts over.
        store.ui.close();
        await wait(10);
        expect(overlays.shadowRoot!.querySelector('aim-contact-info')).toBeNull();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const again = await own(overlays);
        expect(again.fields.querySelector('aim-qr-code')).toBeNull();
        expect(again.fields.querySelector('.make-link')).not.toBeNull();
        await backend.stop();
    });

    it("shows the server's refusal to link inline, in its own words", async () => {
        const { backend, store, overlays } = await opened({ fastTokens: false });
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { el, fields: root } = await own(overlays);
        root.querySelector<HTMLButtonElement>('.make-link')!.click();
        await wait(30);
        await el.updateComplete;
        expect(root.querySelector('aim-qr-code')).toBeNull();
        expect(root.querySelector('.link-error')?.textContent).toBe(
            'the server offers no FAST token for HT-SHA-256-NONE (XEP-0484); the device cannot be linked this way',
        );
        expect(root.querySelector<HTMLButtonElement>('.make-link')!.disabled).toBe(false);
        await backend.stop();
    });

    it("opens the account's own trust list from the Encryption tile, where My OMEMO keys was", async () => {
        const { backend, store, overlays } = await opened();
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(30);
        const { root } = await own(overlays);
        root.querySelector<HTMLButtonElement>('.tile.encryption')!.click();
        await wait(30);
        const info = await sheet<HTMLElement>(overlays, 'aim-encryption-info');
        const list = info.shadowRoot!.querySelector('aim-trust-list.ours') as HTMLElement & { own: boolean; jid: string; removable: boolean };
        expect(list.own).toBe(true);
        expect(list.removable).toBe(true);
        expect(list.jid).toBe(ACCOUNT);
        expect(info.shadowRoot!.querySelector('aim-trust-list.theirs, .card.status')).toBeNull();
        await backend.stop();
    });

    it('carries the picture in the head and the account cards: account, certificates, link a device, the danger zone', async () => {
        const { backend, store, overlays } = await opened();
        accountsState(store);
        store.ui.open('contact-info', { acc: ACCOUNT, jid: ACCOUNT });
        await wait(50);
        const { root: ci, el, fields: root } = await own(overlays);
        expect(ci.querySelector('.head .picture .tap')).not.toBeNull();
        expect([...root.querySelectorAll('.card')].map((c) => c.getAttribute('aria-label'))).toEqual([
            'Account',
            'Certificates',
            'Link a device',
            'Danger zone',
        ]);

        // Disable from the danger zone, then Enable is offered.
        const toggle = () => root.querySelector<HTMLButtonElement>('.toggle-enabled')!;
        expect(toggle().textContent).toContain('Disable account');
        toggle().click();
        await wait(30);
        await el.updateComplete;
        expect(toggle().textContent).toContain('Enable account');
        expect(accountsState(store).enabled(ACCOUNT)).toBe(false);

        // Remove asks first, then drops the account and closes the page.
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
