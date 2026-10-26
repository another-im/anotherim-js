// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import { Store } from '../src/state/store.js';
import { waitUntil } from './timing.js';

/*
 * A web page sending directly (a backend with files, no host upload) asks
 * p2p_target and hands the bytes over by path; the offer carries the
 * thumbnail as the desktop's send by path does, so the contact's row has a
 * picture before the bytes are in.
 */

vi.mock('../src/state/uploads.js', async (orig) => ({
    ...(await orig<typeof import('../src/state/uploads.js')>()),
    shareExtras: vi.fn(async () => ({ thumb: { dataUrl: 'data:image/jpeg;base64,AAAA', width: 48, height: 32 }, durationMs: 0 })),
}));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The mock asks for the upload a transfer could not make; it goes nowhere here. */
class QuietXhr extends EventTarget {
    upload = new EventTarget();
    status = 0;
    open() {}
    setRequestHeader() {}
    send() {}
    abort() {}
}

const savedXhr = globalThis.XMLHttpRequest;
beforeEach(() => {
    globalThis.XMLHttpRequest = QuietXhr as unknown as typeof globalThis.XMLHttpRequest;
});
afterEach(() => {
    globalThis.XMLHttpRequest = savedXhr;
    mockHandler('message.p2p_target', () => '');
});

describe('#route, a direct send from the page', () => {
    it('passes thumb, thumbWidth and thumbHeight with the path', async () => {
        mockHandler('message.p2p_target', () => 'pavel@another.im/phone');
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        expect(backend.hostUploads).toBeFalsy();
        const store = new Store(backend);
        await store.begin();
        await store.openChat('pavel@another.im');
        const sent = vi.spyOn(store.api, 'messageSendFile');
        store.sendFile([new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })]);
        await waitUntil(() => sent.mock.calls.length > 0);
        expect(sent).toHaveBeenCalledTimes(1);
        expect(sent.mock.calls[0]![2]).toMatchObject({
            path: expect.stringMatching(/^\/xfer\//),
            thumb: 'data:image/jpeg;base64,AAAA',
            thumbWidth: 48,
            thumbHeight: 32,
        });
    });
});
