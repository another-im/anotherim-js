import { describe, expect, it, vi } from 'vitest';
import { resubscribe } from '../src/push/resubscribe.js';
import type { PushRecord } from '../src/push/keystore.js';

/*
 * A rotated subscription the browser will not renew (push/resubscribe.ts):
 * the records are still marked stale so the page registers afresh, and the
 * worker reports that nothing was renewed.
 */

describe('resubscribe when the browser refuses', () => {
    it('reports no renewal and still marks the registered records stale, the unregistered left alone', async () => {
        const put = vi.fn(async (_r: PushRecord) => undefined);
        const recs: PushRecord[] = [
            { acc: 'ann@another.im', tag: 'A', privateKey: null, publicKey: '', node: 'n', service: 's' },
            { acc: 'bob@another.im', tag: 'B', privateKey: null, publicKey: '', node: '', service: '' },
        ];
        const pm = {
            subscribe: vi.fn(async () => Promise.reject(new DOMException('denied', 'NotAllowedError'))),
            getSubscription: vi.fn(async () => null),
        };
        const renewed = await resubscribe(pm, { options: { applicationServerKey: new Uint8Array([9]).buffer } }, { all: async () => recs, put });
        expect(renewed).toBe(false);
        expect(pm.subscribe).toHaveBeenCalledTimes(1);
        expect(put).toHaveBeenCalledTimes(1);
        expect(put).toHaveBeenCalledWith({ ...recs[0], stale: true });
    });

    it('marks the other records when the store will not take one back', async () => {
        const recs: PushRecord[] = [
            { acc: 'ann@another.im', tag: 'A', privateKey: null, publicKey: '', node: 'n', service: 's' },
            { acc: 'bob@another.im', tag: 'B', privateKey: null, publicKey: '', node: 'm', service: 's' },
        ];
        const put = vi.fn(async (r: PushRecord) => {
            if (r.acc === 'ann@another.im') throw new DOMException('Failed to store record in an IDBObjectStore', 'DataCloneError');
        });
        const pm = { subscribe: vi.fn(async () => ({}) as PushSubscription), getSubscription: vi.fn(async () => null) };
        await expect(resubscribe(pm, { options: { applicationServerKey: new Uint8Array([9]).buffer } }, { all: async () => recs, put })).resolves.toBe(true);
        expect(put).toHaveBeenCalledWith({ ...recs[1], stale: true });
    });
});
