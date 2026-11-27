// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { CHAT_STYLE } from '../src/protocol/api.js';
import type { Args } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { setPixelSampler } from '../src/state/accent.js';
import { chatLook, chatStyles, setWorkspaceLayer, styleJid } from '../src/state/chat-style.js';
import { profileStyles } from '../src/state/profile-styles.js';
import { Store } from '../src/state/store.js';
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
 * A chat's own wallpaper and accent (r13 lane WP; libtacky 1.3.0 `chats
 * set_style`): the resolution order, the sheet's requests, the chat
 * column repainted by a change from another device, and the one-line
 * refusal when the server keeps no pictures.
 */

const PAVEL = 'pavel@another.im';
/** The mock's contact with a published look (pink over a garden, protocol/mock/profile-style.ts). */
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

/** A store on the mock that keeps chat styles, every request it sends kept. */
async function onMock(supported = true) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    store.api.chatStyle = supported;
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
    return { backend, store, frames, styles, acc, row };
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
    it('is off while the pinned libtacky has no chat styles', async () => {
        expect(typeof CHAT_STYLE).toBe('boolean');
        const { store, styles, acc, row } = await onMock(false);
        await store.api.chatSetStyle(acc, { wallpaper: 'plain', accent: '#80cbc4' });
        await styles.refresh(acc);
        expect(styles.styleFor(acc, row(PAVEL)).source).toBe('device');
        expect(menuItems('chat-header', { acc, chat: row(PAVEL) }, store).some((i) => i.label === 'Chat appearance…')).toBe(false);
    });

    it("resolves the chat's own, then the workspace in front's, then the account's background, then this device's pick", async () => {
        const { store, styles, acc, row } = await onMock();
        setWallpaperKind('plain');
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'default', source: 'device', wallpaper: 'plain', accent: null });

        // The account's background (its default entry's wallpaper); an old default `accent` is no accent of a chat.
        await store.api.chatSetStyle(acc, { wallpaper: 'pattern', accent: '#c5aef5' });
        await styles.refresh(acc);
        expect(styles.own(acc, null)).toMatchObject({ wallpaper: 'pattern' });
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'default', source: 'account', wallpaper: 'pattern', accent: null });

        // The workspace in front's wallpaper.
        setWorkspaceLayer(() => ({ wallpaper: 'pattern' }));
        try {
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'workspace', wallpaper: 'pattern', accent: null });
            expect(styles.styleFor(acc, row(ROOM)).source).toBe('workspace');

            // The chat's own comes back on its row (`chatlist <Item>`), and wins.
            await store.api.chatSetStyle(acc, { jid: PAVEL, wallpaper: 'plain', accent: '#80cbc4', dim: 0.3 });
            await waitUntil(() => styles.styleFor(acc, row(PAVEL)).source === 'chat');
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ wallpaper: 'plain', accent: '#80cbc4', dim: 0.3 });
            expect(row(PAVEL).style?.accent).toBe('#80cbc4');
            expect(styles.styleFor(acc, row(ROOM)).source).toBe('workspace');

            // A room's style is keyed `room?join`.
            expect(styleJid(row(ROOM))).toBe(`${ROOM}?join`);
            await store.api.chatSetStyle(acc, { jid: `${ROOM}?join`, wallpaper: 'plain' });
            await waitUntil(() => styles.styleFor(acc, row(ROOM)).source === 'chat');
            // No accent of its own: the app's own.
            expect(styles.styleFor(acc, row(ROOM)).accent).toBeNull();

            await store.api.chatClearStyle(acc, PAVEL);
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

    it('sends the chat with -jid (a room as room?join) and a picture by -image', async () => {
        const { store, frames, styles, acc } = await onMock();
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
        await waitUntil(() => frames('chats', 'set_style').length === 1 && !!styles.own(acc, `${ROOM}?join`));
        expect(frames('chats', 'set_style')[0]).toEqual({ acc, jid: `${ROOM}?join`, look: 'own', wallpaper: 'plain', accent: '#80cbc4', dim: 0.4 });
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
        await waitUntil(() => frames('chats', 'set_style').length === 2);
        const sent = frames('chats', 'set_style')[1]!;
        expect(sent).toMatchObject({ acc, jid: `${ROOM}?join`, look: 'own', wallpaper: 'image', accent: 'auto' });
        expect(String(sent.image)).toMatch(/wallpaper\.jpg$/);
        expect(frames('chats', 'clear_style')).toEqual([]);
        await waitUntil(() => !!styles.own(acc, `${ROOM}?join`)?.image?.path);
    });

    it('Reset drops the chat\'s own style', async () => {
        const { store, frames, styles, acc } = await onMock();
        await store.api.chatSetStyle(acc, { jid: PAVEL, wallpaper: 'plain' });
        await styles.refresh(acc);
        const { $ } = await sheetFor(store, acc, PAVEL);
        expect($<HTMLButtonElement>('button.reset').disabled).toBe(false);
        $('button.reset').click();
        await waitUntil(() => frames('chats', 'clear_style').length === 1 && !styles.own(acc, PAVEL));
        expect(frames('chats', 'clear_style')[0]).toEqual({ acc, jid: PAVEL });
    });

    it('says in one line that the server keeps no pictures, and keeps the rest', async () => {
        const { backend, store, styles, acc } = await onMock();
        await backend.request('mock', 'chatStyleNoStorage', { on: 1 });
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
        expect($('.error').textContent?.trim()).toBe('No storage for pictures on your server; the rest was saved.');
        expect(sheet.isConnected).toBe(true);
        expect(styles.own(acc, PAVEL)).toMatchObject({ accent: '#f5a9d0' });
        expect(styles.own(acc, PAVEL)?.image).toBeUndefined();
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
        const request = vi.mocked(backend.request).getMockImplementation()!;
        vi.spyOn(backend, 'request').mockImplementation(((m: string, n: string, a?: Args) => {
            if (m === 'profilestyle' && n === 'get' && a?.jid === NADIA) return Promise.resolve({ accent: '#f5a9d0', background: 'image', wallpaper: { hash: `h-${data.length}`, type: 'image/png' } });
            if (m === 'profilestyle' && n === 'wallpaper') return Promise.resolve(data);
            return request(m, n, a);
        }) as typeof backend.request);
        const ps = profileStyles(store);
        for (const bytes of [svg, gif]) {
            data = bytes;
            await backend.request('mock', 'emit', { module: 'profilestyle', name: 'Update', args: { acc, jid: NADIA } });
            await waitUntil(() => ps.look(acc, NADIA)?.wallpaper === `h-${bytes.length}`);
            styles.styleFor(acc, row(NADIA));
            await new Promise((r) => setTimeout(r, 30));
            expect(ps.wallpaper(acc, NADIA)).toBe('');
            expect(styles.styleFor(acc, row(NADIA))).toMatchObject({ look: 'theirs', wallpaper: 'pattern', image: null, accent: '#f5a9d0' });
            ps.setRepaintGap(0);
        }
        await backend.stop();
    });

    it("Default: the workspace's wallpaper and accent where it sets them, else the account's background and accent, else the device's", async () => {
        const { store, styles, acc, row } = await onMock();
        setWallpaperKind('plain');
        // The account's background and accent (its default entry: wallpaper, colour).
        await store.api.chatSetStyle(acc, { wallpaper: 'pattern', color: '#f6d58e' });
        await styles.refresh(acc);
        expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'default', source: 'account', wallpaper: 'pattern', accent: '#f6d58e' });
        // The colour alone: the device's wallpaper in the account's accent.
        await styles.reset(acc, null);
        await store.api.chatSetStyle(acc, { color: '#f6d58e' });
        await styles.refresh(acc);
        expect(styles.styleFor(acc, row(ROOM))).toMatchObject({ look: 'default', source: 'device', wallpaper: 'plain', accent: '#f6d58e' });
        setWorkspaceLayer(() => ({ accent: '#c5aef5' }));
        try {
            // A workspace accent only: the account's background stays, the accent is the workspace's.
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'device', wallpaper: 'plain', accent: '#c5aef5' });
            setWorkspaceLayer(() => ({ wallpaper: 'pattern' }));
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ source: 'workspace', wallpaper: 'pattern', accent: '#f6d58e' });
            // Theirs and My own are above the workspace.
            await waitUntil(() => styles.styleFor(acc, row(NADIA)).source === 'theirs');
            await store.api.chatSetStyle(acc, { jid: PAVEL, look: 'own', wallpaper: 'plain' });
            await styles.refresh(acc);
            expect(styles.styleFor(acc, row(PAVEL))).toMatchObject({ look: 'own', source: 'chat', wallpaper: 'plain', accent: null });
        } finally {
            setWorkspaceLayer(null);
        }
    });

    it('the sheet: Theirs first and picked where the contact publishes; Default and Theirs drop the own style, My own sends look own', async () => {
        const { store, frames, styles, acc, row } = await onMock();
        await waitUntil(() => styles.publishes(acc, NADIA));
        await store.api.chatSetStyle(acc, { jid: NADIA, wallpaper: 'plain', accent: '#80cbc4' });
        await styles.refresh(acc);
        // An entry from before `look` with a style of its own: My own.
        expect(styles.lookOf(acc, row(NADIA))).toBe('own');
        const looks = (sheet: AimWallpaperSheet) =>
            [...sheet.shadowRoot!.querySelectorAll<HTMLElement>('[data-group="chat-look"] [data-value]')].map((b) => b.dataset.value + (b.getAttribute('aria-checked') === 'true' ? '*' : '')).join();
        const one = await sheetFor(store, acc, NADIA);
        expect(looks(one.sheet)).toBe('theirs,default,own*');
        expect(one.$('[data-accent="teal"]')?.getAttribute('aria-checked')).toBe('true');
        // Default: the preview shows what Default draws, no pickers; Apply clears the own style, then the look.
        one.$('[data-group="chat-look"] [data-value="default"]').click();
        await one.sheet.updateComplete;
        expect(one.$('[data-accent="teal"]')).toBeNull();
        expect(one.$('.preview').dataset.look).toBe('default');
        const before = frames('chats', 'set_style').length;
        one.$('button.apply').click();
        await waitUntil(() => frames('chats', 'set_style').length === before + 1);
        expect(frames('chats', 'clear_style').at(-1)).toEqual({ acc, jid: NADIA });
        expect(frames('chats', 'set_style').at(-1)).toEqual({ acc, jid: NADIA, look: 'default' });
        await waitUntil(() => styles.own(acc, NADIA)?.look === 'default');
        expect(styles.own(acc, NADIA)).toEqual({ look: 'default' });
        expect(styles.styleFor(acc, row(NADIA))).toMatchObject({ look: 'default', source: 'device' });

        // Theirs again: the look alone, nothing to clear.
        const two = await sheetFor(store, acc, NADIA);
        expect(looks(two.sheet)).toBe('theirs,default*,own');
        two.$('[data-group="chat-look"] [data-value="theirs"]').click();
        await two.sheet.updateComplete;
        expect(two.$('.preview').dataset.look).toBe('theirs');
        const cleared = frames('chats', 'clear_style').length;
        two.$('button.apply').click();
        await waitUntil(() => styles.own(acc, NADIA)?.look === 'theirs');
        expect(frames('chats', 'clear_style').length).toBe(cleared);
        expect(frames('chats', 'set_style').at(-1)).toEqual({ acc, jid: NADIA, look: 'theirs' });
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
        expect(frames('chats', 'set_style').at(-1)).toMatchObject({ acc, jid: NADIA, look: 'own', accent: '#c5aef5' });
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
        // Another device picked Default for this chat: the list comes with only the look.
        await backend.request('mock', 'emit', { module: 'chats', name: 'ChatStyles', args: { acc, styles: [{ jid: NADIA, look: 'default' }] } });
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
        expect(sent).toContain(`profilestyle.invisible:${NADIA}`);
    });
});

describe('the chat column', () => {
    it("repaints on another device's <ChatStyles>: the chat's accent on the column only, its wallpaper behind", async () => {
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

    it('draws a picture the file store keeps encrypted at rest (no path, read by url)', async () => {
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
        await backend.request('mock', 'chatStyleAtRest', { on: 1 });
        await backend.request('mock', 'chatStyleRemote', { jid: PAVEL, picture: 1 });
        await waitUntil(() => paper()?.dataset.kind === 'image');
        expect(paper().style.backgroundImage).toMatch(/blob:/);
    });
});
