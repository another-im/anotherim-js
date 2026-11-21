// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { drafts } from '../src/state/drafts.js';
import { droppedFiles, installDropGuard, nameOf, readDropped, shellTakesDrops, typeOf, useDropRaise, useShellDrops, type DropShell, type ShellDrop } from '../src/state/file-drop.js';
import { Store, uploadError } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/overlays.js';
import type { AimChatView } from '../src/views/chat-view.js';
import { WAIT } from './timing.js';

/*
 * A file dropped on the window (the user, 2026-10-16, a PDF from the GNOME
 * desktop on the Flatpak: "the another.im window disappears and there is a
 * 'Error opening file /home/ann/Desktop/toenx.pdf: No such file or
 * directory'"). WebKitGTK gives the page no dropped file's contents any
 * more, only the address, and a drop nothing took was loaded in the window.
 *
 * - The page refuses any drag it left alone, so the webview never loads a
 *   dropped link or file; a text field keeps its own drop.
 * - On Linux the shell takes the drop and names the paths; the chat view
 *   reads them through the shell into the open chat's draft, typed by
 *   their extension, with the same outline while they are over it; with no
 *   chat open nothing is read.
 */

const PAVEL = 'pavel@another.im';

/** A shell that takes drops, driven by the test. */
function fakeShell(files: Record<string, Uint8Array>) {
    let say: (d: ShellDrop) => void = () => undefined;
    const read = vi.fn(async (path: string) => {
        const bytes = files[path];
        if (!bytes) throw new Error(`${path}: No such file or directory`);
        return bytes;
    });
    const shell: DropShell = { onDrop: (fn) => void (say = fn), read };
    return { shell, read, say: (d: ShellDrop) => say(d) };
}

/** A drag event as WebKit dispatches one, carrying `types`. */
function dragEvent(type: 'dragover' | 'drop', types: string[]) {
    const e = new Event(type, { bubbles: true, cancelable: true, composed: true });
    const dataTransfer = { types, files: [], dropEffect: 'copy' };
    Object.defineProperty(e, 'dataTransfer', { value: dataTransfer });
    return { e, dataTransfer };
}

async function until(done: () => boolean, ms = WAIT.timeout): Promise<void> {
    const deadline = Date.now() + ms;
    while (!done()) {
        if (Date.now() > deadline) throw new Error('it never settled');
        await new Promise((r) => setTimeout(r, 5));
    }
}

afterEach(() => {
    useShellDrops(null);
    useDropRaise(null);
    document.body.innerHTML = '';
});

