// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { httpGet } from '../src/protocol/http.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { thumbnail } from '../src/protocol/thumbs.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { WAIT } from './timing.js';

/*
 * A picture already drawn stays the element it is (the user, 2026-10-25,
 * on the desktop 0.7.1-dev build: "when open a chat (i tried chat with
 * myself) - the attachment previews are in place. but then it blinks with
 * blue for 0.5 sec and then shows again").
 *
 * Our own pictures were wanted as a reader's ask (`auto: false`), so the
 * thumbnail kept from the last time never drew them: every open read the
 * original again (the backend's `file read -path`, or the cache) and
 * decoded it, the row going from the message's own wire thumbnail to
 * `active` and back to `done`. And the row drew `active` in another form
 * (the picture inside a frame with the bar) than the bare picture before
 * and after, so lit tore the <img> down twice: the bubble's own fill showed
 * through each new, still-decoding element. Now a row's own ask draws the
 * kept thumbnail as the policy's does, and the picture is one element in
 * one frame whatever its transfer says.
 */

vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpGet: vi.fn(async () => {
        // A read that takes the time a real one does, so each state is drawn.
        await new Promise((r) => setTimeout(r, 120));
        return new Uint8Array([9, 9, 9]).buffer;
    }),
}));

let decoded = 0;
vi.mock('../src/protocol/thumbs.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/thumbs.js')>()),
    thumbnail: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 60));
        return {
            src: `blob:scaled-${++decoded}`,
            blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
            width: 1080,
            height: 2400,
            original: false,
        };
    }),
}));

const PAVEL = 'pavel@another.im';
const PIC = 'https://upload.another.im/mock/self.png';
/** The wire thumbnail our own row carries, as the desktop shell sends one by path. */
const WIRE = 'data:image/png;base64,iVBORw0KGgo=';

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

async function boot() {
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? ({ jid: s.openChat, name: '', groupchat: false } as never);
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.direct = s.direct;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const stop = async () => {
        view.remove();
        await backend.stop();
    };
    return { store, view, stop };
}

/** The picture of the newest row, as drawn: its <img>, or the placeholder in its place. */
function shown(view: AimChatView): Element | null {
    const rows = [...view.shadowRoot!.querySelectorAll('aim-message-row')];
    const row = rows.filter((r) => (r as unknown as { message?: { is_outgoing?: boolean } }).message?.is_outgoing).at(-1);
    return row?.shadowRoot?.querySelector('img.shot, .shot--waiting') ?? null;
}

/**
 * Open `jid` and watch the picture for `ms`: every element it was drawn as
 * and every src that element had, from the first paint on.
 */
async function watchOpen(store: Store, view: AimChatView, jid: string, ms: number) {
    const elements: Element[] = [];
    const srcs: string[] = [];
    let blanks = 0;
    const sample = () => {
        const el = shown(view);
        if (!el) return;
        if (el !== elements.at(-1)) elements.push(el);
        const src = el instanceof HTMLImageElement ? (el.getAttribute('src') ?? '') : '';
        if (!src) blanks++;
        if (src && src !== srcs.at(-1)) srcs.push(src);
    };
    const opened = store.openChat(jid);
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        await view.updateComplete;
        await Promise.all(
            [...view.shadowRoot!.querySelectorAll('aim-message-row')].map(
                (r) => (r as unknown as { updateComplete: Promise<unknown> }).updateComplete,
            ),
        );
        sample();
        await new Promise((r) => setTimeout(r, 2));
    }
    await opened;
    return { elements, srcs, blanks };
}

beforeEach(() => {
    decoded = 0;
    vi.mocked(httpGet).mockClear();
    vi.mocked(thumbnail).mockClear();
});

afterEach(() => {
    document.body.innerHTML = '';
});

describe('a picture of ours in the chat with oneself, across the chat being opened', () => {
    it('is one element from its first paint, through its copy landing and the receipts after', async () => {
        const { store, view, stop } = await boot();
        store.api.messageSendFile(ACCOUNT, ACCOUNT, {
            url: PIC,
            name: 'self.png',
            size: 900_000,
            mime: 'image/png',
            thumb: WIRE,
            thumbWidth: 72,
            thumbHeight: 160,
        });
        await until(() => store.state.chats.some((c) => c.jid === ACCOUNT));
        await store.openChat(PAVEL);

        // The first open in this run: the wire thumbnail, then the copy
        // made from the bytes -- in the one element; the Confirmed and the
        // delivered receipt that follow change nothing in it.
        const first = await watchOpen(store, view, ACCOUNT, 1500);
        // Both came while it was watched.
        expect(store.state.messages.at(-1)).toMatchObject({
            server_status: '',
            remote_status: 'delivered',
        });
        expect(first.blanks).toBe(0);
        expect(first.elements).toHaveLength(1);
        expect(first.elements[0]).toBeInstanceOf(HTMLImageElement);
        expect(first.srcs[0]).toBe(WIRE);
        expect(first.srcs.at(-1)).toMatch(/^blob:/);
        expect(thumbnail).toHaveBeenCalledTimes(1);

        // Away and back: drawn from the kept thumbnail at once -- nothing
        // read, fetched or decoded again, and never torn down.
        await store.openChat(PAVEL);
        const fetches = vi.mocked(httpGet).mock.calls.length;
        const again = await watchOpen(store, view, ACCOUNT, 400);
        expect(again.blanks).toBe(0);
        expect(again.elements).toHaveLength(1);
        expect(again.srcs).toHaveLength(1);
        expect(again.srcs[0]).toMatch(/^blob:/);
        expect(thumbnail).toHaveBeenCalledTimes(1);
        expect(vi.mocked(httpGet).mock.calls.length).toBe(fetches);
        await stop();
    });
});
