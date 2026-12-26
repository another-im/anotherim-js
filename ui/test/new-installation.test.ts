// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { StorageStatus } from '../src/protocol/model.js';
import { BackupControl, backupControl } from '../src/state/backup.js';
import { OFF_WHEN_NEW } from '../src/state/new-installation.js';
import { matrixE2eEnabled, mtprotoEnabled, otrEnabled } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import * as windows from '../src/state/windows.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * A new installation starts with OTR, Telegram secret chats and Megolm off
 * (state/new-installation.ts, the owner, 2026-12-26). One there already is
 * never touched, and in doubt nothing is written.
 */

afterEach(() => vi.restoreAllMocks());

const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** A store begun over a hand-answered backend: what it had stored, and its accounts. */
async function begun(stored: Record<string, string>, accounts: string[] | null, status: StorageStatus = 'plaintext') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin().catch(() => undefined);
    transport.answer('storage', 'status', status);
    await flush();
    const answer = async () => {
        transport.answerSettings((k) => stored[k] ?? '');
        await flush();
        transport.answer('audio', 'engine', 'native');
        if (accounts) transport.answer('account', 'list', accounts);
        await flush();
    };
    const written = () =>
        transport
            .calls('setting', 'set')
            .filter(([a]) => OFF_WHEN_NEW.includes(String(a.key)))
            .map(([a]) => `${a.key}=${a.value}`);
    return { transport, store, answer, written };
}

const ALL_OFF = OFF_WHEN_NEW.map((k) => `${k}=0`);

describe('the three switches at the first start', () => {
    it('are written off once in a new installation, before anything is signed in', async () => {
        const w = await begun({}, []);
        // Asked in one frame, ahead of the page's own first write of any setting.
        const sent = w.transport.sent.map((f) => `${f[0]}.${f[1]}`);
        expect(sent).not.toContain('setting.set');
        await w.answer();
        expect(w.written()).toEqual(ALL_OFF);
        const s = w.store.settings;
        expect([otrEnabled(s), mtprotoEnabled(s), s.get('matrix_e2e_enabled')]).toEqual([false, false, '0']);
        expect(w.transport.calls('account', 'add')).toEqual([]);
    });

    it.each([
        ['0.10.6, an account in it', { language: 'en', windows: '[]' }, ['ann@example.org']],
        ['0.10.6, every account signed out', { language: 'en', windows: '[]' }, []],
        ['0.11-rc2, every account signed out', { language: 'ru', windows: '[]', tags_active: '' }, []],
        ['the language alone written', { language: 'et' }, []],
        ['an account, and no trace of the page', {}, ['ann@example.org']],
        ['one of the three chosen before', { otr_enabled: '1' }, []],
    ])('are left as they are in an update from %s', async (_n, stored: Record<string, string>, accounts) => {
        const w = await begun(stored, accounts);
        await w.answer();
        expect(w.store.state.accountsKnown).toBe(true);
        expect(w.written()).toEqual([]);
        expect(otrEnabled(w.store.settings)).toBe(true);
    });

    it('are left alone where the settings or the accounts were not read', async () => {
        const refused = await begun({}, []);
        for (const f of refused.transport.sent.filter((x) => x[0] === 'setting' && x[1] === 'get_many')) refused.transport.deliver(['error', f[3]!, 'the store cannot be read']);
        await flush();
        refused.transport.answer('audio', 'engine', 'native');
        refused.transport.answer('account', 'list', []);
        await flush();
        expect(refused.written()).toEqual([]);

        const half = await begun({}, []);
        for (const [args, token] of half.transport.calls('setting', 'get_many')) {
            const keys = (args.keys as string[]).filter((k) => k !== 'language');
            half.transport.deliver(['result', token!, Object.fromEntries(keys.map((k) => [k, '']))]);
        }
        await flush();
        half.transport.answer('audio', 'engine', 'native');
        half.transport.answer('account', 'list', []);
        await flush();
        expect(half.store.state.accountsKnown).toBe(true);
        expect(half.written()).toEqual([]);

        const unlisted = await begun({}, null);
        await unlisted.answer();
        expect(unlisted.written()).toEqual([]);
    });

    it('locked: nothing is asked or written until the store opens, and then an old one stays as it is', async () => {
        const w = await begun({ language: 'en' }, ['ann@example.org'], 'locked');
        expect(w.transport.calls('setting', 'get_many')).toEqual([]);
        expect(w.written()).toEqual([]);
        w.transport.event('storage', 'Unlocked', {});
        await flush();
        w.transport.answer('storage', 'status', 'unlocked');
        await flush();
        expect(w.transport.calls('setting', 'get_many').length).toBeGreaterThan(0);
        await w.answer();
        expect(w.written()).toEqual([]);
    });

    it('two windows: the second decides nothing and hears the first', async () => {
        vi.spyOn(windows, 'isMainWindow').mockReturnValue(false);
        const w = await begun({}, []);
        await w.answer();
        expect(w.written()).toEqual([]);
        w.transport.event('setting', 'Changed', { key: 'otr_enabled', value: '0' });
        expect(otrEnabled(w.store.settings)).toBe(false);
    });
});

/** A store over the mock, which keeps settings, is destroyed and restored as libtacky is. */
async function opened(options: { accounts?: string[]; storageStatus?: StorageStatus; settings?: Record<string, string> } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false, ...options }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await settle();
    const kept = async () => (await Promise.all(OFF_WHEN_NEW.map((k) => store.api.settingGet(k)))).join();
    const on = () => [otrEnabled(store.settings), mtprotoEnabled(store.settings), matrixE2eEnabled(store.settings)].join();
    return { backend, store, kept, on };
}

async function backup(): Promise<File> {
    const { store, backend } = await opened();
    const path = await backend.files!.scratch('old.aimbak');
    await store.api.storageExport(path, 'correct horse');
    const bytes = await backend.files!.take(path);
    await backend.stop();
    return new File([bytes as BlobPart], 'old.aimbak');
}

describe('a backup and Start over', () => {
    it('a backup that says nothing of them: on, in the store and on the page', async () => {
        const file = await backup();
        const w = await opened({ accounts: [], storageStatus: 'unlocked' });
        expect([await w.kept(), w.on()]).toEqual(['0,0,0', 'false,false,false']);
        expect((await backupControl(w.store).restore(file, 'correct horse'))?.accounts).toEqual([ACCOUNT]);
        await settle();
        expect([await w.kept(), w.on()]).toEqual([',,', 'true,true,true']);
        await w.backend.stop();
    });

    it('a restore that fails after the store was emptied: still a new installation', async () => {
        const file = await backup();
        const w = await opened({ accounts: [], storageStatus: 'unlocked' });
        const c: BackupControl = backupControl(w.store);
        await c.restore(file, 'wrong');
        expect(c.error).not.toBe('');
        await settle();
        expect([await w.kept(), w.on()]).toEqual(['0,0,0', 'false,false,false']);
        await w.backend.stop();
    });

    it('Start over is a new installation', async () => {
        const w = await opened({ accounts: [ACCOUNT], storageStatus: 'locked', settings: { language: 'en', otr_enabled: '1' } });
        expect(await w.kept()).toBe('1,,');
        const release = w.store.holdStorageGate();
        await w.store.api.storageDestroy();
        release();
        await w.store.recheckStorage();
        await settle();
        expect(w.store.state.storageBlocked).toBe(false);
        expect([await w.kept(), w.on()]).toEqual(['0,0,0', 'false,false,false']);
        await w.backend.stop();
    });
});
