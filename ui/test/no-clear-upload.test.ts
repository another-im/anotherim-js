// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { InboundFrame } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import type { NoteMark } from '../src/state/uploads.js';
import { AccountsState } from '../src/state/accounts.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { drafts } from '../src/state/drafts.js';
import { askPlainRoomFiles } from '../src/state/plain-room-files.js';
import { roomWaitForTest, wordOf } from '../src/state/room-word.js';
import { Store, uploadError } from '../src/state/store.js';
import { failReasonText, type AimMessageRow } from '../src/views/message-row.js';
import { waitUntil } from './timing.js';

/*
 * No road that starts an upload puts a file of an encrypted chat on a server
 * in the clear (review S8-1): the page's own PUT is OMEMO's (a slot that
 * says `encrypt`); a Megolm chat's file goes by path, for libtacky to
 * encrypt; a secret chat takes none. Every road against every kind, in a
 * browser (the page uploads). What cannot go stays on its row, with words.
 */

/** What the page PUT, as text: the plaintext, or something else (its ciphertext). */
const puts: string[] = [];
let failPut = '';
let holdPut = false;
vi.mock('../src/protocol/http.js', async (orig) => ({
    ...(await orig<typeof import('../src/protocol/http.js')>()),
    httpPut: vi.fn(async (_url: string, body: Blob | ArrayBuffer, opts: { signal?: AbortSignal } = {}) => {
        puts.push(new TextDecoder().decode(body instanceof Blob ? await body.arrayBuffer() : body));
        if (holdPut)
            await new Promise((_, no) => opts.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')), { once: true }));
        if (failPut) throw new Error(failPut);
    }),
}));
vi.mock('../src/protocol/thumbs.js', async (orig) => ({ ...(await orig<typeof import('../src/protocol/thumbs.js')>()), wireVideoThumbnail: async () => null }));

const WORDS = 'nobody else may read this';
const PEER = 'pavel@another.im';
const text = (name: string) => new File([WORDS], name, { type: 'text/plain' });
const blob = (type: string) => new Blob([WORDS], { type });

let running: Backend | null = null;
afterEach(async () => {
    puts.length = 0;
    failPut = '';
    holdPut = false;
    vi.restoreAllMocks();
    await running?.stop();
    running = null;
    localStorage.clear();
});

type Kind = 'plain' | 'OMEMO' | 'Megolm' | 'OTR' | 'Telegram secret';

async function world() {
    const transport = new MockTransport({ autoScript: false });
    // What the backend says, and what a test has it say.
    const wire = { hear: (_: InboundFrame) => {}, hold: null as ((f: InboundFrame) => boolean) | null };
    const start = transport.start.bind(transport);
    transport.start = (hear, ...rest) => {
        wire.hear = hear;
        return start((f) => {
            if (!wire.hold?.(f)) hear(f);
        }, ...rest);
    };
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running = backend;
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const sent: Array<Record<string, unknown>> = [];
    const send = transport.send.bind(transport);
    transport.send = (f) => {
        if (f[0] === 'message' && (f[1] === 'send_file' || f[1] === 'send_album')) sent.push((f[2] ?? {}) as Record<string, unknown>);
        send(f);
    };
    const acc = store.state.activeAccount;
    await store.openChat(PEER);
    /** The chat turned to `kind`: the slot's word (libtacky's) and the row's. */
    const turn = async (kind: Kind) => {
        await backend.request('omemo', 'set_enabled', { acc, jid: PEER, value: kind === 'OMEMO' ? 1 : 0 });
        expect(!!(await store.api.messageUploadEncrypt(acc, PEER))).toBe(kind === 'OMEMO');
        const row = store.state.chats.find((c) => c.jid === PEER)!;
        const over: Partial<ChatEntry> =
            kind === 'Megolm' ? ({ matrix: { encrypted: true } } as Partial<ChatEntry>) : kind === 'OTR' ? { kind: 'secret' } : kind === 'Telegram secret' ? { kind: 'mtproto' } : {};
        wire.hear(['event', 'chatlist', 'Item', { acc, item: { ...row, ...over } }] as never);
        await waitUntil(() => {
            const now = store.state.chats.find((c) => c.jid === PEER)!;
            return now.kind === over.kind || !!now.matrix === !!over.matrix;
        });
    };
    return { store, wire, transport, backend, acc, turn, sent };
}

type World = Awaited<ReturnType<typeof world>>;
const settle = () => new Promise((r) => setTimeout(r, 150));

/** Every road that starts an upload: the file or note on it, sent in a chat of `kind`. */
const ROADS: Record<string, (w: World, kind: Kind) => Promise<void>> = {
    'a file': async (w, kind) => {
        await w.turn(kind);
        w.store.sendFile([text('a.txt')]);
    },
    'a voice note': async (w, kind) => {
        await w.turn(kind);
        w.store.sendVoice(blob('audio/webm'), 1200);
    },
    'a video note': async (w, kind) => {
        await w.turn(kind);
        w.store.sendVideoNote(blob('video/webm'), 1200, 240);
    },
    'an album': async (w, kind) => {
        await w.turn(kind);
        w.store.sendAlbum([text('a.txt'), text('b.txt')], 'two');
    },
    'a file put up from the tray': async (w, kind) => {
        await w.turn(kind);
        const d = drafts(w.store);
        const file = text('tray.txt');
        d.attach(w.acc, PEER, [file]);
        await settle();
        w.store.sendFile([file]);
    },
    'Retry of a note that failed before the chat was encrypted': async (w, kind) => {
        await w.turn('plain');
        failPut = 'http 500';
        w.store.sendVoice(blob('audio/webm'), 1200);
        await waitUntil(() => w.store.state.uploads.some((u) => u.error));
        puts.length = 0;
        failPut = '';
        await w.turn(kind);
        w.store.retryUpload(w.store.state.uploads.at(-1)!.id);
    },
    'Restart of a file that stalled': async (w, kind) => {
        await w.turn('plain');
        holdPut = true;
        w.store.sendVoice(blob('audio/webm'), 1200);
        await waitUntil(() => puts.length === 1);
        puts.length = 0;
        holdPut = false;
        await w.turn(kind);
        w.store.restartUpload(w.store.state.uploads.at(-1)!.id);
    },
    'the upload a direct transfer fell back to': async (w, kind) => {
        await w.turn('plain');
        vi.spyOn(w.store.api, 'messageP2pTarget').mockResolvedValue('pavel@another.im/phone' as never);
        // The backend asks for the upload only once the chat has turned.
        let needed: InboundFrame | null = null;
        w.wire.hold = (f) => (/UploadNeeded/.test(JSON.stringify(f)) ? ((needed = f), true) : false);
        w.store.sendFile([text('direct.txt')]);
        await waitUntil(() => needed !== null);
        w.sent.length = 0;
        await w.turn(kind);
        w.wire.hear(needed!);
    },
};

describe('no upload of an encrypted chat in the clear, by any road (S8-1)', () => {
    for (const kind of ['OMEMO', 'Megolm', 'OTR', 'Telegram secret'] as const)
        for (const [road, go] of Object.entries(ROADS))
            it(`${kind}: ${road}`, async () => {
                const w = await world();
                const toast = vi.spyOn(w.store.ui, 'toast');
                await go(w, kind);
                await settle();
                expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);
                if (kind === 'OMEMO') expect(puts.length).toBeGreaterThan(0);
                else expect(puts).toEqual([]);
                if (road === 'the upload a direct transfer fell back to') {
                    if (kind !== 'OMEMO') expect(toast).toHaveBeenCalled();
                    return;
                }
                if (kind === 'Megolm') {
                    // By its path, which libtacky encrypts; a note still a note.
                    expect(w.sent).toHaveLength(1);
                    expect(JSON.stringify(w.sent[0])).toMatch(/"path":"[^"]+"/);
                    const want: Partial<NoteMark> | null = /note/.test(road) || /Restart/.test(road) ? { kind: road.includes('video') ? 'video_note' : 'voice' } : null;
                    if (want) expect(w.sent[0]).toMatchObject(want);
                }
                if (kind === 'OTR' || kind === 'Telegram secret') {
                    // Refused in words; what was recorded is kept on its row.
                    expect(w.sent).toEqual([]);
                    const row = w.store.state.uploads.at(-1);
                    if (/note|Restart/.test(road)) expect(row?.error).toBe('A secret chat carries text only.');
                    else expect(toast).toHaveBeenCalledWith('A secret chat carries text only.', 5000);
                }
            });

    it('a chat in the clear still sends its note as it did', async () => {
        const w = await world();
        await ROADS['a voice note']!(w, 'plain');
        await waitUntil(() => w.sent.length === 1);
        expect(puts).toEqual([WORDS]);
        expect(w.sent[0]).toMatchObject({ kind: 'voice' });
    });

    it('a Megolm chat where the backend takes no path: the note stays on its row, with words, nothing put up', async () => {
        const w = await world();
        await w.turn('Megolm');
        Object.defineProperty(w.backend, 'files', { value: undefined, configurable: true });
        w.store.sendVoice(blob('audio/webm'), 1200);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        expect(puts).toEqual([]);
        expect(w.store.state.uploads.at(-1)!.error).toBe('Could not encrypt');
    });

    it('a send_file the backend refuses after the upload leaves the note on its row, with the reason', async () => {
        const w = await world();
        await w.turn('OMEMO');
        const send = w.transport.send.bind(w.transport);
        w.transport.send = (f) => {
            if (f[0] === 'message' && f[1] === 'send_file' && f[3] !== undefined) queueMicrotask(() => w.wire.hear(['error', f[3]!, 'send_file: not now']));
            else send(f);
        };
        w.store.sendVoice(blob('audio/webm'), 1200);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        expect(w.store.state.uploads.at(-1)!.error).toMatch(/not now/i);
    });
});

