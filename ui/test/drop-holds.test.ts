// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { heldFile, heldOf } from '../src/state/held-file.js';

/*
 * A large file dropped on Linux is held by the shell by its path
 * (file_dropped_hold); one taken back out of the tray unsent is let go
 * (file_dropped_release), one sent is the outbox's (the review of r12, M1).
 */

async function boot() {
    const { Backend } = await import('../src/protocol/backend.js');
    const { MockTransport } = await import('../src/protocol/mock/mock-transport.js');
    const { Store } = await import('../src/state/store.js');
    const { drafts } = await import('../src/state/drafts.js');
    const { dropHolds } = await import('../src/state/drop-holds.js');
    const backend = new Backend(new MockTransport({ autoScript: false, hostUploads: true }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat('pavel@another.im');
    return { store, d: drafts(store), dropHolds, acc: store.state.activeAccount, backend };
}

const held = (path: string) => heldFile('film.mkv', 'video/x-matroska', { path, share: '', size: 700_000_000, durationMs: 0 });

describe('a held drop', () => {
    it('is let go when it leaves the tray unsent, and only then', async () => {
        const { store, d, dropHolds, acc, backend } = await boot();
        const release = vi.fn(async () => undefined);
        const film = held('/cache/incoming/drop-1-1/0');
        const kept = held('/cache/incoming/drop-1-2/0');
        d.attach(acc, 'pavel@another.im', [film, kept, new File(['x'], 'small.txt')]);
        const holds = dropHolds(store, release);
        holds.add(d.get(acc, 'pavel@another.im').tray.map((f) => f.file));
        holds.settle();
        expect(release).not.toHaveBeenCalled();
        const id = d.get(acc, 'pavel@another.im').tray.find((f) => f.file === film)!.id;
        d.unattach(acc, 'pavel@another.im', id);
        expect(release).toHaveBeenCalledWith('/cache/incoming/drop-1-1/0');
        expect(release).toHaveBeenCalledTimes(1);
        // One the send moved into the outbox is not released when it leaves.
        heldOf(kept)!.adopted = '/data/outbox/film.mkv';
        const keptId = d.get(acc, 'pavel@another.im').tray.find((f) => f.file === kept)!.id;
        d.unattach(acc, 'pavel@another.im', keptId);
        expect(release).toHaveBeenCalledTimes(1);
        await backend.stop();
    });
});
