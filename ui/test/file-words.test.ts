// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { messageAttachments } from '../src/protocol/model.js';
import { drafts } from '../src/state/drafts.js';
import { setBatchSchedule } from '../src/state/batch.js';
import { LONG_DRAFTS } from '../src/state/draft-sync.js';
import { FILE_WORDS, fileWords, readAgainForTest } from '../src/state/file-words.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import { USE_THREADS } from '../src/state/preferences.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/chat-view.js';
import '../src/views/features.js';

/*
 * Words sent as a text file are nowhere but in the page until libtacky has
 * the file (state/file-words.ts): a page that ends before that gives them
 * back, one that ends after it does not make a second copy of them.
 */

const ANN = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
/** Long, and yet within a sync entry's 16,384 bytes. */
const LONG = `Title line\n\n${'A sentence of the long text. '.repeat(360)}`.trim();
const HUGE = `Title line\n\n${'A sentence of the long text. '.repeat(900)}`.trim();

/** The page's PUTs: each waits for `gate`. */
let gate: Promise<void> = Promise.resolve();
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async (_url: string, _body: unknown, opts: { signal?: AbortSignal } = {}) => {
        await Promise.race([gate, new Promise((_, no) => opts.signal?.addEventListener('abort', () => no(new DOMException('cancelled', 'AbortError'))))]);
    }),
}));

/** The answer to "Send this file unencrypted?", where a test gives it itself. */
let plainAnswer: Promise<boolean> | null = null;
vi.mock('../src/state/plain-room-files.js', async (orig) => {
    const m = await orig<typeof import('../src/state/plain-room-files.js')>();
    return { ...m, askPlainRoomFiles: (...a: Parameters<typeof m.askPlainRoomFiles>) => plainAnswer ?? m.askPlainRoomFiles(...a) };
});

let running: Backend | null = null;
afterEach(async () => {
    gate = Promise.resolve();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    delete (navigator as { locks?: unknown }).locks;
    plainAnswer = null;
    readAgainForTest();
    await running?.stop();
    running = null;
});

/** A page over the backend's store as the last one left it. */
async function page(transport = new MockTransport({ autoScript: false }), chat = PAVEL, inThreads = false) {
    await running?.stop();
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const d = drafts(store);
    if (inThreads) store.settings.set(USE_THREADS, '1');
    await store.openChat(chat);
    const entry = async (jid = chat) => {
        const v = await store.api.wire.sync.get<{ value?: string; deleted?: boolean }>({ acc: ANN, ns: 'shared', key: `draft/${jid}` });
        return v?.value && !v.deleted ? (JSON.parse(v.value) as { text: string }).text : '';
    };
    const kept = async () => (await store.api.settingGet(FILE_WORDS)) || '';
    const files = async (jid = chat) => (await store.api.messageHistory(ANN, jid, { limit: 50 })).filter((m) => messageAttachments(m).some((a) => a.name === 'message.txt'));
    return { transport, backend, store, d, entry, kept, files, text: () => d.get(ANN, chat).text };
}
/** Until `fn`, asked again and again, says yes. */
async function waitUntil(fn: () => boolean | Promise<boolean>): Promise<void> {
    await vi.waitFor(async () => expect(await fn()).toBe(true), { timeout: 8000, interval: 20 });
}
/** What the page kept, as it stands once the file was handed over at `at` (undefined: by 0.11 or older, which did not note it). */
async function handed(p: { store: Store }, at?: string): Promise<void> {
    const all = JSON.parse(await p.store.api.settingGet(FILE_WORDS)) as Array<{ at?: string }>;
    p.store.settings.set(FILE_WORDS, JSON.stringify(all.map((k) => ({ ...k, at }))));
    await settle(50);
}
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const never = () => {
    gate = new Promise(() => {});
};
const failing = (p: { store: Store }) => vi.spyOn(p.store.api, 'messageUploadSlot').mockRejectedValue(new Error('no upload service'));

