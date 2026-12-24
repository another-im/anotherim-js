// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { CHATS, HISTORY } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { androidCallbacks } from '../src/state/android-shell.js';
import { drafts } from '../src/state/drafts.js';
import { heldFile, heldOf } from '../src/state/held-file.js';
import { KEEP_MAX, installPictureEdit, pictureEdit } from '../src/state/picture-edit.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { installShareIn } from '../src/state/share-in.js';
import { Store } from '../src/state/store.js';
import { threads } from '../src/state/threads.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import { fakeAndroidShell } from './android-shell-fake.js';
import { waitUntil } from './timing.js';

/*
 * Edit on a picture of the tray (forge #275): the phone's own editor
 * through the Android shell, the edited picture in the tile's place; a
 * page that reloaded meanwhile gets the tray back as a share.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

const pic = (name: string, type = 'image/jpeg') => new File([new Uint8Array([1, 2, 3])], name, { type });

/** An animated WebP's header: VP8X with the animation flag. */
const WEBP = (moves: boolean) => {
    const b = new Uint8Array(32);
    b.set(new TextEncoder().encode('RIFF'), 0);
    b.set(new TextEncoder().encode('WEBPVP8X'), 8);
    b[20] = moves ? 2 : 0;
    return new File([b], moves ? 'moves.webp' : 'still.webp', { type: 'image/webp' });
};

function aShell() {
    let n = 0;
    const answers = new Map<string, string>();
    const shell = fakeAndroidShell({
        fileBegin: vi.fn((name: string) => `h-${name}`),
        fileAppend: vi.fn(() => ''),
        fileAbort: vi.fn(),
        takeShare: vi.fn(() => ''),
        shareTaken: vi.fn(),
        shareDiscard: vi.fn(),
        canEditPicture: vi.fn((mime: string) => mime !== 'image/bmp'),
        editPicture: vi.fn((_json: string) => `edit:e${++n}`),
        takeEdited: vi.fn((id: string) => answers.get(id) ?? ''),
        pictureEditsLeft: vi.fn(),
    });
    return {
        shell,
        /** What the page handed over last. */
        sent: () => JSON.parse(shell.editPicture.mock.lastCall![0]) as { acc: string; jid: string; at: number; files: Array<Record<string, string>> },
        back(id: string, result: string, name = 'cut.png') {
            answers.set(id, JSON.stringify({ result, ...(result === 'edited' ? { file: { path: `/cache/incoming/${id}/9`, name, mime: 'image/png', size: 7, preview: { src: 'data:image/webp;base64,AA==', width: 4, height: 3 } } } : {}) }));
            androidCallbacks().__anotherEdited?.(id);
        },
    };
}

async function aStore() {
    const backend = new Backend(new MockTransport({ autoScript: false, accounts: [ACC] }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    vi.spyOn(store.api, 'chatList').mockResolvedValue(CHATS.map((c) => ({ ...c, acc: ACC })));
    vi.spyOn(store.api, 'rosterGet').mockResolvedValue([]);
    await store.begin();
    vi.spyOn(store, 'stageFile').mockImplementation(() => undefined);
    return store;
}

async function anEditor() {
    const store = await aStore();
    const s = aShell();
    installPictureEdit(store, s.shell);
    const d = drafts(store);
    const tray = () => d.get(ACC, PAVEL).tray;
    const edit = (i: number) => pictureEdit(store)!.edit(ACC, PAVEL, tray(), tray()[i]!.id);
    return { store, ...s, d, tray, edit, names: () => tray().map((q) => q.name) };
}

afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    delete androidCallbacks().__anotherEdited;
});

