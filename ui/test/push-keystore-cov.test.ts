import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb, type FakeIdb } from './views1-cov-idb.js';

/*
 * What the page and the service worker share in IndexedDB (push/keystore.ts):
 * an account's push record, found again by its tag; the sender names and
 * mutes the page mirrors, and an account's rows of both dropped when the
 * account goes. Every call closes the connection it opened, failed or not.
 */

let idb: FakeIdb;
let ks: typeof import('../src/push/keystore.js');

beforeEach(async () => {
    idb = fakeIdb();
    vi.stubGlobal('indexedDB', idb.indexedDB);
    vi.stubGlobal('IDBKeyRange', idb.IDBKeyRange);
    vi.resetModules();
    ks = await import('../src/push/keystore.js');
});
afterEach(() => vi.unstubAllGlobals());

const record = (acc: string, tag: string) => ({ acc, tag, privateKey: null, publicKey: 'cGs=', node: '', service: '' });

describe('the push keystore', () => {
    it('keeps a record per account, found by account or by the tag its pushes carry', async () => {
        await ks.keystore.put(record('ann@another.im', 'TA'));
        await ks.keystore.put(record('bob@another.im', 'TB'));
        expect((await ks.keystore.get('ann@another.im'))?.tag).toBe('TA');
        expect((await ks.keystore.byTag('TB'))?.acc).toBe('bob@another.im');
        expect(await ks.keystore.byTag('nope')).toBeUndefined();
        expect((await ks.keystore.all()).map((r) => r.acc).sort()).toEqual(['ann@another.im', 'bob@another.im']);

        await ks.keystore.put({ ...record('ann@another.im', 'TA'), node: 'n', service: 'push.another.im', stale: true });
        expect(await ks.keystore.get('ann@another.im')).toMatchObject({ node: 'n', stale: true });

        await ks.keystore.remove('ann@another.im');
        expect(await ks.keystore.get('ann@another.im')).toBeUndefined();
        expect(idb.openConnections()).toBe(0);
    });

    it('mirrors sender names and mutes per account and chat, and forgets an account’s rows only', async () => {
        await ks.names.put('ann@another.im', 'bob@another.im', 'Bob');
        await ks.names.put('ann@another.im', 'cat@another.im', 'Cat');
        await ks.names.put('dan@another.im', 'bob@another.im', 'Robert');
        await ks.mutes.put('ann@another.im', 'room@muc.another.im', 'never', true);
        await ks.mutes.put('dan@another.im', 'room@muc.another.im', '2030-01-01T00:00:00Z', false);

        expect(await ks.names.get('ann@another.im', 'bob@another.im')).toEqual({
            key: ks.rowKey('ann@another.im', 'bob@another.im'),
            acc: 'ann@another.im',
            jid: 'bob@another.im',
            name: 'Bob',
        });
        expect(await ks.mutes.get('ann@another.im', 'room@muc.another.im')).toMatchObject({ until: 'never', mentions: true });

        await ks.names.remove('ann@another.im', 'cat@another.im');
        expect(await ks.names.get('ann@another.im', 'cat@another.im')).toBeUndefined();

        await ks.names.forget('ann@another.im');
        await ks.mutes.forget('ann@another.im');
        const rows = idb.dump('anotherim-push');
        expect(rows.names!.map((r) => r.name)).toEqual(['Robert']);
        expect(rows.mutes!.map((r) => r.acc)).toEqual(['dan@another.im']);

        await ks.mutes.remove('dan@another.im', 'room@muc.another.im');
        expect(await ks.mutes.get('dan@another.im', 'room@muc.another.im')).toBeUndefined();
        expect(idb.openConnections()).toBe(0);
    });

    it('fails a call whose database will not open, whose request fails or whose transaction does, and still closes', async () => {
        idb.faults.open = true;
        await expect(ks.keystore.get('ann@another.im')).rejects.toThrow('VersionError');
        idb.faults.request = true;
        await expect(ks.keystore.all()).rejects.toThrow('DataError');
        await ks.names.put('ann@another.im', 'bob@another.im', 'Bob');
        idb.faults.abort = true;
        await expect(ks.names.forget('ann@another.im')).rejects.toThrow('AbortError');
        idb.faults.txError = true;
        await expect(ks.mutes.forget('ann@another.im')).rejects.toThrow('TransactionError');
        expect(idb.openConnections()).toBe(0);
    });

    it('tags an account with a short, URL-safe, random string no server can work out', async () => {
        const a = ks.tagFor();
        expect(a).toMatch(/^[A-Za-z0-9_-]{12}$/);
        expect(ks.tagFor()).not.toBe(a);
        // The address-derived tag of older pages, which a record is moved off.
        const d = await ks.derivedTagFor('ann@another.im');
        expect(d).toMatch(/^[A-Za-z0-9_-]{12}$/);
        expect(await ks.derivedTagFor('ann@another.im')).toBe(d);
        expect(await ks.derivedTagFor('bob@another.im')).not.toBe(d);
        expect(d).not.toContain('ann');
    });
});

describe('Start over', () => {
    it('deletes the whole of it', async () => {
        const deleted: string[] = [];
        vi.stubGlobal('indexedDB', {
            deleteDatabase: (name: string) => {
                deleted.push(name);
                const req = {} as { onsuccess?: () => void };
                queueMicrotask(() => req.onsuccess?.());
                return req;
            },
        });
        await ks.wipe();
        expect(deleted).toEqual(['anotherim-push']);
        vi.stubGlobal('indexedDB', undefined);
        await ks.wipe();
    });
});
