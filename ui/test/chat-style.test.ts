// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { Args } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { setPixelSampler } from '../src/state/accent.js';
import { MAX_STYLES, chatLook, chatStyles, keptStyle, setWorkspaceLayer, styleJid } from '../src/state/chat-style.js';
import { profileStyles } from '../src/state/profile-styles.js';
import { Store } from '../src/state/store.js';
import { isAesgcm, pictureHash, pictureHostOk, pictureType } from '../src/state/style-picture.js';
import { PictureTooLarge, parseSharedPicture } from '../src/state/shared-picture.js';
import { decryptMedia } from '../src/protocol/media.js';
import { setTileRenderer } from '../src/state/wallpaper-tile.js';
import { setWallpaperKind } from '../src/state/wallpaper.js';
import { menuItems } from '../src/views/menus.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimWallpaperSheet } from '../src/views/wallpaper-sheet.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/composer.js';
import '../src/views/wallpaper-sheet.js';
import { waitUntil } from './timing.js';

/*
 * A chat's own wallpaper and accent, kept in the account's sync store
 * (`chatstyle/<chat>`, `chatstyle`; state/chat-style.ts): the resolution
 * order, the sheet's writes, the picture's way up as a sealed shared item
 * of the account alone (state/shared-picture.ts; never the personal storage,
 * gone: issue #192) and back, an older aesgcm:// picture read, the chat
 * column repainted by a change from another device, and the one-line
 * refusal of a picture that does not fit.
 */

const PAVEL = 'pavel@another.im';
/** The mock's contact with a published look (pink over a garden, protocol/mock/sync.ts). */
const NADIA = 'nadia@example.org';
const ROOM = 'tacky@conference.another.im';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';

beforeEach(() => {
    setTileRenderer(async () => 'blob:tile');
    // A picture's pixels, all one teal: Auto takes that.
    setPixelSampler(async () => new Uint8ClampedArray(Array.from({ length: 64 }, (_, i) => [0x20, 0xa0, 0x90, 255][i % 4]!)));
});

afterEach(() => {
    document.body.innerHTML = '';
    setTileRenderer(null);
    setPixelSampler(null);
    setWallpaperKind('pattern');
    vi.restoreAllMocks();
});

/** A store on the mock, every request it sends kept. */
async function onMock() {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    await waitUntil(() => store.state.connState[store.state.activeAccount] === 'connected');
    const sent: Array<[string, string, Args]> = [];
    const request = backend.request.bind(backend);
    vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
        sent.push([m, n, a ?? {}]);
        return request(m, n, a);
    }) as typeof backend.request);
    const frames = (m: string, n: string) => sent.filter((f) => f[0] === m && f[1] === n).map((f) => f[2]);
    const styles = chatStyles(store);
    styles.setEncoder(async () => JPEG);
    const acc = store.state.activeAccount;
    const row = (jid: string) => store.state.chats.find((c) => c.jid === jid) as ChatEntry;
    /** The values written to a sync key, in order (null for a delete). */
    const writes = (key: string) =>
        sent
            .filter((f) => f[0] === 'sync' && (f[1] === 'set' || f[1] === 'delete') && f[2].key === key)
            .map((f) => (f[1] === 'delete' ? null : (JSON.parse(String(f[2].value)) as Record<string, unknown>)));
    return { backend, store, frames, writes, styles, acc, row };
}

/** Another device's write of a sync key, as libtacky tells it. */
function remote(backend: Backend, acc: string, key: string, value: unknown): Promise<unknown> {
    return backend.request('mock', 'emit', { module: 'sync', name: 'Changed', args: { acc, ns: 'shared', key, value: JSON.stringify(value), ts: Date.now() * 1000, remote: true } });
}

async function sheetFor(store: Store, acc: string, jid: string, groupchat = false) {
    const sheet = document.createElement('aim-wallpaper-sheet') as AimWallpaperSheet;
    sheet.store = store;
    sheet.acc = acc;
    sheet.jid = jid;
    sheet.groupchat = groupchat;
    document.body.appendChild(sheet);
    await sheet.updateComplete;
    const $ = <T extends Element = HTMLElement>(sel: string) => sheet.shadowRoot!.querySelector(sel) as T;
    return { sheet, $ };
}

