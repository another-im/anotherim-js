// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend, BackendError } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message } from '../src/protocol/model.js';
import { drafts } from '../src/state/drafts.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { Store } from '../src/state/store.js';
import { sendErrorText } from '../src/views/message-row.js';
import { canResendPlain, confirmResendPlain, retry } from '../src/views/chat-actions.js';

/*
 * The ready link of a sealed file and the chat it goes into
 * (state/link-guard.ts): every way of the page to hand one to libtacky, with
 * the chat no longer encrypted at that moment -- switched off while the file
 * went up, or not said (yet) by its room. `astray` are the links handed over
 * then: none, ever.
 */

const ANN = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const LINK = `aesgcm://up.example/x#${'ab'.repeat(44)}`;

/** The page's own PUTs: each takes until `gate`, as a big file does. */
let gate: Promise<void> = Promise.resolve();
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(() => gate),
}));

let running: Backend | null = null;
afterEach(async () => {
    gate = Promise.resolve();
    vi.restoreAllMocks();
    await running?.stop();
    running = null;
});

const OFF = { enabled: false, explicit: true, reason: 'off_by_user' };
const PENDING = { enabled: true, explicit: false, reason: 'mode_pending', peer_supports: 'unknown' };
const TURNS = [
    ['switched off', OFF],
    ['not said yet', PENDING],
] as const;

async function open(hostUploads: boolean) {
    const transport = new MockTransport({ autoScript: false, hostUploads });
    transport.stageMs = 10;
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const handed: string[] = [];
    const astray: string[] = [];
    const plain: string[] = [];
    const addresses: string[] = [];
    const chat: { now: Record<string, unknown> | null } = { now: null };
    const LINKS = ['send_file', 'send_album', 'uploaded'];
    const note = (m: string, n: string, a: Record<string, unknown>) => {
        if (m === 'message' && n === 'resend' && a.plaintext) plain.push(String(a.id ?? a.timestamp));
        if (m !== 'message' || !LINKS.includes(n)) return;
        if (n === 'uploaded') addresses.push(String(a.url ?? ''));
        for (const f of [a, ...((a.files as Array<Record<string, unknown>>) ?? [])]) {
            const url = String(f.url ?? '');
            if (!url.startsWith('aesgcm:')) continue;
            handed.push(url);
            if (chat.now) astray.push(url);
        }
    };
    const request = backend.request.bind(backend);
    backend.request = (async (m: string, n: string, a: Record<string, unknown> = {}) => {
        const call = `${m}.${n}`;
        if (call === 'omemo.chat_state' && chat.now) return { ...((await request(m, n, a as never)) as object), ...chat.now };
        if (call === 'message.upload_file') return { url: LINK, hash: 'aGFzaA==', encrypt: true };
        note(m, n, a);
        return request(m, n, a as never);
    }) as typeof backend.request;
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        note(m, n, (a ?? {}) as Record<string, unknown>);
        notify(m, n, a);
    };
    return { transport, backend, store, d: drafts(store), handed, astray, plain, addresses, chat };
}
const pic = (name = 'a.png') => new File(['abcdefgh'], name, { type: 'image/png' });
const errors = (store: Store) => store.state.uploads.map((u) => u.error);
const until = (fn: () => void) => vi.waitFor(fn, { timeout: 6000 });
const settle = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const slow = () => {
    let go!: () => void;
    gate = new Promise((r) => (go = r));
    return () => go();
};

