// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettings } from '../src/state/account-settings.js';
import { accountsState } from '../src/state/accounts.js';
import { Store } from '../src/state/store.js';
import { confirmOlderSignIn, sasl2Of, signInProtocolError } from '../src/state/sign-in-protocol.js';
import '../src/views/account-fields.js';
import type { AimAccountFields } from '../src/views/account-fields.js';
import '../src/views/signin-card.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import { fakeBackend, flush } from './fake-transport.js';
import { seededStore } from './seeded-store.js';

/*
 * The account's sign-in protocol, libtacky's `sasl2` (state/sign-in-protocol.ts):
 * the refusals in words naming the switch, the account page's switch and the
 * sign-in card's, each asking before it goes off.
 */

// The connection by hand is the shells'; these tests run as one.
vi.mock('../src/state/route.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../src/state/route.js')>()),
    webSocketOnly: () => false,
}));

const ACC = 'ann@another.im';
const TURN_OFF = 'Turn off modern sign-in?';

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

/** Answer the dialog on show. */
async function answer(store: Store, ok: boolean) {
    await flush();
    const dialog = store.ui.state.dialog!;
    expect(dialog.title).toBe(TURN_OFF);
    if (dialog.type === 'confirm') dialog.resolve(ok);
    await flush();
}

describe('the refusals and the row', () => {
    it('words the two refusals by where the switch is, and nothing for any other', () => {
        expect(signInProtocolError({ code: 'SASL2_REQUIRED' })).toBe(
            'The server has no SASL2. Turn off "Modern sign-in protocol" in the account settings.',
        );
        expect(signInProtocolError({ code: 'SASL2_REQUIRED' }, 'signin')).toBe(
            'The server has no SASL2. Turn off "Modern sign-in protocol" under Advanced settings.',
        );
        expect(signInProtocolError({ code: 'SASL2_ONLY' })).toContain('Turn on "Modern sign-in protocol"');
        expect(signInProtocolError({ code: 'SASL2_ONLY' }, 'signin')).toContain('under Advanced settings');
        expect(signInProtocolError({ code: 'NO_ANONYMOUS' })).toBe('');
        expect(signInProtocolError({})).toBe('');
    });

    it('reads sasl2 as on unless the row says off', () => {
        expect([sasl2Of(undefined), sasl2Of(null), sasl2Of(true), sasl2Of(1), sasl2Of('true')]).toEqual([
            true,
            true,
            true,
            true,
            true,
        ]);
        expect([sasl2Of(false), sasl2Of(0), sasl2Of('0')]).toEqual([false, false, false]);
    });

    it('asks with a short warning, Cancel focused', async () => {
        const confirm = vi.fn(async () => true);
        expect(await confirmOlderSignIn({ confirm })).toBe(true);
        expect(confirm).toHaveBeenCalledWith({
            title: TURN_OFF,
            text: 'Older sign-in: an attacker on the network can weaken it, and reconnects are slower.',
            note: 'Turn off only if your server needs it (e.g. LDAP).',
            confirm: 'Turn off',
            danger: true,
            safeFocus: true,
        });
    });

    it('says the refusal in words in the store and the rail, the code remembered per account', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const rail = accountsState(store);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: ...', code: 'SASL2_REQUIRED' });
        await flush();
        const words = 'The server has no SASL2. Turn off "Modern sign-in protocol" in the account settings.';
        expect(store.state.connError[ACC]).toBe(words);
        expect(rail.signInProtocolProblem(ACC)).toBe(words);
        expect(rail.signInProtocolProblem(ACC, 'signin')).toContain('under Advanced settings');
        // Another refusal later is that one's.
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: not-authorized', code: '' });
        await flush();
        expect(store.state.connError[ACC]).toBe('authentication failed: not-authorized');
        expect(rail.signInProtocolProblem(ACC)).toBe('');
    });
});

describe('AccountSettings.sasl2', () => {
    async function loaded(row: Record<string, unknown> = {}) {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const s = new AccountSettings(store, ACC);
        transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'pw', ...row } as never);
        transport.answer('nick', 'get', 'Me');
        await flush();
        return { transport, s };
    }

    it('reads it from the row, on when an older backend says nothing', async () => {
        expect((await loaded()).s.sasl2).toBe(true);
        expect((await loaded({ sasl2: false })).s.sasl2).toBe(false);
        expect((await loaded({ sasl2: true })).s.sasl2).toBe(true);
    });

    it('writes a change at once in an account set of its own, and nothing when unchanged', async () => {
        const { transport, s } = await loaded();
        s.setSasl2(true);
        expect(transport.calls('account', 'set')).toHaveLength(0);
        s.setSasl2(false);
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([{ acc: ACC, sasl2: false }]);
        expect(s.sasl2).toBe(false);
        // A read that was out before the write does not put it back.
        s.refresh();
        await flush();
        expect(s.sasl2).toBe(false);
    });
});

