// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { sendOptions, spoilerArgs } from '../src/protocol/api.js';
import { messagePreview, quoteParts, spoilerWord, type Message } from '../src/protocol/model.js';
import { drafts } from '../src/state/drafts.js';
import { Notifications, keyFor, type Alert, type Notifier } from '../src/state/notifications.js';
import { Store } from '../src/state/store.js';
import { previewParts } from '../src/views/chat-list.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import { chatRow, seededStore } from './seeded-store.js';
import { waitUntil } from './timing.js';

/*
 * XEP-0382 spoiler messages, whole messages only (issue #217, libtacky's
 * `message send -spoiler -spoiler_hint`, Message.spoiler and spoiler_hint):
 * the send's arguments, the bubble veiled with its hint until tapped, and
 * the chat list, a reply's quote and a notification that never show the
 * hidden words.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.net';

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        id: 'm1',
        from_jid: MIRA,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'the butler did it' },
        ...over,
    } as Message;
}

/** A store on the mock with a chat open, every frame it sends kept. */
async function onMock(chat = PAVEL) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(chat);
    const sent: Array<[string, string, Args]> = [];
    const notify = backend.notify.bind(backend);
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'notify').mockImplementation((m, n, a) => {
        sent.push([m, n, a ?? {}]);
        notify(m, n, a);
    });
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    return { backend, store, frames };
}

describe('sending a spoiler', () => {
    it('puts spoiler and its hint on the wire only when it is one, never through sendOptions', () => {
        expect(spoilerArgs({})).toEqual({});
        expect(spoilerArgs({ spoiler: false, spoilerHint: 'x' })).toEqual({});
        expect(spoilerArgs({ spoiler: true })).toEqual({ spoiler: 1 });
        expect(spoilerArgs({ spoiler: true, spoilerHint: '  act five ' })).toEqual({ spoiler: 1, spoiler_hint: 'act five' });
        // An album takes sendOptions alone: libtacky's send_album has no spoiler.
        expect(sendOptions({ spoiler: true, spoilerHint: 'h' })).toEqual({});
    });

    it('sends the words as a spoiler with its hint, and the row is one', async () => {
        const { backend, store, frames } = await onMock();
        drafts(store).setText(ACC, PAVEL, 'the twist');
        drafts(store).send(ACC, PAVEL, [], { spoiler: true, spoilerHint: 'movie' });
        expect(frames('message', 'send')).toEqual([{ acc: ACC, chat: PAVEL, body: 'the twist', spoiler: 1, spoiler_hint: 'movie' }]);
        await waitUntil(() => store.state.messages.some((m) => m.content?.body === 'the twist'));
        expect(store.state.messages.find((m) => m.content?.body === 'the twist')).toMatchObject({ spoiler: true, spoiler_hint: 'movie' });
        await backend.stop();
    });

    it('sends files file by file as spoilers, never as an album, and send_file carries it', async () => {
        const { backend, store, frames } = await onMock();
        const one = vi.spyOn(store, 'sendFile').mockImplementation(() => {});
        const many = vi.spyOn(store, 'sendAlbum').mockImplementation(() => {});
        const d = drafts(store);
        const a = new File(['a'], 'a.png', { type: 'image/png' });
        const b = new File(['b'], 'b.png', { type: 'image/png' });
        d.attach(ACC, PAVEL, [a, b]);
        d.setText(ACC, PAVEL, 'two');
        d.send(ACC, PAVEL, [], { spoiler: true, spoilerHint: 'pics' });
        expect(many).not.toHaveBeenCalled();
        expect(one).toHaveBeenCalledWith([a, b], { caption: 'two', replyTo: '', mentions: [], spoiler: true, spoilerHint: 'pics' });
        store.api.messageSendFile(ACC, PAVEL, { url: 'https://x/a.png', name: 'a.png', spoiler: true, spoilerHint: 'pics' });
        expect(frames('message', 'send_file').at(-1)).toMatchObject({ spoiler: 1, spoiler_hint: 'pics' });
        await backend.stop();
    });
});

