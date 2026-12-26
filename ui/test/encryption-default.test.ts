// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { desktopKey, type DesktopOs } from '../src/state/desktop-key.js';
import { StorageControl, installAutoEncrypt, storageControl, type DeviceUnlockShell } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { backupControl } from '../src/state/backup.js';
import '../src/views/storage-gate.js';
// The shell's views at load, so their store-open hooks are there before any store opens.
import '../src/views/app-shell.js';
import type { AimStorageGate } from '../src/views/storage-gate.js';
import type { AimWelcome } from '../src/views/welcome.js';
import { WAIT } from './timing.js';

/*
 * Encryption on by default (the user, 2026-10-25: "default on - encryption
 * and keyring", "force on encryption ... everywhere it's available", "remove
 * recovery key entirely"): a plaintext store is held behind the gate at the
 * main window's start and encrypted with this device's key as its only slot
 * wherever the desktop's credential store answers (or the Android shell has
 * `deviceUnlockEncrypt`), then split with the presence key; no passphrase
 * and no recovery key, anywhere. A store this device's key alone opens and
 * that key fails says so, with Try again and Start over. The desktop
 * shell's commands are a fake here: each answers by name, an Error thrown,
 * a function called; no real keyring is reached.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(ok: () => boolean, what: string, ms = WAIT.timeout) {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`never: ${what}`);
        await wait(5);
    }
}

type Answer = unknown | Error | ((args: Record<string, unknown> | undefined) => unknown);

/** The desktop shell's key commands, answered by name; what was asked is kept. */
function keyShell(answers: Record<string, Answer>) {
    const asked: string[] = [];
    let n = 0;
    const fresh = () => btoa(String.fromCharCode(...new Uint8Array(32).fill(++n)));
    const kept: { k1: string | null; k2: string | null } = { k1: null, k2: null };
    const defaults: Record<string, Answer> = {
        device_key_probe: true,
        device_key_create: () => (kept.k1 = fresh()),
        device_key_read: () => kept.k1,
        device_key_delete: () => (kept.k1 = null),
        presence_key_probe: { available: false, hardware: false, kind: 'none' },
        presence_key_create: () => ({ key: (kept.k2 = fresh()), prompted: true }),
        presence_key_read: () => (kept.k2 ? { key: kept.k2, prompted: true } : null),
        presence_key_delete: () => (kept.k2 = null),
    };
    const load = async () =>
        (async (cmd: string, args?: Record<string, unknown>) => {
            asked.push(cmd);
            const a = cmd in answers ? answers[cmd] : defaults[cmd];
            if (a instanceof Error) throw a;
            return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : (a ?? null);
        }) as never;
    return { asked, load, kept };
}

/** The store-open hooks (the preferences, the app lock) finish before the backend goes. */
async function stop(backend: Backend) {
    await wait(80);
    await backend.stop();
}

const ENCLAVE = { available: true, hardware: true, kind: 'secure-enclave' };
const KEYRING = { available: true, hardware: false, kind: 'secret-service' };

let uninstall: () => void;
beforeAll(() => {
    uninstall = installAutoEncrypt();
});
afterAll(() => uninstall());
afterEach(() => document.body.replaceChildren());

/** A store over the mock with the desktop's key commands given before it begins; `begin` not awaited. */
async function start(options: ConstructorParameters<typeof MockTransport>[0], load: (() => Promise<never>) | null, os: DesktopOs = 'linux', front = '') {
    const transport = new MockTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    if (load) desktopKey(store, load, os);
    const begun = store.begin(front);
    const sent: Array<[string, Record<string, unknown>]> = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
        if (module === 'storage') sent.push([method, args ?? {}]);
        return request(module, method, args as never);
    }) as typeof backend.request;
    return { transport, backend, store, begun, sent };
}

async function gate(store: Store) {
    const el = document.createElement('aim-storage-gate') as AimStorageGate;
    el.store = store;
    el.status = store.state.storageStatus;
    store.subscribe(() => (el.status = store.state.storageStatus));
    document.body.replaceChildren(el);
    await el.updateComplete;
    return el;
}

