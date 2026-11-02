// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { toBase64 } from '../src/protocol/bytes.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { drafts } from '../src/state/drafts.js';
import { installShareIn, parseShare, readShared, shareIn, shareTarget, shareText, type IncomingShare, type ShareShell } from '../src/state/share-in.js';
import { Store } from '../src/state/store.js';
import '../src/views/chat-picker.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import { render } from 'lit';
import { flush } from './fake-transport.js';
import { WAIT } from './timing.js';

const ACC = 'ann@another.im';
const BOB = 'bob@example.org';
const PAVEL = 'pavel@another.im';

const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
const NOTES = new TextEncoder().encode('hello');

/** A share as the shell describes it: a photo with a Unicode name, an untyped file, a page's title and address. */
function aShare(over: Partial<IncomingShare> = {}): IncomingShare {
    return {
        id: 's1',
        text: 'https://example.org/beach',
        subject: 'The beach',
        files: [
            { path: '/cache/incoming/s1/0', name: 'Фото пляжа 🌊.jpg', mime: 'image/jpeg', size: PHOTO.length },
            { path: '/cache/incoming/s1/1', name: 'notes.txt', mime: 'application/octet-stream', size: NOTES.length },
        ],
        skipped: 0,
        ...over,
    };
}

/** The shell's half: one share waiting (or none), each file read back in two-byte pieces. */
function fakeShell(waiting: IncomingShare | null) {
    const bytes = new Map<string, Uint8Array>([
        ['/cache/incoming/s1/0', PHOTO],
        ['/cache/incoming/s1/1', NOTES],
    ]);
    let held = waiting ? JSON.stringify(waiting) : '';
    const shell = {
        takeShare: vi.fn(() => {
            const s = held;
            held = '';
            return s;
        }),
        shareRead: vi.fn((path: string, piece: number) => {
            const b = bytes.get(path);
            if (!b) return 'error:not a shared file';
            return piece * 2 < b.length ? toBase64(b.subarray(piece * 2, piece * 2 + 2)) : '';
        }),
        shareDiscard: vi.fn(),
        /** The shell has another share and says so. */
        offer(s: IncomingShare) {
            held = JSON.stringify(s);
            androidCallbacks().__anotherShare?.();
        },
    };
    return shell satisfies ShareShell;
}

async function aStore(accounts: string[], begin = true) {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    vi.spyOn(store.api, 'chatList').mockResolvedValue(CHATS.map((c) => ({ ...c, acc: ACC })));
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue([]);
    if (begin) await store.begin();
    return store;
}

/** The sheets open, by kind. */
const sheets = (store: Store) => store.ui.state.sheets.map((s) => s.kind);

/** The share-to sheet drawn as the overlays draw it, its close wired to the ui. */
async function drawPicker(store: Store) {
    const sheet = store.ui.state.sheets.find((s) => s.kind === 'share-to')!;
    const host = document.createElement('div');
    host.addEventListener('close', () => store.ui.close(sheet.id));
    document.body.append(host);
    render(sheetRenderer('share-to')!(sheet.props, { store, close: () => store.ui.close(sheet.id), id: sheet.id }), host);
    const el = host.querySelector('aim-chat-picker')!;
    await el.updateComplete;
    const root = el.shadowRoot!;
    return {
        host,
        el,
        root,
        row: (jid: string) => root.querySelector<HTMLButtonElement>(`.picker-row[data-jid="${jid}"]`)!,
        action: () => root.querySelector<HTMLButtonElement>('.picker-action')!,
    };
}

afterEach(() => {
    document.body.replaceChildren();
    delete androidCallbacks().__anotherShare;
    vi.restoreAllMocks();
});

