import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn<(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>>();
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

const { TauriTransport, bodyHeaders } = await import('../src/protocol/tauri-transport.js');

/**
 * A file's bytes on their way to the shell's `files.rs`. The Android app's
 * files arrived empty: Tauri posts the bytes there as a JSON array, which
 * the shell read as nothing. The shell now reads that array too and checks
 * it against `x-size`, so the page must say how many bytes it sent.
 */
describe('TauriTransport files', () => {
    beforeEach(() => {
        invoke.mockReset();
        invoke.mockResolvedValue('/cache/xfer/a.txt');
    });

    it.each(['put', 'keep', 'save'] as const)('%s sends the bytes themselves with their name and count', async (method) => {
        const files = new TauriTransport().files;
        const bytes = new Uint8Array([104, 105, 0, 255]);
        await files[method]!('a.txt', bytes);
        const cmd = { put: 'file_put', keep: 'file_keep', save: 'file_save' }[method];
        expect(invoke).toHaveBeenCalledWith(cmd, bytes, { headers: { 'x-name': 'a.txt', 'x-size': '4' } });
    });

    it('asks the shell to save without its dialog when told quiet (Open), and with it otherwise', async () => {
        const files = new TauriTransport().files;
        const bytes = new Uint8Array([1]);
        await files.save!('a.pdf', bytes, { quiet: true });
        expect(invoke).toHaveBeenLastCalledWith('file_save', bytes, { headers: { 'x-name': 'a.pdf', 'x-size': '1', 'x-quiet': '1' } });
        await files.save!('a.pdf', bytes, { quiet: false });
        expect(invoke).toHaveBeenLastCalledWith('file_save', bytes, { headers: { 'x-name': 'a.pdf', 'x-size': '1' } });
    });

    it('says an empty file is empty, which is the only way the shell writes one', async () => {
        await new TauriTransport().files.put('empty.txt', new Uint8Array(0));
        expect(invoke).toHaveBeenCalledWith('file_put', new Uint8Array(0), { headers: { 'x-name': 'empty.txt', 'x-size': '0' } });
    });

    it('counts the bytes of a view, not of the buffer under it', () => {
        const view = new Uint8Array(new ArrayBuffer(10), 2, 3);
        expect(bodyHeaders('v.bin', view)).toEqual({ 'x-name': 'v.bin', 'x-size': '3' });
    });

    it('sends what becomes, in Android\'s JSON message, an array as long as x-size says', async () => {
        const bytes = new Uint8Array([1, 2, 3, 250]);
        await new TauriTransport().files.keep!('k.bin', bytes);
        const [, body, options] = invoke.mock.calls[0]!;
        // Tauri's process-ipc-message replacer, for a Uint8Array inside the posted message.
        const posted = JSON.parse(JSON.stringify({ payload: body }, (_k, v: unknown) => (v instanceof Uint8Array ? Array.from(v) : v))) as { payload: number[] };
        expect(posted.payload).toEqual([1, 2, 3, 250]);
        expect(String(posted.payload.length)).toBe(options?.headers?.['x-size']);
    });
});
