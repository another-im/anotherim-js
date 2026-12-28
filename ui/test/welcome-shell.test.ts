// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { StorageStatus } from '../src/protocol/model.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { deviceLoginUri } from '../src/protocol/xmpp-uri.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimWelcome } from '../src/views/welcome.js';
import type { AimAddAccount } from '../src/views/add-account.js';
import { WAIT } from './timing.js';

/** The client booted as `main.ts` boots it, over a mock with these accounts. */
async function boot(options: { accounts?: string[]; storageStatus?: StorageStatus } = {}, heard: (frame: InboundFrame) => boolean = () => true) {
    const transport = new MockTransport({ autoScript: false, ...options });
    // A way to put an event on the rail that the mock would not send by itself.
    let deliver: ((frame: InboundFrame) => void) | null = null;
    const start = transport.start.bind(transport);
    transport.start = (onFrame: (frame: InboundFrame) => void) => {
        deliver = onFrame;
        return start((frame) => {
            if (heard(frame)) onFrame(frame);
        });
    };
    const event = (module: string, name: string, args: Record<string, JsonValue>) => deliver?.(['event', module, name, args]);
    const backend = new Backend(transport, { timeoutMs: 2000 });
    const store = new Store(backend);
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await shell.updateComplete;
    return { transport, backend, store, shell, event };
}

/**
 * Until `check` holds with the shell drawn: the mock answers on timers (and
 * connects an enabled account half a second later), which a loaded machine
 * runs late, so each step waits for what it then asserts, not for a time.
 */
async function until(shell: AimAppShell, check: () => void) {
    await vi.waitFor(async () => {
        await shell.updateComplete;
        check();
    }, WAIT);
}

const welcomeOf = (shell: AimAppShell) => shell.shadowRoot!.querySelector<AimWelcome>('aim-welcome');
const sheetOf = (shell: AimAppShell) => shell.shadowRoot!.querySelector<AimAddAccount>('aim-add-account');

/** A backup of the mock's one account, made on "another device". */
async function backupFile(passphrase = 'correct horse'): Promise<File> {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const path = await backend.files!.scratch('phone.aimbak');
    await store.api.storageExport(path, passphrase);
    const bytes = await backend.files!.take(path);
    await backend.stop();
    return new File([bytes as BlobPart], 'phone.aimbak');
}

afterEach(() => document.body.replaceChildren());

