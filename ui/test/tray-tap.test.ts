// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TackyApi } from '../src/protocol/api.js';
import type { Attachment, Transfer } from '../src/protocol/model.js';
import { Attachments, localUrl, ownLocalUrl } from '../src/state/attachments.js';
import { heldFile } from '../src/state/held-file.js';
import type { QueuedFile } from '../src/state/drafts.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import { openTapped, tapAim, tapTray, trayUrl } from '../src/views/file-tap.js';
import '../src/views/media-viewer.js';
import { type AimMediaViewer, type ViewerItem, viewerItem, viewerKind } from '../src/views/media-viewer.js';

/*
 * A file tapped in a composer's tray before Send opens as the same file
 * does in a message, received or sent (the owner, 0.10.0-rc5): a picture, a
 * video or a sound in the media viewer, the tray's an album in the tray's
 * order; a document or a .xdc the Open or Save… question (openOrSave, whose
 * .xdc is Add to apps or Save…). The tray's file is lent to the store under
 * a `local:` address and read there as any attachment: the viewer asks
 * openAttachment for it and offers Save, as for a received one. A file of
 * ours sent by path is read the same way before its url lands.
 */

const file = (id: string, name: string, mime: string, preview = ''): QueuedFile => ({ id, file: new File(['x'], name, { type: mime }), name, size: 1, mime, preview });
const pic = (id: string, name: string) => file(id, name, 'image/png', `blob:tray-${id}`);
const clip = (id: string, name: string) => file(id, name, 'video/mp4');
const sound = (id: string, name: string) => file(id, name, 'audio/ogg');
const pdf = (id: string, name: string) => file(id, name, 'application/pdf');
const xdc = (id: string, name: string) => file(id, name, 'application/zip');

async function composer(set: Partial<AimComposer>): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, set);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function fakeStore() {
    const lent = new Map<string, { blob: Blob; card: boolean }>();
    const store = {
        state: { messages: [], openChat: '', activeAccount: 'ann@h', chats: [], transfers: {} },
        ui: new Ui(),
        lent,
        feature: () => ({ names: () => ({}) }),
        lendFile: vi.fn((url: string, blob: Blob, card = false) => void lent.set(url, { blob, card })),
        unlendFile: vi.fn(),
        openAttachment: vi.fn(async (url: string) => `blob:read:${url}`),
        closeAttachment: vi.fn(),
        saveAttachment: vi.fn(async () => ''),
        copyImage: vi.fn(async () => undefined),
        fetchPreview: vi.fn(),
        canShareFiles: false,
    };
    return store as unknown as Store & typeof store;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    document.body.replaceChildren();
});

describe('a tile in the tray', () => {
    it('is a button for every kind of file, through the upload ring too; the cross is its own', async () => {
        const held = heldFile('far.pdf', 'application/pdf', { path: '/share/far.pdf', share: 's', size: 9, durationMs: 0 });
        const el = await composer({
            tray: [pic('q-1', 'a.png'), pdf('q-2', 'b.pdf'), clip('q-3', 'c.mp4'), { id: 'q-4', file: held, name: 'far.pdf', size: 9, mime: 'application/pdf', preview: '' }],
            staged: { 'q-3': { state: 'uploading', loaded: 30, total: 100, error: '' } },
        });
        const tiles = [...el.shadowRoot!.querySelectorAll('.tray .tile')];
        // A share the Android shell holds has no bytes in the page: only its picture would open.
        expect(tiles.map((t) => !!t.querySelector('button.view'))).toEqual([true, true, true, false]);
        const view = vi.fn();
        el.addEventListener('view-tray', view);
        for (const at of [0, 1, 2]) (tiles[at]!.querySelector('button.view') as HTMLButtonElement).click();
        expect(view.mock.calls.map((c) => (c[0] as CustomEvent).detail)).toEqual([{ id: 'q-1' }, { id: 'q-2' }, { id: 'q-3' }]);
        expect(tiles[2]!.querySelector('span.up')).not.toBeNull();
        const unattach = vi.fn();
        el.addEventListener('unattach', unattach);
        (tiles[0]!.querySelector('button.x') as HTMLButtonElement).click();
        expect(unattach).toHaveBeenCalledTimes(1);
        expect(view).toHaveBeenCalledTimes(3);
    });
});

