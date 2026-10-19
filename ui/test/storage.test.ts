import { afterEach, describe, expect, it } from 'vitest';
import { StorageControl, deviceUnlockShell, type DeviceUnlockShell } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { fakeAndroidShell } from './android-shell-fake.js';

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

describe('StorageControl', () => {
    async function opened(status = 'plaintext') {
        const { transport, store } = await setup();
        const begun = store.begin();
        transport.answer('storage', 'status', status);
        await flush();
        void begun;
        return { transport, store, c: new StorageControl(store) };
    }

    it('sends each action as a request and asks for the status again after it', async () => {
        const { transport, store, c } = await opened('plaintext');
        const before = transport.calls('storage', 'status').length;
        const done = c.requestEncrypt();
        expect(transport.calls('storage', 'request_encrypt')[0]![1]).toBeTypeOf('number');
        expect(c.busy).toBe(true);
        transport.answer('storage', 'request_encrypt', null);
        await flush();
        expect(transport.calls('storage', 'status')).toHaveLength(before + 1);
        transport.answer('storage', 'status', 'pending-encrypt');
        await done;
        // Asked for from inside a running app, it is for the next start: the
        // gate stays up only at startup.
        expect(store.state.storageStatus).toBe('pending-encrypt');
        expect(store.state.storageBlocked).toBe(false);
        expect(c.busy).toBe(false);
    });

    it('puts a refused action in `error`, and follows <MigrateProgress>', async () => {
        const { transport, c } = await opened('plaintext');
        const done = c.requestDecrypt();
        transport.fail('storage', 'request_decrypt', 'storage is not unlocked');
        await done;
        expect([c.busy, c.error]).toEqual([false, 'storage is not unlocked']);
        transport.event('storage', 'MigrateProgress', { done: 2, total: 5 });
        expect([c.progressDone, c.progressTotal]).toEqual([2, 5]);
    });

    it('unlocks, encrypts and decrypts with the arguments StorageController sends', async () => {
        const { transport, c } = await opened('locked');
        void c.unlock('hunter2');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ passphrase: 'hunter2' });
        transport.answer('storage', 'unlock', null);
        await flush();
        transport.answer('storage', 'status', 'pending-encrypt');
        await flush();
        void c.encrypt('new one');
        expect(transport.calls('storage', 'encrypt')[0]![0]).toEqual({ passphrase: 'new one' });
        transport.answer('storage', 'encrypt', null);
        await flush();
        transport.answer('storage', 'status', 'pending-decrypt');
        await flush();
        void c.decrypt();
        expect(transport.calls('storage', 'decrypt')[0]![0]).toEqual({});
        void c.cancelPending();
    });

    it('re-asks the status on <Unlocked> and <MigrationComplete>', async () => {
        const { transport } = await opened('locked');
        const n = transport.calls('storage', 'status').length;
        transport.event('storage', 'Unlocked', {});
        transport.event('storage', 'MigrationComplete', {});
        expect(transport.calls('storage', 'status')).toHaveLength(n + 2);
    });
});

/*
 * "Unlock with this device": the Android shell keeps the key and sends it
 * itself, so the page only asks for an action and reads the slots.
 */
