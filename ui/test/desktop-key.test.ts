import { describe, expect, it } from 'vitest';
import { DesktopKey, desktopKey } from '../src/state/desktop-key.js';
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
        const { asked, load } = shell({ device_key_read: K1, presence_key_read: K2 });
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

    it('a key that is gone, or one the store refuses, sends the person to the recovery key', async () => {
        const gone = await lockedStore();
        const none = desktopKey(gone.store, shell({ presence_key_read: null }).load);
        expect(await none.unlockMainOnce('r')).toBe(false);
        expect(none.mainError).toContain('no longer has the key');

        const refused = await lockedStore();
        void refused.store.recheckStorage();
        await status(refused.transport, 'call');
        const dk = desktopKey(refused.store, shell({ presence_key_read: K2 }).load);
        const done = dk.unlockMainOnce('r');
        await until(() => refused.transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        refused.transport.fail('storage', 'unlock', 'incorrect key');
        expect(await done).toBe(false);
        expect(dk.mainError).toContain('Enter your recovery key');
        expect(refused.store.state.storageBlocked).toBe(true);
    });

    it('from a store still locked, K1 and K2 go in one request', async () => {
        const { transport, store } = await lockedStore();
        const dk = desktopKey(store, shell({ device_key_read: K1, presence_key_read: K2 }).load);
        const done = dk.unlockMainOnce('r');
        await until(() => transport.calls('storage', 'unlock').length > 0, 'storage unlock');
        expect(transport.calls('storage', 'unlock')[0]![0]).toEqual({ key: K1, mainKey: K2 });
        transport.answer('storage', 'unlock', null);
        await status(transport, 'unlocked');
        expect(store.state.storageBlocked).toBe(false);
        void done;
    });

    it('splits a store from before the split after presence_key_create, holding the gate until the recovery key is in', async () => {
        const { transport, store } = await lockedStore();
        const { asked, load } = shell({
            device_key_read: K1,
            presence_key_probe: { available: true, hardware: true, kind: 'secure-enclave' },
            presence_key_create: K2,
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
        expect(asked.map(([c]) => c)).toEqual(['device_key_read', 'presence_key_probe', 'presence_key_create']);
        expect(asked.at(-1)![1]).toEqual({ reason: 'Protect your messages' });
        expect(transport.calls('storage', 'split')[0]![0]).toEqual({ mainKey: K2 });
        expect(dk.migrating).toBe(true);
        transport.answer('storage', 'split', null);
        await until(() => transport.calls('storage', 'info').length > 1, 'storage info after the split');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['device'] });
        expect(await split).toBe(true);
        // Split by the presence key alone: the recovery key is asked for once.
        expect(control.tierStep).toBe('phrase');
        expect(control.phraseMissing).toBe(true);
        expect(store.state.storageBlocked).toBe(true);

        const added = control.addRecoveryPhrase('ABCDE-FGHJK');
        expect(transport.calls('storage', 'set_passphrase')[0]![0]).toEqual({ passphrase: 'ABCDE-FGHJK' });
        transport.answer('storage', 'set_passphrase', null);
        await status(transport, 'unlocked');
        await until(() => transport.calls('storage', 'info').length > 2, 'storage info after the phrase');
        transport.answer('storage', 'info', { slots: ['passphrase', 'device'], split: true, mainSlots: ['passphrase', 'device'] });
        await status(transport, 'unlocked');
        expect(await added).toBe(true);
        expect(control.tierStep).toBe('');
        expect(store.state.storageBlocked).toBe(false);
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
