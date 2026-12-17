// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { accountMenuItems } from '../src/views/account-menu.js';
import '../src/views/drawer.js';
import { Backend } from '../src/protocol/backend.js';
import type { Message } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { outbox } from '../src/state/outbox.js';
import { SENT_FILES_CAP } from '../src/state/preferences.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';

/**
 * The copies of sent files the shell keeps are bounded (the user, 2026-10-01:
 * keep them as the local copy of what was sent, under a size cap, oldest
 * first, never one whose upload has not succeeded). Where the backend
 * uploads from a path -- the Tauri shells, `hostUploads` -- every file sent
 * goes through `files.keep` into the outbox; the mock plays that folder and
 * the shell's `outboxTrim` over it.
 */

const PAVEL = 'pavel@another.im';

/** A file of `size` bytes called `name`. */
const file = (name: string, size: number, type = 'application/pdf') => new File([new Uint8Array(size)], name, { type });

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
    return { backend, store, view, rows, rowOf, drawn, stop };
}

/** Our rows carrying a file, oldest first. */
const fileRows = (messages: Message[]) => messages.filter((m) => m.is_outgoing && m.content?.attachments?.length);
const pathOf = (m: Message) => m.content!.attachments![0]!.path;

/** Send `f` and wait for its row to settle in `status`. */
async function send(page: Awaited<ReturnType<typeof boot>>, f: File, status: string): Promise<Message> {
    const before = fileRows(page.store.state.messages).length;
    page.store.sendFile([f]);
    await until(() => {
        const rows = fileRows(page.store.state.messages);
        return rows.length === before + 1 && rows.at(-1)!.server_status === status;
    });
    await until(() => page.store.state.uploads.length === 0);
    return fileRows(page.store.state.messages).at(-1)!;
}

