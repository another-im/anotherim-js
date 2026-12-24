// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { blocking } from '../src/state/blocking.js';
import { drafts } from '../src/state/drafts.js';
import { heldOf } from '../src/state/held-file.js';
import { installShareIn, parseShare, sharedFile, shareIn, shareTarget, shareText, type IncomingShare, type ShareShell } from '../src/state/share-in.js';
import { Store } from '../src/state/store.js';
import '../src/views/chat-picker.js';
import { sheetRenderer } from '../src/views/sheets/registry.js';
import { render } from 'lit';
import { flush } from './fake-transport.js';
import { WAIT, waitUntil } from './timing.js';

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

/**
 * The shell's half: one share waiting (or none), handed out at every ask
 * until the page settles it, as ShareInbox.waiting; it never hands the page
 * a file's bytes.
 */
function fakeShell(waiting: IncomingShare | null) {
    let held = waiting ? JSON.stringify(waiting) : '';
    const settle = (id: string) => {
        if (held && (JSON.parse(held) as { id: string }).id === id) held = '';
    };
    const shell = {
        takeShare: vi.fn(() => held),
        shareTaken: vi.fn(settle),
        shareDiscard: vi.fn(settle),
        /** The shell has another share and says so (its JSON: pictures as `{src, width, height}`). */
        offer(s: IncomingShare | Record<string, unknown>) {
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

    it("reads the shell's pictures and a video's length, and only a picture's data: URL", () => {
        const preview = { src: 'data:image/webp;base64,UFJF', width: 320, height: 240 };
        const thumb = { src: 'data:image/webp;base64,VEhV', width: 160, height: 120 };
        const s = parseShare(
            JSON.stringify({
                id: 'v',
                files: [
                    { path: '/c/incoming/v/0', name: 'clip.mp4', mime: 'video/mp4', size: 300e6, preview, thumb, duration: 61000 },
                    { path: '/c/incoming/v/1', name: 'x.jpg', mime: 'image/jpeg', size: 1, preview: { src: 'https://evil/x.png' }, thumb: 'no', duration: -1 },
                ],
            }),
        )!;
        expect(s.files[0]).toEqual({
            path: '/c/incoming/v/0',
            name: 'clip.mp4',
            mime: 'video/mp4',
            size: 300e6,
            preview: { dataUrl: preview.src, width: 320, height: 240 },
            thumb: { dataUrl: thumb.src, width: 160, height: 120 },
            duration: 61000,
        });
        expect(s.files[1]).toEqual({ path: '/c/incoming/v/1', name: 'x.jpg', mime: 'image/jpeg', size: 1 });
    });

    it('holds each file as a stand-in under its name, typed by its extension where the sender gave none, its bytes left with the shell', async () => {
        const [photoIn, notesIn] = aShare().files;
        const photo = sharedFile('s1', { ...photoIn!, thumb: { dataUrl: 'data:image/webp;base64,AA', width: 160, height: 90 } });
        expect(photo.name).toBe('Фото пляжа 🌊.jpg');
        expect(photo.type).toBe('image/jpeg');
        expect(photo.size).toBe(PHOTO.length);
        expect((await photo.arrayBuffer()).byteLength).toBe(0);
        expect(heldOf(photo)).toMatchObject({ path: '/cache/incoming/s1/0', share: 's1', size: PHOTO.length, durationMs: 0, thumb: { width: 160 } });
        const notes = sharedFile('s1', notesIn!);
        expect(notes.type).toBe('text/plain');
        expect(notes.size).toBe(NOTES.length);
        expect(heldOf(new File(['x'], 'own.txt'))).toBeUndefined();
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
        const [Bob, bob] = ['Bob', 'bob'].map((nick) => ({ jid: `lobby@rooms.example.net/${nick}`, groupchat: false, acc: ACC }) as never);
        expect(shareTarget({ acc: ACC, jid: 'lobby@rooms.example.net/bob' }, [Bob!, bob!], ACC, [ACC])).toBe(bob);
        // Not in a list that has come: the picker; no list yet: wait; no such account: the picker.
        expect(shareTarget({ acc: ACC, jid: 'gone@x' }, [pavel], ACC, [ACC])).toBeNull();
        expect(shareTarget({ acc: ACC, jid: PAVEL }, [], ACC, [ACC])).toBeUndefined();
        expect(shareTarget({ acc: 'old@x', jid: PAVEL }, [pavel], ACC, [ACC])).toBeNull();
        expect(shareTarget({}, [pavel], ACC, [ACC])).toBeNull();
    });

    it("opens that chat with the files in its tray and the words in its field, no picker, nothing sent (the owner's 2026-12-17)", async () => {
        const store = await aStore([ACC]);
        const send = vi.spyOn(store, 'send');
        const sendFile = vi.spyOn(store, 'sendFile');
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ acc: ACC, jid: PAVEL }));
        await vi.waitFor(() => expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(2), WAIT);
        expect(sheets(store)).toEqual([]);
        expect(store.state.openChat).toBe(PAVEL);
        const d = drafts(store).get(ACC, PAVEL);
        expect(d.tray.map((f) => f.name)).toEqual(['Фото пляжа 🌊.jpg', 'notes.txt']);
        expect(d.text).toBe('The beach\nhttps://example.org/beach');
        expect(send).not.toHaveBeenCalled();
        expect(sendFile).not.toHaveBeenCalled();
        expect(shell.shareTaken).toHaveBeenCalledWith('s1');
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        expect(shareIn(store)!.pending).toBeNull();
    });

    it('stays with its account when another came to the front while the chat opened', async () => {
        const WORK = 'ann@work.example';
        const store = await aStore([ACC, WORK]);
        let opened = () => {};
        vi.spyOn(store, 'openChat').mockImplementation(() => new Promise<void>((done) => (opened = done)));
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ acc: ACC, jid: PAVEL }));
        await vi.waitFor(() => expect(store.openChat).toHaveBeenCalled(), WAIT);
        vi.spyOn(store, 'state', 'get').mockReturnValue({ ...store.state, activeAccount: WORK });
        opened();
        await vi.waitFor(() => expect(shell.shareTaken).toHaveBeenCalledWith('s1'), WAIT);
        expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(2);
        expect(drafts(store).get(WORK, PAVEL).tray).toHaveLength(0);
    });

    it('over Settings too: every sheet closes and the chat shows', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        store.ui.open('preferences', { section: 'advanced' });
        shell.offer(aShare({ acc: ACC, jid: PAVEL }));
        await vi.waitFor(() => expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(2), WAIT);
        expect(sheets(store)).toEqual([]);
        expect(store.state.openChat).toBe(PAVEL);
    });

    it("goes on the shortcut's account, not the one showing", async () => {
        const store = await aStore([ACC, BOB], false);
        vi.mocked(store.api.chatList).mockImplementation(async (acc: string) => CHATS.map((c) => ({ ...c, acc })));
        await store.begin();
        expect(store.state.activeAccount).toBe(ACC);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ acc: BOB, jid: PAVEL }));
        await vi.waitFor(() => expect(drafts(store).get(BOB, PAVEL).tray).toHaveLength(2), WAIT);
        expect(sheets(store)).toEqual([]);
        expect(store.state.activeAccount).toBe(BOB);
        expect(store.state.openChat).toBe(PAVEL);
        expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(0);
    });

    it('asks with the picker when the chat is blocked', async () => {
        const store = await aStore([ACC]);
        vi.spyOn(blocking(store), 'isBlocked').mockImplementation((acc, jid) => acc === ACC && jid === PAVEL);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ acc: ACC, jid: PAVEL }));
        expect(sheets(store)).toEqual(['share-to']);
        expect(store.ui.state.sheets[0]!.props).toEqual({ id: 's1' });
        expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(0);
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
        // Held in the tray, so the shell keeps its copies; the sheet is closed and the share used.
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        expect(sheets(store)).toEqual([]);
        expect(shareIn(store)!.pending).toBeNull();
        // Both taken out of the tray: then they go.
        drafts(store).unattach(ACC, PAVEL, d.tray[0]!.id);
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        drafts(store).unattach(ACC, PAVEL, drafts(store).get(ACC, PAVEL).tray[0]!.id);
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
    });

    it('a words-only share leaves nothing with the shell once picked', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare({ files: [] }));
        await shareIn(store)!.pick('s1', ACC, PAVEL);
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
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

