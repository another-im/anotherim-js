// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

/** A store over the mock, opened, with the overlays drawn -- the sheets live there. */
async function opened() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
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
    it('offers details, enable or disable, and a confirmed remove', async () => {
        const { backend, store } = await opened();
        // The rail makes this when it draws; the menu reads it.
        accountsState(store);
        await wait(50);
        const labels = menuItems('account', { acc: ACCOUNT }, store).map((i) => i.label);
        expect(labels).toEqual(expect.arrayContaining(['Account details…', 'Disable', 'Remove…']));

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

    it('offers Enable for a disabled account', async () => {
        const { backend, store } = await opened();
        store.api.accountDisable(ACCOUNT);
        await wait(30);
        expect(menuItems('account', { acc: ACCOUNT }, store).map((i) => i.label)).toContain('Enable');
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
});
