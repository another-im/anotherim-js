// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { putStallForTest } from '../src/state/uploads.js';
import { UploadLimits } from '../src/state/upload-limit.js';
import { FILE_DIRECT_FALLBACK, FILE_TRANSFER_P2P } from '../src/state/preferences.js';
import { progressText, shortSize } from '../src/views/format.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import '../src/views/transfer-ring.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimTransferRing } from '../src/views/transfer-ring.js';
import { inRing, ringText } from './ring-helper.js';
import { WAIT } from './timing.js';

/*
 * The owner's report of 2026-12-05: a 200 MB video sent to a Telegram chat
 * sat at "Uploading 0%..." for ever, no progress and no error, on a server
 * whose upload service takes 100 MB. Now:
 * - a file over the advertised limit is refused the moment it is sent,
 *   "Too large: 200 MB, the server allows 100 MB", with Remove and Retry;
 * - a slot refused or a PUT that failed ends the row failed, with why;
 * - a PUT that moves no byte is given up ("The upload stalled"), and the
 *   ring says "Stalled" with its Retry well before;
 * - the progress is one ring, up or down, with "12 MB / 132 MB · 9%".
 */

const PAVEL = 'pavel@another.im';
const MB = 1024 * 1024;

/** A file that says it is `size` bytes without holding them. */
function sized(name: string, type: string, size: number): File {
    const f = new File([new Uint8Array([1, 2, 3, 4])], name, { type });
    Object.defineProperty(f, 'size', { value: size });
    return f;
}

// -- the page's own PUT ---------------------------------------------------

let puts = 0;
let answer: (x: FakeXhr) => void = (x) => x.finish(201);

class FakeXhr {
    status = 0;
    statusText = '';
    response: ArrayBuffer | null = null;
    responseType = '';
    timeout = 0;
    upload = new EventTarget();
    #target = new EventTarget();
    open() {}
    setRequestHeader() {}
    getResponseHeader() {
        return null;
    }
    addEventListener(...args: Parameters<EventTarget['addEventListener']>) {
        this.#target.addEventListener(...args);
    }
    removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) {
        this.#target.removeEventListener(...args);
    }
    send() {
        puts++;
        queueMicrotask(() => answer(this));
    }
    abort() {
        this.#target.dispatchEvent(new Event('abort'));
    }
    finish(status: number) {
        this.status = status;
        this.#target.dispatchEvent(new Event('load'));
    }
}

