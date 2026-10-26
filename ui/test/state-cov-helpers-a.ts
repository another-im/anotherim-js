import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { WAIT } from './timing.js';

/*
 * The state coverage tests' own rig (fork A): the mock backend with a way
 * to hand the page an event of the test's own, every frame the page sent
 * kept, and a store begun over it.
 */

export class ProbeTransport extends MockTransport {
    frames: OutboundFrame[] = [];
    #deliver: ((f: InboundFrame) => void) | null = null;

    override async start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#deliver = onFrame;
        return super.start(onFrame);
    }

    override send(frame: OutboundFrame): void {
        this.frames.push(frame);
        super.send(frame);
    }

    /** An event as the backend would emit it. */
    event(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#deliver?.(['event', module, name, args]);
    }

    /** Frames sent for `module.method`, their args. */
    sentArgs(module: string, method: string): Args[] {
        return this.frames.filter((f) => f[0] === module && f[1] === method).map((f) => (f[2] ?? {}) as Args);
    }
}

export async function rig(options: ConstructorParameters<typeof MockTransport>[0] = {}) {
    const transport = new ProbeTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { transport, backend, store, acc: store.state.activeAccount, stop: () => backend.stop() };
}

export type Rig = Awaited<ReturnType<typeof rig>>;

export async function until(test: () => boolean, ms = WAIT.timeout): Promise<void> {
    const end = Date.now() + ms;
    while (!test()) {
        if (Date.now() > end) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** A stand-in for XMLHttpRequest, the page's own PUT and GET. */
export class FakeXhr {
    static calls: Array<{ method: string; url: string }> = [];
    static answer: (x: FakeXhr) => void = (x) => x.finish(201);
    status = 0;
    statusText = '';
    response: ArrayBuffer | null = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    #target = new EventTarget();
    #call = { method: '', url: '' };
    open(method: string, url: string) {
        this.#call = { method, url };
    }
    setRequestHeader() {}
    getResponseHeader() {
        return null;
    }
    addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...args);
    }
    removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...args);
    }
    send() {
        FakeXhr.calls.push(this.#call);
        queueMicrotask(() => FakeXhr.answer(this));
    }
    abort() {
        this.#target.dispatchEvent(new Event('abort'));
    }
    finish(status: number) {
        this.status = status;
        this.#target.dispatchEvent(new Event('load'));
    }
    fail() {
        this.#target.dispatchEvent(new Event('error'));
    }
}

const savedXhr = globalThis.XMLHttpRequest;
export function installXhr(): void {
    FakeXhr.calls = [];
    FakeXhr.answer = (x) => x.finish(201);
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
}
export function restoreXhr(): void {
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = savedXhr;
}
