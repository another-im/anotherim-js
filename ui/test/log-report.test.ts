// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { drafts } from '../src/state/drafts.js';
import { logFiles } from '../src/state/log-days.js';
import { knownNames } from '../src/state/report-names.js';
import { Store } from '../src/state/store.js';
import { GZIP_PAST, reportFile } from '../src/views/sheets/log-report.js';
import '../src/views/chat-picker.js';
import '../src/views/room-sheet.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import { WAIT } from './timing.js';

/* Settings, Logs and debug, "Anonymous report": made, looked at, sent (views/sheets/log-report.ts). */

const g = globalThis as { __TAURI_INTERNALS__?: unknown };
const ACC = 'ann@another.im';
const ROOM = 'discuss@conference.another.im';
const PATH = '/c/anotherim-2026-12-24.log';
const now = new Date();
const two = (n: number) => String(n).padStart(2, '0');
const stamp = (ms: number) => {
    const d = new Date(now.getTime() - ms);
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
};

/** The shell with these day files, the newest first. */
function shellWith(files: Record<string, string>) {
    const invoke = vi.fn(async (cmd: string, args: { name?: string }) => {
        if (cmd === 'log_files') return Object.keys(files);
        if (cmd === 'log_file_read') return files[args.name!];
        return null;
    });
    g.__TAURI_INTERNALS__ = { invoke };
    return invoke;
}

async function aStore() {
    const transport = new MockTransport({ autoScript: false, accounts: [ACC] });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    return { store, transport };
}

/** The sheet of `kind` that is open, drawn. */
async function drawn(store: Store, kind: string) {
    const sheet = store.ui.state.sheets.find((s) => s.kind === kind)!;
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    render(sheetRenderer(kind)!(sheet.props, { store, close: () => store.ui.close(sheet.id), id: sheet.id }), host);
    host.addEventListener('close', () => store.ui.close(sheet.id));
    const el = host.firstElementChild as HTMLElement & { updateComplete: Promise<unknown> };
    await el.updateComplete;
    return el.shadowRoot!;
}

const FILES = () => ({
    'anotherim-2026-12-24.log': `[${stamp(60_000)}.000 info] ${ACC} ::c: connection refused by pavel@another.im\n[${stamp(1000)}.000 info] ::c: Zorblax the connection was closed\n`,
    'anotherim-2026-12-24.log.2': `[${stamp(7_200_000)}.000 info] ::c: no network; holding the session\n`,
});

afterEach(() => {
    delete g.__TAURI_INTERNALS__;
    document.body.replaceChildren();
});

