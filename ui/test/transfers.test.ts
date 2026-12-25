import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { TackyApi } from '../src/protocol/api.js';
import type { InboundFrame, OutboundFrame } from '../src/protocol/frames.js';
import type { Transport } from '../src/protocol/transport.js';
import type { Transfer, UploadSlot } from '../src/protocol/model.js';
import { aesgcmUrl, encryptMedia, parseAesgcmUrl } from '../src/protocol/media.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { Attachments, isOwnHost, localHost, safeBlobType, stickerImage, UndecryptableAttachment } from '../src/state/attachments.js';
import { traceSink, traceTopics } from '../src/trace.js';
import { uploadAndSend } from '../src/state/uploads.js';
import { WAIT, waitUntil } from './timing.js';

/**
 * The page's half of a file transfer, which since the design of 2026-09-18 is
 * all of the HTTP and all of the media crypto: the backend answers `upload_slot`
 * and is handed a finished url, and everything between those two is here.
 *
 * No server. The one thing these tests must not do is prove the browser can
 * reach a host -- interop is settled by the wire format (`media.test.ts` pins
 * that against taco's own vectors), and what is left to check is the shape of
 * what we send, which a recording stand-in shows better than a socket would.
 */

// -- a stand-in for XMLHttpRequest ----------------------------------------

interface Call {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: unknown;
}

const calls: Call[] = [];
/** What the next request does. Replaced per test. */
let answer: (x: FakeXhr) => void = (x) => x.finish(201);

class FakeXhr {
    static readonly DONE = 4;
    status = 0;
    statusText = '';
    response: ArrayBuffer | null = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();

    #target = new EventTarget();
    #call: Call = { method: '', url: '', headers: {}, body: null };
    #aborted = false;

    open(method: string, url: string) {
        this.#call = { method, url, headers: {}, body: null };
    }

    setRequestHeader(name: string, value: string) {
        this.#call.headers[name] = value;
    }

    addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...args);
    }

    removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...args);
    }

    send(body: unknown) {
        this.#call.body = body;
        calls.push(this.#call);
        // Asynchronous, like the real one: a caller that only works because
        // the answer came back inside `send` would break in a browser.
        queueMicrotask(() => {
            if (!this.#aborted) answer(this);
        });
    }

    abort() {
        this.#aborted = true;
        this.#target.dispatchEvent(new Event('abort'));
    }

    /**
     * Report progress on whichever side of the transfer is moving. Node has
     * no `ProgressEvent`, and the three fields read off one are all that is
     * needed to stand in for it.
     */
    progress(loaded: number, total: number, up = false) {
        const e = Object.assign(new Event('progress'), { loaded, total, lengthComputable: total > 0 });
        (up ? this.upload : this.#target).dispatchEvent(e);
    }

    finish(status: number, body?: ArrayBuffer) {
        if (this.#aborted) return;
        this.status = status;
        this.response = body ?? null;
        this.#target.dispatchEvent(new Event('load'));
    }

    fail() {
        this.#target.dispatchEvent(new Event('error'));
    }
}

// -- a stand-in for the backend -------------------------------------------

const SLOT: UploadSlot = {
    put_url: 'https://up.example/PUT/pic.png',
    get_url: 'https://dl.example/GET/pic.png',
    headers: ['Authorization', 'Bearer xyz'],
    max_file_size: 5_242_880,
    encrypt: false,
};

class StubTransport implements Transport {
    sent: OutboundFrame[] = [];
    slot: UploadSlot = SLOT;
    settings: Record<string, string> = {};
    /** `module.method` -> the error it answers with instead of a result. */
    errors: Record<string, string> = {};
    #onFrame: ((f: InboundFrame) => void) | null = null;

    async start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
    }

    async stop() {
        this.#onFrame = null;
    }

    send(frame: OutboundFrame) {
        this.sent.push(frame);
        const [module, method, , token] = frame as [string, string, unknown, number | undefined];
        if (token === undefined) return;
        const key = `${module}.${method}`;
        const why = this.errors[key];
        if (why !== undefined) {
            queueMicrotask(() => this.#onFrame?.(['error', token, why]));
            return;
        }
        const result =
            key === 'message.upload_slot'
                ? this.slot
                : key === 'setting.get'
                  ? (this.settings[String((frame[2] as Record<string, unknown>).key)] ?? '')
                  : null;
        queueMicrotask(() => this.#onFrame?.(['result', token, result as never]));
    }

    /** Every notify of one method, args only. */
    notifies(module: string, method: string): Array<Record<string, unknown>> {
        return this.sent
            .filter((f) => f[0] === module && f[1] === method && f[3] === undefined)
            .map((f) => f[2] as Record<string, unknown>);
    }
}

const file = (name: string, type: string, body = 'hello there') =>
    new File([body], name, { type });

let saved: typeof globalThis.XMLHttpRequest;

beforeEach(() => {
    calls.length = 0;
    answer = (x) => x.finish(201);
    saved = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof globalThis.XMLHttpRequest;
});

afterEach(() => {
    globalThis.XMLHttpRequest = saved;
});

async function apiOn(transport: StubTransport): Promise<TackyApi> {
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    return new TackyApi(backend);
}

describe('uploading a file', () => {
    it('sends a recorded voice note marked as one, with its length', async () => {
        const transport = new StubTransport();
        const api = await apiOn(transport);
        await uploadAndSend(api, 'me@h', 'bob@h', file('voice-1.webm', 'audio/webm'), { kind: 'voice', duration: 4200.4 });
        const [sent] = transport.notifies('message', 'send_file');
        expect(sent).toMatchObject({ acc: 'me@h', chat: 'bob@h', mime: 'audio/webm', kind: 'voice', duration: 4200 });
    });

    it('marks nothing on an ordinary file', async () => {
        const transport = new StubTransport();
        const api = await apiOn(transport);
        await uploadAndSend(api, 'me@h', 'bob@h', file('notes.pdf', 'application/pdf'));
        const [sent] = transport.notifies('message', 'send_file');
        expect(sent).not.toHaveProperty('kind');
        expect(sent).not.toHaveProperty('duration');
    });

    it('asks for a slot, PUTs to it, and hands the url back to be sent', async () => {
        const transport = new StubTransport();
        const api = await apiOn(transport);
        await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'));

        // The slot request carries the plaintext size: the backend adds the
        // GCM tag itself, since only it knows whether there will be one.
        expect(transport.sent[0]).toEqual([
            'message',
            'upload_slot',
            { acc: 'me@h', chat: 'bob@h', name: 'pic.png', size: 11, mime: 'image/png' },
            1,
        ]);

        expect(calls).toHaveLength(1);
        expect(calls[0]!.method).toBe('PUT');
        expect(calls[0]!.url).toBe(SLOT.put_url);
        // The slot's own headers go out as given; a server that asked for an
        // Authorization gets the one it named.
        expect(calls[0]!.headers).toEqual({ Authorization: 'Bearer xyz', 'Content-Type': 'image/png' });

        // No thumbnail: node has no `createImageBitmap`, and the keys go out
        // empty rather than absent, which is what the backend's option
        // defaults expect.
        expect(transport.notifies('message', 'send_file')).toEqual([
            {
                acc: 'me@h',
                chat: 'bob@h',
                // The file's SHA-256 (libtacky 1.1.5): what anotherim-desktop needs to take the share.
                hash: 'EpmMAXBm6w0qcLlObtMZKYWFXOOQ8yG724MgIoiL0lE=',
                url: SLOT.get_url,
                name: 'pic.png',
                size: 11,
                mime: 'image/png',
                thumb: '',
                'thumb-width': 0,
                'thumb-height': 0,
            },
        ]);
    });

    /*
     * The XEP-0264 thumbnail, made here and carried by the stanza, so the
     * recipient draws the picture before any request exists. The two browser
     * APIs it needs do not exist in node, so they are stood in for -- what is
     * under test is that a thumbnail reaches `send_file`, not that a browser
     * can scale an image.
     */
    describe('with an image decoder', () => {
        let savedBitmap: unknown;
        let savedCanvas: unknown;

        beforeEach(() => {
            savedBitmap = (globalThis as Record<string, unknown>)['createImageBitmap'];
            savedCanvas = (globalThis as Record<string, unknown>)['OffscreenCanvas'];
            (globalThis as Record<string, unknown>)['createImageBitmap'] = async () => ({
                width: 1600,
                height: 900,
                close() {},
            });
            (globalThis as Record<string, unknown>)['OffscreenCanvas'] = class {
                constructor(
                    readonly width: number,
                    readonly height: number,
                ) {}
                getContext() {
                    return { drawImage() {} };
                }
                async convertToBlob() {
                    return new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: 'image/webp' });
                }
            };
        });

        afterEach(() => {
            (globalThis as Record<string, unknown>)['createImageBitmap'] = savedBitmap;
            (globalThis as Record<string, unknown>)['OffscreenCanvas'] = savedCanvas;
        });

        it('sends a thumbnail with a plaintext image share', async () => {
            const transport = new StubTransport();
            const api = await apiOn(transport);
            await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'));
            const [sent] = transport.notifies('message', 'send_file');
            expect(sent!['thumb']).toBe('data:image/webp;base64,UklGRg==');
            // 1600x900 fitted to a 160px long side, and XEP-0264's attributes
            // are the *thumbnail's* size, not the original's.
            expect(sent!['thumb-width']).toBe(160);
            expect(sent!['thumb-height']).toBe(90);
        });

        /*
         * Lane BT (0.9.0-rc1): an encrypted share's thumbnail is made too, as
         * the backend's own upload makes it; libtacky keeps it inside an
         * OMEMO 2 envelope, and beside a file_never_plain share in a
         * chat without it sends only the tiny PNG (its key is in the clear
         * there anyway), never the full thumbnail in the clear.
         */
        it('sends the thumbnail with an encrypted share too, for libtacky to place', async () => {
            const transport = new StubTransport();
            transport.slot = { ...SLOT, encrypt: true };
            const api = await apiOn(transport);
            await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'), { handOver: async (call) => (api.withLink(call), true) });
            const [sent] = transport.notifies('message', 'send_file');
            expect(sent!['thumb']).toBe('data:image/webp;base64,UklGRg==');
        });

        it('sends no thumbnail for something that is not an image', async () => {
            const transport = new StubTransport();
            const api = await apiOn(transport);
            await uploadAndSend(api, 'me@h', 'bob@h', file('notes.pdf', 'application/pdf'));
            expect(transport.notifies('message', 'send_file')[0]!['thumb']).toBe('');
        });
    });

    /*
     * The one thing that must never go wrong: an OMEMO chat's file reaching
     * the server readable. The decision is the backend's (`encrypt`), and what
     * is checked here is that it is obeyed -- the bytes on the wire are not the
     * file, and the url carries the key. The type is the file's, as the slot
     * was asked for it and as Gajim needs to preview an aesgcm:// picture;
     * the name in the url says as much.
     */
    /*
     * libtacky 1.3.0: a sealed chat's slot hides the file's name and type,
     * and says which type the PUT states (`content_type`). The real name and
     * type still go to send_file, for the envelope.
     */
    it("PUTs under the slot's content_type, and sends the file's own name and type", async () => {
        const transport = new StubTransport();
        transport.slot = { ...SLOT, encrypt: true, content_type: 'application/octet-stream' };
        const api = await apiOn(transport);
        await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'), { handOver: async (call) => (api.withLink(call), true) });

        expect(calls[0]!.headers['Content-Type']).toBe('application/octet-stream');
        const [sent] = transport.notifies('message', 'send_file');
        expect(sent!['name']).toBe('pic.png');
        expect(sent!['mime']).toBe('image/png');
    });

    it('encrypts when the backend says the chat is encrypted', async () => {
        const transport = new StubTransport();
        transport.slot = { ...SLOT, encrypt: true };
        const api = await apiOn(transport);
        await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'), { handOver: async (call) => (api.withLink(call), true) });

        const put = calls[0]!;
        expect(put.headers['Content-Type']).toBe('image/png');
        const ciphertext = new Uint8Array(put.body as ArrayBuffer);
        expect(ciphertext).not.toEqual(new TextEncoder().encode('hello there'));
        expect(ciphertext.byteLength).toBe(11 + 16);

        const [sent] = transport.notifies('message', 'send_file');
        const url = String(sent!.url);
        expect(url.startsWith('aesgcm://dl.example/GET/pic.png#')).toBe(true);
        // The row still says how big the file is, not how big its ciphertext is.
        expect(sent!.size).toBe(11);

        // And the fragment really is the key: the recipient's path, run here.
        const secret = parseAesgcmUrl(url)!;
        const back = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: secret.iv },
            await crypto.subtle.importKey('raw', secret.key, 'AES-GCM', false, ['decrypt']),
            put.body as ArrayBuffer,
        );
        expect(new TextDecoder().decode(back)).toBe('hello there');
    });

    it('reports upload progress', async () => {
        const transport = new StubTransport();
        const api = await apiOn(transport);
        answer = (x) => {
            x.progress(5, 11, true);
            x.progress(11, 11, true);
            x.finish(201);
        };
        const seen: number[] = [];
        await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'), {
            onProgress: ({ loaded }) => seen.push(loaded),
        });
        expect(seen).toEqual([5, 11]);
    });

    it('does not send a message for an upload that failed', async () => {
        const transport = new StubTransport();
        const api = await apiOn(transport);
        answer = (x) => x.finish(507);
        await expect(uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'))).rejects.toThrow('507');
        expect(transport.notifies('message', 'send_file')).toEqual([]);
    });

    /* A slot the backend refused -- no upload component, or over its cap. */
    it('never PUTs when there is no slot', async () => {
        const transport = new StubTransport();
        transport.errors['message.upload_slot'] = 'no upload service advertised by server';
        const api = await apiOn(transport);
        await expect(uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png'))).rejects.toThrow(
            'no upload service',
        );
        expect(calls).toEqual([]);
        expect(transport.notifies('message', 'send_file')).toEqual([]);
    });
});