const text = (el: Element) => el.shadowRoot!.textContent ?? '';
const button = (el: Element, label: string) =>
    [...el.shadowRoot!.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

describe('the bound on the copies of sent files', () => {
    it('removes the oldest copies once the folder is over the cap, after each upload that succeeds', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        await page.store.settings.read(SENT_FILES_CAP);
        page.store.settings.set(SENT_FILES_CAP, '250');
        const first = await send(page, file('one.pdf', 100), '');
        const second = await send(page, file('two.pdf', 100), '');
        await until(() => transport.outboxPaths.length === 2);
        // Three copies would be 300 bytes: the oldest goes with the third upload.
        const third = await send(page, file('three.pdf', 100), '');
        await until(() => transport.outboxPaths.length === 2);
        expect(transport.outboxPaths).toEqual([pathOf(second), pathOf(third)]);
        expect(transport.outboxPaths).not.toContain(pathOf(first));
        expect(outbox(page.store).usage).toBe(200);
        await page.stop();
    });

    it('never removes a copy whose upload has not succeeded, whatever its age', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        await page.store.settings.read(SENT_FILES_CAP);
        page.store.settings.set(SENT_FILES_CAP, '150');
        transport.uploadFailure = 'stalled';
        const failed = await send(page, file('failed.pdf', 100), 'failed');
        transport.uploadFailure = '';
        const sent = await send(page, file('sent.pdf', 100), '');
        await until(() => transport.outboxPaths.length === 1);
        // The failed one is older, and is the one kept: Retry needs it.
        expect(transport.outboxPaths).toEqual([pathOf(failed)]);
        expect(transport.outboxPaths).not.toContain(pathOf(sent));
        // Clearing by hand spares it too.
        const r = await outbox(page.store).clear();
        expect(r).toMatchObject({ removed: 0, pending: 100, left: 100 });
        expect(transport.outboxPaths).toEqual([pathOf(failed)]);
        expect(page.store.state.goneFiles[pathOf(failed)]).toBeUndefined();
        await page.stop();
    });

    it('is applied when the app starts, with the stored cap', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const first = await boot(transport);
        const a = await send(first, file('a.pdf', 100), '');
        const b = await send(first, file('b.pdf', 100), '');
        const c = await send(first, file('c.pdf', 100), '');
        expect(transport.outboxPaths).toHaveLength(3);
        await first.stop();
        // The cap set smaller while the app was closed (the Qt client on
        // the same store, say); the app opened again.
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        backend.notify('setting', 'set', { key: SENT_FILES_CAP, value: '100' });
        await new Promise((r) => setTimeout(r, 20));
        await backend.stop();
        const again = await boot(transport);
        await until(() => transport.outboxPaths.length === 1);
        expect(transport.outboxPaths).toEqual([pathOf(c)]);
        expect(transport.outboxPaths).not.toContain(pathOf(a));
        expect(transport.outboxPaths).not.toContain(pathOf(b));
        await again.stop();
    });

    it('never removes a copy just kept for a send whose row is not there yet (the audit of 2026-10-26, finding 6)', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        await page.store.settings.read(SENT_FILES_CAP);
        const ob = outbox(page.store);
        // Another upload finishes, or the cap is changed, in the moment
        // between the copy being kept and send_file naming it: a trim to
        // nothing runs right there, before the page has even made the thumbnail.
        const hold = ob.hold.bind(ob);
        const trims: Array<Promise<unknown>> = [];
        ob.hold = (path: string) => {
            hold(path);
            expect(ob.held).toContain(path);
            expect(transport.outboxPaths).toContain(path);
            trims.push(ob.clear());
        };
        // And one asked while a copy is still being written, its path unknown: it waits.
        const files = transport.files;
        const keep = files.keep!.bind(files);
        files.keep = (name, bytes) => {
            const kept = keep(name, bytes);
            // Asked the moment after the keep went out, its answer not in.
            trims.push(Promise.resolve().then(() => ob.clear()));
            return kept;
        };
        const sent = await send(page, file('video.mp4', 600, 'video/mp4'), '');
        expect(await Promise.all(trims)).toEqual([
            expect.objectContaining({ removed: 0, pending: 600 }),
            expect.objectContaining({ removed: 0, pending: 600 }),
        ]);
        expect(transport.outboxPaths).toEqual([pathOf(sent)]);
        expect(sent.content!.attachments![0]!.url).toContain('/mock-upload/video.mp4');
        // Handed over: held no more, and an ordinary copy for the bound again.
        expect(ob.held).toEqual([]);
        files.keep = keep;
        await ob.trim(0);
        expect(transport.outboxPaths).toEqual([]);
        files.keep = (name, bytes) => {
            const kept = keep(name, bytes);
            // Asked the moment after the keep went out, its answer not in.
            trims.push(Promise.resolve().then(() => ob.clear()));
            return kept;
        };

        // An album: every file held until the album is handed over, each
        // copy still there when it is.
        const release = ob.release.bind(ob);
        const atHandover: Array<[string, boolean]> = [];
        ob.release = (path: string) => {
            atHandover.push([path, transport.outboxPaths.includes(path)]);
            release(path);
        };
        const before = fileRows(page.store.state.messages).length;
        page.store.sendFile([file('a.png', 10, 'image/png'), file('b.png', 10, 'image/png')]);
        await until(() => fileRows(page.store.state.messages).length > before && page.store.state.uploads.length === 0);
        await Promise.all(trims);
        expect(trims).toHaveLength(6);
        expect(atHandover.map(([p, there]) => [p.replace(/^.*-/, ''), there])).toEqual([
            ['a.png', true],
            ['b.png', true],
        ]);
        expect(ob.held).toEqual([]);
        await page.stop();
    });

    it('counts a path held twice until both let go', () => {
        const ob = outbox(new Store(new Backend(new MockTransport({ autoScript: false }))));
        ob.hold('/outbox/x');
        ob.hold('/outbox/x');
        ob.release('/outbox/x');
        expect(ob.held).toEqual(['/outbox/x']);
        ob.release('/outbox/x');
        ob.release('/outbox/never');
        expect(ob.held).toEqual([]);
    });

    it('does nothing in a browser tab, which keeps no copies', async () => {
        const transport = new MockTransport({ autoScript: false });
        const page = await boot(transport);
        expect(outbox(page.store).available).toBe(false);
        await outbox(page.store).trim();
        expect(await outbox(page.store).clear()).toBeNull();
        await page.stop();
    });
});

describe('a sent file whose copy is gone', () => {
    it('is drawn from its url, with Download, and not as a file no longer on this device', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        const sent = await send(page, file('report.pdf', 100), '');
        expect(sent.content!.attachments![0]!.url).toContain('/mock-upload/report.pdf');
        // The copy evicted (a cap of nothing), the chat opened again.
        await outbox(page.store).trim(0);
        expect(transport.outboxPaths).toEqual([]);
        await page.store.openChat('mira@example.org');
        await page.store.openChat(PAVEL);
        await until(() => page.rowOf(sent.timestamp) !== undefined);
        await page.drawn();
        const el = page.rowOf(sent.timestamp)!;
        expect(text(el)).toContain('report.pdf');
        expect(text(el)).not.toContain('no longer on this device');
        expect(text(el)).not.toContain('Not sent');
        expect(button(el, 'Download')).toBeTruthy();
        expect(button(el, 'Retry')).toBeUndefined();
        expect(page.store.state.goneFiles[pathOf(sent)]).toBeUndefined();
        // No Retry anywhere else either: the row is a sent message.
        const items = menuItems('message', { acc: page.store.state.activeAccount, chat: page.view.chat!, message: el.message! }, page.store);
        expect(items.map((i) => i.label)).not.toContain('Retry');
        await page.stop();
    });

    it('is drawn as a picture from its url when it is one', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        const sent = await send(page, file('shot.png', 100, 'image/png'), '');
        await outbox(page.store).trim(0);
        await page.store.openChat('mira@example.org');
        await page.store.openChat(PAVEL);
        await until(() => page.rowOf(sent.timestamp) !== undefined);
        await page.drawn();
        const el = page.rowOf(sent.timestamp)!;
        // The picture's place is the fetchable kind, by url, not the local thumbnail stand-in.
        expect(el.shadowRoot!.querySelector('.shot[src^="data:"]')).toBeNull();
        expect(text(el)).not.toContain('no longer on this device');
        expect(button(el, 'Retry')).toBeUndefined();
        await page.stop();
    });
});

