import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkerTransport } from '../src/protocol/worker-transport.js';

/*
 * The file bridge of the browser's worker transport (WorkerTransport.files):
 * a file put into the worker's tree, a scratch path named, a file taken out
 * and dropped, each a `file` message answered by its id -- and what becomes
 * of the ones still waiting when the worker goes.
 */

type Posted = { msg: Record<string, unknown>; transfer: Transferable[] };

class FileWorker {
    static last: FileWorker;
    readonly posted: Posted[] = [];
    #listeners: Array<(ev: MessageEvent) => void> = [];
    #errors: Array<(ev: ErrorEvent) => void> = [];
    terminated = false;

    constructor() {
        FileWorker.last = this;
    }

    addEventListener(type: string, fn: (ev: never) => void): void {
        if (type === 'message') this.#listeners.push(fn as (ev: MessageEvent) => void);
        if (type === 'error') this.#errors.push(fn as (ev: ErrorEvent) => void);
    }

    postMessage(msg: Record<string, unknown>, transfer: Transferable[] = []): void {
        this.posted.push({ msg, transfer });
    }

    terminate(): void {
        this.terminated = true;
    }

    emit(data: unknown): void {
        for (const fn of this.#listeners) fn({ data } as MessageEvent);
    }

    fail(message: string): void {
        for (const fn of this.#errors) fn({ message } as ErrorEvent);
    }

    /** The newest file message, answered. */
    reply(over: Record<string, unknown>): void {
        const last = this.posted.filter((p) => p.msg.type === 'file').at(-1)!;
        this.emit({ type: 'file', id: last.msg.id, ...over });
    }
}

async function started() {
    vi.stubGlobal('Worker', FileWorker);
    const t = new WorkerTransport(new URL('http://x/tacky-worker.js'));
    const closed: string[] = [];
    const up = t.start(
        () => undefined,
        (why) => closed.push(why),
    );
    FileWorker.last.emit({ type: 'ready' });
    await up;
    return { t, w: FileWorker.last, closed };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('the worker\'s file bridge', () => {
    it('puts a copy of the bytes in, handing the copy over, and answers the path', async () => {
        const { t, w } = await started();
        const bytes = new Uint8Array([1, 2, 3]);
        const path = t.files!.put('backup.aimbak', bytes);
        const { msg, transfer } = w.posted.at(-1)!;
        expect(msg).toMatchObject({ type: 'file', id: 1, op: 'put', name: 'backup.aimbak' });
        expect(new Uint8Array(msg.data as ArrayBuffer)).toEqual(bytes);
        expect(transfer).toEqual([msg.data]);
        // The caller's buffer is its own still.
        expect(msg.data).not.toBe(bytes.buffer);
        w.reply({ path: '/xfer/1-backup.aimbak' });
        await expect(path).resolves.toBe('/xfer/1-backup.aimbak');
    });

    it('names a scratch path, takes a file out as bytes and drops one, each by its own id', async () => {
        const { t, w } = await started();
        const scratch = t.files!.scratch('export.aimbak');
        const take = t.files!.take('/xfer/2');
        const drop = t.files!.drop!('/xfer/3');
        expect(w.posted.map((p) => [p.msg.id, p.msg.op, p.msg.name ?? p.msg.path])).toEqual([
            [1, 'scratch', 'export.aimbak'],
            [2, 'take', '/xfer/2'],
            [3, 'drop', '/xfer/3'],
        ]);
        // Answered out of order: each wait is its own id's.
        w.emit({ type: 'file', id: 3 });
        w.emit({ type: 'file', id: 2, data: new Uint8Array([9, 8]).buffer });
        w.emit({ type: 'file', id: 1, path: '/xfer/scratch-1' });
        await expect(drop).resolves.toBeUndefined();
        await expect(take).resolves.toEqual(new Uint8Array([9, 8]));
        await expect(scratch).resolves.toBe('/xfer/scratch-1');
    });

    it('reads a sealed transfer’s file out and writes a GET’s body in, by its path', async () => {
        const { t, w } = await started();
        const read = t.files!.readSealed!('/store/cache/attachments/upload/1.mxc');
        expect(w.posted.at(-1)!.msg).toMatchObject({ type: 'file', op: 'read', path: '/store/cache/attachments/upload/1.mxc' });
        w.reply({ data: new Uint8Array([7, 7]).buffer });
        await expect(read).resolves.toEqual(new Uint8Array([7, 7]));
        const body = new Uint8Array([4, 5, 6]);
        const write = t.files!.writeSealed!('/store/data/attachments/ab.part', body);
        const { msg, transfer } = w.posted.at(-1)!;
        expect(msg).toMatchObject({ type: 'file', op: 'write', path: '/store/data/attachments/ab.part' });
        expect(new Uint8Array(msg.data as ArrayBuffer)).toEqual(body);
        expect(transfer).toEqual([msg.data]);
        w.reply({});
        await expect(write).resolves.toBeUndefined();
        const refused = t.files!.writeSealed!('/store/data/accounts.db', body);
        w.reply({ error: 'not a sealed transfer path' });
        await expect(refused).rejects.toThrow('not a sealed transfer path');
    });

    it('answers an empty path and empty bytes where the worker said none', async () => {
        const { t, w } = await started();
        const put = t.files!.put('x', new Uint8Array(0));
        w.reply({});
        await expect(put).resolves.toBe('');
        const scratch = t.files!.scratch('y');
        w.reply({});
        await expect(scratch).resolves.toBe('');
        const take = t.files!.take('/z');
        w.reply({});
        await expect(take).resolves.toEqual(new Uint8Array(0));
    });

    it('rejects with the worker\'s error, and ignores an answer nobody waits for', async () => {
        const { t, w } = await started();
        const take = t.files!.take('/gone');
        w.emit({ type: 'file', id: 99, path: '/stray' });
        w.emit({ type: 'something-new' });
        w.reply({ error: 'no such file /gone' });
        await expect(take).rejects.toThrow('no such file /gone');
    });

    it('refuses before the worker runs, and after it stopped', async () => {
        vi.stubGlobal('Worker', FileWorker);
        const idle = new WorkerTransport(new URL('http://x/tacky-worker.js'));
        await expect(idle.files!.scratch('a')).rejects.toThrow('the backend worker is not running');

        const { t, w } = await started();
        const waiting = t.files!.take('/slow');
        const stopping = t.stop();
        w.emit({ type: 'stopped' });
        await stopping;
        await expect(waiting).rejects.toThrow('the backend worker stopped');
        await expect(t.files!.drop!('/x')).rejects.toThrow('the backend worker is not running');
    });

    it('fails what waits when the worker dies, telling onClosed once', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const { t, w, closed } = await started();
        const waiting = t.files!.put('a', new Uint8Array([1]));
        w.fail('out of memory');
        await expect(waiting).rejects.toThrow('the backend worker stopped: out of memory');
        expect(w.terminated).toBe(true);
        expect(closed).toEqual(['out of memory']);
        await settle();
    });
});
