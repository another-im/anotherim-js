// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { ATTACHMENTS_HELD, KEEP_DECRYPTED, STORE_PLAIN } from '../src/state/preferences.js';
import { STATUS_TRIES, StorageControl, installAutoEncrypt, storageControl, type DeviceUnlockShell } from '../src/state/storage.js';
import { BackendError } from '../src/protocol/backend.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { WAIT } from './timing.js';

/*
 * Database encryption turned off (the user, 2026-11-02: "Turning off
 * database encryption - optional setting that disable encryption after a
 * confirmation. This also automatically disables attachment [encryption]:
 * without db encryption keeping [attachments encrypted] means nothing
 * useful"): `StorageControl.decryptStore` and what each start makes of the
 * choice. The store is the mock (its `storage decrypt` as storage.tcl's);
 * the desktop shell's key commands and the Android shell are fakes. A kill
 * is a new store over a mock started where libtacky's staged migration
 * leaves the files: encrypted (killed before its commit point) or
 * plaintext (after it), never half of each.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(ok: () => boolean, what: string, ms = WAIT.timeout) {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error(`never: ${what}`);
        await wait(5);
    }
}

/** The desktop shell's key commands, kept in memory; what was asked is kept. */
function keyShell() {
    const asked: string[] = [];
    let n = 0;
    const fresh = () => btoa(String.fromCharCode(...new Uint8Array(32).fill(++n)));
    const kept: { k1: string | null; k2: string | null } = { k1: null, k2: null };
    const answers: Record<string, (args?: Record<string, unknown>) => unknown> = {
        device_key_probe: () => true,
        device_key_create: () => (kept.k1 ??= fresh()),
        device_key_read: () => kept.k1,
        device_key_delete: () => (kept.k1 = null),
        presence_key_probe: () => ({ available: true, hardware: false, kind: 'secret-service' }),
        presence_key_create: () => ({ key: (kept.k2 = fresh()), prompted: false }),
        presence_key_read: () => (kept.k2 ? { key: kept.k2, prompted: false } : null),
        presence_key_delete: () => (kept.k2 = null),
    };
    const load = async () =>
        (async (cmd: string, args?: Record<string, unknown>) => {
            asked.push(cmd);
            return answers[cmd]?.(args) ?? null;
        }) as never;
    return { asked, load, kept };
}

async function stop(backend: Backend) {
    await wait(80);
    await backend.stop();
}

let uninstall: () => void;
beforeAll(() => {
    uninstall = installAutoEncrypt();
});
afterAll(() => uninstall());
afterEach(() => delete androidCallbacks().__anotherDeviceUnlock);

/** A desktop store over the mock, begun and let through the gate. */
async function desktop(options: ConstructorParameters<typeof MockTransport>[0] = {}, shell = keyShell()) {
    const transport = new MockTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    desktopKey(store, shell.load, 'linux');
    const sent: string[] = [];
    const request = backend.request.bind(backend);
    backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
        if (module === 'storage') sent.push(method);
        return request(module, method, args as never);
    }) as typeof backend.request;
    await store.begin();
    await until(() => !store.state.storageBlocked, 'the gate let go');
    return { transport, backend, store, shell, sent, c: storageControl(store) };
}

