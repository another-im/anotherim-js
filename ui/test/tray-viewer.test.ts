// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueuedFile } from '../src/state/drafts.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import '../src/views/composer.js';
import type { AimComposer } from '../src/views/composer.js';
import '../src/views/media-viewer.js';
import { type AimMediaViewer, type ViewerItem, pageLocal, viewTray } from '../src/views/media-viewer.js';

/*
 * A picture in the composer's tray, before Send, opens in the media viewer
 * on a tap (the owner, 0.10.0-rc4: "I still can't tap the picture I
 * uploaded myself while writing a message"): the tray's pictures an album
 * in the tray's order, shown from the page's own object URL, never fetched
 * and with nothing to save. A tap through the upload ring opens it too.
 */

const pic = (id: string, name: string): QueuedFile => ({ id, file: new File(['x'], name, { type: 'image/png' }), name, size: 1, mime: 'image/png', preview: `blob:tray-${id}` });
const doc = (id: string, name: string): QueuedFile => ({ id, file: new File(['x'], name), name, size: 1, mime: 'text/plain', preview: '' });

async function composer(set: Partial<AimComposer>): Promise<AimComposer> {
    const el = document.createElement('aim-composer') as AimComposer;
    Object.assign(el, set);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

function fakeStore() {
    const store = {
        state: { messages: [], openChat: '', activeAccount: '', chats: [], transfers: {} },
        ui: new Ui(),
        feature: () => ({ names: () => ({}) }),
        openAttachment: vi.fn(async (url: string) => `blob:fetched:${url}`),
        closeAttachment: vi.fn(),
        saveAttachment: vi.fn(async () => ''),
        copyImage: vi.fn(async () => undefined),
        fetchPreview: vi.fn(),
    };
    return store as unknown as Store & typeof store;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
    document.body.replaceChildren();
});

describe('a picture in the tray', () => {
    it('asks for the viewer on a tap, through the upload ring too; a file with no picture has no such button', async () => {
        const el = await composer({
            tray: [pic('q-1', 'a.png'), doc('q-2', 'b.txt'), pic('q-3', 'c.png')],
            staged: { 'q-3': { state: 'uploading', loaded: 30, total: 100, error: '' } },
        });
        const tiles = [...el.shadowRoot!.querySelectorAll('.tray .tile')];
        expect(tiles.map((t) => !!t.querySelector('button.view'))).toEqual([true, false, true]);
        const view = vi.fn();
        el.addEventListener('view-tray', view);
        (tiles[0]!.querySelector('button.view') as HTMLButtonElement).click();
        (tiles[2]!.querySelector('button.view') as HTMLButtonElement).click();
        expect(view.mock.calls.map((c) => (c[0] as CustomEvent).detail)).toEqual([{ id: 'q-1' }, { id: 'q-3' }]);
        // The ring over the uploading tile lets the tap through to the picture.
        const ring = tiles[2]!.querySelector('span.up') as HTMLElement;
        expect(ring).not.toBeNull();
        // The cross still removes, and is not the picture's tap.
        const unattach = vi.fn();
        el.addEventListener('unattach', unattach);
        (tiles[0]!.querySelector('button.x') as HTMLButtonElement).click();
        expect(unattach).toHaveBeenCalledTimes(1);
        expect(view).toHaveBeenCalledTimes(2);
    });
});

describe('viewTray', () => {
    it('opens one picture alone', () => {
        const store = fakeStore();
        viewTray(store, [pic('q-1', 'a.png')], 'q-1');
        const sheet = store.ui.state.sheets[0]!;
        expect(sheet.kind).toBe('media-viewer');
        expect((sheet.props.items as ViewerItem[]).map((i) => i.url)).toEqual(['blob:tray-q-1']);
        expect(sheet.props.index).toBe(0);
    });

    it('opens two pictures as an album on the one tapped, files with no picture left out', () => {
        const store = fakeStore();
        viewTray(store, [pic('q-1', 'a.png'), doc('q-2', 'b.txt'), pic('q-3', 'c.png')], 'q-3');
        const sheet = store.ui.state.sheets[0]!;
        expect((sheet.props.items as ViewerItem[]).map((i) => i.name)).toEqual(['a.png', 'c.png']);
        expect(sheet.props.index).toBe(1);
    });

    it('opens nothing for a file with no picture', () => {
        const store = fakeStore();
        viewTray(store, [doc('q-2', 'b.txt')], 'q-2');
        expect(store.ui.state.sheets).toEqual([]);
    });
});

describe('the viewer on a tray picture', () => {
    it('shows the object URL as it is, fetches nothing and offers no Save', async () => {
        const store = fakeStore();
        viewTray(store, [pic('q-1', 'a.png'), pic('q-3', 'c.png')], 'q-1');
        const props = store.ui.state.sheets[0]!.props;
        const el = document.createElement('aim-media-viewer') as AimMediaViewer;
        el.store = store;
        el.items = props.items as ViewerItem[];
        el.index = props.index as number;
        document.body.appendChild(el);
        await el.updateComplete;
        await settle();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('img.photo')!.getAttribute('src')).toBe('blob:tray-q-1');
        expect(store.openAttachment).not.toHaveBeenCalled();
        expect(el.shadowRoot!.querySelector('.tool.save')).toBeNull();
        expect(pageLocal({ url: 'data:image/png;base64,AA==' })).toBe(true);
        expect(pageLocal({ url: 'https://x/a.png' })).toBe(false);
    });
});