describe('the anonymous report’s sheet', () => {
    async function opened() {
        const { store, transport } = await aStore();
        const invoke = shellWith(FILES());
        store.ui.open('log-report', { path: PATH, build: ['anotherim-js 0.11.0 (deb), commit abc'] });
        const root = await drawn(store, 'log-report');
        const lines = () => [...root.querySelectorAll('.line')].map((l) => l.textContent!);
        await vi.waitFor(() => expect(lines().length).toBeGreaterThan(0), WAIT);
        const settle = () => (root.host as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
        return { store, transport, invoke, root, lines, settle };
    }

    it('shows the head and the last hour, with nobody in it', async () => {
        const { lines, root } = await opened();
        const text = lines().join('\n');
        expect(lines().slice(0, 2)).toEqual(['another.im anonymous report', 'anotherim-js 0.11.0 (deb), commit abc']);
        expect(text).toMatch(/\npush: \S+/);
        expect(text).toMatch(/\naccounts: \d+\nlog: last hour, 0:00:59 from its first line to its last\n\+0:00:00\.000: time since the first line; sizes: two digits\n/);
        expect(text).not.toMatch(new RegExp(`${now.getFullYear()}-|\\d\\d:\\d\\d:\\d\\d\\.000 info`));
        expect(text).toContain('[+0:00:00.000 info] ');
        expect(text).toContain('user1@server1 ::');
        expect(text).toContain('connection refused');
        expect(text).not.toMatch(/ann@|pavel|Zorblax|holding the session/);
        expect(root.querySelector('.note')!.textContent).toBe('Names are cut, but the chat sees who sent it.');
    });

    it('the span, the search, and lines taken out, one or all found', async () => {
        const { lines, root, settle } = await opened();
        root.querySelector<HTMLButtonElement>('.span-all')!.click();
        await vi.waitFor(() => expect(lines().join('\n')).toContain('holding the session'), WAIT);
        const all = lines().length;
        root.querySelector<HTMLButtonElement>('.line:last-child')!.click();
        await settle();
        expect(root.querySelector('.delete')!.textContent).toBe('Delete 1 line');
        root.querySelector<HTMLButtonElement>('.delete')!.click();
        await settle();
        expect(lines()).toHaveLength(all - 1);
        expect(root.querySelector('.delete')).toBeNull();
        const find = root.querySelector<HTMLInputElement>('#report-search')!;
        const search = async (q: string) => {
            find.value = q;
            find.dispatchEvent(new Event('input'));
            await settle();
        };
        await search('pavel');
        expect(lines()).toEqual([]);
        await search('SESSION');
        expect(lines()).toHaveLength(1);
        root.querySelector<HTMLButtonElement>('.delete')!.click();
        await search('');
        expect(lines().join('\n')).not.toContain('holding the session');
        expect(lines()).toHaveLength(all - 2);
    });

    it('Send hands the picker exactly the lines shown, the developers’ room first; nothing is sent', async () => {
        const { store, transport, lines, root } = await opened();
        const send = vi.spyOn(transport, 'send');
        // One struck out and left so: not in the file, nor in the list any more.
        const struck = lines()[0]!;
        root.querySelector<HTMLButtonElement>('.line')!.click();
        root.querySelector<HTMLButtonElement>('.send')!.click();
        await vi.waitFor(() => expect(store.ui.state.sheets.some((s) => s.kind === 'share-to')).toBe(true), WAIT);
        const { files, first } = store.ui.state.sheets.find((s) => s.kind === 'share-to')!.props as { files: File[]; first: string };
        expect(first).toBe(ROOM);
        expect(files.map((f) => [f.name, f.type])).toEqual([['another-im-report.txt', 'text/plain']]);
        expect(await files[0]!.text()).toBe(`${lines().join('\n')}\n`);
        expect(lines()).not.toContain(struck);
        expect(send.mock.calls.filter(([frame]) => /upload|send_file|join/.test(JSON.stringify(frame)))).toEqual([]);
    });

    it('Send with a search in the field: the whole report goes, and the whole is listed again', async () => {
        const { store, lines, root, settle } = await opened();
        const all = lines();
        const find = root.querySelector<HTMLInputElement>('#report-search')!;
        find.value = 'refused';
        find.dispatchEvent(new Event('input'));
        await settle();
        expect(lines()).toHaveLength(1);
        root.querySelector<HTMLButtonElement>('.send')!.click();
        await vi.waitFor(() => expect(store.ui.state.sheets.some((s) => s.kind === 'share-to')).toBe(true), WAIT);
        const { files } = store.ui.state.sheets.find((s) => s.kind === 'share-to')!.props as { files: File[] };
        await settle();
        expect(await files[0]!.text()).toBe(`${all.join('\n')}\n`);
        expect(lines()).toEqual(all);
    });

    it('a shell that cannot read says so', async () => {
        const { store } = await aStore();
        g.__TAURI_INTERNALS__ = { invoke: async () => Promise.reject(new Error('no')) };
        store.ui.open('log-report', { path: PATH });
        const root = await drawn(store, 'log-report');
        await vi.waitFor(() => expect(root.querySelector('.failed')).not.toBeNull(), WAIT);
        expect(root.querySelector<HTMLButtonElement>('.send')!.disabled).toBe(true);
    });

    it('a long report is gzipped, the same bytes in it', async () => {
        const lines = Array.from({ length: GZIP_PAST / 32 }, (_, i) => `the connection was closed, line ${i}`);
        const file = await reportFile(lines);
        expect([file.name, file.type]).toEqual(['another-im-report.txt.gz', 'application/gzip']);
        const back = new Response(new Blob([await file.arrayBuffer()]).stream().pipeThrough(new DecompressionStream('gzip')));
        expect(await back.text()).toBe(`${lines.join('\n')}\n`);
    });
});

describe('where a report goes', () => {
    const file = () => new File(['x\n'], 'another-im-report.txt', { type: 'text/plain' });
    async function picker(store: Store) {
        store.ui.open('share-to', { files: [file()], first: ROOM, acc: ACC });
        const root = await drawn(store, 'share-to');
        const pick = async () => {
            const row = root.querySelector<HTMLElement>('.picker-row')!;
            expect(row.dataset.jid!.replace('?join', '')).toBe(ROOM);
            (row.querySelector<HTMLElement>('button') ?? row).click();
            await (root.host as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
            root.querySelector<HTMLButtonElement>('.picker-action')!.click();
        };
        return { root, pick };
    }

    it('not in the room: the join sheet, no join by itself; joined there, the file waits in its tray', async () => {
        const { store, transport } = await aStore();
        store.state.chats = store.state.chats.filter((c) => !c.jid.startsWith(ROOM));
        const sent = vi.spyOn(transport, 'send');
        const { pick } = await picker(store);
        await pick();
        await vi.waitFor(() => expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['join-room']), WAIT);
        const joins = () => sent.mock.calls.filter(([frame]) => /"(?:join|item)"/.test(JSON.stringify(frame)));
        const root = await drawn(store, 'join-room');
        expect(root.querySelector<HTMLInputElement>('input')!.value).toBe(ROOM);
        expect(joins()).toEqual([]);
        expect(drafts(store).get(ACC, `${ROOM}?join`).tray).toEqual([]);
        root.querySelector('#join-room')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(drafts(store).get(ACC, `${ROOM}?join`).tray.map((f) => f.name)).toEqual(['another-im-report.txt']), WAIT);
        expect(joins()).not.toEqual([]);
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('in the room already: its tray at once', async () => {
        const { store } = await aStore();
        const muc = store.state.chats.find((c) => c.groupchat)!;
        store.state.chats = [...store.state.chats.filter((c) => !c.jid.startsWith(ROOM)), { ...muc, jid: `${ROOM}?join`, name: 'Discuss', room_state: 'joined' }];
        const { pick } = await picker(store);
        await pick();
        await vi.waitFor(() => expect(drafts(store).get(ACC, `${ROOM}?join`).tray).toHaveLength(1), WAIT);
        expect(store.ui.state.sheets).toEqual([]);
    });
});

describe('what the report is made from', () => {
    it('the names: accounts, chats, roster, rooms and nicks', async () => {
        const { store } = await aStore();
        const k = await knownNames(store);
        expect(k.accounts).toContain(ACC);
        expect(k.jids).toContain('pavel@another.im');
        expect(k.rooms.length).toBeGreaterThan(0);
        expect(k.names.map(([n]) => n)).toEqual(expect.arrayContaining(['Pavel']));
    });

    it('the files newest first; one moved aside while it was read is read again', async () => {
        const files: Record<string, string> = { 'anotherim-2026-12-24.log': 'whole piece\n' };
        let listed = 0;
        g.__TAURI_INTERNALS__ = {
            invoke: async (cmd: string, args: { name: string }) => {
                if (cmd !== 'log_files') return files[args.name];
                // Moved aside between the first read and the second list.
                if (++listed === 2) {
                    files['anotherim-2026-12-24.log.2'] = files['anotherim-2026-12-24.log']!;
                    files['anotherim-2026-12-24.log'] = 'new\n';
                }
                return Object.keys(files);
            },
        };
        const out: string[] = [];
        for await (const f of logFiles(PATH)) out.push(f);
        expect(out).toEqual(['new\n', 'whole piece\n']);
        delete g.__TAURI_INTERNALS__;
        await expect(logFiles(PATH).next()).rejects.toThrow();
    });
});
