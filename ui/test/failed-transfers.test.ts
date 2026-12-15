// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { WAIT } from './timing.js';

/**
 * A file that did not get through stays in the history (the user, 2026-10-01:
 * "should stay failed in history and you can retry any time"). Where the
 * backend uploads a file itself -- the Tauri shells, `-transfer builtin` --
 * a send is `message send_file -path`, so the row is the backend's from the
 * first moment and a failed one is a stored message with Retry, over a chat
 * switch and a restart. A download that failed stays failed over a switch.
 */

const PAVEL = 'pavel@another.im';
const MIRA = 'mira@example.org';
const POND = 'https://example.org/upload/pond.jpg';

const pdf = () => new File(['%PDF-1.4 minutes'], 'minutes.pdf', { type: 'application/pdf' });

/** Spin until a condition holds, or give up rather than hang the run. */
async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

/** A store over `transport`, the way the shell boots one, with the chat page drawn. */
async function boot(transport: MockTransport, jid = PAVEL) {
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(jid);
    const notifies: Array<[string, string, Record<string, unknown>]> = [];
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        notifies.push([m, n, (a ?? {}) as Record<string, unknown>]);
        notify(m, n, a);
    };
    // A file's send is asked, not told (issue #193): seen the same.
    const request = backend.request.bind(backend);
    backend.request = ((m: string, n: string, a: Record<string, unknown> = {}) => {
        if (m === 'message' && n === 'send_file') {
            notifies.push([m, n, (a ?? {}) as Record<string, unknown>]);
        }
        return request(m, n, a as never);
    }) as typeof backend.request;
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.direct = s.direct;
        view.goneFiles = s.goneFiles;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll('aim-message-row')];
    const rowOf = (ts: number) => rows().find((r) => r.message?.timestamp === ts);
    const drawn = async () => {
        await view.updateComplete;
        await Promise.all(rows().map((r) => r.updateComplete));
    };
    const stop = async () => {
        view.remove();
        await backend.stop();
    };
    return { backend, store, view, rows, rowOf, drawn, notifies, stop };
}

/** The newest row of ours carrying a file. */
function fileRow(messages: Message[]): Message | undefined {
    return messages.filter((m) => m.is_outgoing && m.content?.attachments?.length).at(-1);
}

const text = (el: Element) => el.shadowRoot!.textContent ?? '';
const button = (el: Element, label: string) =>
    [...el.shadowRoot!.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

describe('an upload that failed, where the backend uploads (the desktop and Android shells)', () => {
    it('is a message in the history, marked failed, with Retry, under the rows before it', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadFailure = 'slot refused: file-too-large';
        const page = await boot(transport);
        const before = page.store.state.messages.length;
        await page.drawn();
        const drawnBefore = page.rows().length;

        page.store.sendFile([pdf()]);
        await until(() => fileRow(page.store.state.messages)?.server_status === 'failed');

        // The backend was handed the file by path; the page made no upload.
        const sent = page.notifies.filter(([m, n]) => m === 'message' && n === 'send_file');
        expect(sent).toHaveLength(1);
        expect(String(sent[0]![2].path)).toMatch(/minutes\.pdf$/);
        expect(sent[0]![2].url).toBe('');

        const row = fileRow(page.store.state.messages)!;
        expect(page.store.state.messages).toHaveLength(before + 1);
        expect(row.content?.attachments?.[0]?.path).toBe(sent[0]![2].path);
        // The page's own stand-in row gave way to the backend's.
        await until(() => page.store.state.uploads.length === 0);

        await page.drawn();
        // Every earlier row is still drawn, and the failed one says why.
        expect(page.rows().length).toBe(drawnBefore + 1);
        const el = page.rowOf(row.timestamp)!;
        expect(text(el)).toContain('Too large for your server');
        expect(text(el)).toContain('minutes.pdf');
        expect(button(el, 'Retry')).toBeTruthy();
        await page.stop();
    });

    it('is still there, failed with Retry, after a chat switch', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadFailure = 'stalled';
        const page = await boot(transport);
        page.store.sendFile([pdf()]);
        await until(() => fileRow(page.store.state.messages)?.server_status === 'failed');
        const ts = fileRow(page.store.state.messages)!.timestamp;

        await page.store.openChat(MIRA);
        await page.store.openChat(PAVEL);
        await until(() => page.store.state.messages.some((m) => m.timestamp === ts));
        expect(page.store.state.messages.find((m) => m.timestamp === ts)!.server_status).toBe('failed');
        await page.drawn();
        const el = page.rowOf(ts)!;
        expect(text(el)).toContain('minutes.pdf');
        expect(button(el, 'Retry')).toBeTruthy();
        await page.stop();
    });

    it('survives a restart of the app, and Retry then sends it from the kept file', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadFailure = 'no upload service advertised by server';
        const first = await boot(transport);
        first.store.sendFile([pdf()]);
        await until(() => fileRow(first.store.state.messages)?.server_status === 'failed');
        const ts = fileRow(first.store.state.messages)!.timestamp;
        await first.stop();

        // A new page and store over the same backend state: the app again.
        transport.uploadFailure = '';
        const again = await boot(transport);
        await until(() => again.store.state.messages.some((m) => m.timestamp === ts));
        await until(() => again.rowOf(ts) !== undefined);
        await again.drawn();
        const el = again.rowOf(ts)!;
        expect(el.message!.server_status).toBe('failed');
        // The upload's own words, kept on the row as libtacky's FailUpload keeps them.
        expect(text(el)).toContain('Your server takes no file uploads');
        button(el, 'Retry')!.click();

        expect(again.notifies.filter(([m, n]) => m === 'message' && n === 'retry_upload')).toEqual([
            ['message', 'retry_upload', { acc: again.store.state.activeAccount, chat: PAVEL, id: again.store.state.messages.find((m) => m.timestamp === ts)!.id }],
        ]);
        await until(() => again.store.state.messages.find((m) => m.timestamp === ts)?.server_status === '');
        const row = again.store.state.messages.find((m) => m.timestamp === ts)!;
        expect(row.content?.attachments?.[0]?.url).toContain('/mock-upload/minutes.pdf');
        await again.stop();
    });

    it('says the file is gone, with no Retry, when it is no longer where the backend was handed it', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadFailure = 'stalled';
        const first = await boot(transport);
        first.store.sendFile([pdf()]);
        await until(() => fileRow(first.store.state.messages)?.server_status === 'failed');
        const row = fileRow(first.store.state.messages)!;
        await first.stop();
        await transport.files.drop!(row.content!.attachments![0]!.path);

        const again = await boot(transport);
        await until(() => again.store.state.goneFiles[row.content!.attachments![0]!.path] === true);
        await again.drawn();
        const el = again.rowOf(row.timestamp)!;
        expect(text(el)).toContain('the file is no longer on this device');
        expect(button(el, 'Retry')).toBeUndefined();
        await again.stop();
    });

    it('keeps the file in the shell\'s own storage, not its scratch folder', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadFailure = 'stalled';
        const page = await boot(transport);
        page.store.sendFile([pdf()]);
        await until(() => fileRow(page.store.state.messages)?.server_status === 'failed');
        expect(fileRow(page.store.state.messages)!.content!.attachments![0]!.path).toMatch(/^\/outbox\//);
        await page.stop();
    });
});

