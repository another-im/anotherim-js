// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { accountInvitationFromUri } from '../src/protocol/xmpp-uri.js';
import { accountInvites } from '../src/state/account-invite.js';
import { uriInText } from '../src/state/deep-link.js';
import { ACCOUNT_INVITE_KEY } from '../src/state/local-keys.js';
import { Store } from '../src/state/store.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import '../src/views/invite-sheet.js';
import { WAIT } from './timing.js';

/*
 * An invitation to make an account (XEP-0445, XEP-0401) from its link to the
 * account: its token goes to `register connect` of its own server alone, a
 * reload does not lose it, and nothing of it is left once it is used.
 */

const LINK = 'xmpp:invited.example?register;preauth=good-token';
const IBR = 'xmpp:ann@invited.example?roster;preauth=good-ibr;ibr=y';
const kept = () => localStorage.getItem(ACCOUNT_INVITE_KEY);
const until = <T>(check: () => T) => vi.waitFor(check, WAIT);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const running: Backend[] = [];

async function boot(hash = '', accounts: string[] = []) {
    location.hash = hash;
    const backend = new Backend(new MockTransport({ autoScript: false, accounts }), { timeoutMs: 2000 });
    running.push(backend);
    const store = new Store(backend);
    const calls: Array<[string, string, Args]> = [];
    for (const how of ['notify', 'request'] as const) {
        const real = backend[how].bind(backend) as (m: string, n: string, a?: Args) => unknown;
        vi.spyOn(backend, how).mockImplementation(((m: string, n: string, a?: Args) => {
            calls.push([m, n, a ?? {}]);
            return real(m, n, a);
        }) as never);
    }
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await shell.updateComplete;
    const connects = () => calls.filter((c) => c[0] === 'register' && c[1] === 'connect').map((c) => c[2]);
    return { backend, store, shell, calls, connects };
}
type App = Awaited<ReturnType<typeof boot>>;

const close = (app: App) => app.shell.shadowRoot!.querySelector('aim-add-account')!.dispatchEvent(new CustomEvent('cancel-form', { bubbles: true, composed: true }));

async function answer(store: Store, yes = true) {
    const d = await until(() => {
        expect(store.ui.state.dialog).not.toBeNull();
        return store.ui.state.dialog!;
    });
    if (d.type === 'confirm') d.resolve(yes);
    await until(() => expect(store.ui.state.dialog === d).toBe(false));
    return d.type === 'confirm' ? `${d.title} ${d.text}` : '';
}
const card = (shell: AimAppShell) =>
    until(() => {
        const c = shell.shadowRoot!.querySelector('aim-add-account')?.shadowRoot?.querySelector('aim-signin-card') as AimSignInCard | null;
        expect(c).toBeTruthy();
        return c!;
    });
const part = <E extends Element>(c: Element, sel: string) =>
    until(() => {
        const e = c.shadowRoot!.querySelector<E>(sel);
        expect(e).toBeTruthy();
        return e!;
    });
