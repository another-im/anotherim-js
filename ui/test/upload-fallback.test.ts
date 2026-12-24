import { describe, expect, it, vi } from 'vitest';
import { onUploadStatus } from '../src/state/upload-fallback.js';
import type { Store } from '../src/state/store.js';

/** The little of a Store the fallback reads: the chats' names, the dialogs, the api. */
function fakeStore(answer: boolean, sendDirect: () => Promise<string> = () => Promise.resolve('1')) {
    const confirm = vi.fn((_o: { title: string; text?: string; confirm?: string }) => Promise.resolve(answer));
    const toast = vi.fn((_text: string, _ms?: number) => undefined);
    const messageSendDirect = vi.fn((_acc: string, _chat: string, _key: string) => sendDirect());
    const store = {
        state: { chats: [{ acc: 'me@example.org', jid: 'bob@example.org', name: 'Bob', groupchat: false }] },
        ui: { confirm, toast },
        api: { messageSendDirect },
    } as unknown as Store;
    return { store, confirm, toast, messageSendDirect };
}

const failed = (extra: Record<string, string>) => ({
    acc: 'me@example.org',
    jid: 'bob@example.org',
    id: 'm1',
    timestamp: 1700000000000000,
    server_status: 'failed',
    fail_reason: 'upload',
    error: 'HTTP 413',
    ...extra,
});

describe('a failed upload and the direct path (libtacky 1.2.9 <Status> direct)', () => {
    it('asks on direct 1, naming the reason and the contact, and Send directly sends the same row', async () => {
        const { store, confirm, messageSendDirect } = fakeStore(true);
        onUploadStatus(store, failed({ direct: '1' }));
        expect(confirm).toHaveBeenCalledTimes(1);
        const o = confirm.mock.calls[0]![0];
        expect(o.text).toBe("Upload failed: HTTP 413. Send directly to Bob's device?");
        expect(o.confirm).toBe('Send directly');
        await vi.waitFor(() => expect(messageSendDirect).toHaveBeenCalledWith('me@example.org', 'bob@example.org', 'm1'));
    });

    it('sends nothing on Cancel', async () => {
        const { store, confirm, messageSendDirect } = fakeStore(false);
        onUploadStatus(store, failed({ direct: '1' }));
        await confirm.mock.results[0]!.value;
        await Promise.resolve();
        expect(messageSendDirect).not.toHaveBeenCalled();
    });

    it('says why when send_direct refuses', async () => {
        const { store, toast } = fakeStore(true, () => Promise.reject(new Error('no device')));
        onUploadStatus(store, failed({ direct: '1' }));
        await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Could not send directly: no device', 6000));
    });

    it('on direct 0 says plainly that no device of the contact can take it, and asks nothing', () => {
        const { store, confirm, toast } = fakeStore(true);
        onUploadStatus(store, failed({ direct: '0' }));
        expect(confirm).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith('Upload failed: HTTP 413. Bob has no device online.', 6000);
    });

    it("words each direct_reason, one it does not know as the contact's device taking none", () => {
        const { store, toast } = fakeStore(true);
        const said = (direct_reason: string) => {
            onUploadStatus(store, failed({ direct: '0', direct_reason }));
            return toast.mock.calls.at(-1)![0];
        };
        expect(said('offline')).toBe('Upload failed: HTTP 413. Bob has no device online.');
        expect(said('unknown')).toBe("Upload failed: HTTP 413. Bob's device has not answered yet. Try again soon.");
        expect(said('too-large')).toBe('Upload failed: HTTP 413. The file is too large to send directly.');
        expect(said('unsupported')).toBe("Upload failed: HTTP 413. Bob's device takes no direct files.");
        expect(said('new-word')).toBe("Upload failed: HTTP 413. Bob's device takes no direct files.");
    });

    it("words send_direct's refusal, never its error text", async () => {
        const { store, toast } = fakeStore(true, () => Promise.reject(new Error('send_direct: too-large, the file is over 1048576 bytes')));
        onUploadStatus(store, failed({ direct: '1' }));
        await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('The file is too large to send directly.', 6000));
    });

    it('asks nothing after an upload the user stopped', () => {
        const { store, confirm, toast } = fakeStore(true);
        onUploadStatus(store, failed({ direct: '1', fail_reason: 'cancelled', error: 'cancelled' }));
        expect(confirm).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
    });

    it('does nothing without direct (a room, a gateway contact), nor for any other status', () => {
        const { store, confirm, toast } = fakeStore(true);
        onUploadStatus(store, failed({}));
        onUploadStatus(store, failed({ direct: '1', fail_reason: 'encrypt' }));
        onUploadStatus(store, failed({ direct: '1', server_status: 'uploading' }));
        expect(confirm).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
    });
});
