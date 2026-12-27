// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError, httpGet, httpPut, type HttpOptions } from '../src/protocol/http.js';
import { aesgcmUrl, encryptMedia, isAesgcmUrl } from '../src/protocol/media.js';
import type { Message } from '../src/protocol/model.js';
import { plainForwardAsked } from '../src/state/forward.js';
import { anonymousLines } from '../src/state/report.js';
import { UploadLimits } from '../src/state/upload-limit.js';
import { cleansPhotos } from '../src/state/preferences.js';
import { traceSink, traceTopics } from '../src/trace.js';
import { retry } from '../src/views/chat-actions.js';
import { flush } from './fake-transport.js';
import { phoneJpeg } from './photo-files.js';
import { sha256Base64 } from '../src/state/uploads.js';
import { KNOWN } from './report-corpus.js';
import { rig, until, type Rig } from './state-cov-helpers-a.js';

/*
 * A sealed file forwarded into a chat that is not encrypted, in a browser:
 * libtacky (1.5.0) has the row and asks the page for the file, `message
 * <UploadNeeded>` with `source`, the original's link with its key. The page
 * fetches it, opens it, puts it up as the chat goes and answers `message
 * uploaded` once, an empty url for a failure, on every way out: later sends
 * to the chat wait for that answer.
 */

vi.mock('../src/protocol/http.js', async (orig) => ({ ...(await orig<typeof import('../src/protocol/http.js')>()), httpGet: vi.fn(), httpPut: vi.fn() }));
const GET = vi.mocked(httpGet);
const PUT = vi.mocked(httpPut);
/** The original's chat may draw the picture meanwhile, by a GET of its own (attachments.ts, with `auto`): not the forward's. */
const drawn = (o?: HttpOptions) => !!o && 'auto' in o;
const fetched = () => GET.mock.calls.filter(([, o]) => !drawn(o));

const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';

let r: Rig;
let sealed: Awaited<ReturnType<typeof encryptMedia>>;
let link = '';
let plain: Uint8Array<ArrayBuffer>;
/** Every text the page wrote anywhere a person or a file may keep it. */
let said: string[] = [];
let toasts: string[] = [];

