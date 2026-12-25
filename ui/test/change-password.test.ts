// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import '../src/views/account-fields.js';
import type { AimAccountFields } from '../src/views/account-fields.js';
import { flush } from './fake-transport.js';
import { seededStore } from './seeded-store.js';

/*
 * #94: the account's password changed at the server (libtacky's `account
 * change_password`), apart from the stored password the app signs in with,
 * whose field now says that is all it changes.
 */

const ACC = 'ann@another.im';

async function page(opts: { stored?: string; connected?: boolean } = {}) {
    const seeded = await seededStore({ [ACC]: [] });
    const { transport } = seeded;
    const el = document.createElement('aim-account-fields') as AimAccountFields;
    el.store = seeded.store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    await flush();
    transport.answer('account', 'get', { acc: ACC, password: opts.stored ?? 'old secret' });
    // After the page is up: the accounts' state is read from then on.
    transport.event('account', 'Enabled', { acc: ACC });
    if (opts.connected !== false) transport.event('conn', 'State', { acc: ACC, state: 'connected' });
    const root = el.shadowRoot!;
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    await redraw();
    const type = async (id: string, value: string) => {
        const input = root.querySelector<HTMLInputElement>(`#${id}`)!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await redraw();
    };
    const open = async () => {
        root.querySelector<HTMLButtonElement>('#change-password')!.click();
        await redraw();
    };
    const change = async () => {
        root.querySelector<HTMLButtonElement>('.change-password .btn.change')!.click();
        await redraw();
    };
    const errorText = () => root.querySelector('.change-password .password-error')?.textContent?.trim() ?? '';
    return { ...seeded, el, root, redraw, type, open, change, errorText };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('Change password (#94)', () => {
    it('labels the stored password as what the app signs in with', async () => {
        const { root } = await page();
        const row = root.querySelector('.account #password')!.closest('.row')!;
        expect(row.querySelector('.label')!.textContent!.trim()).toBe('Password on this device');
        expect(row.querySelector('.hint')!.textContent).toContain('Does not change it on the server');
    });

    it('sends the current and the new password, and the stored password follows', async () => {
        const { transport, root, type, open, change } = await page();
        expect(root.querySelector('#password-current')).toBeNull();
        await open();
        await type('password-current', 'old secret');
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        expect(transport.calls('account', 'change_password').map(([a]) => a)).toEqual([{ acc: ACC, password: 'new secret', old_password: 'old secret' }]);
        expect(root.querySelector<HTMLButtonElement>('.change-password .btn.change')!.disabled).toBe(true);
        transport.answer('account', 'change_password', '');
        await flush();
        await flush();
        await (root.host as AimAccountFields).updateComplete;
        // Folded, with its word; the stored password field shows the new one.
        expect(root.querySelector('#password-current')).toBeNull();
        expect(root.querySelector('.change-password .password-status')!.textContent).toContain('Password changed');
        expect(root.querySelector<HTMLInputElement>('#password')!.value).toBe('new secret');
        // Not a second write of the stored password: libtacky stored it.
        expect(transport.calls('account', 'add')).toEqual([]);
    });

    it('asks for the current password when it is left empty, and sends nothing', async () => {
        const { transport, type, open, change, errorText } = await page();
        await open();
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        expect(errorText()).toBe('Type the current password.');
        await type('password-current', 'wrong');
        await change();
        expect(errorText()).toBe('The current password is not right.');
        expect(transport.calls('account', 'change_password')).toEqual([]);
    });

    it('opens with no error, and keeps Change disabled while the new password is empty (issue #252 K91)', async () => {
        const { root, type, open, errorText } = await page();
        await open();
        expect(errorText()).toBe('');
        const button = () => root.querySelector<HTMLButtonElement>('.change-password .btn.change')!;
        expect(button().disabled).toBe(true);
        await type('password-current', 'old secret');
        expect(button().disabled).toBe(true);
        await type('password-new', 'new secret');
        expect(button().disabled).toBe(false);
        await type('password-new', '');
        expect(button().disabled).toBe(true);
        expect(errorText()).toBe('');
    });

    it('checks the form before anything is sent: a new password, typed the same twice, and the current one right', async () => {
        const { transport, root, redraw, type, open, change, errorText } = await page();
        await open();
        await type('password-current', 'old secret');
        // Enter in a field: the form is submitted with the new password empty.
        root.querySelector<HTMLFormElement>('form.change-password')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await redraw();
        expect(errorText()).toBe('Type the new password.');
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secrt');
        await change();
        expect(errorText()).toBe('The passwords do not match.');
        await type('password-repeat', 'new secret');
        await type('password-current', 'guess');
        await change();
        expect(errorText()).toBe('The current password is not right.');
        expect(transport.calls('account', 'change_password')).toEqual([]);
    });

    it('shows the server\'s refusal and keeps the fields; Cancel folds them', async () => {
        const { transport, root, type, open, change, errorText, redraw } = await page();
        await open();
        await type('password-current', 'old secret');
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        transport.fail('account', 'change_password', 'not-allowed');
        await flush();
        await redraw();
        expect(errorText()).toContain('Not allowed');
        // libtacky 1.2.26's own refusal over a stream it will not send a password on: its words as they are.
        await change();
        transport.fail('account', 'change_password', 'The password is not changed: the connection is not encrypted');
        await flush();
        await redraw();
        expect(errorText()).toBe('The password is not changed: the connection is not encrypted');
        expect(root.querySelector<HTMLInputElement>('#password-new')!.value).toBe('new secret');
        expect(root.querySelector<HTMLInputElement>('#password')!.value).toBe('old secret');
        root.querySelector<HTMLButtonElement>('.change-password .cancel')!.click();
        await redraw();
        expect(root.querySelector('#password-new')).toBeNull();
    });

    it('says the current password is not right when the server turned it down (libtacky #59)', async () => {
        const { transport, root, type, open, change, errorText, redraw } = await page();
        await open();
        await type('password-current', 'old secret');
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        transport.fail('account', 'change_password', 'The current password is not correct');
        await flush();
        await redraw();
        expect(errorText()).toBe('The current password is not right.');
        expect(root.querySelector<HTMLInputElement>('#password')!.value).toBe('old secret');
    });

    it('takes any current password for an account that stores none (signed in by a token)', async () => {
        const { transport, type, open, change } = await page({ stored: '' });
        await open();
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        expect(transport.calls('account', 'change_password').map(([a]) => a)).toEqual([{ acc: ACC, password: 'new secret' }]);
    });

    it('asks for the current password where the server wants it and this device knows none, and sends it then', async () => {
        const { transport, type, open, change, errorText, redraw } = await page({ stored: '' });
        await open();
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        transport.fail('account', 'change_password', 'the server wants the current password', { code: 'TACKY ACCOUNT PASSWORD_NEEDED' });
        await flush();
        await redraw();
        expect(errorText()).toBe('Type the current password.');
        await type('password-current', 'old secret');
        expect(errorText()).toBe('');
        await change();
        expect(transport.calls('account', 'change_password').at(-1)![0]).toEqual({ acc: ACC, password: 'new secret', old_password: 'old secret' });
    });

    it('asks for the account connected first', async () => {
        const { transport, root, type, open, change } = await page({ connected: false });
        await open();
        expect(root.querySelector('.change-password .password-offline')).not.toBeNull();
        expect(root.querySelector<HTMLButtonElement>('.change-password .btn.change')!.disabled).toBe(true);
        await type('password-current', 'old secret');
        await type('password-new', 'new secret');
        await type('password-repeat', 'new secret');
        await change();
        expect(transport.calls('account', 'change_password')).toEqual([]);
    });
});