describe('the first start on the desktop', () => {
    it('encrypts the fresh store with the device key alone, then splits it with the presence key: no prompt of ours, no passphrase', async () => {
        const shell = keyShell({ presence_key_probe: ENCLAVE });
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load, 'macos');
        await begun;
        // Held behind the gate while it runs: nothing opens first.
        expect(store.state.storageBlocked).toBe(true);
        expect(storageControl(store).tierStep).toBe('encrypt');
        await until(() => !store.state.storageBlocked, 'the gate let go');
        const encrypt = sent.find(([m]) => m === 'encrypt')!;
        expect(Object.keys(encrypt[1])).toEqual(['key']);
        expect(encrypt[1].key).toBe(shell.kept.k1);
        expect(sent.find(([m]) => m === 'split')![1]).toEqual({ mainKey: shell.kept.k2 });
        expect(sent.some(([m, a]) => m === 'set_passphrase' || 'passphrase' in a)).toBe(false);
        expect(shell.asked).toEqual(expect.arrayContaining(['device_key_probe', 'device_key_create', 'presence_key_probe', 'presence_key_create']));
        expect(store.state.storageStatus).toBe('unlocked');
        const c = storageControl(store);
        await c.readSlots();
        expect([c.slots, c.mainSlots, c.split]).toEqual([['device'], ['device'], true]);
        expect(c.tierStep).toBe('');
        await stop(backend);
    });

    it('on Linux splits with the keyring entry, which asks nothing', async () => {
        const shell = keyShell({ presence_key_probe: KEYRING, presence_key_create: () => ({ key: btoa('k'.repeat(32)), prompted: false }) });
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load, 'linux');
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent.map(([m]) => m)).toEqual(expect.arrayContaining(['encrypt', 'split']));
        expect(store.state.storageStatus).toBe('unlocked');
        await stop(backend);
    });

    it('a presence prompt cancelled leaves the store encrypted in one tier', async () => {
        const shell = keyShell({ presence_key_probe: ENCLAVE, presence_key_create: new Error('cancelled') });
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load, 'macos');
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent.map(([m]) => m)).toContain('encrypt');
        expect(sent.map(([m]) => m)).not.toContain('split');
        expect(store.state.storageStatus).toBe('unlocked');
        await stop(backend);
    });

    // The user, 2026-10-25: "display warning on first run when keychain is not available on platform - say that
    // database will not be encrypted and stays plain".
    it('with no keyring found, opens the store plaintext, warns once that it stays plain, and says why in Preferences', async () => {
        const shell = keyShell({ device_key_probe: false });
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load);
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent.map(([m]) => m)).not.toContain('encrypt');
        expect(store.state.storageStatus).toBe('plaintext');
        expect(storageControl(store).keyStoreMissing).toBe(true);
        await until(() => !!store.ui.state.dialog, 'the notice');
        const dialog = store.ui.state.dialog!;
        expect(dialog).toMatchObject({ type: 'confirm', title: 'Your data is not encrypted', confirm: 'OK' });
        expect((dialog as { text?: string }).text).toContain('stays in plain files until one does');
        // No passphrase offered (the user, 2026-10-25: "Remove it fully"; again 2026-11-02).
        expect((dialog as { text?: string }).text).toContain('until one does');
        expect((dialog as { text?: string }).text).not.toMatch(/passphrase/i);
        expect(store.settings.get('plain_warned')).toBe('');
        (dialog as { resolve: (ok: boolean) => void }).resolve(true);
        expect(store.ui.state.dialog).toBeNull();
        await until(() => store.settings.get('plain_warned') === '1', 'the notice counted as read');
        // Said once: a later start with the flag kept says nothing more.
        await storageControl(store).autoEncrypt();
        expect(store.ui.state.dialog).toBeNull();
        await stop(backend);
    });

    it('a notice answered at an earlier start is not said again: the store is asked, not what this start has read', async () => {
        const shell = keyShell({ device_key_probe: false });
        const { backend, store, begun } = await start({ accounts: [], settings: { plain_warned: '1' } }, shell.load);
        const said: string[] = [];
        store.ui.subscribe((s) => s.dialog && said.push((s.dialog as { title: string }).title));
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        await until(() => store.settings.get('plain_warned') === '1', 'the setting read');
        await new Promise((r) => setTimeout(r, 20));
        expect(said).toEqual([]);
        await stop(backend);
    });

    it('a notice another question took the place of is no notice read: it comes again after that one', async () => {
        const shell = keyShell({ device_key_probe: false });
        const { backend, store, begun } = await start({ accounts: [] }, shell.load);
        await begun;
        const title = () => (store.ui.state.dialog as { title?: string } | null)?.title;
        const notice = 'Your data is not encrypted';
        await until(() => title() === notice, 'the notice');
        // A link's question, and one more after it.
        const link = store.ui.confirm({ title: 'Create an account?' }).then(() => store.ui.confirm({ title: 'And this?' }));
        expect(title()).toBe('Create an account?');
        await new Promise((r) => setTimeout(r, 5));
        store.ui.cancelDialog();
        await until(() => title() === 'And this?' || title() === notice, 'the next question');
        expect(store.settings.get('plain_warned')).toBe('');
        store.ui.cancelDialog();
        await link;
        await until(() => title() === notice, 'the notice again');
        expect(store.settings.get('plain_warned')).toBe('');
        store.ui.cancelDialog();
        await until(() => store.settings.get('plain_warned') === '1', 'the notice counted as read');
        await new Promise((r) => setTimeout(r, 20));
        expect(store.ui.state.dialog).toBeNull();
        await stop(backend);
    });

    it('a keyring that fails to keep the key leaves the store plaintext, to try again next start', async () => {
        const shell = keyShell({ device_key_create: new Error('the credential store refused: locked collection') });
        const warn = console.warn;
        console.warn = () => undefined;
        try {
            const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load);
            await begun;
            await until(() => !store.state.storageBlocked, 'the gate let go');
            expect(sent.map(([m]) => m)).not.toContain('encrypt');
            expect(store.state.storageStatus).toBe('plaintext');
            expect(storageControl(store).keyStoreMissing).toBe(false);
            // A keyring that is there but failed is tried again next start: no plain-files warning for it.
            expect(store.ui.state.dialog).toBeNull();
            await stop(backend);
        } finally {
            console.warn = warn;
        }
    });

    it('neither a browser nor a window beside the main one holds or encrypts anything', async () => {
        const browser = await start({ accounts: [] }, null);
        await browser.begun;
        expect(browser.store.state.storageBlocked).toBe(false);
        expect(browser.sent.map(([m]) => m)).not.toContain('encrypt');
        await stop(browser.backend);

        const beside = await start({}, keyShell({}).load, 'linux', ACCOUNT);
        await beside.begun;
        expect(beside.store.state.storageBlocked).toBe(false);
        expect(beside.sent.map(([m]) => m)).not.toContain('encrypt');
        await stop(beside.backend);
    });

    it('the welcome screen has no "Protect your data" step and no recovery key', async () => {
        const shell = keyShell({});
        const { backend, store, begun } = await start({ accounts: [] }, shell.load);
        await begun;
        await until(() => !store.state.storageBlocked && store.state.accountsKnown, 'the store open');
        const welcome = document.createElement('aim-welcome') as AimWelcome;
        welcome.store = store;
        welcome.phase = 'signin';
        document.body.replaceChildren(welcome);
        await welcome.updateComplete;
        expect(welcome.shadowRoot!.querySelector('aim-encryption-offer')).toBeNull();
        expect(welcome.shadowRoot!.querySelector('.have')).not.toBeNull();
        expect(welcome.shadowRoot!.textContent).not.toMatch(/recovery key/i);
        await stop(backend);
    });
});