describe('the welcome screen in the shell', () => {
    it('shows for an install with no account, and not for one with', async () => {
        const fresh = await boot({ accounts: [] });
        expect(fresh.store.state.accountsKnown).toBe(true);
        expect(welcomeOf(fresh.shell)).not.toBeNull();
        await fresh.backend.stop();

        const populated = await boot();
        expect(populated.store.state.accounts).toEqual([ACCOUNT]);
        // Gone once the chats' first picture is whole (state/first-paint.ts), a frame after the list is in.
        expect(populated.store.state.chatsListed).toContain(ACCOUNT);
        await until(populated.shell, () => expect(welcomeOf(populated.shell)).toBeNull());
        await populated.backend.stop();
    });

    it('stays behind the storage gate until the store opens', async () => {
        const { shell, store, backend } = await boot({ accounts: [], storageStatus: 'locked' });
        expect(shell.shadowRoot!.querySelector('aim-storage-gate')).not.toBeNull();
        expect(welcomeOf(shell)).toBeNull();
        await store.api.storageUnlock('hunter2');
        await until(shell, () => {
            expect(shell.shadowRoot!.querySelector('aim-storage-gate')).toBeNull();
            expect(welcomeOf(shell)).not.toBeNull();
        });
        await backend.stop();
    });

    it('opens a way in inside the card, and the list header opens the same card as a sheet', async () => {
        const { shell, backend } = await boot({ accounts: [] });
        const welcome = welcomeOf(shell)!;
        welcome.shadowRoot!.querySelector<HTMLButtonElement>('.have')!.click();
        await welcome.updateComplete;
        const card = welcome.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await card.updateComplete;
        expect(card.stage).toBe('provider');
        expect(card.shadowRoot!.querySelector('#server-name')).not.toBeNull();
        expect(sheetOf(shell)).toBeNull();
        card.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        await card.updateComplete;
        expect(card.stage).toBe('menu');

        shell.shadowRoot!.querySelector('aim-chat-list')!.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
        await shell.updateComplete;
        const sheet = sheetOf(shell)!;
        await sheet.updateComplete;
        expect(sheet.stage).toBe('menu');
        const sheetCard = sheet.shadowRoot!.querySelector('aim-signin-card')!;
        await sheetCard.updateComplete;
        expect(sheetCard.closable).toBe(true);
        sheetCard.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        await shell.updateComplete;
        expect(sheetOf(shell)).toBeNull();
        await backend.stop();
    });

    /** The first run's card on its password form; `submit` signs in under a name with a wrong password. */
    async function firstRunForm(shell: AimAppShell) {
        const welcome = welcomeOf(shell)!;
        welcome.shadowRoot!.querySelector<HTMLButtonElement>('.have')!.click();
        await welcome.updateComplete;
        const card = welcome.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.use-password')?.click();
        await card.updateComplete;
        const set = async (sel: string, value: string) => {
            const input = card.shadowRoot!.querySelector<HTMLInputElement>(sel)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await card.updateComplete;
        };
        const submit = async (name: string) => {
            await set('#address', name);
            await set('#pw', 'wrong');
            card.shadowRoot!.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        };
        const banner = () => card.shadowRoot!.querySelector('.banner')?.textContent;
        return { welcome, submit, banner };
    }

    const REFUSED = 'Wrong username or password.';

    /** The mock connects every account it is told to enable; a server that refuses one does not. */
    const notConnected = (frame: InboundFrame) => {
        const [kind, module, name, args] = frame;
        return !(kind === 'event' && module === 'conn' && name === 'State' && (args as { state?: string }).state === 'connected');
    };

    it('keeps each refused first sign-in on the screen, its error over the form', async () => {
        const { shell, store, backend, event } = await boot({ accounts: [] }, notConnected);
        const { welcome, submit, banner } = await firstRunForm(shell);
        for (const acc of ['me@another.im', 'me@another.im', 'other@another.im']) {
            // Refused as soon as the account is listed.
            let refused = false;
            const off = store.subscribe((s) => {
                if (!s.accounts.includes(acc)) return;
                off();
                refused = true;
                event('conn', 'AuthError', { acc, reason: 'not-authorized' });
            });
            await submit(acc.slice(0, acc.indexOf('@')));
            await until(shell, () => expect(refused).toBe(true));
            // The account is on its way out, and the chats must not come up over it.
            expect(welcomeOf(shell)).toBe(welcome);
            await until(shell, () => expect(store.state.accounts).toEqual([]));
            expect(welcomeOf(shell)).toBe(welcome);
            expect(banner()).toBe(REFUSED);
        }
        await backend.stop();
    });

    it('a first sign-in stopped over the connection says so, and nothing of a wrong password', async () => {
        const { shell, store, backend, event } = await boot({ accounts: [] }, notConnected);
        const { welcome, submit, banner } = await firstRunForm(shell);
        const acc = 'me@another.im';
        const off = store.subscribe((s) => {
            if (!s.accounts.includes(acc)) return;
            off();
            event('conn', 'AuthError', { acc, message: 'authentication failed: x', code: 'DOWNGRADE_REFUSED' });
        });
        await submit('me');
        await until(shell, () => expect(banner()).toBe('Sign-in stopped. This may be an attack on the connection. Your password was not sent.'));
        await until(shell, () => expect(store.state.accounts).toEqual([]));
        expect(welcomeOf(shell)).toBe(welcome);
        await backend.stop();
    });

    it('keeps a refusal heard before the list names the account on the screen too', async () => {
        const { shell, store, backend, event } = await boot({ accounts: [] }, notConnected);
        const { welcome, submit, banner } = await firstRunForm(shell);
        const acc = 'me@another.im';
        // On a near server the refusal overtakes the answer to the list <Added> asks for.
        const off = backend.on('account', 'Added', () => {
            off();
            event('conn', 'AuthError', { acc, reason: 'not-authorized' });
        });
        let listed = false;
        store.subscribe((s) => {
            listed ||= s.accounts.includes(acc);
        });
        await submit('me');
        await until(shell, () => {
            expect(listed).toBe(true);
            expect(store.state.accounts).toEqual([]);
        });
        expect(welcomeOf(shell)).toBe(welcome);
        expect(banner()).toBe(REFUSED);
        await backend.stop();
    });

    it('lets a refused address in by another way, a code from another device, say', async () => {
        let refusing = true;
        const { shell, store, backend, event } = await boot({ accounts: [] }, (frame) => !refusing || notConnected(frame));
        const { welcome, submit } = await firstRunForm(shell);
        const acc = 'me@another.im';
        let refused = false;
        const off = store.subscribe((s) => {
            if (!s.accounts.includes(acc)) return;
            off();
            refused = true;
            event('conn', 'AuthError', { acc, reason: 'not-authorized' });
        });
        await submit('me');
        await until(shell, () => {
            expect(refused).toBe(true);
            expect(store.state.accounts).toEqual([]);
        });
        expect(welcomeOf(shell)).toBe(welcome);
        // No sign-in of the card's: the account connecting is what says it is one.
        refusing = false;
        store.signIn(acc, 'right');
        await until(shell, () => expect(welcomeOf(shell)).toBeNull());
        expect(store.state.accounts).toEqual([acc]);
        await backend.stop();
    });

    it('stays up while a sign-in the card sent is being watched, and goes once it connected', async () => {
        const { shell, store, backend } = await boot({ accounts: [] });
        const welcome = welcomeOf(shell)!;
        welcome.shadowRoot!.querySelector<HTMLButtonElement>('.have')!.click();
        await welcome.updateComplete;
        const card = welcome.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.use-password')?.click();
        await card.updateComplete;
        const set = async (sel: string, value: string) => {
            const input = card.shadowRoot!.querySelector<HTMLInputElement>(sel)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await card.updateComplete;
        };
        await set('#address', 'me');
        await set('#pw', 'pw');
        card.shadowRoot!.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await shell.updateComplete;
        // The sign-in is on its way and the screen waits for the outcome
        // (the mock answers the first pull with `connected`, so the wait is
        // short here; a real server's `connecting` keeps it up longer).
        expect(card.pendingAccount).toBe('me@another.im');
        expect(welcomeOf(shell)).not.toBeNull();
        await until(shell, () => {
            expect(store.state.accounts).toEqual(['me@another.im']);
            expect(welcomeOf(shell)).toBeNull();
        });
        await backend.stop();
    });

    /** The add-account sheet opened from the list header, its card on the password form. */
    async function sheetCard(shell: AimAppShell) {
        shell.shadowRoot!.querySelector('aim-chat-list')!.dispatchEvent(new CustomEvent('add-account', { bubbles: true, composed: true }));
        await shell.updateComplete;
        const sheet = sheetOf(shell)!;
        await sheet.updateComplete;
        const card = sheet.shadowRoot!.querySelector('aim-signin-card')!;
        await card.updateComplete;
        card.shadowRoot!.querySelector<HTMLButtonElement>('.use-password')?.click();
        await card.updateComplete;
        const set = async (sel: string, value: string) => {
            const input = card.shadowRoot!.querySelector<HTMLInputElement>(sel)!;
            input.value = value;
            input.dispatchEvent(new Event('input'));
            await card.updateComplete;
        };
        const signIn = async (address: string, password: string) => {
            await set('#address', address);
            await set('#pw', password);
            card.shadowRoot!.querySelector<HTMLFormElement>('form.oauth-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
            await shell.updateComplete;
        };
        return { card, signIn };
    }

    it('puts an account added from the sheet in front once it connected (#22)', async () => {
        const { shell, store, backend } = await boot();
        await store.openChat('pavel@another.im');
        expect(store.state.activeAccount).toBe(ACCOUNT);
        const { signIn } = await sheetCard(shell);
        await signIn('me', 'pw');
        // Still the account the reader was on while the new one connects.
        expect(store.state.activeAccount).toBe(ACCOUNT);
        await until(shell, () => {
            expect(store.state.accounts).toEqual([ACCOUNT, 'me@another.im']);
            expect(store.state.activeAccount).toBe('me@another.im');
        });
        // The chat of the account left behind is not the new one's to show.
        expect(store.state.openChat).toBe('');
        expect(sheetOf(shell)).toBeNull();
        await backend.stop();
    });

    it('leaves the account in front alone when the added one is refused', async () => {
        const { shell, store, backend, event } = await boot();
        await store.openChat('pavel@another.im');
        const { card, signIn } = await sheetCard(shell);
        await signIn('me', 'wrong');
        expect(card.pendingAccount).toBe('me@another.im');
        // Refused before the mock would connect it.
        event('conn', 'AuthError', { acc: 'me@another.im', reason: 'not-authorized' });
        // Past the mock's own connected for it, which comes all the same: that must not bring it in front either.
        await until(shell, () => {
            expect(card.pendingAccount).toBe('');
            expect(store.state.connState['me@another.im']).toBe('connected');
        });
        expect(store.state.activeAccount).toBe(ACCOUNT);
        expect(store.state.openChat).toBe('pavel@another.im');
        // The sheet stays, with the form to correct.
        expect(sheetOf(shell)).not.toBeNull();
        await backend.stop();
    });

    it('restores a backup through the backend: a refusal shows on the screen, success takes it down', async () => {
        const file = await backupFile();
        const { shell, store, backend } = await boot({ accounts: [] });
        const welcome = welcomeOf(shell)!;
        const restore = (passphrase: string) =>
            welcome.dispatchEvent(
                new CustomEvent('restore-backup', { detail: { file, passphrase }, bubbles: true, composed: true }),
            );

        restore('wrong');
        await until(shell, () => expect(welcome.restoreError).toBe('incorrect passphrase'));
        expect(welcome.busy).toBe(false);
        expect(welcome.shadowRoot!.querySelector('.restore-go')).toBeNull(); // the panel is folded; the error is a property
        expect(store.state.accounts).toEqual([]);

        restore('correct horse');
        await until(shell, () => {
            expect(store.state.accounts).toEqual([ACCOUNT]);
            expect(welcomeOf(shell)).toBeNull();
            expect(store.ui.state.toast).toBe('Restored 1 account from the backup.');
        });
        expect(store.state.storageStatus).toBe('unlocked');
        await backend.stop();
    });

    it('signs in with a scanned code: the account is added and enabled, and the screen goes', async () => {
        const { shell, store, backend } = await boot({ accounts: [] });
        const login = { jid: 'me@another.im', token: 'T/1=', ua: 'abc', mech: 'HT-SHA-256-NONE', ws: 'wss://another.im/ws' };
        const uri = deviceLoginUri(login);
        // Each state the account goes through, as it goes: the mock connects it half a second on, which a slow run may be past.
        const states: string[] = [];
        store.subscribe(() => {
            const now = store.state.connState['me@another.im'];
            if (now && states.at(-1) !== now) states.push(now);
        });
        welcomeOf(shell)!.dispatchEvent(
            new CustomEvent('qr-login', { detail: { ...login, uri }, bubbles: true, composed: true }),
        );
        await until(shell, () => {
            expect(store.state.accounts).toEqual(['me@another.im']);
            expect(welcomeOf(shell)).toBeNull();
        });
        // Added, then enabled: connecting (then connected, when the mock gets to it).
        expect(states.slice(0, 2)).toEqual(['disconnected', 'connecting']);
        expect(store.ui.state.toast).toBe('');
        // Without a password, on the endpoint the code named.
        const info = await store.api.accountGet('me@another.im');
        expect(info.password).toBe('');
        expect(info.websocket_url).toBe('wss://another.im/ws');
        await backend.stop();
    });

    it('rebuilds the URI for a code that came without its text', async () => {
        const { shell, store, backend } = await boot({ accounts: [] });
        welcomeOf(shell)!.dispatchEvent(
            new CustomEvent('qr-login', {
                detail: { jid: 'me@another.im', token: 't', ua: 'u', mech: 'HT-SHA-256-NONE' },
                bubbles: true,
                composed: true,
            }),
        );
        await until(shell, () => {
            expect(store.state.accounts).toEqual(['me@another.im']);
            expect(welcomeOf(shell)).toBeNull();
        });
        await backend.stop();
    });

    it('toasts the backend\'s refusal of a code and keeps the screen', async () => {
        const { shell, store, backend } = await boot({ accounts: [] });
        welcomeOf(shell)!.dispatchEvent(
            new CustomEvent('qr-login', {
                detail: { jid: 'me@x', token: 't', ua: 'u', mech: 'HT-SHA-256-NONE', uri: 'xmpp:bob@x?roster;preauth=T' },
                bubbles: true,
                composed: true,
            }),
        );
        await until(shell, () =>
            expect(store.ui.state.toast).toBe(
                'Could not sign in with the code: not a device sign-in link (query type is "roster", not login)',
            ),
        );
        expect(store.state.accounts).toEqual([]);
        expect(welcomeOf(shell)).not.toBeNull();
        await backend.stop();
    });

    it('keeps an invitation until the first account connects, then accepts it', async () => {
        const { shell, store, backend } = await boot({ accounts: [] });
        const uri = 'xmpp:bob@example.org?roster;preauth=Q';
        welcomeOf(shell)!.dispatchEvent(
            new CustomEvent('invite', { detail: { jid: 'bob@example.org', token: 'Q', uri }, bubbles: true, composed: true }),
        );
        await shell.updateComplete;
        // The sign-in sheet is what it needs first.
        expect(sheetOf(shell)?.stage).toBe('menu');
        store.signIn('me@example.org', 'pw');
        // The mock connects half a second after `account enable`.
        await until(shell, () => {
            expect(store.state.accounts).toEqual(['me@example.org']);
            expect(store.ui.state.toast).toBe('Contact request sent to bob@example.org.');
            expect(store.state.openChat).toBe('bob@example.org');
            expect(welcomeOf(shell)).toBeNull();
        });
        await backend.stop();
    });
});