describe.each(TURNS)('a chat not encrypted any more once the file is up (%s)', (_what, turned) => {
    it('a browser\u2019s own upload', async () => {
        const o = await open(false);
        const up = slow();
        o.store.sendFile([pic()]);
        await settle();
        o.chat.now = turned;
        up();
        await settle(400);
        expect(o.astray).toEqual([]);
        expect(errors(o.store)).toEqual(['Could not encrypt']);
        // Encrypted again: the row's Retry puts it up anew.
        o.chat.now = null;
        o.store.retryUpload(o.store.state.uploads[0]!.id);
        await until(() => expect(o.handed).toHaveLength(1));
    });

    it('a browser\u2019s album, its words neither', async () => {
        const o = await open(false);
        const said = vi.spyOn(o.store.api, 'messageSend');
        const up = slow();
        o.store.sendAlbum([pic('a.png'), pic('b.png')], 'look');
        await settle();
        o.chat.now = turned;
        up();
        await settle(400);
        expect(o.astray).toEqual([]);
        expect(errors(o.store)).toEqual(['Could not encrypt', 'Could not encrypt']);
        expect(said).not.toHaveBeenCalled();
    });

    it('a file put up ahead of Send', async () => {
        const o = await open(true);
        o.d.attach(ANN, PAVEL, [pic()]);
        await until(() => expect(Object.values(o.store.state.staged)[0]?.state).toBe('done'));
        // Turned between the last `upload_encrypt`'s yes and the call.
        const asked = o.store.api.messageUploadEncrypt.bind(o.store.api);
        vi.spyOn(o.store.api, 'messageUploadEncrypt').mockImplementation(async (...a) => {
            const yes = await asked(...a);
            o.chat.now = turned;
            return yes;
        });
        o.d.send(ANN, PAVEL);
        await settle(400);
        expect(o.astray).toEqual([]);
        expect(errors(o.store)).toEqual(['Could not encrypt']);
    });

    it('an album put up ahead of Send, while it waits for its slowest file', async () => {
        const o = await open(true);
        o.d.attach(ANN, PAVEL, [pic('a.png'), pic('b.png')]);
        await until(() => expect(Object.values(o.store.state.staged).map((s) => s.state)).toEqual(['done', 'done']));
        const asked = o.store.api.messageUploadEncrypt.bind(o.store.api);
        vi.spyOn(o.store.api, 'messageUploadEncrypt').mockImplementation(async (...a) => {
            const yes = await asked(...a);
            void settle(20).then(() => (o.chat.now = turned));
            await settle(60);
            return yes;
        });
        o.d.send(ANN, PAVEL);
        await settle(600);
        expect(o.astray).toEqual([]);
        expect(errors(o.store)).toEqual(['Could not encrypt', 'Could not encrypt']);
    });
});

describe('a file put up sealed, and the chat in the clear at Send', () => {
    it.each([
        ['a file', ['a.png']],
        ['an album', ['a.png', 'b.png']],
    ])('goes anew only once the person said yes (%s)', async (_what, names) => {
        for (const yes of [false, true]) {
            const o = await open(true);
            o.d.attach(ANN, PAVEL, names.map(pic));
            await until(() => expect(Object.values(o.store.state.staged).map((s) => s.state)).toEqual(names.map(() => 'done')));
            // Past the gate over the composer already.
            o.chat.now = { ...OFF, peer_supports: 'no' };
            vi.spyOn(o.store.api, 'messageUploadEncrypt').mockResolvedValue(false as never);
            const ask = vi.spyOn(o.store.ui, 'confirm').mockResolvedValue(yes);
            const one = vi.spyOn(o.store.api, 'messageSendFile');
            const album = vi.spyOn(o.store.api, 'messageSendAlbum');
            o.d.send(ANN, PAVEL);
            await until(() => expect(ask).toHaveBeenCalledTimes(1));
            await settle(300);
            expect(ask.mock.calls[0]![0].confirm).toBe('Send unencrypted');
            expect(one.mock.calls.length + album.mock.calls.length).toBe(yes ? 1 : 0);
            expect(o.astray).toEqual([]);
            if (!yes) expect(errors(o.store)).toEqual(names.map(() => 'Not sent'));
        }
    });
});

