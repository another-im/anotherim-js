import { describe, expect, it } from 'vitest';
import { DesktopKey, desktopKey, healAfterRecovery } from '../src/state/desktop-key.js';
import { storageControl } from '../src/state/storage.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * The desktop's two keys (the split-vault design, 2026-10-20): K1, the
 * device key, opens accounts.db at start without anybody (`call`); K2, the
 * presence key, behind Touch ID or Windows Hello, opens the messages. The
 * shell's commands are a fake here: each answer by name, an Error thrown.
 */

const K1 = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
const K2 = btoa(String.fromCharCode(...new Uint8Array(32).fill(2)));
/** K2 as the shell answers it: with whether a prompt stood in front of it. */
const PROMPTED = { key: K2, prompted: true };

type Answer = unknown | Error | ((args: Record<string, unknown> | undefined) => unknown);

function shell(answers: Record<string, Answer>) {
    const asked: Array<[string, Record<string, unknown> | undefined]> = [];
    const load = async () =>
        (async (cmd: string, args?: Record<string, unknown>) => {
            asked.push([cmd, args]);
            const a = answers[cmd];
            if (a instanceof Error) throw a;
            return typeof a === 'function' ? (a as (x: unknown) => unknown)(args) : (a ?? null);
        }) as never;
    return { asked, load };
}

/** Let the page's promises run until `ok`, or fail saying what was waited for. */
async function until(ok: () => boolean, what: string) {
    for (let i = 0; i < 50; i++) {
        if (ok()) return;
        await flush();
    }
    throw new Error(`never: ${what}`);
}

/** Status requests already answered, per transport. */
const answeredStatus = new WeakMap<FakeTransport, Set<number>>();

/** Answer the newest `storage status` once the page has asked it (again). */
async function status(transport: FakeTransport, value: string) {
    const seen = answeredStatus.get(transport) ?? new Set<number>();
    answeredStatus.set(transport, seen);
    const newest = () => transport.calls('storage', 'status').at(-1)?.[1];
    await until(() => newest() !== undefined && !seen.has(newest()!), 'storage status asked');
    seen.add(newest()!);
    transport.answer('storage', 'status', value);
    await flush();
}

async function lockedStore() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    await status(transport, 'locked');
    return { transport, store };
}

const SPLIT = { slots: ['passphrase', 'device'], split: true, tier: 'none', mainSlots: ['passphrase', 'device'], mainHardware: [] };