describe('a chat style', () => {
    it("is kept in the sync store as JSON under chatstyle/<chat>, the account's default under chatstyle, nothing of a device in it", async () => {
        const { store, writes, styles, acc } = await onMock();
        await styles.write(acc, PAVEL, { wallpaper: 'plain', accent: '#80cbc4', dim: 0.3, image: { url: 'aesgcm://share.another.im/x#00', path: '/tmp/x', encrypted: true } });
        expect(writes(`chatstyle/${PAVEL}`)).toEqual([{ wallpaper: 'plain', accent: '#80cbc4', dim: 0.3, image: { url: 'aesgcm://share.another.im/x#00' } }]);
        expect(styles.own(acc, PAVEL)).toMatchObject({ wallpaper: 'plain', accent: '#80cbc4' });
        await styles.setDefault(acc, { color: '#2a9a52' });
        await styles.setDefault(acc, { wallpaper: 'plain' });
        expect(writes('chatstyle').at(-1)).toEqual({ color: '#2a9a52', wallpaper: 'plain' });
        // '' drops a field; an empty style drops the key.
        await styles.setDefault(acc, { color: '', wallpaper: '' });
        expect(writes('chatstyle').at(-1)).toBeNull();
        expect(styles.own(acc, null)).toBeUndefined();
        expect(keptStyle({ accent: undefined, look: '' })).toBeNull();
        // Another device's write is drawn as it comes; JSON that is not an object is no style.
        await remote(store.backend, acc, `chatstyle/${ROOM}?join`, { wallpaper: 'none' });
        await waitUntil(() => styles.own(acc, `${ROOM}?join`)?.wallpaper === 'none');
        await remote(store.backend, acc, `chatstyle/${ROOM}?join`, [1, 2]);
        await waitUntil(() => styles.own(acc, `${ROOM}?join`) === undefined);
    });

    it('keeps at most MAX_STYLES chats with a style of their own', async () => {
        const { styles, acc } = await onMock();
        await styles.write(acc, PAVEL, { wallpaper: 'plain' });
        vi.spyOn(styles, 'count').mockReturnValue(MAX_STYLES);
        await expect(styles.write(acc, NADIA, { wallpaper: 'plain' })).rejects.toThrow(/at most 500 chats/);
        // A chat that has one already may change it.
        await styles.write(acc, PAVEL, { wallpaper: 'none' });
        expect(await styles.apply(acc, NADIA, { wallpaper: 'plain', accent: 'theme', dim: 0 })).toMatch(/^Not saved: at most 500/);
    });

    it("resolves the chat's own, then the workspace in front's, then the account's background, then this device's pick", async () => {
        const { styles, acc, row } = await onMock();
        setWallpaperKind('plain');
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'default', source: 'device', wallpaper: 'plain', accent: null });

        // The account's background (its default entry's wallpaper); an old default `accent` is no accent of a chat.
        await styles.setDefault(acc, { wallpaper: 'pattern', accent: '#c5aef5' });
        expect(styles.own(acc, null)).toMatchObject({ wallpaper: 'pattern' });
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'default', source: 'account', wallpaper: 'pattern', accent: null });

        // The workspace in front's wallpaper.
        setWorkspaceLayer(() => ({ wallpaper: 'pattern' }));
        try {
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'workspace', wallpaper: 'pattern', accent: null });
            expect(styles.styleFor(acc, row(ROOM)).source).toBe('workspace');

            // The chat's own wins.
            await styles.write(acc, PAVEL, { wallpaper: 'plain', accent: '#80cbc4', dim: 0.3 });
            await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'chat');
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ wallpaper: 'plain', accent: '#80cbc4', dim: 0.3 });
            expect(styles.styleFor(acc, row(ROOM)).source).toBe('workspace');

            // A room's style is keyed `room?join`.
            expect(styleJid(row(ROOM))).toBe(`${ROOM}?join`);
            await styles.write(acc, `${ROOM}?join`, { wallpaper: 'plain' });
            await waitUntil(() => styles.styleFor(acc, row(ROOM)).source === 'chat');
            // No accent of its own: the app's own.
            expect(styles.styleFor(acc, row(ROOM)).accent).toBeNull();

            await styles.reset(acc, PAVEL);
            await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'workspace');
        } finally {
            setWorkspaceLayer(null);
        }
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'account', wallpaper: 'pattern' });
        await styles.reset(acc, null);
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'device', wallpaper: 'plain' });
    });

    it('draws the pattern while a picture is not fetched, and Auto takes its colour once it is', async () => {
        const { backend, styles, acc, row } = await onMock();
        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1, accent: 'auto' });
        await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'chat');
        const first = styles.styleFor(acc, row(PAVEL));
        expect(first.asked).toBe('image');
        expect(first.wallpaper).toBe('pattern');
        await waitUntil(() => styles.styleFor(acc, row(PAVEL)).wallpaper === 'image');
        expect(styles.styleFor(acc, row(PAVEL)).image).toMatch(/^blob:/);
        await waitUntil(() => /^#[0-9a-f]{6}$/.test(styles.styleFor(acc, row(PAVEL)).accent ?? ''));
    });
});