describe('an existing plaintext install', () => {
    it('is encrypted at start with the gate’s progress line, then opens with its accounts', async () => {
        let go!: () => void;
        const ready = new Promise<void>((r) => (go = r));
        const shell = keyShell({});
        const create = shell.load;
        // The key is made only once the test has looked at the gate.
        const slow = async () => {
            const i = (await create()) as unknown as (cmd: string) => Promise<unknown>;
            return (async (cmd: string) => {
                if (cmd === 'device_key_create') await ready;
                return i(cmd);
            }) as never;
        };
        const { backend, store, begun, sent } = await start({}, slow);
        await begun;
        const g = await gate(store);
        await until(() => storageControl(store).busy, 'the encryption under way');
        await g.updateComplete;
        // The plain wait (the user, 2026-10-27): a spinner, "Loading…", the bar.
        expect(g.shadowRoot!.querySelector('.loading')!.textContent).toContain('Loading…');
        expect(g.shadowRoot!.querySelector('h2')).toBeNull();
        expect(g.shadowRoot!.querySelector('[role=progressbar]')).not.toBeNull();
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        // What loses the key, said where the encryption is made (the audit of 2026-10-26, finding 5).
        expect(g.shadowRoot!.querySelector('.key-loss')!.textContent).toContain("if this computer's keyring is reset or lost");
        go();
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent.find(([m]) => m === 'encrypt')![1]).toEqual({ key: shell.kept.k1 });
        await until(() => store.state.accounts.length === 1, 'the accounts');
        expect(store.state.storageStatus).toBe('unlocked');
        await stop(backend);
    });
});