describe('the chat turned in the instant after it said yes: libtacky refuses the link', () => {
    it.each([
        ['a file', [pic()]],
        ['an album', [pic('a.png'), pic('b.png')]],
    ])('%s: every link is sent encrypted or not at all, and its row stays with its Retry', async (_what, files) => {
        const o = await open(false);
        const refused = new BackendError('message', 'send_file', 'send_file: not encrypted: nothing was sent', 'TACKY_MESSAGE SEND NOT_ENCRYPTED');
        const args: Array<Record<string, unknown>> = [];
        const request = o.backend.request;
        let refuse = true;
        o.backend.request = (async (m: string, n: string, a: Record<string, unknown> = {}) => {
            if (m === 'message' && (n === 'send_file' || n === 'send_album')) {
                args.push(a);
                if (refuse) throw refused;
            }
            return request(m, n, a as never);
        }) as typeof o.backend.request;
        if (files.length > 1) o.store.sendAlbum(files, 'look');
        else o.store.sendFile(files);
        await until(() => expect(errors(o.store)).toEqual(files.map(() => 'Could not encrypt')));
        expect(args.map((a) => a.require_encryption)).toEqual([1]);
        refuse = false;
        o.store.retryUpload(o.store.state.uploads[0]!.id);
        await until(() => expect(args).toHaveLength(2));
        expect(args[1]!.require_encryption).toBe(1);
    });
});

it('a row taken away while the chat is asked about sends nothing', async () => {
    const o = await open(true);
    o.d.attach(ANN, PAVEL, [pic()]);
    await until(() => expect(Object.values(o.store.state.staged)[0]?.state).toBe('done'));
    const state = o.store.api.omemoChatState.bind(o.store.api);
    let asked = false;
    vi.spyOn(o.store.api, 'omemoChatState').mockImplementation(async (...a) => {
        const s = await state(...a);
        for (const u of o.store.state.uploads) if (u.url) ((asked = true), o.store.cancelUpload(u.id));
        return s;
    });
    o.d.send(ANN, PAVEL);
    await until(() => expect(asked).toBe(true));
    await settle();
    expect(o.handed).toEqual([]);
});

it('an album\u2019s file taken away while the chat is asked about: the other goes alone', async () => {
    const o = await open(true);
    o.d.attach(ANN, PAVEL, [pic('a.png'), pic('b.png')]);
    await until(() => expect(Object.values(o.store.state.staged).map((s) => s.state)).toEqual(['done', 'done']));
    const state = o.store.api.omemoChatState.bind(o.store.api);
    vi.spyOn(o.store.api, 'omemoChatState').mockImplementation(async (...a) => {
        const s = await state(...a);
        const u = o.store.state.uploads.find((x) => x.name === 'a.png' && x.url);
        if (u) o.store.cancelUpload(u.id);
        return s;
    });
    const album = vi.spyOn(o.store.api, 'messageSendAlbum');
    const one = vi.spyOn(o.store.api, 'messageSendFile');
    o.d.send(ANN, PAVEL);
    await until(() => expect(one).toHaveBeenCalledTimes(1));
    expect(one.mock.calls[0]![2].name).toBe('b.png');
    expect(album).not.toHaveBeenCalled();
});

describe('a file the backend could not send straight, put up by the page for its row', () => {
    async function row(encryption: string) {
        const o = await open(false);
        o.store.api.messageP2pTarget = async () => `${PAVEL}/phone`;
        const up = slow();
        const get = o.store.api.messageHistory.bind(o.store.api);
        vi.spyOn(o.store.api, 'messageHistory').mockImplementation(async (...a) => (await get(...a)).map((m) => (m.is_outgoing && m.server_status === 'uploading' ? { ...m, encryption } : m)));
        o.store.sendFile([pic()]);
        await until(() => expect(o.store.state.messages.some((m) => m.server_status === 'uploading')).toBe(true));
        for (const m of o.store.state.messages) if (m.server_status === 'uploading') m.encryption = encryption;
        up();
        await settle(400);
        return o;
    }

    it('a row written without encryption never gets a sealed file\u2019s link', async () => {
        const o = await row('');
        expect(o.handed).toEqual([]);
        // The row fails rather than stay on its way for ever; the file is still here for its Retry.
        const m = o.store.state.messages.filter((x) => x.is_outgoing && x.content?.attachments?.[0]?.name === 'a.png').at(-1)!;
        expect(o.addresses).toEqual(['']);
        const slot = vi.spyOn(o.store.api, 'messageUploadSlot');
        m.encryption = 'omemo';
        o.transport.uploadNeededForTest(PAVEL, m);
        await until(() => expect(o.handed).toHaveLength(1));
        expect(slot).toHaveBeenCalledTimes(1);
    });

    it('an upload that failed fails the row too', async () => {
        const o = await open(false);
        o.store.api.messageP2pTarget = async () => `${PAVEL}/phone`;
        vi.spyOn(o.store.api, 'messageUploadSlot').mockRejectedValue(new Error('no room'));
        o.store.sendFile([pic()]);
        await until(() => expect(o.addresses).toEqual(['']));
    });

    it('one written encrypted does', async () => {
        expect((await row('omemo')).handed).toHaveLength(1);
    });
});

