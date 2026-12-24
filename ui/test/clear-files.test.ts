// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { clearFiles, wentUpClear } from '../src/state/clear-files.js';
import * as http from '../src/protocol/http.js';
import { heldOf } from '../src/state/held-file.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { menuItems } from '../src/views/menus.js';
import { WAIT } from './timing.js';

/*
 * A row whose file an older version had put up unencrypted, in a room that
 * is encrypted now: libtacky fails it `encrypt` rather than send the link,
 * at every try. Retry sends the file anew where it is still here, and is not
 * offered where it is not; the old link never goes.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';
const LINK = 'https://upload.another.im/a/plan.pdf';
const WORDS = 'the room is encrypted now, and the file was uploaded without encryption: send it again';

const row = (over: Partial<Message> = {}, file: Record<string, unknown> = {}): Message =>
    ({
        id: 'm-clear',
        chat_jid: ROOM,
        timestamp: Date.now() * 1000,
        from_jid: `${ROOM}/ann`,
        is_outgoing: true,
        own_id: 'o-clear',
        body: '',
        reactions: {},
        reply_to_ts: 0,
        server_status: 'failed',
        fail_reason: 'encrypt',
        encryption: '',
        error: WORDS,
        content: { type: 'media', caption: 'the plan', attachments: [{ url: LINK, path: '', type: 'file', name: 'plan.pdf', size: 4, mime: 'application/pdf', thumb: '', thumb_width: 0, thumb_height: 0, ...file }] },
        ...over,
    }) as unknown as Message;

async function until(done: () => boolean): Promise<void> {
    const deadline = Date.now() + WAIT.timeout;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

/** The room open with the row in it, over a backend that uploads (`shell`) or a page that does. */
async function boot(m: Message, opts: { shell?: boolean; onDisk?: boolean; cached?: boolean } = {}) {
    vi.stubGlobal('caches', {
        open: async () => ({ match: async (url: string) => (opts.cached && url === LINK ? new Response('plan') : undefined), put: async () => undefined, delete: async () => true }),
        keys: async () => [],
        delete: async () => true,
    });
    const transport = new MockTransport({ autoScript: false, ...(opts.shell ? { hostUploads: true } : {}) });
    let inject: (f: InboundFrame) => void = () => undefined;
    const start = transport.start.bind(transport);
    transport.start = (fn) => ((inject = fn), start(fn));
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    vi.spyOn(store.api, 'fileOnDisk').mockResolvedValue(!!opts.onDisk);
    await store.openChat(ROOM);
    let land = () => undefined as void;
    const sent: string[] = [];
    for (const how of ['notify', 'request'] as const) {
        const was = (backend[how] as (...a: unknown[]) => unknown).bind(backend);
        vi.spyOn(backend, how).mockImplementation(((mod: string, name: string, a: unknown) => {
            sent.push(`${mod}.${name} ${JSON.stringify(a ?? {})}`);
            return was(mod, name, a);
        }) as never);
    }
    const files = vi.spyOn(store, 'sendFile').mockImplementation((fs, extra) => void (land = () => [...fs].forEach((f) => extra?.ended?.(f, true))));
    const removed = vi.spyOn(store.api, 'messageDelete').mockResolvedValue('' as never);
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
    document.body.appendChild(view);
    inject(['event', 'message', 'New', { acc: ACC, jid: ROOM, message: m as unknown as JsonValue }]);
    const el = () => [...view.shadowRoot!.querySelectorAll('aim-message-row')].find((r) => r.message?.id === m.id);
    await until(() => !!el());
    const line = () => el()?.shadowRoot!.querySelector<HTMLElement>('.failed-line');
    const buttons = () => [...(line()?.querySelectorAll('button') ?? [])].map((b) => b.textContent!.trim());
    const menu = () => menuItems('failed-message', { acc: ACC, chat: view.chat!, message: m }, store).map((i) => i.label);
    const press = (label: string) => [...line()!.querySelectorAll('button')].find((b) => b.textContent!.trim() === label)!.click();
    return { store, view, line, buttons, menu, press, files, removed, sent, land: () => land(), inject, stop: async () => (view.remove(), await backend.stop()) };
}

afterEach(() => vi.unstubAllGlobals());

