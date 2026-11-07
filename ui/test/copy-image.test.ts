// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyImage } from '../src/state/clipboard.js';

afterEach(() => vi.unstubAllGlobals());

describe('copyImage', () => {
    it('hands the host the picture\'s own bytes and type, untouched', async () => {
        const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([bytes], { type: 'image/jpeg' }))));
        const host = vi.fn(async (_b: Uint8Array, _m: string) => undefined);
        expect(await copyImage('blob:x', '', host)).toBe(true);
        expect([...host.mock.calls[0]![0]]).toEqual([...bytes]);
        expect(host.mock.calls[0]![1]).toBe('image/jpeg');
    });

    it('takes the host first and leaves the async clipboard alone when the host puts it there (Linux, macOS)', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }))));
        const write = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { clipboard: { write } });
        vi.stubGlobal('ClipboardItem', class {});
        const order: string[] = [];
        const host = vi.fn(async () => void order.push('host'));
        write.mockImplementation(async () => void order.push('write'));
        expect(await copyImage('blob:x', 'image/png', host)).toBe(true);
        expect(order).toEqual(['host']);
        expect(write).not.toHaveBeenCalled();
    });

    it('falls back to a PNG on the async clipboard when the host refuses, and says when that fails too', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([new Uint8Array([1])], { type: 'image/gif' }))));
        const items: Array<Record<string, unknown>> = [];
        class Item {
            constructor(readonly parts: Record<string, unknown>) {
                items.push(parts);
            }
        }
        vi.stubGlobal('ClipboardItem', Item);
        const write = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { clipboard: { write } });
        const refuse = vi.fn(async () => Promise.reject(new Error('unsupported')));
        expect(await copyImage('blob:x', 'image/gif', refuse)).toBe(true);
        expect(refuse).toHaveBeenCalledOnce();
        expect(Object.keys(items[0]!)).toEqual(['image/png']);
        // The PNG is a promise, so the press still counts as the gesture; it is not awaited here.
        (items[0]!['image/png'] as Promise<Blob>).catch(() => {});
        write.mockRejectedValueOnce(new Error('denied'));
        expect(await copyImage('blob:x', 'image/gif')).toBe(false);
        (items[1]!['image/png'] as Promise<Blob>).catch(() => {});
    });
});