describe('the desktop’s presence key', () => {
    it('opens the call tier with K1 at start, then the messages with K2 after the prompt', async () => {
        const { transport, store } = await lockedStore();
        const { asked, load } = shell({ device_key_read: K1, presence_key_read: PROMPTED });
        const dk = desktopKey(store, load);
        const start = dk.unlockOnce();
        await until(() => transport.calls('storage', 'info').length > 0, 'storage info');
        transport.answer('storage', 'info', SPLIT);
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ key: K1 });
        transport.answer('storage', 'unlock', null);
        await status(transport, 'call');
        expect(await start).toBe(true);
        // Open for calls, the chats still behind the gate.
        expect(store.state.storageStatus).toBe('call');
        expect(store.state.storageBlocked).toBe(true);
        // A split store is not probed for a migration.
        expect(asked.map(([c]) => c)).toEqual(['device_key_read']);

        const main = dk.unlockMainOnce('Unlock another.im');
        expect(dk.mainTrying).toBe(true);
        await until(() => transport.calls('storage', 'unlock').length > 1, 'the main unlock');
        expect(asked.at(-1)).toEqual(['presence_key_read', { reason: 'Unlock another.im' }]);
        // From `call`, the main tier's secret alone.
        expect(transport.calls('storage', 'unlock')[1]![0]).toEqual({ mainKey: K2 });
        transport.answer('storage', 'unlock', null);
        await status(transport, 'unlocked');
        // Open: the gate comes down (the rest of the load waits on requests nobody answers here).
        expect(dk.mainError).toBe('');
        expect(store.state.storageBlocked).toBe(false);
        void main;
    });

    it('on Windows a plain presence key is moved under Hello once Hello is set up, dropped only after the store took the new one', async () => {
        const NEW = btoa(String.fromCharCode(...new Uint8Array(32).fill(3)));
        for (const takes of [true, false]) {
            const { transport, store } = await lockedStore();
            void store.recheckStorage();
            await status(transport, 'call');
            const { asked, load } = shell({
                device_key_read: K1,
                presence_key_read: { key: K2, prompted: false },
                presence_key_probe: { available: true, hardware: false, kind: 'secret-service', movable: true },
                presence_key_create: { key: NEW, prompted: true },
            });
            const dk = new DesktopKey(store, load, 'windows');
            const main = dk.unlockMainOnce('Unlock another.im');
            await until(() => transport.calls('storage', 'unlock').length > 0, 'the main unlock');
            expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ mainKey: K2 });
            transport.answer('storage', 'unlock', null);
            await status(transport, 'unlocked');
            void main;
            await until(() => transport.calls('storage', 'set_device_key').length > 0, 'set_device_key');
            expect(asked.find(([c]) => c === 'presence_key_create')).toEqual(['presence_key_create', { reason: 'Protect your messages', replace: true, moving: true }]);
            expect(transport.calls('storage', 'set_device_key')[0]![0]).toEqual({ key: K1, mainKey: NEW });
            if (takes) {
                transport.answer('storage', 'set_device_key', null);
                await until(() => asked.some(([c]) => c === 'presence_key_moved'), 'presence_key_moved');
                expect(asked.find(([c]) => c === 'presence_key_moved')).toEqual(['presence_key_moved', { key: NEW }]);
            } else {
                transport.fail('storage', 'set_device_key', 'refused');
                for (let i = 0; i < 10; i++) await flush();
                // The plain key stays the one read: nothing dropped.
                expect(asked.some(([c]) => c === 'presence_key_moved')).toBe(false);
            }
            // Once a run.
            expect(await dk.moveUnderHello()).toBe(false);
        }
    });

    it('a presence key that is not movable, or not on Windows, is left where it is', async () => {
        const { store } = await lockedStore();
        const plain = shell({ presence_key_probe: { available: true, hardware: false, kind: 'secret-service' } });
        expect(await new DesktopKey(store, plain.load, 'windows').moveUnderHello()).toBe(false);
        expect(plain.asked.map(([c]) => c)).toEqual(['presence_key_probe']);
        const mac = shell({ presence_key_probe: { available: true, hardware: false, kind: 'secret-service', movable: true } });
        expect(await new DesktopKey(store, mac.load, 'macos').moveUnderHello()).toBe(false);
        expect(mac.asked).toEqual([]);
    });

    it('a cancelled prompt leaves the store in call and the gate up, without a word', async () => {
        const { transport, store } = await lockedStore();
        const dk = desktopKey(store, shell({ presence_key_read: new Error('cancelled') }).load);
        void store.recheckStorage();
        await status(transport, 'call');
        expect(await dk.unlockMainOnce('Unlock another.im')).toBe(false);
        expect(dk.mainError).toBe('');
        expect(transport.calls('storage', 'unlock')).toHaveLength(0);
        expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['call', true]);
    });

    it('a key that is gone, or one the store refuses, says so; the passphrase only where it opens the messages', async () => {
        const gone = await lockedStore();
        const none = desktopKey(gone.store, shell({ presence_key_read: null }).load);
        expect(await none.unlockMainOnce('r')).toBe(false);
        expect(none.mainError).toContain('no longer has the key');

        const refused = await lockedStore();
        void refused.store.recheckStorage();
        await status(refused.transport, 'call');
        const dk = desktopKey(refused.store, shell({ presence_key_read: PROMPTED }).load);
        const done = dk.unlockMainOnce('r');
        await until(() => refused.transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        refused.transport.fail('storage', 'unlock', 'incorrect key');
        expect(await done).toBe(false);
        // A store encrypted by default has no passphrase to send them to.
        expect(dk.mainError).toBe('This device could not open your messages. Try again.');
        expect(refused.store.state.storageBlocked).toBe(true);
    });

    it('a platform that cannot ask now is "try again", never a lost key; the gate’s own prompt refused behind the lock is held, not failed', async () => {
        // Windows Hello over a remote session, a TPM lockout, Touch ID locked out.
        const down = await lockedStore();
        void down.store.recheckStorage();
        await status(down.transport, 'call');
        const dk = desktopKey(down.store, shell({ presence_key_read: new Error('no presence key here: the security device is locked') }).load);
        expect(await dk.unlockMainOnce('r')).toBe(false);
        expect(dk.mainFailure).toBe('unavailable');
        expect(dk.mainError).toBe('This device cannot open your messages right now. Try again in a moment.');
        expect(dk.mainHeld).toBe(false);

        // Win+L as the gate drew: the shell refuses the gate's own prompt.
        const locked = await lockedStore();
        void locked.store.recheckStorage();
        await status(locked.transport, 'call');
        const { asked, load } = shell({ presence_key_read: new Error('screen-locked') });
        const held = desktopKey(locked.store, load);
        expect(await held.unlockMainOnce('r', true)).toBe(false);
        expect(asked.at(-1)).toEqual(['presence_key_read', { reason: 'r', auto: true }]);
        expect([held.mainFailure, held.mainError, held.mainHeld]).toEqual(['', '', true]);
    });

    it('from a store still locked, K1 and K2 go in one request', async () => {
        const { transport, store } = await lockedStore();
        const dk = desktopKey(store, shell({ device_key_read: K1, presence_key_read: PROMPTED }).load);
        const done = dk.unlockMainOnce('r');
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ key: K1, mainKey: K2 });
        transport.answer('storage', 'unlock', null);
        await status(transport, 'unlocked');
        expect(store.state.storageBlocked).toBe(false);
        void done;
    });

    it('splits a store from before the split after presence_key_create, holding the gate until it is split', async () => {
        const { transport, store } = await lockedStore();
        const { asked, load } = shell({
            device_key_read: K1,
            presence_key_probe: { available: true, hardware: true, kind: 'secure-enclave' },
            presence_key_create: PROMPTED,
        });
        const dk = desktopKey(store, load);
        const control = storageControl(store);
        const start = dk.unlockOnce();
        await until(() => transport.calls('storage', 'info').length > 0, 'storage info');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: false });
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(control.tierStep).toBe('migrate');
        transport.answer('storage', 'unlock', null);
        await status(transport, 'unlocked');
        expect(await start).toBe(true);
        // Open, but held behind the gate: no chat before the split.
        expect([store.state.storageStatus, store.state.storageBlocked]).toEqual(['unlocked', true]);

        const split = dk.migrate('Protect your messages');
        await until(() => transport.calls('storage', 'split').length > 0, 'storage split');
        // The probe is asked again after the key is made (the review of
        // 2026-10-20, finding 10): the kind kept is what counts.
        expect(asked.map(([c]) => c)).toEqual(['device_key_read', 'presence_key_probe', 'presence_key_create', 'presence_key_probe']);
        expect(asked[2]![1]).toEqual({ reason: 'Protect your messages' });
        expect(transport.calls('storage', 'split')[0]![0]).toEqual({ mainKey: K2 });
        expect(dk.migrating).toBe(true);
        transport.answer('storage', 'split', null);
        await until(() => transport.calls('storage', 'info').length > 1, 'storage info after the split');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        // Split by the presence key alone: no recovery key is asked for any
        // more (the user, 2026-10-25), the gate lets go at once.
        await status(transport, 'unlocked');
        expect(await split).toBe(true);
        expect(control.mainPassphraseMissing).toBe(true);
        expect(control.tierStep).toBe('');
        expect(store.state.storageBlocked).toBe(false);
        expect(transport.calls('storage', 'set_passphrase')).toHaveLength(0);
    });

    it('a presence key that cannot be made lets the person in on the store as it was', async () => {
        const { transport, store } = await lockedStore();
        const control = storageControl(store);
        control.hold();
        void store.recheckStorage();
        await status(transport, 'unlocked');
        expect(store.state.storageBlocked).toBe(true);
        const dk = desktopKey(store, shell({ presence_key_create: new Error('the presence key failed: no keychain') }).load);
        expect(await dk.migrate('r')).toBe(false);
        expect(transport.calls('storage', 'split')).toHaveLength(0);
        await status(transport, 'unlocked');
        expect(store.state.storageBlocked).toBe(false);

        // A cancel keeps the hold, for Unlock to ask again.
        const again = await lockedStore();
        const c2 = storageControl(again.store);
        c2.hold();
        const dk2 = desktopKey(again.store, shell({ presence_key_create: new Error('cancelled') }).load);
        expect(await dk2.migrate('r')).toBe(false);
        expect(c2.tierStep).toBe('migrate');
    });

    it('probes once, and reads anything but the three fields as no presence key', async () => {
        const { store } = await lockedStore();
        const { asked, load } = shell({ presence_key_probe: { available: true, hardware: false, kind: 'secret-service' } });
        const dk = new DesktopKey(store, load);
        expect(dk.presence).toBeNull();
        expect(await dk.probePresence()).toEqual({ available: true, hardware: false, kind: 'secret-service' });
        await dk.probePresence();
        expect(asked).toHaveLength(1);

        const odd = new DesktopKey(store, shell({ presence_key_probe: { available: 'yes', kind: 'tpm' } }).load);
        expect(await odd.probePresence()).toEqual({ available: false, hardware: false, kind: 'none' });
        const broken = new DesktopKey(store, shell({ presence_key_probe: new Error('command not allowed') }).load);
        expect(await broken.probePresence()).toEqual({ available: false, hardware: false, kind: 'none' });
        const browser = new DesktopKey(store, null);
        expect(await browser.probePresence()).toEqual({ available: false, hardware: false, kind: 'none' });
        expect(browser.present).toBe(false);
        expect(await browser.unlockMainOnce('r')).toBe(false);
    });
});

