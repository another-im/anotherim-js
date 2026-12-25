// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { UploadSlot } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { uploadAndSend } from '../src/state/uploads.js';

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

/*
 * A PUT into a gateway's slot that failed (not the user's cancel) is tried
 * once more in the account's own service (`upload_slot -own`, libtacky
 * 1.2.14), encrypted where that slot says so, as libtacky's own upload
 * falls back; a chat with no gateway is not.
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
        const url = await uploadAndSend(a, 'me@h', 'bob@tg.example', doc(), { gateway: true, handOver: async (call) => (a.withLink(call), true) });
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

    it('is not tried again for a chat with no gateway', async () => {
        const { api: a, asked } = await api();
        const puts = xhr(() => true);
        await expect(uploadAndSend(a, 'me@h', 'bob@h', doc())).rejects.toThrow('503');
        expect(asked.map((x) => x.own ?? false)).toEqual([false]);
        expect(puts).toHaveLength(1);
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