describe('a page that ends before libtacky has the file', () => {
    it('an upload under way: the saved draft stands, and the words, those typed since and the reply are back', async () => {
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.replyTo(ANN, PAVEL, p.store.state.messages.find((m) => !m.is_outgoing)!);
        const reply = p.d.get(ANN, PAVEL).reply!.key;
        p.d.send(ANN, PAVEL, [], {}, 'file');
        expect(p.text()).toBe('');
        await settle();
        expect(p.store.state.uploads).toHaveLength(1);
        expect(await p.entry()).toBe(LONG);
        p.d.setText(ANN, PAVEL, 'typed since');
        window.dispatchEvent(new Event('blur'));
        await settle();
        expect(await p.entry()).toBe(`${LONG}\ntyped since`);

        const q = await page(p.transport);
        await waitUntil(() => q.text() === `${LONG}\ntyped since`);
        expect(q.d.get(ANN, PAVEL).reply?.key).toBe(reply);
        await waitUntil(async () => !(await q.kept()));
        await settle();
        expect(q.text()).toBe(`${LONG}\ntyped since`);
        expect(await q.files()).toEqual([]);
        // And once more, as any draft.
        const r = await page(p.transport);
        await waitUntil(() => r.text() === `${LONG}\ntyped since`);
    });

    it('waiting for the network', async () => {
        const p = await page();
        p.backend.notify('conn', 'set_online', { online: 0 });
        await waitUntil(() => p.store.state.connState[ANN] === 'offline');
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await settle();
        expect(p.store.state.uploads[0]).toMatchObject({ offline: true });
        const q = await page(p.transport);
        await waitUntil(() => q.text() === LONG);
    });

    it('"Not sent" and never tried again; Retry then settles it', async () => {
        const p = await page();
        failing(p);
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(() => !!p.store.state.uploads[0]?.error);
        expect(await p.entry()).toBe(LONG);
        const q = await page(p.transport);
        await waitUntil(() => q.text() === LONG);
        const slot = failing(q);
        q.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(() => !!q.store.state.uploads[0]?.error);
        slot.mockRestore();
        q.store.retryUpload(q.store.state.uploads[0]!.id);
        await waitUntil(async () => (await q.files()).length === 1 && !(await q.kept()) && !(await q.entry()));
        expect(q.text()).toBe('');
    });

    it('in an app, Saved messages: the file goes up before libtacky has a row', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const p = await page(transport, ANN);
        vi.spyOn(p.store.api.wire.file, 'upload').mockReturnValue(new Promise(() => {}) as never);
        p.d.setText(ANN, ANN, LONG);
        p.d.send(ANN, ANN, [], {}, 'file');
        await settle();
        expect(await p.files()).toEqual([]);
        const q = await page(transport, ANN);
        await waitUntil(() => q.text() === LONG);
    });

    it('words no sync entry holds: kept whole on this device, no stale draft beside them', async () => {
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, 'Title');
        window.dispatchEvent(new Event('blur'));
        await waitUntil(async () => (await p.entry()) === 'Title');
        p.d.setText(ANN, PAVEL, HUGE);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(async () => (await p.entry()) === '');
        const q = await page(p.transport);
        await waitUntil(() => q.text() === HUGE);
    });

    it('a thread: back in its field', async () => {
        never();
        const p = await page(undefined, MIRA, true);
        const root = p.store.state.messages.find((m) => m.own_id === 'oid-mallard')!;
        const th = threads(p.store);
        await th.open(root);
        th.setText(LONG);
        th.send([], undefined, 'file');
        expect(p.store.state.uploads[0]).toMatchObject({ name: 'message.txt', thread: th.pane!.thread });
        await settle();
        expect(th.text).toBe('');
        // Not the chat's draft.
        expect(await p.entry()).toBe('');
        // A page that never looks at a thread loses nothing either.
        const o = await page(p.transport, MIRA);
        await settle();
        expect(await o.kept()).not.toBe('');
        const q = await page(p.transport, MIRA, true);
        const again = threads(q.store);
        await again.open(q.store.state.messages.find((m) => m.own_id === 'oid-mallard')!);
        expect(again.pane).not.toBeNull();
        await waitUntil(() => again.text === LONG);
        expect(q.text()).toBe('');
    });
});