describe("a share that comes in over Settings (the owner's 2026-12-17: Send of the day's log, to another.im itself)", () => {
    it('the chat picked shows: Settings closes, the chat opens with the file in its tray, nothing sent', async () => {
        const store = await aStore([ACC]);
        const send = vi.spyOn(store, 'sendFile');
        const shell = fakeShell(null);
        installShareIn(store, shell);
        // Settings › Advanced › the day's log › Send: the shell's share sheet, another.im picked, the share back in this page.
        store.ui.open('preferences', { section: 'advanced' });
        shell.offer(aShare({ text: '', subject: '', files: [{ path: '/cache/incoming/s1/0', name: 'another-2026-12-17.log', mime: 'text/plain', size: 5 }] }));
        expect(sheets(store)).toEqual(['preferences', 'share-to']);
        const { row, action } = await drawPicker(store);
        row(PAVEL).click();
        await flush();
        action().click();
        await vi.waitFor(() => expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(1), WAIT);
        expect(store.state.openChat).toBe(PAVEL);
        expect(sheets(store)).toEqual([]);
        expect(drafts(store).get(ACC, PAVEL).tray[0]!.name).toBe('another-2026-12-17.log');
        expect(send).not.toHaveBeenCalled();
        expect(shell.shareTaken).toHaveBeenCalledWith('s1');
        expect(shell.shareDiscard).not.toHaveBeenCalled();
    });

    it("the page's own share (Send where there is no share sheet) goes the same way", async () => {
        const store = await aStore([ACC]);
        store.ui.open('preferences', { section: 'advanced' });
        const log = new File(['hello'], 'another-2026-12-17.log', { type: 'text/plain' });
        store.ui.open('share-to', { files: [log] });
        const { row, action } = await drawPicker(store);
        row(PAVEL).click();
        await flush();
        action().click();
        await vi.waitFor(() => expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(1), WAIT);
        expect(store.state.openChat).toBe(PAVEL);
        expect(sheets(store)).toEqual([]);
    });
});