describe('the account page switch', () => {
    async function page() {
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        const seeded = await seededStore({ [ACC]: [] });
        const el = document.createElement('aim-account-fields') as AimAccountFields;
        el.store = seeded.store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        seeded.transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'pw' } as never);
        await flush();
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button.switch.sasl2')!;
        return { ...seeded, el, sw };
    }

    it('is on, named with SASL2 under it; off asks first and a Cancel sends nothing; on again goes at once', async () => {
        const { transport, store, el, sw } = await page();
        expect(sw().getAttribute('aria-checked')).toBe('true');
        const row = sw().closest('.row')!;
        expect(row.textContent).toContain('Modern sign-in protocol');
        expect(row.textContent).toContain('SASL2. Turn off only if your server needs it.');

        sw().click();
        await answer(store, false);
        await el.updateComplete;
        expect(transport.calls('account', 'set')).toEqual([]);
        expect(sw().getAttribute('aria-checked')).toBe('true');

        sw().click();
        await answer(store, true);
        await el.updateComplete;
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([{ acc: ACC, sasl2: false }]);
        expect(sw().getAttribute('aria-checked')).toBe('false');

        sw().click();
        await flush();
        await el.updateComplete;
        expect(store.ui.state.dialog).toBeFalsy();
        expect(transport.calls('account', 'set').map(([a]) => a).at(-1)).toEqual({ acc: ACC, sasl2: true });
        expect(sw().getAttribute('aria-checked')).toBe('true');
    });
});

describe('the sign-in card switch', () => {
    const root = (el: AimSignInCard) => el.shadowRoot!;

    async function mount(store: Store) {
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = store;
        el.sources = ['xmpp'];
        document.body.append(el);
        await el.updateComplete;
        return el;
    }

    async function type(el: AimSignInCard, selector: string, value: string) {
        const input = root(el).querySelector<HTMLInputElement>(selector)!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
        await el.updateComplete;
    }

    it('sits under Advanced settings, asks before it goes off, and the sign-in then carries sasl2 false; a refusal names it', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const signIn = vi.spyOn(store, 'signIn');
        const el = await mount(store);
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        expect(root(el).querySelector('input.sasl2')).toBeNull();
        root(el).querySelector<HTMLButtonElement>('.advanced')!.click();
        await el.updateComplete;
        const box = () => root(el).querySelector<HTMLInputElement>('input.sasl2')!;
        expect(box().checked).toBe(true);
        expect(box().closest('label')!.textContent).toContain('Modern sign-in protocol');

        // Cancelled: still on.
        box().checked = false;
        box().dispatchEvent(new Event('change'));
        await answer(store, false);
        await el.updateComplete;
        expect(box().checked).toBe(true);

        box().checked = false;
        box().dispatchEvent(new Event('change'));
        await answer(store, true);
        await el.updateComplete;
        expect(box().checked).toBe(false);
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;
        // Off is shown unfolded the next time the provider screen opens.
        root(el).querySelector<HTMLButtonElement>('.change-provider')!.click();
        await el.updateComplete;
        expect(box().checked).toBe(false);
        root(el).querySelector<HTMLFormElement>('form.provider')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await el.updateComplete;

        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        await type(el, '#address', 'owl');
        await type(el, '#pw', 'hoot');
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
        expect(signIn).toHaveBeenCalledWith('owl@another.im', 'hoot', '', { host: '', port: 0, directTls: false, sasl2: false });
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([{ acc: 'owl@another.im', password: 'hoot', sasl2: false }]);

        transport.event('conn', 'AuthError', { acc: 'owl@another.im', message: 'authentication failed: ...', code: 'SASL2_ONLY' });
        await flush();
        await el.updateComplete;
        expect(root(el).querySelector('.banner')!.textContent).toBe(
            'The server needs SASL2. Turn on "Modern sign-in protocol" under Advanced settings.',
        );
        await backend.stop();
    });

    it('sends nothing of it while on', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const el = await mount(store);
        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        await type(el, '#address', 'owl');
        await type(el, '#pw', 'hoot');
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(transport.calls('account', 'add').map(([a]) => a)).toEqual([{ acc: 'owl@another.im', password: 'hoot' }]);
        transport.event('conn', 'AuthError', { acc: 'owl@another.im', message: 'x', code: 'SASL2_REQUIRED' });
        await flush();
        await el.updateComplete;
        expect(root(el).querySelector('.banner')!.textContent).toContain('Turn off "Modern sign-in protocol" under Advanced settings.');
        await backend.stop();
    });
});