/*
 * The review of 2026-10-20: an older libtacky is not split; the passphrase
 * makes the presence key again; a cancel is the exact word.
 */
describe('the desktop’s presence key, after the review', () => {
    it('an older libtacky, whose storage info says nothing of split, is opened as before and never held', async () => {
        const { transport, store } = await lockedStore();
        const { asked, load } = shell({ device_key_read: K1, presence_key_probe: { available: true, hardware: true, kind: 'secure-enclave' } });
        const dk = desktopKey(store, load);
        const control = storageControl(store);
        const start = dk.unlockOnce();
        await until(() => transport.calls('storage', 'info').length > 0, 'storage info');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'] });
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(control.splitKnown).toBe(false);
        expect(control.tierStep).toBe('');
        expect(asked.map(([c]) => c)).toEqual(['device_key_read']);
        transport.answer('storage', 'unlock', null);
        await status(transport, 'unlocked');
        // Open at once (the rest of the load waits on requests nobody answers here).
        expect(store.state.storageBlocked).toBe(false);
        void start;
    });

    it('a failure whose words merely contain "cancel" is a failure, said (one of the platform: try again, or the passphrase)', async () => {
        const { transport, store } = await lockedStore();
        void store.recheckStorage();
        await status(transport, 'call');
        const control = storageControl(store);
        const read = control.readSlots();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        await read;
        const dk = desktopKey(store, shell({ presence_key_read: new Error('the presence key failed: the operation was cancelled by the system') }).load);
        expect(await dk.unlockMainOnce('r')).toBe(false);
        expect(dk.mainFailure).toBe('unavailable');
        expect(dk.mainError).toContain('Enter your passphrase');
    });

    it('does not send the person to a passphrase that does not open the messages', async () => {
        const { transport, store } = await lockedStore();
        const control = storageControl(store);
        const read = control.readSlots();
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        await read;
        expect(control.mainPassphraseMissing).toBe(true);
        const gone = desktopKey(store, shell({ presence_key_read: null }).load);
        expect(await gone.unlockMainOnce('r')).toBe(false);
        expect(gone.mainError).toBe('This device no longer has the key that opens your messages.');
    });

    it('the passphrase on a split store makes the presence key again, beside this device’s key', async () => {
        const { transport, store } = await lockedStore();
        const { asked, load } = shell({
            device_key_read: K1,
            presence_key_probe: { available: true, hardware: true, kind: 'windows-hello' },
            presence_key_create: PROMPTED,
        });
        desktopKey(store, load);
        const healed = healAfterRecovery(store);
        await until(() => transport.calls('storage', 'info').length > 0, 'storage info');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        await until(() => transport.calls('storage', 'set_device_key').length > 0, 'set_device_key');
        expect(transport.calls('storage', 'set_device_key')[0]![0]).toEqual({ key: K1, mainKey: K2 });
        expect(asked.map(([c]) => c)).toEqual(['presence_key_probe', 'device_key_read', 'presence_key_create', 'presence_key_probe']);
        // The old one was gone or refused: a new one in its place, which the
        // shell makes only when told it replaces (the audit of 2026-10-26, finding 1).
        expect(asked[2]![1]).toEqual({ reason: 'Protect your messages', replace: true });
        transport.answer('storage', 'set_device_key', null);
        expect(await healed).toBe(true);
    });

    it('makes nothing again without this device’s slot, without a presence key here, or when the shell fails, and never throws', async () => {
        const none = await lockedStore();
        const a = shell({ device_key_read: K1, presence_key_probe: { available: true, hardware: true, kind: 'secure-enclave' } });
        desktopKey(none.store, a.load);
        const h1 = healAfterRecovery(none.store);
        await until(() => none.transport.calls('storage', 'info').length > 0, 'storage info');
        none.transport.answer('storage', 'info', { slots: ['passphrase'], split: true, mainSlots: ['passphrase'] });
        expect(await h1).toBe(false);
        expect(a.asked).toEqual([]);

        const failing = await lockedStore();
        const b = shell({
            device_key_read: K1,
            presence_key_probe: { available: true, hardware: true, kind: 'secure-enclave' },
            presence_key_create: new Error('the presence key failed: no keychain'),
        });
        desktopKey(failing.store, b.load);
        const h2 = healAfterRecovery(failing.store);
        await until(() => failing.transport.calls('storage', 'info').length > 0, 'storage info');
        failing.transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        expect(await h2).toBe(false);
        expect(failing.transport.calls('storage', 'set_device_key')).toHaveLength(0);
    });

    it('asks the probe again after a key is made, so a Mac that fell back says so', async () => {
        const { store } = await lockedStore();
        let kind = 'secure-enclave';
        const { load } = shell({
            presence_key_probe: () => ({ available: true, hardware: kind === 'secure-enclave', kind }),
            presence_key_create: () => ((kind = 'keychain-acl'), PROMPTED),
        });
        const dk = desktopKey(store, load);
        expect((await dk.probePresence()).kind).toBe('secure-enclave');
        expect(await dk.createPresence('r')).toEqual(PROMPTED);
        await until(() => dk.presence?.kind === 'keychain-acl', 'the probe asked again');
        expect(dk.presence).toEqual({ available: true, hardware: false, kind: 'keychain-acl' });
    });
});