describe('a failed row sent again', () => {
    const file = (name: string) => ({ type: 'image', url: LINK, name, mime: 'image/png', size: 8, path: '', thumb: '' });
    const row = (content: Record<string, unknown>) =>
        ({ id: 'm1', timestamp: 5, from_jid: ANN, is_outgoing: true, encryption: 'omemo', server_status: 'failed', fail_reason: 'encrypt', content }) as unknown as Message;
    const FILES = [
        ['a file', row({ type: 'media', caption: '', attachments: [file('a.png')] }), ['a.png']],
        ['a file with a caption', row({ type: 'media', caption: 'look', attachments: [file('a.png')] }), ['a.png']],
        ['an album', row({ type: 'media', caption: 'look', attachments: [file('a.png'), file('b.png')] }), ['a.png', 'b.png']],
    ] as const;
    const words = row({ type: 'text', body: 'hi' });
    const chat = { jid: PAVEL, groupchat: false } as never;
    async function asked(yes = true) {
        const o = await open(false);
        const again = vi.spyOn(o.store.api, 'messageResend');
        const confirm = vi.spyOn(o.store.ui, 'confirm').mockResolvedValue(yes);
        const bytes = vi.spyOn(o.store, 'attachmentBytes').mockResolvedValue(new TextEncoder().encode('abcdefgh'));
        const send = vi.spyOn(o.store, 'sendFile').mockImplementation(() => undefined);
        const sent = () => send.mock.calls.map(([files, extra]) => ({ names: [...files].map((f) => f.name), caption: extra?.caption ?? '' }));
        const off = () => {
            o.chat.now = OFF;
            vi.spyOn(omemoChats(o.store), 'isOff').mockReturnValue(true);
        };
        return { ...o, again, confirm, bytes, sent, off };
    }

    describe.each(FILES)('%s', (_what, failed, names) => {
        it('in a chat that encrypts: Retry as it was written, no way without encryption', async () => {
            const o = await asked();
            expect(canResendPlain(o.store, ANN, chat, failed)).toBe(false);
            retry(o.store, ANN, PAVEL, failed);
            await until(() => expect(o.again).toHaveBeenCalledWith(ANN, PAVEL, keyOf(failed), false));
            expect(o.sent()).toEqual([]);
        });

        it('encryption switched off in the chat: Retry asks as for any file there and puts it up anew', async () => {
            const o = await asked();
            o.off();
            retry(o.store, ANN, PAVEL, failed);
            await until(() => expect(o.sent()).toEqual([{ names, caption: failed.content?.caption ?? '' }]));
            expect(o.confirm.mock.calls[0]![0].title).toBe(names.length > 1 ? 'Send these files unencrypted?' : 'Send this file unencrypted?');
            expect(o.again).not.toHaveBeenCalled();
            expect(o.plain).toEqual([]);
        });

        it.each([
            ['the chat encrypts', false],
            ['the chat is off', true],
        ])('marked to go without encryption, failed for another reason (%s): Retry never sends it as it is', async (_where, off) => {
            const o = await asked();
            if (off) o.off();
            retry(o.store, ANN, PAVEL, { ...failed, encryption: '', fail_reason: 'not-in-room' } as Message);
            await until(() => expect(o.sent()).toEqual([{ names, caption: failed.content?.caption ?? '' }]));
            expect(o.confirm).toHaveBeenCalledTimes(off ? 1 : 0);
            expect(o.again).not.toHaveBeenCalled();
        });

        it('pressed twice while the file is fetched: it goes once', async () => {
            const o = await asked();
            o.off();
            let have!: (b: Uint8Array) => void;
            o.bytes.mockImplementation(() => new Promise((r) => (have = r)) as never);
            retry(o.store, ANN, PAVEL, failed);
            await until(() => expect(o.bytes).toHaveBeenCalledTimes(1));
            retry(o.store, ANN, PAVEL, failed);
            await settle();
            expect(o.bytes).toHaveBeenCalledTimes(1);
            expect(o.confirm).toHaveBeenCalledTimes(1);
            o.bytes.mockResolvedValue(new TextEncoder().encode('abcdefgh'));
            have(new TextEncoder().encode('abcdefgh'));
            await until(() => expect(o.sent()).toHaveLength(1));
            // On its way, not there yet.
            retry(o.store, ANN, PAVEL, failed);
            await settle();
            expect(o.sent()).toHaveLength(1);
        });

        it('a No there sends nothing', async () => {
            const o = await asked(false);
            o.off();
            retry(o.store, ANN, PAVEL, failed);
            await until(() => expect(o.confirm).toHaveBeenCalled());
            await settle();
            expect(o.sent()).toEqual([]);
            expect(o.again).not.toHaveBeenCalled();
        });

        it('the file not to be had: said, and nothing sent', async () => {
            const o = await asked();
            o.off();
            o.bytes.mockRejectedValue(new Error('404'));
            const toast = vi.spyOn(o.store.ui, 'toast');
            retry(o.store, ANN, PAVEL, failed);
            await until(() => expect(toast.mock.calls[0]?.[0]).toBe('a.png can no longer be read. Attach it again.'));
            expect(o.sent()).toEqual([]);
            expect(o.again).not.toHaveBeenCalled();
        });

        it('"Send without encryption", once the chat is off: anew, never the sealed link', async () => {
            const o = await asked();
            o.off();
            expect(canResendPlain(o.store, ANN, chat, failed)).toBe(true);
            await confirmResendPlain(o.store, ANN, PAVEL, failed);
            expect(o.sent()).toEqual([{ names, caption: failed.content?.caption ?? '' }]);
            expect(o.plain).toEqual([]);
        });
    });

    it('libtacky\u2019s own refusal of one is said in plain words', () => {
        expect(sendErrorText('an encrypted file is not sent without encryption')).toBe('An encrypted file is not sent without encryption');
    });

    it('words that name a sealed file\u2019s link go encrypted or not at all', async () => {
        const o = await asked();
        o.off();
        const link = row({ type: 'text', body: `see ${LINK} here` });
        const toast = vi.spyOn(o.store.ui, 'toast');
        const caption = (url: string) => row({ type: 'media', caption: `see ${LINK}`, attachments: [{ ...file('a.png'), url }] });
        for (const m of [link, caption('https://up.example/a.png'), caption(LINK)]) {
            expect(canResendPlain(o.store, ANN, chat, m)).toBe(false);
            toast.mockClear();
            retry(o.store, ANN, PAVEL, { ...m, encryption: '' } as Message);
            await settle();
            expect(toast.mock.calls[0]?.[0]).toBe('This text has the key of an encrypted file. Copy it to send it anyway.');
        }
        // Written encrypted, the chat off since: its caption would go in the clear with the file.
        toast.mockClear();
        retry(o.store, ANN, PAVEL, caption(LINK));
        await until(() => expect(toast).toHaveBeenCalled());
        expect(o.again).not.toHaveBeenCalled();
        expect(o.sent()).toEqual([]);
        retry(o.store, ANN, PAVEL, link);
        expect(o.again).toHaveBeenCalledWith(ANN, PAVEL, keyOf(link), false);
    });

    it('a file of an OpenPGP chat is sent again as it was, unasked', async () => {
        const o = await asked();
        o.off();
        const m = { ...FILES[0][1], encryption: 'openpgp' } as Message;
        retry(o.store, ANN, PAVEL, m);
        await until(() => expect(o.again).toHaveBeenCalledWith(ANN, PAVEL, keyOf(m), false));
        expect(o.confirm).not.toHaveBeenCalled();
    });

    it('words go as they did', async () => {
        const o = await asked();
        expect(canResendPlain(o.store, ANN, chat, words)).toBe(true);
        await confirmResendPlain(o.store, ANN, PAVEL, words);
        expect(o.again).toHaveBeenCalledWith(ANN, PAVEL, keyOf(words), true);
        expect(o.sent()).toEqual([]);
    });
});