describe('turning database encryption off on the desktop', () => {
    it('decrypts the store, forgets both kept keys, records the choice and turns attachment encryption off', async () => {
        const { backend, store, shell, sent, c } = await desktop();
        expect(store.state.storageStatus).toBe('unlocked');
        expect(shell.kept.k1).not.toBeNull();
        expect(await c.decryptStore()).toBe(true);
        expect(sent).toContain('decrypt');
        expect(store.state.storageStatus).toBe('plaintext');
        expect([shell.kept.k1, shell.kept.k2]).toEqual([null, null]);
        expect(shell.asked).toEqual(expect.arrayContaining(['device_key_delete', 'presence_key_delete']));
        expect(store.settings.get(STORE_PLAIN)).toBe('1');
        expect(store.settings.get(KEEP_DECRYPTED)).toBe('1');
        expect(c.plainChosen).toBe(true);
        expect(c.error).toBe('');
        expect(c.slots).toEqual([]);
        await stop(backend);
    });

    it('the choice is in the store before the decrypt runs', async () => {
        const { backend, store, c } = await desktop();
        let atDecrypt = '';
        const decrypt = store.api.storageDecrypt.bind(store.api);
        store.api.storageDecrypt = async () => {
            atDecrypt = await store.api.settingGet(STORE_PLAIN);
            return decrypt();
        };
        expect(await c.decryptStore()).toBe(true);
        expect(atDecrypt).toBe('1');
        await stop(backend);
    });

    it('a refused decrypt leaves the store encrypted with its keys, undoes the choice and says why', async () => {
        const { transport, backend, store, shell, c } = await desktop();
        transport.decryptFailure = 'storage migration failed: no space left on device';
        const k1 = shell.kept.k1;
        expect(await c.decryptStore()).toBe(false);
        expect(store.state.storageStatus).toBe('unlocked');
        expect(c.error).toContain('no space left on device');
        expect(shell.kept.k1).toBe(k1);
        expect(shell.asked).not.toContain('device_key_delete');
        expect(store.settings.get(STORE_PLAIN)).toBe('0');
        expect(store.settings.get(KEEP_DECRYPTED, '0')).toBe('0');
        await stop(backend);
    });

    it('an error after the swap is a plaintext store all the same: asked, not assumed', async () => {
        const { backend, store, shell, c } = await desktop();
        const decrypt = store.api.storageDecrypt.bind(store.api);
        store.api.storageDecrypt = async () => {
            await decrypt();
            throw new Error('storage migration left accounts.db unreadable');
        };
        expect(await c.decryptStore()).toBe(true);
        expect(store.state.storageStatus).toBe('plaintext');
        expect(c.error).toBe('');
        expect(shell.kept.k1).toBeNull();
        expect(store.settings.get(KEEP_DECRYPTED)).toBe('1');
        await stop(backend);
    });

    // The audit of 2026-11-02, P1: a decrypt runs as long as the store is large, and a status asked meanwhile waits for it.
    it('a decrypt given up on, whose status answers only once the migration ends, is a plaintext store: keys forgotten, the choice kept', async () => {
        const { backend, store, shell, c } = await desktop();
        const late = (method: string) => new BackendError('storage', method, 'no reply in 30000ms -- the backend must answer every token');
        const decrypt = store.api.storageDecrypt.bind(store.api);
        store.api.storageDecrypt = async () => {
            await decrypt();
            throw late('decrypt');
        };
        const status = store.api.storageStatus.bind(store.api);
        let asked = 0;
        store.api.storageStatus = async () => {
            if (++asked <= 2) throw late('status');
            return status();
        };
        expect(await c.decryptStore()).toBe(true);
        expect(asked).toBeGreaterThanOrEqual(3);
        expect(store.state.storageStatus).toBe('plaintext');
        expect(c.error).toBe('');
        expect([shell.kept.k1, shell.kept.k2]).toEqual([null, null]);
        expect(store.settings.get(STORE_PLAIN)).toBe('1');
        await stop(backend);
    });

    it('a decrypt whose outcome cannot be read keeps the keys and the choice, for the next open to settle', async () => {
        const { backend, store, shell, c } = await desktop();
        const k1 = shell.kept.k1;
        const late = (method: string) => new BackendError('storage', method, 'no reply in 30000ms -- the backend must answer every token');
        store.api.storageDecrypt = async () => {
            throw late('decrypt');
        };
        let asked = 0;
        store.api.storageStatus = async () => {
            asked++;
            throw late('status');
        };
        expect(await c.decryptStore()).toBe(false);
        expect(asked).toBeGreaterThanOrEqual(STATUS_TRIES);
        expect(c.error).toBe('No answer. Try again.');
        expect(shell.kept.k1).toBe(k1);
        expect(shell.asked).not.toContain('device_key_delete');
        // Not put back: had the store gone plaintext, the next start would encrypt it again.
        expect(store.settings.get(STORE_PLAIN)).toBe('1');
        await stop(backend);
    });

    it('does nothing on a store that is not open and encrypted', async () => {
        const { backend, store, c } = await desktop();
        await c.decryptStore();
        const sent: string[] = [];
        const request = backend.request.bind(backend);
        backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
            if (module === 'storage') sent.push(method);
            return request(module, method, args as never);
        }) as typeof backend.request;
        expect(store.state.storageStatus).toBe('plaintext');
        expect(await c.decryptStore()).toBe(false);
        expect(sent).not.toContain('decrypt');
        await stop(backend);
    });

    it('turning it on again encrypts the store and turns attachment encryption back on, its default', async () => {
        const { backend, store, shell, c } = await desktop();
        await c.decryptStore();
        expect(await c.encryptWithDevice()).toBe(true);
        expect(store.state.storageStatus).toBe('unlocked');
        expect(shell.kept.k1).not.toBeNull();
        expect(store.settings.get(STORE_PLAIN)).toBe('0');
        expect(store.settings.get(KEEP_DECRYPTED)).toBe('0');
        await stop(backend);
    });

    // The audit of 2026-11-02, UI2-1: the hold holds only what it turned off.
    it('attachment encryption the person turned off stays off through database encryption off and on again', async () => {
        const { backend, store, c } = await desktop({ storageStatus: 'unlocked', settings: { [KEEP_DECRYPTED]: '1' } });
        expect(store.state.storageStatus).toBe('unlocked');
        expect(await c.decryptStore()).toBe(true);
        expect(store.settings.get(KEEP_DECRYPTED)).toBe('1');
        expect(await store.settings.read(ATTACHMENTS_HELD)).not.toBe('1');
        expect(await c.encryptWithDevice()).toBe(true);
        await wait(50);
        expect(await store.settings.read(KEEP_DECRYPTED)).toBe('1');
        expect(await store.settings.read(ATTACHMENTS_HELD)).not.toBe('1');
        await stop(backend);
    });
});