describe('the wallpaper sheet', () => {
    it("is in the chat's menu and contact info's More", async () => {
        const { store, acc, row } = await onMock();
        expect(menuItems('chat-header', { acc, chat: row(PAVEL) }, store).some((i) => i.label === 'Chat appearance…')).toBe(true);
        const ctx = { acc, jid: PAVEL, chat: row(PAVEL), kind: 'contact' as const, address: PAVEL };
        const item = menuItems('contact-info', ctx, store).find((i) => i.label === 'Chat appearance…');
        expect(item).toBeTruthy();
        item!.run!();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'chat-wallpaper', props: { acc, jid: PAVEL } });
    });

    it("writes the chat's key (a room as room?join), a picture first as a sealed shared item of the account alone", async () => {
        const { store, frames, writes, styles, acc } = await onMock();
        const { sheet, $ } = await sheetFor(store, acc, ROOM, true);
        // A room has no Theirs; with no style of its own it draws Default, My own shows the pickers.
        expect([...sheet.shadowRoot!.querySelectorAll<HTMLElement>('[data-group="chat-look"] [data-value]')].map((b) => b.dataset.value + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join()).toBe('default*,own');
        expect($('[data-accent="teal"]')).toBeNull();
        $('[data-group="chat-look"] [data-value="own"]').click();
        await sheet.updateComplete;
        $('[data-accent="teal"]').click();
        const dim = $<HTMLInputElement>('input.dim');
        dim.value = '0.4';
        dim.dispatchEvent(new Event('input'));
        $('[data-group="chat-wallpaper"] [data-value="plain"]').click();
        await sheet.updateComplete;
        $('button.apply').click();
        await waitUntil(() => writes(`chatstyle/${ROOM}?join`).length === 1 && !!styles.own(acc, `${ROOM}?join`));
        expect(writes(`chatstyle/${ROOM}?join`)[0]).toEqual({ look: 'own', wallpaper: 'plain', accent: '#80cbc4', dim: 0.4 });
        await waitUntil(() => store.ui.state.sheets.every((s) => s.kind !== 'chat-wallpaper'));

        // Again, with a picture: still the room's own; no "for all chats" any more (a workspace's Appearance is that).
        const again = await sheetFor(store, acc, ROOM, true);
        expect(again.sheet.look).toBe('own');
        expect(again.sheet.accent).toBe('#80cbc4');
        expect(again.$('button.for-all')).toBeNull();
        again.sheet.takePicture(new Blob(['png'], { type: 'image/png' }));
        await again.sheet.updateComplete;
        again.$('[data-accent="auto"]').click();
        again.$('button.apply').click();
        await waitUntil(() => writes(`chatstyle/${ROOM}?join`).length === 2);
        const sent = writes(`chatstyle/${ROOM}?join`)[1]!;
        expect(sent).toMatchObject({ look: 'own', wallpaper: 'image', accent: 'auto', dim: 0.4 });
        // The JPEG the encoder made, its reference: the shared picture's, its type, size and SHA-256.
        const bytes = Uint8Array.from(atob(JPEG.slice(JPEG.indexOf(',') + 1)), (c) => c.charCodeAt(0));
        expect(sent.image).toEqual({ url: expect.stringMatching(/^shared:ann@another\.im\/picture\.[0-9a-f]{16}\/[0-9a-f]{64}#[0-9a-f]{88}$/), type: 'image/jpeg', size: bytes.length, width: 0, height: 0, hash: await pictureHash(bytes) });
        // One blob, sealed, in the whitelist audience (the account alone), and the item naming it; no HTTP upload.
        const ref = parseSharedPicture(String((sent.image as { url: string }).url))!;
        const blob = frames('shared', 'put_blob');
        expect(blob).toEqual([{ acc, audience: 'whitelist', data: expect.any(String), type: 'application/octet-stream' }]);
        expect(frames('shared', 'publish')).toEqual([{ acc, key: ref.item, audience: 'whitelist', value: '{}', blobs: [ref.blob] }]);
        const opened = new Uint8Array(await decryptMedia(Uint8Array.from(atob(String(blob[0]!.data)), (c) => c.charCodeAt(0)), ref));
        expect([...opened]).toEqual([...bytes]);
        expect(String(blob[0]!.data)).not.toBe(JPEG.slice(JPEG.indexOf(',') + 1));
        expect(frames('file', 'upload')).toEqual([]);
        expect(frames('file', 'keep')).toEqual([]);
        // Drawn at once from the bytes here, nothing fetched back.
        expect(styles.styleFor(acc, { jid: ROOM, groupchat: true, kind: 'muc' }).image).toMatch(/^blob:/);
        expect(frames('file', 'download')).toEqual([]);
    });

    it('Reset drops the chat\'s own style', async () => {
        const { store, frames, styles, acc } = await onMock();
        await styles.write(acc, PAVEL, { wallpaper: 'plain' });
        const { $ } = await sheetFor(store, acc, PAVEL);
        expect($<HTMLButtonElement>('button.reset').disabled).toBe(false);
        $('button.reset').click();
        await waitUntil(() => frames('sync', 'delete').length === 1 && !styles.own(acc, PAVEL));
        expect(frames('sync', 'delete')[0]).toEqual({ acc, ns: 'shared', key: `chatstyle/${PAVEL}` });
    });

    it("Reset of the account's default keeps its colour and name", async () => {
        const { writes, styles, acc } = await onMock();
        await styles.setDefault(acc, { wallpaper: 'plain', color: '#2a9a52', label: 'Work' });
        expect(await styles.reset(acc, null)).toBe('');
        expect(writes('chatstyle').at(-1)).toEqual({ color: '#2a9a52', label: 'Work' });
    });

    it('says in one line that the picture does not fit, and keeps the rest', async () => {
        const { store, frames, styles, acc } = await onMock();
        // No step of the encoder's brings it under one shared blob.
        styles.setEncoder(async () => {
            throw new PictureTooLarge('the picture does not fit');
        });
        const { sheet, $ } = await sheetFor(store, acc, PAVEL);
        $('[data-group="chat-look"] [data-value="own"]').click();
        await sheet.updateComplete;
        sheet.takePicture(new Blob(['png'], { type: 'image/png' }));
        await sheet.updateComplete;
        $('[data-accent="pink"]').click();
        await sheet.updateComplete;
        $('button.apply').click();
        await waitUntil(() => !!sheet.error);
        await sheet.updateComplete;
        expect($('.error').textContent?.trim()).toBe('The picture is too large for your server; the rest was saved.');
        expect(sheet.isConnected).toBe(true);
        expect(styles.own(acc, PAVEL)).toMatchObject({ accent: '#f5a9d0', wallpaper: 'pattern' });
        expect(styles.own(acc, PAVEL)?.image).toBeUndefined();
        // Nothing went up.
        expect(frames('shared', 'put_blob')).toHaveLength(0);
        expect(frames('file', 'upload')).toHaveLength(0);
    });

    it('a picture that cannot be read is said so, the rest kept', async () => {
        const { store, styles, acc } = await onMock();
        styles.setEncoder(async () => 'data:image/gif;base64,R0lGODlh');
        const refused = await styles.apply(acc, PAVEL, { wallpaper: 'image', accent: '#80cbc4', dim: 0, picture: new Blob(['gif']) });
        expect(refused).toBe('That picture could not be read.');
        expect(styles.own(acc, PAVEL)).toMatchObject({ look: 'own', wallpaper: 'pattern', accent: '#80cbc4' });
        void store;
    });
});

describe("a chat's look: Theirs, Default, My own", () => {
    it('is the entry\'s look, else own for a style of its own, else theirs where the contact publishes, else default', () => {
        // [entry, room, publishes] -> look
        const table: Array<[Parameters<typeof chatLook>[0], boolean, boolean, string]> = [
            [undefined, false, false, 'default'],
            [undefined, false, true, 'theirs'],
            [undefined, true, true, 'default'], // a room has no theirs
            [{ wallpaper: 'plain' }, false, true, 'own'], // an entry from before `look`
            [{ accent: '#80cbc4' }, false, false, 'own'],
            [{ dim: 0.3 }, true, false, 'own'],
            [{ color: '#123456' }, false, false, 'default'], // nothing of a chat's look
            [{ look: 'default' }, false, true, 'default'],
            [{ look: 'default', wallpaper: 'plain' }, false, true, 'default'],
            [{ look: 'own' }, false, true, 'own'],
            [{ look: 'theirs' }, false, true, 'theirs'],
            [{ look: 'theirs' }, false, false, 'default'], // they withdrew it
            [{ look: 'theirs' }, true, true, 'default'],
            [{ look: 'sparkly', wallpaper: 'plain' }, false, true, 'own'], // an unknown look is none
            [{ look: 'sparkly' }, false, true, 'theirs'],
        ];
        for (const [entry, room, publishes, want] of table) expect([entry, room, publishes, chatLook(entry, room, publishes)]).toEqual([entry, room, publishes, want]);
    });

    it("draws a publishing contact's look by default: their accent, the pattern until their picture is in, then it", async () => {
        const { store, styles, acc, row } = await onMock();
        const ps = profileStyles(store);
        // Pavel publishes nothing: Default.
        expect(styles.lookOf(acc, row(PAVEL))).toBe('default');
        styles.styleFor(acc, row(NADIA));
        await waitUntil(() => styles.styleFor(acc, row(NADIA)).look === 'theirs');
        const first = styles.styleFor(acc, row(NADIA));
        expect(first).toMatchObject({ source: 'theirs', asked: 'image', accent: '#f5a9d0' });
        await waitUntil(() => styles.styleFor(acc, row(NADIA)).wallpaper === 'image');
        expect(styles.styleFor(acc, row(NADIA)).image).toMatch(/^data:image\/png/);
        // A room is never theirs, even of a member who publishes.
        expect(styles.lookOf(acc, row(ROOM))).toBe('default');
        expect(ps.look(acc, PAVEL)).toBeNull();
    });

    it("draws a contact's picture only as a still image: an SVG or an animated GIF keeps the pattern, their accent stays", async () => {
        const { backend, store, styles, acc, row } = await onMock();
        const svg = btoa('<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9" fill="red"/></svg>');
        // GIF89a 1x1, two images: an animation.
        const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
        const gif = btoa(String.fromCharCode(...[0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0], ...frame, ...frame, 0x3b));
        let data = svg;
        const hashOf = (b: string) => b.length.toString(16).padStart(64, '0');
        const item = () => ({ jid: NADIA, key: 'profile-style', exists: true, audience: 'open', value: JSON.stringify({ accent: '#f5a9d0', background: 'image', wallpaper: hashOf(data) }), blobs: [{ hash: hashOf(data), type: 'image/png' }] });
        const request = vi.mocked(backend.request).getMockImplementation()!;
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'shared' && n === 'get' && a?.jid === NADIA) return Promise.resolve(item());
            if (m === 'shared' && n === 'blob') return Promise.resolve(data);
            return request(m, n, a);
        }) as typeof backend.request);
        const ps = profileStyles(store);
        for (const bytes of [svg, gif]) {
            data = bytes;
            await backend.request('mock', 'emit', { module: 'shared', name: 'Update', args: { acc, jid: NADIA, key: 'profile-style', item: item() } });
            await waitUntil(() => ps.look(acc, NADIA)?.wallpaper === hashOf(bytes));
            styles.styleFor(acc, row(NADIA));
            await new Promise((r) => setTimeout(r, 30));
            expect(ps.wallpaper(acc, NADIA)).toBe('');
            expect(styles.styleFor(acc, row(NADIA))).toMatchObject({ look: 'theirs', wallpaper: 'pattern', image: null, accent: '#f5a9d0' });
            ps.setRepaintGap(0);
        }
        await backend.stop();
    });

    it("Default: the workspace's wallpaper and accent where it sets them, else the account's background and accent, else the device's", async () => {
        const { styles, acc, row } = await onMock();
        setWallpaperKind('plain');
        // The account's background and accent (its default entry: wallpaper, colour).
        await styles.setDefault(acc, { wallpaper: 'pattern', color: '#f6d58e' });
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'default', source: 'account', wallpaper: 'pattern', accent: '#f6d58e' });
        // The colour alone: the device's wallpaper in the account's accent.
        await styles.reset(acc, null);
        await styles.setDefault(acc, { color: '#f6d58e' });
        expect(styles.styleFor(acc, row(ROOM))).toMatchObject({ look: 'default', source: 'device', wallpaper: 'plain', accent: '#f6d58e' });
        setWorkspaceLayer(() => ({ accent: '#c5aef5' }));
        try {
            // A workspace accent only: the account's background stays, the accent is the workspace's.
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'device', wallpaper: 'plain', accent: '#c5aef5' });
            setWorkspaceLayer(() => ({ wallpaper: 'pattern' }));
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'workspace', wallpaper: 'pattern', accent: '#f6d58e' });
            // Theirs and My own are above the workspace.
            await waitUntil(() => styles.styleFor(acc, row(NADIA)).source === 'theirs');
            await styles.write(acc, PAVEL, { look: 'own', wallpaper: 'plain' });
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'own', source: 'chat', wallpaper: 'plain', accent: null });
        } finally {
            setWorkspaceLayer(null);
        }
    });

    it('the sheet: Theirs first and picked where the contact publishes; Default and Theirs drop the own style, My own writes look own', async () => {
        const { store, writes, styles, acc, row } = await onMock();
        await waitUntil(() => styles.publishes(acc, NADIA));
        await styles.write(acc, NADIA, { wallpaper: 'plain', accent: '#80cbc4' });
        // An entry from before `look` with a style of its own: My own.
        expect(styles.lookOf(acc, row(NADIA))).toBe('own');
        const looks = (sheet: AimWallpaperSheet) =>
            [...sheet.shadowRoot!.querySelectorAll<HTMLElement>('[data-group="chat-look"] [data-value]')].map((b) => b.dataset.value + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join();
        const one = await sheetFor(store, acc, NADIA);
        expect(looks(one.sheet)).toBe('theirs,default,own*');
        expect(one.$('[data-accent="teal"]')?.getAttribute('aria-checked')).toBe('true');
        // Default: the preview shows what Default draws, no pickers; Apply writes the look alone.
        one.$('[data-group="chat-look"] [data-value="default"]').click();
        await one.sheet.updateComplete;
        expect(one.$('[data-accent="teal"]')).toBeNull();
        expect(one.$('.preview').dataset.look).toBe('default');
        const key = `chatstyle/${NADIA}`;
        const before = writes(key).length;
        one.$('button.apply').click();
        await waitUntil(() => writes(key).length === before + 1);
        expect(writes(key).at(-1)).toEqual({ look: 'default' });
        await waitUntil(() => styles.own(acc, NADIA)?.look === 'default');
        expect(styles.own(acc, NADIA)).toEqual({ look: 'default' });
        expect(styles.styleFor(acc, row(NADIA))).toMatchObject({ look: 'default', source: 'device' });

        // Theirs again: the look alone, nothing to clear.
        const two = await sheetFor(store, acc, NADIA);
        expect(looks(two.sheet)).toBe('theirs,default*,own');
        two.$('[data-group="chat-look"] [data-value="theirs"]').click();
        await two.sheet.updateComplete;
        expect(two.$('.preview').dataset.look).toBe('theirs');
        two.$('button.apply').click();
        await waitUntil(() => styles.own(acc, NADIA)?.look === 'theirs');
        expect(writes(key).at(-1)).toEqual({ look: 'theirs' });
        expect(styles.styleFor(acc, row(NADIA)).source).toBe('theirs');

        // My own: the pickers, and the look carried with them.
        const three = await sheetFor(store, acc, NADIA);
        expect(looks(three.sheet)).toBe('theirs*,default,own');
        three.$('[data-group="chat-look"] [data-value="own"]').click();
        await three.sheet.updateComplete;
        three.$('[data-accent="purple"]').click();
        await three.sheet.updateComplete;
        three.$('button.apply').click();
        await waitUntil(() => styles.own(acc, NADIA)?.look === 'own');
        expect(writes(key).at(-1)).toMatchObject({ look: 'own', accent: '#c5aef5' });
        expect(styles.styleFor(acc, row(NADIA))).toMatchObject({ look: 'own', source: 'chat', accent: '#c5aef5' });
    });

    it('offers no Theirs where the contact publishes nothing; a look-only entry from another device redraws the chat', async () => {
        const { backend, store, styles, acc } = await onMock();
        const { sheet } = await sheetFor(store, acc, PAVEL);
        await new Promise((r) => setTimeout(r, 50));
        await sheet.updateComplete;
        expect([...sheet.shadowRoot!.querySelectorAll<HTMLElement>('[data-group="chat-look"] [data-value]')].map((b) => b.dataset.value).join()).toBe('default,own');
        document.body.innerHTML = '';

        await store.openChat(NADIA);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = acc;
        view.chat = store.state.chats.find((c) => c.jid === NADIA) ?? null;
        document.body.appendChild(view);
        await view.updateComplete;
        const paper = () => view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!;
        await waitUntil(() => paper()?.dataset.source === 'theirs' && paper().dataset.kind === 'image');
        expect(view.hasAttribute('own-accent')).toBe(true);
        expect(paper().style.backgroundImage).toMatch(/data:image\/png/);
        // Another device picked Default for this chat: the entry comes with only the look.
        await remote(backend, acc, `chatstyle/${NADIA}`, { look: 'default' });
        await waitUntil(() => paper()?.dataset.source === 'device');
        expect(styles.own(acc, NADIA)).toEqual({ look: 'default' });
        expect(view.hasAttribute('own-accent')).toBe(false);
        // Left: the contact's picture is no longer drawn here.
        const sent: string[] = [];
        const notify = backend.notify.bind(backend);
        vi.spyOn(backend, 'notify').mockImplementation(((m: string, n: string, a?: Args) => {
            sent.push(`${m}.${n}:${String(a?.jid ?? '')}`);
            return notify(m, n, a);
        }) as typeof backend.notify);
        view.remove();
        expect(sent).toContain(`shared.invisible:${NADIA}`);
    });
});