/*
 * A private room this device has not heard yet, its service silent (0.10.3:
 * the picture went up in the clear at once). The mock answers as a libtacky
 * before 1.4.5 does, whose slot for such a room is one in the clear: the page
 * holds the file by itself.
 */
const ROOM = 'tacky@conference.another.im';

describe('a file for a room that has not answered yet', () => {
    const silent = (w: World, value: number) => w.backend.request('mock', 'roomSilent', { jid: ROOM, value });
    async function room() {
        const w = await world();
        const row = w.store.state.chats.find((c) => c.groupchat && c.jid.split('?')[0] === ROOM)!;
        await w.store.openChat(row.jid);
        const asked = vi.spyOn(w.store.ui, 'confirm').mockResolvedValue(true);
        return { w, jid: row.jid, asked };
    }
    const roads: Record<string, (w: World, jid: string) => void | Promise<void>> = {
        'a file': (w) => w.store.sendFile([text('a.txt')]),
        'a voice note': (w) => w.store.sendVoice(blob('audio/webm'), 1200),
        'a video note': (w) => w.store.sendVideoNote(blob('video/webm'), 1200, 240),
        'an album': (w) => w.store.sendAlbum([text('a.txt'), text('b.txt')], 'two'),
        // The picker, a paste, a drop and a share from another app all queue in the tray first.
        'a file from the tray': async (w, jid) => {
            const file = text('tray.txt');
            drafts(w.store).attach(w.acc, jid, [file]);
            await settle();
            expect(await askPlainRoomFiles(w.store, w.acc, jid, 1)).toBe(true);
            w.store.sendFile([file]);
        },
        Retry: async (w, jid) => {
            await silent(w, 0);
            failPut = 'http 500';
            w.store.sendVoice(blob('audio/webm'), 1200);
            await waitUntil(() => w.store.state.uploads.some((u) => u.error));
            failPut = '';
            puts.length = 0;
            await silent(w, 1);
            expect(jid).toBeTruthy();
            w.store.retryUpload(w.store.state.uploads.at(-1)!.id);
        },
        Restart: async (w) => {
            await silent(w, 0);
            holdPut = true;
            w.store.sendVoice(blob('audio/webm'), 1200);
            await waitUntil(() => puts.length === 1);
            puts.length = 0;
            holdPut = false;
            await silent(w, 1);
            w.store.restartUpload(w.store.state.uploads.at(-1)!.id);
        },
    };
    for (const [road, go] of Object.entries(roads))
        it(`${road}: waits, asks nothing, and goes encrypted by itself once the room has answered`, async () => {
            const { w, jid, asked } = await room();
            await silent(w, 1);
            await go(w, jid);
            await settle();
            expect(puts).toEqual([]);
            expect(w.sent).toEqual([]);
            expect(asked).not.toHaveBeenCalled();
            const n = road === 'an album' ? 2 : 1;
            expect(w.store.state.uploads.filter((u) => u.waiting && !u.error)).toHaveLength(n);
            await silent(w, 0);
            await waitUntil(() => w.sent.length === 1);
            expect(puts).toHaveLength(n);
            expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);
            expect(JSON.stringify(w.sent[0])).toContain('aesgcm://');
            expect(asked).not.toHaveBeenCalled();
        });

    it('by its path (the desktop and Android apps): held as well, then handed over', async () => {
        const { w } = await room();
        Object.defineProperty(w.backend, 'hostUploads', { value: true, configurable: true });
        await silent(w, 1);
        w.store.sendVoice(blob('audio/webm'), 1200);
        await settle();
        expect(w.sent).toEqual([]);
        await silent(w, 0);
        await waitUntil(() => w.sent.length === 1);
        expect(JSON.stringify(w.sent[0])).toMatch(/"path":"[^"]+"/);
        expect(puts).toEqual([]);
    });

    it('a room that turns out to be in the clear: asked about then, once for the album; a no puts nothing up', async () => {
        const { w, asked } = await room();
        await w.backend.request('omemo', 'set_enabled', { acc: w.acc, jid: ROOM, value: 0 });
        await silent(w, 1);
        w.store.sendAlbum([text('a.txt'), text('b.txt')], 'two');
        await settle();
        expect(asked).not.toHaveBeenCalled();
        await silent(w, 0);
        await waitUntil(() => w.sent.length === 1);
        expect(asked).toHaveBeenCalledTimes(1);
        expect(puts).toEqual([WORDS, WORDS]);

        puts.length = 0;
        asked.mockResolvedValue(false);
        await silent(w, 1);
        w.store.sendFile([text('c.txt')]);
        await settle();
        await silent(w, 0);
        await waitUntil(() => w.store.state.uploads.some((u) => u.name === 'c.txt' && u.error === 'Not sent'));
        expect(puts).toEqual([]);
    });

    it("the word of a room_status: clear strictly where the room has said what it is and it is not on", () => {
        const seen: Record<string, string> = {};
        for (const enabled of [true, false])
            for (const reasons of [[], ['unknown'], ['unknown', 'gateway'], ['gateway'], ['not_members_only', 'anonymous']])
                for (const eligible of [true, false])
                    for (const channel of [true, false]) {
                        const word = wordOf({ enabled, reasons, eligible, channel });
                        const want = enabled ? (channel || !reasons.includes('unknown') ? 'sealed' : 'unknown') : reasons.includes('unknown') ? 'unknown' : 'clear';
                        expect([enabled, reasons, eligible, channel, word]).toEqual([enabled, reasons, eligible, channel, want]);
                        seen[word] = '';
                    }
        expect(Object.keys(seen).sort()).toEqual(['clear', 'sealed', 'unknown']);
        // Nothing said is no word.
        expect([wordOf(null), wordOf({}), wordOf({ enabled: false })]).toEqual(['unknown', 'unknown', 'unknown']);
    });

    const inTheClear = (w: World) => w.backend.request('omemo', 'set_enabled', { acc: w.acc, jid: ROOM, value: 0 });

    it('(a) the question is owed at a Retry: the room answered, in the clear, after the row had failed', async () => {
        roomWaitForTest(80);
        const { w, asked } = await room();
        await inTheClear(w);
        await silent(w, 1);
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        roomWaitForTest();
        await silent(w, 0);
        expect(asked).not.toHaveBeenCalled();
        asked.mockResolvedValue(false);
        w.store.retryUpload(w.store.state.uploads.at(-1)!.id);
        await waitUntil(() => w.store.state.uploads.at(-1)?.error === 'Not sent');
        expect(asked).toHaveBeenCalledTimes(1);
        expect(puts).toEqual([]);
        // A no owes it still; a yes ends it.
        asked.mockResolvedValue(true);
        w.store.retryUpload(w.store.state.uploads.at(-1)!.id);
        await waitUntil(() => w.sent.length === 1);
        expect(asked).toHaveBeenCalledTimes(2);
        expect(puts).toEqual([WORDS]);
    });

    for (const [what, send, n] of [
        ['a file', (w: World) => w.store.sendFile([text('a.txt')]), 1],
        ['a voice note', (w: World) => w.store.sendVoice(blob('audio/webm'), 1200), 1],
        ['an album', (w: World) => w.store.sendAlbum([text('a.txt'), text('b.txt')], ''), 2],
    ] as const)
        it(`(b) the room answers, in the clear, between Send's gate and the file's way out: ${what} is asked about`, async () => {
            const { w, jid, asked } = await room();
            await inTheClear(w);
            await silent(w, 1);
            // What the composer does: the gate, then the send.
            expect(await askPlainRoomFiles(w.store, w.acc, jid, n)).toBe(true);
            expect(asked).not.toHaveBeenCalled();
            await silent(w, 0);
            send(w);
            await waitUntil(() => w.sent.length === 1);
            expect(asked).toHaveBeenCalledTimes(1);
            expect(puts).toHaveLength(n);
            // The next one is asked about at its own gate, once.
            asked.mockClear();
            expect(await askPlainRoomFiles(w.store, w.acc, jid, 1)).toBe(true);
            w.store.sendFile([text('later.txt')]);
            await waitUntil(() => w.sent.length === 2);
            expect(asked).toHaveBeenCalledTimes(1);
        });

    it('a question that failed for now is asked again; one that can have no answer fails at once, in its own words', async () => {
        const { w } = await room();
        const status = w.store.api.omemoRoomStatus.bind(w.store.api);
        const ask = vi.spyOn(w.store.api, 'omemoRoomStatus').mockRejectedValue(new Error('no reply in 30000ms'));
        w.store.sendFile([text('a.txt')]);
        await settle();
        expect(w.store.state.uploads.at(-1)).toMatchObject({ waiting: true, error: '' });
        ask.mockImplementation(status);
        // The next word of the room, or five seconds.
        await silent(w, 0);
        await waitUntil(() => w.sent.length === 1);
        expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);

        puts.length = 0;
        ask.mockRejectedValue(new Error('unknown method: omemo room_status'));
        const t0 = Date.now();
        w.store.sendFile([text('b.txt')]);
        await waitUntil(() => w.store.state.uploads.some((u) => u.name === 'b.txt' && !!u.error));
        expect(Date.now() - t0).toBeLessThan(5000);
        expect(w.store.state.uploads.find((u) => u.name === 'b.txt')!.error).toMatch(/unknown method/);
        expect(puts).toEqual([]);
    });

    it("a gateway's room that has spoken, and one with encryption switched off, wait for nothing", async () => {
        const { w } = await room();
        const ask = vi.spyOn(w.store.api, 'omemoRoomStatus');
        for (const reasons of [['gateway'], ['not_members_only', 'anonymous', 'gateway']]) {
            w.sent.length = 0;
            ask.mockResolvedValue({ eligible: false, enabled: false, reasons } as never);
            await inTheClear(w);
            w.store.sendFile([text('a.txt')]);
            await waitUntil(() => w.sent.length === 1);
        }
        expect(puts).toEqual([WORDS, WORDS]);
    });

    it('a room not in the chat list yet (a share, a link): both guards run on its ?join address', async () => {
        const { w } = await room();
        const NEW = 'fresh@conference.another.im?join';
        const ask = vi.spyOn(w.store.api, 'omemoRoomStatus').mockResolvedValue({ eligible: false, enabled: true, reasons: ['unknown'] } as never);
        const confirm = vi.spyOn(w.store.ui, 'confirm');
        await w.store.openChat(NEW);
        expect(w.store.state.chats.some((c) => c.jid === NEW)).toBe(false);
        expect(await askPlainRoomFiles(w.store, w.acc, NEW, 1)).toBe(true);
        w.store.sendFile([text('a.txt')]);
        await settle();
        expect(ask).toHaveBeenCalledWith(w.acc, 'fresh@conference.another.im');
        expect(w.store.state.uploads.at(-1)).toMatchObject({ waiting: true, error: '' });
        // Encrypted by its own word, and a slot in the clear all the same: refused.
        const slot = w.store.api.messageUploadSlot.bind(w.store.api);
        vi.spyOn(w.store.api, 'messageUploadSlot').mockImplementation(async (...a) => ({ ...(await slot(...a)), encrypt: false }));
        ask.mockResolvedValue({ eligible: true, enabled: true, reasons: [] } as never);
        await silent(w, 0);
        w.wire.hear(['event', 'omemo', 'RoomStatus', { acc: w.acc, jid: 'fresh@conference.another.im', status: {} }] as never);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        expect(w.store.state.uploads.at(-1)!.error).toBe('Could not encrypt');
        expect([puts, confirm.mock.calls]).toEqual([[], []]);
    });

    it('a room that never answers: the row stays, says so, and its Retry sends it once the room has', async () => {
        roomWaitForTest(80);
        const { w } = await room();
        await silent(w, 1);
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        expect(w.store.state.uploads.at(-1)!.error).toBe('The room did not answer.');
        expect(puts).toEqual([]);
        await silent(w, 0);
        w.store.retryUpload(w.store.state.uploads.at(-1)!.id);
        await waitUntil(() => w.sent.length === 1);
        expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);
        roomWaitForTest();
    });

    it('cancelled while it waits: nothing goes, then or later', async () => {
        const { w } = await room();
        await silent(w, 1);
        w.store.sendFile([text('a.txt')]);
        await settle();
        w.store.cancelUpload(w.store.state.uploads.at(-1)!.id);
        await silent(w, 0);
        await settle();
        expect(w.store.state.uploads).toEqual([]);
        expect([puts, w.sent]).toEqual([[], []]);
    });

    it('a slot in the clear for an encrypted room, whatever gave it: nothing is put up', async () => {
        const { w } = await room();
        const slot = w.store.api.messageUploadSlot.bind(w.store.api);
        vi.spyOn(w.store.api, 'messageUploadSlot').mockImplementation(async (...a) => ({ ...(await slot(...a)), encrypt: false }));
        w.store.sendVoice(blob('audio/webm'), 1200);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        expect(w.store.state.uploads.at(-1)!.error).toBe('Could not encrypt');
        expect(puts).toEqual([]);
    });

    it("libtacky's own bound is said in the same words", async () => {
        expect(uploadError(new Error('upload_slot: the room has not said {MESSAGE ROOM_UNKNOWN}'), text('a.txt'))).toBe('The room did not answer.');
        expect(uploadError(new Error('policy-violation: quota reached'), text('a.txt'))).toMatch(/quota reached/);
        expect(failReasonText('room_unknown')).toBe('The room did not answer.');
        // libtacky 1.5.0-rc2 fails such a line in a room whose encryption is on too, with words of its own.
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = {
            timestamp: 1, is_outgoing: true, edited: false, edited_ts: 0, retracted: false, reply_to_ts: 0, reactions: {}, encryption: 'unknown', server_status: 'failed', fail_reason: 'room_unknown',
            error: 'the room did not say what it is, and encryption is switched on for this chat: switch it off to write there without',
            content: { type: 'text', body: 'hi' },
        };
        document.body.append(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.failed-line .why')!.textContent).toBe('The room did not answer.');
        expect(el.shadowRoot!.querySelector<HTMLElement>('.failed')!.title).toBe('The room did not answer.');
        el.remove();
    });
});

