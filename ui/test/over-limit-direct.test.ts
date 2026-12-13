// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import { Store } from '../src/state/store.js';
import { FILE_DIRECT_FALLBACK, FILE_TRANSFER_P2P } from '../src/state/preferences.js';
import { WAIT } from './timing.js';

/*
 * Issue #223 (0.9.11): a file over the server's upload limit was refused
 * by the page before libtacky saw it, so neither "Send files directly" nor
 * "If the upload fails, send directly" ever acted, and Retry refused the
 * same way. Now: with "Send files directly" on it goes to libtacky, which
 * sends it to the contact's device; with only the fallback on the page
 * asks "Send directly?" first; with neither, or no device to send to, the
 * row is refused as before. A browser's page has no direct way for it and
 * says so.
 */

const PAVEL = 'pavel@another.im';
const ACC = 'ann@another.im';
const MB = 1024 * 1024;
const LIMIT = 'file exceeds server limit (209715200 > 104857600)';

/** A file that says it is `size` bytes without holding them. */
function sized(name: string, size: number): File {
    const f = new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'application/zip' });
    Object.defineProperty(f, 'size', { value: size });
    return f;
}

async function until(done: () => boolean): Promise<void> {
    await vi.waitFor(() => expect(done()).toBe(true), WAIT);
}

async function boot(o: { p2p: string; fallback: string; target?: string; browser?: boolean; answer?: boolean }) {
    const asked: number[] = [];
    mockHandler('message.p2p_target', (args) => {
        asked.push(Number(args.size));
        return o.target ?? '';
    });
    const transport = new MockTransport({ autoScript: false, hostUploads: !o.browser, ...(o.browser ? { browser: true } : {}) });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    await until(() => store.uploadMax(ACC) === 100 * MB);
    store.settings.set(FILE_TRANSFER_P2P, o.p2p);
    store.settings.set(FILE_DIRECT_FALLBACK, o.fallback);
    const confirm = vi.spyOn(store.ui, 'confirm').mockImplementation(() => Promise.resolve(o.answer ?? false));
    const toast = vi.spyOn(store.ui, 'toast').mockImplementation(() => undefined);
    const files: string[] = [];
    const send = transport.send.bind(transport);
    transport.send = (f) => {
        if (`${f[0]}.${f[1]}` === 'message.send_file') files.push(String((f[2] as { path?: string }).path ?? ''));
        send(f);
    };
    return { backend, store, asked, confirm, toast, files };
}

afterEach(() => {
    mockHandler('message.p2p_target', () => '');
    vi.restoreAllMocks();
});

describe("a file over the server's limit (#223)", () => {
    it('with neither direct setting: refused at once, nothing asked', async () => {
        const page = await boot({ p2p: '0', fallback: '0', target: `${PAVEL}/phone` });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        expect(page.store.state.uploads[0]!.error).toBe(LIMIT);
        await new Promise((r) => setTimeout(r, 50));
        expect(page.asked).toEqual([]);
        expect(page.confirm).not.toHaveBeenCalled();
        expect(page.files).toEqual([]);
        await page.backend.stop();
    });

    it('with "Send files directly" on: handed to libtacky by its path, no question', async () => {
        const page = await boot({ p2p: '1', fallback: '0', target: `${PAVEL}/phone` });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        await until(() => page.files.length === 1);
        expect(page.asked).toEqual([200 * MB]);
        expect(page.files[0]).toMatch(/big\.zip$/);
        expect(page.confirm).not.toHaveBeenCalled();
        expect(page.store.state.uploads.every((u) => !u.error)).toBe(true);
        await page.backend.stop();
    });

    it('with only the fallback on: asks "Send directly?", and Send directly hands it over', async () => {
        const page = await boot({ p2p: '0', fallback: '1', target: `${PAVEL}/phone`, answer: true });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        await until(() => page.files.length === 1);
        expect(page.confirm).toHaveBeenCalledTimes(1);
        const o = page.confirm.mock.calls[0]![0];
        expect(o.title).toBe('Send directly?');
        expect(o.text).toBe("Too large: 200 MB, the server allows 100 MB. Send it directly to Pavel's device?");
        expect(o.confirm).toBe('Send directly');
        await page.backend.stop();
    });

    it('with only the fallback on, answered no: refused, Remove and Retry; Retry asks again', async () => {
        const page = await boot({ p2p: '0', fallback: '1', target: `${PAVEL}/phone`, answer: false });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        await until(() => page.store.state.uploads[0]?.error === LIMIT);
        expect(page.confirm).toHaveBeenCalledTimes(1);
        expect(page.files).toEqual([]);
        page.store.retryUpload(page.store.state.uploads[0]!.id);
        await until(() => page.confirm.mock.calls.length === 2);
        await until(() => page.store.state.uploads[0]?.error === LIMIT);
        expect(page.files).toEqual([]);
        await page.backend.stop();
    });

    it('Retry after the setting went on sends it directly', async () => {
        const page = await boot({ p2p: '0', fallback: '0', target: `${PAVEL}/phone` });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        expect(page.store.state.uploads[0]!.error).toBe(LIMIT);
        page.store.settings.set(FILE_TRANSFER_P2P, '1');
        page.store.retryUpload(page.store.state.uploads[0]!.id);
        await until(() => page.files.length === 1);
        await page.backend.stop();
    });

    it('no device of the contact takes it: refused, and the toast says why', async () => {
        const page = await boot({ p2p: '1', fallback: '1', target: '' });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        await until(() => page.store.state.uploads[0]?.error === LIMIT);
        expect(page.toast).toHaveBeenCalledWith('Too large: 200 MB, the server allows 100 MB. Pavel has no device online to send it to directly.', 6000);
        expect(page.confirm).not.toHaveBeenCalled();
        expect(page.files).toEqual([]);
        await page.backend.stop();
    });

    it('in a browser: refused at once, saying a direct send needs the app', async () => {
        const page = await boot({ p2p: '1', fallback: '1', target: `${PAVEL}/phone`, browser: true });
        page.store.sendFile([sized('big.zip', 200 * MB)]);
        expect(page.store.state.uploads[0]!.error).toBe(LIMIT);
        expect(page.toast).toHaveBeenCalledWith('Too large: 200 MB, the server allows 100 MB. Sending directly needs the desktop or mobile app.', 6000);
        await new Promise((r) => setTimeout(r, 50));
        expect(page.asked).toEqual([]);
        expect(page.files).toEqual([]);
        await page.backend.stop();
    });
});