describe('a tray kind and the same kind in a message', () => {
    // What app-shell does with a message's file: the viewer for what viewerKind takes, else openOrSave.
    const messageAim = (a: Pick<Attachment, 'type' | 'mime' | 'kind'>) => (viewerKind(a) ? 'viewer' : 'file');
    const att = (mime: string, type = 'file', kind = ''): Pick<Attachment, 'type' | 'mime' | 'kind'> => ({ mime, type, kind });

    it('goes to the same handler', () => {
        const cases: Array<[QueuedFile, Pick<Attachment, 'type' | 'mime' | 'kind'>, 'viewer' | 'file']> = [
            [pic('1', 'a.png'), att('image/png', 'image'), 'viewer'],
            [clip('2', 'b.mp4'), att('video/mp4'), 'viewer'],
            [sound('3', 'c.ogg'), att('audio/ogg', 'file', 'voice'), 'viewer'],
            [pdf('4', 'd.pdf'), att('application/pdf'), 'file'],
            [xdc('5', 'e.xdc'), att('application/zip'), 'file'],
        ];
        for (const [f, a, aim] of cases) {
            expect(tapAim(f)).toBe(aim);
            expect(messageAim(a)).toBe(aim);
        }
    });
});

describe('tapTray', () => {
    it("opens one picture alone, lent under its tile's address", () => {
        const store = fakeStore();
        expect(tapTray(store, [pic('q-1', 'a.png')], 'q-1')).toBe('viewer');
        const sheet = store.ui.state.sheets[0]!;
        expect(sheet.kind).toBe('media-viewer');
        expect((sheet.props.items as ViewerItem[]).map((i) => i.url)).toEqual([trayUrl('q-1')]);
        expect(sheet.props.index).toBe(0);
        expect(store.lent.get(trayUrl('q-1'))?.blob).toBeInstanceOf(File);
    });

    it('opens pictures, videos and sounds as an album in tray order on the one tapped, a document left out', () => {
        const store = fakeStore();
        tapTray(store, [pic('q-1', 'a.png'), pdf('q-2', 'b.pdf'), clip('q-3', 'c.mp4'), sound('q-4', 'd.ogg')], 'q-3');
        const sheet = store.ui.state.sheets[0]!;
        const items = sheet.props.items as ViewerItem[];
        expect(items.map((i) => [i.name, i.kind])).toEqual([
            ['a.png', 'image'],
            ['c.mp4', 'video'],
            ['d.ogg', 'audio'],
        ]);
        expect(sheet.props.index).toBe(1);
        // Every file lent, the document as a card (here at once, for Open or Save…).
        expect(store.lent.get(trayUrl('q-2'))?.card).toBe(true);
        expect(store.lent.get(trayUrl('q-3'))?.card).toBe(false);
    });

    it('asks Open or Save… of a document, as a received one does', async () => {
        const store = fakeStore();
        const choose = vi.spyOn(store.ui, 'choose').mockResolvedValue(null);
        expect(tapTray(store, [pdf('q-2', 'b.pdf')], 'q-2', 'ann@h')).toBe('file');
        await settle();
        expect(choose).toHaveBeenCalledWith(expect.objectContaining({ title: 'b.pdf', confirm: 'Open', alternate: 'Save…' }));
        expect(store.ui.state.sheets).toEqual([]);
    });

    it('offers a .xdc to the apps, never to another app', async () => {
        const store = fakeStore();
        const choose = vi.spyOn(store.ui, 'choose').mockResolvedValue(null);
        tapTray(store, [xdc('q-5', 'poll.xdc')], 'q-5', 'ann@h');
        await settle();
        expect(choose).toHaveBeenCalledWith(expect.objectContaining({ title: 'poll.xdc', confirm: 'Add to apps', alternate: 'Save…' }));
    });

    it('shows a share the shell holds by its own picture, and nothing of another kind', () => {
        const store = fakeStore();
        const png = heldFile('p.png', 'image/png', { path: '/share/p.png', share: 's', size: 4, durationMs: 0 });
        const doc = heldFile('d.pdf', 'application/pdf', { path: '/share/d.pdf', share: 's', size: 4, durationMs: 0 });
        const tray: QueuedFile[] = [
            { id: 'h-1', file: png, name: 'p.png', size: 4, mime: 'image/png', preview: 'data:image/png;base64,AAEC' },
            { id: 'h-2', file: doc, name: 'd.pdf', size: 4, mime: 'application/pdf', preview: '' },
        ];
        expect(tapTray(store, tray, 'h-2')).toBeNull();
        expect(tapTray(store, tray, 'h-1')).toBe('viewer');
        expect(store.lent.get(trayUrl('h-1'))?.blob.size).toBe(3);
        expect(store.lent.has(trayUrl('h-2'))).toBe(false);
    });
});

describe('openTapped', () => {
    it('is what a tap on a received file does too: the viewer for media, Open or Save… for the rest', async () => {
        const store = fakeStore();
        const choose = vi.spyOn(store.ui, 'choose').mockResolvedValue(null);
        const files = [
            { key: 'a', url: 'https://h/a.png', name: 'a.png', mime: 'image/png', size: 1, type: 'image' },
            { key: 'b', url: 'https://h/b.pdf', name: 'b.pdf', mime: 'application/pdf', size: 1, type: 'file' },
        ];
        expect(openTapped(store, files, 0)).toBe('viewer');
        expect(openTapped(store, files, 1)).toBe('file');
        await settle();
        expect(choose).toHaveBeenCalledTimes(1);
    });
});