/*
 * A contact whose device lists are still out: libtacky has the chat on by
 * default, and in the clear once they name no device. A file waits for that,
 * as in a room that has not spoken, and is asked about only then.
 */
describe('a file for a contact whose devices are not known yet', () => {
    const LOOKING = { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' };
    /** libtacky's state of the chat as `say` has it, over a backend that would put the file up as `kind`. */
    async function contact(kind: Kind) {
        const w = await world();
        await w.turn(kind);
        let now: Record<string, unknown> = LOOKING;
        vi.spyOn(w.store.api, 'omemoChatState').mockImplementation(async (_a, jid) => ({ jid, ...now }) as never);
        const prepared = vi.spyOn(w.store.api, 'omemoPrepareChat');
        const say = (state: Record<string, unknown>) => {
            now = state;
            w.wire.hear(['event', 'omemo', 'ChatState', { acc: w.acc, jid: PEER, state: { jid: PEER, ...state } }] as never);
        };
        const asked = vi.spyOn(w.store.ui, 'confirm').mockResolvedValue(true);
        return { w, say, asked, prepared };
    }
    const none = { enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' };
    const some = { enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' };
    const roads: Record<string, (w: World) => void | Promise<void>> = {
        'a file': (w) => w.store.sendFile([text('a.txt')]),
        'a voice note': (w) => w.store.sendVoice(blob('audio/webm'), 1200),
        'an album': (w) => w.store.sendAlbum([text('a.txt'), text('b.txt')], 'two'),
        'a file from the tray': async (w) => {
            const file = text('tray.txt');
            drafts(w.store).attach(w.acc, PEER, [file]);
            await settle();
            expect(await askPlainRoomFiles(w.store, w.acc, PEER, 1)).toBe(true);
            puts.length = 0;
            w.store.sendFile([file]);
        },
    };
    for (const [road, go] of Object.entries(roads)) {
        const n = road === 'an album' ? 2 : 1;
        it(`${road}: waits, asks nothing, and goes encrypted by itself where they have a device`, async () => {
            const { w, say, asked, prepared } = await contact('OMEMO');
            await go(w);
            await settle();
            expect([puts, w.sent]).toEqual([[], []]);
            expect(w.store.state.uploads.filter((u) => u.waiting && !u.error)).toHaveLength(n);
            expect(prepared).toHaveBeenCalledWith(w.acc, PEER);
            say(some);
            await waitUntil(() => w.sent.length === 1);
            expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);
            expect(JSON.stringify(w.sent[0])).toContain('aesgcm://');
            expect(asked).not.toHaveBeenCalled();
        });

        it(`${road}: asked about once they turn out to have none; a no puts nothing up`, async () => {
            for (const yes of [true, false]) {
                puts.length = 0;
                const { w, say, asked } = await contact('plain');
                asked.mockResolvedValue(yes);
                const words = vi.spyOn(w.store.api, 'messageSend');
                await go(w);
                await settle();
                expect([puts, w.sent, asked.mock.calls]).toEqual([[], [], []]);
                say(none);
                if (yes) await waitUntil(() => w.sent.length === 1);
                else await waitUntil(() => w.store.state.uploads.filter((u) => u.error === 'Not sent').length === n);
                await settle();
                expect(asked).toHaveBeenCalledTimes(1);
                expect(puts).toHaveLength(yes ? n : 0);
                // Nor any message: an album's words go with it or not at all.
                expect(w.sent).toHaveLength(yes ? 1 : 0);
                expect(words).not.toHaveBeenCalled();
                await w.backend.stop();
            }
        });
    }

    it('by its path (the desktop and Android apps): held as well, then handed over', async () => {
        const { w, say } = await contact('OMEMO');
        Object.defineProperty(w.backend, 'hostUploads', { value: true, configurable: true });
        w.store.sendVoice(blob('audio/webm'), 1200);
        await settle();
        expect(w.sent).toEqual([]);
        say(some);
        await waitUntil(() => w.sent.length === 1);
        expect(JSON.stringify(w.sent[0])).toMatch(/"path":"[^"]+"/);
    });

    it('an album refused at its rows keeps its words, the reply and the thread for the Retry of its last file', async () => {
        const { w, say, asked } = await contact('plain');
        asked.mockResolvedValue(false);
        const words = vi.spyOn(w.store.api, 'messageSend');
        w.store.sendAlbum([text('a.txt'), text('b.txt')], 'two', 'm-7' as never, [], { thread: 't1' });
        await settle();
        say(none);
        await waitUntil(() => w.store.state.uploads.filter((u) => u.error === 'Not sent').length === 2);
        await settle();
        expect([puts, w.sent, words.mock.calls]).toEqual([[], [], []]);
        const file = vi.spyOn(w.store.api, 'messageSendFile');
        asked.mockResolvedValue(true);
        w.store.retryUpload(w.store.state.uploads.find((u) => u.name === 'b.txt')!.id);
        await waitUntil(() => w.sent.length === 1);
        expect(file.mock.calls[0]![2]).toMatchObject({ name: 'b.txt', caption: 'two', replyTo: 'm-7', thread: 't1' });
        w.store.retryUpload(w.store.state.uploads.find((u) => u.name === 'a.txt')!.id);
        await waitUntil(() => w.sent.length === 2);
        expect(file.mock.calls[1]![2]).toMatchObject({ name: 'a.txt', thread: 't1' });
        expect(file.mock.calls[1]![2].caption).toBeUndefined();
        expect(words).not.toHaveBeenCalled();
    });

    // Send takes the file though libtacky is busy: whoever takes it on asks.
    it.each([
        ["a room's private message", 'tacky@conference.another.im/Kalev', { enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' }],
        ['Saved messages with encryption off', '', { enabled: false, explicit: true, peer_supports: 'yes', reason: 'off_by_user' }],
    ])('libtacky busy at Send: %s is asked about at the row; a no puts nothing up', async (_what, chat, state) => {
        const { w, asked } = await contact('plain');
        const jid = chat || w.acc;
        await w.store.openChat(jid);
        vi.mocked(w.store.api.omemoChatState).mockImplementation(async (_a, j) => (await new Promise((r) => setTimeout(r, 400)), { jid: j, ...state }) as never);
        asked.mockResolvedValue(false);
        expect(await askPlainRoomFiles(w.store, w.acc, jid, 1)).toBe(true);
        expect(asked).not.toHaveBeenCalled();
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error || w.sent.length > 0);
        expect(asked).toHaveBeenCalledTimes(1);
        expect([puts, w.sent]).toEqual([[], []]);
        expect(w.store.state.uploads.at(-1)!.error).toBe('Not sent');
    });

    it('libtacky busy at Send in an app that is not connected: asked at Send, however long the word takes, since the file is libtacky\'s from there', async () => {
        const { w, asked } = await contact('plain');
        Object.defineProperty(w.backend, 'hostUploads', { value: true, configurable: true });
        w.wire.hear(['event', 'conn', 'State', { acc: w.acc, state: 'connecting' }] as never);
        vi.mocked(w.store.api.omemoChatState).mockImplementation(async (_a, j) => (await new Promise((r) => setTimeout(r, 400)), { jid: j, ...none }) as never);
        asked.mockResolvedValue(false);
        expect(await askPlainRoomFiles(w.store, w.acc, PEER, 1)).toBe(false);
        expect(asked).toHaveBeenCalledTimes(1);
    });

    it('refused at its row in an app, then tried again while not connected: asked again, and not handed over on a no', async () => {
        const { w, say, asked } = await contact('plain');
        Object.defineProperty(w.backend, 'hostUploads', { value: true, configurable: true });
        asked.mockResolvedValue(false);
        const row = () => w.store.state.uploads.at(-1);
        w.store.sendFile([text('a.txt')]);
        await settle();
        say(none);
        await waitUntil(() => row()?.error === 'Not sent');
        w.wire.hear(['event', 'conn', 'State', { acc: w.acc, state: 'waiting' }] as never);
        const first = row()!.id;
        w.store.retryUpload(first);
        await waitUntil(() => (row() && row()!.id !== first && !!row()!.error) || w.sent.length > 0);
        expect(w.sent).toEqual([]);
        expect(row()!.error).toBe('Not sent');
        expect(asked).toHaveBeenCalledTimes(2);
        asked.mockResolvedValue(true);
        w.store.retryUpload(row()!.id);
        await waitUntil(() => w.sent.length === 1);
        expect(asked).toHaveBeenCalledTimes(3);
        expect(JSON.stringify(w.sent[0])).toMatch(/"path":"[^"]+"/);
    });

    it('let go after a refusal, in an app not connected: refused no more, a later try waits for no word', async () => {
        roomWaitForTest(80);
        const { w, say, asked } = await contact('plain');
        Object.defineProperty(w.backend, 'hostUploads', { value: true, configurable: true });
        asked.mockResolvedValue(false);
        const row = () => w.store.state.uploads.at(-1);
        const tried = async () => {
            const was = row()!.id;
            w.store.retryUpload(was);
            await waitUntil(() => (row() && row()!.id !== was && !!row()!.error) || w.sent.length > 0);
        };
        say(none);
        // Owed though the chat is known by then: Send had passed the question over.
        w.store.oweAsk(w.acc, PEER, true);
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => row()?.error === 'Not sent');
        w.wire.hear(['event', 'conn', 'State', { acc: w.acc, state: 'waiting' }] as never);
        // A yes, and libtacky takes it not this time.
        asked.mockResolvedValue(true);
        const send = w.transport.send.bind(w.transport);
        w.transport.send = (f) => {
            if (f[0] === 'message' && f[1] === 'send_file' && f[3] !== undefined) queueMicrotask(() => w.wire.hear(['error', f[3]!, 'send_file: not now']));
            else send(f);
        };
        await tried();
        expect(row()!.error).toMatch(/not now/i);
        expect(asked).toHaveBeenCalledTimes(2);
        w.transport.send = send;
        // His devices are not known any more, and offline nobody can say.
        say(LOOKING);
        await tried();
        roomWaitForTest();
        expect(w.sent).toHaveLength(1);
        expect(asked).toHaveBeenCalledTimes(2);
    });

    it('the late question passed over, the word gone for the moment: still owed, nothing goes in the clear unasked', async () => {
        const { w, say, asked } = await contact('plain');
        const state = vi.mocked(w.store.api.omemoChatState);
        w.store.sendFile([text('a.txt')]);
        await settle();
        // The word comes, and is unknown again as the question reads it.
        let n = 0;
        state.mockImplementation(async (_a, jid) => ({ jid, ...(n++ === 1 ? LOOKING : none) }) as never);
        w.wire.hear(['event', 'omemo', 'ChatState', { acc: w.acc, jid: PEER, state: { jid: PEER, ...none } }] as never);
        await waitUntil(() => w.sent.length === 1);
        expect(n).toBeGreaterThan(2);
        expect(asked).toHaveBeenCalledTimes(1);
        expect(puts).toEqual([WORDS]);
        say(none);
    });

    it('in a chat last written in the clear: asked about at Send, once, whatever is heard then; sealed where they have a device by now', async () => {
        for (const [answer, kind] of [[none, 'plain'], [some, 'OMEMO']] as const) {
            puts.length = 0;
            const { w, say, asked } = await contact(kind);
            const said = w.store.state.messages.filter((m) => m.content?.type === 'text').slice(-2);
            Object.assign(w.store.state, { messages: said.map((m) => ({ ...m, encryption: '', server_status: m.is_outgoing ? 'sent' : m.server_status })) });
            // As the open chat's header has it.
            omemoChats(w.store).get(w.acc, PEER);
            say(LOOKING);
            asked.mockResolvedValueOnce(false);
            expect(await askPlainRoomFiles(w.store, w.acc, PEER, 1)).toBe(false);
            asked.mockClear();
            expect(await askPlainRoomFiles(w.store, w.acc, PEER, 1)).toBe(true);
            expect(asked).toHaveBeenCalledTimes(1);
            w.store.sendFile([text('a.txt')]);
            await settle();
            expect(puts).toEqual([]);
            say(answer);
            await waitUntil(() => w.sent.length === 1);
            expect(asked).toHaveBeenCalledTimes(1);
            expect(puts.map((p) => p.includes(WORDS))).toEqual([kind === 'plain']);
            await w.backend.stop();
        }
    });

    it('waits for nothing once the person chose encryption, or the contact has shown a device', async () => {
        for (const state of [{ ...LOOKING, explicit: true, reason: 'explicit' }, some]) {
            puts.length = 0;
            const { w, say, asked } = await contact('OMEMO');
            say(state);
            w.store.sendFile([text('a.txt')]);
            await waitUntil(() => w.sent.length === 1);
            expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);
            expect(asked).not.toHaveBeenCalled();
            await w.backend.stop();
        }
    });

    it('a server that never answers: the row stays and says so, nothing put up', async () => {
        roomWaitForTest(80);
        const { w } = await contact('OMEMO');
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        roomWaitForTest();
        expect(w.store.state.uploads.at(-1)!.error).toBe('The server did not answer');
        expect(puts).toEqual([]);
    });
});

/*
 * The browser client offline (set so by hand, or not up yet): libtacky knows
 * of no upload service then and says the server has none, which is untrue.
 */
describe('a file sent while the account is not connected, where the page uploads', () => {
    async function offline(kind: Kind = 'plain') {
        const w = await world();
        await w.turn(kind);
        const conn = (state: string) => w.wire.hear(['event', 'conn', 'State', { acc: w.acc, state }] as never);
        const slot = vi.spyOn(w.store.api, 'messageUploadSlot');
        // The mock says its own account is up whenever a chat asks: not heard here.
        w.wire.hold = (f) => f[0] === 'event' && f[1] === 'conn';
        conn('disconnected');
        return { w, conn, slot };
    }
    const roads: Record<string, (w: World) => void | Promise<void>> = {
        'a file': (w) => w.store.sendFile([text('a.txt')]),
        'a voice note': (w) => w.store.sendVoice(blob('audio/webm'), 1200),
        'an album': (w) => w.store.sendAlbum([text('a.txt'), text('b.txt')], 'two'),
        'a file from the tray': async (w) => {
            const file = text('tray.txt');
            drafts(w.store).attach(w.acc, PEER, [file]);
            await settle();
            // The tile says nothing of a server nobody has asked.
            expect(Object.values(w.store.state.staged)).toEqual([]);
            w.store.sendFile([file]);
        },
    };
    for (const [road, go] of Object.entries(roads))
        it(`${road}: asks nothing, waits for the network, and goes by itself after the connect`, async () => {
            const { w, conn, slot } = await offline('OMEMO');
            const n = road === 'an album' ? 2 : 1;
            await go(w);
            await settle();
            expect([puts, w.sent, slot.mock.calls]).toEqual([[], [], []]);
            expect(w.store.state.uploads.filter((u) => u.offline && !u.error)).toHaveLength(n);
            const el = document.createElement('aim-message-row') as HTMLElement & { upload: unknown; updateComplete: Promise<unknown> };
            el.upload = w.store.state.uploads.at(-1);
            document.body.appendChild(el);
            await el.updateComplete;
            expect(el.shadowRoot!.querySelector('.waits')!.textContent!.trim()).toBe('Waiting for network');
            el.remove();
            conn('connecting');
            await settle();
            expect(slot).not.toHaveBeenCalled();
            conn('connected');
            await waitUntil(() => w.sent.length === 1);
            expect(puts).toHaveLength(n);
            expect(puts.filter((p) => p.includes(WORDS))).toEqual([]);
        });

    it('still passes the guards then: a contact found to have no device is asked about; the row can be taken away meanwhile', async () => {
        const { w, conn } = await offline();
        const none = { enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported' };
        let now: Record<string, unknown> = { enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' };
        vi.spyOn(w.store.api, 'omemoChatState').mockImplementation(async (_a, jid) => ({ jid, ...now }) as never);
        const asked = vi.spyOn(w.store.ui, 'confirm').mockResolvedValue(true);
        w.store.sendFile([text('a.txt')]);
        w.store.sendFile([text('b.txt')]);
        w.store.cancelUpload(w.store.state.uploads.find((u) => u.name === 'b.txt')!.id);
        conn('connected');
        await settle();
        expect([puts, asked.mock.calls]).toEqual([[], []]);
        now = none;
        w.wire.hear(['event', 'omemo', 'ChatState', { acc: w.acc, jid: PEER, state: { jid: PEER, ...none } }] as never);
        await waitUntil(() => w.sent.length === 1);
        await settle();
        expect(asked).toHaveBeenCalledTimes(1);
        expect(puts).toEqual([WORDS]);
        expect(w.store.state.uploads.some((u) => u.name === 'b.txt')).toBe(false);
    });

    it('the chat switched to no encryption while it waited: asked about, though known at once after the connect; one asked about at Send is not again', async () => {
        const off = { enabled: false, explicit: true, peer_supports: 'yes', reason: 'off_by_user' };
        const on = { enabled: true, explicit: true, peer_supports: 'yes', reason: 'explicit' };
        for (const before of [on, off]) {
            puts.length = 0;
            const { w, conn } = await offline('plain');
            let now: Record<string, unknown> = before;
            vi.spyOn(w.store.api, 'omemoChatState').mockImplementation(async (_a, jid) => ({ jid, ...now }) as never);
            const asked = vi.spyOn(w.store.ui, 'confirm').mockResolvedValue(true);
            expect(await askPlainRoomFiles(w.store, w.acc, PEER, 1)).toBe(true);
            expect(asked).toHaveBeenCalledTimes(before === off ? 1 : 0);
            w.store.sendFile([text('a.txt')]);
            await waitUntil(() => w.store.state.uploads.at(-1)?.offline === true);
            now = off;
            conn('connected');
            await waitUntil(() => w.sent.length === 1);
            expect(asked).toHaveBeenCalledTimes(1);
            expect(puts).toEqual([WORDS]);
            await w.backend.stop();
        }
    });

    it('the connection lost as it is asked: the true words, and a Retry that waits and goes; a connected server that has none is told so', async () => {
        const { w, conn, slot } = await offline('OMEMO');
        conn('connected');
        slot.mockImplementationOnce(async () => {
            conn('disconnected');
            throw new Error('no upload service advertised by server');
        });
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
        expect(w.store.state.uploads.at(-1)!.error).toBe('Not connected.');
        w.store.retryUpload(w.store.state.uploads.at(-1)!.id);
        await waitUntil(() => w.store.state.uploads.at(-1)?.offline === true);
        conn('connected');
        await waitUntil(() => w.sent.length === 1);
        slot.mockRejectedValueOnce(new Error('no upload service advertised by server'));
        w.store.sendFile([text('c.txt')]);
        await waitUntil(() => w.store.state.uploads.some((u) => u.name === 'c.txt' && !!u.error));
        expect(w.store.state.uploads.find((u) => u.name === 'c.txt')!.error).toBe('no upload service advertised by server');
    });

    it.each(['logged out here', 'removed elsewhere'])('goes with its account, %s: signed in again, nothing of it is sent', async (how) => {
        const { w, conn } = await offline('OMEMO');
        w.store.sendFile([text('a.txt')]);
        await waitUntil(() => w.store.state.uploads.at(-1)?.offline === true);
        if (how === 'logged out here') new AccountsState(w.store).logOut(w.acc);
        else w.wire.hear(['event', 'account', 'Removed', { acc: w.acc }] as never);
        expect(w.store.state.uploads).toEqual([]);
        conn('connected');
        await settle();
        expect([puts, w.sent]).toEqual([[], []]);
    });

    it('the connection lost again while the contact, or the room, has not answered: said to be that, not the server\'s silence', async () => {
        roomWaitForTest(200);
        for (const back of [false, true]) {
            const { w, conn } = await offline('OMEMO');
            vi.spyOn(w.store.api, 'omemoChatState').mockResolvedValue({ enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' } as never);
            w.store.sendFile([text('a.txt')]);
            await waitUntil(() => w.store.state.uploads.at(-1)?.offline === true);
            conn('connected');
            await waitUntil(() => w.store.state.uploads.at(-1)?.offline === false);
            if (!back) conn('waiting');
            await waitUntil(() => !!w.store.state.uploads.at(-1)?.error);
            expect(w.store.state.uploads.at(-1)!.error).toBe(back ? 'The server did not answer' : 'Not connected.');
            await w.backend.stop();
        }
        roomWaitForTest();
        expect(puts).toEqual([]);
    });
});
