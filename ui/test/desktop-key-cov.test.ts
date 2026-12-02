import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopKey, desktopKey, desktopOs, healAfterRecovery, mockDesktopKeyShell } from '../src/state/desktop-key.js';
import { storageControl } from '../src/state/storage.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { answerEmptyLoad, begunStore, fakeShell, until } from './state-cov-helpers.js';

/*
 * The desktop key's ways that go wrong (a keyring that throws, a split the
 * store refuses), the Android path of the heal after a passphrase, and the
 * mock build's stand-in for the shell's key commands.
 */

const K1 = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
const K2 = btoa(String.fromCharCode(...new Uint8Array(32).fill(2)));
const ENCLAVE = { available: true, hardware: true, kind: 'secure-enclave' };

afterEach(() => vi.restoreAllMocks());

describe('the desktop key when things fail', () => {
    it('a keyring that throws on read at start is no key: nothing sent, the gate asks', async () => {
        const { transport, store } = await begunStore('locked');
        const dk = desktopKey(store, fakeShell({ device_key_read: new Error('the keyring is locked') }).load);
        expect(await dk.unlockOnce()).toBe(false);
        expect(dk.trying).toBe(false);
        expect(dk.error).toBe('');
        expect(transport.calls('storage', 'unlock')).toHaveLength(0);
        // Once per start, unless the gate's Try again asks.
        expect(await dk.unlockOnce()).toBe(false);
    });

    it('the messages opened by the presence key: the prompt is over once the store says so', async () => {
        const { transport, store } = await begunStore('locked');
        void store.recheckStorage();
        await until(() => transport.calls('storage', 'status').length > 1, 'status again');
        transport.answer('storage', 'status', 'call');
        await flush();
        const dk = desktopKey(store, fakeShell({ presence_key_read: { key: K2, prompted: true } }).load);
        const opened = dk.unlockMainOnce('Unlock another.im');
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ mainKey: K2 });
        transport.answer('storage', 'unlock', null);
        await until(() => transport.calls('storage', 'status').length > 2, 'status after unlock');
        transport.answer('storage', 'status', 'unlocked');
        await answerEmptyLoad(transport);
        expect(await opened).toBe(true);
        expect(dk.mainTrying).toBe(false);
        expect(dk.mainFailure).toBe('');
        expect(store.state.storageBlocked).toBe(false);
    });

    it('a locked store with no device key kept fails the prompt instead of sending half a key', async () => {
        const { transport, store } = await begunStore('locked');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const dk = desktopKey(store, fakeShell({ presence_key_read: K2, device_key_read: null }).load);
        expect(await dk.unlockMainOnce('r')).toBe(false);
        expect(dk.mainFailure).toBe('failed');
        expect(transport.calls('storage', 'unlock')).toHaveLength(0);
        expect(warn).toHaveBeenCalled();
    });

    it('encrypting a plaintext store keeps it in one tier when the split is refused', async () => {
        const { transport, store } = await begunStore('plaintext');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { asked, load } = fakeShell({ device_key_create: K1, presence_key_probe: ENCLAVE, presence_key_create: { key: K2, prompted: true } });
        const dk = desktopKey(store, load);
        const changes: boolean[] = [];
        dk.subscribe(() => changes.push(dk.migrating));
        const done = dk.encryptStore();
        await until(() => transport.calls('storage', 'encrypt').length > 0, 'storage encrypt');
        expect(transport.calls('storage', 'encrypt')[0]![0]).toEqual({ key: K1 });
        transport.answer('storage', 'encrypt', null);
        await until(() => transport.calls('storage', 'split').length > 0, 'storage split');
        expect(transport.calls('storage', 'split')[0]![0]).toEqual({ mainKey: K2 });
        expect(dk.migrating).toBe(true);
        transport.fail('storage', 'split', 'disk full');
        await expect(done).resolves.toBeUndefined();
        expect(dk.migrating).toBe(false);
        expect(changes).toContain(true);
        expect(warn.mock.calls.some((c) => String(c[0]).includes('one tier'))).toBe(true);
        expect(asked.map(([c]) => c)).toContain('presence_key_create');
    });

    it('encrypting where no presence key can be kept stops after the device key; a cancelled prompt says nothing', async () => {
        const plain = await begunStore('plaintext');
        const none = desktopKey(plain.store, fakeShell({ device_key_create: K1, presence_key_probe: { available: false } }).load);
        const a = none.encryptStore();
        await until(() => plain.transport.calls('storage', 'encrypt').length > 0, 'storage encrypt');
        plain.transport.answer('storage', 'encrypt', null);
        await a;
        expect(plain.transport.calls('storage', 'split')).toHaveLength(0);

        const other = await begunStore('plaintext');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const cancel = desktopKey(other.store, fakeShell({ device_key_create: K1, presence_key_probe: ENCLAVE, presence_key_create: new Error('cancelled') }).load);
        const b = cancel.encryptStore();
        await until(() => other.transport.calls('storage', 'encrypt').length > 0, 'storage encrypt');
        other.transport.answer('storage', 'encrypt', null);
        await b;
        expect(other.transport.calls('storage', 'split')).toHaveLength(0);
        expect(warn).not.toHaveBeenCalled();

        // Outside the desktop app there is nothing to encrypt with.
        const browser = new DesktopKey(other.store, null);
        await expect(browser.encryptStore()).rejects.toThrow('no desktop app');
    });

    it('a keyring that refuses the key says so in a few words, logs its own, and leaves the store plain (issue #198)', async () => {
        const { transport, store } = await begunStore('plaintext');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const raw =
            'no credential store: zbus error: org.freedesktop.DBus.Error.InvalidArgs: Secret value contains invalid UTF-8 sequences but content_type declares text encoding; use application/octet-stream for binary data';
        const { asked, load } = fakeShell({ device_key_create: new Error(raw) });
        const dk = desktopKey(store, load);
        await expect(dk.encryptStore()).rejects.toThrow(/^The system keyring did not keep the key\.$/);
        // A plaintext store: the shell may write over an entry that is no key.
        expect(asked.filter(([c]) => c === 'device_key_create')).toEqual([['device_key_create', { plain: true }]]);
        expect(transport.calls('storage', 'encrypt')).toHaveLength(0);
        expect(warn.mock.calls.some((c) => c.map(String).join(' ').includes('InvalidArgs'))).toBe(true);
        // A keyring the page stopped waiting for keeps its own answer.
        const slow = desktopKey((await begunStore('plaintext')).store, fakeShell({ device_key_create: new Error('keyring-no-answer') }).load);
        await expect(slow.encryptStore()).rejects.toThrow('keyring-no-answer');
    });

    it('a device slot added to an encrypted store never asks the shell to write over what is kept', async () => {
        const { store } = await begunStore('unlocked');
        const { asked, load } = fakeShell({ device_key_probe: true, device_key_create: K1 });
        const dk = desktopKey(store, load);
        expect(await dk.create()).toBe(K1);
        expect(asked).toEqual([['device_key_create', undefined]]);
    });

    it('a split refused during the migration lets the person in on the store as it was', async () => {
        const { transport, store } = await begunStore('locked');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const control = storageControl(store);
        control.hold();
        void store.recheckStorage();
        await until(() => transport.calls('storage', 'status').length > 1, 'status again');
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(store.state.storageBlocked).toBe(true);
        const dk = desktopKey(store, fakeShell({ presence_key_create: { key: K2, prompted: true } }).load);
        const done = dk.migrate('Protect your messages', 'hunter2');
        await until(() => transport.calls('storage', 'split').length > 0, 'storage split');
        expect(transport.calls('storage', 'split')[0]![0]).toEqual({ passphrase: 'hunter2', mainKey: K2 });
        transport.fail('storage', 'split', 'incorrect passphrase');
        expect(await done).toBe(false);
        expect(dk.migrating).toBe(false);
        expect(dk.mainTrying).toBe(false);
        // Released: the status is read again, and the gate comes down.
        await until(() => transport.calls('storage', 'status').length > 2, 'status after release');
        transport.answer('storage', 'status', 'unlocked');
        await answerEmptyLoad(transport);
        expect(store.state.storageBlocked).toBe(false);
    });

    it('adds a device slot beside a passphrase only where a keyring answers', async () => {
        const { transport, store } = await begunStore('unlocked');
        const dk = desktopKey(store, fakeShell({ device_key_probe: true, device_key_create: K1 }).load);
        const done = dk.addDeviceSlot();
        await until(() => transport.calls('storage', 'set_device_key').length > 0, 'set_device_key');
        expect(transport.calls('storage', 'set_device_key')[0]![0]).toEqual({ key: K1 });
        transport.answer('storage', 'set_device_key', null);
        await done;

        const other = await begunStore('unlocked');
        const off = desktopKey(other.store, fakeShell({ device_key_probe: false }).load);
        await off.addDeviceSlot();
        expect(off.missing).toBe(true);
        expect(other.transport.calls('storage', 'set_device_key')).toHaveLength(0);
    });
});