describe('a page that ends after libtacky has the file', () => {
    it('leaves nothing: one row, no draft', async () => {
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(async () => (await p.files()).length === 1 && !(await p.kept()) && !(await p.entry()));
        const q = await page(p.transport);
        await settle(300);
        expect(q.text()).toBe('');
        expect(await q.files()).toHaveLength(1);
    });

    it.each([['up.example/message.txt'], [undefined]])('ended before it could clear them: the row is found, and the draft goes (%s)', async (at) => {
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await settle();
        await handed(p, at);
        const kept = await p.kept();
        expect(kept).not.toBe('');
        // The row there, and what the page kept as if it had ended in that moment.
        await p.store.api.messageSendFile(ANN, PAVEL, { url: 'https://up.example/message.txt', name: 'message.txt', size: new TextEncoder().encode(LONG).length, mime: 'text/plain' }, true);
        expect(await p.kept()).toBe(kept);
        expect(await p.entry()).toBe(LONG);
        const q = await page(p.transport);
        await waitUntil(async () => !(await q.kept()) && !(await q.entry()));
        await settle();
        expect(q.text()).toBe('');
        expect(await q.files()).toHaveLength(1);
    });

    it('the same words sent once before are not taken for these', async () => {
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(async () => (await p.files()).length === 1 && !(await p.kept()));
        never();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await settle();
        const q = await page(p.transport);
        await waitUntil(() => q.text() === LONG);
    });

    it('in a browser a file in the backend\u2019s memory counts once it is up', async () => {
        never();
        const p = await page();
        p.store.api.messageP2pTarget = async () => `${PAVEL}/phone`;
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        // libtacky's row is there, naming a path a reload empties.
        await waitUntil(async () => (await p.files()).length === 1);
        await settle();
        expect(await p.entry()).toBe(LONG);
        const q = await page(p.transport);
        await waitUntil(() => q.text() === LONG);
        q.store.api.messageP2pTarget = async () => `${PAVEL}/phone`;
        gate = Promise.resolve();
        q.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(async () => !(await q.kept()) && !(await q.entry()));
        expect(q.text()).toBe('');
    });
});

describe('two pages', () => {
    it('another window\u2019s words are left alone while it lives', async () => {
        const held = new Map<string, Promise<unknown>>();
        const locks = {
            request: (name: string, fn: () => Promise<unknown>) => {
                const run = (held.get(name) ?? Promise.resolve()).then(fn);
                held.set(name, run);
                return run;
            },
        };
        Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await settle();
        const q = await page(p.transport);
        await settle(300);
        expect(q.text()).toBe('');
        expect(fileWords(q.store).waiting(ANN, PAVEL)).toBe(LONG);
        // The other page is done with them.
        q.backend.notify('setting', 'set', { key: FILE_WORDS, value: '' });
        await waitUntil(() => fileWords(q.store).waiting(ANN, PAVEL) === '');
        expect(q.text()).toBe('');
    });
});

describe('the row\u2019s cross', () => {
    const picture = () => new File(['a'], 'a.png', { type: 'image/png' });

    it('after the album went to libtacky: the words are not given back', async () => {
        const p = await page();
        let answer!: (v: unknown) => void;
        const album = vi.spyOn(p.store.api.wire.message, 'send_album').mockReturnValue(new Promise((r) => (answer = r)) as never);
        p.d.attach(ANN, PAVEL, [picture()]);
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(() => album.mock.calls.length === 1);
        const row = p.store.state.uploads.find((u) => u.name === 'message.txt')!;
        p.store.cancelUpload(row.id);
        expect(p.text()).toBe('');
        expect(await p.entry()).toBe(LONG);
        answer(1);
        await waitUntil(async () => !(await p.entry()) && !(await p.kept()));
        expect(p.text()).toBe('');
    });

    it('after the album went, and it is refused: given back', async () => {
        const p = await page();
        let refuse!: (e: Error) => void;
        const album = vi.spyOn(p.store.api.wire.message, 'send_album').mockReturnValue(new Promise((_, no) => (refuse = no)) as never);
        p.d.attach(ANN, PAVEL, [picture()]);
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await waitUntil(() => album.mock.calls.length === 1);
        p.store.cancelUpload(p.store.state.uploads.find((u) => u.name === 'message.txt')!.id);
        refuse(new Error('no'));
        await waitUntil(() => p.text() === LONG);
    });

    it('a refusal after ten seconds is still said on the row, and Remove gives the words back', async () => {
        const p = await page();
        let refuse!: (e: Error) => void;
        const send = vi.spyOn(p.store.api.wire.message, 'send_file').mockReturnValue(new Promise((_, no) => (refuse = no)) as never);
        vi.useFakeTimers({ shouldAdvanceTime: true });
        try {
            p.d.setText(ANN, PAVEL, LONG);
            p.d.send(ANN, PAVEL, [], {}, 'file');
            await vi.waitFor(() => expect(send).toHaveBeenCalled());
            await vi.advanceTimersByTimeAsync(11_000);
            expect(p.store.state.uploads).toHaveLength(1);
            refuse(new Error('refused'));
            await vi.waitFor(() => expect(p.store.state.uploads[0]?.error).toBeTruthy());
        } finally {
            vi.useRealTimers();
        }
        p.store.cancelUpload(p.store.state.uploads[0]!.id);
        expect(p.text()).toBe(LONG);
    });
});

