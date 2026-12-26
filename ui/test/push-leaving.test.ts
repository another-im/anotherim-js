import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PushRecord } from '../src/push/keystore.js';
import { AccountsState } from '../src/state/accounts.js';
import { desktopKey } from '../src/state/desktop-key.js';
import { Push, type PushEnv } from '../src/state/push.js';
import { storageControl } from '../src/state/storage.js';
import { fakeIdb } from './views1-cov-idb.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { begunStore, fakeShell, until } from './state-cov-helpers.js';

/*
 * An account that leaves this device, or all of them with the store (Start
 * over): the servers are told while there is a session, and the shell forgets
 * whose its pushes were, so nothing shows a notice for it any more
 * (Leaving.kt, unifiedpush.rs `push_forget`).
 */

const ANN = 'ann@another.im';
const EVE = 'eve@example.org';

const record = (acc: string, node = `node-${acc}`): PushRecord => ({ acc, tag: `t-${acc}`, node, service: 'push.another.im' }) as PushRecord;

function env(records: Map<string, PushRecord>, did: string[]): PushEnv {
    return {
        supported: () => true,
        permission: () => 'granted',
        requestPermission: async () => 'granted',
        registration: async () => null,
        x25519: async () => true,
        keystore: {
            get: async (acc) => records.get(acc),
            put: async (r) => (records.set(r.acc, r), r.acc),
            remove: async (acc) => void records.delete(acc),
            all: async () => [...records.values()],
        },
        enabled: { get: () => true, set: () => undefined },
        shell: {
            subscribe: async () => ({ endpoint: '', p256dh: '', auth: '', envelope_key: '' }),
            map: async (tag, acc) => void did.push(`map ${tag}=${acc}`),
            unsubscribe: async () => void did.push('unsubscribe'),
        },
    };
}

/** What the desktop shell was asked. */
function desktop(did: string[]): void {
    vi.stubGlobal('window', globalThis);
    mockIPC((cmd, args) => {
        did.push(`${cmd} ${(args as { acc?: string }).acc ?? ''}`);
        return null;
    });
}

function noDesktop(): void {
    if ('window' in globalThis) clearMocks();
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.unstubAllGlobals();
}

afterEach(() => {
    noDesktop();
    vi.restoreAllMocks();
});

async function startOver(status: 'locked' | 'call', did: string[], push: boolean) {
    const { transport, store } = await begunStore(status);
    const records = new Map([ANN, EVE].map((a) => [a, record(a)]));
    if (push) store.feature('push', (s) => new Push(s, env(records, did)));
    desktopKey(store, fakeShell({}).load);
    const done = storageControl(store).startOver();
    await until(() => transport.calls('storage', 'destroy').length > 0, 'storage destroy');
    const told = transport.calls('push', 'remove_target').map(([a]) => a);
    transport.answer('storage', 'destroy', null);
    await done;
    await until(() => did.some((x) => /^(storeGone|push_forget)/.test(x)), 'the shell told');
    return { records, told };
}