describe('the starts after it', () => {
    it('a plaintext store by choice is not encrypted again, and attachment encryption is put off where a kill left it on', async () => {
        const { backend, store, shell, sent, c } = await desktop({ settings: { [STORE_PLAIN]: '1', [KEEP_DECRYPTED]: '0' } });
        expect(store.state.storageStatus).toBe('plaintext');
        expect(sent).not.toContain('encrypt');
        expect(shell.asked).not.toContain('device_key_create');
        expect(c.tierStep).toBe('');
        await until(() => store.settings.get(KEEP_DECRYPTED) === '1', 'attachment encryption off');
        // No "your data is not encrypted" warning: the person chose it.
        expect(store.ui.state.dialog).toBeFalsy();
        await stop(backend);
    });

    it('a decrypt killed before its commit point leaves the store encrypted: the choice is undone and the card says so', async () => {
        const { backend, store, c } = await desktop({ storageStatus: 'unlocked', settings: { [STORE_PLAIN]: '1' } });
        expect(store.state.storageStatus).toBe('unlocked');
        await until(() => store.settings.get(STORE_PLAIN) === '0', 'the choice undone');
        expect(c.error).toBe('Turning off database encryption did not finish. Your data is still encrypted.');
        expect(c.plainChosen).toBe(false);
        await stop(backend);
    });

    it('a plaintext store not chosen so is still encrypted at start, as before', async () => {
        const { backend, store, sent } = await desktop();
        expect(sent).toContain('encrypt');
        expect(store.state.storageStatus).toBe('unlocked');
        await stop(backend);
    });
});

/*
 * Every plaintext store (the user, 2026-11-02: "unencrypted database means
 * attachment encryption makes no sense because the decryption key for OMEMO
 * file is in plain sqlite"): by choice, with no keyring, in a browser.
 */