const savedXhr = globalThis.XMLHttpRequest;
beforeEach(() => {
    puts = 0;
    answer = (x) => x.finish(201);
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr;
});
afterEach(() => {
    (globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = savedXhr;
    putStallForTest();
    vi.useRealTimers();
    document.body.innerHTML = '';
});

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

async function boot(transport: MockTransport) {
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await store.openChat(PAVEL);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
        view.direct = s.direct;
        view.localShots = s.localShots;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.appendChild(view);
    await view.updateComplete;
    const rows = () => [...view.shadowRoot!.querySelectorAll<AimMessageRow>('aim-message-row')];
    const pending = async () => {
        await view.updateComplete;
        const r = rows().find((x) => x.upload)!;
        await r.updateComplete;
        return r;
    };
    return { backend, store, view, rows, pending };
}

describe('the numbers', () => {
    it('are short: a decimal under ten, whole from there', () => {
        expect(shortSize(512)).toBe('512 B');
        expect(shortSize(9.4 * MB)).toBe('9.4 MB');
        expect(shortSize(132 * MB)).toBe('132 MB');
        expect(shortSize(2 * 1024 * MB)).toBe('2.0 GB');
        expect(progressText(12 * MB, 132 * MB)).toBe('12 MB / 132 MB · 9%');
        expect(progressText(0, 200 * MB)).toBe('0 B / 200 MB · 0%');
    });
});

describe('<aim-transfer-ring>', () => {
    async function mount(set: (r: AimTransferRing) => void): Promise<AimTransferRing> {
        const r = document.createElement('aim-transfer-ring');
        set(r);
        document.body.appendChild(r);
        await r.updateComplete;
        return r;
    }

    it('fills with the bytes, its cancel in the middle and the numbers under it', async () => {
        const r = await mount((x) => {
            x.loaded = 12 * MB;
            x.total = 132 * MB;
        });
        const bar = r.shadowRoot!.querySelector('[role=progressbar]')!;
        expect(bar.getAttribute('aria-valuenow')).toBe('9');
        expect(bar.classList.contains('ring--active')).toBe(true);
        expect(r.shadowRoot!.querySelector('.label')!.textContent).toBe('12 MB / 132 MB · 9%');
        const heard: string[] = [];
        r.addEventListener('ring-cancel', () => heard.push('cancel'));
        r.shadowRoot!.querySelector<HTMLButtonElement>('button.cancel')!.click();
        expect(heard).toEqual(['cancel']);
    });

    it('spins with nothing known yet', async () => {
        const r = await mount((x) => {
            x.loaded = 0;
            x.total = 0;
        });
        expect(r.shadowRoot!.querySelector('.ring--waiting')).not.toBeNull();
        expect(r.shadowRoot!.querySelector('.label')).toBeNull();
    });

    it('says it stalled when no byte moves, offers Retry, and a byte that moves ends it', async () => {
        vi.useFakeTimers();
        const r = await mount((x) => {
            x.loaded = 12 * MB;
            x.total = 132 * MB;
            x.stallMs = 1000;
        });
        vi.advanceTimersByTime(900);
        await r.updateComplete;
        expect(r.shadowRoot!.querySelector('[data-state=stalled]')).toBeNull();
        vi.advanceTimersByTime(200);
        await r.updateComplete;
        const retry = r.shadowRoot!.querySelector<HTMLButtonElement>('[data-state=stalled]')!;
        expect(retry.title).toBe('Retry');
        expect(r.shadowRoot!.querySelector('.label')!.textContent).toBe('Stalled · 12 MB / 132 MB');
        const heard: string[] = [];
        r.addEventListener('ring-retry', () => heard.push('retry'));
        retry.click();
        expect(heard).toEqual(['retry']);
        r.loaded = 13 * MB;
        await r.updateComplete;
        expect(r.shadowRoot!.querySelector('[data-state=stalled]')).toBeNull();
        expect(r.shadowRoot!.querySelector('[role=progressbar]')).not.toBeNull();
    });

    it('queued (an album\'s file waiting its turn): spins with its cross, says its size, and never stalls', async () => {
        vi.useFakeTimers();
        const r = await mount((x) => {
            x.loaded = 0;
            x.total = 3.5 * MB;
            x.queued = true;
            x.stallMs = 1000;
        });
        vi.advanceTimersByTime(5000);
        await r.updateComplete;
        expect(r.shadowRoot!.querySelector('[data-state=stalled]')).toBeNull();
        expect(r.shadowRoot!.querySelector('.ring--waiting')).not.toBeNull();
        expect(r.shadowRoot!.querySelector('button.cancel')).not.toBeNull();
        expect(r.shadowRoot!.querySelector('.label')!.textContent).toBe('3.5 MB');
    });

    it('failed: red, its middle a retry, the words it was given', async () => {
        const r = await mount((x) => {
            x.state = 'failed';
            x.total = 200 * MB;
            x.note = 'Too large';
        });
        expect(r.shadowRoot!.querySelector('.ring--failed')).not.toBeNull();
        expect(r.shadowRoot!.querySelector('.label')!.textContent).toBe('Too large');
    });
});

describe('the upload limit', () => {
    it('is learned from server_info, and only a service that is known counts', async () => {
        let info: unknown = { http_upload: { service: '', max_file_size: '' } };
        const limits = new UploadLimits(() => Promise.resolve(info as never));
        limits.warm('a@b');
        await until(() => true);
        await new Promise((r) => setTimeout(r, 0));
        expect(limits.max('a@b')).toBe(0);
        info = { http_upload: { service: 'upload.b', max_file_size: 104857600 } };
        limits.warm('a@b');
        await new Promise((r) => setTimeout(r, 0));
        expect(limits.max('a@b')).toBe(104857600);
        expect(limits.refusal('a@b', 200 * MB)).toBe('file exceeds server limit (209715200 > 104857600)');
        expect(limits.refusal('a@b', 100 * MB)).toBe('');
    });
});

describe('a file over the server\'s limit', () => {
    for (const host of [false, true]) {
        it(`is refused at once, saying both sizes, with Remove and Retry (${host ? 'the backend uploads' : 'the page uploads'})`, async () => {
            const transport = new MockTransport({ autoScript: false, hostUploads: host });
            const page = await boot(transport);
            await until(() => page.store.uploadMax('ann@another.im') === 104857600);
            // Neither way direct (#223: either would take it to the contact's device).
            page.store.settings.set(FILE_TRANSFER_P2P, '0');
            page.store.settings.set(FILE_DIRECT_FALLBACK, '0');
            const frames: string[] = [];
            const send = transport.send.bind(transport);
            transport.send = (f) => {
                frames.push(`${f[0]}.${f[1]}`);
                send(f);
            };
            page.store.sendFile([sized('trip.mp4', 'video/mp4', 200 * MB)]);
            expect(page.store.state.uploads[0]!.error).toBe('file exceeds server limit (209715200 > 104857600)');
            const row = await page.pending();
            expect(row.shadowRoot!.querySelector('.upload-failed .why')!.textContent).toBe('Too large: 200 MB, the server allows 100 MB');
            expect([...row.shadowRoot!.querySelectorAll('.upload-failed button')].map((b) => b.textContent!.trim())).toEqual(['Remove', 'Retry']);
            // Its clip's box with the failed ring over it.
            expect(await inRing(row.shadowRoot!.querySelector('.clip--moving'), '.ring--failed')).not.toBeNull();
            await new Promise((r) => setTimeout(r, 50));
            // Nothing asked of the server, nothing copied, nothing PUT.
            expect(frames.filter((f) => /upload_slot|send_file|upload_file/.test(f))).toEqual([]);
            expect(puts).toBe(0);
            // Remove takes the row away (the shell hears it: `cancel-upload`).
            const heard: unknown[] = [];
            row.addEventListener('cancel-upload', (e) => heard.push((e as CustomEvent).detail));
            row.shadowRoot!.querySelector<HTMLButtonElement>('.upload-failed button.link')!.click();
            expect(heard).toEqual([{ id: page.store.state.uploads[0]!.id }]);
            page.store.cancelUpload(page.store.state.uploads[0]!.id);
            expect(page.store.state.uploads).toEqual([]);
            await page.backend.stop();
        });
    }

    it('in the tray: its tile fails at once with the words, nothing put up', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        await until(() => page.store.uploadMax('ann@another.im') === 104857600);
        page.store.stageFile('ann@another.im', PAVEL, 'tile-1', sized('trip.mp4', 'video/mp4', 200 * MB));
        expect(page.store.state.staged['tile-1']).toMatchObject({ state: 'failed', error: 'file exceeds server limit (209715200 > 104857600)' });
        await new Promise((r) => setTimeout(r, 50));
        expect(transport.stagedCalls).toEqual([]);
        await page.backend.stop();
    });
});

