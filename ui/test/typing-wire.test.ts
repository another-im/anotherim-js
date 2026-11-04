// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { PAUSE_MS } from '../src/state/typing.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * The chat states that reach the wire while the reader types in the real
 * composer, and the header while the contact's own <composing/> stands (the
 * user, 2026-11-04: "when I'm typing a message and stop for a second, it
 * flip-flaps 'typing' / 'not typing' every 0.1 second. There should be a
 * grace period, like in Dino and Gajim"). Keystrokes 100 ms apart, a
 * one-second stop, more keystrokes: one <composing/> and nothing else until
 * PAUSE_MS of quiet, then one <paused/>; and the contact's typing line is
 * drawn once and stays through every redraw our keystrokes cause.
 */

const PAVEL = 'pavel@another.im';

class Tapped implements Transport {
    #inner: MockTransport;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    sent: { at: number; frame: OutboundFrame }[] = [];
    constructor(inner: MockTransport) {
        this.#inner = inner;
    }
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
        return this.#inner.start(onFrame);
    }
    send(frame: OutboundFrame) {
        this.sent.push({ at: Date.now(), frame });
        this.#inner.send(frame);
    }
    stop() {
        return this.#inner.stop();
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
}

afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
});

describe('the wire while typing in the composer', () => {
    it('one composing for keystrokes 100 ms apart and a one-second stop; paused only after PAUSE_MS; the header line never blinks', async () => {
        const transport = new Tapped(new MockTransport({ autoScript: false }));
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = store.state;
            view.acc = s.activeAccount;
            view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            view.messages = s.messages;
        };
        view.store = store;
        draw();
        store.subscribe(draw);
        document.body.append(view);
        await view.updateComplete;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
        const t0 = Date.now();
        const area = () => view.shadowRoot!.querySelector('aim-composer')!.shadowRoot!.querySelector('textarea')!;
        const header = () => view.shadowRoot!.querySelector('header .under')?.textContent?.replace(/\s+/gu, ' ').trim() ?? '';
        // Every change of the line under the name, sampled each 20 ms.
        const lines: string[] = [];
        const look = () => {
            const h = header();
            if (lines[lines.length - 1] !== h) lines.push(h);
        };
        const step = async (ms: number) => {
            for (let i = 0; i < ms; i += 20) {
                await vi.advanceTimersByTimeAsync(20);
                await view.updateComplete;
                look();
            }
        };
        const type = async (word: string) => {
            for (const ch of word) {
                const el = area();
                el.value += ch;
                el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
                await step(100);
            }
        };
        const states = () =>
            transport.sent
                .filter(({ frame }) => frame[0] === 'message' && frame[1] === 'chat_state')
                .map(({ at, frame }) => ({ at: at - t0, state: (frame[2] as { state: string }).state }));

        // The contact is typing too, as the user's chat with them often is.
        transport.event('message', 'ChatState', { acc: store.state.activeAccount, jid: PAVEL, state: 'composing' });
        await step(20);
        await type('hello wor');
        await step(1000);
        await type('ld again');
        await step(1000);
        expect(states().map((s) => s.state)).toEqual(['composing']);
        expect(lines).toEqual(['typing']);
        // The quiet goes on: one paused, PAUSE_MS after the last keystroke.
        const last = Date.now() - 1000;
        await step(PAUSE_MS);
        expect(states().map((s) => s.state)).toEqual(['composing', 'paused']);
        expect(states()[1]!.at - (last - t0)).toBeGreaterThanOrEqual(PAUSE_MS - 100);
        // Typing again: composing once more, and no other state.
        await type('!');
        expect(states().map((s) => s.state)).toEqual(['composing', 'paused', 'composing']);
        await backend.stop();
    }, 20000);
});