function type(i: HTMLInputElement, v: string) {
    i.value = v;
    i.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
}
async function signUp(c: AimSignInCard, name: string) {
    const form = await part<HTMLElement>(c, 'aim-data-form');
    const input = (n: string) => part<HTMLInputElement>(form, `[name="${n}"]`);
    if (name) type(await input('username'), name);
    for (const n of ['password', 'password-repeat']) type(await input(n), 'a long one');
    const tos = form.shadowRoot!.querySelector<HTMLInputElement>('input[type="checkbox"][name="tos"], #f-tos');
    if (tos && !tos.checked) {
        tos.checked = true;
        tos.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const go = await until(() => {
        const b = c.shadowRoot!.querySelector<HTMLButtonElement>('.register-go');
        expect(b?.disabled).toBe(false);
        return b!;
    });
    go.click();
}
async function paste(c: Element, text: string) {
    const qr = await part<HTMLElement>(c, 'aim-signin-qr');
    type(await part<HTMLInputElement>(qr, '#scan-paste'), text);
    const use = await until(() => {
        const b = qr.shadowRoot!.querySelector<HTMLButtonElement>('button.use');
        expect(b?.disabled).toBe(false);
        return b!;
    });
    use.click();
}
/** The page gone and loaded again: only what the browser keeps is left. */
async function reload(app: App, accounts: string[] = []): Promise<App> {
    document.body.replaceChildren();
    await app.backend.stop();
    return boot('', accounts);
}

beforeEach(() => localStorage.clear());
afterEach(async () => {
    document.body.replaceChildren();
    location.hash = '';
    for (const b of running.splice(0)) await Promise.resolve(b.stop()).catch(() => undefined);
    vi.restoreAllMocks();
    localStorage.clear();
});

describe('the link', () => {
    it('is read with its server, token, name and inviter', () => {
        expect(accountInvitationFromUri(LINK)).toEqual({ host: 'invited.example', token: 'good-token' });
        expect(accountInvitationFromUri('xmpp:Nora@Invited.example?register;preauth=a%2Bb')).toEqual({ host: 'invited.example', token: 'a+b', user: 'nora' });
        expect(accountInvitationFromUri(IBR)).toEqual({ host: 'invited.example', token: 'good-ibr', inviter: 'ann@invited.example' });
        for (const no of ['xmpp:a.example?register', 'xmpp:ann@a.example?roster;preauth=x', 'xmpp:a.example?register;preauth=', 'xmpp:a.example?register;preauth=a%20b', `xmpp:a.example?register;preauth=${'x'.repeat(1025)}`])
            expect(accountInvitationFromUri(no)).toBeNull();
    });

    it('is found in the web address that carries it', () => {
        expect(uriInText(`https://web.example/i/#${encodeURIComponent(LINK)}`)).toBe(LINK);
        expect(uriInText(`https://web.example/#${LINK}\t`)).toBe(LINK);
        expect(uriInText('https://web.example/i/#other')).toBe('https://web.example/i/#other');
    });
});

describe('an invitation followed', () => {
    it('is asked about once, presented to its server, and gone with the account made', async () => {
        const app = await boot(`#${encodeURIComponent(LINK)}`);
        expect(location.hash).toBe('');
        expect(await answer(app.store)).toContain('You are invited.');
        const c = await card(app.shell);
        await until(() => expect(app.connects()).toHaveLength(1));
        expect(app.connects()[0]).toMatchObject({ domain: 'invited.example', preauth: 'good-token' });
        expect(kept()).toContain('good-token');
        await signUp(c, 'bob');
        await until(() => expect(app.calls.some((x) => x[0] === 'account' && x[1] === 'add')).toBe(true));
        expect(kept()).toBeNull();
        expect(app.store.ui.state.dialog).toBeNull();
    });

    it('is forgotten on no', async () => {
        const app = await boot(`#${LINK}`);
        await answer(app.store, false);
        await until(() => expect(kept()).toBeNull());
        expect(app.connects()).toEqual([]);
    });

    it('fills in the name it is for, not to be changed', async () => {
        const app = await boot('#xmpp:nora@invited.example?register;preauth=good-named');
        await answer(app.store);
        const form = await part<HTMLElement>(await card(app.shell), 'aim-data-form');
        const name = await part<HTMLInputElement>(form, '[name="username"]');
        await until(() => expect([name.value, name.readOnly]).toEqual(['nora', true]));
    });

    it('survives a reload: asked again before the answer, never after it', async () => {
        let app = await boot(`#${LINK}`);
        await until(() => expect(app.store.ui.state.dialog).not.toBeNull());
        app = await reload(app);
        await answer(app.store);
        await until(() => expect(app.connects()).toHaveLength(1));
        app = await reload(app);
        await until(() => expect(app.connects()[0]).toMatchObject({ preauth: 'good-token' }));
        expect(app.store.ui.state.dialog).toBeNull();
    });

    it('from the system, with an account here and the sheet up already: the sheet goes to it', async () => {
        const app = await boot('', [ACCOUNT]);
        app.shell.followUri('xmpp:plain.example?register');
        await answer(app.store);
        const c = await card(app.shell);
        await until(() => expect(app.connects()).toHaveLength(1));
        app.shell.followUri(LINK);
        await answer(app.store);
        await until(() => expect(app.connects().at(-1)).toMatchObject({ domain: 'invited.example', preauth: 'good-token' }));
        expect(await card(app.shell)).toBe(c);
        // Closed by who has an account: given up.
        app.shell.shadowRoot!.querySelector('aim-add-account')!.dispatchEvent(new CustomEvent('cancel-form'));
        expect(kept()).toBeNull();
    });

    it('closed, is given up: nothing kept, nothing asked behind the page', async () => {
        const app = await boot(`#${LINK}`);
        await answer(app.store);
        await until(() => expect(app.connects()).toHaveLength(1));
        close(app);
        await wait(100);
        expect(app.connects()).toHaveLength(1);
        expect(kept()).toBeNull();
    });

    it('stays in hand when another link is answered No, before a reload and after one', async () => {
        let app = await boot(`#${LINK}`);
        await answer(app.store);
        await until(() => expect(app.connects()).toHaveLength(1));
        app.shell.followUri('xmpp:evil.example?register;preauth=zzz');
        await until(() => expect(app.store.ui.state.dialog).not.toBeNull());
        app = await reload(app);
        expect(await answer(app.store, false)).toContain('evil.example');
        await until(() => expect(app.connects()[0]).toMatchObject({ domain: 'invited.example', preauth: 'good-token' }));
        expect(kept()).toContain('good-token');
        expect(kept()).not.toContain('zzz');
    });

    it('goes to no other server', async () => {
        const app = await boot(`#${LINK}`);
        await answer(app.store);
        await until(() => expect(app.connects()).toHaveLength(1));
        const invites = accountInvites(app.store);
        expect(invites.for('plain.example')).toBeNull();
        expect(invites.for('invited.example')?.token).toBe('good-token');
    });
});

describe('a refusal', () => {
    it('of the token says so, forgets it, and takes another one', async () => {
        const app = await boot('#xmpp:invited.example?register;preauth=used');
        await answer(app.store);
        const c = await card(app.shell);
        const banner = await part(c, '.register-error');
        expect(banner.textContent).toBe('The invitation could not be accepted: The token provided is either invalid or expired.');
        expect(kept()).toBeNull();
        await paste(c, `https://web.example/i/#${encodeURIComponent(LINK)}`);
        await until(() => expect(app.connects().at(-1)).toMatchObject({ preauth: 'good-token' }));
        await part(c, 'aim-data-form');
    });

    it('without a token says that one is needed, and offers the field', async () => {
        const app = await boot('#xmpp:invited.example?register');
        await answer(app.store);
        const c = await card(app.shell);
        expect((await part(c, '.register-error')).textContent).toBe('invited.example makes accounts by invitation only.');
        await paste(c, 'good-bare-token');
        await until(() => expect(app.connects().at(-1)).toMatchObject({ domain: 'invited.example', preauth: 'good-bare-token' }));
    });

    it('can be gone round without an invitation', async () => {
        const app = await boot('#xmpp:invited.example?register;preauth=used');
        await answer(app.store);
        (await part<HTMLButtonElement>(await card(app.shell), '.without-invite')).click();
        await until(() => expect(app.connects()).toHaveLength(2));
        expect(app.connects()[1]).not.toHaveProperty('preauth');
    });
});

describe("a contact's invitation that makes an account (ibr=y)", () => {
    it('is a sign-up for who has no account, and its inviter a contact after it', async () => {
        const app = await boot(`#${IBR}`);
        expect(await answer(app.store)).toContain('ann@invited.example invites you and will be your contact.');
        await signUp(await card(app.shell), 'bob');
        await until(() => expect(app.calls.filter((x) => x[1] === 'accept_invite').map((x) => x[2])).toEqual([{ acc: 'bob@invited.example', uri: IBR }]));
        expect(app.connects()[0]).toMatchObject({ preauth: 'good-ibr' });
        expect(kept()).toBeNull();
        expect(app.store.ui.state.dialog).toBeNull();
    });

    // The second reader's (BETA1-READ2 I1): the sign-up closed, another account of the person's comes up.
    for (const days of [0, 6])
        it(`gives its inviter to no account it did not make${days ? `, ${days} days and a reload later` : ''}`, async () => {
            let app = await boot(`#${IBR}`);
            await answer(app.store);
            await card(app.shell);
            await until(() => expect(app.connects()).toHaveLength(1));
            if (days) {
                // Not closed, but the app gone: the sign-up is there again, and closed then.
                const k = JSON.parse(kept()!);
                k.kept.at -= days * 24 * 3600 * 1000;
                localStorage.setItem(ACCOUNT_INVITE_KEY, JSON.stringify(k));
                app = await reload(app);
                await card(app.shell);
            }
            close(app);
            await wait(50);
            app.store.signIn('real.name@work.example', 'pw', 'wss://work.example/ws');
            await until(() => expect(app.store.state.connState['real.name@work.example']).toBe('connected'));
            await wait(100);
            expect(app.calls.filter((x) => x[1] === 'accept_invite')).toEqual([]);
            expect(kept()).toBeNull();
        });

    it('gives its inviter to no account that signs in on the same sheet', async () => {
        const app = await boot(`#${IBR}`);
        await answer(app.store);
        await until(() => expect(app.connects()).toHaveLength(1));
        app.store.signIn('real.name@work.example', 'pw', 'wss://work.example/ws');
        await until(() => expect(app.store.state.connState['real.name@work.example']).toBe('connected'));
        await wait(100);
        expect(app.calls.filter((x) => x[1] === 'accept_invite')).toEqual([]);
    });

    it('answered No adds nobody and connects nowhere', async () => {
        const app = await boot(`#${IBR}`);
        await answer(app.store, false);
        app.store.signIn('real.name@work.example', 'pw', 'wss://work.example/ws');
        await until(() => expect(app.store.state.connState['real.name@work.example']).toBe('connected'));
        await wait(100);
        expect(app.calls.filter((x) => x[1] === 'accept_invite')).toEqual([]);
        expect(app.connects()).toEqual([]);
        expect(kept()).toBeNull();
    });

    it('is a contact request for who has one', async () => {
        const app = await boot(`#${IBR}`, [ACCOUNT]);
        expect(await answer(app.store)).toContain('Add ann@invited.example as a contact?');
        await until(() => expect(app.calls.some((x) => x[1] === 'accept_invite' && x[2].acc === ACCOUNT)).toBe(true));
        expect(app.connects()).toEqual([]);
        expect(kept()).toBeNull();
    });
});

describe('pasted', () => {
    it('at "Received an invitation?": the sign-up, without a question', async () => {
        const app = await boot('', [ACCOUNT]);
        app.store.ui.open('invite', { acc: ACCOUNT, uri: LINK });
        const sheet = await until(() => {
            const o = app.shell.shadowRoot!.querySelector('aim-overlays')!.shadowRoot!.querySelector('aim-invite-sheet');
            expect(o).toBeTruthy();
            return o!;
        });
        (await part<HTMLButtonElement>(sheet, 'button.accept')).click();
        await until(() => expect(app.connects()[0]).toMatchObject({ preauth: 'good-token' }));
        expect(app.store.ui.state.dialog).toBeNull();
        expect(app.calls.some((x) => x[1] === 'accept_invite')).toBe(false);
    });
});

describe('the way it goes', () => {
    it('is not made direct by a reload: a proxy without its address is asked for', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { transformCallback: () => 0, invoke: async () => null });
        try {
            const app = await boot('');
            const invites = accountInvites(app.store);
            invites.take(LINK);
            invites.goes('proxy');
            expect(kept()).not.toContain('socks');
            const again = await reload(app);
            const c = await card(again.shell);
            await until(() => expect(c.shadowRoot!.querySelector('.banner')?.textContent).toContain('socks5://host:port'));
            await wait(100);
            expect(again.connects()).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