describe('an upload that fails on the way', () => {
    it('a slot refused ends the row failed, saying why', async () => {
        const transport = new MockTransport({ autoScript: false });
        transport.slotFailure = 'slot refused: file-too-large max-file-size=104857600';
        const page = await boot(transport);
        page.store.sendFile([sized('notes.pdf', 'application/pdf', 4096)]);
        await until(() => !!page.store.state.uploads[0]?.error);
        const row = await page.pending();
        expect(row.shadowRoot!.querySelector('.upload-failed .why')!.textContent).toBe('Too large: the server allows 100 MB');
        expect(puts).toBe(0);
        await page.backend.stop();
    });

    it('a PUT the front refuses ends the row failed, saying why', async () => {
        answer = (x) => x.finish(413);
        const page = await boot(new MockTransport({ autoScript: false }));
        page.store.sendFile([sized('notes.pdf', 'application/pdf', 4096)]);
        await until(() => !!page.store.state.uploads[0]?.error);
        const row = await page.pending();
        expect(row.shadowRoot!.querySelector('.upload-failed .why')!.textContent).toBe('Too large for your server');
        expect(await inRing(row.shadowRoot!.querySelector('.attachment--moving'), '.ring--failed')).not.toBeNull();
        await page.backend.stop();
    });

    it('a PUT that moves no byte is given up as stalled, and Retry puts it up again', async () => {
        putStallForTest(80);
        answer = () => undefined; // never a byte, never an answer
        const page = await boot(new MockTransport({ autoScript: false }));
        page.store.sendFile([sized('notes.pdf', 'application/pdf', 4096)]);
        await until(() => !!page.store.state.uploads[0]?.error);
        expect(page.store.state.uploads[0]!.error).toBe('timeout');
        const row = await page.pending();
        expect(row.shadowRoot!.querySelector('.upload-failed .why')!.textContent).toBe('The upload stalled. Try again');
        answer = (x) => x.finish(201);
        [...row.shadowRoot!.querySelectorAll<HTMLButtonElement>('.upload-failed button')].find((b) => b.textContent!.trim() === 'Retry')!.click();
        await until(() => page.store.state.uploads.length === 0 || !!page.store.state.uploads[0]?.url);
        expect(puts).toBe(2);
        await page.backend.stop();
    });

    it("the ring's Retry on a stalled one starts it over on a fresh row", async () => {
        answer = () => undefined;
        const page = await boot(new MockTransport({ autoScript: false }));
        page.store.sendFile([sized('notes.pdf', 'application/pdf', 4096)]);
        await until(() => puts === 1);
        const first = page.store.state.uploads[0]!.id;
        const row = await page.pending();
        const ring = row.shadowRoot!.querySelector<AimTransferRing>('aim-transfer-ring')!;
        answer = (x) => x.finish(201);
        ring.dispatchEvent(new CustomEvent('ring-retry', { bubbles: true, composed: true }));
        await until(() => puts === 2);
        expect(page.store.state.uploads.every((u) => u.id !== first)).toBe(true);
        await page.backend.stop();
    });
});