describe('a share that starts the app', () => {
    it('waits for the accounts before the picker comes up', async () => {
        const store = await aStore([ACC], false);
        const shell = fakeShell(aShare());
        installShareIn(store, shell);
        // Taken at once, but offered only once the store knows its accounts.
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

describe('a page that reloads before the share is settled (the user, 2026-11-06: "it just opens")', () => {
    it('finds the share again: the shell hands it out until a chat took it', async () => {
        const shell = fakeShell(aShare());
        // The first page took it, then the phone's lock reloaded it before the accounts were known.
        const before = await aStore([ACC], false);
        installShareIn(before, shell);
        expect(shareIn(before)!.pending?.id).toBe('s1');
        // The reloaded page.
        const store = await aStore([ACC], false);
        installShareIn(store, shell);
        expect(shareIn(store)!.pending?.id).toBe('s1');
        await store.begin();
        expect(sheets(store)).toEqual(['share-to']);
        await shareIn(store)!.pick('s1', ACC, PAVEL);
        expect(shell.shareTaken).toHaveBeenCalledWith('s1');
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        expect(drafts(store).get(ACC, PAVEL).tray).toHaveLength(2);
        // Settled: no page is offered it again.
        const later = await aStore([ACC]);
        installShareIn(later, shell);
        expect(shareIn(later)!.pending).toBeNull();
        expect(sheets(later)).toEqual([]);
    });

    it('offers a share once per page however often the shell announces it', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare());
        const first = store.ui.state.sheets[0]!.id;
        androidCallbacks().__anotherShare?.();
        expect(store.ui.state.sheets.map((s) => s.id)).toEqual([first]);
        // Picked, and the shell has not heard yet: not offered again.
        const pick = shareIn(store)!.pick('s1', ACC, PAVEL);
        androidCallbacks().__anotherShare?.();
        await pick;
        expect(shareIn(store)!.pending).toBeNull();
        // Cancelled likewise.
        shell.offer(aShare({ id: 's2' }));
        shareIn(store)!.cancel('s2');
        expect(shell.shareDiscard).toHaveBeenCalledWith('s2');
        androidCallbacks().__anotherShare?.();
        expect(shareIn(store)!.pending).toBeNull();
    });

    it('keeps the share while its picker is drawn over by the gate, and drops it once the sheet is closed', async () => {
        const store = await aStore([ACC]);
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer(aShare());
        const { host } = await drawPicker(store);
        // The picker taken out of the page with its sheet still open (the storage gate drawn instead).
        render(null, host);
        await flush();
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        expect(shareIn(store)!.pending?.id).toBe('s1');
        // Drawn again, then closed for good.
        render(sheetRenderer('share-to')!(store.ui.state.sheets[0]!.props, { store, close: () => store.ui.close(), id: 0 }), host);
        await flush();
        store.ui.close();
        render(null, host);
        await flush();
        expect(shell.shareDiscard).toHaveBeenCalledWith('s1');
        expect(shareIn(store)!.pending).toBeNull();
    });
});

describe('a shared file sent (the shell audit of 2026-11-02, android-8)', () => {
    async function hostStore() {
        const transport = new MockTransport({ autoScript: false, accounts: [ACC], hostUploads: true });
        const adopt = vi.fn(async (_path: string, name: string) => `/outbox/adopted-${name}`);
        transport.files.adopt = adopt;
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        vi.spyOn(store.api, 'chatList').mockResolvedValue(CHATS.map((c) => ({ ...c, acc: ACC })));
        vi.spyOn(store.api, 'rosterGet').mockResolvedValue([]);
        await store.begin();
        return { store, adopt };
    }

    const video = {
        path: '/cache/incoming/v1/0',
        name: 'clip.mp4',
        mime: 'video/mp4',
        // Under the mock server's 100 MB (a bigger one is refused at once, upload-progress.test.ts).
        size: 30 * 1024 * 1024,
        // As the shell's JSON has them.
        preview: { src: 'data:image/webp;base64,UFJF', width: 320, height: 180 },
        thumb: { src: 'data:image/webp;base64,VEhV', width: 160, height: 90 },
        duration: 61000,
    };

    it('goes by path: the shell moves it to the backend, the thumbnail and length are the shell’s, no byte is read', async () => {
        const { store, adopt } = await hostStore();
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer({ id: 'v1', text: '', subject: '', files: [video], skipped: 0 });
        await shareIn(store)!.pick('v1', ACC, PAVEL);
        const file = drafts(store).get(ACC, PAVEL).tray[0]!.file;
        const read = vi.spyOn(file, 'arrayBuffer');
        const sent = vi.spyOn(store.api, 'messageSendFile');
        drafts(store).send(ACC, PAVEL);
        await waitUntil(() => sent.mock.calls.length > 0);
        expect(adopt).toHaveBeenCalledWith('/cache/incoming/v1/0', 'clip.mp4');
        expect(sent.mock.calls[0]![2]).toMatchObject({
            path: '/outbox/adopted-clip.mp4',
            name: 'clip.mp4',
            size: 30 * 1024 * 1024,
            mime: 'video/mp4',
            thumb: video.thumb.src,
            thumbWidth: 160,
            thumbHeight: 90,
            duration: 61000,
        });
        expect(read).not.toHaveBeenCalled();
        // Moved out, so what is left of the share goes.
        await waitUntil(() => shell.shareDiscard.mock.calls.length > 0);
        expect(shell.shareDiscard).toHaveBeenCalledWith('v1');
        expect(heldOf(file)!.adopted).toBe('/outbox/adopted-clip.mp4');
    });

    it("draws a shared picture's pending row from the shell's picture", async () => {
        const { store } = await hostStore();
        const shell = fakeShell(null);
        installShareIn(store, shell);
        const photo = { path: '/cache/incoming/p1/0', name: 'beach.jpg', mime: 'image/jpeg', size: 9e6, preview: video.preview, thumb: video.thumb };
        shell.offer({ id: 'p1', text: '', subject: '', files: [photo], skipped: 0 });
        await shareIn(store)!.pick('p1', ACC, PAVEL);
        expect(drafts(store).get(ACC, PAVEL).tray[0]!.preview).toBe(video.preview.src);
        drafts(store).send(ACC, PAVEL);
        expect(store.state.uploads[0]).toMatchObject({ name: 'beach.jpg', size: 9e6, preview: video.preview.src, width: 320, height: 180 });
    });

    it('a failed move keeps the row with its error, and the shell keeps the file for a Retry while it is on its way', async () => {
        const { store, adopt } = await hostStore();
        // Refused twice: when it lands in the tray and goes up at once
        // (state/staging.ts), and again at Send, which tries a failed one anew.
        adopt.mockRejectedValueOnce(new Error('not a shared file')).mockRejectedValueOnce(new Error('not a shared file'));
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer({ id: 'v1', text: '', subject: '', files: [video], skipped: 0 });
        await shareIn(store)!.pick('v1', ACC, PAVEL);
        drafts(store).send(ACC, PAVEL);
        await waitUntil(() => !!store.state.uploads[0]?.error);
        expect(store.state.uploads[0]!.error).toContain('not a shared file');
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        const sent = vi.spyOn(store.api, 'messageSendFile');
        store.retryUpload(store.state.uploads[0]!.id);
        await waitUntil(() => sent.mock.calls.length > 0);
        expect(adopt).toHaveBeenCalledTimes(3);
        await waitUntil(() => shell.shareDiscard.mock.calls.length > 0);
    });

    it('a failed one cancelled lets the shell remove it', async () => {
        const { store, adopt } = await hostStore();
        // In the tray's early upload and again at Send (state/staging.ts).
        adopt.mockRejectedValueOnce(new Error('disk full')).mockRejectedValueOnce(new Error('disk full'));
        const shell = fakeShell(null);
        installShareIn(store, shell);
        shell.offer({ id: 'v1', text: '', subject: '', files: [video], skipped: 0 });
        await shareIn(store)!.pick('v1', ACC, PAVEL);
        drafts(store).send(ACC, PAVEL);
        await waitUntil(() => !!store.state.uploads[0]?.error);
        expect(shell.shareDiscard).not.toHaveBeenCalled();
        store.cancelUpload(store.state.uploads[0]!.id);
        expect(shell.shareDiscard).toHaveBeenCalledWith('v1');
    });
});
