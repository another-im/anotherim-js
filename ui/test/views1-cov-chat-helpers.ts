import { vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { ChatEntry, Message } from '../src/protocol/model.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { noticeFor } from '../src/state/calls.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/message-row.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimOverlays } from '../src/views/overlays.js';

/*
 * The open chat page over the mock backend, for the views1 coverage tests
 * of views/chat-view.ts: the same walk as chat-view.test.ts's `page`, with
 * a transport that can answer `message own_read` with a read point, a hand
 * on what the view is given for its chat, and the feed laid out in fixed
 * rows where a test asks (happy-dom lays nothing out).
 */

export const ACC = 'ann@another.im';
export const PAVEL = 'pavel@another.im';
export const MIRA = 'mira@example.org';
export const ROOM = 'tacky@conference.another.im';

export const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** The mock, with `own_read` answered from `readPoint` when it is set and every frame sent kept. */
export class TappedTransport implements Transport {
    #inner: MockTransport;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    readPoint = 0;
    sent: OutboundFrame[] = [];
    constructor(inner = new MockTransport({ autoScript: false })) {
        this.#inner = inner;
    }
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
        return this.#inner.start(onFrame);
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const [module, method, , token] = frame as unknown as [string, string, unknown, number | undefined];
        if (this.readPoint && module === 'message' && method === 'own_read' && token !== undefined) {
            const answer = { timestamp: this.readPoint, unread: 0 } as unknown as JsonValue;
            queueMicrotask(() => this.#onFrame?.(['result', token, answer]));
            return;
        }
        this.#inner.send(frame);
    }
    stop() {
        this.#onFrame = null;
        return this.#inner.stop();
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
    /** The args of every frame sent for `module.method`. */
    calls(module: string, method: string): Args[] {
        return this.sent.filter((f) => f[0] === module && f[1] === method).map((f) => (f[2] ?? {}) as Args);
    }
}

let stamp = 1_950_000_000_000_000;

/** A message newer than any of the mock's, `from_jid` set. */
export function message(from: string, over: Partial<Message> = {}): Message {
    return {
        timestamp: (stamp += 1_000_000),
        is_outgoing: false,
        from_jid: from,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'one more' },
        ...over,
    };
}

export interface PageOptions {
    /** The chat to open first; none when ''. */
    jid?: string;
    /** What the view is given for the open chat, from the store's row. */
    chat?: (c: ChatEntry) => ChatEntry;
    /** Every row `rowPx` tall in a `viewPx` viewport, so the feed scrolls. */
    rowPx?: number;
    viewPx?: number;
    readPoint?: number;
}

export async function chatPage(o: PageOptions = {}) {
    const transport = new TappedTransport();
    transport.readPoint = o.readPoint ?? 0;
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const view = document.createElement('aim-chat-view') as AimChatView;
    const patch = o.chat ?? ((c: ChatEntry) => c);
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        const c = s.chats.find((x) => x.jid === s.openChat);
        view.chat = c ? patch(c) : null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.callNotice = noticeFor(s.callNotices, s.activeAccount, s.openChat);
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.appendChild(overlays);
    await overlays.updateComplete;

    let top = 0;
    const scroller = () => view.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const geometry = () => {
        if (!o.rowPx) return;
        const s = scroller() as HTMLElement & { faked?: boolean };
        if (!s || s.faked) return;
        s.faked = true;
        const row = o.rowPx;
        const viewPx = o.viewPx ?? 300;
        Object.defineProperty(s, 'scrollHeight', { get: () => s.querySelectorAll('[data-ts]').length * row, configurable: true });
        Object.defineProperty(s, 'clientHeight', { get: () => viewPx, configurable: true });
        Object.defineProperty(s, 'scrollTop', {
            get: () => top,
            set: (v: number) => (top = Math.max(0, Math.min(v, s.scrollHeight - viewPx))),
            configurable: true,
        });
        s.scrollTo = (x?: ScrollToOptions | number) => {
            s.scrollTop = typeof x === 'number' ? x : (x?.top ?? 0);
        };
    };
    const open = async (jid: string) => {
        void store.openChat(jid);
        await view.updateComplete;
        geometry();
        await settle(30);
        await settle(30);
        await view.updateComplete;
    };
    if (o.jid !== '') await open(o.jid ?? PAVEL);

    const root = view.shadowRoot!;
    const rows = () => [...root.querySelectorAll<AimMessageRow>('aim-message-row')];
    const rowOf = (ts: number) => rows().find((r) => r.message?.timestamp === ts)!;
    const arrive = async (jid: string, m: Message) => {
        transport.event('message', 'New', { acc: ACC, jid, timestamp: m.timestamp, message: m as unknown as JsonValue });
        await settle();
        await view.updateComplete;
    };
    /** An event from inside the feed, as a row sends it. */
    const fromFeed = (type: string, detail: unknown) => {
        const target = rows()[0] ?? scroller();
        const e = new CustomEvent(type, { detail, bubbles: true, composed: true, cancelable: true });
        target.dispatchEvent(e);
        return e;
    };
    const done = async () => {
        await backend.stop();
        view.remove();
        overlays.remove();
        vi.restoreAllMocks();
    };
    return { store, backend, transport, view, overlays, root, scroller, open, rows, rowOf, arrive, fromFeed, done, scrollTop: () => top };
}

/** An XHR that never answers: the page's picture and sticker fetches go nowhere (protocol/http.ts). */
class SilentXhr {
    upload = { addEventListener() {} };
    responseType = '';
    timeout = 0;
    open() {}
    setRequestHeader() {}
    addEventListener() {}
    send() {}
    abort() {}
}

/** Keep the page off the network; returns the undo. */
export function quietNetwork(): () => void {
    const saved = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = SilentXhr as unknown as typeof globalThis.XMLHttpRequest;
    return () => (globalThis.XMLHttpRequest = saved);
}