describe('StorageControl, unlock with this device', () => {
    afterEach(() => delete androidCallbacks().__anotherDeviceUnlock);

    function shell(saved: boolean): DeviceUnlockShell & { actions: string[]; saved: boolean } {
        const s = {
            actions: [] as string[],
            saved,
            deviceUnlockSaved: () => s.saved,
            deviceUnlock: (action: 'on' | 'off' | 'open') => void s.actions.push(action),
        };
        return s;
    }

    async function opened(status: string, device: DeviceUnlockShell | null) {
        const { transport, store } = await setup();
        void store.begin();
        transport.answer('storage', 'status', status);
        await flush();
        return { transport, store, c: new StorageControl(store, device) };
    }

    const reply = (error = '') => androidCallbacks().__anotherDeviceUnlock!(error);

    it('is there only in the Android app', () => {
        expect(deviceUnlockShell(null)).toBeNull();
        const s = fakeAndroidShell();
        expect(deviceUnlockShell(s)).toBe(s);
    });

    it('opens a locked store with the device key once, marked trying from the start', async () => {
        const s = shell(true);
        const { transport, store, c } = await opened('locked', s);
        const done = c.unlockWithDevice();
        expect(c.deviceTrying).toBe(true);
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await flush();
        expect(s.actions).toEqual(['open']);
        // the key never crosses the page: no storage unlock from here
        expect(transport.calls('storage', 'unlock')).toHaveLength(0);
        reply();
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        // open: the gate comes down (the rest of the load waits on requests nobody answers here)
        expect(store.state.storageBlocked).toBe(false);
        void done;
        expect(await c.unlockWithDevice()).toBe(false);
        expect(s.actions).toEqual(['open']);
    });

    it('leaves the passphrase to the gate, with a reason, when the key does not open it', async () => {
        const s = shell(true);
        const { transport, c } = await opened('locked', s);
        const done = c.unlockWithDevice();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await flush();
        reply('incorrect key');
        expect(await done).toBe(false);
        expect([c.deviceTrying, c.error]).toEqual([false, 'This device could not open the store. Enter your passphrase.']);
    });

    it('does not try without a kept key, or without the store\'s device slot', async () => {
        const none = await opened('locked', shell(false));
        expect(await none.c.unlockWithDevice()).toBe(false);
        expect(none.transport.calls('storage', 'info')).toHaveLength(0);

        // a key left from a store since decrypted and encrypted again
        const s = shell(true);
        const stale = await opened('locked', s);
        const done = stale.c.unlockWithDevice();
        stale.transport.answer('storage', 'info', { slots: ['passphrase'] });
        expect(await done).toBe(false);
        expect(s.actions).toEqual([]);
        expect(stale.c.error).toBe('');

        const desktop = await opened('locked', null);
        expect(await desktop.c.unlockWithDevice()).toBe(false);
        expect(desktop.c.deviceAvailable).toBe(false);
    });

    it('turns the device slot on and off through the shell, and reads it back', async () => {
        const s = shell(false);
        const { transport, c } = await opened('unlocked', s);
        expect(c.deviceAvailable).toBe(true);
        expect(c.deviceOn).toBe(false);
        const on = c.setDeviceUnlock(true);
        expect(s.actions).toEqual(['on']);
        expect(c.busy).toBe(true);
        s.saved = true;
        reply();
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await on;
        expect([c.busy, c.deviceOn]).toEqual([false, true]);

        const off = c.setDeviceUnlock(false);
        expect(s.actions).toEqual(['on', 'off']);
        reply('storage is not unlocked');
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await off;
        expect([c.error, c.deviceOn]).toEqual(['storage is not unlocked', true]);
    });
});

/*
 * The split vault on Android (the design of 2026-10-20): the shell's
 * presence key behind BiometricPrompt opens the messages (`open-main`) and
 * splits a store from before (`split`, `deviceUnlockSplit`); the page sets
 * the prompt's words first, in its own language. An older shell lacks the
 * new methods and is left to behave as before.
 */