describe('attachment encryption on any plaintext store', () => {
    /** A desktop whose credential store does not answer: the store stays plaintext. */
    function noKeyring() {
        const shell = keyShell();
        return { ...shell, load: (async () => (async (cmd: string) => (cmd === 'device_key_probe' ? false : null)) as never) as never };
    }

    async function browser(options: ConstructorParameters<typeof MockTransport>[0] = {}) {
        const transport = new MockTransport({ autoScript: false, ...options });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        return { backend, store, c: storageControl(store) };
    }

    it('in a browser, a plaintext store holds it off, and libtacky decrypts the stored files', async () => {
        const { backend, store } = await browser();
        expect(store.state.storageStatus).toBe('plaintext');
        await until(() => store.settings.get(KEEP_DECRYPTED) === '1', 'attachment encryption off');
        expect(store.settings.get(ATTACHMENTS_HELD)).toBe('1');
        expect(await store.api.settingGet(KEEP_DECRYPTED)).toBe('1');
        await stop(backend);
    });

    it('with no keyring, the same; an encryption an older version left pending keeps it held until the store is encrypted', async () => {
        const { backend, store } = await desktop({}, noKeyring());
        expect(store.state.storageStatus).toBe('plaintext');
        await until(() => store.settings.get(KEEP_DECRYPTED) === '1', 'attachment encryption off');
        await backend.request('storage', 'request_encrypt', {});
        await store.recheckStorage();
        expect(store.state.storageStatus).toBe('pending-encrypt');
        await wait(50);
        expect(await store.api.settingGet(KEEP_DECRYPTED)).toBe('1');
        await stop(backend);
    });

    it('the start after the passphrase encrypted it puts attachment encryption back on, its default', async () => {
        const { backend, store } = await desktop({ storageStatus: 'unlocked', settings: { [KEEP_DECRYPTED]: '1', [ATTACHMENTS_HELD]: '1' } }, noKeyring());
        await until(() => store.settings.get(KEEP_DECRYPTED) === '0', 'attachment encryption on');
        expect(store.settings.get(ATTACHMENTS_HELD)).toBe('0');
        await stop(backend);
    });

    it('a keyring that answers at a later start encrypts the store, and attachment encryption comes back on', async () => {
        const { backend, store, sent } = await desktop({ settings: { [KEEP_DECRYPTED]: '1', [ATTACHMENTS_HELD]: '1' } });
        expect(sent).toContain('encrypt');
        expect(store.state.storageStatus).toBe('unlocked');
        await until(() => store.settings.get(KEEP_DECRYPTED) === '0', 'attachment encryption on');
        await stop(backend);
    });

    it('turned off by the person on an encrypted store, it stays off', async () => {
        const { backend, store } = await desktop({ storageStatus: 'unlocked', settings: { [KEEP_DECRYPTED]: '1' } });
        await wait(100);
        expect(await store.api.settingGet(KEEP_DECRYPTED)).toBe('1');
        expect(store.settings.get(ATTACHMENTS_HELD, '0')).toBe('0');
        await stop(backend);
    });
});

describe('the stored attachments', () => {
    it('their decryption is counted over every account while it runs, and gone once done', async () => {
        const { backend, store, c } = await desktop({ accounts: [ACCOUNT, 'second@another.im'] });
        const seen: Array<{ done: number; total: number } | null> = [];
        c.subscribe(() => seen.push(c.attachmentsUnsealing));
        await c.decryptStore();
        await until(() => seen.some((p) => p !== null && p.total === 8), 'both accounts counted');
        await until(() => c.attachmentsUnsealing === null, 'the walks done');
        // A sealing walk (after an Encrypt) is not shown.
        expect(seen.filter((p) => p !== null).every((p) => p!.done <= p!.total)).toBe(true);
        await c.encryptWithDevice();
        await wait(1300);
        expect(c.attachmentsUnsealing).toBeNull();
        expect(store.state.storageStatus).toBe('unlocked');
        await stop(backend);
    });
});