describe('fetching an attachment', () => {
    /*
     * Object URLs, recorded rather than made. Node's are tied to its own Blob
     * implementation and revoking one it did not issue throws; what these
     * tests are about is which bytes ended up behind the url, so the map is
     * the useful thing to keep.
     */
    const blobs = new Map<string, Blob>();
    let savedCreate: typeof URL.createObjectURL;
    let savedRevoke: typeof URL.revokeObjectURL;
    let seq = 0;

    beforeEach(() => {
        blobs.clear();
        savedCreate = URL.createObjectURL;
        savedRevoke = URL.revokeObjectURL;
        URL.createObjectURL = (b: Blob) => {
            const u = `blob:${++seq}`;
            blobs.set(u, b);
            return u;
        };
        URL.revokeObjectURL = () => {};
    });

    afterEach(() => {
        URL.createObjectURL = savedCreate;
        URL.revokeObjectURL = savedRevoke;
    });

    /** Run an `Attachments` until the url it was given settles. */
    async function fetched(
        build: (a: Attachments) => void,
        url: string,
        opts: { auto?: boolean; from?: string; mime?: string; size?: number; sticker?: boolean; hash?: string } = {},
    ): Promise<Transfer> {
        let last: Transfer = { state: 'idle', loaded: 0, total: 0, src: '', width: 0, height: 0, error: '' };
        const attachments = new Attachments(await apiOn(new StubTransport()), (_u, t) => {
            last = t;
        });
        // The own-server rule (MEDIA.md §5.4) is on by default; `h` is home here.
        attachments.useOwnDomain(() => 'h');
        build(attachments);
        attachments.want(url, opts);
        // A contact test may answer later; give it the turn it needs.
        await new Promise((r) => setTimeout(r, 1));
        await waitUntil(() => last.state !== 'active');
        return last;
    }

    const body = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

    it('fetches what the reader asked for, whatever the policy says', async () => {
        answer = (x) => x.finish(200, body('a picture'));
        const t = await fetched(() => {}, 'https://h/x.png', { mime: 'image/png' });
        expect(t.state).toBe('done');
        expect(calls[0]!.url).toBe('https://h/x.png');
        expect(await blobs.get(t.src)!.text()).toBe('a picture');
    });

    /*
     * The default policy. A fetch is an outbound request to a host the sender
     * chose, so under `everyone` a stranger's message reports our address the
     * moment it arrives -- which is why a message from outside the roster
     * waits for a tap, and why it ends `idle` rather than `failed`: nothing
     * went wrong, and a tap still works.
     */
    it('holds back an automatic fetch from someone not on the roster', async () => {
        const t = await fetched(
            (a) => {
                a.useContactTest(() => false);
                a.applySetting('attachment_autofetch_foreign', '1');
            },
            'https://other.example/x.png',
            { auto: true, from: 'stranger@other.example/phone' },
        );
        expect(t.state).toBe('idle');
        expect(calls).toEqual([]);
    });

    it('fetches automatically from a contact', async () => {
        answer = (x) => x.finish(200, body('a picture'));
        const t = await fetched(
            (a) => {
                a.useContactTest((jid) => jid === 'friend@other.example');
                a.applySetting('attachment_autofetch_foreign', '1');
            },
            'https://other.example/x.png',
            { auto: true, from: 'friend@other.example' },
        );
        expect(t.state).toBe('done');
    });

    /*
     * Strangers never auto-download (the user, 2026-10-27, review item 19),
     * not even a file on our own server, where until then anyone's came; a
     * contact's file there does, and a gateway peer on the roster's.
     */
    it("waits for a tap on a stranger's file even on our own server, and fetches a contact's there", async () => {
        answer = (x) => x.finish(200, body('a picture'));
        const known = (a: Attachments) => a.useContactTest((jid) => jid === '777@tg.h' || jid === 'friend@other.example');
        expect((await fetched(known, 'https://h/x.png', { auto: true, from: 'stranger@other.example' })).state).toBe('idle');
        expect((await fetched(known, 'https://tg.h/media/s.jpg', { auto: true, from: '555@tg.h' })).state).toBe('idle');
        expect(calls).toEqual([]);
        expect((await fetched(known, 'https://tg.h/media/x.jpg', { auto: true, from: '777@tg.h' })).state).toBe('done');
        expect((await fetched(known, 'https://upload.h/y.png', { auto: true, from: 'friend@other.example' })).state).toBe('done');
        expect(calls.map((c) => c.url)).toEqual(['https://tg.h/media/x.jpg', 'https://upload.h/y.png']);
        // `never` is still never.
        const never = await fetched(
            (a) => {
                known(a);
                a.applySetting('attachment_autofetch', 'never');
            },
            'https://tg.h/media/y.jpg',
            { auto: true, from: '777@tg.h' },
        );
        expect(never.state).toBe('idle');
    });

    /*
     * "messages from roster contacts in muc - file not downloaded": a room's
     * sender is room/nick, so the contact test is handed that and may answer
     * later, once the room has said whose real JID the nick is.
     */
    it('waits for a contact test that answers later, and fetches when it says yes', async () => {
        answer = (x) => x.finish(200, body('a picture'));
        const asked: string[] = [];
        const later = (a: Attachments) => {
            a.applySetting('attachment_autofetch_foreign', '1');
            a.useContactTest((jid) => {
                asked.push(jid);
                return Promise.resolve(jid === 'room@muc.other.example/friend');
            });
        };
        const yes = await fetched(later, 'https://other.example/a.png', { auto: true, from: 'room@muc.other.example/friend' });
        expect(yes.state).toBe('done');
        const no = await fetched(later, 'https://other.example/b.png', { auto: true, from: 'room@muc.other.example/masked' });
        expect(no.state).toBe('idle');
        expect(asked).toEqual(['room@muc.other.example/friend', 'room@muc.other.example/masked']);
    });

    /*
     * MEDIA.md §5.4: an automatic fetch is an outbound request to a host the
     * sender chose; by default it goes only to our own server (where the
     * upload service lives) or a subdomain of it. A tap goes anywhere.
     */
    it('holds an automatic fetch back from a foreign host unless the reader allowed those', async () => {
        answer = (x) => x.finish(200, body('a picture'));
        const contact = (a: Attachments) => a.useContactTest(() => true);
        expect((await fetched(contact, 'https://other.example/x.png', { auto: true, from: 'friend@h' })).state).toBe('idle');
        expect(calls).toEqual([]);
        expect((await fetched(contact, 'https://upload.h/x.png', { auto: true, from: 'friend@h' })).state).toBe('done');
        expect((await fetched(contact, 'https://notah/x.png', { auto: true, from: 'friend@h' })).state).toBe('idle');
        // An encrypted share is judged by where its bytes are.
        const enc = await encryptMedia(new TextEncoder().encode('x'));
        answer = (x) => x.finish(200, enc.bytes);
        expect((await fetched(contact, aesgcmUrl('https://cdn.other/x.png', enc), { auto: true, from: 'friend@h' })).state).toBe('idle');
        // The reader's own tap is never held back.
        answer = (x) => x.finish(200, body('a picture'));
        expect((await fetched(contact, 'https://other.example/x.png', {})).state).toBe('done');
        // Allowed by the setting, it goes anywhere.
        const allowed = (a: Attachments) => {
            contact(a);
            a.applySetting('attachment_autofetch_foreign', '1');
        };
        expect((await fetched(allowed, 'https://other.example/x.png', { auto: true, from: 'friend@h' })).state).toBe('done');
    });

    /*
     * Stickers' own auto-download (the user, 2026-10-27: "today stickers
     * don't auto-load at all", even a contact's on another server): from
     * contacts by default since 2026-11-08 ("stickers should be set to
     * contacts only, as images"), whatever the media switch or the
     * foreign-host setting say; https only, never a local address, 512 KiB,
     * an image, its pack's hash.
     */
    it("fetches a contact's sticker on another server under the default, and not a stranger's", async () => {
        const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
        answer = (x) => x.finish(200, webp.buffer.slice(0));
        const media = (a: Attachments) => {
            a.useContactTest((jid) => jid === 'alice@conversations.im');
            // The media switch off, and foreign hosts off: stickers are their own.
            a.applySetting('attachment_autofetch', 'never');
        };
        const contact = await fetched(media, 'https://upload.conversations.im/s/duck.webp', {
            auto: true,
            sticker: true,
            from: 'alice@conversations.im',
            mime: 'image/webp',
        } );
        expect(contact.state).toBe('done');
        const stranger = await fetched(media, 'https://cdn.elsewhere.example/s/cat.webp', {
            auto: true,
            sticker: true,
            from: 'stranger@elsewhere.example',
            mime: 'image/webp',
        });
        expect(stranger.state).toBe('idle');
        expect(calls.map((c) => c.url)).toEqual(['https://upload.conversations.im/s/duck.webp']);
    });

    it("Contacts: a contact's sticker comes; a stranger's waits, on our own server too", async () => {
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
        answer = (x) => x.finish(200, png.buffer.slice(0));
        const contacts = (a: Attachments) => {
            a.useContactTest((jid) => jid === 'alice@conversations.im');
            a.applySetting('attachment_autofetch_stickers', 'contacts');
        };
        const opts = (from: string) => ({ auto: true, sticker: true, from, mime: 'image/png' });
        expect((await fetched(contacts, 'https://upload.conversations.im/a.png', opts('alice@conversations.im'))).state).toBe('done');
        // Our own server's file, a stranger's (the user, 2026-11-08: no
        // stickers from strangers; libtacky refuses it since 1.1.9 too).
        expect((await fetched(contacts, 'https://upload.h/b.png', opts('stranger@elsewhere.example'))).state).toBe('idle');
        expect((await fetched(contacts, 'https://cdn.elsewhere.example/c.png', opts('stranger@elsewhere.example'))).state).toBe('idle');
        // An older `everyone`, libtacky's `anyone`, a typo: contacts.
        for (const v of ['everyone', 'anyone', 'sometimes']) {
            const loose = (a: Attachments) => {
                a.useContactTest((jid) => jid === 'alice@conversations.im');
                a.applySetting('attachment_autofetch_stickers', v);
            };
            expect((await fetched(loose, `https://cdn.elsewhere.example/${v}.png`, opts('stranger@elsewhere.example'))).state, v).toBe('idle');
        }
        const never = (a: Attachments) => a.applySetting('attachment_autofetch_stickers', 'never');
        expect((await fetched(never, 'https://upload.conversations.im/d.png', opts('alice@conversations.im'))).state).toBe('idle');
        expect(calls).toHaveLength(1);
    });

    it('a sticker that came by itself must be an image of its pack\'s hash, over https, off the local network', async () => {
        const local = (a: Attachments) => a.useContactTest(() => true);
        const opts = (hash = '') => ({ auto: true, sticker: true, from: 'alice@conversations.im', mime: 'image/png', hash });
        // Never asked for: plain http, localhost, a private or link-local address.
        for (const url of ['http://cdn.example/a.png', 'https://localhost/a.png', 'https://10.0.0.7/a.png', 'https://169.254.169.254/a.png', 'https://[fd00::1]/a.png']) {
            expect((await fetched(local, url, opts())).state).toBe('idle');
        }
        expect(calls).toEqual([]);
        // Not a picture: failed, nothing drawn.
        answer = (x) => x.finish(200, body('<html>not a sticker</html>'));
        const html = await fetched(local, 'https://cdn.example/b.png', opts());
        expect(html.state).toBe('failed');
        // Not the picture its pack names.
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
        answer = (x) => x.finish(200, png.buffer.slice(0));
        const wrong = await fetched(local, 'https://cdn.example/c.png', opts('sha-256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='));
        expect(wrong.state).toBe('failed');
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', png));
        const right = `sha-256:${btoa(String.fromCharCode(...digest))}`;
        expect((await fetched(local, 'https://cdn.example/d.png', opts(right))).state).toBe('done');
    });

    it('caps an automatic sticker at 512 KiB whatever the media cap says', async () => {
        const transport = new StubTransport();
        transport.settings['attachment_autofetch_max'] = '0';
        answer = (x) => {
            x.progress(600 * 1024, 600 * 1024);
            x.finish(200, body('too big'));
        };
        let last: Transfer | undefined;
        const attachments = new Attachments(await apiOn(transport), (_u, t) => {
            last = t;
        });
        await attachments.loadPolicy();
        attachments.want('https://cdn.example/big.webp', { auto: true, sticker: true, from: 'x@y', mime: 'image/webp' });
        await waitUntil(() => last?.state === 'idle' || last?.state === 'done' || last?.state === 'failed');
        expect(last?.state).toBe('idle');
    });

    it("turns an old Everyone (or an anyone, a typo) into Contacts, and the foreign-host setting follows the switch (the user, 2026-10-27)", async () => {
        for (const [stored, foreign, wantMode, wantForeign] of [
            ['everyone', '0', 'contacts', '1'],
            ['anyone', '1', 'contacts', null],
            ['always', '0', 'contacts', '1'],
            ['', '', null, '1'],
            ['contacts', '1', null, null],
            ['never', '1', null, '0'],
            ['never', '0', null, null],
        ] as const) {
            const transport = new StubTransport();
            transport.settings['attachment_autofetch'] = stored;
            transport.settings['attachment_autofetch_foreign'] = foreign;
            const attachments = new Attachments(await apiOn(transport), () => {});
            await attachments.loadPolicy();
            const set = (key: string) => transport.notifies('setting', 'set').filter((a) => a.key === key).map((a) => a.value);
            expect(set('attachment_autofetch'), stored).toEqual(wantMode ? [wantMode] : []);
            expect(set('attachment_autofetch_foreign'), stored).toEqual(wantForeign ? [wantForeign] : []);
        }
    });

    it("writes a stored everyone or anyone back as contacts for stickers at start, and leaves contacts, never and unset alone (the user, 2026-11-08)", async () => {
        for (const [stored, want] of [
            ['everyone', 'contacts'],
            ['anyone', 'contacts'],
            ['Everyone', 'contacts'],
            ['contacts', null],
            ['never', null],
            ['', null],
        ] as const) {
            const transport = new StubTransport();
            transport.settings['attachment_autofetch_stickers'] = stored;
            const attachments = new Attachments(await apiOn(transport), () => {});
            await attachments.loadPolicy();
            const set = transport.notifies('setting', 'set').filter((a) => a.key === 'attachment_autofetch_stickers').map((a) => a.value);
            expect(set, stored).toEqual(want ? [want] : []);
        }
    });

    it('stickerImage knows the four picture types by their first bytes, and localHost the local names', () => {
        const b = (...x: number[]) => new Uint8Array(x);
        expect(stickerImage(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(true);
        expect(stickerImage(b(0x47, 0x49, 0x46, 0x38, 0x39, 0x61))).toBe(true);
        expect(stickerImage(b(0xff, 0xd8, 0xff, 0xe0))).toBe(true);
        expect(stickerImage(b(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50))).toBe(true);
        expect(stickerImage(b(0x3c, 0x73, 0x76, 0x67))).toBe(false);
        expect(localHost('https://LOCALHOST./a')).toBe(true);
        expect(localHost('https://172.20.1.1/a')).toBe(true);
        expect(localHost('https://100.64.0.1/a')).toBe(true);
        expect(localHost('https://[::1]/a')).toBe(true);
        expect(localHost('https://172.32.0.1/a')).toBe(false);
        expect(localHost('https://cdn.example/a')).toBe(false);
        // A name of one label or under a local-network suffix: the tab cannot resolve it to judge it (#20).
        expect(localHost('https://printer/a')).toBe(true);
        expect(localHost('https://nas.lan/a')).toBe(true);
        expect(localHost('https://router.home.arpa/a')).toBe(true);
        expect(localHost('https://box.local./a')).toBe(true);
        expect(localHost('https://db.internal/a')).toBe(true);
        expect(localHost('https://homepage.example/a')).toBe(false);
    });

    it('judges a host against the domain on a label boundary', () => {
        expect(isOwnHost('https://another.im/x', 'another.im')).toBe(true);
        expect(isOwnHost('https://upload.another.im/x', 'another.im')).toBe(true);
        expect(isOwnHost('https://UPLOAD.Another.IM./x', 'another.im')).toBe(true);
        expect(isOwnHost('https://notanother.im/x', 'another.im')).toBe(false);
        expect(isOwnHost('https://another.im.evil/x', 'another.im')).toBe(false);
        expect(isOwnHost('https://another.im/x', '')).toBe(false);
        expect(isOwnHost('not a url', 'another.im')).toBe(false);
    });

    it('takes the policy from the backend', async () => {
        const transport = new StubTransport();
        transport.settings['attachment_autofetch'] = 'never';
        const attachments = new Attachments(await apiOn(transport), () => {});
        await attachments.loadPolicy();
        attachments.want('https://h/x.png', { auto: true, from: 'friend@h' });
        expect(attachments.get('https://h/x.png')?.state).toBe('idle');
        expect(calls).toEqual([]);
    });

    /*
     * Checked against `loaded` as well as against the Content-Length, because
     * a cap that trusted the header alone is walked past by a server that
     * understates it -- which is the only way past it that matters.
     */
    it('abandons an automatic fetch that turns out to be too big', async () => {
        const transport = new StubTransport();
        transport.settings['attachment_autofetch'] = 'contacts';
        transport.settings['attachment_autofetch_max'] = '10';
        answer = (x) => {
            x.progress(64, 0);
            x.finish(200, body('much too long to be allowed through'));
        };
        let last: Transfer | undefined;
        const attachments = new Attachments(await apiOn(transport), (_u, t) => {
            last = t;
        });
        attachments.useContactTest((jid) => jid === 'friend@h');
        await attachments.loadPolicy();
        attachments.want('https://h/big.png', { auto: true, from: 'friend@h' });
        await waitUntil(() => last?.state !== 'active');
        expect(last?.state).toBe('idle');
    });

    /* The reader's own tap is never capped: they saw the size and chose. */
    it('does not cap a fetch the reader asked for', async () => {
        const transport = new StubTransport();
        transport.settings['attachment_autofetch_max'] = '10';
        answer = (x) => {
            x.progress(64, 64);
            x.finish(200, body('much too long to be allowed through'));
        };
        let last: Transfer | undefined;
        const attachments = new Attachments(await apiOn(transport), (_u, t) => {
            last = t;
        });
        await attachments.loadPolicy();
        attachments.want('https://h/big.png', {});
        await waitUntil(() => last?.state !== 'active');
        expect(last?.state).toBe('done');
    });

    /*
     * A burst of progress events is told as its newest one, once a batch
     * (the review of 2026-11-08, J1): each one told is a new `transfers`
     * record and a redraw of the chat. The start and the end are told as
     * they come.
     */
    it('tells a burst of progress ticks once, with the newest numbers', async () => {
        let tick!: (loaded: number) => void;
        let end!: () => void;
        answer = (x) => {
            tick = (loaded) => x.progress(loaded, 1000);
            end = () => x.finish(200, body('the bytes'));
        };
        const told: Transfer[] = [];
        const attachments = new Attachments(await apiOn(new StubTransport()), (_u, t) => told.push(t));
        await attachments.loadPolicy();
        attachments.want('https://h/slow.bin', {});
        await waitUntil(() => typeof tick === 'function');
        tick(10);
        for (let n = 1; n <= 50; n++) tick(n * 20);
        await Promise.resolve();
        await Promise.resolve();
        // The start, then the first tick's and the burst's newest, not 51.
        expect(told.map((t) => [t.state, t.loaded])).toEqual([
            ['active', 0],
            ['active', 1000],
        ]);
        tick(1000);
        end();
        await waitUntil(() => told.at(-1)?.state === 'done');
        // The tick that the end came after is not told after it.
        expect(told.filter((t) => t.state === 'active').length).toBeLessThanOrEqual(3);
        expect(told.at(-1)?.state).toBe('done');
    });

    /*
     * The receiving half of `encrypts when the backend says so`: the fetch
     * goes to the https:// form (a browser cannot follow aesgcm://), and what
     * comes back is decrypted before anything sees it.
     */
    it('fetches an encrypted share by its https url and decrypts it', async () => {
        const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
        answer = (x) => x.finish(200, enc.bytes);
        const url = aesgcmUrl('https://dl.example/GET/pic.png', enc);
        const t = await fetched(() => {}, url, { mime: 'image/png' });
        expect(calls[0]!.url).toBe('https://dl.example/GET/pic.png');
        expect(t.state).toBe('done');
        expect(await blobs.get(t.src)!.text()).toBe('a secret picture');
    });

    /*
     * The counterpart of the row holding a scaled copy: the original is still
     * one decode away, and getting it costs no request because the bytes are
     * in the cache the first fetch filled -- or, with no cache, one fetch.
     */
    it('re-derives the full image on demand, decrypting it again', async () => {
        const enc = await encryptMedia(new TextEncoder().encode('the whole picture'));
        answer = (x) => x.finish(200, enc.bytes);
        const attachments = new Attachments(await apiOn(new StubTransport()), () => {});
        const src = await attachments.full(aesgcmUrl('https://dl.example/GET/pic.png', enc), 'image/png');
        expect(calls[0]!.url).toBe('https://dl.example/GET/pic.png');
        expect(await blobs.get(src)!.text()).toBe('the whole picture');
    });

    /*
     * MEDIA.md §0.2 and §0.7: what the browser keeps between visits is the
     * ciphertext, decrypted on every use. There is no switch for it any more
     * ("go simple"): the plaintext is never written to the browser's
     * storage, whatever an old setting says, and the plaintext cache an
     * earlier version kept is deleted.
     */
    describe('what is kept between visits', () => {
        class FakeCache {
            map = new Map<string, ArrayBuffer>();
            async match(url: string) {
                const b = this.map.get(url);
                return b ? new Response(b) : undefined;
            }
            async put(url: string, res: Response) {
                this.map.set(url, await res.arrayBuffer());
            }
            async delete(url: string) {
                return this.map.delete(url);
            }
        }
        const store = new Map<string, FakeCache>();
        const open = async (name: string) => {
            let c = store.get(name);
            if (!c) {
                c = new FakeCache();
                store.set(name, c);
            }
            return c;
        };
        beforeEach(() => {
            store.clear();
            (globalThis as { caches?: unknown }).caches = { open, delete: async (n: string) => store.delete(n) };
        });
        afterEach(() => {
            delete (globalThis as { caches?: unknown }).caches;
        });
        const text = async (cache: string, url: string) => {
            const b = store.get(cache)?.map.get(url);
            return b ? new TextDecoder().decode(b) : undefined;
        };

        it('keeps only the ciphertext of an encrypted share', async () => {
            const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
            answer = (x) => x.finish(200, enc.bytes);
            const url = aesgcmUrl('https://dl.example/GET/pic.png', enc);
            const t = await fetched(() => {}, url, { mime: 'image/png' });
            expect(t.state).toBe('done');
            expect(store.get('anotherim-attachments')?.map.has('https://dl.example/GET/pic.png')).toBe(true);
            expect(await text('anotherim-attachments', 'https://dl.example/GET/pic.png')).not.toBe('a secret picture');
            expect(store.has('anotherim-attachments-plain')).toBe(false);
        });

        /*
         * Interop batch 1: "after restarts aim offers Download again on
         * Kaidan files it had downloaded". A file card's bytes outlive the
         * run in the cache; `held` shows it as here, asking nobody and
         * reading nothing, and leaves a file never fetched as it was.
         */
        it('shows a file card whose bytes are in the cache as here, without a request or a read', async () => {
            const told = new Map<string, Transfer>();
            const attachments = new Attachments(await apiOn(new StubTransport()), (u, t) => told.set(u, t));
            (await open('anotherim-attachments')).map.set('https://dl.example/GET/report.pdf', body('a report'));
            const enc = await encryptMedia(new TextEncoder().encode('a secret file'));
            (await open('anotherim-attachments')).map.set('https://dl.example/GET/sealed.bin', enc.bytes as ArrayBuffer);
            const sealed = aesgcmUrl('https://dl.example/GET/sealed.bin', enc);
            attachments.held('https://dl.example/GET/report.pdf', 8);
            attachments.held(sealed, 13);
            attachments.held('https://dl.example/GET/never.pdf', 8);
            attachments.held('p2p:abc/never.pdf', 8);
            await waitUntil(() => told.size >= 2);
            await new Promise((r) => setTimeout(r, 5));
            expect(told.get('https://dl.example/GET/report.pdf')).toEqual({ state: 'done', loaded: 8, total: 8, src: '', width: 0, height: 0, error: '' });
            expect(told.get(sealed)?.state).toBe('done');
            expect(told.has('https://dl.example/GET/never.pdf')).toBe(false);
            expect(told.has('p2p:abc/never.pdf')).toBe(false);
            expect(calls).toEqual([]);
            // Open and Save read the cache when asked.
            expect(new TextDecoder().decode(await attachments.bytes('https://dl.example/GET/report.pdf'))).toBe('a report');
            expect(calls).toEqual([]);
        });

        /*
         * "I can't download some messages, 'The operation failed for an
         * operation-specific reason' while nothing in log." Bytes that are
         * not the file (the desktop shell once handed two downloads one
         * scratch file) failed the tag, were cached all the same, and every
         * Retry, Open and Save read the same bad copy back without a request.
         */
        describe('a share whose bytes do not decrypt', () => {
            const PIC = 'https://dl.example/GET/pic.png';
            let lines: Array<[string, string, string]> = [];
            let warn: typeof console.warn;
            beforeEach(() => {
                lines = [];
                warn = console.warn;
                console.warn = () => {};
                traceSink((level, line, obj) => lines.push([level, line, obj]));
            });
            afterEach(() => {
                traceSink(null);
                console.warn = warn;
            });

            it('drops a cached copy that does not decrypt and fetches the file once more', async () => {
                const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
                const bad = new Uint8Array(enc.bytes).map((b, i) => (i === 0 ? b ^ 0xff : b));
                (await open('anotherim-attachments')).map.set(PIC, bad.buffer);
                answer = (x) => x.finish(200, enc.bytes);
                const t = await fetched(() => {}, aesgcmUrl(PIC, enc), { mime: 'image/png' });
                expect(t.state).toBe('done');
                expect(await blobs.get(t.src)!.text()).toBe('a secret picture');
                expect(calls.map((c) => c.url)).toEqual([PIC]);
                expect(new Uint8Array(store.get('anotherim-attachments')!.map.get(PIC)!)).toEqual(new Uint8Array(enc.bytes));
                // The bad copy was logged on its way out, as from the cache.
                expect(lines.some(([level, line]) => level === 'warning' && /decrypt failed .*from=cache/.test(line))).toBe(true);
            });

            it('keeps nothing of them, says why in words, and logs what came without the key', async () => {
                const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
                const url = aesgcmUrl(PIC, enc);
                const spoiled = new Uint8Array(enc.bytes);
                spoiled[spoiled.length - 1]! ^= 1;
                answer = (x) => x.finish(200, spoiled.buffer);
                const t = await fetched(() => {}, url, { mime: 'image/png', size: 16 });
                expect(t.state).toBe('failed');
                expect(t.error).toBe('The file could not be decrypted: it does not match the key in the message.');
                expect(t.error).not.toMatch(/operation-specific/);
                expect(store.get('anotherim-attachments')?.map.has(PIC) ?? false).toBe(false);

                const logged = lines.filter(([level]) => level === 'warning');
                expect(logged).toHaveLength(1);
                const [, line, obj] = logged[0]!;
                expect(obj).toBe('frontend.media');
                for (const field of ['host=dl.example', 'from=xhr', 'status=200', `bytes=${spoiled.byteLength}`, 'expected=32', 'iv=12', 'reason=tag', 'error=OperationError']) {
                    expect(line).toContain(field);
                }
                const fragment = url.slice(url.indexOf('#') + 1);
                expect(line).not.toContain(fragment.slice(0, 24));
                expect(line).not.toContain(fragment.slice(24));
                expect(line).not.toContain('/GET/pic.png');
            });

            it('says how many bytes came against how many the message promised, and a Retry fetches again', async () => {
                const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
                const url = aesgcmUrl(PIC, enc);
                answer = (x) => x.finish(200, enc.bytes.slice(0, 20));
                let last: Transfer | undefined;
                const attachments = new Attachments(await apiOn(new StubTransport()), (_u, tr) => (last = tr));
                attachments.want(url, { mime: 'image/png', size: 16 });
                await waitUntil(() => last?.state === 'failed');
                expect(last?.error).toBe('The file could not be decrypted: 20 bytes arrived instead of 32. Try again.');
                // The reader's Retry asks the server, not the cache.
                answer = (x) => x.finish(200, enc.bytes);
                attachments.want(url, { mime: 'image/png' });
                await waitUntil(() => last?.state === 'done');
                expect(last?.state).toBe('done');
                expect(calls).toHaveLength(2);
            });

            it('fails Save and Open with the same words, not the engine error', async () => {
                const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
                const spoiled = new Uint8Array(enc.bytes);
                spoiled[0]! ^= 1;
                answer = (x) => x.finish(200, spoiled.buffer);
                const attachments = new Attachments(await apiOn(new StubTransport()), () => {});
                const err = await attachments.bytes(aesgcmUrl(PIC, enc)).catch((e: unknown) => e);
                expect(err).toBeInstanceOf(UndecryptableAttachment);
                expect((err as Error).message).toBe('The file could not be decrypted: it does not match the key in the message.');
                expect(lines.filter(([level]) => level === 'warning')).toHaveLength(1);
            });
        });

        it('keeps the plaintext too once keep_attachments_decrypted is on, reads it first, and drops it all when it goes off', async () => {
            const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
            answer = (x) => x.finish(200, enc.bytes);
            const url = aesgcmUrl('https://dl.example/GET/pic.png', enc);
            const on = (a: Attachments) => a.applySetting('keep_attachments_decrypted', '1');
            expect((await fetched(on, url, { mime: 'image/png' })).state).toBe('done');
            expect(await text('anotherim-attachments-plain', 'https://dl.example/GET/pic.png')).toBe('a secret picture');
            // A second instance with the choice on answers from the plaintext, no request.
            calls.length = 0;
            const attachments = new Attachments(await apiOn(new StubTransport()), () => {});
            on(attachments);
            (await open('anotherim-attachments')).map.delete('https://dl.example/GET/pic.png');
            expect(await blobs.get(await attachments.full(url, 'image/png'))!.text()).toBe('a secret picture');
            expect(calls).toEqual([]);
            // Off: the plaintext goes.
            attachments.applySetting('keep_attachments_decrypted', '0');
            await new Promise((r) => setTimeout(r, 5));
            expect(store.has('anotherim-attachments-plain')).toBe(false);
            // And the plaintext is not consulted while off, even if something left one behind.
            (await open('anotherim-attachments')).map.set('https://dl.example/GET/pic.png', enc.bytes.slice(0));
            (await open('anotherim-attachments-plain')).map.set('https://dl.example/GET/pic.png', new TextEncoder().encode('stale').buffer as ArrayBuffer);
            expect(await blobs.get(await attachments.full(url, 'image/png'))!.text()).toBe('a secret picture');
        });

        it('never writes a plaintext cache while off, whatever the old setting says', async () => {
            const enc = await encryptMedia(new TextEncoder().encode('a secret picture'));
            answer = (x) => x.finish(200, enc.bytes);
            const url = aesgcmUrl('https://dl.example/GET/pic.png', enc);
            const old = (a: Attachments) => a.applySetting('attachment_decrypt_on_the_fly', '0');
            expect((await fetched(old, url, { mime: 'image/png' })).state).toBe('done');
            const attachments = new Attachments(await apiOn(new StubTransport()), () => {});
            old(attachments);
            expect(attachments.keepDecrypted).toBe(false);
            expect(await attachments.bytes(url)).toEqual(new TextEncoder().encode('a secret picture'));
            expect(store.has('anotherim-attachments-plain')).toBe(false);
        });

        it('reads the setting with the policy, off unless 1, and deletes the plaintext cache when off', async () => {
            (await open('anotherim-attachments-plain')).map.set('https://dl.example/GET/pic.png', new TextEncoder().encode('old plaintext').buffer as ArrayBuffer);
            (await open('anotherim-attachments')).map.set('https://dl.example/GET/pic.png', new TextEncoder().encode('ciphertext').buffer as ArrayBuffer);
            const transport = new StubTransport();
            transport.settings['keep_attachments_decrypted'] = '1';
            const attachments = new Attachments(await apiOn(transport), () => {});
            await attachments.loadPolicy();
            expect(attachments.keepDecrypted).toBe(true);
            expect(store.has('anotherim-attachments-plain')).toBe(true);
            transport.settings['keep_attachments_decrypted'] = '';
            transport.settings['attachment_decrypt_on_the_fly'] = '0';
            const fresh = new Attachments(await apiOn(transport), () => {});
            await fresh.loadPolicy();
            expect(fresh.keepDecrypted).toBe(false);
            expect(store.has('anotherim-attachments-plain')).toBe(false);
            expect(store.get('anotherim-attachments')?.map.has('https://dl.example/GET/pic.png')).toBe(true);
        });
    });

    it('reports a fetch that failed, with room to try again', async () => {
        answer = (x) => x.finish(404);
        const t = await fetched(() => {}, 'https://h/gone.png');
        expect(t.state).toBe('failed');
        expect(t.error).toContain('404');
    });

    /* `is_remote_attachment_url`'s rule: a bare path, file:// and data: are
     * not things we go and get. Nothing is recorded for one, either -- there
     * is no transfer to report the state of. */
    it('leaves a url it could never fetch alone', async () => {
        const attachments = new Attachments(await apiOn(new StubTransport()), () => {
            throw new Error('nothing should have been reported');
        });
        for (const url of ['/etc/passwd', 'file:///etc/passwd', 'data:text/plain,hi', '']) {
            attachments.want(url);
            expect(attachments.get(url)).toBeUndefined();
        }
        expect(calls).toEqual([]);
    });

    /*
     * An object URL is this page's origin. "Open" navigates a tab to one and
     * "Save" is a link to one, so a blob typed as a *document* -- an SVG, an
     * HTML file -- would run script as the app. The sender's media-type names
     * the blob's type only when it is something a browser can merely show.
     */
    describe('the type a blob is given', () => {
        it('keeps raster images and plain media, without their parameters', () => {
            expect(safeBlobType('image/png')).toBe('image/png');
            expect(safeBlobType('image/JPEG')).toBe('image/jpeg');
            expect(safeBlobType('audio/ogg; codecs=opus')).toBe('audio/ogg');
            expect(safeBlobType('video/mp4')).toBe('video/mp4');
        });

        it('turns anything a tab would render as a document into a download', () => {
            for (const mime of [
                'image/svg+xml',
                'text/html',
                'application/xhtml+xml',
                'text/xml',
                'application/xml',
                'application/pdf',
                'text/plain',
                'application/javascript',
                '',
            ]) {
                expect(safeBlobType(mime)).toBe('application/octet-stream');
            }
        });

        it('never types the full-size blob with the sender\'s word for it', async () => {
            answer = (x) => x.finish(200, body('<svg onload="alert(1)"/>'));
            const attachments = new Attachments(await apiOn(new StubTransport()), () => {});
            const src = await attachments.full('https://h/x.svg', 'image/svg+xml');
            expect(blobs.get(src)!.type).toBe('application/octet-stream');
            const png = await attachments.full('https://h/y.png', 'image/png');
            expect(blobs.get(png)!.type).toBe('image/png');
        });

        it('types the row\'s copy the same way', async () => {
            answer = (x) => x.finish(200, body('<html><script>1</script></html>'));
            const t = await fetched(() => {}, 'https://h/page', { mime: 'text/html' });
            expect(t.state).toBe('done');
            expect(blobs.get(t.src)!.type).toBe('application/octet-stream');
        });
    });

    /*
     * The fragment of an `aesgcm://` url is the file's key, and a trace line
     * goes to the backend's log, which is what a reader hands over with a bug
     * report. Every line about such a url must show it without the fragment.
     */
    it('never traces the key of an encrypted share', async () => {
        const lines: string[] = [];
        const debug = console.debug;
        console.debug = () => {};
        traceSink((_level, line) => lines.push(line));
        traceTopics('media');
        try {
            const enc = await encryptMedia(new TextEncoder().encode('secret'));
            const url = aesgcmUrl('https://dl.example/GET/pic.png', enc);
            const fragment = url.slice(url.indexOf('#') + 1);
            answer = (x) => x.finish(200, enc.bytes);
            const attachments = new Attachments(await apiOn(new StubTransport()), () => {});
            attachments.want(url, { auto: true, from: 'stranger@h' });
            const t = await fetched(() => {}, url, { mime: 'image/png' });
            expect(t.state).toBe('done');
            expect(lines.length).toBeGreaterThan(2);
            for (const line of lines) expect(line).not.toContain(fragment);
            expect(lines.some((l) => l.includes('dl.example/GET/pic.png'))).toBe(true);
        } finally {
            traceTopics('');
            traceSink(null);
            console.debug = debug;
        }
    });
});

/*
 * The whole page half at once, against the mock backend: the reader drops a
 * file on a chat and a message appears. What is stubbed is the upload host and
 * nothing else -- the mock answers `upload_slot` and `send_file` the way taco
 * does, and `Store` runs unmodified.
 */
describe('attaching a file to a chat', () => {
    it('shows a row of its own while it uploads, then hands over to the real one', async () => {
        const created: string[] = [];
        const savedCreate = URL.createObjectURL;
        URL.createObjectURL = () => {
            const u = `blob:up-${created.length}`;
            created.push(u);
            return u;
        };
        const savedRevoke = URL.revokeObjectURL;
        URL.revokeObjectURL = () => {};
        try {
            const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
            await backend.start();
            const store = new Store(backend);
            await store.begin();
            await store.openChat('pavel@another.im');

            // The PUT is held until the test lets it finish, so the pending
            // row can be seen rather than inferred.
            let finish = () => {};
            answer = (x) => {
                x.progress(1, 4, true);
                x.progress(2, 4, true);
                finish = () => x.finish(201);
            };
            // A burst of progress is told as its newest (review 2026-11-08, J1).
            const told: number[] = [];
            store.subscribe((s) => {
                const l = s.uploads[0]?.loaded ?? 0;
                if (l && l !== told.at(-1)) told.push(l);
            });

            store.sendFile([file('duck.png', 'image/png', 'quack')]);
            // The row exists from the moment the file is chosen; waiting for
            // the first progress waits for the slot round trip as well.
            expect(store.state.uploads.length).toBe(1);
            await settle(() => (store.state.uploads[0]?.loaded ?? 0) > 0);
            const [pending] = store.state.uploads;
            expect(pending!.name).toBe('duck.png');
            expect(pending!.chat).toBe('pavel@another.im');
            // An image draws itself while it goes up, from the page's own copy.
            expect(pending!.preview).toBe('blob:up-0');
            expect(pending!.loaded).toBe(2);
            expect(told).toEqual([2]);

            finish();
            await settle(() => store.state.uploads.length === 0);

            const row = store.state.messages.at(-1)!;
            expect(row.is_outgoing).toBe(true);
            const [attachment] = row.content?.attachments ?? [];
            expect(attachment?.name).toBe('duck.png');
            expect(attachment?.type).toBe('image');
            // The row quotes the public url, and holds no local path: there
            // was never a file on any filesystem to point at.
            expect(attachment?.url).toContain('/mock-upload/duck.png');
            expect(attachment?.path).toBe('');
            await backend.stop();
        } finally {
            URL.createObjectURL = savedCreate;
            URL.revokeObjectURL = savedRevoke;
        }
    });
});

/*
 * Our own picture is ours already: the page uploaded it, so the row that
 * quotes its url is drawn from the file the reader chose and the first tap
 * opens it -- nothing downloads our own upload back (2026-10-02, "it takes
 * two clicks to view outgoing picture").
 */
describe('our own pictures, without downloading them again', () => {
    it('draws a picture the page uploaded from the file it sent, and opens it from there', async () => {
        const savedCreate = URL.createObjectURL;
        URL.createObjectURL = () => 'blob:own';
        const savedRevoke = URL.revokeObjectURL;
        URL.revokeObjectURL = () => {};
        try {
            const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
            await backend.start();
            const store = new Store(backend);
            await store.begin();
            await store.openChat('pavel@another.im');
            store.sendFile([file('duck.png', 'image/png', 'quack')]);
            await settle(() => store.state.uploads.length === 0);
            const url = store.state.messages.at(-1)!.content!.attachments![0]!.url;
            await settle(() => store.state.transfers[url]?.state === 'done');
            const original = await store.openAttachment(url, 'image/png');
            expect(original).toBe('blob:own');
            // One PUT, and not a single GET: neither for the bubble nor for the viewer.
            expect(calls.map((c) => c.method)).toEqual(['PUT']);
            await backend.stop();
        } finally {
            URL.createObjectURL = savedCreate;
            URL.revokeObjectURL = savedRevoke;
        }
    });

    it('hands the page what went up before the message is sent', async () => {
        const transport = new StubTransport();
        const api = await apiOn(transport);
        const seen: Array<{ url: string; sent: number; sentYet: number }> = [];
        await uploadAndSend(api, 'me@h', 'bob@h', file('pic.png', 'image/png', 'quack'), {
            onUploaded: (url, sent) =>
                seen.push({
                    url,
                    sent: sent instanceof ArrayBuffer ? sent.byteLength : sent.size,
                    sentYet: transport.notifies('message', 'send_file').length,
                }),
        });
        expect(seen).toEqual([{ url: 'https://dl.example/GET/pic.png', sent: 5, sentYet: 0 }]);
    });

    it('reads a picture sent by path from that path, falling back to the url once it is gone', async () => {
        const reads: Array<[string, string, string]> = [];
        let there = true;
        const api = {
            fileRead: async (acc: string, url: string, path = '') => {
                reads.push([acc, url, path]);
                if (!there) throw new Error('file is not on disk');
                return new TextEncoder().encode('quack');
            },
        } as unknown as TackyApi;
        let last: Transfer | undefined;
        const attachments = new Attachments(api, (_u, t) => (last = t));
        attachments.useAccount(() => 'me@h');
        const url = 'https://dl.example/GET/pic.png';
        attachments.want(url, { mime: 'image/png', path: '/outbox/pic.png' });
        await settle(() => last?.state === 'done');
        expect(reads).toEqual([['me@h', url, '/outbox/pic.png']]);
        expect(calls).toEqual([]);
        // The viewer's original comes from the same place.
        expect(new TextDecoder().decode(await attachments.bytes(url))).toBe('quack');
        expect(calls).toEqual([]);
        // Pruned from the outbox: the url is fetched like anyone's.
        there = false;
        answer = (x) => x.finish(200, new TextEncoder().encode('quack').buffer as ArrayBuffer);
        expect(new TextDecoder().decode(await attachments.bytes(url))).toBe('quack');
        expect(calls.map((c) => [c.method, c.url])).toEqual([['GET', url]]);
    });
});

/** Spin until a condition holds, or give up rather than hang the run. */
async function settle(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}
