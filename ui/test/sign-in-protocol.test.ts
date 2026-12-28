// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettings } from '../src/state/account-settings.js';
import { accountsState } from '../src/state/accounts.js';
import { Store } from '../src/state/store.js';
import { confirmOlderSignIn, sasl2Of, signInProtocolError } from '../src/state/sign-in-protocol.js';
import '../src/views/account-fields.js';
import type { AimAccountFields } from '../src/views/account-fields.js';
import '../src/views/account-page.js';
import type { AimAccountHead } from '../src/views/account-page.js';
import '../src/views/signin-card.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import { fakeBackend, flush } from './fake-transport.js';
import { seededStore } from './seeded-store.js';

/*
 * The account's sign-in protocol, libtacky's `sasl2`, and its pin (libtacky
 * 1.3.8; state/sign-in-protocol.ts): the refusals in words (a weaker offer
 * than before may be an attack, and nothing tells the reader to turn the
 * protocol off), the account page's switch and the sign-in card's, each
 * asking before it goes off, twice on an account that has used SASL2, and
 * the sign-in card leaving an existing account alone (the audit's B7).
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
    it('words the refusals, never advising to turn the protocol off, SASL2_ONLY by where the switch is, and nothing for any other', () => {
        const required = 'The server has no modern sign-in, which this account requires. Nothing was sent.';
        expect(signInProtocolError({ code: 'SASL2_REQUIRED' })).toBe(required);
        expect(signInProtocolError({ code: 'SASL2_REQUIRED' }, 'signin')).toBe(required);
        const downgrade = 'Sign-in stopped. This may be an attack on the connection. Your password was not sent.';
        expect(signInProtocolError({ code: 'DOWNGRADE_REFUSED' })).toBe(downgrade);
        expect(signInProtocolError({ code: 'DOWNGRADE_REFUSED' }, 'signin')).toBe(downgrade);
        expect(signInProtocolError({ code: 'SASL2_ONLY' })).toContain('Turn it on in the account settings');
        expect(signInProtocolError({ code: 'SASL2_ONLY' }, 'signin')).toContain('under Advanced settings');
        // A certificate only the user's pin trusts, a server offering only what a pin does not allow: the fix is a proper certificate or the switch off.
        const pinned = 'Only you trust this server’s certificate. Ask its admin, or turn off "Modern sign-in protocol".';
        expect(signInProtocolError({ code: 'CERT_PINNED_ONLY' })).toBe(pinned);
        expect(signInProtocolError({ code: 'CERT_PINNED_ONLY' }, 'signin')).toBe(pinned);
        // A linked device's token this server takes nowhere (libtacky 1.5-rc3).
        expect(signInProtocolError({ code: 'TOKEN_UNUSABLE' })).toBe('This server does not accept a sign-in by link here. Use your password.');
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
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith({
            title: TURN_OFF,
            text: 'Older sign-in: an attacker on the network can weaken it, and reconnects are slower.',
            note: 'Turn off only if your server needs it (e.g. LDAP).',
            confirm: 'Turn off',
            danger: true,
            safeFocus: true,
        });
    });

    it('asks a second, plainer question naming PLAIN for an account that has used SASL2; either Cancel keeps it on', async () => {
        const yes = vi.fn(async () => true);
        expect(await confirmOlderSignIn({ confirm: yes }, true)).toBe(true);
        expect(yes).toHaveBeenCalledTimes(2);
        expect(yes.mock.calls[1]).toEqual([
            {
                title: 'This account has used modern sign-in',
                text: 'Your password may be sent as is (PLAIN) to whoever answers.',
                confirm: 'Turn off anyway',
                danger: true,
                safeFocus: true,
            },
        ]);
        const second = vi.fn(async () => second.mock.calls.length === 1);
        expect(await confirmOlderSignIn({ confirm: second }, true)).toBe(false);
        const first = vi.fn(async () => false);
        expect(await confirmOlderSignIn({ confirm: first }, true)).toBe(false);
        expect(first).toHaveBeenCalledTimes(1);
    });

    it('says the refusal in words in the store and the rail, the code remembered per account', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const rail = accountsState(store);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: ...', code: 'DOWNGRADE_REFUSED' });
        await flush();
        const words = 'Sign-in stopped. This may be an attack on the connection. Your password was not sent.';
        expect(store.state.connError[ACC]).toBe(words);
        expect(rail.signInProtocolProblem(ACC)).toBe(words);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: ...', code: 'SASL2_ONLY' });
        await flush();
        expect(rail.signInProtocolProblem(ACC, 'signin')).toContain('under Advanced settings');
        // On the account's page while it stands, gone with the next connect.
        transport.event('conn', 'AuthError', { acc: ACC, message: 'x', code: 'DOWNGRADE_REFUSED' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(rail.signInStopped(ACC)).toBe(true);
        const head = document.createElement('aim-account-head') as AimAccountHead;
        Object.assign(head, { store, acc: ACC });
        document.body.append(head);
        await head.updateComplete;
        const said = () => head.shadowRoot!.querySelector('.stopped')?.textContent;
        expect(said()).toBe(words);
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        await head.updateComplete;
        expect(said()).toBeUndefined();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect([rail.signInStopped(ACC), rail.signInProtocolProblem(ACC)]).toEqual([false, '']);
        head.remove();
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

    it('reads sasl2_used, false when an older backend says nothing', async () => {
        expect((await loaded()).s.sasl2Used).toBe(false);
        expect((await loaded({ sasl2_used: true })).s.sasl2Used).toBe(true);
    });

    /** Answer the fence `account get` the write sends behind its `account set`. */
    async function fence(transport: Awaited<ReturnType<typeof loaded>>['transport']) {
        await flush();
        transport.answer('account', 'get', true);
        await flush();
    }

    it('writes a change at once in an account set of its own, shown once libtacky took it, and nothing when unchanged', async () => {
        const { transport, s } = await loaded();
        await s.setSasl2(true);
        expect(transport.calls('account', 'set')).toHaveLength(0);
        const off = s.setSasl2(false);
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([{ acc: ACC, sasl2: false }]);
        // Not yet answered: the switch still shows what is stored (the audit's I7).
        expect([s.sasl2, s.sasl2Busy]).toEqual([true, true]);
        await fence(transport);
        await off;
        expect([s.sasl2, s.sasl2Busy, s.sasl2Error]).toEqual([false, false, '']);
        // A read that was out before the write does not put it back.
        s.refresh();
        await flush();
        expect(s.sasl2).toBe(false);
        // On again is "" (SASL2 where offered, held to the pin), not 1 (required).
        const on = s.setSasl2(true);
        await fence(transport);
        await on;
        expect(transport.calls('account', 'set').map(([a]) => a).at(-1)).toEqual({ acc: ACC, sasl2: '' });
        expect(s.sasl2).toBe(true);
    });

    it("stays on with libtacky's words when the write is refused, and carries the confirmation when given", async () => {
        const { transport, s } = await loaded({ sasl2_used: true });
        const off = s.setSasl2(false);
        await flush();
        const [, token] = transport.calls('account', 'set').at(-1)!;
        transport.deliver(['error', token!, 'Invalid sasl2: this account has signed in over SASL2 (XEP-0388); turning it off needs -confirm_downgrade 1']);
        await fence(transport);
        await off;
        expect(s.sasl2).toBe(true);
        expect(s.sasl2Error).toContain('confirm_downgrade');
        const confirmed = s.setSasl2(false, true);
        await fence(transport);
        await confirmed;
        expect(transport.calls('account', 'set').map(([a]) => a).at(-1)).toEqual({ acc: ACC, sasl2: false, confirm_downgrade: true });
        expect([s.sasl2, s.sasl2Used, s.sasl2Error]).toEqual([false, false, '']);
    });
});

