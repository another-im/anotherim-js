import { vi } from 'vitest';
import { PART_BYTES } from '../src/state/synced-shelf.js';

/**
 * A saved items' transfer in memory (state/synced-shelf.ts ShelfTransfer):
 * `put` keeps the bytes by item and answers a sealing of the right shape,
 * `get` answers them (null once `lose` took them), `drop` forgets them.
 */
export function fakeTransfer() {
    const server = new Map<string, Uint8Array>();
    const hex = (n: number, c: string) => c.repeat(n * 2);
    return {
        server,
        put: vi.fn(async (_acc: string, id: string, bytes: Uint8Array) => {
            server.set(id, bytes.slice());
            const parts = Math.max(1, Math.ceil((bytes.length + 16) / PART_BYTES));
            return { key: hex(32, 'a'), iv: hex(12, 'b'), parts: Array.from({ length: parts }, (_, i) => `${id.slice(0, 60)}${i.toString(16).padStart(4, '0')}`) };
        }),
        get: vi.fn(async (_acc: string, id: string) => server.get(id) ?? null),
        drop: vi.fn(async (_acc: string, id: string) => void server.delete(id)),
    };
}