describe('on a phone', () => {
    type Phone = DeviceUnlockShell & { asked: string[]; kept: { k1: string | null; k2: string | null } };

    /** The Android shell over `store`, with `deviceUnlockDecrypt` unless `old`. */
    function phone(store: Store, old = false): Phone {
        const kept = { k1: btoa('a'.repeat(32)) as string | null, k2: btoa('b'.repeat(32)) as string | null };
        const answer = (run: () => Promise<unknown>) =>
            void run().then(
                () => androidCallbacks().__anotherDeviceUnlock?.(''),
                (err: unknown) => androidCallbacks().__anotherDeviceUnlock?.(err instanceof Error ? err.message : String(err)),
            );
        const p: Phone = {
            asked: [],
            kept,
            deviceUnlockSaved: () => kept.k1 !== null,
            deviceUnlockHardware: () => true,
            deviceUnlockStrongBox: () => true,
            deviceLocked: () => false,
            deviceUnlockPrompt: () => undefined,
            deviceUnlockSplit: () => undefined,
            deviceUnlock: (action) => void p.asked.push(action),
            deviceUnlockEncrypt: () => {
                p.asked.push('encrypt');
                answer(async () => {
                    kept.k1 = btoa('c'.repeat(32));
                    await store.api.storageEncryptWithKey(kept.k1);
                });
            },
            ...(old
                ? {}
                : {
                      // As DeviceUnlock.decrypt: the store first, the keys only once it is plaintext.
                      deviceUnlockDecrypt: () => {
                          p.asked.push('decrypt');
                          answer(async () => {
                              await store.api.storageDecrypt();
                              kept.k1 = kept.k2 = null;
                          });
                      },
                  }),
        };
        return p;
    }

    async function startPhone(old = false, failure = '') {
        const transport = new MockTransport({ autoScript: false, storageStatus: 'unlocked' });
        transport.decryptFailure = failure;
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        const shell = phone(store, old);
        const c = store.feature('storage', (s) => new StorageControl(s, shell));
        const sent: string[] = [];
        const request = backend.request.bind(backend);
        backend.request = ((module: string, method: string, args?: Record<string, unknown>) => {
            if (module === 'storage') sent.push(method);
            return request(module, method, args as never);
        }) as typeof backend.request;
        await store.begin();
        return { backend, store, shell, c, sent };
    }

    it('the shell decrypts the store and forgets its keys', async () => {
        const { backend, store, shell, c, sent } = await startPhone();
        expect(await c.decryptStore()).toBe(true);
        expect(shell.asked).toEqual(['decrypt']);
        expect(sent.filter((m) => m === 'decrypt')).toHaveLength(1);
        expect([shell.kept.k1, shell.kept.k2]).toEqual([null, null]);
        expect(store.state.storageStatus).toBe('plaintext');
        expect(store.settings.get(KEEP_DECRYPTED)).toBe('1');
        await stop(backend);
    });

    it('a refusal keeps the phone’s keys and the store encrypted', async () => {
        const { backend, store, shell, c } = await startPhone(false, 'storage migration failed: no space left on device');
        expect(await c.decryptStore()).toBe(false);
        expect(shell.kept.k1).not.toBeNull();
        expect(store.state.storageStatus).toBe('unlocked');
        expect(c.error).toContain('no space left on device');
        expect(store.settings.get(STORE_PLAIN)).toBe('0');
        await stop(backend);
    });

    it('a shell from before it: the page decrypts the store itself', async () => {
        const { backend, store, shell, c, sent } = await startPhone(true);
        expect(await c.decryptStore()).toBe(true);
        expect(shell.asked).toEqual([]);
        expect(sent).toContain('decrypt');
        expect(store.state.storageStatus).toBe('plaintext');
        await stop(backend);
    });

    it('turning it on again is the shell’s encrypt', async () => {
        const { backend, store, shell, c } = await startPhone();
        await c.decryptStore();
        expect(await c.encryptWithDevice()).toBe(true);
        expect(shell.asked).toEqual(['decrypt', 'encrypt']);
        expect(store.state.storageStatus).toBe('unlocked');
        expect(store.settings.get(STORE_PLAIN)).toBe('0');
        expect(store.settings.get(KEEP_DECRYPTED)).toBe('0');
        await stop(backend);
    });
});
