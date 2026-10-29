import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAIT } from './timing.js';

const invoke = vi.fn<(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>>();
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

const { TauriTransport } = await import('../src/protocol/tauri-transport.js');

/*
 * The Tauri shell's file and clipboard commands as the page reaches them
 * through TauriTransport.files (src-tauri/src/files.rs, outbox.rs), and a
 * send the shell refused.
 */

beforeEach(() => {
    invoke.mockReset();
});
afterEach(() => {
    vi.restoreAllMocks();
});

describe('the shell\'s files', () => {
    it('trims the outbox to a whole-byte cap, keeping the paths named, and reads its four counts', async () => {
        invoke.mockResolvedValue([2, 2048, 900, 300]);
        const t = new TauriTransport();
        const keep = ['/outbox/1-a.png'];
        await expect(t.files.outboxTrim!(1000.7, keep)).resolves.toEqual({ removed: 2, freed: 2048, left: 900, pending: 300 });
        expect(invoke).toHaveBeenCalledWith('outbox_trim', { cap: 1000, keep: ['/outbox/1-a.png'] }, undefined);
        await t.files.outboxTrim!(-5, []);
        expect(invoke).toHaveBeenLastCalledWith('outbox_trim', { cap: 0, keep: [] }, undefined);
    });

    it('drops a file and opens one, by path', async () => {
        invoke.mockResolvedValue(null);
        const t = new TauriTransport();
        await expect(t.files.drop!('/cache/a')).resolves.toBeUndefined();
        await expect(t.files.open!('/downloads/a.pdf')).resolves.toBeUndefined();
        expect(invoke.mock.calls).toEqual([
            ['file_drop', { path: '/cache/a' }, undefined],
            ['file_open', { path: '/downloads/a.pdf' }, undefined],
        ]);
    });

    it('reads the clipboard\'s picture, or none when the shell has no picture there', async () => {
        const t = new TauriTransport();
        invoke.mockResolvedValueOnce(new Uint8Array([0x89, 0x50]).buffer);
        await expect(t.files.clipboardImage!()).resolves.toEqual(new Uint8Array([0x89, 0x50]));
        invoke.mockResolvedValueOnce(new ArrayBuffer(0));
        await expect(t.files.clipboardImage!()).resolves.toBeNull();
        expect(invoke).toHaveBeenCalledWith('clipboard_image', {}, undefined);
    });

    it('puts a picture on the clipboard as a raw body with its size and type', async () => {
        invoke.mockResolvedValue(null);
        const t = new TauriTransport();
        const png = new Uint8Array([1, 2, 3, 4]);
        await expect(t.files.putClipboardImage!(png, 'image/png')).resolves.toBeUndefined();
        expect(invoke).toHaveBeenCalledWith('clipboard_put_image', png, { headers: { 'x-name': 'image', 'x-size': '4', 'x-mime': 'image/png' } });
    });
});

describe('a sticker made WebP by the shell', () => {
    it('sends the picture as a raw body and answers the WebP the shell wrote', async () => {
        const t = new TauriTransport();
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
        invoke.mockResolvedValueOnce(new Uint8Array([0x52, 0x49]).buffer);
        await expect(t.files.stickerWebp!(png)).resolves.toEqual(new Uint8Array([0x52, 0x49]));
        expect(invoke).toHaveBeenCalledWith('sticker_webp', png, { headers: { 'x-name': 'sticker', 'x-size': '4' } });
        invoke.mockRejectedValueOnce('not a PNG, JPEG, GIF or WebP picture');
        await expect(t.files.stickerWebp!(png)).rejects.toBe('not a PNG, JPEG, GIF or WebP picture');
    });
});

describe('a send the shell refused', () => {
    it('is reported, and the page goes on', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        invoke.mockResolvedValueOnce(undefined); // tacky_ready
        const t = new TauriTransport();
        await t.start(() => undefined);
        invoke.mockRejectedValueOnce(new Error('backend gone'));
        t.send(['account', 'list', {}, 1]);
        expect(invoke).toHaveBeenLastCalledWith('tacky_send', { frame: '["account","list",{},1]' });
        await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('anotherim: tacky_send failed', expect.objectContaining({ message: 'backend gone' })), WAIT);
        await t.stop();
        // Stopped: nothing more goes to the shell.
        t.send(['account', 'list', {}, 2]);
        expect(invoke.mock.calls.filter(([c]) => c === 'tacky_send')).toHaveLength(1);
    });
});
