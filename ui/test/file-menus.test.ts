// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message, Transfer } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { Selection } from '../src/state/selection.js';
import { USE_THREADS } from '../src/state/preferences.js';
import type { MenuItem } from '../src/state/ui.js';
import { DragSelect } from '../src/views/drag-select.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/features.js';
import '../src/views/pinned-bar.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A file's own menu and the words' (#143: "context menu depends on whether
 * the image or the text is clicked"; #144: "actions for a single file in a
 * message with several files"): opened on a file, that file's Copy image,
 * Save…, Copy URL and Delete from cache beside the message's actions in the
 * #148 order; on the words, their copies and no file's; on neither, the
 * message's own menu, which on a message of several names no one file but
 * offers Save all.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.replaceChildren();
});

function groups(items: MenuItem[]): string[][] {
    return items.reduce<string[][]>((out, i, n) => {
        if (n === 0 || i.separator) out.push([]);
        out[out.length - 1]!.push(i.label);
        return out;
    }, []);
}

function msg(over: Partial<Message>): Message {
    return {
        id: 'm1',
        timestamp: 1_700_000_000_000_000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        content: { type: 'text', body: 'hello' },
        ...over,
    } as Message;
}

const urls = ['https://f.example/a.jpg', 'https://f.example/b.jpg', 'https://f.example/a2.jpg'];
const pic = (url: string, name: string) => attachment({ type: 'image', name, mime: 'image/jpeg', url });
/** Three pictures, two of them named alike (the tester's "identical items for same-named files"). */
const album = (caption = '') => msg({ content: { type: 'media', caption, attachments: [pic(urls[0]!, 'a.jpg'), pic(urls[1]!, 'b.jpg'), pic(urls[2]!, 'a.jpg')] } });
const captioned = () => msg({ content: { type: 'media', caption: 'look at this', attachments: [pic(urls[0]!, 'a.jpg')] } });
const done: Transfer = { state: 'done', loaded: 9, total: 9, src: 'blob:x', width: 0, height: 0, error: '' };

async function menu() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    stops.push(() => backend.stop());
    store.settings.set(USE_THREADS, '1');
    const real = store.state;
    vi.spyOn(store, 'state', 'get').mockReturnValue({ ...real, transfers: Object.fromEntries(urls.map((u) => [u, done])) });
    const chat = store.state.chats.find((c) => c.jid === PAVEL)!;
    const of = (m: Message, scope: { file?: number; text?: boolean } = {}) => menuItems('message', { acc: ACC, chat, message: m, ...scope }, store);
    return { store, of };
}

describe('a message of several files (#144)', () => {
    it('its own menu has no file’s items, one Save all in their place', async () => {
        const { of } = await menu();
        const items = of(album());
        expect(groups(items)).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Pin…', 'Select'],
            ['Save all'],
            ['View XML'],
            ['Delete locally'],
        ]);
        expect(items.find((i) => i.label === 'Save all')!.icon).toBe('save');
    });

    it('a file’s menu has that file’s Copy image, Save…, Copy URL and Delete from cache, in the #148 order', async () => {
        const { store, of } = await menu();
        const items = of(album(), { file: 2 });
        expect(groups(items)).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Copy image', 'Pin…', 'Select'],
            ['Save…', 'Copy URL'],
            ['Delete from cache', 'View XML'],
            ['Delete locally'],
        ]);
        // Each acts on the file pressed, not on a namesake.
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        const uncache = vi.spyOn(store, 'uncacheAttachment').mockResolvedValue();
        items.find((i) => i.label === 'Copy URL')!.run();
        items.find((i) => i.label === 'Delete from cache')!.run();
        expect(copy).toHaveBeenCalledWith(urls[2]);
        expect(uncache).toHaveBeenCalledWith(urls[2]);
    });

    it('a file’s menu on a captioned album has no Copy text: the words have their own', async () => {
        const { of } = await menu();
        expect(of(album('three cats'), { file: 0 }).map((i) => i.label)).not.toContain('Copy text');
        const words = of(album('three cats'), { text: true }).map((i) => i.label);
        expect(words).toContain('Copy text');
        // The album's own Save all stays (the user, 2026-11-26), no one picture's items.
        expect(words).toContain('Save all');
        for (const l of ['Copy image', 'Save…', 'Copy URL', 'Delete from cache']) expect(words).not.toContain(l);
    });
});

