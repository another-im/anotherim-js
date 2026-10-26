import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/overlays.js';

/*
 * The views2 coverage tests' rig: a store over the mock backend, the calls
 * the page made, and the overlays a sheet opens in.
 */

export interface Rig {
    store: Store;
    backend: Backend;
    transport: MockTransport;
    acc: string;
    /** Every request and notify the page sent, in order. */
    sent: Array<{ m: string; n: string; a: Args }>;
    stop: () => Promise<void>;
}

export async function rig(options: ConstructorParameters<typeof MockTransport>[0] = {}): Promise<Rig> {
    const transport = new MockTransport({ autoScript: false, ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Rig['sent'] = [];
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        sent.push({ m, n, a: (a ?? {}) as Args });
        notify(m, n, a);
    };
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a?: Args) => {
        sent.push({ m, n, a: (a ?? {}) as Args });
        return request(m, n, a);
    }) as Backend['request'];
    return { store, backend, transport, acc: store.state.activeAccount, sent, stop: () => backend.stop() };
}

/** Wait until `test` holds (or `ms` pass), polling. */
export async function until(test: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** The overlays, in the body, over this store. */
export async function overlaysFor(store: Store): Promise<AimOverlays> {
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    await overlays.updateComplete;
    return overlays;
}

/** The element a sheet kind drew in the overlays, rendered. */
export async function sheetEl<T extends HTMLElement>(overlays: AimOverlays, tag: string): Promise<T> {
    await overlays.updateComplete;
    await until(() => !!overlays.shadowRoot!.querySelector(tag));
    const el = overlays.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el;
}

/** A Lit element's shadow root, after it has rendered. */
export async function shadow(el: HTMLElement): Promise<ShadowRoot> {
    await (el as HTMLElement & { updateComplete?: Promise<unknown> }).updateComplete;
    return el.shadowRoot!;
}

/** Type into an input (or textarea) as the user does. */
export function type(input: Element | null | undefined, value: string): void {
    const el = input as HTMLInputElement;
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
}

/** The sent calls named `m.n`. */
export function calls(r: Rig, m: string, n: string) {
    return r.sent.filter((s) => s.m === m && s.n === n);
}