describe('the chat column', () => {
    it("repaints on another device's write: the chat's accent on the column only, its wallpaper behind", async () => {
        const { backend, store, acc } = await onMock();
        await store.openChat(PAVEL);
        const view = document.createElement('aim-chat-view') as AimChatView;
        view.store = store;
        view.acc = acc;
        view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        store.subscribe(() => {
            view.chat = store.state.chats.find((c) => c.jid === PAVEL) ?? null;
        });
        document.body.appendChild(view);
        await view.updateComplete;
        const paper = () => view.shadowRoot!.querySelector<HTMLElement>('.wallpaper')!;
        expect(paper().dataset.source).toBe('device');
        expect(view.style.getPropertyValue('--chat-accent')).toBe('');

        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, wallpaper: 'plain', accent: '#f5a9d0', dim: 0.25 });
        await waitUntil(() => paper()?.dataset.source === 'chat');
        expect(paper().dataset.kind).toBe('plain');
        expect(view.style.getPropertyValue('--chat-accent')).not.toBe('');
        expect(view.hasAttribute('own-accent')).toBe(true);
        expect(view.shadowRoot!.querySelector<HTMLElement>('.wallpaper-dim')!.style.opacity).toBe('0.25');
        // The window's own accent is untouched.
        expect(document.documentElement.style.getPropertyValue('--chat-accent')).toBe('');

        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1 });
        await waitUntil(() => paper()?.dataset.kind === 'image');
        expect(paper().style.backgroundImage).toMatch(/blob:/);
        expect(view.hasAttribute('own-accent')).toBe(false);
    });

    it("fetches a picture only from the account's own hosts, and draws it only when its bytes are the hash's", async () => {
        const { backend, store, frames, styles, acc, row } = await onMock();
        const image = { url: 'aesgcm://share.another.im/u/9/wallpaper#' + 'ab'.repeat(44), type: 'image/png', size: 1017, hash: 'sha-256:' + 'A'.repeat(43) + '=' };
        // Another host: never asked for.
        await remote(backend, acc, `chatstyle/${PAVEL}`, { wallpaper: 'image', image: { ...image, url: 'aesgcm://evil.example/u/1#' + 'ab'.repeat(44) } });
        await waitUntil(() => styles.own(acc, PAVEL)?.wallpaper === 'image');
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ asked: 'image', wallpaper: 'pattern', image: null });
        await new Promise((r) => setTimeout(r, 30));
        expect([...frames('file', 'read'), ...frames('file', 'download')]).toEqual([]);
        // The account's host, bytes not the hash's (the mock's picture behind an unknown url fails to read: none is drawn).
        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1 });
        await waitUntil(() => !!styles.own(acc, PAVEL)?.image?.url?.includes('upload.another.im'));
        const real = styles.own(acc, PAVEL)!.image!;
        await remote(backend, acc, `chatstyle/${PAVEL}`, { wallpaper: 'image', image: { ...real, hash: image.hash } });
        await waitUntil(() => styles.own(acc, PAVEL)?.image?.hash === image.hash);
        styles.styleFor(acc, row(PAVEL));
        await waitUntil(() => frames('file', 'read').some((a) => a.url === real.url));
        await new Promise((r) => setTimeout(r, 30));
        expect(styles.styleFor(acc, row(PAVEL)).image).toBeNull();
        // Its own hash: drawn.
        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1 });
        await waitUntil(() => styles.own(acc, PAVEL)?.image?.hash === real.hash && styles.own(acc, PAVEL)?.image?.url !== real.url);
        await waitUntil(() => /^blob:/.test(styles.styleFor(acc, row(PAVEL)).image ?? ''));
        void store;
    });
});