describe('the heal after a passphrase, outside the desktop', () => {
    it('goes to the Android bridge, which is not here, and makes nothing', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        transport.answer('storage', 'status', 'locked');
        await flush();
        expect(desktopKey(store).present).toBe(false);
        const healed = healAfterRecovery(store);
        await until(() => transport.calls('storage', 'info').length > 0, 'storage info');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        expect(await healed).toBe(false);
        expect(transport.calls('storage', 'set_device_key')).toHaveLength(0);
    });
});

describe('the mock build’s key shell', () => {
    it('names the desktop by the kind asked for', () => {
        expect(mockDesktopKeyShell('linux').os).toBe('linux');
        expect(mockDesktopKeyShell('macos-keychain').os).toBe('macos');
        expect(mockDesktopKeyShell('windows-plain').os).toBe('windows');
        expect(mockDesktopKeyShell('none').os).toBe('linux');
        expect(desktopOs('Mozilla/5.0 (Windows NT 10.0)')).toBe('windows');
        expect(desktopOs('Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('macos');
        expect(desktopOs('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux');
    });

    it('keeps a device key and a prompted presence key on a Mac, and forgets both', async () => {
        const { store } = await begunStore('plaintext');
        const mock = mockDesktopKeyShell('macos');
        const dk = new DesktopKey(store, mock.load, mock.os);
        expect(dk.os).toBe('macos');
        expect(await dk.probe()).toBe(true);
        expect(await dk.probePresence()).toEqual(ENCLAVE);
        const k1 = await dk.create();
        expect(atob(k1)).toHaveLength(32);
        const k2 = await dk.createPresence('r');
        expect(k2.prompted).toBe(true);
        const invoke = (await mock.load()) as unknown as (cmd: string) => Promise<unknown>;
        expect(await invoke('device_key_read')).toBe(k1);
        expect(await invoke('presence_key_read')).toEqual(k2);
        // As the shell: a kept key is handed back; a presence key replaced only when asked.
        expect(await dk.create()).toBe(k1);
        expect(await dk.createPresence('r')).toEqual(k2);
        expect((await dk.createPresence('r', true)).key).not.toBe(k2.key);
        await dk.forget();
        expect(await invoke('device_key_read')).toBeNull();
        expect(await invoke('presence_key_read')).toBeNull();
        await expect(invoke('launch_rockets')).rejects.toThrow('no such command: launch_rockets');
    });

    it('a keychain item on a Mac is prompted; a plain Windows entry and Linux are not', async () => {
        const { store } = await begunStore('plaintext');
        for (const [kind, prompted, hardware] of [
            ['macos-keychain', true, false],
            ['windows', true, true],
            ['windows-plain', false, false],
            ['linux', false, false],
        ] as const) {
            const mock = mockDesktopKeyShell(kind);
            const dk = new DesktopKey(store, mock.load, mock.os);
            expect((await dk.probePresence()).hardware).toBe(hardware);
            expect((await dk.createPresence('r')).prompted).toBe(prompted);
        }
    });

    it('with no keyring at all, nothing is kept and the probe says so', async () => {
        const { store } = await begunStore('plaintext');
        const mock = mockDesktopKeyShell('none');
        const dk = new DesktopKey(store, mock.load, mock.os);
        expect(await dk.probe()).toBe(false);
        expect(dk.missing).toBe(true);
        expect(await dk.probePresence()).toEqual({ available: false, hardware: false, kind: 'none' });
        await expect(dk.create()).rejects.toThrow('no credential store');
        await expect(dk.createPresence('r')).rejects.toThrow('no presence key here');
        // A start with no keyring finds no key and leaves the gate to ask.
        expect(await dk.unlockOnce()).toBe(false);
    });
});