describe('a picture with a caption (#143)', () => {
    it('on the picture: Copy image, Save…, Copy URL, Delete from cache and the message’s actions, no Copy text', async () => {
        const { of } = await menu();
        expect(groups(of(captioned(), { file: 0 }))).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Copy image', 'Pin…', 'Select'],
            ['Save…', 'Copy URL'],
            ['Delete from cache', 'View XML'],
            ['Delete locally'],
        ]);
    });

    it('on the caption: Copy text and the message’s actions, none of the picture’s', async () => {
        const { of } = await menu();
        expect(groups(of(captioned(), { text: true }))).toEqual([['Reply', 'Reply in thread', 'Forward…', 'Copy text', 'Pin…', 'Select'], ['View XML'], ['Delete locally']]);
    });

    it('beside both (the bubble’s edge, its time): the whole menu, as before', async () => {
        const { of } = await menu();
        expect(groups(of(captioned()))).toEqual([
            ['Reply', 'Reply in thread', 'Forward…', 'Copy text', 'Copy image', 'Pin…', 'Select'],
            ['Save…', 'Copy URL'],
            ['Delete from cache', 'View XML'],
            ['Delete locally'],
        ]);
    });
});

describe('the bubble says where the menu was opened', () => {
    async function draw(m: Message): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = Object.fromEntries(urls.map((u) => [u, done]));
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }
    const rc = (n: Element) => n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 5, clientY: 6 }));

    it('a right-click on a picture names it, on the caption the words, on the bubble neither', async () => {
        const el = await draw(album('three cats'));
        const got: Array<Record<string, unknown>> = [];
        el.addEventListener('message-menu', (e) => got.push((e as CustomEvent).detail));
        const shots = el.shadowRoot!.querySelectorAll('.album img.shot');
        expect(shots.length).toBe(3);
        rc(shots[1]!);
        rc(el.shadowRoot!.querySelector('.body')!);
        rc(el.shadowRoot!.querySelector('.bubble')!);
        expect(got[0]).toMatchObject({ file: 1 });
        expect(got[0]).not.toHaveProperty('text');
        expect(got[1]).toMatchObject({ text: true });
        expect(got[1]).not.toHaveProperty('file');
        expect(got[2]).not.toHaveProperty('file');
        expect(got[2]).not.toHaveProperty('text');
    });

    it('the album keeps its grid: each cell is the file’s box, which draws nothing', async () => {
        const el = await draw(album());
        const cells = [...el.shadowRoot!.querySelectorAll<HTMLElement>('.album > .file')];
        expect(cells.map((c) => c.dataset.att)).toEqual(['0', '1', '2']);
        expect(getComputedStyle(cells[0]!).display).toBe('contents');
    });

    it('the menu key on a focused picture opens that picture’s menu under it', async () => {
        const el = await draw(album());
        const got: Array<Record<string, unknown>> = [];
        el.addEventListener('message-menu', (e) => got.push((e as CustomEvent).detail));
        const shot = el.shadowRoot!.querySelectorAll<HTMLElement>('.album img.shot')[2]!;
        expect(shot.tabIndex).toBe(0);
        shot.focus();
        const key = new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, composed: true, cancelable: true });
        shot.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(true);
        expect(got).toHaveLength(1);
        expect(got[0]).toMatchObject({ file: 2 });
        shot.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, composed: true, cancelable: true }));
        expect(got[1]).toMatchObject({ file: 2 });
    });

    it('a long press on a picture carries it through message-press to the chat view’s menu', async () => {
        vi.useFakeTimers();
        const m = album();
        const el = await draw(m);
        const presses: Array<Record<string, unknown>> = [];
        el.addEventListener('message-press', (e) => presses.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelectorAll('.album img.shot')[1]!.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, composed: true, pointerType: 'touch', pointerId: 3, clientX: 30, clientY: 40 }),
        );
        vi.advanceTimersByTime(1000);
        expect(presses[0]).toMatchObject({ file: 1 });
        const menus: unknown[][] = [];
        const ds = new DragSelect({
            scroller: null,
            messages: [m],
            selection: new Selection({ state: { openChat: '' }, subscribe: () => () => {} } as unknown as Store),
            openMenu: (...a) => menus.push(a),
            sweeping: () => {},
        });
        ds.press(new CustomEvent('message-press', { detail: { key: keyOf(m), x: 1, y: 2, pointerId: 3, file: 1 }, cancelable: true }));
        expect(menus).toEqual([[keyOf(m), 1, 2, undefined, { file: 1, text: undefined }]]);
    });
});