describe('the account page switch', () => {
    async function page(row: Record<string, unknown> = {}) {
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        const seeded = await seededStore({ [ACC]: [] });
        const el = document.createElement('aim-account-fields') as AimAccountFields;
        el.store = seeded.store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        seeded.transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'pw', ...row } as never);
        await flush();
        await el.updateComplete;
        const sw = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button.switch.sasl2')!;
        // The write's fence (`account get` behind the `account set`), answered.
        const fenced = async () => {
            await flush();
            seeded.transport.answer('account', 'get', true);
            await flush();
            await el.updateComplete;
        };
        return { ...seeded, el, sw, fenced };
    }

    it('is on, named with SASL2 under it; off asks first and a Cancel sends nothing; on again goes at once', async () => {
        const { transport, store, el, sw, fenced } = await page();
        expect(sw().getAttribute('aria-checked')).toBe('true');
        const row = sw().closest('.row')!;
        expect(row.textContent).toContain('Modern sign-in protocol');
        expect(row.textContent).toContain('SASL2. Turn off only if your server needs it.');
        // A TCP account, the desktop's own TLS: no WebSocket line.
        expect(el.shadowRoot!.querySelector('.sasl2-ws')).toBeNull();

        sw().click();
        await answer(store, false);
        await el.updateComplete;
        expect(transport.calls('account', 'set')).toEqual([]);
        expect(sw().getAttribute('aria-checked')).toBe('true');

        sw().click();
        await answer(store, true);
        await el.updateComplete;
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([{ acc: ACC, sasl2: false }]);
        // Shown once libtacky answered, not before (the audit's I7): while
        // the write is out the switch shows what is stored, busy and shut.
        expect(sw().getAttribute('aria-checked')).toBe('true');
        expect([sw().disabled, sw().getAttribute('aria-busy')]).toEqual([true, 'true']);
        await fenced();
        expect(sw().getAttribute('aria-checked')).toBe('false');
        expect([sw().disabled, sw().getAttribute('aria-busy')]).toEqual([false, null]);

        sw().click();
        await fenced();
        expect(store.ui.state.dialog).toBeFalsy();
        expect(transport.calls('account', 'set').map(([a]) => a).at(-1)).toEqual({ acc: ACC, sasl2: '' });
        expect(sw().getAttribute('aria-checked')).toBe('true');
    });

    it("goes back to what is stored, libtacky's words under it, when the write is refused", async () => {
        const { transport, store, el, sw } = await page();
        sw().click();
        await answer(store, true);
        const [, token] = transport.calls('account', 'set').at(-1)!;
        transport.deliver(['error', token!, 'Invalid sasl2: the store is locked']);
        await flush();
        transport.answer('account', 'get', true);
        await flush();
        await el.updateComplete;
        expect([sw().getAttribute('aria-checked'), sw().disabled, sw().getAttribute('aria-busy')]).toEqual(['true', false, null]);
        expect(el.shadowRoot!.querySelector('.sasl2-error')!.textContent).toContain('the store is locked');
    });

    it('says under it, for an account with a WebSocket URL, that SASL2 is taken only where offered', async () => {
        const { el } = await page({ websocket_url: 'wss://another.im/ws' });
        const line = el.shadowRoot!.querySelector('.sasl2-ws');
        expect(line!.textContent).toContain('Over WebSocket: SASL2 only when the server offers it.');
    });

    it('asks twice, naming PLAIN, on an account that has used SASL2, and the write carries the confirmation', async () => {
        const { transport, store, sw, fenced } = await page({ sasl2_used: true });
        sw().click();
        await answer(store, true);
        expect(store.ui.state.dialog!.title).toBe('This account has used modern sign-in');
        expect(store.ui.state.dialog!.text).toContain('(PLAIN)');
        const d = store.ui.state.dialog!;
        if (d.type === 'confirm') d.resolve(true);
        await fenced();
        expect(transport.calls('account', 'set').map(([a]) => a)).toEqual([{ acc: ACC, sasl2: false, confirm_downgrade: true }]);
        expect(sw().getAttribute('aria-checked')).toBe('false');
    });
});