describe('a dropped path', () => {
    it('is named by its last part and typed by its extension', () => {
        expect(nameOf('/home/ann/Desktop/toenx.pdf')).toBe('toenx.pdf');
        expect(nameOf('/run/user/1000/doc/1a2b3c/Holiday Photo.JPG')).toBe('Holiday Photo.JPG');
        expect(typeOf('toenx.pdf')).toBe('application/pdf');
        expect(typeOf('Holiday Photo.JPG')).toBe('image/jpeg');
        expect(typeOf('clip.webm')).toBe('video/webm');
        // Judged by the last extension; an unknown one, none or a dot file untyped.
        expect(typeOf('invoice.pdf.exe')).toBe('');
        expect(typeOf('README')).toBe('');
        expect(typeOf('.png')).toBe('');
        // Never a type a tab would run as a page.
        expect(typeOf('drawing.svg')).toBe('');
        expect(typeOf('page.html')).toBe('');
    });

    it('is read through the shell, and one that cannot be is named apart', async () => {
        const { shell } = fakeShell({ '/run/user/1000/doc/x/toenx.pdf': new Uint8Array([0x25, 0x50, 0x44, 0x46]) });
        const { files, failed } = await readDropped(shell, ['/run/user/1000/doc/x/toenx.pdf', '/home/ann/Desktop/gone.png']);
        expect(files.map((f) => [f.name, f.type, f.size])).toEqual([['toenx.pdf', 'application/pdf', 4]]);
        expect(new Uint8Array(await files[0]!.arrayBuffer())).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46]));
        expect(failed).toEqual(['gone.png']);
    });

    it("is the shell's to take on WebKitGTK alone", () => {
        expect(shellTakesDrops('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(true);
        expect(shellTakesDrops('Mozilla/5.0 (X11; FreeBSD amd64) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(true);
        expect(shellTakesDrops('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe(false);
        expect(shellTakesDrops('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0')).toBe(false);
        expect(shellTakesDrops('Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36')).toBe(false);
    });
});

describe('the drop guard', () => {
    it('refuses a drag of a file or a link nothing on the page took, so the webview never loads it', () => {
        const off = installDropGuard(document);
        const list = document.createElement('div');
        document.body.append(list);
        for (const types of [['text/uri-list'], ['Files'], ['text/plain']]) {
            const over = dragEvent('dragover', types);
            list.dispatchEvent(over.e);
            expect(over.e.defaultPrevented).toBe(true);
            expect(over.dataTransfer.dropEffect).toBe('none');
            const drop = dragEvent('drop', types);
            list.dispatchEvent(drop.e);
            expect(drop.e.defaultPrevented).toBe(true);
        }
        off();
        const after = dragEvent('drop', ['text/uri-list']);
        list.dispatchEvent(after.e);
        expect(after.e.defaultPrevented).toBe(false);
    });

    it("leaves a drag the page took as the page left it, and a text field's own drop alone", () => {
        const off = installDropGuard(document);
        const chat = document.createElement('div');
        chat.addEventListener('dragover', (e) => {
            e.preventDefault();
            (e as DragEvent).dataTransfer!.dropEffect = 'copy';
        });
        document.body.append(chat);
        const taken = dragEvent('dragover', ['Files']);
        chat.dispatchEvent(taken.e);
        expect(taken.dataTransfer.dropEffect).toBe('copy');

        // A field inside a component's shadow root, as the composer's is.
        const host = document.createElement('div');
        const field = document.createElement('textarea');
        host.attachShadow({ mode: 'open' }).append(field);
        document.body.append(host);
        for (const type of ['dragover', 'drop'] as const) {
            const { e } = dragEvent(type, ['text/plain']);
            field.dispatchEvent(e);
            expect(e.defaultPrevented).toBe(false);
        }
        off();
    });

    it('lets a drag of files drop anywhere where the shell takes drops, for the shell to catch', () => {
        useShellDrops(fakeShell({}).shell);
        const off = installDropGuard(document);
        const list = document.createElement('div');
        document.body.append(list);
        const files = dragEvent('dragover', ['text/uri-list']);
        list.dispatchEvent(files.e);
        expect(files.e.defaultPrevented).toBe(true);
        expect(files.dataTransfer.dropEffect).toBe('copy');
        // Text is still nothing to drop there.
        const text = dragEvent('dragover', ['text/plain']);
        list.dispatchEvent(text.e);
        expect(text.dataTransfer.dropEffect).toBe('none');
        // And a drop that reaches the page anyway loads nothing.
        const drop = dragEvent('drop', ['text/uri-list']);
        list.dispatchEvent(drop.e);
        expect(drop.e.defaultPrevented).toBe(true);
        off();
    });
});

describe('a drop the shell took', () => {
    async function boot(open: boolean) {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        if (open) await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = store.state.activeAccount;
        view.chat = store.state.chats.find((c) => c.jid === store.state.openChat) ?? null;
        view.messages = store.state.messages;
        document.body.appendChild(view);
        await view.updateComplete;
        const tray = () => drafts(store).get(store.state.activeAccount, PAVEL).tray;
        return { backend, store, view, tray };
    }

    it("goes into the open chat's draft, read through the shell, with the outline while it is over the window", async () => {
        const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
        const fake = fakeShell({ '/run/user/1000/doc/a1/toenx.pdf': pdf, '/run/user/1000/doc/b2/shot.png': png });
        useShellDrops(fake.shell);
        const page = await boot(true);

        fake.say({ stage: 'enter' });
        expect(page.view.hasAttribute('dragging')).toBe(true);
        fake.say({ stage: 'leave' });
        expect(page.view.hasAttribute('dragging')).toBe(false);

        fake.say({ stage: 'enter' });
        fake.say({ stage: 'drop', paths: ['/run/user/1000/doc/a1/toenx.pdf', '/run/user/1000/doc/b2/shot.png'] });
        expect(page.view.hasAttribute('dragging')).toBe(false);
        await until(() => page.tray().length === 2);
        expect(page.tray().map((f) => [f.name, f.mime, f.size])).toEqual([
            ['toenx.pdf', 'application/pdf', 5],
            ['shot.png', 'image/png', 4],
        ]);
        expect(new Uint8Array(await page.tray()[0]!.file.arrayBuffer())).toEqual(pdf);
        expect(fake.read.mock.calls.map((c) => c[0])).toEqual(['/run/user/1000/doc/a1/toenx.pdf', '/run/user/1000/doc/b2/shot.png']);
        await page.backend.stop();
    });

    it('takes the outline down when the pointer moves with no leave reported, the drag over before it', async () => {
        const fake = fakeShell({});
        useShellDrops(fake.shell);
        const page = await boot(true);
        fake.say({ stage: 'enter' });
        expect(page.view.hasAttribute('dragging')).toBe(true);
        page.view.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
        expect(page.view.hasAttribute('dragging')).toBe(false);
        await page.backend.stop();
    });

    it('says which file could not be read, and attaches the rest', async () => {
        const fake = fakeShell({ '/run/user/1000/doc/a1/notes.txt': new Uint8Array([0x68, 0x69]) });
        useShellDrops(fake.shell);
        const page = await boot(true);
        fake.say({ stage: 'drop', paths: ['/home/ann/Desktop/toenx.pdf', '/run/user/1000/doc/a1/notes.txt'] });
        await until(() => page.tray().length === 1);
        expect(page.tray()[0]!.name).toBe('notes.txt');
        await until(() => page.store.ui.state.toast !== '');
        expect(page.store.ui.state.toast).toContain('toenx.pdf');
        await page.backend.stop();
    });

    it('with no chat open reads nothing and attaches nothing', async () => {
        const fake = fakeShell({ '/run/user/1000/doc/a1/toenx.pdf': new Uint8Array([1]) });
        useShellDrops(fake.shell);
        const page = await boot(false);
        expect(page.view.chat).toBeNull();
        fake.say({ stage: 'enter' });
        expect(page.view.hasAttribute('dragging')).toBe(false);
        fake.say({ stage: 'drop', paths: ['/run/user/1000/doc/a1/toenx.pdf'] });
        await new Promise((r) => setTimeout(r, 20));
        expect(fake.read).not.toHaveBeenCalled();
        expect(page.tray()).toEqual([]);
        await page.backend.stop();
    });
});

/** A drop's DataTransfer as WebView2 and WebKit give one: files, and an entry per file telling a folder (#114). */
function folderTransfer(entries: { name: string; dir: boolean }[]) {
    const files = entries.map((e) => new File(e.dir ? [] : ['bytes'], e.name));
    const items = entries.map((e) => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: e.dir, isFile: !e.dir }) }));
    return { types: ['Files'], files, items, dropEffect: 'copy' } as unknown as DataTransfer;
}