describe('the guard itself', () => {
    it('TackyApi takes no sealed link but through it', async () => {
        const o = await open(false);
        const send = () => o.store.api.messageSendFile(ANN, PAVEL, { url: LINK, name: 'a.png' }, true);
        expect(send).toThrow('a sealed link was not checked');
        expect(() => o.store.api.messageSendAlbum(ANN, PAVEL, [{ url: LINK } as never, { path: '/x' } as never])).toThrow();
        expect(() => o.store.api.messageUploaded(ANN, PAVEL, '@5', LINK)).toThrow();
        const { handOver } = await import('../src/state/link-guard.js');
        expect(await handOver(o.store, ANN, PAVEL, () => void send()?.catch(() => undefined))).toBe(true);
        expect(send).toThrow();
    });

    it('is a no for a private message in a room, for no answer, and for OpenPGP where OMEMO alone will do', async () => {
        const { linkGoes } = await import('../src/state/link-guard.js');
        const o = await open(false);
        expect(await linkGoes(o.store, ANN, PAVEL)).toBe(true);
        expect(await linkGoes(o.store, ANN, 'tacky@conference.another.im/kalev')).toBe(false);
        expect(await linkGoes(o.store, ANN, 'reed@example.net')).toBe(false);
        const state = vi.spyOn(o.store.api, 'omemoChatState').mockRejectedValue(new Error('no'));
        expect(await linkGoes(o.store, ANN, PAVEL)).toBe(false);
        state.mockRestore();
        vi.spyOn(o.store, 'peekFeature').mockReturnValue({ chat: () => ({ enabled: true }) } as never);
        vi.spyOn(o.store.api.wire.ox, 'chat_state').mockResolvedValue({ enabled: true } as never);
        expect(await linkGoes(o.store, ANN, PAVEL)).toBe(true);
        expect(await linkGoes(o.store, ANN, PAVEL, true)).toBe(false);
    });

    it('looks once more after the call, and tells the log alone, without the link or the chat', async () => {
        const o = await open(false);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { handOver } = await import('../src/state/link-guard.js');
        await handOver(o.store, ANN, PAVEL, () => void (o.chat.now = OFF));
        const said = () => warn.mock.calls.flat().join();
        await until(() => expect(said()).toContain('a sealed file was sent as its chat stopped being encrypted'));
        expect(said()).not.toMatch(/aesgcm|pavel/);
    });
});

it('an album refused in the instant after the yes keeps its words for the Retry', async () => {
    const o = await open(false);
    const refused = new BackendError('message', 'send_album', 'x', 'TACKY_MESSAGE SEND NOT_ENCRYPTED');
    const args: Array<Record<string, unknown>> = [];
    const request = o.backend.request;
    let refuse = true;
    o.backend.request = (async (m: string, n: string, a: Record<string, unknown> = {}) => {
        if (m === 'message' && (n === 'send_file' || n === 'send_album' || n === 'send')) {
            args.push({ n, ...a });
            if (refuse) throw refused;
        }
        return request(m, n, a as never);
    }) as typeof o.backend.request;
    o.store.sendAlbum([pic('a.png'), pic('b.png')], 'look');
    await until(() => expect(errors(o.store)).toHaveLength(2));
    await until(() => expect(errors(o.store)).toEqual(['Could not encrypt', 'Could not encrypt']));
    refuse = false;
    for (const u of [...o.store.state.uploads]) o.store.retryUpload(u.id);
    await until(() => expect(args).toHaveLength(3));
    expect(args.slice(1).map((a) => a.caption).filter(Boolean)).toEqual(['look']);
});