describe('a store found plaintext (libtacky 1.3.5 foundPlaintext)', () => {
    it('is encrypted again at start and the person is told once', async () => {
        const shell = keyShell({});
        const { backend, store, begun, sent } = await start({ foundPlaintext: true }, shell.load);
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent.find(([m]) => m === 'encrypt')![1]).toEqual({ key: shell.kept.k1 });
        expect(store.state.storageStatus).toBe('unlocked');
        expect(store.ui.state.toast).toBe('Your data was found unencrypted and is encrypted again');
        expect(store.ui.state.dialog).toBeNull();
        await stop(backend);
    });

    it('the event alone is enough to tell it, without storage info saying so', async () => {
        const shell = keyShell({});
        const { backend, store, begun } = await start({}, shell.load);
        backend.notify('mock', 'emit', { module: 'storage', name: 'FoundPlaintext', args: { keyrings: ['/x/accounts.db.keys.orphan-1'] } });
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(store.state.storageStatus).toBe('unlocked');
        expect(storageControl(store).foundPlaintext).toBe(true);
        expect(store.ui.state.toast).toBe('Your data was found unencrypted and is encrypted again');
        await stop(backend);
    });

    it('with store_plain set in the very file found, asks instead of skipping; yes encrypts', async () => {
        const shell = keyShell({});
        const { backend, store, begun, sent } = await start({ foundPlaintext: true, settings: { store_plain: '1' } }, shell.load);
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        await until(() => store.ui.state.dialog !== null, 'the question');
        expect(sent.map(([m]) => m)).not.toContain('encrypt');
        const dialog = store.ui.state.dialog!;
        expect(dialog).toMatchObject({ type: 'confirm', title: 'Your data was found unencrypted', text: "Encrypt it again with this device's key?", confirm: 'Encrypt' });
        (dialog as { resolve: (ok: boolean) => void }).resolve(true);
        await until(() => store.state.storageStatus === 'unlocked', 'encrypted');
        expect(sent.map(([m]) => m)).toContain('encrypt');
        await until(() => store.settings.get('store_plain') === '0', 'the choice left');
        await until(() => store.ui.state.toast === 'Your data was found unencrypted and is encrypted again', 'told');
        await stop(backend);
    });

    it('with store_plain set, a no leaves it plaintext; not found, store_plain is the person\'s choice and nothing is asked', async () => {
        {
            const shell = keyShell({});
            const { backend, store, begun, sent } = await start({ foundPlaintext: true, settings: { store_plain: '1' } }, shell.load);
            await begun;
            await until(() => store.ui.state.dialog !== null, 'the question');
            (store.ui.state.dialog as { resolve: (ok: boolean) => void }).resolve(false);
            await wait(30);
            expect(sent.map(([m]) => m)).not.toContain('encrypt');
            expect(store.state.storageStatus).toBe('plaintext');
            await stop(backend);
        }
        {
            const shell = keyShell({});
            const { backend, store, begun, sent } = await start({ settings: { store_plain: '1' } }, shell.load);
            await begun;
            await until(() => !store.state.storageBlocked, 'the gate let go');
            await wait(30);
            expect(sent.map(([m]) => m)).not.toContain('encrypt');
            expect(store.ui.state.dialog).toBeNull();
            await stop(backend);
        }
    });
});