describe('a picture on the storage', () => {
    it('is a JPEG, PNG or WebP told by its bytes, on an aesgcm:// URL of the account\'s domain or below it', async () => {
        expect(pictureType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
        expect(pictureType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe('image/png');
        expect(pictureType(new TextEncoder().encode('RIFF\u0000\u0000\u0000\u0000WEBPVP8 '))).toBe('image/webp');
        expect(pictureType(new TextEncoder().encode('GIF89a'))).toBe('');
        expect(pictureType(new TextEncoder().encode('<svg'))).toBe('');
        const key = 'ab'.repeat(44);
        expect(isAesgcm(`aesgcm://share.another.im/u/1#${key}`)).toBe(true);
        expect(isAesgcm(`https://share.another.im/u/1#${key}`)).toBe(false);
        expect(isAesgcm('aesgcm://share.another.im/u/1')).toBe(false);
        const acc = 'ann@another.im';
        expect(pictureHostOk(acc, `aesgcm://another.im/u/1#${key}`)).toBe(true);
        expect(pictureHostOk(acc, `aesgcm://share.another.im:5443/u/1#${key}`)).toBe(true);
        expect(pictureHostOk(acc, `aesgcm://evilanother.im/u/1#${key}`)).toBe(false);
        expect(pictureHostOk(acc, `aesgcm://another.im.evil.example/u/1#${key}`)).toBe(false);
        expect(pictureHostOk(acc, `aesgcm://user@share.another.im/u/1#${key}`)).toBe(false);
        expect(await pictureHash(new TextEncoder().encode('abc'))).toBe('sha-256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
    });
});
