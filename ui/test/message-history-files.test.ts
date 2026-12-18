// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageRevision } from '../src/protocol/generated/api.js';
import type { Store } from '../src/state/store.js';
import { revisionFiles, revisionText, revisionWords } from '../src/views/sheets/message-history.js';
import '../src/views/sheets/message-history.js';
import { WAIT } from './timing.js';

/*
 * Forge #269: Edit history showed a retracted file's Original as its raw
 * `aesgcm://…#<key>` URL, the OOB fallback body of the file. A form whose
 * body is only its own files' URLs shows the files as cards, never the URL
 * nor the key; words beside a file stay.
 */

const KEY = '6fc169aa3c4bbc14cc211a356757052b7a90ac8985fb97c981eb8e5115ce78b7aec247cc3930570ae07330f0';
const XDC = `aesgcm://up.another.im/upload/11126a67/jtMfflt/db865b9fb51b1e57.xdc#${KEY}`;
const PIC = `aesgcm://up.another.im/upload/22/kitten.jpg#${KEY}`;
const PDF = 'https://up.another.im/upload/33/report.pdf';

function form(kind: string, body: string, attachments: Array<Record<string, unknown>> = [], timestamp = 1): MessageRevision {
    return { kind, body, attachments, encryption: '', timestamp } as unknown as MessageRevision;
}

const FORMS: MessageRevision[] = [
    form('original', XDC, [{ url: XDC, name: 'poll.xdc', mime: 'application/vnd.webxdc+zip', size: 20480 }], 1),
    form('edit', PIC, [{ url: PIC, name: '', mime: 'image/jpeg', size: 1024 }], 2),
    form('edit', PDF, [{ url: PDF, name: 'report.pdf', mime: 'application/pdf', size: 3 * 1024 * 1024 }], 3),
    form('edit', `Look at this\n${PDF}`, [{ url: PDF, name: 'report.pdf', mime: 'application/pdf', size: 3 * 1024 * 1024 }], 4),
    form('retract', '', [], 5),
];

function fakeStore(list: MessageRevision[]) {
    const choose = vi.fn(() => Promise.resolve('cancel'));
    const store = {
        api: { messageRevisions: () => Promise.resolve(list) },
        ui: { choose, toast: vi.fn() },
        state: { activeAccount: 'ann@another.im' },
        canShareFiles: false,
        backend: {},
    } as unknown as Store;
    return { store, choose };
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('Edit history of a file message (forge #269)', () => {
    it('reads a form whose body is its files’ URLs as no words, and keeps words beside a file', () => {
        expect(revisionWords(FORMS[0]!)).toBe('');
        expect(revisionWords(FORMS[1]!)).toBe('');
        expect(revisionWords(FORMS[2]!)).toBe('');
        expect(revisionWords(FORMS[3]!)).toBe('Look at this');
        // A lone encrypted share's URL is never words, even unnamed by an attachment.
        expect(revisionWords(form('original', XDC))).toBe('');
        // A plain link that is not its file stays words.
        expect(revisionWords(form('original', 'see https://example.org/a'))).toBe('see https://example.org/a');
        // The text form names the files, never their URLs.
        expect(revisionText(FORMS[0]!)).toBe('poll.xdc');
        expect(revisionText(FORMS[1]!)).toBe('kitten.jpg');
        expect(revisionText(FORMS[3]!)).toBe('Look at this');
        for (const f of FORMS) expect(revisionText(f)).not.toMatch(/aesgcm:|#[0-9a-f]{16}/);
        expect(revisionFiles(FORMS[1]!).map((a) => [a.name, a.kind])).toEqual([['kitten.jpg', 'image']]);
        expect(revisionFiles(FORMS[0]!).map((a) => a.kind)).toEqual(['app']);
    });

    it('draws each file as a card with its name, kind and size, never the URL or its key', async () => {
        const { store, choose } = fakeStore(FORMS);
        const sheet = document.createElement('aim-message-history');
        sheet.store = store;
        sheet.acc = 'ann@another.im';
        sheet.chat = 'pavel@another.im';
        sheet.messageKey = 'k';
        document.body.append(sheet);
        await vi.waitFor(() => expect(sheet.shadowRoot!.querySelectorAll('li')).toHaveLength(5), WAIT);
        const root = sheet.shadowRoot!;
        const all = root.textContent!;
        expect(all).not.toContain('aesgcm://');
        expect(all).not.toContain(KEY.slice(0, 16));
        expect(all).not.toContain(PDF);
        const items = [...root.querySelectorAll('li')];
        const cards = (li: Element) => [...li.querySelectorAll('.file')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim());
        expect(items[0]!.querySelector('.text')).toBeNull();
        expect(cards(items[0]!)).toEqual(['poll.xdc App · 20 KB']);
        expect(cards(items[1]!)).toEqual(['kitten.jpg Picture · 1.0 KB']);
        expect(cards(items[2]!)).toEqual(['report.pdf File · 3.0 MB']);
        // Words and a file: both.
        expect(items[3]!.querySelector('.text')!.textContent!.trim()).toBe('Look at this');
        expect(cards(items[3]!)).toEqual(['report.pdf File · 3.0 MB']);
        expect(items[4]!.querySelector('.text')!.textContent!.trim()).toBe('Message retracted');
        // A tap opens it as in the chat: a file is Open or Save…, a .xdc Add to apps.
        items[2]!.querySelector<HTMLButtonElement>('.file')!.click();
        await vi.waitFor(() => expect(choose).toHaveBeenCalledWith(expect.objectContaining({ title: 'report.pdf' })), WAIT);
        items[0]!.querySelector<HTMLButtonElement>('.file')!.click();
        await vi.waitFor(() => expect(choose).toHaveBeenCalledWith(expect.objectContaining({ title: 'poll.xdc', confirm: 'Add to apps' })), WAIT);
    });
});
