// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { messageAttachments } from '../src/protocol/model.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { WAIT } from './timing.js';

/*
 * The owner, 2026-12-03: our own pictures in the thread pane waited behind a
 * Download tap while the timeline showed them. The pane's history had none
 * of the timeline's fetching hooks (`Store.sideHistoryHooks`): its rows'
 * pictures are fetched as the timeline's are, our own always.
 */

const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;

async function until(test: () => boolean, ms = WAIT.timeout): Promise<void> {
    const end = Date.now() + ms;
    while (!test() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('our own picture in the thread pane', () => {
    it('is fetched by itself once it lands, never left behind a tap', async () => {
        const backend = new Backend(new MockTransport({ autoScript: false, hostUploads: true }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        store.settings.set(USE_THREADS, '1');
        await store.openChat(MIRA);
        const th = threads(store);
        th.openPane('oid-mallard', '', ROOT);
        await until(() => th.history.state.messages.length > 0);
        th.attach([new File([new Uint8Array([1, 2, 3])], 'mine.png', { type: 'image/png' })]);
        th.send();
        const landed = () =>
            th.history.state.messages.find((m) => m.is_outgoing && messageAttachments(m).some((a) => a.name === 'mine.png' && a.url));
        await until(() => !!landed());
        const url = messageAttachments(landed()!)[0]!.url;
        // Not in the timeline: the pane alone holds the row.
        expect(store.history.state.messages.some((m) => messageAttachments(m).some((a) => a.url === url))).toBe(false);
        await until(() => !!store.state.transfers[url] && store.state.transfers[url]!.state !== 'idle');
        expect(store.state.transfers[url]?.state).not.toBe('idle');
        expect(store.state.transfers[url]).toBeDefined();
        await backend.stop();
    });

    it('sent from another device of ours (a carbon, the archive) is fetched by itself too; theirs waits under the policy', async () => {
        class Tap extends MockTransport {
            frame: ((f: InboundFrame) => void) | null = null;
            override start(onFrame: (f: InboundFrame) => void) {
                this.frame = onFrame;
                return super.start(onFrame);
            }
        }
        const transport = new Tap({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        store.settings.set(USE_THREADS, '1');
        // Nothing of anybody else's comes by itself.
        store.settings.set('attachment_autofetch', 'never');
        await store.openChat(MIRA);
        const th = threads(store);
        th.openPane('oid-mallard', '', ROOT);
        await until(() => th.history.state.messages.length > 0);
        const row = (ts: number, outgoing: boolean, url: string) => ({
            id: `m-${ts}`,
            timestamp: ts,
            is_outgoing: outgoing,
            from_jid: outgoing ? 'ann@another.im' : MIRA,
            jid: MIRA,
            server_status: '',
            thread: 'oid-mallard',
            thread_root_ts: ROOT.timestamp,
            content: { type: 'media', body: '', attachments: [{ url, type: 'image', name: 'p.png', mime: 'image/png', size: 100 }] },
        });
        const now = Date.now() * 1000;
        const ours = 'https://another.im/upload/ours.png';
        const theirs = 'https://another.im/upload/theirs.png';
        for (const m of [row(now, true, ours), row(now + 1, false, theirs)]) {
            transport.frame!(['event', 'message', 'New', { acc: 'ann@another.im', jid: MIRA, message: m as unknown as JsonValue }]);
        }
        await until(() => th.history.state.messages.some((m) => m.timestamp === now + 1));
        // The pane's rows, not the timeline's.
        expect(store.history.state.messages.some((m) => m.timestamp >= now)).toBe(false);
        await until(() => !!store.state.transfers[ours]);
        expect(store.state.transfers[ours]?.state).not.toBe('idle');
        await until(() => !!store.state.transfers[theirs]);
        expect(store.state.transfers[theirs]?.state).toBe('idle');
        await backend.stop();
    });
});
