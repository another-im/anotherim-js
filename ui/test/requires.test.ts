// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { featuresOfRefusal, refusalRequires } from '../src/protocol/requires.js';
import { missingFeatures, needsAppText } from '../src/state/requires.js';
import { mux } from '../src/state/mux.js';
import '../src/views/features.js';
import type { AimMuxRoom } from '../src/views/mux.js';
import { waitUntil } from './timing.js';

/*
 * A MUX channel that requires a feature this app lacks (its `requires`):
 * dimmed with "Needs a newer app.", never joined (protocol/requires.ts,
 * state/requires.ts, views/requires-gate.ts).
 */

const ACC = 'ann@another.im';
const FUTURE = 'another.future@mux.another.im';
const FUTURE_NS = 'https://ns.another.im/future/9';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

describe('a channel with requirements', () => {
    it('reads the refusals that name features', () => {
        expect(featuresOfRefusal(`missing_features\n${FUTURE_NS}\n`)).toEqual([FUTURE_NS]);
        expect(featuresOfRefusal(`no_muc_face: x\n${FUTURE_NS}`)).toEqual([FUTURE_NS]);
        expect(featuresOfRefusal('forbidden')).toBeNull();
        expect(refusalRequires({ room_error: 'not-acceptable', room_reason: `missing_features\n${FUTURE_NS}` })).toEqual([FUTURE_NS]);
        expect(needsAppText()).toBe('Needs a newer app.');
    });

    it('is dimmed on the room page with why, and never joined', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 4000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        backend.notify('mock', 'mux_room', {});
        await waitUntil(() => store.state.chats.some((c) => c.mux_room));
        backend.notify('mock', 'requires_channel', { jid: FUTURE, requires: [FUTURE_NS] });
        await mux(store).refreshChannels(ACC, MUX_ROOM);
        const listed = mux(store).channel(ACC, MUX_ROOM, FUTURE)!;
        expect(missingFeatures(store, ACC, listed)).toEqual([FUTURE_NS]);
        const el = document.createElement('aim-mux-room') as AimMuxRoom;
        Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        document.body.appendChild(el);
        await el.updateComplete;
        await waitUntil(() => {
            el.requestUpdate();
            return !!el.shadowRoot!.querySelector(`li[data-jid="${FUTURE}"] .l2`);
        });
        const li = el.shadowRoot!.querySelector(`li[data-jid="${FUTURE}"]`)!;
        expect(li.querySelector('.l2')!.textContent).toBe('Needs a newer app.');
        expect(li.querySelector<HTMLButtonElement>('button.pick')!.disabled).toBe(true);
        const asked: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (frame) => {
            const [module, method] = frame as unknown as [string, string];
            asked.push(`${module} ${method}`);
            send(frame);
        };
        await mux(store).openChannel(ACC, FUTURE);
        expect(asked.filter((x) => x === 'muc join')).toEqual([]);
        await backend.stop();
    });
});
