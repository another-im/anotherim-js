import { vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { MediaEngine } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import type { AimCallDock } from '../src/views/call-dock.js';
import type { AimCallView } from '../src/views/call-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import type { AimSheet } from '../src/views/sheet.js';
import '../src/views/calls.js';
import '../src/views/call-dock.js';
import '../src/views/overlays.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * The views1 coverage tests' call rig: a store over a fake transport that
 * answers what `Store.begin` and the device reads ask, with the dock and the
 * overlays mounted, so a `calls` event opens the call sheet as in the app.
 */

export const CALL_ACC = 'ann@example.test';
export const CALL_PEER = 'pavel@example.test';

/** Answers what `Store.begin` and the device reads ask; `answers` overrides or adds. */
export class CallBootTransport extends FakeTransport {
    answers: Record<string, JsonValue | Error> = {};
    constructor(private readonly engine: MediaEngine) {
        super();
    }
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const base: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': this.engine,
            'account.list': [CALL_ACC],
            'audio.enumerate_devices': { capture: [], playback: [] },
            'video.enumerate_cameras': [],
            'audio.get_volume': 0.8,
            'chatlist.get': [{ jid: CALL_PEER, name: 'Pavel', source: 'roster', last_activity: 1, callable: true }],
        };
        const key = `${module}.${method}`;
        const custom = this.answers[key];
        if (custom instanceof Error) {
            queueMicrotask(() => this.deliver(['error', token, custom.message]));
            return;
        }
        const value = custom !== undefined ? custom : key in base ? base[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

/** The call sheet over one booted store, as `test/call-views.test.ts` mounts it. */
export async function callWindow(engine: MediaEngine = 'native') {
    const transport = new CallBootTransport(engine);
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    const dock = document.createElement('aim-call-dock') as AimCallDock;
    dock.store = store;
    document.body.appendChild(dock);
    await dock.updateComplete;
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.appendChild(overlays);
    await overlays.updateComplete;
    const settle = async () => {
        await dock.updateComplete;
        await overlays.updateComplete;
        if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(1);
        else await flush();
        await dock.updateComplete;
        await overlays.updateComplete;
    };
    const view = () => overlays.shadowRoot!.querySelector<AimSheet>('[data-kind=call] aim-sheet')?.querySelector('aim-call-view') as AimCallView | null;
    const root = () => view()!.shadowRoot!;
    /** An outgoing call to the peer, connected. */
    const connected = async (sid = 's') => {
        transport.event('calls', 'Outgoing', { acc: CALL_ACC, sid, to: CALL_PEER });
        transport.event('calls', 'Active', { acc: CALL_ACC, sid });
        await settle();
    };
    return { transport, backend, store, dock, overlays, settle, view, root, connected };
}
