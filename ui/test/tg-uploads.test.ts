// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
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
    open() {}
    setRequestHeader() {}
    addEventListener(...a: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...a);
    }
    removeEventListener(...a: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...a);
    }
    send() {
        queueMicrotask(() => this.#target.dispatchEvent(new Event('error')));
    }
    abort() {}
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