describe('a spoiler bubble', () => {
    async function draw(m: Message): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const q = (el: AimMessageRow, sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);

    it('is veiled with its hint, its words inert under the veil, until tapped', async () => {
        const el = await draw(msg({ id: 'veil-1', spoiler: true, spoiler_hint: 'book six' }));
        const veil = q(el, '[data-testid="spoiler-veil"]')!;
        expect(veil.textContent!.trim()).toBe('Spoiler: book six');
        // A mouse's word off a touch screen (issue #251).
        expect(veil.title).toBe('Spoiler: click to show');
        const inner = q(el, '.spoiler-inner')!;
        expect(inner.hasAttribute('inert')).toBe(true);
        expect(inner.getAttribute('aria-hidden')).toBe('true');
        expect(q(el, '.whole-spoiler')!.classList.contains('revealed')).toBe(false);
        veil.click();
        await el.updateComplete;
        expect(q(el, '[data-testid="spoiler-veil"]')).toBeNull();
        expect(q(el, '.whole-spoiler')!.classList.contains('revealed')).toBe(true);
        expect(q(el, '.spoiler-inner')!.hasAttribute('inert')).toBe(false);
        expect(q(el, '.spoiler-inner')!.textContent).toContain('the butler did it');
    });

    it('stays shown when the row is drawn again, and says Spoiler without a hint', async () => {
        const a = await draw(msg({ id: 'veil-2', spoiler: true }));
        expect(q(a, '[data-testid="spoiler-veil"]')!.textContent!.trim()).toBe('Spoiler');
        q(a, '[data-testid="spoiler-veil"]')!.click();
        a.remove();
        const b = await draw(msg({ id: 'veil-2', spoiler: true }));
        expect(q(b, '[data-testid="spoiler-veil"]')).toBeNull();
    });

    it('veils a file with its caption too', async () => {
        const el = await draw(
            msg({
                id: 'veil-3',
                spoiler: true,
                content: { type: 'media', caption: 'look', attachments: [{ url: 'https://x/p.png', type: 'image', name: 'p.png' }] } as Message['content'],
            }),
        );
        const inner = q(el, '.spoiler-inner')!;
        expect(inner.hasAttribute('inert')).toBe(true);
        expect(inner.textContent).toContain('look');
    });

    it('is no spoiler once retracted, and an ordinary message has no veil', async () => {
        const gone = await draw(msg({ id: 'veil-4', spoiler: true, retracted: true }));
        expect(q(gone, '.whole-spoiler')).toBeNull();
        const plain = await draw(msg({ id: 'veil-5' }));
        expect(q(plain, '.whole-spoiler')).toBeNull();
    });
});

describe('the words around a spoiler', () => {
    it('reads as its hint in the chat list, never the hidden words or a file glyph', () => {
        const m = msg({ spoiler: true, spoiler_hint: 'movie' });
        expect(spoilerWord(m)).toBe('Spoiler: movie');
        expect(spoilerWord({ spoiler_hint: '' })).toBe('Spoiler');
        expect(messagePreview(m, false)).toBe('Spoiler: movie');
        expect(messagePreview({ ...m, is_outgoing: true }, false)).toBe('You: Spoiler: movie');
        const file = msg({ spoiler: true, content: { type: 'media', caption: '', attachments: [{ url: 'https://x/p.png', type: 'image', name: 'p.png' }] } as Message['content'] });
        expect(previewParts(file, false)).toEqual({ lead: '', forwarded: false, kind: '', words: 'Spoiler' });
        expect(previewParts(msg({ spoiler: true, retracted: true }), false).words).not.toContain('butler');
    });

    it("is quoted by its hint in a reply, from the row or from libtacky's reply_kind", () => {
        expect(quoteParts('the butler did it', msg({ spoiler: true, spoiler_hint: 'movie' }))).toEqual({ kind: '', words: 'Spoiler: movie' });
        expect(quoteParts('movie', null, 'spoiler')).toEqual({ kind: '', words: 'Spoiler: movie' });
        expect(quoteParts('', null, 'spoiler')).toEqual({ kind: '', words: 'Spoiler' });
    });

    it('is notified by its hint, else Spoiler, never by its words', async () => {
        class Recorder implements Notifier {
            shown: Array<[string, Alert]> = [];
            ready() {
                return true;
            }
            show(key: string, a: Alert) {
                this.shown.push([key, a]);
            }
            withdraw() {}
        }
        const seeded = await seededStore({ [ACC]: [chatRow({ jid: MIRA, name: 'Mira' })] });
        vi.useFakeTimers();
        const n = new Recorder();
        new Notifications(seeded.store, n, () => false, { sound: () => {}, chatSound: () => {} });
        const tell = (body: string, extra: Record<string, unknown> = {}) =>
            seeded.transport.event('notify', 'Notify', { acc: ACC, jid: MIRA, nick: 'mira', body, unread: 1, ...extra });
        tell('movie', { spoiler: true });
        tell('Spoiler', { spoiler: true });
        tell('open words');
        expect(n.shown.map(([k, a]) => [k, a.body])).toEqual([
            [keyFor(ACC, MIRA), 'Spoiler: movie'],
            [keyFor(ACC, MIRA), 'Spoiler'],
            [keyFor(ACC, MIRA), 'open words'],
        ]);
    });
});
