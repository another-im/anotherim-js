// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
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

/** The client booted as `main.ts` boots it, over a mock with these accounts. */
async function boot(options: { accounts?: string[]; storageStatus?: StorageStatus } = {}) {
    const transport = new MockTransport({ autoScript: false, ...options });
    // A way to put an event on the rail that the mock would not send by itself.
    let deliver: ((frame: InboundFrame) => void) | null = null;
    const start = transport.start.bind(transport);
    transport.start = (onFrame: (frame: InboundFrame) => void) => {
        deliver = onFrame;
        return start(onFrame);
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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function settled(shell: AimAppShell, ms = 20) {
    await wait(ms);
    await shell.updateComplete;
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
        expect(welcomeOf(populated.shell)).toBeNull();
        await populated.backend.stop();
    });

    it('stays behind the storage gate until the store opens', async () => {
        const { shell, store, backend } = await boot({ accounts: [], storageStatus: 'locked' });
        expect(shell.shadowRoot!.querySelector('aim-storage-gate')).not.toBeNull();
        expect(welcomeOf(shell)).toBeNull();
        await store.api.storageUnlock('hunter2');
        await settled(shell, 30);
        expect(shell.shadowRoot!.querySelector('aim-storage-gate')).toBeNull();
        expect(welcomeOf(shell)).not.toBeNull();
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
        await settled(shell, 650);
        expect(store.state.accounts).toEqual(['me@another.im']);
        expect(welcomeOf(shell)).toBeNull();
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
        await settled(shell, 650);
        expect(store.state.accounts).toEqual([ACCOUNT, 'me@another.im']);
        expect(store.state.activeAccount).toBe('me@another.im');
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
        await settled(shell, 650);
        expect(card.pendingAccount).toBe('');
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
        await settled(shell, 30);
        expect(welcome.restoreError).toBe('incorrect passphrase');
        expect(welcome.busy).toBe(false);
        expect(welcome.shadowRoot!.querySelector('.restore-go')).toBeNull(); // the panel is folded; the error is a property
        expect(store.state.accounts).toEqual([]);

        restore('correct horse');
        await settled(shell, 40);
        expect(store.state.accounts).toEqual([ACCOUNT]);
        expect(store.state.storageStatus).toBe('unlocked');
        expect(welcomeOf(shell)).toBeNull();
        expect(store.ui.state.toast).toBe('Restored 1 account from the backup.');
        await backend.stop();
    });

    it('signs in with a scanned code: the account is added and enabled, and the screen goes', async () => {
        const { shell, store, backend } = await boot({ accounts: [] });
        const login = { jid: 'me@another.im', token: 'T/1=', ua: 'abc', mech: 'HT-SHA-256-NONE', ws: 'wss://another.im/ws' };
        const uri = deviceLoginUri(login);
        welcomeOf(shell)!.dispatchEvent(
            new CustomEvent('qr-login', { detail: { ...login, uri }, bubbles: true, composed: true }),
        );
        await settled(shell, 40);
        expect(store.state.accounts).toEqual(['me@another.im']);
        expect(store.state.connState['me@another.im']).toBe('connecting');
        expect(welcomeOf(shell)).toBeNull();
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
        await settled(shell, 40);
        expect(store.state.accounts).toEqual(['me@another.im']);
        expect(welcomeOf(shell)).toBeNull();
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
        await settled(shell, 40);
        expect(store.ui.state.toast).toBe(
            'Could not sign in with the code: not a device sign-in link (query type is "roster", not login)',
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
        await settled(shell, 650);
        expect(store.state.accounts).toEqual(['me@example.org']);
        expect(store.ui.state.toast).toBe('Contact request sent to bob@example.org.');
        expect(welcomeOf(shell)).toBeNull();
        await backend.stop();
    });
});