describe('forgetting the sign-in security history (libtacky reset_sasl_pin)', () => {
    async function page(row: Record<string, unknown> = {}) {
        vi.stubGlobal('__TAURI_INTERNALS__', {});
        const seeded = await seededStore({ [ACC]: [] });
        const el = document.createElement('aim-account-fields') as AimAccountFields;
        el.store = seeded.store;
        el.acc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        seeded.transport.answer('account', 'get', { acc: ACC, enabled: true, password: 'pw', ...row } as never);
        await flush();
        await el.updateComplete;
        const forget = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button.forget-sign-in');
        return { ...seeded, el, forget };
    }

    it('is offered only to an account with a pin', async () => {
        expect((await page()).forget()).toBeNull();
        expect((await page({ sasl2_used: true })).forget()).not.toBeNull();
        const f = (await page({ sasl_floor: 'plain' })).forget();
        expect(f!.textContent).toContain('Forget sign-in security history');
    });

    it('asks with a danger confirm saying what it lets through; Cancel sends nothing, Forget resets the pin and the row goes', async () => {
        const { transport, store, el, forget } = await page({ sasl2_used: true, sasl_floor: 'plus' });
        forget()!.click();
        await flush();
        const d = store.ui.state.dialog!;
        if (d.type !== 'confirm') throw new Error('a confirm was expected');
        expect([d.title, d.text, d.note, d.danger]).toEqual([
            'Forget sign-in security history?',
            'The next sign-in will accept whatever the server offers.',
            "Only do this if your server's admin changed the server.",
            true,
        ]);
        if (d.type === 'confirm') d.resolve(false);
        await flush();
        expect(transport.calls('account', 'reset_sasl_pin')).toEqual([]);
        forget()!.click();
        await flush();
        const d2 = store.ui.state.dialog!;
        if (d2.type === 'confirm') d2.resolve(true);
        await flush();
        expect(transport.calls('account', 'reset_sasl_pin').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.answer('account', 'get', true);
        await flush();
        await el.updateComplete;
        expect(forget()).toBeNull();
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
        // On behind its own confirm, until that is answered (issue #252 K59).
        await flush();
        await el.updateComplete;
        expect(store.ui.state.dialog?.title).toBe(TURN_OFF);
        expect(box().checked).toBe(true);
        await answer(store, false);
        await el.updateComplete;
        expect(box().checked).toBe(true);

        box().checked = false;
        box().dispatchEvent(new Event('change'));
        await flush();
        expect(box().checked).toBe(true);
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
            'The server needs modern sign-in. Turn it on under Advanced settings.',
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
        transport.event('conn', 'AuthError', { acc: 'owl@another.im', message: 'x', code: 'DOWNGRADE_REFUSED' });
        await flush();
        await el.updateComplete;
        expect(root(el).querySelector('.banner')!.textContent).toBe(
            'Sign-in stopped. This may be an attack on the connection. Your password was not sent.',
        );
        // The password is not the trouble: its field is not marked, keeps what was typed, and nothing goes out again by itself.
        const pw = root(el).querySelector<HTMLInputElement>('#pw')!;
        expect([pw.getAttribute('aria-invalid'), pw.value]).toEqual([null, 'hoot']);
        expect(transport.calls('account', 'add')).toHaveLength(1);
        expect(transport.calls('account', 'enable').length).toBeLessThanOrEqual(1);
        await backend.stop();
    });
});

describe("the sign-in card and an account already here (the audit's B7)", () => {
    const root = (el: AimSignInCard) => el.shadowRoot!;

    async function signInWith(el: AimSignInCard, address: string, password: string) {
        root(el).querySelector<HTMLButtonElement>('.use-password')?.click();
        await el.updateComplete;
        for (const [sel, v] of [
            ['#address', address],
            ['#pw', password],
        ] as const) {
            const input = root(el).querySelector<HTMLInputElement>(sel)!;
            input.value = v;
            input.dispatchEvent(new Event('input'));
            await el.updateComplete;
        }
        root(el).querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        await el.updateComplete;
    }

    it("opens the account's page for an address already added: nothing added, enabled or removed, its stored settings untouched", async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        accountsState(store);
        // The account's last sign-in was refused: before the fix the card read
        // that standing refusal as its own and removed the account.
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized', code: '' });
        await flush();
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = store;
        el.sources = ['xmpp'];
        document.body.append(el);
        await el.updateComplete;
        const open = vi.spyOn(store.ui, 'open');
        const back = vi.fn();
        el.addEventListener('back', back);
        await signInWith(el, 'Ann@another.im', 'other-password');
        expect(transport.calls('account', 'add')).toEqual([]);
        expect(transport.calls('account', 'enable')).toEqual([]);
        expect(transport.calls('account', 'remove')).toEqual([]);
        expect(open).toHaveBeenCalledWith('account', { acc: ACC, card: 'account' });
        expect(back).toHaveBeenCalledTimes(1);
        expect(el.pendingAccount).toBe('');
    });

    it('waits for its own answer when a refusal from an earlier attempt still stands for a new address', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const owl = 'owl@another.im';
        accountsState(store);
        transport.event('conn', 'AuthError', { acc: owl, message: 'not-authorized', code: '' });
        await flush();
        const el = document.createElement('aim-signin-card') as AimSignInCard;
        el.store = store;
        el.sources = ['xmpp'];
        document.body.append(el);
        await el.updateComplete;
        await signInWith(el, 'owl', 'hoot');
        expect(transport.calls('account', 'add')).toHaveLength(1);
        // The standing refusal is not this attempt's: nothing removed yet.
        expect(transport.calls('account', 'remove')).toEqual([]);
        expect(el.pendingAccount).toBe(owl);
        transport.event('conn', 'State', { acc: owl, state: 'connecting' });
        transport.event('conn', 'State', { acc: owl, state: 'connected' });
        await flush();
        await el.updateComplete;
        expect(el.pendingAccount).toBe('');
        expect(transport.calls('account', 'remove')).toEqual([]);
        await backend.stop();
    });
});