describe('a failed upload whose copy is gone', () => {
    it('still says the file is no longer on this device, with no Retry', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        transport.uploadFailure = 'stalled';
        const first = await boot(transport);
        const failed = await send(first, file('lost.pdf', 100), 'failed');
        await first.stop();
        // Taken away outside the bound (which would have kept it).
        await transport.files.drop!(pathOf(failed));
        const again = await boot(transport);
        await until(() => again.store.state.goneFiles[pathOf(failed)] === true);
        await again.drawn();
        const el = again.rowOf(failed.timestamp)!;
        expect(text(el)).toContain('the file is no longer on this device');
        expect(button(el, 'Retry')).toBeUndefined();
        await again.stop();
    });
});

describe('the cache rows on Data and storage', () => {
    async function prefs(transport: MockTransport) {
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        accountMenuItems(store, store.state.activeAccount).find((i) => i.label === 'Settings')!.run();
        // The menu opens the category list; the page this looks at is one tap on.
        await (async () => {
            await overlays.updateComplete;
            const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
            await prefs.updateComplete;
            prefs.shadowRoot!.querySelector<HTMLButtonElement>('.category[data-section="storage"]')!.click();
            await prefs.updateComplete;
        })();
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        return { backend, store, el, root: el.shadowRoot!, stop: () => backend.stop() };
    }

    it('shows the cache limit, and Clear cache with the folder\'s size where the shell keeps copies', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        await send(page, file('one.pdf', 2048), '');
        await page.stop();
        const p = await prefs(transport);
        // What they take, in the row that clears them (the review of 2026-10-27).
        const clear = () => p.root.querySelector('.cache .clear-cache .sub')?.textContent?.trim();
        expect(p.root.querySelector('.cache .clear-cache .title')?.textContent?.trim()).toBe('Clear cache…');
        await until(() => clear() === '2.0 KB used');
        // The Disk space card (Storage until 2026-11-29; the user, 2026-11-03): the limit, then Clear cache.
        const rows = [...p.root.querySelectorAll('.cache .rows > *')];
        expect(p.root.querySelector('.cache')!.getAttribute('aria-label')).toBe('Disk space');
        expect(rows.at(-1)!.classList.contains('clear-cache')).toBe(true);
        const select = p.root.querySelector<HTMLSelectElement>('select[data-group="cache-limit"]')!;
        expect(rows.at(-2)!.contains(select)).toBe(true);
        expect(select.querySelector('option[selected]')?.getAttribute('value')).toBe(String(512 * 1024 * 1024));
        expect([...select.options].map((o) => o.textContent?.trim())).toEqual(['128 MB', '512 MB', '2 GB', '8 GB', 'Unlimited']);
        // A smaller cap chosen: stored, and applied at once.
        select.value = String(128 * 1024 * 1024);
        select.dispatchEvent(new Event('change'));
        await until(() => p.store.settings.get(SENT_FILES_CAP) === String(128 * 1024 * 1024));
        expect(await p.store.api.settingGet(SENT_FILES_CAP)).toBe(String(128 * 1024 * 1024));
        // Clear, confirmed: the copy goes and the size says so.
        p.store.ui.confirm = async () => true;
        p.root.querySelector<HTMLButtonElement>('.clear-cache')!.click();
        await until(() => transport.outboxPaths.length === 0);
        await until(() => clear() === '0 B used');
        await p.stop();
    });

    it('trims nothing with the limit at Unlimited, and Clear cache still clears', async () => {
        const transport = new MockTransport({ autoScript: false, hostUploads: true });
        const page = await boot(transport);
        await send(page, file('one.pdf', 2048), '');
        await send(page, file('two.pdf', 2048), '');
        await page.stop();
        const p = await prefs(transport);
        const select = p.root.querySelector<HTMLSelectElement>('select[data-group="cache-limit"]')!;
        select.value = '0';
        select.dispatchEvent(new Event('change'));
        await until(() => p.store.settings.get(SENT_FILES_CAP) === '0');
        // Not a bound of nothing: every copy stays, through a run after an upload too.
        await outbox(p.store).trim();
        expect(transport.outboxPaths).toHaveLength(2);
        expect(outbox(p.store).usage).toBe(4096);
        p.store.ui.confirm = async () => true;
        p.root.querySelector<HTMLButtonElement>('.clear-cache')!.click();
        await until(() => transport.outboxPaths.length === 0);
        await p.stop();
    });

    it('is not shown in a browser tab', async () => {
        const p = await prefs(new MockTransport({ autoScript: false }));
        expect(p.root.querySelector('.clear-cache, [data-group="cache-limit"]')).toBeNull();
        await p.stop();
    });
});