describe('a folder dropped (#114)', () => {
    it('is told from the files by the drop entries, and every file taken where there are none', () => {
        const got = droppedFiles(folderTransfer([{ name: 'Photos', dir: true }, { name: 'a.pdf', dir: false }]));
        expect(got.files.map((f) => f.name)).toEqual(['a.pdf']);
        expect(got.folders).toBe(1);
        const plain = droppedFiles({ files: [new File(['x'], 'b.txt')] } as unknown as DataTransfer);
        expect(plain).toEqual({ files: [expect.any(File)], folders: 0 });
        expect(droppedFiles(null)).toEqual({ files: [], folders: 0 });
    });

    async function boot() {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = store.state.activeAccount;
        view.chat = store.state.chats.find((c) => c.jid === store.state.openChat) ?? null;
        view.messages = store.state.messages;
        document.body.appendChild(view);
        await view.updateComplete;
        const tray = () => drafts(store).get(store.state.activeAccount, PAVEL).tray;
        return { backend, store, view, tray };
    }

    function dropOn(el: Element, transfer: DataTransfer) {
        const e = new Event('drop', { bubbles: true, cancelable: true, composed: true });
        Object.defineProperty(e, 'dataTransfer', { value: transfer });
        el.dispatchEvent(e);
        return e;
    }

    it('on the chat is refused at once with a word, never queued, and the files beside it go into the draft', async () => {
        const page = await boot();
        const alone = dropOn(page.view, folderTransfer([{ name: 'Photos', dir: true }]));
        expect(alone.defaultPrevented).toBe(true);
        expect(page.store.ui.state.toast).toBe("Folders can't be sent");
        expect(page.tray()).toEqual([]);
        expect(page.store.state.uploads).toEqual([]);
        dropOn(page.view, folderTransfer([{ name: 'Photos', dir: true }, { name: 'a.pdf', dir: false }]));
        await until(() => page.tray().length === 1);
        expect(page.tray()[0]!.name).toBe('a.pdf');
        await page.backend.stop();
    });

    it('on the composer is left to the chat, which refuses it', async () => {
        const page = await boot();
        const composer = page.view.renderRoot.querySelector('aim-composer')!;
        expect(composer).not.toBeNull();
        dropOn(composer, folderTransfer([{ name: 'Photos', dir: true }]));
        await new Promise((r) => setTimeout(r, 20));
        expect(page.store.ui.state.toast).toBe("Folders can't be sent");
        expect(page.tray()).toEqual([]);
        await page.backend.stop();
    });

    it('through the shell (Linux) is counted by it, refused with a word, and nothing read', async () => {
        const fake = fakeShell({});
        useShellDrops(fake.shell);
        const page = await boot();
        fake.say({ stage: 'drop', paths: [], folders: 1 });
        expect(page.store.ui.state.toast).toBe("Folders can't be sent");
        await new Promise((r) => setTimeout(r, 20));
        expect(fake.read).not.toHaveBeenCalled();
        expect(page.tray()).toEqual([]);
        await page.backend.stop();
    });

    it('that got as far as an upload names the file, not the engine', () => {
        const file = new File([], 'Photos');
        const engine = new DOMException('A requested file or directory could not be found at the time an operation was processed.', 'NotFoundError');
        expect(uploadError(engine, file)).toBe('Could not read Photos');
        expect(uploadError(new DOMException('x', 'NotReadableError'), file)).toBe('Could not read Photos');
        expect(uploadError(new Error('server said no'), file)).toBe('server said no');
    });
});