describe('the Android seam', () => {
    const shellWith = (encrypt?: () => void): DeviceUnlockShell =>
        ({ deviceUnlockSaved: () => false, deviceUnlock: () => undefined, ...(encrypt ? { deviceUnlockEncrypt: encrypt } : {}) }) as DeviceUnlockShell;

    it('calls deviceUnlockEncrypt where the shell has it, and holds the gate until it answers', async () => {
        let asked = 0;
        const transport = new MockTransport({ autoScript: false, accounts: [] });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        const c = store.feature('storage', (s) => new StorageControl(s, shellWith(() => void asked++)));
        expect(c.deviceEncrypt).toBe(true);
        const begun = store.begin();
        await begun;
        await until(() => asked === 1, 'the shell asked');
        expect(store.state.storageBlocked).toBe(true);
        expect(c.tierStep).toBe('encrypt');
        // The shell encrypts and answers (the next worker's Kotlin).
        await store.api.storageEncryptWithKey(btoa('a'.repeat(32)));
        androidCallbacks().__anotherDeviceUnlock!('');
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(store.state.storageStatus).toBe('unlocked');
        await stop(backend);
    });

    it('leaves the store as it is where the shell has no such method yet', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [] });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        const c = store.feature('storage', (s) => new StorageControl(s, shellWith()));
        await store.begin();
        expect([c.deviceEncrypt, store.state.storageBlocked, store.state.storageStatus, c.tierStep]).toEqual([false, false, 'plaintext', '']);
        expect(c.keyStoreMissing).toBe(false);
        await stop(backend);
    });
});

describe('the gate over a store this device’s key alone opens', () => {
    const K = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

    it('opens it silently with the kept key', async () => {
        const shell = keyShell({ device_key_read: K });
        const { backend, store, begun } = await start({ storageStatus: 'locked', deviceKey: K, keyOnly: true }, shell.load);
        await begun;
        const g = await gate(store);
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        await until(() => store.state.storageStatus === 'unlocked', 'unlocked');
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        await stop(backend);
    });

    it('when the key fails, says the data cannot be opened, with Try again and Start over and no passphrase field', async () => {
        let read: string | null = null;
        const shell = keyShell({ device_key_read: () => read });
        const { backend, store, begun, sent } = await start({ storageStatus: 'locked', deviceKey: K, keyOnly: true }, shell.load);
        await begun;
        const g = await gate(store);
        await until(() => !!g.shadowRoot!.querySelector('.lost'), 'the lost card');
        const root = g.shadowRoot!;
        expect(root.querySelector('h2')!.textContent).toBe('Your data cannot be opened');
        // Title, one line, Try again; Start over a small link under it.
        expect(root.querySelectorAll('.lost p')).toHaveLength(1);
        expect(root.querySelector('.lost .buttons .start-over')).toBeNull();
        expect(root.querySelector('.lost .more .start-over')).not.toBeNull();
        expect(root.querySelector('#pass')).toBeNull();
        expect(root.textContent).not.toMatch(/recovery key/i);
        // Try again: the keyring answers now.
        read = K;
        root.querySelector<HTMLButtonElement>('.retry')!.click();
        await until(() => store.state.storageStatus === 'unlocked', 'unlocked after Try again');
        expect(sent.filter(([m]) => m === 'destroy')).toHaveLength(0);
        await stop(backend);
    });

    it('Start over asks first; Cancel goes back, and the confirm destroys the store and makes it again under new keys', async () => {
        const shell = keyShell({ device_key_read: () => null, device_key_create: () => (shell.kept.k1 = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)))) });
        const { backend, store, begun, sent } = await start({ storageStatus: 'locked', deviceKey: K, keyOnly: true }, shell.load);
        await begun;
        const g = await gate(store);
        await until(() => !!g.shadowRoot!.querySelector('.lost'), 'the lost card');
        g.shadowRoot!.querySelector<HTMLButtonElement>('.start-over')!.click();
        await g.updateComplete;
        const confirm = g.shadowRoot!.querySelector('.confirm-start-over')!;
        expect(confirm.getAttribute('role')).toBe('alertdialog');
        expect(confirm.textContent).toContain('Accounts, chats and keys on this device are deleted');
        expect(sent.filter(([m]) => m === 'destroy')).toHaveLength(0);
        confirm.querySelector<HTMLButtonElement>('.cancel')!.click();
        await g.updateComplete;
        expect(g.shadowRoot!.querySelector('.lost')).not.toBeNull();
        expect(sent.filter(([m]) => m === 'destroy')).toHaveLength(0);

        g.shadowRoot!.querySelector<HTMLButtonElement>('.start-over')!.click();
        await g.updateComplete;
        g.shadowRoot!.querySelector<HTMLButtonElement>('.confirm-start-over .confirm')!.click();
        await until(() => !store.state.storageBlocked, 'the gate let go');
        const methods = sent.map(([m]) => m);
        expect(methods.indexOf('destroy')).toBeGreaterThan(-1);
        expect(methods.indexOf('encrypt')).toBeGreaterThan(methods.indexOf('destroy'));
        expect(shell.asked).toContain('device_key_delete');
        expect(store.state.storageStatus).toBe('unlocked');
        await until(() => store.state.accountsKnown, 'the accounts read');
        expect(store.state.accounts).toEqual([]);
        await stop(backend);
    });

    it('a store with a passphrase slot asks for the passphrase when the key fails, as before', async () => {
        const shell = keyShell({ device_key_read: () => null });
        const { backend, store, begun } = await start({ storageStatus: 'locked', deviceKey: K }, shell.load);
        await begun;
        const g = await gate(store);
        await until(() => !!g.shadowRoot!.querySelector('#pass'), 'the passphrase field');
        expect(g.shadowRoot!.querySelector('.lost')).toBeNull();
        expect(g.shadowRoot!.querySelector<HTMLInputElement>('#pass')!.placeholder).toBe('passphrase');
        await stop(backend);
    });
});

