// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { CallLogState, Message } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import '../src/views/calls-sheet.js';
import { CALLS_PAGE, type AimCallsSheet, type CallRow } from '../src/views/calls-sheet.js';
import { WAIT } from './timing.js';

/*
 * The Calls sheet's log while it changes under it: a call ending while the
 * log is being read is read once more, and a page back that fails keeps
 * what is shown and offers no more.
 */

class TapTransport extends MockTransport {
    #onFrame: ((frame: InboundFrame) => void) | undefined;
    override start(onFrame: (frame: InboundFrame) => void): Promise<void> {
        this.#onFrame = onFrame;
        return super.start(onFrame);
    }
    event(module: string, name: string, args: Record<string, JsonValue>): void {
        this.#onFrame?.(['event', module, name, args]);
    }
}

const NOW = Date.now() * 1000;
const MIN = 60_000_000;

function row(ago: number, state: CallLogState = 'ended'): CallRow {
    return {
        timestamp: NOW - ago * MIN,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'call', state, direction: 'in', video: false, duration_ms: 1000, sid: `s${ago}`, reason: '' },
        chat_jid: 'pavel@another.im',
    } as Message & { chat_jid: string };
}

async function sheet(history: (args: unknown) => Promise<unknown>) {
    const transport = new TapTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const spy = vi.spyOn(store.api.wire.calls, 'history').mockImplementation(history as never);
    const el = document.createElement('aim-calls-sheet') as AimCallsSheet;
    el.store = store;
    el.acc = ACCOUNT;
    document.body.replaceChildren(el);
    await el.updateComplete;
    return { backend, transport, store, el, root: el.shadowRoot!, spy };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
});

describe('the Calls sheet, as the log changes', () => {
    it('a call that ends while the log is read is read once more, and the newer log is shown', async () => {
        let release!: (rows: CallRow[]) => void;
        const first = new Promise<CallRow[]>((r) => (release = r));
        const answers = [first, Promise.resolve([row(0, 'missed'), row(5)])];
        const { backend, transport, el, root, spy } = await sheet(() => answers.shift() ?? Promise.resolve([]));
        expect(root.querySelector('.empty')!.textContent).toBe('Loading…');
        transport.event('calls', 'Ended', { acc: ACCOUNT, sid: 'x' });
        // Another account's ending is not ours.
        transport.event('calls', 'Ended', { acc: 'someone@else', sid: 'y' });
        release([row(5)]);
        await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2), WAIT);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelectorAll('li.call')).toHaveLength(2);
        }, WAIT);
        await backend.stop();
    });

    it('a page back that fails keeps the rows and offers no more', async () => {
        const page = Array.from({ length: CALLS_PAGE }, (_, i) => row(i + 1));
        const answers: Array<() => Promise<CallRow[]>> = [async () => page, async () => Promise.reject(new Error('store shut'))];
        const { backend, el, root } = await sheet(() => answers.shift()!());
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.load-more')).not.toBeNull();
        }, WAIT);
        root.querySelector<HTMLButtonElement>('.load-more')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.load-more')).toBeNull();
        }, WAIT);
        expect(root.querySelectorAll('li.call')).toHaveLength(CALLS_PAGE);
        await backend.stop();
    });
});