/*
 * #132: "When a file is dragged into a chat from a window on top, the file
 * is added, but the app stays in the background." A drop that puts files in
 * the draft asks the shell to bring the window forward and puts the caret
 * in the message field; one that adds nothing asks nothing.
 */
describe('a drop that adds files (#132)', () => {
    async function boot(jid: string | null = PAVEL) {
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        if (jid) await store.openChat(jid);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = store.state.activeAccount;
        view.chat = store.state.chats.find((c) => c.jid === store.state.openChat) ?? null;
        view.messages = store.state.messages;
        document.body.appendChild(view);
        await view.updateComplete;
        const composer = view.renderRoot.querySelector('aim-composer') as HTMLElement | null;
        const focused = composer ? vi.spyOn(composer, 'focus') : null;
        const raise = vi.fn();
        useDropRaise(raise);
        const tray = () => drafts(store).get(store.state.activeAccount, PAVEL).tray;
        return { backend, store, view, composer, focused, raise, tray };
    }

    function dropOn(el: Element, files: File[]) {
        const e = new Event('drop', { bubbles: true, cancelable: true, composed: true });
        Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files, items: [], dropEffect: 'copy' } });
        el.dispatchEvent(e);
        return e;
    }

    it('on the chat brings the window forward and puts the caret in the field', async () => {
        const page = await boot();
        dropOn(page.view, [new File(['x'], 'a.pdf')]);
        await until(() => page.tray().length === 1);
        expect(page.raise).toHaveBeenCalledTimes(1);
        await until(() => page.focused!.mock.calls.length > 0);
        await page.backend.stop();
    });

    it('on the composer does the same', async () => {
        const page = await boot();
        dropOn(page.composer!, [new File(['x'], 'a.pdf')]);
        await until(() => page.tray().length === 1);
        expect(page.raise).toHaveBeenCalledTimes(1);
        await until(() => page.focused!.mock.calls.length > 0);
        await page.backend.stop();
    });

    it('through the shell (Linux) asks at the drop and focuses the field once the files are in', async () => {
        const fake = fakeShell({ '/run/user/1000/doc/a1/toenx.pdf': new Uint8Array([1, 2]) });
        useShellDrops(fake.shell);
        const page = await boot();
        fake.say({ stage: 'drop', paths: ['/run/user/1000/doc/a1/toenx.pdf'] });
        expect(page.raise).toHaveBeenCalledTimes(1);
        await until(() => page.tray().length === 1);
        await until(() => page.focused!.mock.calls.length > 0);
        await page.backend.stop();
    });

    it('asks nothing for a drop that adds nothing: folders alone, or no chat open', async () => {
        const fake = fakeShell({});
        useShellDrops(fake.shell);
        const page = await boot();
        fake.say({ stage: 'drop', paths: [], folders: 1 });
        dropOn(page.view, []);
        await new Promise((r) => setTimeout(r, 20));
        expect(page.raise).not.toHaveBeenCalled();
        await page.backend.stop();
        document.body.innerHTML = '';
        const none = await boot(null);
        fake.say({ stage: 'drop', paths: ['/run/user/1000/doc/a1/toenx.pdf'] });
        await new Promise((r) => setTimeout(r, 20));
        expect(none.raise).not.toHaveBeenCalled();
        await none.backend.stop();
    });
});