describe('the shell side', () => {
    it("reads the shell's description, and nothing from what is not one", () => {
        expect(parseShare('')).toBeNull();
        expect(parseShare('not json')).toBeNull();
        expect(parseShare('{"text":"no id"}')).toBeNull();
        const s = parseShare(JSON.stringify(aShare()))!;
        expect(s.files.map((f) => f.name)).toEqual(['Фото пляжа 🌊.jpg', 'notes.txt']);
        expect(parseShare('{"id":"x","files":[{"name":"no path"},{"path":"/p"}]}')!.files).toEqual([{ path: '/p', name: 'file', mime: '', size: 0 }]);
    });

    it('puts the subject over the text unless the text says it already', () => {
        expect(shareText({ text: 'https://example.org/a', subject: 'A page' })).toBe('A page\nhttps://example.org/a');
        expect(shareText({ text: 'A page https://example.org/a', subject: 'A page' })).toBe('A page https://example.org/a');
        expect(shareText({ text: '', subject: 'Only this' })).toBe('Only this');
        expect(shareText({ text: '  hi ', subject: '' })).toBe('hi');
    });

    it('reads a file back in pieces under its name, typed by its extension where the sender gave none', async () => {
        const shell = fakeShell(null);
        const photo = await readShared(shell, aShare().files[0]!);
        expect(photo.name).toBe('Фото пляжа 🌊.jpg');
        expect(photo.type).toBe('image/jpeg');
        expect(new Uint8Array(await photo.arrayBuffer())).toEqual(PHOTO);
        expect(shell.shareRead).toHaveBeenCalledTimes(4);
        const notes = await readShared(shell, aShare().files[1]!);
        expect(notes.type).toBe('text/plain');
        expect(await notes.text()).toBe('hello');
        await expect(readShared(shell, { path: '/elsewhere', name: 'x', mime: '', size: 0 })).rejects.toThrow('not a shared file');
    });
});

describe("a share sent to a chat's own target (the direct-share row, ChatShortcuts.kt)", () => {
    it('reads the chat the shell names, and only a whole one', () => {
        expect(parseShare(JSON.stringify({ ...aShare(), acc: ACC, jid: PAVEL }))).toMatchObject({ acc: ACC, jid: PAVEL });
        expect(parseShare(JSON.stringify({ ...aShare(), jid: PAVEL }))!.jid).toBeUndefined();
    });

    it("finds the chat by the shell's key -- a room without its ?join, any case -- and says when to wait", () => {
        const room = { jid: 'lobby@rooms.example.net?join', groupchat: true, acc: ACC } as never;
        const pavel = { jid: PAVEL, groupchat: false, acc: ACC } as never;
        expect(shareTarget({ acc: ACC, jid: 'lobby@rooms.example.net' }, [pavel, room], ACC, [ACC])).toBe(room);
        expect(shareTarget({ acc: 'Ann@Another.im', jid: 'Pavel@another.im' }, [pavel, room], ACC, [ACC])).toBe(pavel);
        // Not in a list that has come: the picker; no list yet: wait; no such account: the picker.
        expect(shareTarget({ acc: ACC, jid: 'gone@x' }, [pavel], ACC, [ACC])).toBeNull();
        expect(shareTarget({ acc: ACC, jid: PAVEL }, [], ACC, [ACC])).toBeUndefined();
        expect(shareTarget({ acc: 'old@x', jid: PAVEL }, [pavel], ACC, [ACC])).toBeNull();
        expect(shareTarget({}, [pavel], ACC, [ACC])).toBeNull();
    });

    it('opens that chat with the share in it, no picker, nothing sent', async () => {
        const store = await aStore([ACC]);
        const send = vi.spyOn(store, 'send');
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ acc: ACC, jid: PAVEL }));
        expect(sheets(store)).toEqual([]);
        await vi.waitFor(() => expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(2), WAIT);
        expect(store.state.openChat).toBe(PAVEL);
        expect(drafts(store).get(ACC, PAVEL).text).toBe('The beach\nhttps://example.org/beach');
        expect(send).not.toHaveBeenCalled();
        expect(shareIn(store)!.pending).toBeNull();
    });

    it('asks with the picker when the chat is no longer there', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ acc: ACC, jid: 'gone@example.org' }));
        expect(sheets(store)).toEqual(['share-to']);
    });
});