describe('a restore onto a first start’s encrypted store', () => {
    it('starts the empty store afresh, restores, and adds this device’s key beside the backup’s passphrase', async () => {
        // A backup of the mock's one account.
        const source = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await source.start();
        const s = new Store(source);
        await s.begin();
        const at = await source.files!.scratch('b.aimbak');
        await s.api.storageExport(at, 'correct horse');
        const bytes = await source.files!.take(at);
        await stop(source);

        const shell = keyShell({});
        const { backend, store, begun, sent } = await start({ accounts: [] }, shell.load);
        await begun;
        await until(() => !store.state.storageBlocked && store.state.accountsKnown, 'the store open');
        expect(store.state.storageStatus).toBe('unlocked');
        const summary = await backupControl(store).restore(new File([bytes as BlobPart], 'b.aimbak'), 'correct horse');
        expect(backupControl(store).error).toBe('');
        expect(summary?.accounts).toEqual([ACCOUNT]);
        const methods = sent.map(([m]) => m);
        expect(methods.indexOf('destroy')).toBeLessThan(methods.indexOf('import'));
        expect(methods.indexOf('set_device_key')).toBeGreaterThan(methods.indexOf('import'));
        const c = storageControl(store);
        await c.readSlots();
        expect(c.slots).toEqual(['passphrase', 'device']);
        await stop(backend);
    });
});

/*
 * The Android half (the user, 2026-10-25: "android - keychain"): the
 * shell's `deviceUnlockEncrypt` (DeviceUnlock.encrypt) makes the Keystore's
 * K1 the store's only slot and splits it with K2 after the presence prompt.
 * The shell is a fake here that does what the Kotlin does against the
 * mock, through the page's own backend; no Keystore and no prompt.
 */