describe('a file that went up unencrypted, for a room encrypted now', () => {
    it('is told by the row itself: every other failure to encrypt keeps its Retry', () => {
        expect(wentUpClear(row())).toBe(true);
        // Whatever words come with it.
        expect(wentUpClear(row({ error: 'anything' }))).toBe(true);
        expect(wentUpClear(row({ encryption: 'omemo' }))).toBe(false);
        expect(wentUpClear(row({}, { url: 'aesgcm://upload.another.im/a/plan.pdf#00' }))).toBe(false);
        expect(wentUpClear(row({}, { url: '', path: '/data/outbox/plan.pdf' }))).toBe(false);
        expect(wentUpClear(row({ fail_reason: 'delivery' }))).toBe(false);
        expect(wentUpClear(row({ content: { type: 'text', body: LINK } as never }))).toBe(false);
        expect(wentUpClear(row({ is_outgoing: false }))).toBe(false);
    });

    it('goes up anew from the bytes the page still has, with its caption, and the old row goes; the old link is not sent', async () => {
        const w = await boot(row({ reply_to_id: 'm-7' }), { cached: true });
        await until(() => w.buttons().includes('Retry'));
        expect(w.line()!.textContent).toContain('Not sent: the file was uploaded unencrypted');
        expect(w.menu()).toContain('Retry');
        w.press('Retry');
        await until(() => w.files.mock.calls.length > 0);
        // Nothing of it is on record yet: the old row stays, and offers no second send.
        await new Promise((r) => setTimeout(r, 20));
        expect(w.removed).not.toHaveBeenCalled();
        expect(w.buttons()).toEqual([]);
        w.land();
        await until(() => w.removed.mock.calls.length > 0);
        expect(w.files).toHaveBeenCalledTimes(1);
        const [[files, extra]] = w.files.mock.calls as unknown as [[File[], Record<string, unknown>]];
        expect(files.map((f) => [f.name, f.type, f.size])).toEqual([['plan.pdf', 'application/pdf', 4]]);
        expect(extra).toMatchObject({ caption: 'the plan', replyTo: 'm-7' });
        expect(w.removed).toHaveBeenCalledWith(ACC, ROOM, ['m-clear']);
        expect(w.sent.filter((f) => /^message\.(resend|retry|retry_upload|send)/.test(f))).toEqual([]);
        await w.stop();
    });

    it("goes from the shell's copy by its path, a voice note as one", async () => {
        const w = await boot(row({}, { path: '/data/outbox/voice.ogg', kind: 'voice', duration: 1500, mime: 'audio/ogg', name: 'voice.ogg' }), { shell: true, onDisk: true });
        await until(() => w.buttons().includes('Retry'));
        w.press('Retry');
        await until(() => w.files.mock.calls.length > 0);
        w.land();
        await until(() => w.removed.mock.calls.length > 0);
        const [[files, extra]] = w.files.mock.calls as unknown as [[File[], Record<string, unknown>]];
        expect(heldOf(files[0]!)).toMatchObject({ adopted: '/data/outbox/voice.ogg', size: 4 });
        expect(extra.notes).toEqual([{ kind: 'voice', duration: 1500 }]);
        await w.stop();
    });

    it('goes only once libtacky has a row for the new one: a send that fails, or is taken away, leaves it with its Retry', async () => {
        const w = await boot(row(), { cached: true });
        w.files.mockRestore();
        const slot = vi.spyOn(w.store.api, 'messageUploadSlot').mockRejectedValue(new Error('The room did not answer.'));
        vi.spyOn(w.store.api, 'omemoRoomStatus').mockResolvedValue({ enabled: true, reasons: [], channel: false } as never);
        await until(() => w.buttons().includes('Retry'));
        w.press('Retry');
        await until(() => !!w.store.state.uploads[0]?.error);
        expect(slot).toHaveBeenCalled();
        expect(w.removed).not.toHaveBeenCalled();
        expect(w.buttons()).toEqual([]);
        // The page's row taken away: the old one is all there is, and offers its Retry again.
        w.store.cancelUpload(w.store.state.uploads[0]!.id);
        await until(() => w.buttons().includes('Retry'));
        // By its path this time refused by libtacky, then taken.
        let answer: (v?: unknown) => void = () => undefined;
        slot.mockResolvedValue({ put_url: 'https://u/p', get_url: 'https://u/g', headers: [], max_file_size: 0, encrypt: true, content_type: '' } as never);
        const put = vi.spyOn(http, 'httpPut').mockResolvedValue(undefined as never);
        const send = vi.spyOn(w.store.api, 'messageSendFile').mockReturnValue(new Promise((r) => (answer = r as never)) as never);
        w.press('Retry');
        await until(() => send.mock.calls.length > 0);
        expect(w.removed).not.toHaveBeenCalled();
        answer(1);
        await until(() => w.removed.mock.calls.length > 0);
        expect(w.removed).toHaveBeenCalledWith(ACC, ROOM, ['m-clear']);
        put.mockRestore();
        await w.stop();
    });

    it('offers no Retry where the file is no longer here, but to choose it again, which opens the picker', async () => {
        const w = await boot(row({}, { path: '/data/outbox/plan.pdf' }), { shell: true });
        await until(() => w.buttons().length > 0);
        expect(w.buttons()).toEqual(['Choose the file again']);
        expect(w.menu()).not.toContain('Retry');
        expect(w.menu()).toContain('Delete');
        const pick = vi.spyOn(w.view.shadowRoot!.querySelector('aim-composer') as unknown as { pickFiles(): void }, 'pickFiles').mockImplementation(() => undefined);
        w.press('Choose the file again');
        expect(pick).toHaveBeenCalledTimes(1);
        expect(w.files).not.toHaveBeenCalled();
        expect(w.removed).not.toHaveBeenCalled();
        expect(w.sent.filter((f) => /^message\.(resend|retry|send)/.test(f))).toEqual([]);
        await w.stop();
    });

    it('leaves the row as it is when the file went between the draw and the press', async () => {
        const w = await boot(row({}, { path: '/data/outbox/plan.pdf' }), { shell: true, onDisk: true });
        await until(() => w.buttons().includes('Retry'));
        vi.mocked(w.store.api.fileOnDisk).mockResolvedValue(false);
        w.press('Retry');
        await until(() => w.buttons().includes('Choose the file again'));
        expect(w.removed).not.toHaveBeenCalled();
        expect(clearFiles(w.store).of(ACC, ROOM, row({ id: 'm-other', encryption: 'omemo' }))).toBe('');
        await w.stop();
    });
});
