// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/account-fields.js';
import type { AimAccountFields } from '../src/views/account-fields.js';
import { flush } from './fake-transport.js';
import { seededStore } from './seeded-store.js';

/*
 * The account page's Certificates card in the desktop app, where the app
 * keeps its own exceptions (a browser tab leaves them to the browser), the
 * Account card's form sent with Enter, and its Remove account row.
 */

const ACC = 'ann@another.im';
const SHA = 'ab'.repeat(32);

async function page(opts: { app?: boolean } = {}) {
    if (opts.app !== false) vi.stubGlobal('__TAURI_INTERNALS__', {});
    const seeded = await seededStore({ [ACC]: [] });
    const el = document.createElement('aim-account-fields') as AimAccountFields;
    el.store = seeded.store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { ...seeded, el, root, redraw };
}

const certRows = (root: ShadowRoot) => [...root.querySelectorAll('.certificates .cert')].map((r) => r.textContent!.replace(/\s+/g, ' ').trim());

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

describe('the Certificates card in the app', () => {
    it('lists the accepted certificates, and removes one after a confirm, reading the list again', async () => {
        const { transport, store, root, redraw } = await page();
        expect(transport.calls('account', 'certificates').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.answer('account', 'certificates', [
            { host: 'example.org', sha256: SHA },
            { host: 'upload.example.org', sha256: '', ignore_until: 1_900_000_000 },
        ] as never);
        await redraw();
        const rows = certRows(root);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toContain('example.org');
        expect(rows[0]).toContain(`Trusted certificate ${SHA}`);
        expect(rows[1]).toContain('Errors ignored until');

        // Cancelled: nothing sent.
        root.querySelector<HTMLButtonElement>('.certificates .cert')!.click();
        await flush();
        let dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Stop trusting this certificate?');
        expect(dialog.type === 'confirm' && dialog.text).toBe("example.org's certificate is checked again at the next connection.");
        if (dialog.type === 'confirm') dialog.resolve(false);
        await flush();
        expect(transport.calls('account', 'untrust_certificate')).toEqual([]);

        root.querySelector<HTMLButtonElement>('.certificates .cert')!.click();
        await flush();
        dialog = store.ui.state.dialog!;
        if (dialog.type === 'confirm') dialog.resolve(true);
        await flush();
        expect(transport.calls('account', 'untrust_certificate').map(([a]) => a)).toEqual([{ acc: ACC, host: 'example.org' }]);
        transport.answer('account', 'untrust_certificate', null);
        await flush();
        // Read again; an answer that is no list reads as none.
        transport.answer('account', 'certificates', 'nothing' as never);
        await redraw();
        expect(certRows(root)).toEqual([]);
        // None left: no card at all (the review of 2026-10-27).
        expect(root.querySelector('.certificates')).toBeNull();
    });

    it('says why a certificate could not be removed, and shows none where the list cannot be read', async () => {
        const { transport, store, root, redraw } = await page();
        transport.answer('account', 'certificates', [{ host: 'example.org', sha256: SHA }] as never);
        await redraw();
        root.querySelector<HTMLButtonElement>('.certificates .cert')!.click();
        await flush();
        const dialog = store.ui.state.dialog!;
        if (dialog.type === 'confirm') dialog.resolve(true);
        await flush();
        transport.fail('account', 'untrust_certificate', 'the store is locked');
        await flush();
        expect(store.ui.state.toast).toBe('the store is locked');
        transport.fail('account', 'certificates', 'the store is locked');
        await redraw();
        expect(root.querySelector('.certificates')).toBeNull();
    });

    it('in a browser tab, where the browser checks the certificate, has no card and reads no list', async () => {
        const { transport, root } = await page({ app: false });
        expect(root.querySelector('.certificates')).toBeNull();
        expect(transport.calls('account', 'certificates')).toEqual([]);
    });
});

describe('the Account card’s form', () => {
    it('saves a changed password on Enter, and sends nothing for Enter with nothing changed', async () => {
        const { transport, root, el } = await page({ app: false });
        const form = root.querySelector('form')!;
        transport.sent = [];
        form.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(transport.sent).toEqual([]);

        const pw = root.querySelector<HTMLInputElement>('#password')!;
        pw.value = 'correct horse';
        pw.dispatchEvent(new Event('input'));
        await el.updateComplete;
        const submit = new Event('submit', { cancelable: true });
        form.dispatchEvent(submit);
        expect(submit.defaultPrevented).toBe(true);
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([expect.objectContaining({ acc: ACC, password: 'correct horse' })]);
    });
});

describe('Log out', () => {
    it('removes the account only after a confirm, and tells the page it is gone', async () => {
        const { transport, store, el, root } = await page({ app: false });
        const gone = vi.fn();
        document.body.addEventListener('account-removed', gone);
        const row = root.querySelector<HTMLButtonElement>('.remove-account')!;
        expect(row.classList.contains('danger')).toBe(true);

        row.click();
        await flush();
        let dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('Log out');
        expect(dialog.type === 'confirm' && dialog.text).toBe(`Log out of ${ACC}? Its messages and keys are deleted from this device. Without another device of yours, encrypted chats cannot be read again.`);
        if (dialog.type === 'confirm') dialog.resolve(false);
        await flush();
        expect(transport.calls('account', 'remove')).toEqual([]);
        expect(gone).not.toHaveBeenCalled();

        row.click();
        await flush();
        dialog = store.ui.state.dialog!;
        if (dialog.type === 'confirm') dialog.resolve(true);
        await flush();
        expect(transport.calls('account', 'remove').map(([a]) => a)).toEqual([{ acc: ACC }]);
        expect(gone).toHaveBeenCalledOnce();
        expect((gone.mock.calls[0]![0] as CustomEvent).detail).toBe(ACC);
        document.body.removeEventListener('account-removed', gone);
        el.remove();
    });
});