describe('between the choice and the send (chat-view.ts #composeLong)', () => {
    async function view() {
        const p = await page();
        const el = document.createElement('aim-chat-view') as AimChatView;
        const draw = () => {
            const s = p.store.state;
            el.store = p.store;
            el.acc = s.activeAccount;
            el.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
            el.messages = s.messages;
        };
        draw();
        p.store.subscribe(draw);
        document.body.appendChild(el);
        await el.updateComplete;
        const c = el.shadowRoot!.querySelector('aim-composer')!;
        await c.updateComplete;
        const area = c.shadowRoot!.querySelector('textarea')!;
        const type = async (text: string) => {
            area.value = text;
            area.dispatchEvent(new Event('input', { bubbles: true }));
            await c.updateComplete;
        };
        const press = () => c.shadowRoot!.querySelector<HTMLButtonElement>('button.send')!.click();
        const sent = vi.spyOn(p.store, 'sendFile').mockImplementation(() => {});
        vi.spyOn(p.store, 'holdsUpload').mockReturnValue(true);
        await type(LONG);
        return { ...p, el, c, area, type, press, sent };
    }

    it('the field is shut and a second Send does nothing until the file is on its way', async () => {
        const v = await view();
        const ask = vi.spyOn(v.store.ui, 'choose').mockResolvedValue('confirm');
        let answer!: (ok: boolean) => void;
        plainAnswer = new Promise((r) => (answer = r));
        v.press();
        await v.c.updateComplete;
        expect(v.area.readOnly).toBe(true);
        v.press();
        v.c.insertText('lost?');
        await settle();
        expect(ask).toHaveBeenCalledTimes(1);
        expect(v.area.value).toBe(LONG);
        expect(v.sent).not.toHaveBeenCalled();
        answer(true);
        await waitUntil(() => v.sent.mock.calls.length === 1);
        await v.c.updateComplete;
        await waitUntil(() => !v.area.readOnly);
        expect(v.sent).toHaveBeenCalledTimes(1);
        expect(v.text()).toBe('');
    });

    it('a No to "unencrypted?" leaves the words, and Send asks again', async () => {
        const v = await view();
        const ask = vi.spyOn(v.store.ui, 'choose').mockResolvedValue('confirm');
        plainAnswer = Promise.resolve(false);
        v.press();
        // Shut by the press's own redraw: open before that is not open again.
        await settle();
        await waitUntil(() => ask.mock.calls.length === 1 && !v.area.readOnly);
        expect(v.sent).not.toHaveBeenCalled();
        expect(v.area.value).toBe(LONG);
        plainAnswer = Promise.resolve(true);
        v.press();
        await waitUntil(() => v.sent.mock.calls.length === 1);
    });

    it('Cancel opens the field again, the words in it', async () => {
        const v = await view();
        vi.spyOn(v.store.ui, 'choose').mockResolvedValue(null);
        v.press();
        await waitUntil(() => !v.area.readOnly);
        expect(v.area.value).toBe(LONG);
        expect(v.sent).not.toHaveBeenCalled();
    });

    it('another chat, or other words, under the question: nothing is sent and nothing is lost', async () => {
        const v = await view();
        let choose!: (w: 'confirm') => void;
        vi.spyOn(v.store.ui, 'choose').mockImplementation(() => new Promise((r) => (choose = r)));
        v.press();
        await settle();
        v.d.setWords(ANN, PAVEL, 'from my phone');
        choose('confirm');
        await settle();
        expect(v.sent).not.toHaveBeenCalled();
        expect(v.text()).toBe('from my phone');

        await waitUntil(() => !v.area.readOnly);
        await v.type(LONG);
        v.press();
        await settle();
        await v.store.openChat(MIRA);
        await v.el.updateComplete;
        await v.c.updateComplete;
        expect(v.area.readOnly).toBe(false);
        choose('confirm');
        await settle();
        expect(v.sent).not.toHaveBeenCalled();
        expect(v.text()).toBe(LONG);
    });
});