beforeEach(async () => {
    said = [];
    toasts = [];
    for (const k of ['log', 'info', 'debug', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void said.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')));
    traceSink((level, text, obj) => void said.push(`${level} ${text} ${obj}`));
    traceTopics('all');
    plain = new TextEncoder().encode('the picture itself') as Uint8Array<ArrayBuffer>;
    await seal();
    r = await rig();
    vi.spyOn(r.store.ui, 'toast').mockImplementation((x: string) => void toasts.push(x));
    await r.backend.request('omemo', 'set_enabled', { acc: r.acc, jid: MIRA, value: 0 });
    r.transport.frames = [];
    PUT.mockReset().mockImplementation(async (_u, _b, o) => o?.onProgress?.({ loaded: 5, total: 10 }));
});
afterEach(async () => {
    traceTopics('');
    traceSink(null);
    await r.stop();
    vi.restoreAllMocks();
    // On no way out was the file's key written down.
    const key = link.split('#')[1]!;
    expect(said.filter((s) => s.includes(key) || s.includes(key.slice(-64)))).toEqual([]);
    expect(toasts.filter((s) => /:\/\/|#/.test(s))).toEqual([]);
});

async function seal(): Promise<void> {
    sealed = await encryptMedia(plain);
    link = aesgcmUrl('https://up.example/abc/pond.png', sealed);
    GET.mockReset().mockImplementation(async (_u, o) => {
        o?.onProgress?.({ loaded: sealed.bytes.byteLength / 2, total: sealed.bytes.byteLength });
        return sealed.bytes;
    });
}

/** Pavel's chat with the file in it, `n` of them. */
async function seeded(n = 1, name = 'pond.png', mime = 'image/png'): Promise<Message[]> {
    await r.store.openChat(PAVEL);
    for (let i = 0; i < n; i++) {
        r.store.api.withLink(() => void r.store.api.messageSendFile(r.acc, PAVEL, { url: link, name, size: plain.byteLength, mime } as never));
        await flush();
    }
    await until(() => r.store.state.messages.filter((m) => m.content?.attachments?.[0]?.url === link).length >= n);
    return r.store.state.messages.slice(-n);
}

const forward = (m: Message, to = MIRA) => r.store.api.messageForward(r.acc, PAVEL, m.id || `@${m.timestamp}`, to);
const uploaded = () => r.transport.sentArgs('message', 'uploaded');
const answers = () => uploaded().map((a) => String(a.url));
const row = () => r.store.state.messages.at(-1)!;
const yes = () => plainForwardAsked(r.store, r.acc, [{ jid: MIRA }]);

describe('a sealed file forwarded into the clear', () => {
    it('is fetched, opened, put up unencrypted and answered with its new url', async () => {
        const [m] = await seeded();
        yes();
        await r.store.openChat(MIRA);
        forward(m!);
        await until(() => answers().length > 0);
        expect(fetched().map((c) => c[0])).toEqual(['https://up.example/abc/pond.png']);
        expect(new Uint8Array(await (PUT.mock.calls[0]![1] as File).arrayBuffer())).toEqual(plain);
        expect(PUT.mock.calls[0]![2]!.headers).toMatchObject({ 'Content-Type': 'image/png' });
        expect(answers()[0]).toMatch(/^https?:\/\/.*pond\.png$/);
        await until(() => row().server_status === 'pending');
        // The row has the new address alone.
        expect(JSON.stringify(row())).not.toContain('aesgcm');
        // And the picture is drawn from what the page had.
        expect(fetched()).toHaveLength(1);
    });

    it('shows its way on the row: half for the fetch, half for the upload, never back', async () => {
        const [m] = await seeded();
        yes();
        await r.store.openChat(MIRA);
        const seen: number[] = [];
        r.store.subscribe(() => {
            for (const d of Object.values(r.store.state.direct)) if (d.state === 'active' && d.total) seen.push(Math.round((d.loaded / d.total) * 100));
        });
        PUT.mockImplementation(async (_u, _b, o) => {
            o?.onProgress?.({ loaded: 0, total: plain.byteLength });
            o?.onProgress?.({ loaded: plain.byteLength, total: plain.byteLength });
        });
        forward(m!);
        await until(() => answers().length > 0);
        expect(seen[0]).toBe(0);
        expect(seen.some((p) => p > 10 && p < 50)).toBe(true);
        expect(seen.at(-1)).toBe(100);
        expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    });

    it('three at once: each has its own answer', async () => {
        const ms = await seeded(3);
        yes();
        for (const m of ms) forward(m);
        await until(() => answers().length === 3);
        expect(answers().every((u) => /^https?:/.test(u))).toBe(true);
        expect(new Set(r.transport.sentArgs('message', 'uploaded').map((a) => a.id ?? a.timestamp)).size).toBe(3);
    });

    it('cleans a photo as anything put up anew is, and not with the setting off', async () => {
        plain = phoneJpeg() as Uint8Array<ArrayBuffer>;
        await seal();
        const [m] = await seeded(1, 'IMG_1.jpg', 'image/jpeg');
        yes();
        expect(cleansPhotos(r.store.settings)).toBe(true);
        forward(m!);
        await until(() => answers().length === 1);
        const first = new Uint8Array(await (PUT.mock.calls[0]![1] as File).arrayBuffer());
        expect(first.length).toBeLessThan(plain.length);
        // Told as it went, not as the original was.
        expect(uploaded()[0]).toMatchObject({ size: first.length, hash: await sha256Base64(first.slice().buffer) });
        r.store.settings.set('clean_photo_metadata', '0');
        forward(m!);
        await until(() => answers().length === 2);
        expect(new Uint8Array(await (PUT.mock.calls[1]![1] as File).arrayBuffer())).toEqual(plain);
    });

    it('goes up sealed where the chat was encrypted meanwhile', async () => {
        const [m] = await seeded();
        yes();
        GET.mockImplementation(async () => {
            await r.backend.request('omemo', 'set_enabled', { acc: r.acc, jid: MIRA, value: 1 });
            return sealed.bytes;
        });
        forward(m!);
        await until(() => answers().length > 0);
        expect(isAesgcmUrl(answers()[0]!)).toBe(true);
        expect(answers()[0]!.split('#')[1]).not.toBe(link.split('#')[1]);
        expect(PUT.mock.calls[0]![1]).toBeInstanceOf(ArrayBuffer);
        // Of the file itself, not of its ciphertext.
        expect(uploaded()[0]).toMatchObject({ size: plain.length, hash: await sha256Base64(plain.slice().buffer) });
    });
});

describe('and when it does not go', () => {
    const failing: Array<[string, () => void, RegExp]> = [
        ['the original is gone', () => GET.mockRejectedValue(new HttpError(404, 'the server answered 404')), /^pond\.png is no longer on the server\.$/],
        ['the bytes are not the file', () => GET.mockResolvedValue(new ArrayBuffer(40)), /^Upload failed: /],
        ['a word of the failure names the link', () => GET.mockImplementation(async () => Promise.reject(new Error(`cannot load ${link}`))), /^Upload failed$/],
        ['the server refuses a slot', () => void (r.transport.slotFailure = 'no upload service advertised by server'), /^Upload failed: /],
        ['the PUT fails', () => PUT.mockRejectedValue(new HttpError(500, 'the server answered 500')), /^Upload failed: /],
        ['the PUT is answered 404: the original is not what is gone', () => PUT.mockRejectedValue(new HttpError(404, 'the server answered 404')), /^Upload failed: /],
    ];
    it.each(failing)('%s: an empty url, once, and said', async (_what, breaks, words) => {
        const [m] = await seeded();
        yes();
        await r.store.openChat(MIRA);
        breaks();
        forward(m!);
        await until(() => answers().length > 0);
        await flush();
        expect(answers()).toEqual(['']);
        expect(Object.keys(uploaded()[0]!)).not.toEqual(expect.arrayContaining(['size']));
        expect(toasts).toHaveLength(1);
        expect(toasts[0]).toMatch(words);
        expect(row().server_status).toBe('failed');
    });

    it('Retry asks for it anew, and it goes', async () => {
        const [m] = await seeded();
        yes();
        await r.store.openChat(MIRA);
        r.transport.slotFailure = 'refused';
        forward(m!);
        await until(() => row().server_status === 'failed');
        r.transport.slotFailure = '';
        retry(r.store, r.acc, MIRA, row());
        expect(r.transport.sentArgs('message', 'resend')).toEqual([]);
        await until(() => answers().length === 2);
        expect(answers()[1]).toMatch(/^https?:/);
    });

    it('over the limit of the server: not fetched at all', async () => {
        vi.spyOn(UploadLimits.prototype, 'refusal').mockImplementation((_acc, size) => (size ? `file exceeds server limit (${size} > 4)` : ''));
        const [m] = await seeded();
        yes();
        forward(m!);
        await until(() => answers().length > 0);
        expect(answers()).toEqual(['']);
        expect(fetched()).toEqual([]);
        expect(toasts[0]).toContain('Too large');
    });

    it('stopped while it is fetched: answered at once, nothing put up, nothing said', async () => {
        const [m] = await seeded();
        yes();
        await r.store.openChat(MIRA);
        let signal: AbortSignal | undefined;
        GET.mockImplementation((_u, o?: HttpOptions) => new Promise((_ok, no) => {
            if (!drawn(o)) signal = o?.signal;
            o?.signal?.addEventListener('abort', () => no(new DOMException('cancelled', 'AbortError')));
        }));
        forward(m!);
        await until(() => !!signal);
        r.store.cancelTransfer(row().id || `@${row().timestamp}`, row().timestamp);
        expect(answers()).toEqual(['']);
        expect(signal!.aborted).toBe(true);
        await flush();
        expect([answers(), PUT.mock.calls, toasts]).toEqual([[''], [], []]);
        // libtacky's own transfers are not asked about it.
        expect(r.transport.sentArgs('file', 'cancel')).toEqual([]);
    });

    it('a row deleted meanwhile is let go: there is nothing to answer', async () => {
        const [m] = await seeded();
        yes();
        await r.store.openChat(MIRA);
        let signal: AbortSignal | undefined;
        GET.mockImplementation((_u, o?: HttpOptions) => new Promise(() => void (drawn(o) || (signal = o?.signal))));
        forward(m!);
        await until(() => !!signal);
        r.transport.event('message', 'Deleted', { acc: r.acc, jid: MIRA, ids: [row().id!] });
        expect(signal!.aborted).toBe(true);
        expect(answers()).toEqual([]);
    });

    it('no more than two are held in memory at once, and one that waits can be stopped', async () => {
        const ms = await seeded(3);
        yes();
        await r.store.openChat(MIRA);
        GET.mockImplementation(() => new Promise(() => undefined));
        for (const m of ms) forward(m);
        await until(() => fetched().length === 2);
        await flush();
        expect(fetched()).toHaveLength(2);
        r.store.cancelTransfer(row().id || '', row().timestamp);
        expect(answers()).toEqual(['']);
    });

    it('a file the page does not hold, with no source (1.5-rc4): answered too', async () => {
        r.transport.event('message', 'UploadNeeded', { acc: r.acc, chat: MIRA, timestamp: 5, path: '/xfer/gone' });
        expect(answers()).toEqual(['']);
    });
});

describe('nothing goes unencrypted that was not asked about', () => {
    it.each([
        ['yes', true],
        ['no', false],
    ])('the chat was encrypted when it was picked: asked before a byte goes up, %s', async (_w, ok) => {
        const [m] = await seeded(2);
        const asked = vi.spyOn(r.store.ui, 'confirm').mockResolvedValue(ok);
        forward(m!);
        forward(m!);
        await until(() => answers().length === 2);
        expect(asked).toHaveBeenCalledTimes(1);
        expect(asked.mock.calls[0]![0].title).toBe('Send this file unencrypted?');
        expect(PUT).toHaveBeenCalledTimes(ok ? 2 : 0);
        expect(answers().every((u) => (ok ? /^https?:/.test(u) : u === ''))).toBe(true);
        expect(toasts).toEqual([]);
    });
});

describe('the key of the file', () => {
    it('is cut from a line of the log that would hold the event, in each of its spellings', async () => {
        const key = link.split('#')[1]!;
        const T = '[2026-12-27 03:00:00.123 debug] ::tacky::core::wire: ';
        const lines = [
            `${T}event message <UploadNeeded> {acc ann@another.im chat ${MIRA} path {} source ${link}}`,
            `${T}event {"source":"${link}"}`,
            `${T}event {"source":"${link.replaceAll('/', '\\/')}"}`,
            `${T}event source=${encodeURIComponent(link)}`,
        ];
        const read = await anonymousLines((async function* () { yield lines.join('\n'); })(), KNOWN, '');
        expect(read.lines).toHaveLength(4);
        expect(read.lines.filter((l) => l.includes(key.slice(0, 24)) || l.includes(key.slice(-24)))).toEqual([]);
    });
});