describe('a share in the running app', () => {
    it('brings up the Share to… picker; a chat picked opens with the files in its tray and the words in its field, nothing sent', async () => {
        const store = await aStore([ACC, BOB]);
        const send = vi.spyOn(store, 'send');
        const sendFile = vi.spyOn(store, 'sendFile');
        const shell = fakeShell(null);
        installShareIn(store, shell);
        expect(sheets(store)).toEqual([]);
        shell.offer(aShare());
        expect(sheets(store)).toEqual(['share-to']);
        const { root, row, action } = await drawPicker(store);
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Share to…');
        // No tabs and no address row: a chat to pick, from any account.
        expect(root.querySelector('.segments')).toBeNull();
        const sel = root.querySelector('aim-account-select')!;
        await sel.updateComplete;
        expect(sel.list()).toEqual([ACC, BOB]);
        expect(sel.shadowRoot!.querySelector<HTMLElement>('button.account-select')!.dataset.acc).toBe(ACC);
        expect(action().disabled).toBe(true);
        row(PAVEL).click();
        await flush();
        expect(action().disabled).toBe(false);
        expect(action().textContent!.trim()).toBe('Open chat');
        action().click();
        await vi.waitFor(() => expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(2), WAIT);
        expect(store.state.openChat).toBe(PAVEL);
        const d = drafts(store).get(ACC, PAVEL);
        expect(d.tray.map((f) => [f.name, f.mime])).toEqual([
            ['Фото пляжа 🌊.jpg', 'image/jpeg'],
            ['notes.txt', 'text/plain'],
        ]);
        expect(d.text).toBe('The beach\nhttps://example.org/beach');
        expect(send).not.toHaveBeenCalled();
        expect(sendFile).not.toHaveBeenCalled();
        // Read, so the shell's copies go; the sheet is closed and the share used.
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
        expect(sheets(store)).toEqual([]);
        expect(shareIn(store)!.pending).toBeNull();
    });

    it("keeps what the chat's field already held, the shared words after it", async () => {
        const store = await aStore([ACC]);
        drafts(store).setText(ACC, PAVEL, 'half a thought ');
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ files: [], subject: '' }));
        await shareIn(store)!.pick('s1', ACC, PAVEL);
        expect(drafts(store).get(ACC, PAVEL).text).toBe('half a thought\nhttps://example.org/beach');
    });

    it('cancelled, drops the share and has the shell remove its copies', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare());
        const { host } = await drawPicker(store);
        // Cancel, Esc and Back all close the sheet; closing it is the cancel.
        store.ui.close();
        render(null, host);
        host.remove();
        await flush();
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
        expect(shareIn(store)!.pending).toBeNull();
        expect(drafts(store).get(ACC, PAVEL).tray).toEqual([]);
        // A late pick of it does nothing.
        await shareIn(store)!.pick('s1', ACC, PAVEL);
        expect(drafts(store).get(ACC, PAVEL).text).toBe('');
        expect(shell.shareRead).not.toHaveBeenCalled();
    });

    it('a second share replaces one still waiting: its copies go and its picker closes', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare());
        const first = store.ui.state.sheets[0]!.id;
        shell.offer(aShare({ id: 's2', files: [] }));
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props.id])).toEqual([['share-to', 's2']]);
        expect(store.ui.state.sheets[0]!.id).not.toBe(first);
    });

    it('reports the files the shell could not take', async () => {
        const store = await aStore([ACC]);
        const toast = vi.spyOn(store.ui, 'toast');
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ skipped: 2 }));
        await shareIn(store)!.pick('s1', ACC, PAVEL);
        expect(toast).toHaveBeenCalledWith('2 files could not be shared.', 5000);
    });
});

describe('a share that starts the app', () => {
    it('waits for the accounts before the picker comes up', async () => {
        const store = await aStore([ACC], false);
        const shell = fakeShell(aShare());
        installShareIn(store, shell);
        // Taken at once, so the shell forgets it, but offered only once the store knows its accounts.
        expect(shell.takeShare).toHaveBeenCalledTimes(1);
        expect(shareIn(store)!.pending?.id).toBe('s1');
        expect(sheets(store)).toEqual([]);
        await store.begin();
        expect(sheets(store)).toEqual(['share-to']);
        // Once: later changes do not open it again.
        store.ui.close();
        drafts(store).setText(ACC, PAVEL, 'x');
        await store.refreshChats(ACC);
        expect(sheets(store)).toEqual([]);
    });

    it('with no account signed in, drops the share with a word', async () => {
        const store = await aStore([], false);
        const toast = vi.spyOn(store.ui, 'toast');
        const shell = fakeShell(aShare());
        installShareIn(store, shell);
        await store.begin();
        expect(store.state.accountsKnown).toBe(true);
        expect(sheets(store)).toEqual([]);
        expect(toast).toHaveBeenCalledWith('Sign in first, then share again.', 5000);
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
        expect(shareIn(store)!.pending).toBeNull();
    });
});
