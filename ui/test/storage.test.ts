import { afterEach, describe, expect, it } from 'vitest';
import { StorageControl, deviceUnlockShell, type DeviceUnlockShell } from '../src/state/storage.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { Store, onStoreOpen } from '../src/state/store.js';
import { appLock } from '../src/state/app-lock.js';
import { fakeBackend, flush } from './fake-transport.js';
import { fakeSystem } from './fake-system-lock.js';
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

    it('a cancel leaves the gate without a word; a failure asks for the passphrase where it opens the messages', async () => {
        const s = tiers();
        const { transport, store, c } = await opened('call', s);
        const read = c.readSlots();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        await read;
        const first = c.unlockMainWithDevice();
        reply('cancelled');
        expect(await first).toBe(false);
        expect([c.mainTrying, c.mainError, store.state.storageBlocked]).toEqual([false, '', true]);
        const second = c.unlockMainWithDevice();
        reply('KeyPermanentlyInvalidatedException');
        expect(await second).toBe(false);
        expect(c.mainError).toBe('This device could not open your messages. Enter your passphrase.');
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

    it('splits with the passphrase through deviceUnlockSplit, and a store split without it lets the gate go at once', async () => {
        const s = tiers();
        const { transport, c } = await opened('unlocked', s);
        c.hold();
        const split = c.splitWithDevice('ABCDE-FGHJK');
        expect(s.actions).toEqual([PROMPT, 'split:ABCDE-FGHJK']);
        reply();
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        await split;
        // No recovery key is asked for (the user, 2026-10-25).
        expect([c.tierStep, c.mainPassphraseMissing]).toEqual(['', true]);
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

/*
 * The review of 2026-10-20 over the Android half: the start asks once with
 * the app lock on (libtacky's <Unlocked> comes before the bridge answers);
 * a shell that shows no prompt is no yes; nothing prompts, holds or splits
 * over the lock screen; an older libtacky is not split; the passphrase
 * makes the presence key again; Off is refused while it is the only way in;
 * hardware is asked once; a cancel is the exact word.
 */
describe('StorageControl, the Android half after the review', () => {
    afterEach(() => delete androidCallbacks().__anotherDeviceUnlock);

    function tiers(over: { hardware?: boolean; locked?: boolean; saved?: boolean } = {}) {
        const s = {
            actions: [] as string[],
            hardwareAsked: 0,
            locked: over.locked ?? false,
            deviceUnlockSaved: () => over.saved ?? true,
            deviceUnlock: (action: string) => void s.actions.push(action),
            deviceUnlockSplit: (passphrase: string) => void s.actions.push(`split:${passphrase}`),
            deviceUnlockPrompt: () => void s.actions.push('prompt'),
            deviceUnlockHardware: () => (s.hardwareAsked++, over.hardware ?? true),
            deviceLocked: () => s.locked,
        };
        return s;
    }

    async function opened(status: string, device: DeviceUnlockShell) {
        const { transport, store } = await setup();
        void store.begin();
        transport.answer('storage', 'status', status);
        await flush();
        return { transport, store, c: new StorageControl(store, device) };
    }

    const reply = (error = '') => androidCallbacks().__anotherDeviceUnlock!(error);

    async function info(transport: Awaited<ReturnType<typeof setup>>['transport'], c: StorageControl, value: Record<string, unknown>) {
        const read = c.readSlots();
        transport.answer('storage', 'info', value as never);
        await read;
    }

    async function openMainAtStart(hardware: boolean) {
        const off = onStoreOpen((st) => void appLock(st).refresh());
        try {
            const s = tiers({ hardware });
            const { transport, store, c } = await opened('call', s);
            const system = fakeSystem();
            const lock = appLock(store, system);
            const done = c.unlockMainWithDevice();
            expect(s.actions).toEqual(['prompt', 'open-main']);
            // The shell sent the unlock: libtacky's <Unlocked> and the store
            // opening, the app lock reading its switch -- before the bridge answers.
            transport.event('storage', 'Unlocked', { tier: 'main' });
            await flush();
            transport.answer('storage', 'status', 'unlocked');
            await flush();
            for (const [args, token] of transport.calls('setting', 'get')) {
                transport.deliver(['result', token!, String(args.key) === 'app_lock_system' ? '1' : '']);
            }
            for (let i = 0; i < 10 && !lock.known; i++) await flush();
            expect(lock.known).toBe(true);
            const before = lock.locked;
            reply();
            await flush();
            transport.answer('storage', 'status', 'unlocked');
            expect(await done).toBe(true);
            return { before, lock, system };
        } finally {
            off();
        }
    }

    it('open-main at start: the app lock never goes down and never asks', async () => {
        const { before, lock, system } = await openMainAtStart(true);
        expect([before, lock.locked]).toEqual([false, false]);
        expect(system.asked).toEqual([]);
    });

    it('a shell that shows no prompt for the key (no secure lock screen) is no yes: the app lock stands', async () => {
        const { lock } = await openMainAtStart(false);
        expect(lock.locked).toBe(true);
    });

    it('does not hold an unsplit store it opens over the lock screen, nor one an older libtacky opens', async () => {
        const locked = tiers({ locked: true });
        const a = await opened('locked', locked);
        const openA = a.c.unlockWithDevice();
        a.transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: false });
        await flush();
        expect(a.c.overLockScreen).toBe(true);
        expect(a.c.tierStep).toBe('');
        expect(locked.actions).toEqual(['open']);
        void openA;

        const older = tiers();
        const b = await opened('locked', older);
        const openB = b.c.unlockWithDevice();
        b.transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await flush();
        expect([b.c.splitKnown, b.c.tierStep]).toEqual([false, '']);
        void openB;
    });

    it('a shell without deviceLocked is taken at the word of __anotherOverLockScreen until the page is hidden', async () => {
        const s = { deviceUnlockSaved: () => true, deviceUnlock: () => undefined, deviceUnlockSplit: () => undefined, deviceUnlockPrompt: () => undefined };
        const { c } = await opened('call', s);
        expect(c.overLockScreen).toBe(false);
        c.noteOverLockScreen();
        expect(c.overLockScreen).toBe(true);
        c.pageHidden();
        expect(c.overLockScreen).toBe(false);
    });

    it('the passphrase on a split store makes the presence key again with on, one prompt', async () => {
        const s = tiers();
        const { transport, c } = await opened('unlocked', s);
        const healed = c.healDevice();
        expect(s.actions).toEqual(['prompt', 'on']);
        reply();
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        expect(await healed).toBe(true);
        // Nothing kept by the shell, or the phone locked: nothing tried.
        expect(await (await opened('unlocked', tiers({ saved: false }))).c.healDevice()).toBe(false);
        expect(await (await opened('unlocked', tiers({ locked: true }))).c.healDevice()).toBe(false);
        // A failure is logged, never thrown.
        const f = tiers();
        const failing = (await opened('unlocked', f)).c.healDevice();
        reply('error:KeyStoreException');
        expect(await failing).toBe(false);
    });

    it('refuses Off while this device is the only way into the messages', async () => {
        const s = tiers();
        const { transport, c } = await opened('unlocked', s);
        await info(transport, c, { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        expect(c.mainPassphraseMissing).toBe(true);
        await c.setDeviceUnlock(false);
        expect(s.actions).toEqual([]);
    });

    it('asks the shell about hardware once, and again after on and split', async () => {
        const s = tiers();
        const { transport, c } = await opened('unlocked', s);
        expect([c.deviceHardware, c.deviceHardware, c.deviceHardware]).toEqual([true, true, true]);
        expect(s.hardwareAsked).toBe(1);
        const on = c.setDeviceUnlock(true);
        reply();
        await flush();
        transport.answer('storage', 'status', 'unlocked');
        await flush();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        await on;
        void c.deviceHardware;
        expect(s.hardwareAsked).toBe(2);
    });

    it('takes only the exact word for a cancel', async () => {
        const s = tiers();
        const { c } = await opened('call', s);
        const first = c.unlockMainWithDevice();
        reply('error:the prompt was cancelled by the system');
        expect(await first).toBe(false);
        expect(c.mainFailure).toBe('failed');
        const second = c.unlockMainWithDevice();
        reply('cancelled');
        expect(await second).toBe(false);
        expect(c.mainFailure).toBe('');
    });

    it('a cancelled split keeps the hold for Unlock to ask again; a failed one lets the person in', async () => {
        const s = tiers();
        const { c } = await opened('unlocked', s);
        c.hold();
        const cancelledSplit = c.splitWithDevice('');
        reply('cancelled');
        expect(await cancelledSplit).toBe(false);
        expect(c.tierStep).toBe('migrate');
        const failedSplit = c.splitWithDevice('');
        reply('error:unknown method');
        expect(await failedSplit).toBe(false);
        expect(c.tierStep).toBe('');
    });
});