describe('DesktopKey.confirmPresence', () => {
    function shell(read: unknown, kind = 'secure-enclave', hardware = true) {
        const asked: string[] = [];
        const load = async () =>
            (async (cmd: string) => {
                asked.push(cmd);
                if (cmd === 'presence_key_probe') return { available: kind !== 'none', hardware, kind };
                if (read instanceof Error) throw read;
                return read;
            }) as never;
        return { asked, load };
    }
    const store = {} as Store;

    it('puts the presence key’s prompt up on a Mac and with Windows Hello, and drops the key', async () => {
        const mac = shell({ key: 'k2', prompted: true });
        expect(await new DesktopKey(store, mac.load, 'macos').confirmPresence('Link a device')).toBe('yes');
        expect(mac.asked).toEqual(['presence_key_probe', 'presence_key_read']);
        const hello = shell(new Error('cancelled'), 'windows-hello');
        expect(await new DesktopKey(store, hello.load, 'windows').confirmPresence('Link a device')).toBe('no');
        const broken = shell(new Error('Hello is not available now'), 'windows-hello');
        expect(await new DesktopKey(store, broken.load, 'windows').confirmPresence('Link a device')).toBe('error');
    });

    it('is a yes with nothing to ask: Linux, a Windows without Hello, no presence key, a browser', async () => {
        const linux = shell(null, 'secret-service', false);
        expect(await new DesktopKey(store, linux.load, 'linux').confirmPresence('x')).toBe('yes');
        expect(linux.asked).toEqual([]);
        const plain = shell(null, 'secret-service', false);
        expect(await new DesktopKey(store, plain.load, 'windows').confirmPresence('x')).toBe('yes');
        expect(plain.asked).toEqual(['presence_key_probe']);
        const none = shell(null, 'none', false);
        expect(await new DesktopKey(store, none.load, 'macos').confirmPresence('x')).toBe('yes');
        expect(await new DesktopKey(store, null, 'macos').confirmPresence('x')).toBe('yes');
    });
});