/*
 * Forward and Save by where the menu was opened (the user, 2026-11-26:
 * "the click should respect which photo we clicked -- then we can
 * forward/save it separately; while clicking the bubble itself should be
 * able to 1) forward it all 2) save it all").
 */
describe('one picture of an album, or the album', () => {
    it('Forward… on a picture forwards that picture alone, its preview narrowed to it', async () => {
        const { store, of } = await menu();
        const m = album('three cats');
        const open = vi.spyOn(store.ui, 'open').mockImplementation(() => {});
        of(m, { file: 1 })
            .find((i) => i.label === 'Forward…')!
            .run();
        const [kind, props] = open.mock.calls[0]! as [string, Record<string, unknown>];
        expect(kind).toBe('forward');
        expect(props).toMatchObject({ acc: ACC, chat: PAVEL, messageKey: keyOf(m), files: { [keyOf(m)]: [1] }, encryptedFiles: 0 });
    });

    it('Forward… on the bubble or the caption forwards the whole album', async () => {
        const { store, of } = await menu();
        const m = album('three cats');
        const open = vi.spyOn(store.ui, 'open').mockImplementation(() => {});
        for (const scope of [{}, { text: true }]) {
            of(m, scope)
                .find((i) => i.label === 'Forward…')!
                .run();
        }
        for (const [, props] of open.mock.calls as Array<[string, Record<string, unknown>]>) {
            expect(props.messageKey).toBe(keyOf(m));
            expect(props).not.toHaveProperty('files');
        }
    });

    it('a picture with no url yet, or a message of one picture, forwards the message as it is', async () => {
        const { store, of } = await menu();
        const open = vi.spyOn(store.ui, 'open').mockImplementation(() => {});
        of(captioned(), { file: 0 })
            .find((i) => i.label === 'Forward…')!
            .run();
        const waiting = msg({ content: { type: 'media', caption: '', attachments: [pic(urls[0]!, 'a.jpg'), pic('', 'b.jpg')] } });
        of(waiting, { file: 1 })
            .find((i) => i.label === 'Forward…')!
            .run();
        for (const [, props] of open.mock.calls as Array<[string, Record<string, unknown>]>) expect(props).not.toHaveProperty('files');
    });

    it('Save all on the desktop asks for a folder once and puts every file in it', async () => {
        const { store, of } = await menu();
        const files = store.backend.files!;
        const pick = vi.fn().mockResolvedValue({ id: 'folder-1', path: '/home/ann/Pictures' });
        (files as { pickFolder?: unknown }).pickFolder = pick;
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('/home/ann/Pictures/x.jpg');
        const toast = vi.spyOn(store.ui, 'toast');
        of(album())
            .find((i) => i.label === 'Save all')!
            .run();
        await vi.waitFor(() => expect(toast).toHaveBeenCalled());
        expect(pick).toHaveBeenCalledTimes(1);
        expect(save.mock.calls.map((c) => [c[0], c[3]])).toEqual(urls.map((u) => [u, { folder: 'folder-1' }]));
        expect(toast).toHaveBeenCalledWith('Saved to /home/ann/Pictures.', 5000);
    });

    it('Save all with the folder chooser closed saves nothing', async () => {
        const { store, of } = await menu();
        (store.backend.files as { pickFolder?: unknown }).pickFolder = vi.fn().mockRejectedValue(new Error('cancelled'));
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('');
        const toast = vi.spyOn(store.ui, 'toast');
        of(album())
            .find((i) => i.label === 'Save all')!
            .run();
        await new Promise((r) => setTimeout(r, 10));
        expect(save).not.toHaveBeenCalled();
        expect(toast).not.toHaveBeenCalled();
    });

    it('Save all with no folder chooser (a browser) puts every file in the downloads', async () => {
        const { store, of } = await menu();
        delete (store.backend.files as { pickFolder?: unknown }).pickFolder;
        const save = vi.spyOn(store, 'saveAttachment').mockResolvedValue('');
        const toast = vi.spyOn(store.ui, 'toast');
        of(album())
            .find((i) => i.label === 'Save all')!
            .run();
        await vi.waitFor(() => expect(toast).toHaveBeenCalled());
        expect(save.mock.calls.map((c) => c[3])).toEqual([{ quiet: true }, { quiet: true }, { quiet: true }]);
        expect(toast).toHaveBeenCalledWith('3 files saved to your downloads');
    });
});