describe('the viewer on a tray file', () => {
    it('reads it through openAttachment as any attachment, and offers Save', async () => {
        const store = fakeStore();
        tapTray(store, [pic('q-1', 'a.png'), pic('q-3', 'c.png')], 'q-1');
        const props = store.ui.state.sheets[0]!.props;
        const el = document.createElement('aim-media-viewer') as AimMediaViewer;
        el.store = store;
        el.items = props.items as ViewerItem[];
        el.index = props.index as number;
        document.body.appendChild(el);
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        expect(store.openAttachment).toHaveBeenCalledWith(trayUrl('q-1'), 'image/png');
        expect(el.shadowRoot!.querySelector('img.photo')!.getAttribute('src')).toBe(`blob:read:${trayUrl('q-1')}`);
        expect(el.shadowRoot!.querySelector('.tool.save')).not.toBeNull();
    });
});

describe('a file of ours before its url', () => {
    it('is read where it was sent from: our own row by its path, never a received one', () => {
        const a = { url: '', path: '/data/outbox/a.pdf' };
        expect(ownLocalUrl({ is_outgoing: true }, a)).toBe(localUrl('path', '/data/outbox/a.pdf'));
        expect(ownLocalUrl({ is_outgoing: false }, a)).toBe('');
        expect(ownLocalUrl({ is_outgoing: true }, { ...a, url: 'https://h/a.pdf' })).toBe('');
        expect(ownLocalUrl({ is_outgoing: true }, { ...a, p2p: true })).toBe('');
        // In the viewer's album of the chat, at that address.
        const m = { id: 'm1', is_outgoing: true, timestamp: 1, jid: 'bob@h' } as never;
        const item = viewerItem(m, { url: '', path: '/o/v.mp4', type: 'file', name: 'v.mp4', size: 1, mime: 'video/mp4', thumb: '', thumb_width: 0, thumb_height: 0 }, 'bob@h', 'k');
        expect(item?.url).toBe(localUrl('path', '/o/v.mp4'));
    });
});

describe('Attachments.lend', () => {
    function make() {
        const api = {
            fileRead: vi.fn(async () => new Uint8Array([7, 8])),
            fileExport: vi.fn(async () => undefined),
            fileDownload: vi.fn(async () => ''),
            fileThumbnail: vi.fn(async () => null),
        };
        const files = {
            put: vi.fn(async () => '/xfer/put'),
            write: vi.fn(async (_place: string, name: string) => `/xfer/w-${name}`),
            scratch: vi.fn(async (name: string) => `/xfer/s-${name}`),
        };
        const seen = new Map<string, Transfer>();
        const a = new Attachments(api as unknown as TackyApi, (url, t) => seen.set(url, t));
        a.useAccount(() => 'me@h');
        a.useBackendFiles(files);
        return { a, api, files, seen };
    }

    it("reads a lent file's bytes, writes it out for Open, and marks a card here", async () => {
        const { a, files, seen } = make();
        const url = trayUrl('q-1');
        a.lend(url, { plain: new Blob([new Uint8Array([1, 2, 3])]) }, true);
        expect(seen.get(url)?.state).toBe('done');
        expect([...(await a.bytes(url))]).toEqual([1, 2, 3]);
        await expect(a.toFile(url, 'b.pdf')).resolves.toBe('/xfer/w-b.pdf');
        expect(files.write).toHaveBeenCalled();
        a.unlend(url);
        expect(a.get(url)).toBeUndefined();
    });

    it('reads our own file by its path, the way a sent one with a url is', async () => {
        const { a, api } = make();
        const url = localUrl('path', '/o/a.pdf');
        a.lend(url, { path: '/o/a.pdf' });
        expect([...(await a.bytes(url))]).toEqual([7, 8]);
        expect(api.fileRead).toHaveBeenCalledWith('me@h', url, '/o/a.pdf');
        await a.toFile(url, 'a.pdf');
        expect(api.fileExport).toHaveBeenCalledWith('me@h', url, '/xfer/s-a.pdf', '/o/a.pdf');
    });

    it('fetches nothing for a local address nobody lent (a message quoting one)', async () => {
        const { a, api, seen } = make();
        a.want('local:path:%2Fetc%2Fpasswd', { mime: 'audio/ogg' });
        await settle();
        expect(seen.size).toBe(0);
        expect(api.fileRead).not.toHaveBeenCalled();
        // A lent sound is read when its player asks, as a received one is fetched.
        const url = localUrl('up', 'up-1');
        a.lend(url, { plain: new Blob([new Uint8Array([5])], { type: 'audio/ogg' }) });
        a.want(url, { mime: 'audio/ogg' });
        for (let i = 0; i < 20 && seen.get(url)?.state !== 'done'; i++) await settle();
        expect(seen.get(url)?.state).toBe('done');
    });
});