describe('a draft no sync entry holds (state/draft-sync.ts LONG_DRAFTS)', () => {
    const blur = () => window.dispatchEvent(new Event('blur'));

    it('is kept whole on this device, no part of it on the others, and is an ordinary one again once shorter', async () => {
        const p = await page();
        p.d.setText(ANN, PAVEL, 'Title');
        blur();
        await waitUntil(async () => (await p.entry()) === 'Title');
        p.d.setText(ANN, PAVEL, HUGE);
        blur();
        await waitUntil(async () => (await p.entry()) === '');
        const q = await page(p.transport);
        await waitUntil(() => q.text() === HUGE);
        q.d.setText(ANN, PAVEL, 'short');
        blur();
        await waitUntil(async () => (await q.entry()) === 'short');
        const r = await page(p.transport);
        await waitUntil(() => r.text() === 'short');
    });

    it('goes when it is sent', async () => {
        const p = await page();
        p.d.setText(ANN, PAVEL, HUGE);
        blur();
        await settle();
        p.d.send(ANN, PAVEL, [], {}, 'split');
        await settle();
        const q = await page(p.transport);
        await settle(300);
        expect(q.text()).toBe('');
    });
});

describe('words given back, and another reload', () => {
    const open = async (p: Awaited<ReturnType<typeof page>>) => {
        const th = threads(p.store);
        await th.open(p.store.state.messages.find((m) => m.own_id === 'oid-mallard')!);
        return th;
    };
    async function given() {
        never();
        const p = await page(undefined, MIRA, true);
        const th = await open(p);
        th.setText(HUGE);
        th.send([], undefined, 'file');
        await settle();
        return p.transport;
    }

    it('a thread\u2019s: there after every one, the thread opened or not, until they are changed', async () => {
        const transport = await given();
        // Threads made, this one never opened.
        const q = await page(transport, MIRA, true);
        threads(q.store);
        await settle();
        const r = await page(transport, MIRA, true);
        const th = await open(r);
        await waitUntil(() => th.text === HUGE);
        // More words after them change nothing of that.
        th.setText(`${HUGE} and more`);
        const s = await page(transport, MIRA, true);
        const again = await open(s);
        await waitUntil(() => again.text === HUGE);
        again.setText('other words');
        await waitUntil(async () => !(await s.kept()));
    });

    it('a thread\u2019s: gone once they are sent, or their file is', async () => {
        const transport = await given();
        const q = await page(transport, MIRA, true);
        const th = await open(q);
        await waitUntil(() => th.text === HUGE);
        gate = Promise.resolve();
        th.send([], undefined, 'file');
        await waitUntil(async () => (await q.files()).length === 1 && !(await q.kept()));
        const r = await page(transport, MIRA, true);
        const again = await open(r);
        await settle(300);
        expect(again.text).toBe('');
    });

    it('a thread\u2019s: given back by Remove, there after a reload', async () => {
        const p = await page(undefined, MIRA, true);
        const slot = failing(p);
        const th = await open(p);
        th.setText(HUGE);
        th.send([], undefined, 'file');
        await waitUntil(() => !!p.store.state.uploads[0]?.error);
        p.store.cancelUpload(p.store.state.uploads[0]!.id);
        expect(th.text).toBe(HUGE);
        slot.mockRestore();
        const q = await page(p.transport, MIRA, true);
        const again = await open(q);
        await waitUntil(() => again.text === HUGE);
    });

    it('a chat\u2019s too long for a sync entry: there after the second one, the page ended at once', async () => {
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, HUGE);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await settle();
        const q = await page(p.transport);
        await waitUntil(() => q.text() === HUGE);
        const r = await page(p.transport);
        await waitUntil(() => r.text() === HUGE);
    });
});

