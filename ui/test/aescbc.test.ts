// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import { isAescbcUrl } from '../src/protocol/media.js';
import { extractLinks, messageBody, noticeWords, quoteParts, type Attachment, type Message } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { Attachments, isGatewayFileUrl, loggable } from '../src/state/attachments.js';
import { carriesEncryptedFile } from '../src/state/forward.js';
import * as http from '../src/protocol/http.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * XEP-0448 shares encrypted with aes-256-cbc-pkcs7 (Kaidan's, interop #9
 * C40). libtacky 1.2.5 names one `aescbc://host/path#<hex iv><hex key>`
 * and opens it itself (`file download` decrypts it and keeps it only when
 * the announced hash matches, `file read` gives the bytes); a share it
 * cannot open is an attachment with url '' and `unreadable`. The key in
 * the fragment never reaches a trace or a clear chat, the page never GETs
 * or decrypts the ciphertext, and an unreadable share has no Download.
 */

const KEY = `${'0a'.repeat(16)}${'1b'.repeat(32)}`;
const CBC = `aescbc://up.example/upload/abc/minutes.pdf#${KEY}`;

const settle = () => new Promise((r) => setTimeout(r, 30));
const until = async (ok: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error('timed out');
        await settle();
    }
};

function media(atts: Attachment[], caption = ''): Message {
    return {
        timestamp: 1000,
        from_jid: 'kaidan@example.org',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'media', caption, attachments: atts },
    } as Message;
}

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('an aescbc:// share', () => {
    it('keeps its key out of a trace', () => {
        expect(isAescbcUrl(CBC)).toBe(true);
        expect(loggable(CBC)).toBe('aescbc://up.example/upload/abc/minutes.pdf#...');
        expect(loggable(CBC)).not.toContain(KEY);
        expect(loggable('https://up.example/x.pdf#frag')).toBe('https://up.example/x.pdf#frag');
    });

    it('counts as an encrypted file, so a forward into a clear chat asks first and re-uploads it', () => {
        expect(carriesEncryptedFile(media([attachment({ url: CBC, name: 'minutes.pdf' })]))).toBe(true);
        expect(carriesEncryptedFile(media([attachment({ url: 'https://up.example/upload/abc/minutes.pdf' })]))).toBe(false);
    });

    it('never shows its url as words: caption, notice, quote', () => {
        expect(messageBody(media([attachment({ url: 'https://up.example/fresh/minutes.pdf' })], CBC))).toBe('');
        expect(noticeWords(CBC, undefined)).toBe('File');
        const q = quoteParts(CBC.slice(0, 80));
        expect(q.words).not.toContain('aescbc');
        expect(q.kind).toBe('file');
        // Its https:// form in the body is the file itself, not a link to preview.
        expect(extractLinks('https://up.example/upload/abc/minutes.pdf', [{ url: CBC }])).toEqual([]);
    });

    it("is fetched and opened by the backend, never GET or decrypted by the page, and a stranger's waits for a tap", async () => {
        expect(isGatewayFileUrl(CBC)).toBe(true);
        const get = vi.spyOn(http, 'httpGet');
        const onDisk = new Set<string>();
        const calls: string[] = [];
        const api = {
            fileDownload: async (_acc: string, url: string) => {
                calls.push(`download ${url}`);
                onDisk.add(url);
                return '';
            },
            fileRead: async (_acc: string, url: string) => {
                calls.push(`read ${url}`);
                if (!onDisk.has(url)) throw new Error('file is not on disk');
                return new Uint8Array([1, 2, 3]);
            },
            fileThumbnail: async () => null,
            settingGet: async () => '',
        } as unknown as TackyApi;
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:cbc', revokeObjectURL: () => undefined }));
        const att = new Attachments(api, () => undefined);
        att.useAccount(() => 'ann@another.im');
        att.useContactTest(() => false);
        att.want(CBC, { auto: true, mime: 'application/pdf', from: 'kaidan@example.org' });
        await until(() => calls.length === 1);
        await settle();
        expect(att.get(CBC)?.state).toBe('idle');
        expect(calls).toEqual([`read ${CBC}`]);
        att.want(CBC, { mime: 'application/pdf' });
        await until(() => att.get(CBC)?.state === 'done');
        expect(calls.slice(1)).toEqual([`download ${CBC}`, `read ${CBC}`]);
        expect(get).not.toHaveBeenCalled();
    });
});