describe('StorageControl, the presence key through the Android shell', () => {
    afterEach(() => delete androidCallbacks().__anotherDeviceUnlock);

    function tiers(hardware = true) {
        const s = {
            actions: [] as string[],
            deviceUnlockSaved: () => true,
            deviceUnlock: (action: string) => void s.actions.push(action),
            deviceUnlockSplit: (passphrase: string) => void s.actions.push(`split:${passphrase}`),
            deviceUnlockPrompt: (title: string, subtitle: string) => void s.actions.push(`prompt:${title}|${subtitle}`),
            deviceUnlockHardware: () => hardware,
        };
        return s;
    }

    async function opened(status: string, device: DeviceUnlockShell | null) {
        const { transport, store } = await setup();
        void store.begin();
        transport.answer('storage', 'status', status);
        await flush();
        return { transport, store, c: new StorageControl(store, device) };
    }

    const reply = (error = '') => androidCallbacks().__anotherDeviceUnlock!(error);
    const PROMPT = 'prompt:Unlock another.im|Your messages open only with your fingerprint, face or screen lock.';

    it('opens the messages from call with open-main, the prompt’s words set first', async () => {
        const s = tiers();
        const { transport, store, c } = await opened('call', s);
        expect(store.state.storageBlocked).toBe(true);
        expect(c.deviceTiers).toBe(true);
        const done = c.unlockMainWithDevice();
        expect(c.mainTrying).toBe(true);
        expect(s.actions).toEqual([PROMPT, 'open-main']);
        // The keys never cross the page.
        expect(transport.calls('storage', 'unlock')).toHaveLength(0);
        reply();
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(store.state.storageBlocked).toBe(false);
        void done;
    });

    it('a cancel leaves the gate without a word; a failure asks for the recovery key', async () => {
        const s = tiers();
        const { store, c } = await opened('call', s);
        const first = c.unlockMainWithDevice();
        reply('cancelled');
        expect(await first).toBe(false);
        expect([c.mainTrying, c.mainError, store.state.storageBlocked]).toEqual([false, '', true]);
        const second = c.unlockMainWithDevice();
        reply('KeyPermanentlyInvalidatedException');
        expect(await second).toBe(false);
        expect(c.mainError).toContain('Enter your recovery key');
    });

    it('holds an unsplit store behind the gate through open, splits it with the prompt, then lets go', async () => {
        const s = tiers();
        const { transport, store, c } = await opened('locked', s);
        const open = c.unlockWithDevice();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: false });
        await flush();
        expect(c.tierStep).toBe('migrate');
        expect(s.actions).toEqual(['open']);
        reply();
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await open;
        // Open, and still behind the gate.
        expect(store.state.storageBlocked).toBe(true);

        const split = c.splitWithDevice('');
        expect(s.actions).toEqual(['open', PROMPT, 'split']);
        reply();
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        expect(await split).toBe(true);
        expect(c.tierStep).toBe('');
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(store.state.storageBlocked).toBe(false);
    });

    it('splits with the passphrase through deviceUnlockSplit, and a store split without it asks for it once', async () => {
        const s = tiers();
        const { transport, c } = await opened('unlocked', s);
        c.hold();
        const split = c.splitWithDevice('ABCDE-FGHJK');
        expect(s.actions).toEqual([PROMPT, 'split:ABCDE-FGHJK']);
        reply();
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        await split;
        expect([c.tierStep, c.phraseMissing]).toEqual(['phrase', true]);
        // Later: the gate goes, Preferences keeps the reminder.
        c.recoveryLater();
        expect(c.tierStep).toBe('');
        expect(c.phraseMissing).toBe(true);
    });

    it('says whether hardware holds the key, and leaves an older shell as it was', async () => {
        expect((await opened('call', tiers(true))).c.deviceHardware).toBe(true);
        expect((await opened('call', tiers(false))).c.deviceHardware).toBe(false);
        const old = { deviceUnlockSaved: () => true, deviceUnlock: () => undefined };
        const o = await opened('locked', old);
        expect([o.c.deviceTiers, o.c.deviceHardware]).toEqual([false, null]);
        expect(await o.c.unlockMainWithDevice()).toBe(false);
        expect(await o.c.splitWithDevice('x')).toBe(false);
        // No hold for a store an older shell opens: it opens as before.
        const open = o.c.unlockWithDevice();
        o.transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await flush();
        expect(o.c.tierStep).toBe('');
        void open;
    });

    it('turning the device key on sets the prompt’s words first: on a split store the shell prompts for the presence key too', async () => {
        const s = tiers();
        const { c } = await opened('unlocked', s);
        void c.setDeviceUnlock(true);
        expect(s.actions).toEqual([PROMPT, 'on']);
    });
});
