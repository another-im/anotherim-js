import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import type { TackyApi } from '../src/protocol/api.js';
import { gateHttp, httpGet, HttpWaits, routeHttpThroughBackend, type HttpRoute } from '../src/protocol/http.js';
import type { Transfer } from '../src/protocol/model.js';
import { accountsState } from '../src/state/accounts.js';
import { Attachments } from '../src/state/attachments.js';
import { reason } from '../src/state/reason.js';
import { attachment, media } from '../src/protocol/mock/fixtures.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';
import { waitUntil } from './timing.js';

/*
 * Files of an account that is turned off: libtacky refuses each request for
 * it ({TACKY ACCOUNT DISABLED}). What a row draws by itself waits, never
 * failed; a tap is told what to do; turned on, the open chat is looked at again.
 */
const ANN = 'ann@another.im';
const PIC = 'https://up.another.im/a/pic.jpg';
const off = (method: string, module = 'http') => new BackendError(module, method, 'account disabled', 'TACKY ACCOUNT DISABLED');

/** The shells' way: the backend makes the request, and refuses it. */
function refusing(): { calls: () => number } {
    let n = 0;
    routeHttpThroughBackend({
        api: {
            httpUpload: async () => Promise.reject(off('upload')),
            httpDownload: async () => (n++, Promise.reject(off('download'))),
            httpCancel: () => undefined,
            onHttpProgress: () => () => undefined,
        },
        files: { put: async () => '/x', scratch: async () => '/y', take: async () => new Uint8Array() },
    } as unknown as HttpRoute);
    return { calls: () => n };
}

function attachments(api: Partial<TackyApi> = {}) {
    const seen = new Map<string, Transfer>();
    const a = new Attachments(api as TackyApi, (url, t) => seen.set(url, t));
    a.useAccount(() => ANN);
    a.useOwnDomain(() => 'another.im');
    a.useContactTest(() => true);
    return { a, seen };
}

afterEach(() => {
    routeHttpThroughBackend(null);
    gateHttp(null);
    vi.restoreAllMocks();
});

describe('files of an account that is off', () => {
    it('a picture that comes by itself waits, one tapped says what to do', async () => {
        const backend = refusing();
        const { a, seen } = attachments();
        a.want(PIC, { auto: true, draw: true, from: 'bob@another.im', mime: 'image/jpeg' });
        await waitUntil(() => backend.calls() === 1 && seen.get(PIC)?.state !== 'active');
        expect(seen.get(PIC)).toMatchObject({ state: 'idle', error: '' });
        // It is tried again by itself, as one that failed is not.
        a.want(PIC, { auto: true, draw: true, from: 'bob@another.im', mime: 'image/jpeg' });
        await waitUntil(() => backend.calls() === 2 && seen.get(PIC)?.state !== 'active');
        a.want(PIC, { mime: 'image/jpeg' });
        await waitUntil(() => backend.calls() === 3 && seen.get(PIC)?.state !== 'active');
        expect(seen.get(PIC)).toMatchObject({ state: 'failed', error: 'This account is off. Turn it on to download.' });
    });

    it('a tap says it on the screen, once; what comes by itself says nothing', async () => {
        const backend = refusing();
        const { store } = await seededStore({ [ANN]: [chatRow({ jid: 'bob@another.im', name: 'Bob', source: 'roster' })] });
        const said: string[] = [];
        vi.spyOn(store.ui, 'toast').mockImplementation((s) => void said.push(s));
        store.loadAttachment(PIC, 'image/jpeg');
        await waitUntil(() => backend.calls() === 1 && store.state.transfers[PIC]?.state === 'failed');
        expect(said).toEqual(['This account is off. Turn it on to download.']);
        // A sticker the page fetches by itself.
        store.autoloadSticker('https://up.another.im/s.png', 'bob@another.im', 'image/png', 100);
        await flush();
        await flush();
        expect(said).toHaveLength(1);
    });

    it('anything else asked of it is said in words too, not in the backend’s', async () => {
        refusing();
        await expect(httpGet(PIC, { acc: ANN })).rejects.toBeInstanceOf(HttpWaits);
        expect(reason(off('upload'))).toBe('Account is off');
        expect(reason(off('send', 'message'))).toBe('Account is off');
        expect(reason('account disabled')).toBe('Account is off');
        expect(reason(off('download', 'file'))).toBe('This account is off. Turn it on to download.');
    });

    it('a browser tab makes no request of its own for one either, until it is on', async () => {
        const { store, transport } = await seededStore({ [ANN]: [chatRow({ jid: 'bob@another.im', name: 'Bob', source: 'roster' })] });
        const asked: string[] = [];
        class Xhr {
            open = (method: string, url: string) => void asked.push(`${method} ${url}`);
            addEventListener = () => undefined;
            setRequestHeader = () => undefined;
            send = () => undefined;
            abort = () => undefined;
        }
        vi.stubGlobal('XMLHttpRequest', Xhr);
        try {
            vi.spyOn(store.api, 'accountListEnabled').mockResolvedValue([ANN]);
            const accounts = accountsState(store);
            accounts.refresh();
            await flush();
            gateHttp(null, (acc) => accounts.off(acc));
            transport.event('account', 'Disabled', { acc: ANN });
            const { a, seen } = attachments();
            a.want(PIC, { auto: true, draw: true, from: 'bob@another.im', mime: 'image/jpeg' });
            await waitUntil(() => seen.has(PIC) && seen.get(PIC)?.state !== 'active');
            expect(seen.get(PIC)).toMatchObject({ state: 'idle', error: '' });
            a.want(PIC, { mime: 'image/jpeg' });
            await waitUntil(() => seen.get(PIC)?.state === 'failed');
            expect(seen.get(PIC)?.error).toBe('This account is off. Turn it on to download.');
            expect(asked).toEqual([]);
            transport.event('account', 'Enabled', { acc: ANN });
            a.want(PIC, { mime: 'image/jpeg' });
            await waitUntil(() => asked.length > 0);
            expect(asked).toEqual([`GET ${PIC}`]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('which accounts are off is asked where it is not read yet, and what cannot be read is off', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        const list = vi.spyOn(store.api, 'accountListEnabled').mockRejectedValue(new Error('not started'));
        const accounts = accountsState(store);
        accounts.refresh();
        await flush();
        expect(await accounts.off(ANN)).toBe(true);
        list.mockResolvedValue([ANN]);
        expect(await accounts.off(ANN)).toBe(false);
        expect(await accounts.off('work@another.im')).toBe(true);
    });

    it('turned on, the open chat’s pictures are judged again, our own too, another account’s word aside', async () => {
        const row = (over: Record<string, unknown>) => ({
            timestamp: 1, is_outgoing: false, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, from_jid: 'bob@another.im',
            content: media('', [attachment({ url: PIC, name: 'pic.jpg', mime: 'image/jpeg', type: 'image' })]), ...over,
        });
        const { store, transport } = await seededStore({ [ANN]: [chatRow({ jid: 'bob@another.im', name: 'Bob', source: 'roster' })] });
        vi.spyOn(store.history, 'state', 'get').mockReturnValue({ ...store.history.state, messages: [row({}), row({ timestamp: 2, is_outgoing: true })] } as never);
        const want = vi.spyOn(Attachments.prototype, 'want').mockImplementation(() => undefined);
        transport.event('account', 'Enabled', { acc: 'work@another.im' });
        expect(want).not.toHaveBeenCalled();
        transport.event('account', 'Enabled', { acc: ANN });
        await flush();
        expect(want.mock.calls.map(([url, o]) => [url, o?.auto])).toEqual([[PIC, true], [PIC, false]]);
    });
});