describe('an aescbc:// picture from a contact (auto-download)', () => {
    const PIC = `aescbc://upload.another.im/def/photo.jpg#${KEY}`;

    /** A backend whose `file download -auto` keeps the file only when `admits` says so, as libtacky's gate does. */
    function backend(admits: (from: string) => boolean) {
        const onDisk = new Set<string>();
        const calls: string[] = [];
        const api = {
            fileDownload: async (_acc: string, url: string, opts: { auto?: boolean; from?: string } = {}) => {
                calls.push(`download ${url} auto=${opts.auto === true} from=${opts.from ?? ''}`);
                // An automatic download the policy held back answers '' and keeps nothing.
                if (!opts.auto || admits(opts.from ?? '')) onDisk.add(url);
                return '';
            },
            fileRead: async (_acc: string, url: string) => {
                calls.push(`read ${url}`);
                if (!onDisk.has(url)) throw new Error('file is not on disk');
                return new Uint8Array([0xff, 0xd8, 0xff]);
            },
            fileThumbnail: async () => null,
            settingGet: async () => '',
        } as unknown as TackyApi;
        return { api, calls };
    }

    function attachments(api: TackyApi, contact: boolean): Attachments {
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:cbc', revokeObjectURL: () => undefined }));
        const att = new Attachments(api, () => undefined);
        att.useAccount(() => 'ann@another.im');
        att.useOwnDomain(() => 'another.im');
        att.useContactTest(() => contact);
        return att;
    }

    it("comes by itself through the backend's automatic download, which judges the sender, and is drawn when done", async () => {
        const get = vi.spyOn(http, 'httpGet');
        const { api, calls } = backend(() => true);
        const att = attachments(api, true);
        att.want(PIC, { auto: true, mime: 'application/octet-stream', from: 'kaidan@example.org' });
        await until(() => att.get(PIC)?.state === 'done');
        expect(calls).toContain(`download ${PIC} auto=true from=kaidan@example.org`);
        expect(calls.at(-1)).toBe(`read ${PIC}`);
        expect(get).not.toHaveBeenCalled();
    });

    it('waits for a tap when the backend holds it back, neutral and not failed', async () => {
        const { api, calls } = backend(() => false);
        const att = attachments(api, true);
        att.want(PIC, { auto: true, mime: 'application/octet-stream', from: 'kaidan@example.org' });
        await until(() => calls.some((c) => c.startsWith('download')));
        await settle();
        expect(att.get(PIC)?.state).toBe('idle');
        expect(att.get(PIC)?.error ?? '').toBe('');
        // The tap is not gated.
        att.want(PIC, { mime: 'application/octet-stream' });
        await until(() => att.get(PIC)?.state === 'done');
        expect(calls).toContain(`download ${PIC} auto=false from=`);
    });

    it("is not asked for when the page's own policy already says no (a stranger), and is drawn if this device holds it", async () => {
        const { api, calls } = backend(() => true);
        const att = attachments(api, false);
        att.want(PIC, { auto: true, mime: 'application/octet-stream', from: 'stranger@example.net' });
        await until(() => calls.length > 0);
        await settle();
        expect(calls.filter((c) => c.startsWith('download'))).toEqual([]);
        expect(att.get(PIC)?.state).toBe('idle');
    });
});

describe('a share this device cannot open (Attachment.unreadable)', () => {
    async function draw(m: Message): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.avatarAcc = 'ann@another.im';
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('is drawn by its name and size, saying why, with no Download and no waiting', async () => {
        const el = await draw(media([attachment({ url: '', unreadable: 'cipher', name: 'minutes.pdf', size: 2048, mime: 'application/pdf' })]));
        const card = el.shadowRoot!.querySelector('.attachment--unreadable')!;
        expect(card).not.toBeNull();
        expect(card.getAttribute('data-unreadable')).toBe('cipher');
        expect(card.textContent).toContain('minutes.pdf');
        expect(card.textContent).toContain('Encrypted in a way this app cannot open');
        expect(el.shadowRoot!.textContent).not.toContain('Waiting for the file');
        expect([...el.shadowRoot!.querySelectorAll('button')].map((b) => b.textContent!.trim())).not.toContain('Download');
    });

    it('becomes the file once a later source fills its url', async () => {
        const el = await draw(media([attachment({ url: CBC, name: 'minutes.pdf', size: 2048, mime: 'application/pdf' })]));
        expect(el.shadowRoot!.querySelector('.attachment--unreadable')).toBeNull();
        expect([...el.shadowRoot!.querySelectorAll('button')].map((b) => b.textContent!.trim())).toContain('Download');
    });
});