describe('an upload in the browser tab, where the page uploads', () => {
    it('still asks for a slot and uploads itself, as before', async () => {
        const transport = new MockTransport({ autoScript: false });
        const page = await boot(transport);
        const requests: string[] = [];
        const request = page.backend.request.bind(page.backend);
        page.backend.request = (m, n, a) => {
            requests.push(`${m}.${n}`);
            return request(m, n, a);
        };
        page.store.sendFile([pdf()]);
        await until(() => (page.store.state.uploads[0]?.error ?? '') !== '');
        expect(requests).toContain('message.upload_slot');
        expect(page.notifies.some(([m, n]) => m === 'message' && n === 'send_file')).toBe(false);
        await page.stop();
    });
});

// -- downloads ------------------------------------------------------------

class FailingXhr {
    static readonly DONE = 4;
    status = 0;
    statusText = '';
    response = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    #target = new EventTarget();
    open() {}
    setRequestHeader() {}
    addEventListener(...a: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...a);
    }
    removeEventListener(...a: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...a);
    }
    send() {
        queueMicrotask(() => this.#target.dispatchEvent(new Event('error')));
    }
    abort() {}
}

describe('a download that failed', () => {
    let saved: typeof globalThis.XMLHttpRequest;
    beforeEach(() => {
        saved = globalThis.XMLHttpRequest;
        globalThis.XMLHttpRequest = FailingXhr as unknown as typeof globalThis.XMLHttpRequest;
    });
    afterEach(() => {
        globalThis.XMLHttpRequest = saved;
    });

    it('stays failed, with its Retry, over a chat switch', async () => {
        const page = await boot(new MockTransport({ autoScript: false }), MIRA);
        page.store.loadAttachment(POND, 'image/jpeg');
        await until(() => page.store.state.transfers[POND]?.state === 'failed');

        await page.store.openChat(PAVEL);
        await page.store.openChat(MIRA);
        expect(page.store.state.transfers[POND]?.state).toBe('failed');
        await until(() => page.rows().some((r) => r.message?.content?.attachments?.[0]?.url === POND));
        await page.drawn();
        const el = page.rows().find((r) => r.message?.content?.attachments?.[0]?.url === POND)!;
        expect(text(el)).toContain('Try again');
        await page.stop();
    });
});
