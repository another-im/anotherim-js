// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { canRetry } from '../src/views/chat-actions.js';
import { tickStatus } from '../src/views/chat-list.js';
import { deliveryStatus } from '../src/views/message-row.js';
import { WAIT } from './timing.js';

/**
 * A room that takes a user's messages no faster than its server lets it
 * refuses what comes too soon, with a word that means "later": libtacky keeps
 * such a row pending and sends it again. While it waits it is a message on
 * its way: no red mark, no Retry, though the server had acked it before the
 * room refused it. Given up, it fails as ever, and Retry sends it.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const WORDS = 'Traffic rate limit is exceeded';

async function until(done: () => unknown, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

/** The mock, told what to say of a row: its own words on a send are kept back. */
class Told extends MockTransport {
    #hear: ((f: InboundFrame) => void) | null = null;
    override start(onFrame: (f: InboundFrame) => void): Promise<void> {
        this.#hear = onFrame;
        return super.start((f) => {
            if (f[0] === 'event' && f[1] === 'message' && (f[2] === 'Confirmed' || f[2] === 'Status')) return;
            onFrame(f);
        });
    }
    say(name: string, args: Args): void {
        this.#hear?.(['event', 'message', name, args] as unknown as InboundFrame);
    }
}

describe('a room that takes messages only so fast', () => {
    let el: AimChatView;
    let store: Store;
    let told: Told;
    let sent: Array<[string, Args]>;
    beforeEach(async () => {
        localStorage.clear();
        document.body.innerHTML = '';
        told = new Told();
        const backend = new Backend(told, { timeoutMs: 2000 });
        await backend.start();
        store = new Store(backend);
        await store.begin();
        await store.openChat(ROOM);
        sent = [];
        const notify = backend.notify.bind(backend);
        backend.notify = (m, n, a) => {
            sent.push([`${m}.${n}`, (a ?? {}) as Args]);
            notify(m, n, a);
        };
        const request = backend.request.bind(backend);
        backend.request = ((m: string, n: string, a: Args = {}) => {
            sent.push([`${m}.${n}`, a]);
            return request(m, n, a as never);
        }) as typeof backend.request;
        el = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            el.acc = store.state.activeAccount;
            el.chat = store.state.chats.find((c) => c.jid === store.state.openChat) ?? null;
            el.messages = store.state.messages;
        };
        el.store = store;
        draw();
        store.subscribe(draw);
        document.body.appendChild(el);
        await el.updateComplete;
    });
    afterEach(() => {
        document.body.innerHTML = '';
    });

    const ours = (body: string): Message => store.state.messages.find((m) => m.is_outgoing && m.content?.body === body)!;
    const rowOf = (body: string) => [...el.shadowRoot!.querySelectorAll('aim-message-row')].find((r) => r.message?.content?.body === body)!;
    const drawn = async (body: string) => {
        await el.updateComplete;
        const r = rowOf(body);
        await r.updateComplete;
        const q = (s: string) => r.shadowRoot!.querySelector(s);
        return { status: deliveryStatus(ours(body)), sending: !!q('[aria-label="Sending"]'), red: !!q('span.failed') || !!q('.failed-line'), retry: canRetry(ours(body)), list: tickStatus(ours(body)) };
    };
    const say = (name: string, body: string, args: Args) => {
        const m = ours(body);
        told.say(name, { acc: ACC, jid: ROOM, id: m.id ?? '', timestamp: m.timestamp, ...args } as Args);
    };
    const send = async (body: string) => {
        store.send(body);
        await until(() => ours(body) && rowOf(body));
    };
    const WAITS = { status: 'sending', sending: true, red: false, retry: false, list: 'pending' };

    it('shows a refused message as on its way until the room takes it', async () => {
        for (const w of ['one', 'two', 'three']) await send(w);
        // The server's ack, then the room's "later": pending again.
        say('Confirmed', 'two', { newtimestamp: ours('two').timestamp, server_status: '' });
        expect((await drawn('two')).status).toBe('sent');
        for (const w of ['two', 'three']) {
            say('Status', w, { server_status: 'pending', fail_reason: '' });
            expect(await drawn(w)).toEqual(WAITS);
        }
        say('Confirmed', 'two', { newtimestamp: ours('two').timestamp, server_status: '', server_id: 's2' });
        expect(await drawn('two')).toEqual({ status: 'sent', sending: false, red: false, retry: false, list: 'sent' });
        expect(await drawn('three')).toEqual(WAITS);
    });

    it('given up, it fails with the words of the server; Retry sends it, and it waits again without them', async () => {
        await send('late');
        say('Status', 'late', { server_status: 'pending', fail_reason: '' });
        say('Status', 'late', { server_status: 'failed', fail_reason: 'resource-constraint', error: WORDS });
        expect(await drawn('late')).toMatchObject({ status: 'failed', red: true, retry: true, list: 'failed' });
        const line = rowOf('late').shadowRoot!.querySelector('.failed-line')!;
        expect(line.textContent).toContain(WORDS);
        line.querySelector<HTMLButtonElement>('.retry-send')!.click();
        await until(() => sent.some(([n]) => n === 'message.resend'));
        say('Status', 'late', { server_status: 'pending', fail_reason: '' });
        expect(await drawn('late')).toEqual(WAITS);
    });

    it('a message that waits can be deleted here, and is gone', async () => {
        await send('unwanted');
        say('Status', 'unwanted', { server_status: 'pending', fail_reason: '' });
        const { deletableLocally, deleteLocally } = await import('../src/views/local-delete.js');
        const m = ours('unwanted');
        expect(deletableLocally(m)).toBe(true);
        await deleteLocally(store, ACC, [{ chat: ROOM, message: m }], { asked: true });
        await until(() => !ours('unwanted'));
        expect(sent.find(([n]) => n === 'message.delete')![1]).toMatchObject({ chat: ROOM });
    });
});
