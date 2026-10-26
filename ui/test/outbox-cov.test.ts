import { afterEach, describe, expect, it, vi } from 'vitest';
import { outbox } from '../src/state/outbox.js';
import { rig, tick, type Rig } from './state-cov-helpers-a.js';

/*
 * The sent-file copies' folder as Preferences reads it -- its size read
 * again and told, a size the shell cannot say kept as it was -- and the
 * bound's watch let go of: a finished upload trims nothing after `stop`.
 */

let r: Rig | null = null;
afterEach(async () => {
    vi.restoreAllMocks();
    await r?.stop();
    r = null;
});

describe('the outbox', () => {
    it("reads the folder's size again, tells when it moved, and keeps it when the shell cannot say", async () => {
        r = await rig({ hostUploads: true });
        const files = r.backend.files!;
        const box = outbox(r.store);
        let size = 1234;
        files.outboxUsage = async () => size;
        const told = vi.fn();
        box.subscribe(told);
        await box.refreshUsage();
        expect(box.usage).toBe(1234);
        expect(told).toHaveBeenCalledOnce();
        // The same size again is no news.
        await box.refreshUsage();
        expect(told).toHaveBeenCalledOnce();
        files.outboxUsage = async () => {
            throw new Error('no such folder');
        };
        size = 99;
        await box.refreshUsage();
        expect(box.usage).toBe(1234);
        expect(told).toHaveBeenCalledOnce();
    });

    it('trims after a finished upload while watching, and not once stopped', async () => {
        r = await rig({ hostUploads: true });
        const files = r.backend.files!;
        const trims = vi.fn(files.outboxTrim!.bind(files));
        files.outboxTrim = trims;
        const box = outbox(r.store);
        box.start();
        await tick(5);
        trims.mockClear();
        r.transport.event('file', 'Update', { acc: r.acc, id: 1, direction: 'upload', state: 'done' });
        await tick(5);
        expect(trims).toHaveBeenCalledTimes(1);
        box.stop();
        r.transport.event('file', 'Update', { acc: r.acc, id: 2, direction: 'upload', state: 'done' });
        await tick(5);
        expect(trims).toHaveBeenCalledTimes(1);
    });
});