describe('rows that cannot be read at the start', () => {
    async function sentAndGone(there: boolean) {
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        await settle();
        if (there) await handed(p, 'up.example/message.txt');
        if (there) await p.store.api.messageSendFile(ANN, PAVEL, { url: 'https://up.example/message.txt', name: 'message.txt', size: new TextEncoder().encode(LONG).length, mime: 'text/plain' }, true);
        readAgainForTest(200);
        // The start's own read of the chat is answered; the one for the words is not, twice.
        const failed = { n: 0 };
        const request = Backend.prototype.request;
        vi.spyOn(Backend.prototype, 'request').mockImplementation(function (this: Backend, m: string, n: string, a: Record<string, unknown> = {}, ...more: never[]) {
            if (m === 'message' && n === 'history' && a.after !== undefined && failed.n < 2) {
                failed.n++;
                return Promise.reject(new Error('busy')) as never;
            }
            return request.call(this, m, n, a as never, ...more) as never;
        } as never);
        const q = await page(p.transport);
        await waitUntil(() => failed.n > 0);
        // Not known: neither given back nor let go.
        expect(q.text()).toBe('');
        expect(await q.kept()).not.toBe('');
        expect(await q.entry()).toBe(LONG);
        return q;
    }

    it('are asked for again: the file had gone, and nothing comes back', async () => {
        const q = await sentAndGone(true);
        await waitUntil(async () => !(await q.kept()) && !(await q.entry()));
        expect(q.text()).toBe('');
        expect(await q.files()).toHaveLength(1);
    });

    it('are asked for again: it had not, and the words are back', async () => {
        const q = await sentAndGone(false);
        await waitUntil(() => q.text() === LONG);
    });
});

describe('drafts heard late, or from another device', () => {
    /** Another device's draft for the chat. */
    const elsewhere = (p: Awaited<ReturnType<typeof page>>, text: string) => p.backend.request('mock', 'syncRemote', { acc: ANN, key: `draft/${PAVEL}`, value: JSON.stringify({ text }) });

    it('words typed after the send are there after a restart that hears the saved draft last', async () => {
        never();
        const p = await page();
        p.d.setText(ANN, PAVEL, LONG);
        p.d.send(ANN, PAVEL, [], {}, 'file');
        p.d.setText(ANN, PAVEL, 'typed since');
        window.dispatchEvent(new Event('blur'));
        await waitUntil(async () => (await p.entry()) === `${LONG}\ntyped since`);
        const was = setBatchSchedule((run) => setTimeout(run, 400));
        try {
            const q = await page(p.transport);
            await waitUntil(async () => !(await q.kept()));
            await settle(600);
            expect(q.text()).toBe(`${LONG}\ntyped since`);
            expect(await q.entry()).toBe(`${LONG}\ntyped since`);
        } finally {
            setBatchSchedule(was);
        }
    });

    async function longOne() {
        const p = await page();
        p.d.setText(ANN, PAVEL, HUGE);
        window.dispatchEvent(new Event('blur'));
        await waitUntil(async () => !!(await p.store.api.settingGet(LONG_DRAFTS)));
        return p;
    }

    it('a long draft replaced by another device\u2019s, told while the app runs, does not come back', async () => {
        const p = await longOne();
        // Its chat is not the one being typed in.
        await p.store.openChat(MIRA);
        await settle(20);
        await elsewhere(p, 'newer');
        await waitUntil(() => p.text() === 'newer');
        await waitUntil(async () => !(await p.store.api.settingGet(LONG_DRAFTS)));
        const q = await page(p.transport);
        await settle(300);
        expect(q.text()).toBe('newer');
    });

    it('nor one replaced while the app was away', async () => {
        const p = await longOne();
        // Kept as the last run left it, the other device's draft in the store meanwhile.
        const kept = await p.store.api.settingGet(LONG_DRAFTS);
        await p.store.openChat(MIRA);
        await settle(20);
        await elsewhere(p, 'newer');
        await waitUntil(() => p.text() === 'newer');
        await p.store.api.wire.setting.set({ key: LONG_DRAFTS, value: kept });
        const q = await page(p.transport);
        await settle(300);
        expect(q.text()).toBe('newer');
        expect((await q.store.api.settingGet(LONG_DRAFTS)) || '').toBe('');
    });
});