describe("the tile's Edit button", () => {
    async function composer(set: Partial<AimComposer>) {
        const el = document.createElement('aim-composer') as AimComposer;
        Object.assign(el, set);
        document.body.appendChild(el);
        await el.updateComplete;
        return { el, buttons: () => [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.tray button.edit')] };
    }

    it('is on a still picture an app edits, and on no video, no GIF, nothing that moves', async () => {
        const e = await anEditor();
        e.d.attach(ACC, PAVEL, [
            pic('a.jpg'),
            pic('b.gif', 'image/gif'),
            pic('c.mp4', 'video/mp4'),
            pic('d.bmp', 'image/bmp'),
            pic('e.svg', 'image/svg+xml'),
            WEBP(true),
            WEBP(false),
            heldFile('shared.jpg', 'image/jpeg', { path: '/s/0', share: 's', size: 3, durationMs: 0 }),
            heldFile('shared.webp', 'image/webp', { path: '/s/1', share: 's', size: 3, durationMs: 0, animated: true }),
        ]);
        const { el, buttons } = await composer({ tray: e.tray(), pictures: pictureEdit(e.store) });
        await waitUntil(() => buttons().length === 3);
        expect(buttons().map((b) => b.title)).toEqual(['Edit a.jpg', 'Edit still.webp', 'Edit shared.jpg']);
        expect(buttons()[0]!.textContent!.trim()).toBe('Edit a.jpg');
        const asked = vi.fn();
        el.addEventListener('edit-tray', (ev) => asked((ev as CustomEvent).detail));
        buttons()[0]!.click();
        expect(asked).toHaveBeenCalledWith({ id: e.tray()[0]!.id });
    });

    it('goes when the editor was removed meanwhile, and is nowhere without the shell', async () => {
        const e = await anEditor();
        e.d.attach(ACC, PAVEL, [pic('a.jpg')]);
        const { buttons } = await composer({ tray: e.tray(), pictures: pictureEdit(e.store) });
        expect(buttons()).toHaveLength(1);
        e.shell.canEditPicture.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        await waitUntil(() => !buttons().length);
        document.body.replaceChildren();
        const web = await composer({ tray: e.tray(), pictures: pictureEdit(await aStore()) });
        expect(web.buttons()).toHaveLength(0);
    });

    it('is nowhere on an older shell', async () => {
        const store = await aStore();
        installPictureEdit(store, fakeAndroidShell());
        expect(pictureEdit(store)).toBeNull();
    });
});

describe('a picture out in the editor', () => {
    it("is given with its tray, and comes back in its tile's place, the words and the others as they were", async () => {
        const e = await anEditor();
        e.d.setText(ACC, PAVEL, 'look here');
        const held = heldFile('s.jpg', 'image/jpeg', { path: '/s/0', share: 's', size: 3, durationMs: 0, adopted: '/data/outbox/s.jpg' });
        e.d.attach(ACC, PAVEL, [pic('a.jpg'), pic('b.jpg'), held]);
        const [a, , c] = e.tray();
        await e.edit(1);
        expect(e.sent()).toEqual({
            acc: ACC,
            jid: PAVEL,
            at: 1,
            files: [
                { id: 'h-a.jpg', name: 'a.jpg', mime: 'image/jpeg' },
                { id: 'h-b.jpg', name: 'b.jpg', mime: 'image/jpeg' },
                { path: '/data/outbox/s.jpg', name: 's.jpg', mime: 'image/jpeg' },
            ],
        });
        expect(e.names()).toEqual(['a.jpg', 'b.jpg', 's.jpg']);
        e.back('e1', 'edited');
        expect(e.names()).toEqual(['a.jpg', 'cut.png', 's.jpg']);
        expect(e.tray()[0]).toBe(a);
        expect(e.tray()[2]).toBe(c);
        expect(heldOf(e.tray()[1]!.file)).toMatchObject({ path: '/cache/incoming/e1/9', share: 'e1', size: 7 });
        expect(e.tray()[1]!.preview).toBe('data:image/webp;base64,AA==');
        expect(e.store.stageFile).toHaveBeenLastCalledWith(ACC, PAVEL, e.tray()[1]!.id, e.tray()[1]!.file);
        expect(e.d.get(ACC, PAVEL).text).toBe('look here');
        // Still the shell's to give to the next page: this one may be reloaded any moment.
        expect(e.shell.shareTaken).not.toHaveBeenCalled();
        expect(e.shell.shareDiscard).not.toHaveBeenCalled();
    });

    it('stays as it was when nothing came back, with one line only where the editor said it was done', async () => {
        const e = await anEditor();
        const toast = vi.spyOn(e.store.ui, 'toast');
        e.d.attach(ACC, PAVEL, [pic('a.jpg')]);
        const [was] = e.tray();
        for (const [i, result, said] of [[1, 'same', 0], [2, 'none', 1], [3, 'failed', 2]] as const) {
            await e.edit(0);
            e.back(`e${i}`, result);
            expect(e.tray()).toEqual([was]);
            expect(toast).toHaveBeenCalledTimes(said);
        }
        expect(toast.mock.calls.map((c) => c[0])).toEqual(['The editor gave no picture back', 'The edited picture could not be read']);
    });

    it('is no more offered once sent, and its files go once the backend has it', async () => {
        const e = await anEditor();
        e.d.attach(ACC, PAVEL, [pic('a.jpg')]);
        await e.edit(0);
        e.back('e1', 'edited');
        const file = e.tray()[0]!.file;
        const holds = vi.spyOn(e.store, 'holdsUpload').mockImplementation((f) => f === file);
        vi.spyOn(e.store, 'sendFile').mockImplementation(() => undefined);
        e.d.send(ACC, PAVEL);
        expect(e.shell.shareTaken).toHaveBeenCalledWith('e1');
        expect(e.shell.shareDiscard).not.toHaveBeenCalled();
        heldOf(file)!.adopted = '/data/outbox/cut.png';
        e.d.setText(ACC, PAVEL, 'next');
        expect(e.shell.shareTaken).toHaveBeenCalledTimes(1);
        expect(e.shell.shareDiscard).toHaveBeenCalledWith('e1');
        expect(holds).toHaveBeenCalled();
    });

    it('back after its tile was taken out puts nothing in the tray', async () => {
        const e = await anEditor();
        e.d.attach(ACC, PAVEL, [pic('a.jpg'), pic('b.jpg')]);
        await e.edit(0);
        e.d.unattach(ACC, PAVEL, e.tray()[0]!.id);
        expect(e.shell.shareDiscard).toHaveBeenCalledWith('e1');
        e.back('e1', 'edited');
        expect(e.names()).toEqual(['b.jpg']);
    });

    it('goes from the shell with its account, for no later page to offer it elsewhere', async () => {
        const e = await anEditor();
        e.d.attach(ACC, PAVEL, [pic('a.jpg')]);
        await e.edit(0);
        e.back('e1', 'edited');
        expect(e.shell.shareDiscard).not.toHaveBeenCalled();
        await e.store.backend.request('account', 'remove', { acc: ACC });
        await waitUntil(() => e.shell.shareDiscard.mock.calls.length > 0);
        expect(e.shell.shareDiscard).toHaveBeenCalledWith('e1');
    });

    it("in a thread's tray, comes back there", async () => {
        const e = await anEditor();
        const MIRA = 'mira@example.org';
        e.store.settings.set(USE_THREADS, '1');
        await e.store.openChat(MIRA);
        const th = threads(e.store);
        th.openPane('oid-mallard', 'parent-1', HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!);
        th.attach([pic('a.jpg'), pic('b.jpg')]);
        await pictureEdit(e.store)!.edit(ACC, MIRA, th.tray, th.tray[0]!.id);
        e.back('e1', 'edited');
        expect(th.tray.map((q) => q.name)).toEqual(['cut.png', 'b.jpg']);
        expect(e.shell.shareDiscard).not.toHaveBeenCalled();
        th.unattach(th.tray[0]!.id);
        expect(e.shell.shareDiscard).toHaveBeenCalledWith('e1');
    });

    it('leaves a long video beside it with the page', async () => {
        const e = await anEditor();
        const clip = heldFile('long.mp4', 'video/mp4', { path: '/s/1', share: 's', size: KEEP_MAX + 1, durationMs: 0 });
        e.d.attach(ACC, PAVEL, [clip, pic('a.jpg'), pic('b.jpg')]);
        await e.edit(1);
        expect(e.sent().at).toBe(0);
        expect(e.sent().files.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg']);
        e.back('e1', 'edited');
        expect(e.names()).toEqual(['long.mp4', 'cut.png', 'b.jpg']);
    });

    it('that would not open says so and hands nothing over', async () => {
        const e = await anEditor();
        const toast = vi.spyOn(e.store.ui, 'toast');
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        e.d.attach(ACC, PAVEL, [pic('a.jpg')]);
        e.shell.editPicture.mockReturnValue('error:no-app');
        await e.edit(0);
        expect(toast).toHaveBeenCalledWith('The picture editor could not be opened', 4000);
        expect(e.shell.fileAbort).toHaveBeenCalledWith('h-a.jpg');
        expect(e.names()).toEqual(['a.jpg']);
    });

    it('comes to a page that loaded meanwhile in the chat it was in', async () => {
        const store = await aStore();
        const s = aShell();
        installShareIn(store, s.shell);
        installPictureEdit(store, s.shell);
        expect(s.shell.pictureEditsLeft).toHaveBeenCalledTimes(1);
        // Not this page's editor.
        s.back('e1', 'edited');
        expect(s.shell.takeEdited).not.toHaveBeenCalled();
        s.shell.takeShare.mockReturnValue(
            JSON.stringify({ id: 'e1', text: '', subject: '', skipped: 0, acc: ACC, jid: PAVEL, files: ['a.jpg', 'cut.png'].map((name, i) => ({ path: `/cache/incoming/e1/${i}`, name, mime: 'image/png', size: 3 })) }),
        );
        androidCallbacks().__anotherShare?.();
        await waitUntil(() => drafts(store).get(ACC, PAVEL).tray.length === 2);
        expect(store.state.openChat).toBe(PAVEL);
        expect(store.ui.state.sheets).toEqual([]);
    });
});