describe('Start over', () => {
    it("tells the servers before the store goes, forgets every registration, and has the phone's shell forget all of it", async () => {
        const did: string[] = [];
        vi.stubGlobal('AndroidShell', fakeAndroidShell({ storeGone: () => void did.push('storeGone') }));
        const { records, told } = await startOver('call', did, true);
        expect(told).toEqual([ANN, EVE].map((acc) => ({ acc, serviceJid: 'push.another.im', node: `node-${acc}` })));
        expect(records.size).toBe(0);
        expect(did).toEqual([`map t-${ANN}=`, `map t-${EVE}=`, 'unsubscribe', 'storeGone']);
    });

    it('in a browser tells the servers by the records kept, and only then deletes them', async () => {
        const did: string[] = [];
        const { indexedDB: idb, IDBKeyRange: range } = fakeIdb();
        vi.stubGlobal('IDBKeyRange', range);
        vi.stubGlobal('indexedDB', { open: idb.open.bind(idb), deleteDatabase: (name: string) => (did.push(`delete ${name}`), {}) });
        const { keystore } = await import('../src/push/keystore.js');
        await keystore.put(record(ANN));
        const { transport, store } = await begunStore('call');
        desktopKey(store, fakeShell({}).load);
        const done = storageControl(store).startOver();
        await until(() => transport.calls('storage', 'destroy').length > 0, 'storage destroy');
        expect(transport.calls('push', 'remove_target').map(([a]) => a)).toEqual([{ acc: ANN, serviceJid: 'push.another.im', node: `node-${ANN}` }]);
        expect(did).toEqual([]);
        transport.answer('storage', 'destroy', null);
        await done;
        expect(did).toContain('delete anotherim-push');
    });

    it('has the desktop shell forget it, though the gate never opened and no push was set up', async () => {
        const did: string[] = [];
        desktop(did);
        await startOver('locked', did, false);
        expect(did.filter((x) => x.startsWith('push_forget'))).toEqual(['push_forget ']);
    });
});

describe('a log out', () => {
    it('has the shell forget the account, on the phone and on the desktop, whether or not its server heard', async () => {
        for (const phone of [true, false]) {
            const did: string[] = [];
            if (phone) vi.stubGlobal('AndroidShell', fakeAndroidShell({ accountGone: (acc: string) => void did.push(`gone ${acc}`) }));
            else desktop(did);
            const { store } = await begunStore('unlocked');
            let here = [ANN, EVE];
            vi.spyOn(store.api, 'accountList').mockImplementation(async () => [...here]);
            vi.spyOn(store.api, 'accountRemove').mockImplementation((acc) => void (here = here.filter((a) => a !== acc)));
            const settings = new Map<string, string>();
            vi.spyOn(store.api, 'settingGet').mockImplementation(async (k) => settings.get(k) ?? '');
            vi.spyOn(store.settings, 'read').mockImplementation(async (k) => settings.get(k) ?? '');
            vi.spyOn(store.api, 'settingSet').mockImplementation((k, v) => void settings.set(k, v));
            vi.spyOn(store.api.wire.message, 'media').mockImplementation((async () => []) as never);
            new AccountsState(store).logOut(ANN);
            await until(() => did.some((x) => x.includes(ANN)), 'the shell told');
            expect(did.filter((x) => /^(gone|push_forget)/.test(x))).toEqual([phone ? `gone ${ANN}` : `push_forget ${ANN}`]);
            noDesktop();
        }
    });

    it('leaves the shell what it has of one signed in again while its files went', async () => {
        const did: string[] = [];
        vi.stubGlobal('AndroidShell', fakeAndroidShell({ accountGone: (acc: string) => void did.push(acc) }));
        const { store } = await begunStore('unlocked');
        const settings = new Map<string, string>();
        vi.spyOn(store.api, 'settingGet').mockImplementation(async (k) => settings.get(k) ?? '');
        vi.spyOn(store.settings, 'read').mockImplementation(async (k) => settings.get(k) ?? '');
        vi.spyOn(store.api, 'settingSet').mockImplementation((k, v) => void settings.set(k, v));
        vi.spyOn(store.api.wire.message, 'media').mockImplementation((async () => []) as never);
        let gone = false;
        let asked = 0;
        // Gone as the sweep begins, there again the next time it is asked for.
        vi.spyOn(store.api, 'accountRemove').mockImplementation(() => void (gone = true));
        vi.spyOn(store.api, 'accountList').mockImplementation(async () => (gone && asked++ === 0 ? [EVE] : [ANN, EVE]));
        new AccountsState(store).logOut(ANN);
        await until(() => asked > 1 || did.length > 0, 'the account asked for again');
        await until(() => [...settings.values()].every((v) => !v.includes(ANN)), 'nothing of it left to delete');
        expect(did).toEqual([]);
    });
});