/*
 * libtacky 1.5 answers `upload_slot` up to 30 s late in a room that has not
 * said yet whether it is encrypted, and asks the server for the slot then.
 */
describe('a slot that comes late', () => {
    it('is waited for past the usual 30 s, with no error and one upload', async () => {
        let give = () => {};
        const transport = new MockTransport({ autoScript: false });
        transport.slotWait = new Promise((r) => (give = r));
        const page = await boot(transport);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const tick = async (ms: number) => {
            await vi.advanceTimersByTimeAsync(ms);
            await page.view.updateComplete;
        };
        page.store.sendFile([sized('notes.pdf', 'application/pdf', 4096)]);
        await tick(0);
        const id = page.store.state.uploads[0]!.id;
        await tick(45_000);
        expect(page.store.state.uploads).toMatchObject([{ id, error: '', waiting: true }]);
        const row = page.rows().find((x) => x.upload)!;
        await row.updateComplete;
        const ring = row.shadowRoot!.querySelector<AimTransferRing>('aim-transfer-ring')!;
        await ring.updateComplete;
        // Not "Stalled": its middle is still the cancel.
        expect(ring.shadowRoot!.querySelector('[data-state=stalled]')).toBeNull();
        expect(ring.shadowRoot!.querySelector('button.cancel')).not.toBeNull();
        expect(puts).toBe(0);
        give();
        vi.useRealTimers();
        await until(() => puts === 1);
        await until(() => page.store.state.uploads.length === 0 || !!page.store.state.uploads[0]?.url);
        expect(puts).toBe(1);
        await page.backend.stop();
    });

    it('cancelled meanwhile, nothing goes up and nothing is sent when it comes', async () => {
        let give = () => {};
        const transport = new MockTransport({ autoScript: false });
        transport.slotWait = new Promise((r) => (give = r));
        const page = await boot(transport);
        const sends: unknown[] = [];
        const send = transport.send.bind(transport);
        transport.send = (f) => {
            if (f[1] === 'send_file') sends.push(f);
            send(f);
        };
        page.store.sendFile([sized('notes.pdf', 'application/pdf', 4096)]);
        await until(() => page.store.state.uploads[0]?.waiting === true);
        page.store.cancelUpload(page.store.state.uploads[0]!.id);
        expect(page.store.state.uploads).toEqual([]);
        give();
        await new Promise((r) => setTimeout(r, 60));
        expect(puts).toBe(0);
        expect(sends).toEqual([]);
        expect(page.store.state.uploads).toEqual([]);
        await page.backend.stop();
    });
});

