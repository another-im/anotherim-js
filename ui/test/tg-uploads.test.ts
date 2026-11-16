// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { UploadSlot } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { uploadAndSend } from '../src/state/uploads.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { WAIT } from './timing.js';

/*
 * r12 lane TU: a scheduled file's slot (libtacky 1.2.11's `upload_slot -at`)
 * is the account's own service, never a gateway's, which would hold the file
 * in memory for a day and leave a dead link in our own archive. The page
 * says the send is scheduled when it asks for the slot, a single file and an
 * album alike.
 */

const PAVEL = 'pavel@another.im';
const AT = (Date.now() + 3_600_000) * 1000;

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

/** A store whose page uploads (a browser tab), its slot requests recorded. */
async function boot() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const slots: Array<Record<string, unknown>> = [];
    const request = backend.request.bind(backend);
    backend.request = (m, n, a) => {
        if (m === 'message' && n === 'upload_slot') slots.push({ ...(a as object) });
        return request(m, n, a);
    };
    return { store, backend, slots };
}

/** No network: every PUT the page makes fails at once, which is all these need. */
class DeadXhr {
    status = 0;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    #target = new EventTarget();
    open(_m: string, _u: string) {}
    setRequestHeader() {}
    addEventListener(...a: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...a);
    }
    removeEventListener(...a: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...a);
    }
    send(_body?: unknown) {
        queueMicrotask(() => this.dispatch('error'));
    }
    abort() {}
    dispatch(type: string) {
        this.#target.dispatchEvent(new Event(type));
    }
    getResponseHeader() {
        return null;
    }
}

let saved: typeof globalThis.XMLHttpRequest;
beforeEach(() => {
    saved = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = DeadXhr as unknown as typeof globalThis.XMLHttpRequest;
});
afterEach(() => {
    globalThis.XMLHttpRequest = saved;
});

const pic = (n: string) => new File([n], `${n}.png`, { type: 'image/png' });

describe('the slot of a scheduled file', () => {
    it('is asked with the time it goes', async () => {
        const { store, backend, slots } = await boot();
        store.sendFile([pic('a')], { at: AT });
        await until(() => slots.length === 1);
        expect(slots[0]).toMatchObject({ chat: PAVEL, name: 'a.png', at: AT });
        await backend.stop();
    });

    it('is asked with the time for each file of a scheduled album', async () => {
        const { store, backend, slots } = await boot();
        store.sendAlbum([pic('a'), pic('b')], 'trip', '', [], { at: AT });
        await until(() => slots.length === 2);
        expect(slots.map((s) => s.at)).toEqual([AT, AT]);
        await backend.stop();
    });

    it('is asked without one for an ordinary send', async () => {
        const { store, backend, slots } = await boot();
        store.sendFile([pic('a')]);
        store.sendAlbum([pic('b'), pic('c')], 'trip');
        await until(() => slots.length === 3);
        for (const s of slots) expect(s).not.toHaveProperty('at');
        await backend.stop();
    });
});

/*
 * A PUT into a gateway's slot that failed (not the user's cancel) is tried
 * once more in the account's own service (`upload_slot -own`, libtacky
 * 1.2.14), encrypted where that slot says so, as libtacky's own upload
 * falls back; a chat with no gateway, or a scheduled file, is not.
 */
describe('a failed PUT into a gateway slot', () => {
    const GW: UploadSlot = { put_url: 'https://tg.example/u/put', get_url: 'https://tg.example/u/get', headers: [], max_file_size: 0, encrypt: false };
    const OWN: UploadSlot = { put_url: 'https://up.example/put', get_url: 'https://up.example/get', headers: [], max_file_size: 0, encrypt: true };

    /** A backend answering `upload_slot` with the gateway's slot, or with `own` the account's. */
    async function api() {
        const asked: Array<Record<string, unknown>> = [];
        const sent: OutboundFrame[] = [];
        let onFrame: ((f: InboundFrame) => void) | null = null;
        const transport: Transport = {
            async start(fn) {
                onFrame = fn;
            },
            async stop() {
                onFrame = null;
            },
            send(frame) {
                sent.push(frame);
                const [module, method, args, token] = frame as [string, string, Record<string, unknown>, number | undefined];
                if (token === undefined) return;
                let result: unknown = null;
                if (`${module}.${method}` === 'message.upload_slot') {
                    asked.push(args);
                    result = args.own ? OWN : GW;
                }
                queueMicrotask(() => onFrame?.(['result', token, result as never]));
            },
        };
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        return { api: new TackyApi(backend), asked, sent };
    }

    /** PUTs recorded; `fail` says which urls answer 503. */
    function xhr(fail: (url: string) => boolean) {
        const puts: Array<{ url: string; body: unknown }> = [];
        class Xhr extends DeadXhr {
            #url = '';
            override open(_m: string, url: string) {
                this.#url = url;
            }
            override send(body: unknown) {
                // Only this suite's slots: a store of the cases above may still be at its own.
                if (this.#url.startsWith('https://')) puts.push({ url: this.#url, body });
                queueMicrotask(() => {
                    this.status = fail(this.#url) ? 503 : 201;
                    this.dispatch('load');
                });
            }
        }
        globalThis.XMLHttpRequest = Xhr as unknown as typeof globalThis.XMLHttpRequest;
        return puts;
    }

    const doc = () => new File(['hello there'], 'notes.pdf', { type: 'application/pdf' });

    it('goes to the account own service, encrypted, once', async () => {
        const { api: a, asked } = await api();
        const puts = xhr((u) => u === GW.put_url);
        const url = await uploadAndSend(a, 'me@h', 'bob@tg.example', doc(), { gateway: true });
        expect(asked.map((x) => x.own ?? false)).toEqual([false, true]);
        expect(puts.map((p) => p.url)).toEqual([GW.put_url, OWN.put_url]);
        // The second body is the ciphertext, the file's 11 bytes and GCM's tag.
        expect((puts[1]!.body as ArrayBuffer).byteLength).toBe(11 + 16);
        expect(url.startsWith('aesgcm://up.example/get#')).toBe(true);
    });

    it('fails when the own service fails too, asking no third time', async () => {
        const { api: a, asked, sent } = await api();
        const puts = xhr(() => true);
        await expect(uploadAndSend(a, 'me@h', 'bob@tg.example', doc(), { gateway: true })).rejects.toThrow('503');
        expect(asked).toHaveLength(2);
        expect(puts).toHaveLength(2);
        expect(sent.some((f) => f[1] === 'send_file')).toBe(false);
    });

    it('is not tried again for a chat with no gateway, nor a scheduled file', async () => {
        const { api: a, asked } = await api();
        const puts = xhr(() => true);
        await expect(uploadAndSend(a, 'me@h', 'bob@h', doc())).rejects.toThrow('503');
        await expect(uploadAndSend(a, 'me@h', 'bob@tg.example', doc(), { gateway: true, at: AT })).rejects.toThrow('503');
        expect(asked.map((x) => x.own ?? false)).toEqual([false, false]);
        expect(puts).toHaveLength(2);
    });

    it('is not tried again after the user cancelled it', async () => {
        const { api: a, asked } = await api();
        const abort = new AbortController();
        class Hang extends DeadXhr {
            override send() {
                abort.abort();
            }
            override abort() {
                this.dispatch('abort');
            }
        }
        globalThis.XMLHttpRequest = Hang as unknown as typeof globalThis.XMLHttpRequest;
        await expect(uploadAndSend(a, 'me@h', 'bob@tg.example', doc(), { gateway: true, signal: abort.signal })).rejects.toThrow();
        expect(asked).toHaveLength(1);
    });
});
