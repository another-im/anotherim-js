// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StickerPack } from '../src/protocol/generated/api.js';
import { PACK_MAX_FILES } from '../src/state/stickers.js';
import { SEND_OFFLINE } from '../src/state/preferences.js';
import { Store } from '../src/state/store.js';
import '../src/views/sticker-picker.js';
import '../src/views/media-sheet.js';
import type { AimMediaSheet } from '../src/views/media-sheet.js';
import '../src/views/sticker-pack-sheet.js';
import '../src/views/sticker-packs-sheet.js';
import type { AimStickerPicker } from '../src/views/sticker-picker.js';
import type { AimStickerPackSheet } from '../src/views/sticker-pack-sheet.js';
import type { AimStickerPacksSheet } from '../src/views/sticker-packs-sheet.js';
import { fakeBackend, flush } from './fake-transport.js';
import { overlaysFor, sheetEl } from './views2-cov-helpers.js';

/*
 * The sticker sheets when the backend says no, and their quieter ways: a
 * pack's sheet (Open picture, Add and Remove pack refused or asked first,
 * too many pictures, Save refused, a finger that slides off a sticker), the
 * Stickers page (a restricted pack, an import refused, Choose pictures…,
 * too many of them, a link or an address refused) and the picker (a send
 * or a removal refused, Escape, the sheet it opens as on a phone).
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';
const URL_ = 'https://ebala.net/sticker.webp';
const CATS_URI = 'xmpp:pavel@another.im?pubsub;action=retrieve;node=urn:xmpp:stickers:0;item=cats';

const PACKS: StickerPack[] = [
    { id: 'mine', name: 'My stickers', stickers: [{ id: 'sha-a', hash: 'sha-256:a', mime: 'image/webp', name: 'duck', url: URL_ }] },
    {
        id: 'cats',
        name: 'Cats',
        summary: 'Some cats',
        uri: CATS_URI,
        stickers: [
            { id: 'sha-b', hash: 'sha-256:b', mime: 'image/png', name: 'wave', url: 'https://example.org/b.png' },
            { id: 'sha-c', hash: 'sha-256:c', mime: 'image/png', name: 'nap', url: 'https://example.org/c.png' },
        ],
    },
];

afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function rigged() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // No session here: Send while offline on, so a send goes without the
    // offline question (state/offline-send.ts, offline-send.test.ts).
    store.settings.set(SEND_OFFLINE, '1');
    vi.spyOn(store, 'loadAttachment').mockImplementation(() => undefined);
    return { transport, store };
}

async function packSheet(set: (el: AimStickerPackSheet) => void) {
    const { transport, store } = await rigged();
    const el = document.createElement('aim-sticker-pack-sheet') as AimStickerPackSheet;
    el.store = store;
    el.acc = ACC;
    el.url = URL_;
    el.mime = 'image/webp';
    el.name = '\u{1f986}';
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    return { transport, store, el, root, button: () => root.querySelector<HTMLButtonElement>('[slot="actions"]') };
}

describe("a pack's sheet", () => {
    it('Open picture closes the sheet and opens the sticker in the viewer', async () => {
        const { store, el, root } = await packSheet(() => undefined);
        const closed = vi.fn();
        el.addEventListener('close', closed);
        root.querySelector<HTMLButtonElement>('.more')!.click();
        store.ui.state.menu!.items.find((i) => i.label === 'Open picture')!.run();
        expect(closed).toHaveBeenCalledOnce();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'media-viewer' });
    });

    it('an Add the backend refuses says why and can be tried again', async () => {
        const { transport, store, el, button } = await packSheet((e) => (e.uri = CATS_URI));
        transport.answer('stickers', 'fetch_pack', { ...PACKS[1]!, held: false } as never);
        await flush();
        await el.updateComplete;
        button()!.click();
        await flush();
        transport.fail('stickers', 'import_pack', 'forbidden');
        await flush();
        await el.updateComplete;
        expect(store.ui.state.toast).toContain('forbidden');
        expect(button()!.textContent!.trim()).toBe('Add to my stickers');
        expect(button()!.disabled).toBe(false);
    });

    it('Remove pack asks first; confirmed it goes, refused it says why', async () => {
        const held = { ...PACKS[1]!, held: true };
        const { transport, store, el, root } = await packSheet((e) => (e.pack = held));
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const remove = () => {
            store.ui.closeMenu();
            root.querySelector<HTMLButtonElement>('.more')!.click();
            store.ui.state.menu!.items.find((i) => i.label === 'Remove pack…')!.run();
        };
        remove();
        await flush();
        expect(store.ui.state.dialog).toMatchObject({ title: 'Remove pack Cats?', danger: true });
        store.ui.state.dialog!.resolve(false as never);
        await flush();
        expect(transport.calls('stickers', 'remove_pack')).toEqual([]);
        remove();
        await flush();
        store.ui.state.dialog!.resolve(true as never);
        await flush();
        expect(transport.calls('stickers', 'remove_pack').map(([a]) => a)).toEqual([{ acc: ACC, id: 'cats' }]);
        transport.answer('stickers', 'remove_pack', null);
        await flush();
        transport.answer('stickers', 'packs', [PACKS[0]!] as never);
        await flush();
        await el.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('[slot="actions"]')!.textContent!.trim()).toBe('Add to my stickers');
        // Held again (another device added it back): a removal the backend refuses says why.
        transport.event('stickers', 'PacksChanged', { acc: ACC });
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        remove();
        await flush();
        store.ui.state.dialog!.resolve(true as never);
        await flush();
        transport.fail('stickers', 'remove_pack', 'item-not-found');
        await flush();
        await flush();
        expect(store.ui.state.toast).toContain('item-not-found');
    });

    it('more pictures than a pack holds are refused before anything is sent', async () => {
        const held = { ...PACKS[1]!, held: true };
        const { transport, store, el, root } = await packSheet((e) => (e.pack = held));
        (transport as unknown as { files: unknown }).files = { put: vi.fn(), drop: vi.fn(), scratch: vi.fn(), take: vi.fn() };
        transport.answer('stickers', 'packs', PACKS.map((p) => (p.id === 'cats' ? held : p)) as never);
        await flush();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input.pick')!;
        const files = Array.from({ length: PACK_MAX_FILES + 1 }, (_, i) => new File([new Uint8Array([1])], `${i}.png`, { type: 'image/png' }));
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        expect(store.ui.state.toast).toBe(`A pack holds at most ${PACK_MAX_FILES} stickers.`);
        expect(transport.calls('stickers', 'add_files')).toEqual([]);
    });

    it('a Save the backend refuses says why, and the sticker stays to be saved', async () => {
        const { transport, store, el, button } = await packSheet(() => undefined);
        button()!.click();
        await flush();
        transport.fail('stickers', 'add', 'quota');
        await flush();
        await el.updateComplete;
        expect(store.ui.state.toast).toContain('quota');
        expect(button()!.textContent!.trim()).toBe('Save sticker');
    });

    it('a finger that slides off a sticker opens no menu', async () => {
        const held = { ...PACKS[1]!, held: true };
        const { transport, store, el, root } = await packSheet((e) => (e.pack = held));
        (transport as unknown as { files: unknown }).files = { put: vi.fn(), drop: vi.fn(), scratch: vi.fn(), take: vi.fn() };
        transport.answer('stickers', 'packs', PACKS.map((p) => (p.id === 'cats' ? held : p)) as never);
        await flush();
        await el.updateComplete;
        vi.useFakeTimers();
        const cell = root.querySelector<HTMLElement>('.grid .cell')!;
        cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 1, clientY: 1 }));
        cell.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch', clientX: 4, clientY: 4 }));
        cell.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'touch', clientX: 40, clientY: 1 }));
        vi.advanceTimersByTime(1000);
        expect(store.ui.state.menu).toBeFalsy();
    });
});

async function packsPage(tab: 'all' | 'mine') {
    const { transport, store } = await rigged();
    const el = document.createElement('aim-sticker-packs-sheet') as AimStickerPacksSheet;
    el.store = store;
    el.acc = ACC;
    el.tab = tab;
    document.body.appendChild(el);
    await el.updateComplete;
    return { transport, store, el, root: el.shadowRoot! };
}

describe('the Stickers page', () => {
    it("My stickers: no tick, a ⋯ per pack with what the pack takes; Remove pack asks first", async () => {
        const { transport, store, el, root } = await packsPage('mine');
        const kept: StickerPack = { id: 'tg', name: 'From Telegram', restricted: true, uri: '', stickers: [] };
        transport.answer('stickers', 'packs', [...PACKS.map((p) => ({ ...p, held: true })), kept] as never);
        await flush();
        await el.updateComplete;
        const rows = [...root.querySelectorAll('.pack')];
        expect(rows.map((r) => r.getAttribute('data-id'))).toEqual(['mine', 'cats', 'tg']);
        expect(root.querySelector('.get')).toBeNull();
        const labels = (row: Element) => {
            store.ui.closeMenu();
            const more = row.querySelector<HTMLButtonElement>('.pack-more')!;
            more.click();
            return store.ui.state.menu!.items.map((i) => i.label);
        };
        // The built-in pack before it is published (no address), a published one, a restricted one: never Rename (no such command).
        expect(labels(rows[0]!)).toEqual(['Remove pack…']);
        expect(labels(rows[1]!)).toEqual(['Copy pack link', 'Remove pack…']);
        expect(labels(rows[2]!)).toEqual(['Remove pack…']);
        expect(rows[1]!.querySelector('.pack-more')!.getAttribute('aria-label')).toBe('Actions for Cats');
        // Where the platform has a share sheet, Share… hands it the address.
        const share = vi.fn(() => Promise.resolve());
        Object.defineProperty(navigator, 'share', { value: share, configurable: true });
        try {
            expect(labels(rows[1]!)).toEqual(['Share…', 'Copy pack link', 'Remove pack…']);
            store.ui.state.menu!.items[0]!.run();
            expect(share).toHaveBeenCalledWith({ text: CATS_URI });
        } finally {
            delete (navigator as { share?: unknown }).share;
        }
        const copy = vi.spyOn(store.ui, 'copy').mockImplementation(() => undefined as never);
        labels(rows[1]!);
        store.ui.state.menu!.items.find((i) => i.label === 'Copy pack link')!.run();
        expect(copy).toHaveBeenCalledWith(CATS_URI, 'Link copied');
        labels(rows[1]!);
        store.ui.state.menu!.items.find((i) => i.label === 'Remove pack…')!.run();
        await flush();
        expect(store.ui.state.dialog).toMatchObject({ title: 'Remove pack Cats?', danger: true });
        store.ui.state.dialog!.resolve(true as never);
        await flush();
        expect(transport.calls('stickers', 'remove_pack').map(([a]) => a)).toEqual([{ acc: ACC, id: 'cats' }]);
    });

    it('All stickers keeps the tick for a held pack (it opens the pack) and the arrow for the others, and no ⋯', async () => {
        const { transport, store, el, root } = await packsPage('all');
        transport.answer('stickers', 'catalogue', [{ ...PACKS[1]!, held: true }, { id: 'ducks', name: 'Ducks', uri: 'xmpp:pubsub.another.im?;item=ducks', stickers: [] }] as never);
        await flush();
        await el.updateComplete;
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const rows = [...root.querySelectorAll('.pack')];
        expect(root.querySelector('.pack-more')).toBeNull();
        expect(rows[0]!.querySelector('.get.held')).not.toBeNull();
        expect(rows[1]!.querySelector('.get.import')).not.toBeNull();
        const open = vi.spyOn(store.ui, 'open');
        rows[0]!.querySelector<HTMLButtonElement>('.get.held')!.click();
        expect(open).toHaveBeenCalledWith('sticker-pack', expect.objectContaining({ acc: ACC, uri: CATS_URI }));
    });

    it('offers no import of a restricted pack, and an import refused says why and can be tried again', async () => {
        const { transport, store, el, root } = await packsPage('all');
        const ducks: StickerPack = { id: 'ducks', name: 'Ducks', uri: 'xmpp:pubsub.another.im?;item=ducks', stickers: [] };
        transport.answer('stickers', 'catalogue', [{ ...PACKS[1]!, restricted: true }, ducks] as never);
        await flush();
        await el.updateComplete;
        transport.answer('stickers', 'packs', [] as never);
        await flush();
        await el.updateComplete;
        const rows = [...root.querySelectorAll('.pack')];
        expect(rows[0]!.querySelector('.get')).toBeNull();
        expect(rows[1]!.querySelector('.summary')!.textContent).toBe('0 stickers');
        rows[1]!.querySelector<HTMLButtonElement>('.get.import')!.click();
        await el.updateComplete;
        expect(rows[1]!.querySelector<HTMLButtonElement>('.get.import')!.disabled).toBe(true);
        transport.fail('stickers', 'import_pack', 'node gone');
        await flush();
        await flush();
        await el.updateComplete;
        expect(store.ui.state.toast).toContain('node gone');
        expect(root.querySelectorAll('.pack')[1]!.querySelector<HTMLButtonElement>('.get.import')!.disabled).toBe(false);
    });

    it('Choose pictures… opens the file chooser once a name is typed; too many pictures are refused', async () => {
        const { transport, store, el, root } = await packsPage('mine');
        (transport as unknown as { files: unknown }).files = { put: vi.fn(), drop: vi.fn(), scratch: vi.fn(), take: vi.fn() };
        transport.answer('stickers', 'packs', [] as never);
        await flush();
        await el.updateComplete;
        root.querySelector<HTMLButtonElement>('.create')!.click();
        await el.updateComplete;
        const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
        const chose = vi.spyOn(input, 'click').mockImplementation(() => undefined);
        const form = root.querySelector<HTMLFormElement>('form.new')!;
        // No name, no chooser.
        form.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(chose).not.toHaveBeenCalled();
        const name = root.querySelector<HTMLInputElement>('.pack-name')!;
        name.value = 'Frogs';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        form.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(chose).toHaveBeenCalledOnce();
        const files = Array.from({ length: PACK_MAX_FILES + 1 }, (_, i) => new File([new Uint8Array([1])], `${i}.png`, { type: 'image/png' }));
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        expect(store.ui.state.toast).toBe(`A pack holds at most ${PACK_MAX_FILES} stickers.`);
        expect(transport.calls('stickers', 'create_pack')).toEqual([]);
        // Nothing picked: nothing happens.
        store.ui.toast('', 1);
        Object.defineProperty(input, 'files', { value: [], configurable: true });
        input.dispatchEvent(new Event('change'));
        await flush();
        expect(transport.calls('stickers', 'create_pack')).toEqual([]);
    });

    it('a link or a pack address refused says why; an address that is neither xmpp: nor https: is not tried', async () => {
        const { transport, store, el, root } = await packsPage('mine');
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        const menu = () => {
            store.ui.closeMenu();
            root.querySelector<HTMLButtonElement>('.more')!.click();
            return store.ui.state.menu!.items;
        };
        const answer = async (value: string) => {
            await flush();
            store.ui.state.dialog!.resolve(value as never);
            await flush();
        };
        menu()[0]!.run();
        await answer(URL_);
        transport.fail('stickers', 'add', 'too large');
        await flush();
        await flush();
        expect(store.ui.state.toast).toContain('too large');

        menu()[1]!.run();
        await answer('ftp://example.org/pack');
        expect(store.ui.state.toast).toBe('A pack address begins with xmpp: or https:.');
        expect(transport.calls('stickers', 'import_pack')).toEqual([]);

        menu()[1]!.run();
        await answer(CATS_URI);
        transport.fail('stickers', 'import_pack', 'item-not-found');
        await flush();
        await flush();
        expect(store.ui.state.toast).toContain('item-not-found');

        // Cancelled: nothing.
        const before = transport.sent.length;
        menu()[1]!.run();
        await flush();
        store.ui.state.dialog!.resolve(null as never);
        await flush();
        expect(transport.sent.length).toBe(before);
    });
});

async function picker(floating = true) {
    const { transport, store } = await rigged();
    const el = document.createElement('aim-sticker-picker') as AimStickerPicker;
    el.store = store;
    el.acc = ACC;
    el.jid = PAVEL;
    el.floating = floating;
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('stickers', 'packs', PACKS as never);
    await flush();
    await el.updateComplete;
    return { transport, store, el };
}

describe('the sheets by kind', () => {
    it("a pack's sheet and the Stickers page open from anywhere, on the account given or the active one", async () => {
        const { store } = await rigged();
        const overlays = await overlaysFor(store);
        store.ui.open('sticker-pack', { acc: ACC, url: URL_, mime: 'image/webp', name: 'duck', pack: PACKS[1] });
        const pack = await sheetEl<AimStickerPackSheet>(overlays, 'aim-sticker-pack-sheet');
        expect([pack.acc, pack.url, pack.mime, pack.name, pack.pack?.id]).toEqual([ACC, URL_, 'image/webp', 'duck', 'cats']);
        store.ui.closeAll();
        store.ui.open('sticker-packs', { acc: ACC, tab: 'mine' });
        const page = await sheetEl<AimStickerPacksSheet>(overlays, 'aim-sticker-packs-sheet');
        expect([page.acc, page.tab]).toEqual([ACC, 'mine']);
        store.ui.closeAll();
        store.ui.open('sticker-packs', { tab: 'other' });
        const all = await sheetEl<AimStickerPacksSheet>(overlays, 'aim-sticker-packs-sheet');
        expect([all.acc, all.tab]).toEqual([store.state.activeAccount, 'all']);
    });
});

describe('the picker', () => {
    it('a send or a removal the backend refuses says why', async () => {
        const { transport, store, el } = await picker();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.grid button')!.click();
        await flush();
        transport.fail('stickers', 'send', 'not allowed here');
        await flush();
        await flush();
        expect(store.ui.state.toast).toContain('not allowed here');

        const tabs = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
        tabs[tabs.length - 1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
        store.ui.state.menu!.items.find((i) => i.label === 'Remove pack…')!.run();
        await flush();
        store.ui.state.dialog!.resolve(false as never);
        await flush();
        expect(transport.calls('stickers', 'remove_pack')).toEqual([]);
        tabs[tabs.length - 1]!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 5, clientY: 5 }));
        store.ui.state.menu!.items.find((i) => i.label === 'Remove pack…')!.run();
        await flush();
        store.ui.state.dialog!.resolve(true as never);
        await flush();
        transport.fail('stickers', 'remove_pack', 'busy');
        await flush();
        await flush();
        expect(store.ui.state.toast).toContain('busy');
    });

    it('Escape dismisses a floating picker, and is left alone in a sheet', async () => {
        const floating = await picker(true);
        const gone = vi.fn();
        floating.el.addEventListener('dismiss', gone);
        floating.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
        floating.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(gone).toHaveBeenCalledOnce();
        const fixed = await picker(false);
        const kept = vi.fn();
        fixed.el.addEventListener('dismiss', kept);
        fixed.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(kept).not.toHaveBeenCalled();
    });

    it("opens as the Media sheet's Stickers tab on a phone, which a sticker sent closes", async () => {
        localStorage.setItem('anotherim.media-tab', 'stickers');
        const { transport, store } = await rigged();
        const overlays = await overlaysFor(store);
        store.ui.open('media', { acc: ACC, jid: PAVEL });
        const media = await sheetEl<AimMediaSheet>(overlays, 'aim-media-sheet');
        await media.updateComplete;
        const el = media.shadowRoot!.querySelector<AimStickerPicker>('aim-sticker-picker')!;
        expect(el.acc).toBe(ACC);
        expect(el.jid).toBe(PAVEL);
        transport.answer('stickers', 'packs', PACKS as never);
        await flush();
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.grid button')!.click();
        expect(store.ui.state.sheets).toEqual([]);
        localStorage.removeItem('anotherim.media-tab');
    });
});