describe('the progress, where the backend uploads', () => {
    it("a file going up is its card with the ring and the numbers, up to the backend's 9%; a stalled one's Retry restarts it", async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadHold = true;
        const page = await boot(transport);
        page.store.sendFile([new File([new Uint8Array(1000)], 'notes.pdf', { type: 'application/pdf' })]);
        await until(() => Object.values(page.store.state.direct).some((d) => d.direction === 'upload' && d.loaded > 0));
        await page.view.updateComplete;
        const row = page.rows().find((r) => r.message?.content?.attachments?.[0]?.name === 'notes.pdf')!;
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.attachment--moving')!.textContent).toContain('notes.pdf');
        expect(await ringText(row.shadowRoot!.querySelector('.attachment--moving'))).toBe('90 B / 1000 B · 9%');
        const heard: unknown[] = [];
        row.addEventListener('restart-transfer', (e) => heard.push((e as CustomEvent).detail));
        const frames: string[] = [];
        const send = transport.send.bind(transport);
        transport.send = (f) => {
            frames.push(JSON.stringify(f));
            send(f);
        };
        row.shadowRoot!.querySelector('aim-transfer-ring')!.dispatchEvent(new CustomEvent('ring-retry', { bubbles: true, composed: true }));
        expect(heard).toHaveLength(1);
        // Cancelled, then sent again from its path, in that order.
        const asked = frames.map((f) => (/"cancel"/.test(f) ? 'cancel' : /"retry_upload"/.test(f) ? 'retry_upload' : '')).filter(Boolean);
        expect(asked, frames.join('\n')).toEqual(['cancel', 'retry_upload']);
        await page.backend.stop();
    });
});

/*
 * The owner's album of 2026-12-21 (Android, eight photos): every tile said
 * the same "3.5 MB / 3.5 MB · 100%" with its cross, the one number moving
 * on as each file went up, and none left its ring. libtacky puts an album's
 * files up one after the other under the row's one id (AlbumNext), each
 * `file <Update>` naming its file by `localpath`; the row drew that one
 * transfer over every tile. Now each tile is its own file: the one going
 * up has its own numbers, the ones still to go their own size, and one up
 * already has no ring.
 */
describe('an album the backend uploads', () => {
    const pdf = (name: string, n: number) => new File([new Uint8Array(n)], name, { type: 'application/pdf' });

    it("draws each file's own numbers: the one going up, the ones waiting their turn, none over a file that is up", async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.albumStepMs = 600;
        const page = await boot(transport);
        page.store.sendAlbum([pdf('a.pdf', 300), pdf('b.pdf', 600), pdf('c.pdf', 900)]);
        const albumRow = () => page.store.state.messages.find((m) => m.is_outgoing && m.content?.attachments?.length === 3);
        const going = () => {
            const m = albumRow();
            return m ? Object.values(page.store.state.direct).find((d) => d.direction === 'upload' && d.message === `@${m.timestamp}`) : undefined;
        };
        const labels = async () => {
            await page.view.updateComplete;
            const m = albumRow()!;
            const row = page.rows().find((r) => r.message?.timestamp === m.timestamp)!;
            row.requestUpdate();
            await row.updateComplete;
            const rings = [...row.shadowRoot!.querySelectorAll<AimTransferRing>('aim-transfer-ring')];
            await Promise.all(rings.map((r) => r.updateComplete));
            return rings.map((r) => r.shadowRoot!.querySelector('.label')?.textContent?.trim() ?? '');
        };
        // The first half way: its own numbers; the other two their own sizes.
        await until(() => going()?.loaded === 150);
        expect(await labels()).toEqual(['150 B / 300 B · 50%', '600 B', '900 B']);
        // The first is up: no ring over it, the second half way, the third waiting.
        await until(() => going()?.state === 'active' && going()?.loaded === 300 && going()?.localpath === albumRow()!.content!.attachments![1]!.path);
        expect(await labels()).toEqual(['300 B / 600 B · 50%', '900 B']);
        // All up: no ring at all.
        await until(() => albumRow()?.content?.attachments?.every((a) => !!a.url) === true && going()?.state === 'done');
        expect(await labels()).toEqual([]);
        await page.backend.stop();
    });
});