describe('on a phone', () => {
    type Phone = DeviceUnlockShell & { asked: string[]; prompts: string[][]; kept: { k1: string | null; k2: string | null } };

    /** The Android shell's key actions over `store`: `cancel` backs out of the presence prompt; `wait` holds the encryption. */
    function phone(store: Store, opts: { cancel?: boolean; k1?: string | null; wait?: Promise<void> } = {}): Phone {
        let n = 0;
        const fresh = () => btoa(String.fromCharCode(...new Uint8Array(32).fill(++n + 40)));
        const kept = { k1: opts.k1 ?? null, k2: null as string | null };
        const answer = (run: () => Promise<unknown>) =>
            void run().then(
                () => androidCallbacks().__anotherDeviceUnlock?.(''),
                (err: unknown) => androidCallbacks().__anotherDeviceUnlock?.(err instanceof Error ? err.message : String(err)),
            );
        const split = async () => {
            if (opts.cancel) throw new Error('cancelled');
            kept.k2 = fresh();
            await store.api.storageSplit({ mainKey: kept.k2 });
        };
        const p: Phone = {
            asked: [],
            prompts: [],
            kept,
            deviceUnlockSaved: () => kept.k1 !== null,
            deviceUnlockHardware: () => true,
            deviceUnlockStrongBox: () => true,
            deviceLocked: () => false,
            deviceUnlockPrompt: (title: string, subtitle: string) => void p.prompts.push([title, subtitle]),
            deviceUnlockSplit: () => answer(split),
            deviceUnlock: (action) => {
                p.asked.push(action);
                answer(async () => {
                    if (action === 'split') return split();
                    if (action === 'on') return store.api.storageSetDeviceKey((kept.k1 = fresh()));
                    if (!kept.k1) throw new Error('this device keeps no key that opens the store');
                    return store.api.storageUnlockWithKey(kept.k1);
                });
            },
            deviceUnlockEncrypt: () => {
                p.asked.push('encrypt');
                answer(async () => {
                    await opts.wait;
                    kept.k1 = kept.k2 = null;
                    const k1 = fresh();
                    await store.api.storageEncryptWithKey(k1);
                    kept.k1 = k1;
                    // A cancelled prompt still answers '': encrypted in one tier.
                    await split().catch(() => undefined);
                });
            },
        };
        return p;
    }

    /** A store over the mock with the phone's shell given before it begins; `begin` not awaited. */
    async function startPhone(options: ConstructorParameters<typeof MockTransport>[0], opts: Parameters<typeof phone>[1] = {}) {
        const transport = new MockTransport({ autoScript: false, ...options });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
            const shell = phone(store, opts);
        const c = store.feature('storage', (s) => new StorageControl(s, shell));
        const sent: Array<[string, Record<string, unknown>]> = [];
        const request = backend.request.bind(backend);
        backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
            if (module === 'storage') sent.push([method, args ?? {}]);
            return request(module, method, args as never);
        }) as typeof backend.request;
        const begun = store.begin();
        return { backend, store, shell, c, begun, sent };
    }

    afterEach(() => delete androidCallbacks().__anotherDeviceUnlock);

    it('at the first start encrypts with the Keystore key alone and splits after the presence prompt: no passphrase', async () => {
        const { backend, store, shell, c, begun, sent } = await startPhone({ accounts: [] });
        await begun;
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(shell.asked).toEqual(['encrypt']);
        // The shell's own requests (the fake sends them through this backend):
        // its key as the only slot, then the split with the presence key.
        expect(sent.filter(([m]) => m === 'encrypt')).toEqual([['encrypt', { key: shell.kept.k1 }]]);
        expect(sent.find(([m]) => m === 'split')![1]).toEqual({ mainKey: shell.kept.k2 });
        expect(sent.some(([m, a]) => m === 'set_passphrase' || 'passphrase' in a)).toBe(false);
        expect(shell.prompts[0]).toEqual(['Protect your messages', 'Your messages open only with your fingerprint, face or screen lock.']);
        expect(store.state.storageStatus).toBe('unlocked');
        expect([c.slots, c.mainSlots, c.split, c.tierStep]).toEqual([['device'], ['device'], true, '']);
        expect(c.deviceStrongBox).toBe(true);
        await stop(backend);
    });

    it('an existing plain install shows "Loading…" with the bar until the shell answers, then opens with its accounts', async () => {
        let go!: () => void;
        const wait = new Promise<void>((r) => (go = r));
        const { backend, store, c, begun } = await startPhone({}, { wait });
        await begun;
        const g = await gate(store);
        await until(() => c.busy, 'the encryption under way');
        await g.updateComplete;
        expect(store.state.storageBlocked).toBe(true);
        expect(g.shadowRoot!.querySelector('.loading')!.textContent).toContain('Loading…');
        expect(g.shadowRoot!.querySelector('h2')).toBeNull();
        expect(g.shadowRoot!.querySelector('[role=progressbar]')).not.toBeNull();
        expect(g.shadowRoot!.querySelector('#pass')).toBeNull();
        expect(g.shadowRoot!.querySelector('.key-loss')!.textContent).toMatch(/turning off the screen lock|if the phone is reset/);
        go();
        await until(() => !store.state.storageBlocked, 'the gate let go');
        await until(() => store.state.accounts.length === 1, 'the accounts');
        expect([store.state.storageStatus, c.split]).toEqual(['unlocked', true]);
        await stop(backend);
    });

    it('a cancelled presence prompt leaves the store encrypted in one tier, and the next start splits it', async () => {
        const first = await startPhone({ accounts: [] }, { cancel: true });
        await first.begun;
        await until(() => !first.store.state.storageBlocked, 'the gate let go');
        expect(first.store.state.storageStatus).toBe('unlocked');
        expect([first.c.slots, first.c.split, first.c.error]).toEqual([['device'], false, '']);
        const k1 = first.shell.kept.k1!;
        await stop(first.backend);

        // The next start: locked, opened by K1 without a word, held while the presence key splits it.
        const next = await startPhone({ storageStatus: 'locked', deviceKey: k1, keyOnly: true, accounts: [] }, { k1 });
        await next.begun;
        await gate(next.store);
        await until(() => next.c.split && !next.store.state.storageBlocked, 'split, and the gate let go');
        expect(next.shell.asked).toEqual(['open', 'split']);
        expect(next.store.state.storageStatus).toBe('unlocked');
        await stop(next.backend);
    });

    it('a Keystore that lost the key: the lost card in a phone’s words; Start over destroys the store and the shell encrypts the fresh one', async () => {
        const K = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
        const { backend, store, shell, c, begun, sent } = await startPhone({ storageStatus: 'locked', deviceKey: K, keyOnly: true });
        await begun;
        const g = await gate(store);
        await until(() => !!g.shadowRoot!.querySelector('.lost'), 'the lost card');
        const root = g.shadowRoot!;
        expect(root.querySelector('h2')!.textContent).toBe('Your data cannot be opened');
        expect(root.querySelector('.lost .blurb')!.textContent).toBe("This phone's key no longer opens your data.");
        expect(root.textContent).not.toMatch(/keyring|recovery key|passphrase/i);
        expect(root.querySelector('#pass')).toBeNull();
        // Try again: nothing kept, nothing destroyed.
        root.querySelector<HTMLButtonElement>('.retry')!.click();
        await wait(30);
        expect(sent.filter(([m]) => m === 'destroy')).toHaveLength(0);
        expect(store.state.storageStatus).toBe('locked');

        root.querySelector<HTMLButtonElement>('.start-over')!.click();
        await g.updateComplete;
        g.shadowRoot!.querySelector<HTMLButtonElement>('.confirm-start-over .confirm')!.click();
        await until(() => !store.state.storageBlocked, 'the gate let go');
        expect(sent.map(([m]) => m)).toContain('destroy');
        expect(shell.asked).toEqual(['encrypt']);
        expect(store.state.storageStatus).toBe('unlocked');
        expect([c.slots, c.split]).toEqual([['device'], true]);
        expect(shell.kept.k1).not.toBe(K);
        await until(() => store.state.accountsKnown, 'the accounts read');
        expect(store.state.accounts).toEqual([]);
        await stop(backend);
    });

    it('a restore onto the encrypted first start gains this phone’s key beside the backup’s passphrase', async () => {
        const source = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await source.start();
        const s = new Store(source);
        await s.begin();
        const at = await source.files!.scratch('b.aimbak');
        await s.api.storageExport(at, 'correct horse');
        const bytes = await source.files!.take(at);
        await stop(source);

        const { backend, store, shell, c, begun } = await startPhone({ accounts: [] });
        await begun;
        await until(() => !store.state.storageBlocked && store.state.accountsKnown, 'the store open');
        await backupControl(store).restore(new File([bytes as BlobPart], 'b.aimbak'), 'correct horse');
        expect(backupControl(store).error).toBe('');
        expect(shell.asked).toEqual(['encrypt', 'on']);
        await c.readSlots();
        expect(c.slots).toEqual(['passphrase', 'device']);
        await stop(backend);
    });
});
